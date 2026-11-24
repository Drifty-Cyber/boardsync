"use client";

import { useEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import { buttonClass, inputClass, subtleButtonClass } from "@/components/ui";
import { cardsOf, cardText, MAX_DESCRIPTION, MAX_TITLE, type BoardView } from "@/lib/board/model";
import { moveCard, setCardArchived } from "@/lib/board/ops";
import { CollabText } from "./collab-text";

type Props = {
  doc: Y.Doc;
  cardId: string;
  view: BoardView;
  canEdit: boolean;
  onClose: () => void;
  children?: React.ReactNode;
  onFieldFocus?: (field: "title" | "description" | null) => void;
};

/** Card details, plus a keyboard-friendly way to move cards without dragging. */
export function CardDialog({ doc, cardId, view, canEdit, onClose, children, onFieldFocus }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const card = view.cards.find((c) => c.id === cardId);
  const lists = view.lists.filter((l) => !l.archived);
  const [target, setTarget] = useState(card?.listId ?? "");
  const [position, setPosition] = useState(0);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const title = cardText(doc, cardId, "title");
  const description = cardText(doc, cardId, "description");

  if (!card || !title || !description) {
    return (
      <dialog ref={ref} onClose={onClose} className="m-auto rounded-xl p-6">
        <p>This card no longer exists.</p>
        <button className={subtleButtonClass} onClick={onClose}>
          Close
        </button>
      </dialog>
    );
  }

  const listName = view.lists.find((l) => l.id === card.listId)?.title ?? "an archived list";
  const targetCount = cardsOf(view, target).filter((c) => c.id !== cardId).length;

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-label="Card details"
      className="m-auto w-full max-w-3xl rounded-xl bg-white p-0 text-neutral-900 backdrop:bg-black/40 dark:bg-neutral-900 dark:text-neutral-100"
    >
      <div className="grid gap-6 p-6 md:grid-cols-[2fr_1fr]">
        <div className="flex flex-col gap-4">
          <CollabText
            key={`${cardId}-title`}
            ytext={title}
            label="Card title"
            maxLength={MAX_TITLE}
            readOnly={!canEdit}
            onFocus={() => onFieldFocus?.("title")}
            onBlur={() => onFieldFocus?.(null)}
            className="w-full rounded-lg px-2 py-1 text-xl font-semibold outline-none focus:ring-2 focus:ring-blue-300 dark:bg-neutral-900"
          />
          <p className="px-2 text-sm text-neutral-500">
            In list <strong>{listName}</strong>
            {card.archived && " (archived)"}
          </p>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">Description</span>
            <CollabText
              key={`${cardId}-description`}
              ytext={description}
              label="Card description"
              multiline
              maxLength={MAX_DESCRIPTION}
              readOnly={!canEdit}
              placeholder={canEdit ? "Add more detail..." : "No description."}
              onFocus={() => onFieldFocus?.("description")}
              onBlur={() => onFieldFocus?.(null)}
              className="w-full rounded-lg border border-neutral-300 p-2 text-sm outline-none focus:ring-2 focus:ring-blue-300 dark:border-neutral-700 dark:bg-neutral-900"
            />
          </div>
          {children}
        </div>

        <aside className="flex flex-col gap-3">
          {canEdit && (
            <form
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (lists.some((l) => l.id === target)) moveCard(doc, cardId, target, position);
              }}
            >
              <span className="text-sm font-medium">Move</span>
              <select aria-label="Move to list" className={inputClass} value={target} onChange={(e) => setTarget(e.target.value)}>
                {lists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.title}
                  </option>
                ))}
              </select>
              <select aria-label="Position" className={inputClass} value={position} onChange={(e) => setPosition(Number(e.target.value))}>
                {Array.from({ length: targetCount + 1 }, (_, i) => (
                  <option key={i} value={i}>
                    Position {i + 1}
                  </option>
                ))}
              </select>
              <button type="submit" className={buttonClass}>
                Move card
              </button>
            </form>
          )}
          {canEdit && (
            <button type="button" className={subtleButtonClass} onClick={() => setCardArchived(doc, cardId, !card.archived)}>
              {card.archived ? "Restore card" : "Archive card"}
            </button>
          )}
          <button type="button" className={subtleButtonClass} onClick={() => ref.current?.close()}>
            Close
          </button>
        </aside>
      </div>
    </dialog>
  );
}
