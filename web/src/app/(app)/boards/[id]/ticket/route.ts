import { type NextRequest, NextResponse } from "next/server";
import { call, type Ticket } from "@/lib/api";
import { sameOrigin } from "@/lib/proxy";
import { isUuid } from "@/lib/safe-path";
import { readSession } from "@/lib/session";

/**
 * Same-origin route that trades the httpOnly session for a single-use,
 * board-scoped WebSocket ticket (ADR 0001, ADR 0004). The ticket is the only
 * credential browser code ever handles.
 */
export async function POST(request: NextRequest, ctx: RouteContext<"/boards/[id]/ticket">) {
  const { id } = await ctx.params;
  // Belt and braces with SameSite=Lax: refuse cross-site posts outright.
  if (!sameOrigin(request) || !isUuid(id)) {
    return NextResponse.json({ message: "Forbidden." }, { status: 403 });
  }

  const token = await readSession();
  if (!token) return NextResponse.json({ message: "Sign in again." }, { status: 401 });

  const result = await call<Ticket>(token, "POST", `/boards/${id}/realtime-ticket`);
  if (!result.ok) {
    return NextResponse.json({ message: result.error.message }, { status: result.error.status, headers: { "Cache-Control": "no-store" } });
  }

  return NextResponse.json(
    { ticket: result.data.ticket, role: result.data.role, expires_at: result.data.expires_at },
    { headers: { "Cache-Control": "no-store" } },
  );
}
