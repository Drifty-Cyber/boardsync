import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import type * as Y from "yjs";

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

export type State = { status: Status; role: Role | null; attempt: number; notice: string | null };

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
};

const OPEN = 1;

/**
 * Keeps one board's Yjs document in sync with the real-time server: fetches a
 * single-use ticket for every attempt (ADR 0004), runs the sync handshake,
 * relays presence, and reconnects with backoff. While disconnected, edits stay
 * in the document (and IndexedDB) and are exchanged in the next handshake.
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
  private state: State = { status: "connecting", role: null, attempt: 0, notice: null };
  private readonly stateListeners = new Set<(s: State) => void>();
  private readonly eventListeners = new Set<(e: ServerEvent) => void>();
  private readonly o: Required<Omit<Options, "createSocket">> & Pick<Options, "createSocket">;

  constructor(options: Options) {
    this.o = {
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
      random: Math.random,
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

    if (type === MSG_SYNC) {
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
    this.o.setTimer(() => {
      this.resyncScheduled = false;
      this.socket?.close(CLOSE.RESYNC, "resync");
    }, 2000);
  }

  private onDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === this || !this.socket || this.socket.readyState !== OPEN) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.socket.send(encoding.toUint8Array(encoder));
  };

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
    this.o.doc.off("update", this.onDocUpdate);
    this.o.awareness.off("update", this.onAwarenessUpdate);
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= OPEN) socket.close(1000, "leaving");
  }
}
