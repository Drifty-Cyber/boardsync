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
import type { Database } from "./db.js";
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

function isWellFormedUpdate(message: Uint8Array): boolean {
  try {
    const decoder = decoding.createDecoder(message);
    decoding.readVarUint(decoder); // message type
    decoding.readVarUint(decoder); // sync sub-type
    const update = decoding.readVarUint8Array(decoder);
    if (decoding.hasContent(decoder)) return false;
    Y.decodeUpdate(update);
    return true;
  } catch {
    return false;
  }
}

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
  private persistTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private chain: Promise<void> = Promise.resolve();
  private activityChain: Promise<void> = Promise.resolve();
  private logCount = 0;
  private docBytes = 0;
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

      this.docBytes += update.byteLength;
      this.pending.push(update);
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

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    conn.send(encoding.toUint8Array(encoder));

    const states = Array.from(this.awareness.getStates().keys());
    if (states.length > 0) {
      const aw = encoding.createEncoder();
      encoding.writeVarUint(aw, MSG_AWARENESS);
      encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(this.awareness, states));
      conn.send(encoding.toUint8Array(aw));
    }
  }

  leave(conn: Connection): void {
    if (!this.conns.delete(conn)) return;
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
      if (writes && this.docBytes + message.byteLength > this.config.limits.maxDocBytes) {
        conn.notice("doc_too_large");
        return true;
      }

      // Yjs logs and swallows malformed updates, so validate first and close
      // the socket instead of silently accepting garbage.
      if (writes && !isWellFormedUpdate(message)) {
        this.log.warn(`room ${this.boardId}: rejected malformed update from user ${conn.user.id}`);
        return false;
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
   * compacts when the log is long. Serialized so rows land in order.
   */
  flush(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.chain = this.chain.then(async () => {
      if (this.pending.length === 0) return;
      const batch = this.pending;
      this.pending = [];
      try {
        await this.db.appendUpdate(this.boardId, Y.mergeUpdates(batch));
        this.logCount++;
        const { lists, cards } = readBoard(this.doc);
        await this.db.project(this.boardId, lists, cards);
        if (this.logCount >= this.config.compactAfterUpdates) await this.compactNow("threshold");
      } catch (error) {
        if (this.destroyed) return;
        // Keep the updates and try again; connected clients also still hold them.
        this.pending = [...batch, ...this.pending];
        this.log.error(`room ${this.boardId}: persist failed, retrying`, (error as Error).message);
        setTimeout(() => this.schedulePersist(), 2000).unref();
      }
    });
    return this.chain;
  }

  private async compactNow(reason: string): Promise<void> {
    await this.db.compact(this.boardId, Y.encodeStateAsUpdate(this.doc), reason, this.config.snapshotsToKeep);
    this.logCount = 0;
  }

  /** Flush and compact; used when the room unloads and on shutdown. */
  async persistAndCompact(reason: string): Promise<void> {
    await this.flush();
    this.chain = this.chain.then(async () => {
      if (this.logCount > 0) await this.compactNow(reason);
    });
    await this.chain;
    await this.activityChain;
  }

  private recordActivities(conn: Connection, items: DerivedActivity[]): void {
    for (const item of items) {
      this.activityChain = this.activityChain.then(async () => {
        try {
          const key = item.coalesceKey ? `${conn.user.id}|${item.coalesceKey}` : null;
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
    this.awareness.destroy();
    this.doc.destroy();
  }
}
