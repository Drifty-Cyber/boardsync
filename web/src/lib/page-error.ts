import { notFound, redirect } from "next/navigation";
import type { ApiError } from "./api";

/**
 * What a page does when the API refuses. Only a missing session leads to the
 * sign-in page and only missing access to "not found": an outage must look like
 * one, not like being signed out or losing a board. Anything else reaches error.tsx.
 */
export function stopPage(error: ApiError, next: string): never {
  if (error.status === 401) redirect(`/login?next=${encodeURIComponent(next)}`);
  if (error.status === 403 || error.status === 404) notFound();
  throw new Error(`Page could not be loaded: status ${error.status}`);
}
