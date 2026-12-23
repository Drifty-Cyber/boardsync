import { type NextRequest, NextResponse } from "next/server";
import { proxy } from "@/lib/proxy";
import { isUuid } from "@/lib/safe-path";
import { readBody } from "@/server/route-handler";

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
  const json = parse(await readBody(request));
  const body = typeof json?.body === "string" ? json.body.slice(0, 5000) : "";
  return proxy(request, "POST", `/boards/${p.id}/cards/${p.cardId}/comments`, { body });
}

function parse(text: string | null): { body?: unknown } | null {
  try {
    return JSON.parse(text ?? "") as { body?: unknown } | null;
  } catch {
    return null;
  }
}
