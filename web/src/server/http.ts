import "server-only";
import type { User } from "./auth";

/** A response the API chose on purpose. Anything else thrown becomes a plain 500. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly errors?: Record<string, string[]>,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export const notFound = (message = "Not found.") => new HttpError(404, message);
export const forbidden = (message = "This action is unauthorized.") => new HttpError(403, message);
export const unauthenticated = () => new HttpError(401, "Unauthenticated.");

export function invalid(errors: Record<string, string | string[]>): HttpError {
  const lists = Object.fromEntries(Object.entries(errors).map(([k, v]) => [k, Array.isArray(v) ? v : [v]]));
  return new HttpError(422, Object.values(lists)[0]?.[0] ?? "The given data was invalid.", lists);
}

export type ApiRequest = {
  method: string;
  /** Path below /api/v1, starting with a slash and without the query string. */
  path: string;
  query: URLSearchParams;
  /** Parsed JSON body; undefined when there was none. */
  body: unknown;
  /** Bearer token, if any. */
  token: string | null;
  /** The browser's address when a trusted proxy reported it, otherwise null. */
  ip: string | null;
};

export type ApiResponse = { status: number; body?: unknown; headers?: Record<string, string> };

/** What a handler behind authentication receives. */
export type Context = ApiRequest & { user: User; params: string[] };
