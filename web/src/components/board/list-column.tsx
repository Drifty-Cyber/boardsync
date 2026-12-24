"use client";

import { useState } from "react";
import type * as Y from "yjs";
import { cardsOf, listText, type BoardView, type ListView } from "@/lib/board/model";
import { addCard, moveCard, setListArchived } from "@/lib/board/ops";
import { CollabText } from "./collab-text";
import { CARD_MIME, dropIndex, LIST_MIME } from "./drag";
import { Avatar } from "./presence";

type Props = {
  doc: Y.Doc;
  list: ListView;
  view: BoardView;
  canEdit: boolean;
  onOpenCard: (id: string) => void;
  viewers?: Map<string, Array<{ id: number; name: string; color: string }>>;
};

export function ListColumn({ doc, list, view, canEdit, onOpenCard, viewers }: Props) {
  const cards = cardsOf(view, list.id);
  const [draft, setDraft] = useState("");
  const [drop, setDrop] = useState<number | null>(null);
  const title = listText(doc, list.id);

  const cardElements = (root: HTMLElement) => Array.from(root.querySelectorAll("[data-card-id]"));

  return (
    <section
      data-list-id={list.id}
      aria-label={`List ${list.title}`}
      className="flex h-fit max-h-full w-72 shrink-0 flex-col gap-2 rounded-xl bg-neutral-100 p-3 dark:bg-neutral-800"
      onDragOver={(e) => {
        if (!canEdit || !e.dataTransfer.types.includes(CARD_MIME)) return;
        e.preventDefault();
        e.stopPropagation();
        setDrop(dropIndex(cardElements(e.currentTarget), e.clientY, "y", undefined, "data-card-id"));
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
      }}
      onDrop={(e) => {
        const id = e.dataTransfer.getData(CARD_MIME);
        setDrop(null);
        if (!canEdit || !view.cards.some((c) => c.id === id)) return;
        e.preventDefault();
        e.stopPropagation();
        moveCard(doc, id, list.id, dropIndex(cardElements(e.currentTarget), e.clientY, "y", id, "data-card-id"));
      }}
    >
      <header
        className="flex items-center gap-2"
        draggable={canEdit}
        onDragStart={(e) => {
          e.dataTransfer.setData(LIST_MIME, list.id);
          e.dataTransfer.effectAllowed = "move";
        }}
      >
        {title ? (
          <CollabText
            key={list.id}
            ytext={title}
            label="List title"
            maxLength={200}
            readOnly={!canEdit}
            className="h-8 w-full rounded bg-transparent px-1 text-sm font-semibold outline-none focus:bg-white focus:ring-2 focus:ring-blue-300 dark:focus:bg-neutral-900"
          />
        ) : (
          <h2 className="text-sm font-semibold">{list.title}</h2>
        )}
        <span className="text-xs text-neutral-500">{cards.length}</span>
        {canEdit && (
          <button
            type="button"
            className="rounded px-1 text-xs text-neutral-500 hover:bg-neutral-200 dark:hover:bg-neutral-700"
            onClick={() => setListArchived(doc, list.id, true)}
            aria-label={`Archive list ${list.title}`}
          >
            Archive
          </button>
        )}
      </header>

      <ol className="-m-1 flex min-h-2 flex-col gap-2 overflow-y-auto p-1">
        {cards.map((card, i) => {
          const here = viewers?.get(card.id) ?? [];
          return (
          <li key={card.id}>
            {drop === i && <div className="mb-2 h-1 rounded bg-blue-500" />}
            <button
              type="button"
              data-card-id={card.id}
              draggable={canEdit}
              onDragStart={(e) => {
                e.dataTransfer.setData(CARD_MIME, card.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onClick={() => onOpenCard(card.id)}
              className="relative w-full rounded-lg bg-white p-2.5 pr-8 text-left text-sm shadow-sm ring-1 ring-black/5 hover:ring-blue-400 dark:bg-neutral-900"
              style={here[0] ? { boxShadow: `0 0 0 2px ${here[0].color}` } : undefined}
            >
              <span className="break-words whitespace-pre-wrap">{card.title || "Untitled"}</span>
              {card.description && <span className="mt-1 block text-xs text-neutral-500">Has description</span>}
              {here.length > 0 && (
                <span className="absolute top-1.5 right-1.5 flex -space-x-1" aria-label={`Open by ${here.map((u) => u.name).join(", ")}`}>
                  {here.slice(0, 3).map((u) => (
                    <Avatar key={u.id} user={u} size={18} />
                  ))}
                </span>
              )}
            </button>
          </li>
          );
        })}
        {drop === cards.length && <li className="h-1 rounded bg-blue-500" />}
      </ol>

      {canEdit && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const value = draft.trim();
            if (!value) return;
            addCard(doc, list.id, value);
            setDraft("");
          }}
        >
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={500}
            placeholder="Add a card"
            aria-label={`New card in ${list.title}`}
            className="h-9 w-full rounded-lg border border-transparent bg-white/70 px-2 text-sm outline-none focus:border-blue-400 dark:bg-neutral-900/70"
          />
        </form>
      )}
    </section>
  );
}
