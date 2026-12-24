import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { inputClass, subtleButtonClass } from "@/components/ui";
import { call, type BoardMember, type BoardSummary } from "@/lib/api";
import { requireToken } from "@/lib/auth";
import { stopPage } from "@/lib/page-error";
import { isUuid } from "@/lib/safe-path";
import { changeBoardMember, deleteBoard } from "./actions";
import { AddBoardMemberForm, BoardSettingsForm } from "./forms";

export const instant = false;
export const metadata: Metadata = { title: "Board settings | Boardsync", robots: { index: false, follow: false } };

export default async function BoardSettingsPage({ params }: PageProps<"/boards/[id]/settings">) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const token = await requireToken(`/boards/${id}/settings`);

  const [board, members] = await Promise.all([
    call<{ data: BoardSummary }>(token, "GET", `/boards/${id}`),
    call<{ data: BoardMember[] }>(token, "GET", `/boards/${id}/members`),
  ]);
  if (!board.ok) stopPage(board.error, `/boards/${id}/settings`);
  const b = board.data.data;
  if (b.my_role !== "admin") {
    return (
      <main className="mx-auto max-w-md px-4 py-16">
        <p>Only board admins can change settings.</p>
        <Link href={`/boards/${id}`} className="text-blue-600 underline">
          Back to the board
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto grid w-full max-w-4xl gap-8 px-4 py-10 md:grid-cols-2">
      <section className="flex flex-col gap-4">
        <Link href={`/boards/${id}`} className="text-sm text-neutral-500 hover:underline">
          Back to {b.name}
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Board settings</h1>
        <BoardSettingsForm boardId={id} name={b.name} visibility={b.visibility} />
        <form action={deleteBoard} className="mt-6 flex flex-col gap-2 rounded-xl border border-red-200 p-4 dark:border-red-900">
          <input type="hidden" name="board_id" value={id} />
          <input type="hidden" name="workspace_id" value={b.workspace.id} />
          <label htmlFor="confirm-delete" className="text-sm">
            Type <strong>delete</strong> to permanently delete this board and its history.
          </label>
          <input id="confirm-delete" name="confirm" className={inputClass} autoComplete="off" />
          <button className="h-9 rounded-lg bg-red-600 px-3 text-sm font-medium text-white hover:bg-red-700">Delete board</button>
        </form>
      </section>

      <section className="flex flex-col gap-4">
        <h2 className="font-medium">Board members</h2>
        <p className="text-sm text-neutral-500">Workspace owners and admins can always manage this board.</p>
        <ul className="flex flex-col gap-2">
          {(members.ok ? members.data.data : []).map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>{m.name}</span>
              <form action={changeBoardMember} className="flex gap-1">
                <input type="hidden" name="board_id" value={id} />
                <input type="hidden" name="user_id" value={m.id} />
                <select name="role" defaultValue={m.role} aria-label={`Role for ${m.name}`} className="h-9 rounded-lg border border-neutral-300 px-2 text-sm dark:border-neutral-700 dark:bg-neutral-900">
                  <option value="viewer">Viewer</option>
                  <option value="editor">Editor</option>
                  <option value="admin">Admin</option>
                </select>
                <button name="intent" value="update" className={subtleButtonClass}>
                  Save
                </button>
                <button name="intent" value="remove" className={subtleButtonClass}>
                  Remove
                </button>
              </form>
            </li>
          ))}
        </ul>
        <AddBoardMemberForm boardId={id} />
      </section>
    </main>
  );
}
