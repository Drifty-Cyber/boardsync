import { type NextRequest, NextResponse } from "next/server";
import { proxy } from "@/lib/proxy";
import { isUuid, positiveId } from "@/lib/safe-path";

export async function DELETE(request: NextRequest, ctx: RouteContext<"/boards/[id]/comments/[commentId]">) {
  const { id, commentId } = await ctx.params;
  const comment = positiveId(commentId);
  if (!isUuid(id) || !comment) return NextResponse.json({ message: "Not found." }, { status: 404 });
  return proxy(request, "DELETE", `/boards/${id}/comments/${comment}`);
}
