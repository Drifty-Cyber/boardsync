import "server-only";
import { dispatch } from "@/server/router";

export type * from "./api-types";

/**
 * How pages, actions and route handlers use the API: a direct function call
 * into the same routes /api/v1 serves, with the same authentication, limits
 * and validation. The session token comes from the httpOnly cookie on this
 * server and is never sent to the browser (ADR 0001).
 */

export type ApiError = {
  status: number;
  message: string;
  fieldErrors?: Record<string, string[]>;
};

export type Result<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export async function call<T>(
  token: string | null,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  ip: string | null = null,
): Promise<Result<T>> {
  const [pathname, search] = path.split("?") as [string, string | undefined];
  const response = await dispatch({ method, path: pathname, query: new URLSearchParams(search), body, token, ip });
  if (response.status < 400) return { ok: true, data: response.body as T };
  const { message, errors } = response.body as { message: string; errors?: Record<string, string[]> };
  return { ok: false, error: { status: response.status, message, fieldErrors: errors } };
}

/** First message of each field, for forms. */
export function firstErrors(error: ApiError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [field, messages] of Object.entries(error.fieldErrors ?? {})) {
    if (messages[0]) out[field] = messages[0];
  }
  return out;
}
