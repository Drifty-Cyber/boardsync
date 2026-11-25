"use client";

import { useCallback, useEffect, useState } from "react";
import { buttonClass } from "@/components/ui";
import { timeAgo } from "@/lib/activity-format";
import { addComment, deleteComment, listComments, type Comment } from "@/lib/client-api";
import type { BoardConnection } from "@/lib/realtime/connection";

type Props = {
  boardId: string;
  cardId: string;
  conn: BoardConnection;
  me: { id: number };
  canComment: boolean;
  isAdmin: boolean;
};

export function CommentsPanel({ boardId, cardId, conn, me, canComment, isAdmin }: Props) {
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [posting, setPosting] = useState(false);

  const load = useCallback(async () => {
    const result = await listComments(boardId, cardId);
    if (result.ok) {
      setComments(result.data.data);
      setError(null);
    } else if (result.status === 404) {
      // A card created moments ago may not be saved on the server yet.
      setComments([]);
    } else {
      setError(result.message);
    }
  }, [boardId, cardId]);

  useEffect(() => {
    let cancelled = false;
    void listComments(boardId, cardId).then((result) => {
      if (cancelled) return;
      if (result.ok) setComments(result.data.data);
      else if (result.status === 404) setComments([]);
      else setError(result.message);
    });
    // Someone commented (or deleted one) on this card: refetch.
    const off = conn.onEvent((event) => {
      if (event.type === "comments_changed" && event.cardId === cardId) void load();
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [boardId, cardId, conn, load]);

  async function submit() {
    const body = draft.trim();
    if (!body || posting) return;
    setPosting(true);
    setError(null);
    let result = await addComment(boardId, cardId, body);
    if (!result.ok && result.status === 404) {
      // Fresh card still being saved by the real-time server; try once more.
      await new Promise((r) => setTimeout(r, 1000));
      result = await addComment(boardId, cardId, body);
    }
    setPosting(false);
    if (!result.ok) {
      setError(result.status === 429 ? "You are commenting too fast. Wait a moment." : result.message);
      return;
    }
    setDraft("");
    setComments((current) => [...(current ?? []).filter((c) => c.id !== result.data.data.id), result.data.data]);
  }

  return (
    <section aria-label="Comments" className="flex flex-col gap-3">
      <h3 className="text-sm font-medium">Comments</h3>
      {comments === null && !error && <p className="text-sm text-neutral-500">Loading comments...</p>}
      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}
      <ol className="flex flex-col gap-3">
        {(comments ?? []).map((c) => (
          <li key={c.id} className="rounded-lg bg-neutral-100 p-3 text-sm dark:bg-neutral-800" data-testid="comment">
            <div className="mb-1 flex items-center justify-between gap-2 text-xs text-neutral-500">
              <span>
                <strong className="text-neutral-800 dark:text-neutral-200">{c.user?.name ?? "Former member"}</strong> {timeAgo(c.created_at)}
              </span>
              {(c.user?.id === me.id || isAdmin) && (
                <button
                  type="button"
                  className="hover:underline"
                  onClick={async () => {
                    const result = await deleteComment(boardId, c.id);
                    if (result.ok) setComments((current) => (current ?? []).filter((x) => x.id !== c.id));
                    else setError(result.message);
                  }}
                >
                  Delete
                </button>
              )}
            </div>
            {/* Rendered as text: comment bodies are never interpreted as HTML. */}
            <p className="break-words whitespace-pre-wrap">{c.body}</p>
          </li>
        ))}
      </ol>
      {canComment && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={5000}
            rows={3}
            aria-label="Write a comment"
            placeholder="Write a comment..."
            className="w-full rounded-lg border border-neutral-300 p-2 text-sm outline-none focus:ring-2 focus:ring-blue-300 dark:border-neutral-700 dark:bg-neutral-900"
          />
          <button type="submit" disabled={posting || !draft.trim()} className={buttonClass + " self-start"}>
            {posting ? "Posting..." : "Comment"}
          </button>
        </form>
      )}
    </section>
  );
}
