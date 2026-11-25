import { type NextRequest, NextResponse } from "next/server";
import { proxy } from "@/lib/proxy";
import { isUuid } from "@/lib/safe-path";

type Ctx = RouteContext<"/boards/[id]/cards/[cardId]/comments">;

async function ids(ctx: Ctx): Promise<{ id: string; cardId: string } | null> {
  const { id, cardId } = await ctx.params;
  return isUuid(id) && isUuid(cardId) ? { id, cardId } : null;
}

export async function GET(request: NextRequest, ctx: Ctx) {
  const p = await ids(ctx);
  if (!p) return NextResponse.json({ message: "Not found." }, { status: 404 });
  return proxy(request, "GET", `/boards/${p.id}/cards/${p.cardId}/comments`);
}

export async function POST(request: NextRequest, ctx: Ctx) {
  const p = await ids(ctx);
  if (!p) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const json = (await request.json().catch(() => null)) as { body?: unknown } | null;
  const body = typeof json?.body === "string" ? json.body.slice(0, 5000) : "";
  return proxy(request, "POST", `/boards/${p.id}/cards/${p.cardId}/comments`, { body });
}
