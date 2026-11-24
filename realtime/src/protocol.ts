import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";

/** Message types on the wire. 0 and 1 match y-websocket so the framing is familiar. */
export const MSG_SYNC = 0;
export const MSG_AWARENESS = 1;
/** Server to client JSON events (notices, comments, activity). */
export const MSG_EVENT = 3;

/** Sub-types inside MSG_SYNC, from y-protocols/sync. */
export const SYNC_STEP1 = 0;
export const SYNC_STEP2 = 1;
export const SYNC_UPDATE = 2;

/** Close codes. 4xxx are application codes the client reacts to. */
export const CLOSE = {
  /** Server restarting or lost its revocation feed: get a new ticket and reconnect. */
  REAUTH: 4001,
  /** Membership or visibility changed: get a new ticket; the API decides again. */
  ACCESS_CHANGED: 4003,
  /** The board was deleted. Do not reconnect. */
  BOARD_GONE: 4004,
  /** Too many messages over the limit. Back off before reconnecting. */
  RATE_LIMITED: 4008,
  /** Too many sockets for this user. */
  TOO_MANY_CONNECTIONS: 4009,
  /** Malformed traffic. */
  PROTOCOL_ERROR: 4400,
} as const;

export type ServerEvent =
  | { type: "hello"; user: { id: number; name: string; color: string }; role: string; clientIdLimit: number }
  | { type: "notice"; code: "rate_limited" | "read_only" | "doc_too_large" | "presence_rejected" }
  | { type: "comments_changed"; cardId: string }
  | { type: "activity"; activity: ActivityPayload };

export type ActivityPayload = {
  id: number;
  type: string;
  subject_id: string | null;
  data: Record<string, unknown>;
  user: { id: number; name: string } | null;
  created_at: string;
};

export function encodeEvent(event: ServerEvent): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_EVENT);
  encoding.writeVarString(encoder, JSON.stringify(event));
  return encoding.toUint8Array(encoder);
}

export function decodeEvent(decoder: decoding.Decoder): ServerEvent {
  return JSON.parse(decoding.readVarString(decoder)) as ServerEvent;
}

/** Peeks at the sync sub-type without consuming the decoder. */
export function peekSyncType(message: Uint8Array): number | null {
  try {
    const decoder = decoding.createDecoder(message);
    const type = decoding.readVarUint(decoder);
    if (type !== MSG_SYNC) return null;
    return decoding.readVarUint(decoder);
  } catch {
    return null;
  }
}

/** Stable colour per user so cursors look the same for everyone. */
export function colorFor(userId: number): string {
  const palette = ["#e11d48", "#2563eb", "#16a34a", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#4d7c0f"];
  return palette[Math.abs(userId) % palette.length]!;
}
