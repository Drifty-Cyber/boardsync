import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { isUuid } from "./board-schema.js";

/**
 * Presence is client-authored, so a raw relay would let anyone claim another
 * user's name or overwrite another socket's cursor. Every awareness update is
 * decoded, filtered and re-encoded here before it is applied or relayed:
 *
 * - a socket may only speak for Yjs client ids it owns (first come, capped);
 * - the `user` field is replaced with the authenticated identity;
 * - only known fields with valid types survive (cursor, selection);
 * - oversized states are rejected.
 */

export type Identity = { id: number; name: string; color: string };

export type PresenceState = {
  user: Identity;
  cursor?: { x: number; y: number } | null;
  selection?: { cardId: string | null; field?: "title" | "description" | null };
};

export type GuardResult = { update: Uint8Array | null; rejected: number; claimed: number[] };

export const MAX_CLIENT_IDS_PER_SOCKET = 4;

function clamp(n: unknown, min: number, max: number): number | null {
  return typeof n === "number" && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null;
}

export function sanitizeState(raw: unknown, identity: Identity): PresenceState | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const state: PresenceState = { user: identity };

  if (input.cursor === null) {
    state.cursor = null;
  } else if (typeof input.cursor === "object") {
    const c = input.cursor as Record<string, unknown>;
    const x = clamp(c.x, -100_000, 100_000);
    const y = clamp(c.y, -100_000, 100_000);
    if (x !== null && y !== null) state.cursor = { x: Math.round(x), y: Math.round(y) };
  }

  if (typeof input.selection === "object" && input.selection !== null) {
    const s = input.selection as Record<string, unknown>;
    const field = s.field === "title" || s.field === "description" ? s.field : null;
    state.selection = { cardId: isUuid(s.cardId) ? s.cardId : null, field };
  }

  return state;
}

/**
 * @param owners  clientId -> socket key, shared by every socket in the room
 * @param socket  key of the socket that sent the update
 */
export function guardAwarenessUpdate(
  update: Uint8Array,
  socket: string,
  owners: Map<number, string>,
  owned: Set<number>,
  identity: Identity,
  maxStateBytes: number,
): GuardResult {
  const decoder = decoding.createDecoder(update);
  const encoder = encoding.createEncoder();
  let kept = 0;
  let rejected = 0;
  const claimed: number[] = [];
  const entries: Array<{ clientId: number; clock: number; json: string }> = [];

  try {
    const count = decoding.readVarUint(decoder);
    if (count > 16) return { update: null, rejected: count, claimed };

    for (let i = 0; i < count; i++) {
      const clientId = decoding.readVarUint(decoder);
      const clock = decoding.readVarUint(decoder);
      const json = decoding.readVarString(decoder);

      const owner = owners.get(clientId);
      if (owner !== undefined && owner !== socket) {
        rejected++;
        continue;
      }
      if (owner === undefined) {
        if (owned.size >= MAX_CLIENT_IDS_PER_SOCKET) {
          rejected++;
          continue;
        }
        owners.set(clientId, socket);
        owned.add(clientId);
        claimed.push(clientId);
      }

      if (json.length > maxStateBytes) {
        rejected++;
        continue;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(json);
      } catch {
        rejected++;
        continue;
      }

      // null means "this client left"; keep it so peers remove the cursor.
      const state = parsed === null ? null : sanitizeState(parsed, identity);
      if (parsed !== null && state === null) {
        rejected++;
        continue;
      }
      entries.push({ clientId, clock, json: JSON.stringify(state) });
      kept++;
    }
  } catch {
    return { update: null, rejected: rejected + 1, claimed };
  }

  if (kept === 0) return { update: null, rejected, claimed };

  encoding.writeVarUint(encoder, entries.length);
  for (const entry of entries) {
    encoding.writeVarUint(encoder, entry.clientId);
    encoding.writeVarUint(encoder, entry.clock);
    encoding.writeVarString(encoder, entry.json);
  }
  return { update: encoding.toUint8Array(encoder), rejected, claimed };
}
