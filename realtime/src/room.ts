import type { WebSocket } from "ws";
import * as Y from "yjs";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { deriveActivities, type DerivedActivity } from "./activity.js";
import { guardAwarenessUpdate, MAX_CLIENT_IDS_PER_SOCKET, type Identity } from "./awareness-guard.js";
import { readBoard } from "./board-schema.js";
import type { Config } from "./config.js";
import { type Database, isBoardGone } from "./db.js";
import {
  CLOSE,
  encodeEvent,
  MSG_AWARENESS,
  MSG_SYNC,
  SYNC_STEP1,
  SYNC_STEP2,
  SYNC_UPDATE,
  peekSyncType,
  type ServerEvent,
} from "./protocol.js";
import { TokenBucket, ViolationCounter } from "./rate-limit.js";

export type Role = "admin" | "editor" | "viewer";

let nextConnId = 1;

/** What an update message contains, or null when it is malformed. */
function inspectUpdate(message: Uint8Array): { deletesOnly: boolean } | null {
  try {
    const decoder = decoding.createDecoder(message);
    decoding.readVarUint(decoder); // message type
    decoding.readVarUint(decoder); // sync sub-type
    const update = decoding.readVarUint8Array(decoder);
    if (decoding.hasContent(decoder)) return null;
    return { deletesOnly: Y.decodeUpdate(update).structs.length === 0 };
  } catch {
    return null;
  }
}

/** Encoding a large board takes a while, so near the limit its size is measured at most this often. */
const SIZE_CHECK_INTERVAL_MS = 1000;

export class Connection {
  readonly key = `c${nextConnId++}`;
  readonly ownedClientIds = new Set<number>();
  readonly updates: TokenBucket;
  readonly awareness: TokenBucket;
  readonly bytes: TokenBucket;
  readonly violations: ViolationCounter;
  private lastNoticeAt = new Map<string, number>();
  alive = true;

  constructor(
    readonly ws: WebSocket,
    readonly user: Identity,
    readonly role: Role,
    config: Config,
    private readonly now: () => number = Date.now,
  ) {
    const l = config.limits;
    this.updates = new TokenBucket(l.updatesPerSecond, l.updateBurst, now);
    this.awareness = new TokenBucket(l.awarenessPerSecond, l.awarenessBurst, now);
    this.bytes = new TokenBucket(l.bytesPerSecond, l.bytesBurst, now);
    this.violations = new ViolationCounter(l.maxViolations, l.violationWindowMs, now);
  }

  send(message: Uint8Array): void {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(message);
  }

  sendEvent(event: ServerEvent): void {
    this.send(encodeEvent(event));
  }

  /** Notices are themselves rate limited so a flood cannot be amplified. */
  notice(code: Extract<ServerEvent, { type: "notice" }>["code"]): void {
    const now = this.now();
    if ((this.lastNoticeAt.get(code) ?? 0) > now - 1000) return;
    this.lastNoticeAt.set(code, now);
    this.sendEvent({ type: "notice", code });
  }

  close(code: number, reason: string): void {
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) this.ws.close(code, reason);
  }
}

type Logger = Pick<Console, "info" | "warn" | "error">;

/**
 * One loaded board: the authoritative in-memory replica, its sockets and its
 * persistence pipeline. Messages only ever fan out to sockets in this room.
 */
export class Room {
  readonly doc = new Y.Doc({ gc: true });
  readonly awareness: awarenessProtocol.Awareness;
  readonly conns = new Set<Connection>();
  /** Yjs client id -> owning socket key (ADR 0004, presence spoofing). */
  private readonly clientOwners = new Map<number, string>();

  private pending: Uint8Array[] = [];
  private pendingBytes = 0;
  private persistTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private chain: Promise<void> = Promise.resolve();
  /** The flush that has not started yet, if any. It will take everything pending, so one is enough. */
  private queued: Promise<void> | null = null;
  private activityChain: Promise<void> = Promise.resolve();
  private logCount = 0;
  private logBytes = 0;
  /** The next write stores the whole document, because the database may not hold what came before. */
  private rewrite = false;
  /** Edits could not be stored yet, so this replica must not be dropped. */
  private unsaved = false;
  /** The SQL projection lags behind the stored document. */
  private stale = false;
  /**
   * Never less than the encoded size of the document: its size when last
   * measured plus every byte accepted since. Rewriting text replaces content, so
   * the real size is usually far smaller, and is measured before refusing anything.
   */
  private docBytes = 0;
  private measured = true;
  private nextSizeCheckAt = 0;
  /** Times the document was encoded to find its size. */
  sizeChecks = 0;
  /** Sockets holding edits that did not fit. They are asked again once there is room. */
  private readonly refused = new Set<Connection>();
  private roomTimer: NodeJS.Timeout | null = null;
  private destroyed = false;
  private readonly coalesce = new Map<string, { id: Promise<number>; at: number }>();

  private constructor(
    readonly boardId: string,
    private readonly db: Database,
    private readonly config: Config,
    private readonly onIdle: (room: Room) => void,
    private readonly log: Logger,
    private readonly now: () => number,
  ) {
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.awareness.setLocalState(null);
  }

  static async load(
    boardId: string,
    db: Database,
    config: Config,
    onIdle: (room: Room) => void,
    log: Logger = console,
    now: () => number = Date.now,
  ): Promise<Room> {
    const room = new Room(boardId, db, config, onIdle, log, now);
    const stored = await db.loadDocument(boardId);
    Y.transact(room.doc, () => {
      if (stored.snapshot) Y.applyUpdate(room.doc, stored.snapshot);
      for (const update of stored.updates) Y.applyUpdate(room.doc, update);
    }, "load");
    room.logCount = stored.logCount;
    room.logBytes = stored.updates.reduce((sum, update) => sum + update.byteLength, 0);
    room.docBytes = Y.encodeStateAsUpdate(room.doc).byteLength;
    room.wire();
    return room;
  }

  private wire(): void {
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "load") return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      const message = encoding.toUint8Array(encoder);
      for (const conn of this.conns) if (conn !== origin) conn.send(message);

      this.pending.push(update);
      this.pendingBytes += update.byteLength;
      // A slow database must not let updates pile up: past this, storing the whole document is cheaper.
      if (this.pendingBytes > this.config.limits.maxDocBytes) {
        this.pending = [];
        this.pendingBytes = 0;
        this.rewrite = true;
      }
      this.schedulePersist();
    });

    const observer = (events: Array<Y.YEvent<Y.AbstractType<unknown>>>, tr: Y.Transaction) => {
      if (tr.origin instanceof Connection) this.recordActivities(tr.origin, deriveActivities(events, this.doc));
    };
    this.doc.getMap("cards").observeDeep(observer);
    this.doc.getMap("lists").observeDeep(observer);

    this.awareness.on(
      "update",
      ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const changed = [...added, ...updated, ...removed];
        if (changed.length === 0) return;
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG_AWARENESS);
        encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
        const message = encoding.toUint8Array(encoder);
        for (const conn of this.conns) if (conn !== origin) conn.send(message);
      },
    );
  }

  join(conn: Connection): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.conns.add(conn);

    conn.sendEvent({ type: "hello", user: conn.user, role: conn.role, clientIdLimit: MAX_CLIENT_IDS_PER_SOCKET });
    this.askForMissing(conn);

    const states = Array.from(this.awareness.getStates().keys());
    if (states.length > 0) {
      const aw = encoding.createEncoder();
      encoding.writeVarUint(aw, MSG_AWARENESS);
      encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(this.awareness, states));
      conn.send(encoding.toUint8Array(aw));
    }
  }

  /** The client answers with every edit this replica does not have. */
  private askForMissing(conn: Connection): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    conn.send(encoding.toUint8Array(encoder));
  }

  leave(conn: Connection): void {
    if (!this.conns.delete(conn)) return;
    this.refused.delete(conn);
    const owned = [...conn.ownedClientIds];
    for (const id of owned) this.clientOwners.delete(id);
    if (owned.length > 0) awarenessProtocol.removeAwarenessStates(this.awareness, owned, null);

    this.unloadWhenIdle();
  }

  /** Starts the idle countdown if nobody is here; join cancels it. */
  unloadWhenIdle(): void {
    if (this.conns.size > 0 || this.destroyed) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.onIdle(this), this.config.roomIdleMs);
  }

  /** Returns false when the socket should be closed for sending garbage. */
  handleMessage(conn: Connection, message: Uint8Array): boolean {
    if (!conn.bytes.take(message.byteLength)) return this.violation(conn);

    let decoder: decoding.Decoder;
    let type: number;
    try {
      decoder = decoding.createDecoder(message);
      type = decoding.readVarUint(decoder);
    } catch {
      return false;
    }

    if (type === MSG_SYNC) {
      const sub = peekSyncType(message);
      const writes = sub === SYNC_STEP2 || sub === SYNC_UPDATE;
      if (sub !== SYNC_STEP1 && !writes) return false;

      if (!conn.updates.take()) return this.violation(conn);
      if (writes && conn.role === "viewer") {
        conn.notice("read_only");
        return true;
      }

      if (writes) {
        // Yjs logs and swallows malformed updates, so validate first and close
        // the socket instead of silently accepting garbage.
        const update = inspectUpdate(message);
        if (!update) {
          this.log.warn(`room ${this.boardId}: rejected malformed update from user ${conn.user.id}`);
          return false;
        }
        if (!this.admit(message.byteLength, update.deletesOnly)) {
          conn.notice("doc_too_large");
          this.refused.add(conn);
          if (!this.measured) this.offerRoomLater();
          return true;
        }
      }

      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      try {
        syncProtocol.readSyncMessage(decoder, encoder, this.doc, conn);
      } catch (error) {
        this.log.warn(`room ${this.boardId}: rejected malformed sync message from user ${conn.user.id}`, (error as Error).message);
        return false;
      }
      if (encoding.length(encoder) > 1) conn.send(encoding.toUint8Array(encoder));
      return true;
    }

    if (type === MSG_AWARENESS) {
      if (!conn.awareness.take()) return this.violation(conn);
      let update: Uint8Array;
      try {
        update = decoding.readVarUint8Array(decoder);
      } catch {
        return false;
      }
      const result = guardAwarenessUpdate(
        update,
        conn.key,
        this.clientOwners,
        conn.ownedClientIds,
        conn.user,
        this.config.limits.maxAwarenessStateBytes,
      );
      if (result.rejected > 0) conn.notice("presence_rejected");
      if (result.update) awarenessProtocol.applyAwarenessUpdate(this.awareness, result.update, conn);
      return true;
    }

    return false;
  }

  /**
   * Whether the document may grow by `bytes`, counting them if so. Between two
   * measurements it may run over by an eighth. Deletions get a little more, or
   * nobody could make room on a full board.
   */
  private admit(bytes: number, deletesOnly: boolean): boolean {
    const max = this.config.limits.maxDocBytes;
    if (this.docBytes + bytes > max && !this.measured && this.now() >= this.nextSizeCheckAt) this.measure();
    const limit = deletesOnly ? max * 1.25 : this.measured ? max : max * 1.125;
    if (this.docBytes + bytes > limit) return false;
    this.docBytes += bytes;
    this.measured = false;
    if (this.refused.size > 0) this.offerRoomLater();
    return true;
  }

  private measure(): void {
    const started = performance.now();
    // Includes updates Yjs has parked because an earlier one is missing.
    this.docBytes = Y.encodeStateAsUpdate(this.doc).byteLength;
    this.measured = true;
    this.sizeChecks++;
    // A board under half the limit has to take in megabytes before the next check, which pays for it.
    // Nearer the limit, at most a twentieth of the time goes into measuring.
    const crowded = this.docBytes > this.config.limits.maxDocBytes / 2;
    this.nextSizeCheckAt = crowded ? this.now() + Math.max(SIZE_CHECK_INTERVAL_MS, (performance.now() - started) * 20) : 0;
  }

  /** Once the board has shrunk, asks everyone whose edits were refused to send them again. */
  private offerRoomLater(): void {
    if (this.roomTimer || this.destroyed) return;
    const wait = Math.max(SIZE_CHECK_INTERVAL_MS, this.nextSizeCheckAt - this.now());
    this.roomTimer = setTimeout(() => {
      this.roomTimer = null;
      if (this.refused.size === 0) return;
      if (!this.measured) this.measure();
      // Some slack, so a board hovering at the limit does not ask over and over.
      if (this.docBytes > this.config.limits.maxDocBytes * 0.95) return;
      const waiting = [...this.refused];
      this.refused.clear();
      for (const conn of waiting) this.askForMissing(conn);
    }, wait);
    this.roomTimer.unref();
  }

  /** Drops the message; disconnects sockets that keep doing it. */
  private violation(conn: Connection): boolean {
    conn.notice("rate_limited");
    if (conn.violations.record()) {
      this.log.warn(`room ${this.boardId}: closing socket of user ${conn.user.id} for exceeding rate limits`);
      conn.close(CLOSE.RATE_LIMITED, "rate limited");
    }
    return true;
  }

  broadcastEvent(event: ServerEvent): void {
    const message = encodeEvent(event);
    for (const conn of this.conns) conn.send(message);
  }

  closeConnections(code: number, reason: string, filter: (conn: Connection) => boolean = () => true): number {
    let closed = 0;
    for (const conn of [...this.conns]) {
      if (!filter(conn)) continue;
      conn.close(code, reason);
      this.leave(conn);
      closed++;
    }
    return closed;
  }

  private schedulePersist(): void {
    if (this.persistTimer || this.destroyed) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      void this.flush();
    }, this.config.persistDebounceMs);
  }

  /**
   * Writes buffered updates as one merged row, refreshes the SQL projection and
   * compacts when the log is long. Serialized so rows land in order. After a
   * failure the retry writes the whole document, which also keeps a long outage
   * from piling up updates in memory.
   */
  flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.queued) return this.queued;
    this.chain = this.queued = this.chain.then(async () => {
      this.queued = null;
      try {
        if (this.pending.length > 0 || this.rewrite) await this.append();
        if (!this.stale) return;
        const { lists, cards } = readBoard(this.doc);
        await this.db.project(this.boardId, lists, cards);
        this.stale = false;
        const longLog = this.logCount >= this.config.compactAfterUpdates || this.logBytes >= this.config.limits.maxDocBytes;
        if (longLog) await this.compactNow("threshold");
      } catch (error) {
        if (this.destroyed) return;
        if (isBoardGone(error)) {
          this.unsaved = this.rewrite = this.stale = false;
          this.log.warn(`room ${this.boardId}: the board no longer exists, edits dropped`);
          return;
        }
        this.log.error(`room ${this.boardId}: persist failed, retrying`, (error as Error).message);
        setTimeout(() => this.schedulePersist(), 2000).unref();
      }
    });
    return this.chain;
  }

  /**
   * Called after the database was away. It may have come back from a backup that
   * is older than this replica, so the whole document is written again.
   */
  distrustDatabase(): void {
    this.rewrite = true;
    this.schedulePersist();
  }

  /** Writes what is left. False when the database did not take it, so the room must stay. */
  async trySave(): Promise<boolean> {
    await this.flush();
    return !this.unsaved && !this.rewrite && this.pending.length === 0;
  }

  /** Separate from the projection, so a projection that keeps failing never stores the same edits twice. */
  private async append(): Promise<void> {
    const update = this.rewrite ? Y.encodeStateAsUpdate(this.doc) : Y.mergeUpdates(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    this.rewrite = false;
    this.stale = true;
    try {
      await this.db.appendUpdate(this.boardId, update);
    } catch (error) {
      this.rewrite = true;
      this.unsaved = true;
      throw error;
    }
    this.unsaved = false;
    this.logCount++;
    this.logBytes += update.byteLength;
  }

  private async compactNow(reason: string): Promise<void> {
    await this.db.compact(this.boardId, Y.encodeStateAsUpdate(this.doc), reason, this.config.snapshotsToKeep);
    this.logCount = 0;
    this.logBytes = 0;
  }

  /** Flush and compact; used when the room unloads and on shutdown. */
  async persistAndCompact(reason: string): Promise<void> {
    await this.flush();
    if (this.unsaved) throw new Error("the latest edits could not be stored");
    this.chain = this.chain.then(async () => {
      if (this.logCount > 0) await this.compactNow(reason);
    });
    await this.chain;
    await this.activityChain;
  }

  private recordActivities(conn: Connection, items: DerivedActivity[]): void {
    for (const item of items) {
      this.activityChain = this.activityChain.then(async () => {
        const key = item.coalesceKey ? `${conn.user.id}|${item.coalesceKey}` : null;
        try {
          const existing = key ? this.coalesce.get(key) : undefined;
          if (key && existing && existing.at > this.now() - 60_000) {
            existing.at = this.now();
            await this.db.updateActivityData(await existing.id, item.data);
            return;
          }
          const id = this.db.insertActivity(this.boardId, conn.user.id, item.type, item.subjectId, item.data);
          if (key) this.coalesce.set(key, { id, at: this.now() });
          const activity = await this.db.findActivity(this.boardId, await id);
          if (activity) this.broadcastEvent({ type: "activity", activity });
        } catch (error) {
          // Otherwise later edits would keep trying to extend an entry that was never stored.
          if (key) this.coalesce.delete(key);
          if (!this.destroyed) this.log.error(`room ${this.boardId}: activity write failed`, (error as Error).message);
        }
      });
    }
  }

  isIdle(): boolean {
    return this.conns.size === 0;
  }

  destroy(): void {
    this.destroyed = true;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.roomTimer) clearTimeout(this.roomTimer);
    this.awareness.destroy();
    this.doc.destroy();
  }
}
