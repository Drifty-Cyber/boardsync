"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { IndexeddbPersistence } from "y-indexeddb";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { subtleButtonClass } from "@/components/ui";
import { clearLocalBoard, localBoardName, rememberLocalBoard } from "@/lib/board/local-cache";
import { addList, moveList } from "@/lib/board/ops";
import { BoardConnection, type TicketResult } from "@/lib/realtime/connection";
import { throttle } from "@/lib/realtime/presence";
import { ActivityPanel } from "./activity-panel";
import { CommentsPanel } from "./comments-panel";
import { Avatar, CursorLayer, PresenceAvatars, usePeers, viewersByCard } from "./presence";
import { ArchivedPanel } from "./archived-panel";
import { CardDialog } from "./card-dialog";
import { dropIndex, LIST_MIME } from "./drag";
import { useBoardView, useConnectionState } from "./hooks";
import { ListColumn } from "./list-column";
import { StatusBadge, Unavailable } from "./status";

export type BoardInfo = {
  id: string;
  name: string;
  workspace: { id: number; name: string };
  my_role: "admin" | "editor" | "viewer" | null;
};

async function fetchTicket(boardId: string): Promise<TicketResult> {
  const response = await fetch(`/boards/${boardId}/ticket`, { method: "POST", cache: "no-store" });
  if (!response.ok) return { ok: false, status: response.status };
  const body = (await response.json()) as { ticket?: unknown; role?: unknown };
  if (typeof body.ticket !== "string" || !["admin", "editor", "viewer"].includes(body.role as string)) {
    return { ok: false, status: 502 };
  }
  return { ok: true, ticket: body.ticket, role: body.role as "admin" | "editor" | "viewer" };
}

export function BoardApp({ board, user, realtimeUrl }: { board: BoardInfo; user: { id: number; name: string }; realtimeUrl: string }) {
  const [doc] = useState(() => new Y.Doc());
  const [awareness] = useState(() => new Awareness(doc));
  const [conn] = useState(
    () => new BoardConnection({ doc, awareness, boardId: board.id, url: realtimeUrl, fetchTicket: () => fetchTicket(board.id) }),
  );
  const [localReady, setLocalReady] = useState(false);
  const [openCard, setOpenCard] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [newList, setNewList] = useState("");
  const [listDrop, setListDrop] = useState<number | null>(null);
  const [showActivity, setShowActivity] = useState(false);
  const [field, setField] = useState<"title" | "description" | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  const peers = usePeers(awareness);
  const viewers = useMemo(() => viewersByCard(peers), [peers]);
  const [sendCursor] = useState(() =>
    // About 15 updates a second keeps cursors smooth and well under the server limit (ADR 0007).
    throttle((cursor: { x: number; y: number } | null) => awareness.setLocalStateField("cursor", cursor), 66),
  );

  const state = useConnectionState(conn);
  const view = useBoardView(doc);

  useEffect(() => {
    const name = localBoardName(user.id, board.id);
    rememberLocalBoard(name);
    const persistence = new IndexeddbPersistence(name, doc);
    let done = false;
    const ready = () => {
      if (!done) {
        done = true;
        setLocalReady(true);
      }
    };
    void persistence.whenSynced.then(ready);
    // Private browsing can block IndexedDB; never leave the board blank because of it.
    const fallback = setTimeout(ready, 1500);

    const unsubscribe = conn.subscribe((s) => {
      if (s.status === "live") ready();
      // Lost access: do not keep a readable copy of the board on this device.
      if (s.status === "denied" || s.status === "gone") void persistence.destroy().then(() => clearLocalBoard(name));
    });
    awareness.setLocalState({ cursor: null, selection: { cardId: null, field: null } });
    conn.start();

    const online = () => conn.reconnectNow();
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("online", online);
      clearTimeout(fallback);
      unsubscribe();
      conn.stop();
      void persistence.destroy();
    };
  }, [doc, conn, awareness, board.id, user.id]);

  // Tell others which card (and field) this tab has open.
  useEffect(() => {
    awareness.setLocalStateField("selection", { cardId: openCard, field: openCard ? field : null });
  }, [awareness, openCard, field]);

  const role = state.role ?? board.my_role;
  const canEdit = role === "admin" || role === "editor";
  const visibleLists = useMemo(() => view.lists.filter((l) => !l.archived), [view.lists]);
  const archivedCount = view.cards.filter((c) => c.archived).length + view.lists.filter((l) => l.archived).length;

  if (state.status === "denied" || state.status === "gone" || state.status === "signed_out") {
    return <Unavailable status={state.status} boardId={board.id} workspaceId={board.workspace.id} />;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-sky-50 dark:bg-neutral-900">
      <div className="flex flex-wrap items-center gap-3 border-b border-sky-100 px-4 py-2 dark:border-neutral-800">
        <Link href={`/workspaces/${board.workspace.id}`} className="text-sm text-neutral-500 hover:underline">
          {board.workspace.name}
        </Link>
        <h1 className="text-lg font-semibold tracking-tight">{board.name}</h1>
        <StatusBadge state={state} />
        <PresenceAvatars peers={peers} me={user} />
        {!canEdit && role && <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-xs dark:bg-neutral-800">View only</span>}
        <div className="ml-auto flex gap-2">
          <button type="button" className={subtleButtonClass} onClick={() => setShowActivity((v) => !v)} aria-expanded={showActivity}>
            Activity
          </button>
          <button type="button" className={subtleButtonClass} onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
            Archived ({archivedCount})
          </button>
          {role === "admin" && (
            <Link href={`/boards/${board.id}/settings`} className={subtleButtonClass}>
              Settings
            </Link>
          )}
        </div>
      </div>

      {state.notice === "doc_too_large" && (
        <p role="alert" className="bg-amber-100 px-4 py-2 text-sm text-amber-900">
          This board has reached its size limit. Archive or remove old cards before adding more.
        </p>
      )}

      {!localReady ? (
        <p className="p-6 text-sm text-neutral-500">Loading board...</p>
      ) : (
        <div
          ref={boardRef}
          className="relative flex min-h-0 flex-1 gap-3 overflow-x-auto p-4"
          data-testid="board"
          onPointerMove={(e) => {
            const el = boardRef.current;
            if (!el || e.pointerType === "touch") return;
            const rect = el.getBoundingClientRect();
            sendCursor({ x: Math.round(e.clientX - rect.left + el.scrollLeft), y: Math.round(e.clientY - rect.top + el.scrollTop) });
          }}
          onPointerLeave={() => sendCursor(null)}
          onDragOver={(e) => {
            if (!canEdit || !e.dataTransfer.types.includes(LIST_MIME)) return;
            e.preventDefault();
            setListDrop(dropIndex(Array.from(e.currentTarget.querySelectorAll("[data-list-id]")), e.clientX, "x", undefined, "data-list-id"));
          }}
          onDragLeave={() => setListDrop(null)}
          onDrop={(e) => {
            const id = e.dataTransfer.getData(LIST_MIME);
            setListDrop(null);
            if (!canEdit || !visibleLists.some((l) => l.id === id)) return;
            e.preventDefault();
            moveList(doc, id, dropIndex(Array.from(e.currentTarget.querySelectorAll("[data-list-id]")), e.clientX, "x", id, "data-list-id"));
          }}
        >
          {visibleLists.map((list, i) => (
            <div key={list.id} className="flex">
              {listDrop === i && <div className="mr-2 w-1 rounded bg-blue-500" />}
              <ListColumn doc={doc} list={list} view={view} canEdit={canEdit} onOpenCard={setOpenCard} viewers={viewers} />
            </div>
          ))}
          {listDrop === visibleLists.length && <div className="w-1 rounded bg-blue-500" />}
          <CursorLayer peers={peers} />

          {canEdit && (
            <form
              className="flex h-fit w-72 shrink-0 flex-col gap-2 rounded-xl bg-white/60 p-3 dark:bg-neutral-800/60"
              onSubmit={(e) => {
                e.preventDefault();
                const title = newList.trim();
                if (!title) return;
                addList(doc, title);
                setNewList("");
              }}
            >
              <input
                value={newList}
                onChange={(e) => setNewList(e.target.value)}
                maxLength={200}
                placeholder="Add a list"
                aria-label="New list title"
                className="h-9 rounded-lg border border-neutral-300 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900"
              />
              <button type="submit" className={subtleButtonClass}>
                Add list
              </button>
            </form>
          )}
        </div>
      )}

      {showActivity && (
        <ActivityPanel
          boardId={board.id}
          conn={conn}
          cardExists={(id) => view.cards.some((c) => c.id === id)}
          onOpenCard={setOpenCard}
          onClose={() => setShowActivity(false)}
        />
      )}
      {showArchived && <ArchivedPanel doc={doc} view={view} canEdit={canEdit} onOpenCard={setOpenCard} onClose={() => setShowArchived(false)} />}
      {openCard && (
        <CardDialog
          key={openCard}
          doc={doc}
          cardId={openCard}
          view={view}
          canEdit={canEdit}
          onFieldFocus={setField}
          onClose={() => {
            setOpenCard(null);
            setField(null);
          }}
        >
          <OthersHere peers={peers} cardId={openCard} me={user.id} />
          <CommentsPanel boardId={board.id} cardId={openCard} conn={conn} me={user} canComment={canEdit} isAdmin={role === "admin"} />
        </CardDialog>
      )}
    </div>
  );
}

/** "Grace is editing the description" inside the card dialog. */
function OthersHere({ peers, cardId, me }: { peers: ReturnType<typeof usePeers>; cardId: string; me: number }) {
  const here = peers.filter((p) => p.selection.cardId === cardId && p.user.id !== me);
  if (here.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1" aria-label="Also on this card">
      {here.map((p) => (
        <li key={p.clientId} className="flex items-center gap-2 text-xs text-neutral-500">
          <Avatar user={p.user} size={20} />
          {p.user.name} {p.selection.field ? `is editing the ${p.selection.field}` : "is viewing this card"}
        </li>
      ))}
    </ul>
  );
}
