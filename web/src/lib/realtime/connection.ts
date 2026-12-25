import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { splitUpdate } from "./split-update";

/** Wire format shared with realtime/src/protocol.ts. */
export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
export const MSG_EVENT = 3;

export const CLOSE = {
  REAUTH: 4001,
  ACCESS_CHANGED: 4003,
  BOARD_GONE: 4004,
  RATE_LIMITED: 4008,
  TOO_MANY_CONNECTIONS: 4009,
  PROTOCOL_ERROR: 4400,
  /** Client-initiated: reconnect so the handshake resends edits the server dropped. */
  RESYNC: 4100,
} as const;

export type Role = "admin" | "editor" | "viewer";

export type ServerEvent =
  | { type: "hello"; user: { id: number; name: string; color: string }; role: Role }
  | { type: "notice"; code: "rate_limited" | "read_only" | "doc_too_large" | "presence_rejected" }
  | { type: "comments_changed"; cardId: string }
  | { type: "activity"; activity: { id: number; type: string; subject_id: string | null; data: Record<string, unknown>; user: { id: number; name: string } | null; created_at: string } };

export type TicketResult =
  | { ok: true; ticket: string; role: Role }
  | { ok: false; status: number };

export type Status =
  /** Getting a ticket or opening the socket. */
  | "connecting"
  /** Open and the initial handshake is done. */
  | "live"
  /** No connection; edits are kept locally and merge on reconnect. */
  | "offline"
  /** The API says this user can no longer open the board. */
  | "denied"
  /** The board was deleted. */
  | "gone"
  /** The session expired; the user must sign in again. */
  | "signed_out";

/** Edits the server does not have although we are connected. */
export type Unsent =
  /** A large batch is on its way, as fast as the limits allow. */
  | "sending"
  /** The board is at its size limit. Sent again as soon as the server says there is room. */
  | "full"
  /** Something is larger than the server accepts in one message. */
  | "too_large";

export type State = { status: Status; role: Role | null; attempt: number; notice: string | null; unsent: Unsent | null };

/**
 * Limits of realtime/src/config.ts (ADR 0007): 512 KB a frame, 256 KB a second
 * and 1 MB at once. Large batches stay well below, leaving room for live edits.
 */
const PART_BYTES = 128 * 1024;
const MIN_PART_BYTES = 16 * 1024;
const MAX_CONTENT_BYTES = 500 * 1024;
const UPLOAD_BYTES_PER_SECOND = 192 * 1024;
const UPLOAD_BURST_BYTES = 512 * 1024;
/** WebSocket close code for a frame over the server's limit. */
const FRAME_TOO_LARGE = 1009;
const MAX_FRAME_REFUSALS = 3;

/**
 * Reconnect delay. Exponential with full jitter, capped at 30 s, so a server
 * restart does not get every tab back in the same instant. Re-authorization
 * closes reconnect almost at once; rate-limit closes back off hard.
 */
export function reconnectDelay(attempt: number, closeCode: number | null, random: () => number = Math.random): number {
  if (closeCode === CLOSE.ACCESS_CHANGED || closeCode === CLOSE.REAUTH) return 100 + Math.floor(random() * 400);
  if (closeCode === CLOSE.RESYNC) return 1000 + Math.floor(random() * 1000);
  if (closeCode === CLOSE.RATE_LIMITED || closeCode === CLOSE.TOO_MANY_CONNECTIONS) return 10_000 + Math.floor(random() * 10_000);
  const cap = Math.min(30_000, 500 * 2 ** Math.min(attempt, 10));
  return 250 + Math.floor(random() * cap);
}

/** Terminal closes stop reconnecting. */
export function isTerminal(closeCode: number | null): boolean {
  return closeCode === CLOSE.BOARD_GONE;
}

type WebSocketLike = {
  binaryType: string;
  readyState: number;
  readonly bufferedAmount?: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
};

export type Options = {
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  boardId: string;
  url: string;
  fetchTicket: () => Promise<TicketResult>;
  createSocket?: (url: string) => WebSocketLike;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  random?: () => number;
  now?: () => number;
};

const OPEN = 1;

/**
 * Keeps one board's Yjs document in sync with the real-time server: fetches a
 * single-use ticket for every attempt (ADR 0004), runs the sync handshake,
 * relays presence, and reconnects with backoff. While disconnected, edits stay
 * in the document (and IndexedDB) and are exchanged in the next handshake, in
 * parts when there are many.
 */
export class BoardConnection {
  private socket: WebSocketLike | null = null;
  private timer: unknown = null;
  private stopped = false;
  private started = false;
  /** Bumped on every start/stop so a stale in-flight attempt cannot open a second socket. */
  private generation = 0;
  private lastClose: number | null = null;
  private resyncScheduled = false;
  /** Parts not sent yet, in order. Null when nothing is being sent in parts. */
  private parts: Uint8Array[] | null = null;
  private uploadTimer: unknown = null;
  /** What the server has once `parts` is through. Null until the server has said what it has. */
  private sentVector: Uint8Array | null = null;
  /** Local edits made while `parts` was being sent; they follow after it. */
  private dirty = false;
  /** Why local edits are being kept back, if they are. */
  private hold: "full" | "too_large" | null = null;
  private budget = UPLOAD_BURST_BYTES;
  private budgetAt = 0;
  private partBytes = PART_BYTES;
  private frameRefusals = 0;
  private state: State = { status: "connecting", role: null, attempt: 0, notice: null, unsent: null };
  private readonly stateListeners = new Set<(s: State) => void>();
  private readonly eventListeners = new Set<(e: ServerEvent) => void>();
  private readonly o: Required<Omit<Options, "createSocket">> & Pick<Options, "createSocket">;

  constructor(options: Options) {
    this.o = {
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      random: Math.random,
      now: Date.now,
      ...options,
    };
  }

  get current(): State {
    return this.state;
  }

  subscribe(listener: (s: State) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  onEvent(listener: (e: ServerEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  private set(patch: Partial<State>): void {
    this.state = { ...this.state, ...patch };
    for (const l of this.stateListeners) l(this.state);
  }

  start(): void {
    if (!this.stopped && this.started) return;
    this.started = true;
    this.stopped = false;
    this.generation++;
    this.o.doc.on("update", this.onDocUpdate);
    this.o.awareness.on("update", this.onAwarenessUpdate);
    this.set({ status: "connecting", attempt: 0 });
    void this.connect();
  }

  /** Called when the browser regains network: try now instead of waiting out the backoff. */
  reconnectNow(): void {
    if (this.stopped || this.socket || ["denied", "gone", "signed_out"].includes(this.state.status)) return;
    if (this.timer) this.o.clearTimer(this.timer);
    this.timer = null;
    void this.connect();
  }

  private async connect(): Promise<void> {
    const generation = this.generation;
    if (this.stopped) return;
    this.set({ status: this.state.attempt === 0 ? "connecting" : "offline" });

    let ticket: TicketResult;
    try {
      ticket = await this.o.fetchTicket();
    } catch {
      ticket = { ok: false, status: 0 };
    }
    if (this.stopped || generation !== this.generation) return;

    if (!ticket.ok) {
      if (ticket.status === 401) return this.set({ status: "signed_out" });
      // The API answers 404 for boards the user cannot see. Anything else (403 from a
      // proxy check, 5xx, network) is retried rather than treated as lost access.
      if (ticket.status === 404) return this.set({ status: "denied" });
      return this.retry(null);
    }

    this.set({ role: ticket.role });
    const url = `${this.o.url.replace(/\/+$/, "")}/boards/${this.o.boardId}?ticket=${encodeURIComponent(ticket.ticket)}`;
    const socket = this.o.createSocket ? this.o.createSocket(url) : (new WebSocket(url) as unknown as WebSocketLike);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    // The server counts bytes per socket.
    this.budget = UPLOAD_BURST_BYTES;
    this.budgetAt = this.o.now();

    socket.onopen = () => {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeSyncStep1(encoder, this.o.doc);
      socket.send(encoding.toUint8Array(encoder));
      if (this.o.awareness.getLocalState() !== null) this.sendAwareness([this.o.doc.clientID]);
    };
    socket.onmessage = (event) => {
      const data = event.data instanceof ArrayBuffer ? new Uint8Array(event.data) : (event.data as Uint8Array);
      this.receive(data);
    };
    socket.onerror = () => undefined;
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.lastClose = event.code;
      this.resetUpload();
      if (event.code === FRAME_TOO_LARGE) {
        // Sending the same thing again would end the same way: use smaller parts, then stop trying.
        this.partBytes = Math.max(MIN_PART_BYTES, this.partBytes / 2);
        if (++this.frameRefusals >= MAX_FRAME_REFUSALS) this.keepBack("too_large");
      }
      // Peers' cursors are stale once we are disconnected.
      const others = [...this.o.awareness.getStates().keys()].filter((id) => id !== this.o.doc.clientID);
      awarenessProtocol.removeAwarenessStates(this.o.awareness, others, this);
      if (isTerminal(event.code)) return this.set({ status: "gone" });
      this.retry(event.code);
    };
  }

  private retry(closeCode: number | null): void {
    if (this.stopped) return;
    const attempt = this.state.attempt + 1;
    this.set({ status: "offline", attempt });
    this.timer = this.o.setTimer(() => {
      this.timer = null;
      void this.connect();
    }, reconnectDelay(attempt, closeCode ?? this.lastClose, this.o.random));
    this.lastClose = null;
  }

  private receive(message: Uint8Array): void {
    let decoder: decoding.Decoder;
    let type: number;
    try {
      decoder = decoding.createDecoder(message);
      type = decoding.readVarUint(decoder);
    } catch {
      return;
    }

    if (type === MSG_SYNC && decoding.peekVarUint(decoder) === syncProtocol.messageYjsSyncStep1) {
      decoding.readVarUint(decoder);
      this.sendMissing(decoding.readVarUint8Array(decoder));
    } else if (type === MSG_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      const sub = syncProtocol.readSyncMessage(decoder, encoder, this.o.doc, this);
      if (encoding.length(encoder) > 1) this.socket?.send(encoding.toUint8Array(encoder));
      if (sub === syncProtocol.messageYjsSyncStep2 && this.state.status !== "live") {
        this.set({ status: "live", attempt: 0, notice: null });
      }
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.o.awareness, decoding.readVarUint8Array(decoder), this);
    } else if (type === MSG_EVENT) {
      let event: ServerEvent;
      try {
        event = JSON.parse(decoding.readVarString(decoder)) as ServerEvent;
      } catch {
        return;
      }
      if (event.type === "hello") this.set({ role: event.role });
      if (event.type === "notice") this.set({ notice: event.code });
      if (event.type === "notice" && event.code === "rate_limited") this.scheduleResync();
      if (event.type === "notice" && event.code === "doc_too_large" && this.hold === null) this.keepBack("full");
      for (const l of this.eventListeners) l(event);
    }
  }

  /**
   * The server dropped some of our updates (ADR 0007). Our replica is ahead of
   * it, so after a pause reconnect: the handshake sends whatever it is missing.
   */
  private scheduleResync(): void {
    if (this.resyncScheduled) return;
    this.resyncScheduled = true;
    // A part may be missing now, so the rest would be of no use.
    if (this.parts) this.resetUpload();
    this.o.setTimer(() => {
      this.resyncScheduled = false;
      this.socket?.close(CLOSE.RESYNC, "resync");
    }, 2000);
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    // Before the server has said what it has, there is nothing to do: the answer will include this edit.
    if (origin === this || this.socket?.readyState !== OPEN || !this.sentVector) return;
    if (this.hold) {
      // On a full board, deleting text is how people make room. A leading 0 means no new content.
      if (this.hold === "full" && update[0] === 0) this.sendUpdate(update);
    } else if (this.parts) {
      this.dirty = true;
    } else if (update.byteLength > this.partBytes || this.shortBy(update.byteLength) > 0) {
      this.send(update);
    } else {
      this.sendUpdate(update);
    }
  };

  /** How many bytes over the server's rate limit a message of this size would be right now. */
  private shortBy(bytes: number): number {
    const now = this.o.now();
    this.budget = Math.min(UPLOAD_BURST_BYTES, this.budget + ((now - this.budgetAt) / 1000) * UPLOAD_BYTES_PER_SECOND);
    this.budgetAt = now;
    return bytes - this.budget;
  }

  private sendUpdate(update: Uint8Array): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const message = encoding.toUint8Array(encoder);
    this.budget -= message.byteLength;
    this.socket?.send(message);
  }

  /** Answers the server's sync step 1, on joining and when a full board has room again. */
  private sendMissing(serverVector: Uint8Array): void {
    if (this.hold === "full") {
      this.hold = null;
      this.set({ notice: null, unsent: null });
    }
    if (this.hold) {
      this.sentVector = serverVector;
      return;
    }
    this.resetUpload();
    this.send(Y.encodeStateAsUpdate(this.o.doc, serverVector));
  }

  /** Sends an update that may be large. Everything in the document now counts as sent afterwards. */
  private send(update: Uint8Array): void {
    this.sentVector = Y.encodeStateVector(this.o.doc);
    this.dirty = false;
    const { parts, complete } = splitUpdate(update, this.partBytes, MAX_CONTENT_BYTES);
    if (!complete) return this.keepBack("too_large");
    this.parts = parts;
    this.sendParts();
  }

  /** Sends as much as the server's limits and the network allow, and comes back for the rest. */
  private sendParts = (): void => {
    this.uploadTimer = null;
    while (this.parts && this.parts.length > 0) {
      if (this.socket?.readyState !== OPEN) return;
      const short = this.shortBy(this.parts[0]!.byteLength);
      // On a slow connection, queueing more would only delay the answers to the server's pings.
      const wait = (this.socket.bufferedAmount ?? 0) > this.partBytes ? 200 : short > 0 ? Math.ceil((short / UPLOAD_BYTES_PER_SECOND) * 1000) : 0;
      if (wait > 0) {
        if (this.state.unsent === null) this.set({ unsent: "sending" });
        this.uploadTimer = this.o.setTimer(this.sendParts, wait);
        return;
      }
      this.sendUpdate(this.parts.shift()!);
    }
    if (!this.parts) return;
    this.parts = null;
    if (this.dirty && this.sentVector) return this.send(Y.encodeStateAsUpdate(this.o.doc, this.sentVector));
    if (this.state.unsent) this.set({ unsent: null });
  };

  private resetUpload(): void {
    if (this.uploadTimer) this.o.clearTimer(this.uploadTimer);
    this.uploadTimer = null;
    this.parts = null;
    this.sentVector = null;
    this.dirty = false;
    if (this.hold === "full") this.hold = null;
    if (this.state.unsent && this.hold === null) this.set({ unsent: null });
  }

  /** Edits stay in the document and IndexedDB; the user is told why they do not go out. */
  private keepBack(reason: "full" | "too_large"): void {
    const vector = this.sentVector;
    this.resetUpload();
    this.sentVector = vector;
    this.hold = reason;
    this.set({ unsent: reason });
  }

  private onAwarenessUpdate = ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin === this) return;
    const mine = [...added, ...updated, ...removed].filter((id) => id === this.o.doc.clientID);
    if (mine.length > 0) this.sendAwareness(mine);
  };

  private sendAwareness(ids: number[]): void {
    if (!this.socket || this.socket.readyState !== OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.o.awareness, ids));
    this.socket.send(encoding.toUint8Array(encoder));
  }

  /** Disconnects and stops reconnecting. The connection can be started again. */
  stop(): void {
    this.stopped = true;
    this.generation++;
    if (this.timer) this.o.clearTimer(this.timer);
    this.timer = null;
    this.resetUpload();
    this.o.doc.off("update", this.onDocUpdate);
    this.o.awareness.off("update", this.onAwarenessUpdate);
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= OPEN) socket.close(1000, "leaving");
  }
}
