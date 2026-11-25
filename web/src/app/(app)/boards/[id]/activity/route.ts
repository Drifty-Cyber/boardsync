import { type NextRequest, NextResponse } from "next/server";
import { proxy } from "@/lib/proxy";
import { isUuid, positiveId } from "@/lib/safe-path";

export async function GET(request: NextRequest, ctx: RouteContext<"/boards/[id]/activity">) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return NextResponse.json({ message: "Not found." }, { status: 404 });
  const rawBefore = request.nextUrl.searchParams.get("before");
  const before = rawBefore ? positiveId(rawBefore) : null;
  return proxy(request, "GET", `/boards/${id}/activity${before ? `?before=${before}` : ""}`);
}
