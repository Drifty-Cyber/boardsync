import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BoardApp } from "@/components/board/board-app";
import { call, type BoardSummary } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { stopPage } from "@/lib/page-error";
import { isUuid } from "@/lib/safe-path";

export const instant = false;
export const metadata: Metadata = { title: "Board | Boardsync", robots: { index: false, follow: false } };

export default async function BoardPage({ params }: PageProps<"/boards/[id]">) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const { token, user } = await requireUser(`/boards/${id}`);

  const board = await call<{ data: BoardSummary }>(token, "GET", `/boards/${id}`);
  if (!board.ok) stopPage(board.error, `/boards/${id}`);

  const realtimeUrl = process.env.REALTIME_PUBLIC_URL ?? "ws://127.0.0.1:4100";

  return <BoardApp board={board.data.data} user={{ id: user.id, name: user.name }} realtimeUrl={realtimeUrl} />;
}
