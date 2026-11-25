import "server-only";
import { type NextRequest, NextResponse } from "next/server";
import { call } from "./api";
import { readSession } from "./session";

/**
 * Same-origin JSON proxy to the API for browser code. The session token is
 * read from the httpOnly cookie here and never reaches the browser.
 */
export function sameOrigin(request: NextRequest): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");
  if (!origin || !host) return false;
  try {
    // Compare with the Host the browser used; nextUrl may be normalised (127.0.0.1 vs localhost).
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function proxy(
  request: NextRequest,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<NextResponse> {
  // Belt and braces with SameSite=Lax: mutating calls must come from our own pages.
  if (method !== "GET" && !sameOrigin(request)) {
    return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  }
  const token = await readSession();
  if (!token) return NextResponse.json({ message: "Sign in again." }, { status: 401 });

  const result = await call<unknown>(token, method, path, body);
  const headers = { "Cache-Control": "no-store" };
  if (!result.ok) return NextResponse.json({ message: result.error.message }, { status: result.error.status, headers });
  if (result.data === undefined) return new NextResponse(null, { status: 204, headers });
  return NextResponse.json(result.data, { headers });
}
