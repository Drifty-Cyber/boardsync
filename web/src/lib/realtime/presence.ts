import type { Awareness } from "y-protocols/awareness";

/**
 * Presence comes from other browsers via the server, which rewrites the
 * identity (ADR 0004). It is still validated here before rendering, so a bug
 * or a compromised relay cannot inject odd values into styles or text.
 */

export type Peer = {
  clientId: number;
  user: { id: number; name: string; color: string };
  cursor: { x: number; y: number } | null;
  selection: { cardId: string | null; field: "title" | "description" | null };
};

const COLOR = /^#[0-9a-f]{6}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function finite(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

export function readPeer(clientId: number, raw: unknown): Peer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const state = raw as Record<string, unknown>;
  const user = state.user as Record<string, unknown> | undefined;
  if (!user || !Number.isSafeInteger(user.id) || typeof user.name !== "string" || typeof user.color !== "string" || !COLOR.test(user.color)) {
    return null;
  }

  const c = state.cursor as Record<string, unknown> | null | undefined;
  const cursor = c && finite(c.x) && finite(c.y) ? { x: c.x, y: c.y } : null;

  const s = state.selection as Record<string, unknown> | undefined;
  const selection = {
    cardId: s && UUID.test(String(s.cardId)) ? String(s.cardId) : null,
    field: s?.field === "title" || s?.field === "description" ? s.field : null,
  } as Peer["selection"];

  return { clientId, user: { id: user.id as number, name: user.name.slice(0, 80), color: user.color }, cursor, selection };
}

/** Everyone except this tab, validated. */
export function readPeers(awareness: Awareness): Peer[] {
  const peers: Peer[] = [];
  awareness.getStates().forEach((state, clientId) => {
    if (clientId === awareness.clientID) return;
    const peer = readPeer(clientId, state);
    if (peer) peers.push(peer);
  });
  return peers.sort((a, b) => a.user.name.localeCompare(b.user.name) || a.clientId - b.clientId);
}

/** One avatar per person, even with several tabs open. */
export function uniqueUsers(peers: Peer[]): Peer["user"][] {
  const seen = new Map<number, Peer["user"]>();
  for (const p of peers) if (!seen.has(p.user.id)) seen.set(p.user.id, p.user);
  return [...seen.values()];
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts.length > 1 ? (parts.at(-1)?.[0] ?? "") : "")).toUpperCase();
}

/**
 * Leading-edge throttle for cursor updates: at most one per `ms`, and the
 * last position is always sent so remote cursors come to rest correctly.
 */
export function throttle<A extends unknown[]>(fn: (...args: A) => void, ms: number, now: () => number = Date.now) {
  let last = Number.NEGATIVE_INFINITY;
  let pending: A | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  return (...args: A) => {
    const t = now();
    if (t - last >= ms) {
      last = t;
      fn(...args);
      return;
    }
    pending = args;
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        last = now();
        if (pending) fn(...pending);
        pending = null;
      }, ms - (t - last));
    }
  };
}
