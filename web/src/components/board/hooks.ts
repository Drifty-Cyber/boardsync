"use client";

import { useCallback, useSyncExternalStore } from "react";
import type * as Y from "yjs";
import { readBoard, type BoardView } from "@/lib/board/model";
import type { BoardConnection, State } from "@/lib/realtime/connection";

const views = new WeakMap<Y.Doc, { version: number; view: BoardView | null }>();

function entry(doc: Y.Doc) {
  let e = views.get(doc);
  if (!e) {
    e = { version: 0, view: null };
    views.set(doc, e);
  }
  return e;
}

/** Re-renders on every document change, re-reading (and validating) the board once per change. */
export function useBoardView(doc: Y.Doc): BoardView {
  const subscribe = useCallback(
    (notify: () => void) => {
      const onUpdate = () => {
        const e = entry(doc);
        e.version++;
        e.view = null;
        notify();
      };
      doc.on("update", onUpdate);
      return () => doc.off("update", onUpdate);
    },
    [doc],
  );
  const snapshot = useCallback(() => {
    const e = entry(doc);
    if (!e.view) e.view = readBoard(doc);
    return e.view;
  }, [doc]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

const idle: State = { status: "connecting", role: null, attempt: 0, notice: null, unsent: null };

export function useConnectionState(conn: BoardConnection | null): State {
  const subscribe = useCallback((notify: () => void) => (conn ? conn.subscribe(notify) : () => undefined), [conn]);
  const snapshot = useCallback(() => (conn ? conn.current : idle), [conn]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
