import "server-only";
import { clientIpFrom, trustsProxy } from "@/lib/client-ip";
import type { ApiResponse } from "./http";
import { dispatch } from "./router";

/** Larger than any valid request (a 5000 character comment), small enough to be harmless. */
const MAX_BODY_BYTES = 64 * 1024;

const HEADERS = {
  "Cache-Control": "no-store, private",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

export function toResponse({ status, body, headers }: ApiResponse): Response {
  const init = { status, headers: { ...HEADERS, ...headers } };
  return body === undefined ? new Response(null, init) : Response.json(body, init);
}

/** Reads at most MAX_BODY_BYTES, whatever Content-Length claims. Null means too large. */
export async function readBody(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * /api/v1 over HTTP. Authentication is the Authorization header only: session
 * cookies are ignored, so another site cannot ride on a signed-in browser. No
 * CORS headers are ever sent, so browsers refuse cross-origin reads.
 */
export async function handleApiRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  let body: unknown;
  if (request.method !== "GET" && request.method !== "HEAD") {
    const text = await readBody(request);
    if (text === null) return toResponse({ status: 413, body: { message: "Request body too large." } });
    if (text !== "") {
      try {
        body = JSON.parse(text);
      } catch {
        return toResponse({ status: 400, body: { message: "The request body must be valid JSON." } });
      }
    }
  }
  return toResponse(
    await dispatch({
      method: request.method,
      path: url.pathname.replace(/^\/api\/v1(?=\/)/, ""),
      query: url.searchParams,
      body,
      token: /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? null,
      ip: clientIpFrom(request.headers.get("x-forwarded-for"), trustsProxy(process.env)),
    }),
  );
}
