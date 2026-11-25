"use client";

import { useEffect, useState } from "react";
import { subtleButtonClass } from "@/components/ui";
import { describeActivity, mergeActivities, timeAgo, type Activity } from "@/lib/activity-format";
import { listActivity } from "@/lib/client-api";
import type { BoardConnection } from "@/lib/realtime/connection";

export function ActivityPanel({
  boardId,
  conn,
  cardExists,
  onOpenCard,
  onClose,
}: {
  boardId: string;
  conn: BoardConnection;
  cardExists: (id: string) => boolean;
  onOpenCard: (id: string) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<Activity[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void listActivity(boardId).then((result) => {
      if (cancelled) return;
      setLoading(false);
      if (!result.ok) return setError(result.message);
      setItems((current) => mergeActivities(current, result.data.data));
      setNext(result.data.next_before);
    });
    const off = conn.onEvent((event) => {
      if (event.type === "activity") setItems((current) => mergeActivities(current, [event.activity]));
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [boardId, conn]);

  return (
    <aside aria-label="Activity" className="fixed top-24 right-4 bottom-4 z-30 flex w-80 flex-col gap-3 rounded-xl bg-white p-4 shadow-xl dark:bg-neutral-900">
      <div className="flex items-center justify-between">
        <h2 className="font-medium">Activity</h2>
        <button type="button" className={subtleButtonClass} onClick={onClose}>
          Close
        </button>
      </div>
      {loading && <p className="text-sm text-neutral-500">Loading...</p>}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <ol className="flex flex-1 flex-col gap-2 overflow-y-auto" data-testid="activity-list">
        {items.map((a) => (
          <li key={a.id} className="text-sm">
            {a.subject_id && (a.type.startsWith("card.") || a.type.startsWith("comment.")) && cardExists(a.subject_id) ? (
              <button type="button" className="text-left hover:underline" onClick={() => onOpenCard(a.subject_id!)}>
                {describeActivity(a)}
              </button>
            ) : (
              <span>{describeActivity(a)}</span>
            )}
            <span className="block text-xs text-neutral-500">{timeAgo(a.created_at)}</span>
          </li>
        ))}
        {!loading && items.length === 0 && <li className="text-sm text-neutral-500">Nothing has happened yet.</li>}
      </ol>
      {next && (
        <button
          type="button"
          className={subtleButtonClass}
          onClick={async () => {
            const result = await listActivity(boardId, next);
            if (!result.ok) return setError(result.message);
            setItems((current) => mergeActivities(current, result.data.data));
            setNext(result.data.next_before);
          }}
        >
          Load older
        </button>
      )}
    </aside>
  );
}
