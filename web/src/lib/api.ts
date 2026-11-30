import "server-only";
import { clientIpHeaders } from "./client-ip";

/**
 * Server-side API client. The session token comes from the httpOnly cookie on
 * this server and is never sent to the browser (ADR 0001).
 */

export type ApiError = {
  status: number;
  message: string;
  fieldErrors?: Record<string, string[]>;
};

export type Result<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export type Me = { id: number; name: string; email: string };
export type WorkspaceRole = "owner" | "admin" | "member";
export type BoardRole = "admin" | "editor" | "viewer";

export type BoardSummary = {
  id: string;
  name: string;
  visibility: "workspace" | "private";
  workspace: { id: number; name: string };
  my_role: BoardRole | null;
  archived_at: string | null;
  created_at: string | null;
};

export type WorkspaceSummary = { id: number; name: string; my_role: WorkspaceRole };
export type WorkspaceDetail = { id: number; name: string; my_role: WorkspaceRole; boards: BoardSummary[] };
export type WorkspaceMember = { id: number; name: string; email: string; role: WorkspaceRole };
export type BoardMember = { id: number; name: string; role: BoardRole };

export type Ticket = { ticket: string; expires_at: string; role: BoardRole; user: { id: number; name: string } };

function base(): string {
  const url = process.env.BOARDSYNC_API_URL;
  if (!url) throw new Error("BOARDSYNC_API_URL is not set");
  return url.replace(/\/+$/, "");
}

async function toError(response: Response): Promise<ApiError> {
  const json = (await response.json().catch(() => ({}))) as { message?: unknown; errors?: unknown };
  return {
    status: response.status,
    message: typeof json.message === "string" ? json.message : "Something went wrong.",
    fieldErrors: typeof json.errors === "object" && json.errors !== null ? (json.errors as Record<string, string[]>) : undefined,
  };
}

export async function call<T>(
  token: string | null,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  clientIp?: string | null,
): Promise<Result<T>> {
  const headers: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  // Rate limits stay per browser: see clientIpHeaders.
  Object.assign(headers, clientIpHeaders(clientIp ?? null, process.env.WEB_PROXY_SECRET));

  let response: Response;
  try {
    response = await fetch(`${base()}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    return { ok: false, error: { status: 503, message: "The Boardsync API is unreachable." } };
  }

  if (response.status === 204) return { ok: true, data: undefined as T };
  if (!response.ok) return { ok: false, error: await toError(response) };
  return { ok: true, data: (await response.json()) as T };
}

/** First message of each field, for forms. */
export function firstErrors(error: ApiError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [field, messages] of Object.entries(error.fieldErrors ?? {})) {
    if (messages[0]) out[field] = messages[0];
  }
  return out;
}
