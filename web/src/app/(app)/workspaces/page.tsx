import type { Metadata } from "next";
import Link from "next/link";
import { call, type WorkspaceSummary } from "@/lib/api";
import { requireToken } from "@/lib/auth";
import { CreateWorkspaceForm } from "./forms";

export const instant = false;
export const metadata: Metadata = { title: "Workspaces | Boardsync", robots: { index: false, follow: false } };

export default async function WorkspacesPage() {
  const token = await requireToken("/workspaces");
  const result = await call<{ data: WorkspaceSummary[] }>(token, "GET", "/workspaces");
  const workspaces = result.ok ? result.data.data : [];

  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-10">
      <section className="flex flex-col gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Your workspaces</h1>
        {!result.ok && <p className="text-sm text-red-600">Could not load workspaces: {result.error.message}</p>}
        {workspaces.length === 0 ? (
          <p className="text-neutral-600 dark:text-neutral-400">No workspaces yet. Create one to start a board.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {workspaces.map((w) => (
              <li key={w.id}>
                <Link
                  href={`/workspaces/${w.id}`}
                  className="flex flex-col gap-1 rounded-xl border border-neutral-200 p-4 hover:border-blue-400 dark:border-neutral-800"
                >
                  <span className="font-medium">{w.name}</span>
                  <span className="text-xs text-neutral-500">You are {w.my_role}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="flex flex-col gap-3 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
        <h2 className="font-medium">New workspace</h2>
        <CreateWorkspaceForm />
      </section>
    </main>
  );
}
