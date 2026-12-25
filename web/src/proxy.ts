import { NextResponse } from "next/server";
import { buildCsp } from "@/lib/csp";

/**
 * Sets the Content-Security-Policy at request time, so the realtime origin
 * comes from the running server's environment rather than the build.
 */
export function proxy() {
  const response = NextResponse.next();
  response.headers.set(
    "Content-Security-Policy",
    buildCsp({ realtimeUrl: process.env.REALTIME_PUBLIC_URL, dev: process.env.NODE_ENV === "development" }),
  );
  return response;
}

export const config = {
  matcher: [
    {
      // /api/v1 sends its own, stricter policy.
      source: "/((?!api/|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
