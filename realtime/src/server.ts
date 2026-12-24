import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { isUuid } from "./board-schema.js";
import { clientIp } from "./client-ip.js";
import type { Config } from "./config.js";
import type { Database, TicketClaims } from "./db.js";
import { CLOSE, colorFor } from "./protocol.js";
import { KeyedLimiter } from "./rate-limit.js";
import { Connection, Room } from "./room.js";

type Logger = Pick<Console, "info" | "warn" | "error">;

const TICKET = /^[0-9a-f]{64}$/;
const PATH = /^\/boards\/([0-9a-f-]{36})$/i;

/** Events the API sends through NOTIFY (ADR 0005), validated before use. */
export type ApiEvent =
  | { type: "access_changed"; board_id: string; user_id: number | null }
  | { type: "board_deleted"; board_id: string }
  | { type: "comments_changed"; board_id: string; card_id: string }
  | { type: "activity_added"; board_id: string; activity_id: number };

export function parseApiEvent(payload: string): ApiEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const e = data as Record<string, unknown>;
  if (!isUuid(e.board_id)) return null;
  switch (e.type) {
    case "access_changed":
      if (e.user_id !== null && !(Number.isInteger(e.user_id) && (e.user_id as number) > 0)) return null;
      return { type: "access_changed", board_id: e.board_id, user_id: (e.user_id as number | null) ?? null };
    case "board_deleted":
      return { type: "board_deleted", board_id: e.board_id };
    case "comments_changed":
      return isUuid(e.card_id) ? { type: "comments_changed", board_id: e.board_id, card_id: e.card_id } : null;
    case "activity_added":
      return Number.isInteger(e.activity_id) && (e.activity_id as number) > 0
        ? { type: "activity_added", board_id: e.board_id, activity_id: e.activity_id as number }
        : null;
    default:
      return null;
  }
}

/** An upgrade that is authenticating or loading, so not yet in any room that revocation could close. */
type PendingUpgrade = { boardId: string; userId: number | null; revoked: boolean };

export class RealtimeServer {
  readonly http: Server;
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Promise<Room>>();
  private readonly loaded = new Map<string, Room>();
  private readonly unloading = new Map<string, Promise<void>>();
  private readonly userSockets = new Map<number, number>();
  private readonly pendingUpgrades = new Set<PendingUpgrade>();
  private readonly upgradeLimiter: KeyedLimiter;
  private heartbeat: NodeJS.Timeout | null = null;
  private closing = false;

  constructor(
    private readonly config: Config,
    private readonly db: Database,
    private readonly log: Logger = console,
    private readonly now: () => number = Date.now,
  ) {
    this.upgradeLimiter = new KeyedLimiter(2, 30, 10_000, now);
    this.http = createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(JSON.stringify({ ok: true, rooms: this.loaded.size }));
        return;
      }
      res.writeHead(404).end();
    });
    this.wss = new WebSocketServer({ noServer: true, maxPayload: config.limits.maxFrameBytes, perMessageDeflate: false });
    this.http.on("upgrade", (req, socket, head) => {
      void this.handleUpgrade(req, socket, head);
    });
  }

  async listen(port = this.config.port, host = this.config.host): Promise<AddressInfo> {
    await new Promise<void>((resolve) => this.http.listen(port, host, resolve));
    this.heartbeat = setInterval(() => this.ping(), 30_000);
    this.heartbeat.unref();
    return this.http.address() as AddressInfo;
  }

  private reject(socket: Duplex, status: number, text: string): void {
    if (socket.destroyed) return;
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  /**
   * Authentication happens before the upgrade completes (ADR 0004), so an
   * unauthenticated client never gets a socket. URLs are never logged because
   * they carry tickets.
   */
  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on("error", () => undefined);
    if (this.closing) return this.reject(socket, 503, "Service Unavailable");

    const ip = clientIp(req.socket.remoteAddress, req.headers["x-forwarded-for"], this.config.trustedProxies);
    if (!this.upgradeLimiter.take(ip)) return this.reject(socket, 429, "Too Many Requests");

    const origin = req.headers.origin;
    if (!origin || !this.config.allowedOrigins.includes(origin)) return this.reject(socket, 403, "Forbidden");

    const url = new URL(req.url ?? "/", "http://localhost");
    const boardId = PATH.exec(url.pathname)?.[1]?.toLowerCase();
    const ticket = url.searchParams.get("ticket") ?? "";
    if (!boardId || !isUuid(boardId) || !TICKET.test(ticket)) return this.reject(socket, 401, "Unauthorized");

    // Registered before the ticket is consumed, so no revocation can slip in between.
    const pending: PendingUpgrade = { boardId, userId: null, revoked: false };
    this.pendingUpgrades.add(pending);
    try {
      await this.authorize(req, socket, head, ticket, pending);
    } finally {
      this.pendingUpgrades.delete(pending);
    }
  }

  private async authorize(req: IncomingMessage, socket: Duplex, head: Buffer, ticket: string, pending: PendingUpgrade): Promise<void> {
    const { boardId } = pending;
    let claims: TicketClaims | null;
    try {
      claims = await this.db.consumeTicket(ticket, boardId);
    } catch (error) {
      this.log.error("ticket check failed", (error as Error).message);
      return this.reject(socket, 503, "Service Unavailable");
    }
    if (!claims) return this.reject(socket, 401, "Unauthorized");
    pending.userId = claims.userId;

    const count = this.userSockets.get(claims.userId) ?? 0;
    if (count >= this.config.limits.maxConnectionsPerUser) return this.reject(socket, 429, "Too Many Requests");
    this.userSockets.set(claims.userId, count + 1);
    const release = once(() => {
      const left = (this.userSockets.get(claims.userId) ?? 1) - 1;
      if (left <= 0) this.userSockets.delete(claims.userId);
      else this.userSockets.set(claims.userId, left);
    });

    let room: Room;
    try {
      room = await this.room(boardId);
    } catch (error) {
      release();
      this.log.error(`room ${boardId}: load failed`, (error as Error).message);
      return this.reject(socket, 503, "Service Unavailable");
    }
    // No await from here to room.join (ws upgrades synchronously), so nothing can be missed.
    if (pending.revoked || socket.destroyed) {
      release();
      room.unloadWhenIdle();
      return this.reject(socket, 401, "Unauthorized");
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(ws, room, claims, release));
  }

  private attach(ws: WebSocket, room: Room, claims: TicketClaims, release: () => void): void {
    const conn = new Connection(
      ws,
      { id: claims.userId, name: claims.userName, color: colorFor(claims.userId) },
      claims.role,
      this.config,
      this.now,
    );
    ws.on("pong", () => {
      conn.alive = true;
    });
    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (!isBinary) {
        conn.close(CLOSE.PROTOCOL_ERROR, "binary frames only");
        return;
      }
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      if (!room.handleMessage(conn, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))) {
        conn.close(CLOSE.PROTOCOL_ERROR, "malformed message");
      }
    });
    ws.on("close", () => {
      room.leave(conn);
      release();
    });
    ws.on("error", () => undefined);
    room.join(conn);
  }

  /** Loads each room once even when several sockets arrive together. */
  private room(boardId: string): Promise<Room> {
    const unloading = this.unloading.get(boardId);
    if (unloading) return unloading.then(() => this.room(boardId));
    let pending = this.rooms.get(boardId);
    if (!pending) {
      pending = Room.load(boardId, this.db, this.config, (room) => void this.unload(room), this.log, this.now).then(
        (room) => {
          this.loaded.set(boardId, room);
          return room;
        },
        (error: unknown) => {
          this.rooms.delete(boardId);
          throw error;
        },
      );
      this.rooms.set(boardId, pending);
    }
    return pending;
  }

  private async unload(room: Room): Promise<void> {
    const boardId = room.boardId;
    if (!room.isIdle() || this.loaded.get(boardId) !== room) return;
    // While the database is away this replica may be the only copy of the latest edits.
    const saved = await room.trySave();
    if (!room.isIdle() || this.loaded.get(boardId) !== room) return;
    if (!saved) return room.unloadWhenIdle();
    this.loaded.delete(boardId);
    const done = room
      .persistAndCompact("unload")
      .catch((error: unknown) => this.log.error(`room ${boardId}: final persist failed`, (error as Error).message))
      .finally(() => room.destroy());
    // A socket arriving mid-unload waits for the final write, then gets a freshly
    // loaded room, never the one being destroyed.
    this.rooms.delete(boardId);
    this.unloading.set(boardId, done);
    await done;
    this.unloading.delete(boardId);
  }

  /** Loaded room, if any. Events for boards nobody has open need no action. */
  peek(boardId: string): Room | undefined {
    return this.loaded.get(boardId);
  }

  private revokePending(matches: (upgrade: PendingUpgrade) => boolean): void {
    for (const upgrade of this.pendingUpgrades) if (matches(upgrade)) upgrade.revoked = true;
  }

  async handleApiEvent(event: ApiEvent): Promise<void> {
    // Before the room check: a first visitor's room is still loading.
    if (event.type === "access_changed") {
      this.revokePending(
        (p) => p.boardId === event.board_id && (event.user_id === null || p.userId === null || p.userId === event.user_id),
      );
    } else if (event.type === "board_deleted") {
      this.revokePending((p) => p.boardId === event.board_id);
    }
    const room = this.loaded.get(event.board_id);
    if (!room) return;
    switch (event.type) {
      case "access_changed":
        room.closeConnections(CLOSE.ACCESS_CHANGED, "access changed", (c) => event.user_id === null || c.user.id === event.user_id);
        return;
      case "board_deleted":
        room.closeConnections(CLOSE.BOARD_GONE, "board deleted");
        this.loaded.delete(event.board_id);
        this.rooms.delete(event.board_id);
        room.destroy();
        return;
      case "comments_changed":
        room.broadcastEvent({ type: "comments_changed", cardId: event.card_id });
        return;
      case "activity_added": {
        const activity = await this.db.findActivity(event.board_id, event.activity_id);
        if (activity) room.broadcastEvent({ type: "activity", activity });
        return;
      }
    }
  }

  /** After the database was away: revocations may have been missed, so every socket must re-authorize. */
  reauthorizeAll(reason: string): void {
    this.revokePending(() => true);
    for (const room of this.loaded.values()) {
      room.closeConnections(CLOSE.REAUTH, reason);
      room.distrustDatabase();
    }
  }

  private ping(): void {
    for (const room of this.loaded.values()) {
      for (const conn of room.conns) {
        if (!conn.alive) {
          conn.ws.terminate();
          continue;
        }
        conn.alive = false;
        conn.ws.ping();
      }
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    if (this.heartbeat) clearInterval(this.heartbeat);
    const rooms = [...this.loaded.values()];
    for (const room of rooms) room.closeConnections(CLOSE.REAUTH, "server restarting");
    await Promise.all(
      rooms.map(async (room) => {
        try {
          await room.persistAndCompact("shutdown");
        } catch (error) {
          this.log.error(`room ${room.boardId}: shutdown persist failed`, (error as Error).message);
        }
        room.destroy();
      }),
    );
    this.loaded.clear();
    this.rooms.clear();
    for (const client of this.wss.clients) client.terminate();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.http.close(() => resolve()));
  }
}

function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    fn();
  };
}
