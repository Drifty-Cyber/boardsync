import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { subtleButtonClass } from "@/components/ui";
import { call, type WorkspaceDetail, type WorkspaceMember } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { stopPage } from "@/lib/page-error";
import { positiveId } from "@/lib/safe-path";
import { changeWorkspaceRole, removeWorkspaceMember } from "../actions";
import { AddMemberForm, CreateBoardForm } from "../forms";

export const instant = false;
export const metadata: Metadata = { title: "Workspace | Boardsync", robots: { index: false, follow: false } };

export default async function WorkspacePage({ params }: PageProps<"/workspaces/[id]">) {
  const id = positiveId((await params).id);
  if (!id) notFound();
  const { token, user } = await requireUser(`/workspaces/${id}`);

  const [workspace, members] = await Promise.all([
    call<{ data: WorkspaceDetail }>(token, "GET", `/workspaces/${id}`),
    call<{ data: WorkspaceMember[] }>(token, "GET", `/workspaces/${id}/members`),
  ]);
  if (!workspace.ok) stopPage(workspace.error, `/workspaces/${id}`);
  const w = workspace.data.data;
  const manager = w.my_role === "owner" || w.my_role === "admin";

  return (
    <main className="mx-auto grid w-full max-w-5xl gap-8 px-4 py-10 md:grid-cols-[2fr_1fr]">
      <section className="flex flex-col gap-4">
        <div>
          <Link href="/workspaces" className="text-sm text-neutral-500 hover:underline">
            Workspaces
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">{w.name}</h1>
        </div>
        {w.boards.length === 0 ? (
          <p className="text-neutral-600 dark:text-neutral-400">No boards you can open yet.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {w.boards.map((b) => (
              <li key={b.id}>
                <Link href={`/boards/${b.id}`} className="flex flex-col gap-1 rounded-xl border border-neutral-200 p-4 hover:border-blue-400 dark:border-neutral-800">
                  <span className="font-medium">{b.name}</span>
                  <span className="text-xs text-neutral-500">
                    {b.visibility === "private" ? "Private" : "Workspace"} · you are {b.my_role}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <div className="rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
          <h2 className="mb-3 font-medium">New board</h2>
          <CreateBoardForm workspaceId={w.id} />
        </div>
      </section>

      <aside className="flex flex-col gap-4">
        <h2 className="font-medium">Members</h2>
        <ul className="flex flex-col gap-2">
          {(members.ok ? members.data.data : []).map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span>
                {m.name} <span className="text-neutral-500">({m.role})</span>
              </span>
              <span className="flex gap-1">
                {w.my_role === "owner" && m.role !== "owner" && (
                  <form action={changeWorkspaceRole}>
                    <input type="hidden" name="workspace_id" value={w.id} />
                    <input type="hidden" name="user_id" value={m.id} />
                    <input type="hidden" name="role" value={m.role === "admin" ? "member" : "admin"} />
                    <button className={subtleButtonClass}>{m.role === "admin" ? "Make member" : "Make admin"}</button>
                  </form>
                )}
                {m.role !== "owner" && (manager || m.id === user.id) && (
                  <form action={removeWorkspaceMember}>
                    <input type="hidden" name="workspace_id" value={w.id} />
                    <input type="hidden" name="user_id" value={m.id} />
                    <button className={subtleButtonClass}>{m.id === user.id ? "Leave" : "Remove"}</button>
                  </form>
                )}
              </span>
            </li>
          ))}
        </ul>
        {manager && <AddMemberForm workspaceId={w.id} canGrantAdmin={w.my_role === "owner"} />}
      </aside>
    </main>
  );
}
