"use client";

import type * as Y from "yjs";
import { subtleButtonClass } from "@/components/ui";
import type { BoardView } from "@/lib/board/model";
import { setCardArchived, setListArchived } from "@/lib/board/ops";

export function ArchivedPanel({
  doc,
  view,
  canEdit,
  onOpenCard,
  onClose,
}: {
  doc: Y.Doc;
  view: BoardView;
  canEdit: boolean;
  onOpenCard: (id: string) => void;
  onClose: () => void;
}) {
  const lists = view.lists.filter((l) => l.archived);
  const cards = view.cards.filter((c) => c.archived);

  return (
    <aside aria-label="Archived items" className="fixed top-24 right-4 z-10 flex max-h-[70vh] w-80 flex-col gap-3 overflow-y-auto rounded-xl bg-white p-4 shadow-xl dark:bg-neutral-900">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">Archived</h2>
        <button type="button" className={subtleButtonClass} onClick={onClose}>
          Close
        </button>
      </div>
      {lists.length === 0 && cards.length === 0 && <p className="text-sm text-neutral-500">Nothing archived.</p>}
      {lists.map((l) => (
        <div key={l.id} className="flex items-center justify-between gap-2 text-sm">
          <span>List: {l.title}</span>
          {canEdit && (
            <button type="button" className={subtleButtonClass} onClick={() => setListArchived(doc, l.id, false)}>
              Restore
            </button>
          )}
        </div>
      ))}
      {cards.map((c) => (
        <div key={c.id} className="flex items-center justify-between gap-2 text-sm">
          <button type="button" className="text-left hover:underline" onClick={() => onOpenCard(c.id)}>
            {c.title || "Untitled"}
          </button>
          {canEdit && (
            <button type="button" className={subtleButtonClass} onClick={() => setCardArchived(doc, c.id, false)}>
              Restore
            </button>
          )}
        </div>
      ))}
    </aside>
  );
}
