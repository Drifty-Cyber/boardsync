"use client";

import { useCallback, useSyncExternalStore } from "react";
import type { Awareness } from "y-protocols/awareness";
import { initials, readPeers, uniqueUsers, type Peer } from "@/lib/realtime/presence";

const cache = new WeakMap<Awareness, Peer[]>();
const NO_PEERS: Peer[] = [];

/** Peers on this board, re-read whenever presence actually changes. */
export function usePeers(awareness: Awareness): Peer[] {
  const subscribe = useCallback(
    (notify: () => void) => {
      const onChange = () => {
        cache.delete(awareness);
        notify();
      };
      awareness.on("change", onChange);
      return () => awareness.off("change", onChange);
    },
    [awareness],
  );
  const snapshot = useCallback(() => {
    let peers = cache.get(awareness);
    if (!peers) {
      peers = readPeers(awareness);
      cache.set(awareness, peers);
    }
    return peers;
  }, [awareness]);
  return useSyncExternalStore(subscribe, snapshot, () => NO_PEERS);
}

export function Avatar({ user, size = 28 }: { user: Peer["user"]; size?: number }) {
  return (
    <span
      title={user.name}
      aria-label={user.name}
      className="inline-flex shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white ring-2 ring-white dark:ring-neutral-900"
      style={{ backgroundColor: user.color, width: size, height: size }}
    >
      {initials(user.name)}
    </span>
  );
}

export function PresenceAvatars({ peers, me }: { peers: Peer[]; me: { id: number; name: string } }) {
  const others = uniqueUsers(peers).filter((u) => u.id !== me.id);
  return (
    <div className="flex items-center gap-2" data-testid="presence">
      <div className="flex -space-x-2">
        {others.slice(0, 6).map((u) => (
          <Avatar key={u.id} user={u} />
        ))}
      </div>
      <span className="text-xs text-neutral-500">
        {others.length === 0 ? "Only you here" : `${others.length} other${others.length === 1 ? "" : "s"} viewing`}
      </span>
    </div>
  );
}

/** Remote mouse pointers, drawn in board content coordinates so they scroll with the board. */
export function CursorLayer({ peers }: { peers: Peer[] }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 z-20 overflow-visible">
      {peers
        .filter((p) => p.cursor)
        .map((p) => (
          <div
            key={p.clientId}
            data-testid="remote-cursor"
            className="absolute top-0 left-0 transition-transform duration-75 ease-linear"
            style={{ transform: `translate(${p.cursor!.x}px, ${p.cursor!.y}px)` }}
          >
            <svg width="16" height="20" viewBox="0 0 16 20" className="drop-shadow">
              <path d="M1 1 L1 16 L5 12 L8 19 L11 18 L8 11 L14 11 Z" fill={p.user.color} stroke="white" strokeWidth="1" />
            </svg>
            <span className="ml-3 rounded px-1.5 py-0.5 text-[11px] whitespace-nowrap text-white" style={{ backgroundColor: p.user.color }}>
              {p.user.name}
            </span>
          </div>
        ))}
    </div>
  );
}

/** Who has each card open, for the coloured ring on card tiles. */
export function viewersByCard(peers: Peer[]): Map<string, Peer["user"][]> {
  const map = new Map<string, Peer["user"][]>();
  for (const p of peers) {
    if (!p.selection.cardId) continue;
    const list = map.get(p.selection.cardId) ?? [];
    if (!list.some((u) => u.id === p.user.id)) list.push(p.user);
    map.set(p.selection.cardId, list);
  }
  return map;
}
