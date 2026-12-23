import type { Activity } from "./activity-format";

/** Browser-side calls to this app's own cookie-authenticated route handlers (never to /api/v1, which needs the token). */

export type Comment = {
  id: number;
  card_id: string;
  body: string;
  user: { id: number; name: string } | null;
  created_at: string;
};

export type ClientResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

async function request<T>(url: string, init?: RequestInit): Promise<ClientResult<T>> {
  try {
    const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
    if (response.status === 204) return { ok: true, data: undefined as T };
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) return { ok: false, status: response.status, message: typeof body.message === "string" ? body.message : "Something went wrong." };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, status: 0, message: "You appear to be offline." };
  }
}

export const listComments = (boardId: string, cardId: string) =>
  request<{ data: Comment[] }>(`/boards/${boardId}/cards/${cardId}/comments`);

export const addComment = (boardId: string, cardId: string, body: string) =>
  request<{ data: Comment }>(`/boards/${boardId}/cards/${cardId}/comments`, { method: "POST", body: JSON.stringify({ body }) });

export const deleteComment = (boardId: string, commentId: number) =>
  request<void>(`/boards/${boardId}/comments/${commentId}`, { method: "DELETE" });

export const listActivity = (boardId: string, before?: number) =>
  request<{ data: Activity[]; next_before: number | null }>(`/boards/${boardId}/activity${before ? `?before=${before}` : ""}`);
