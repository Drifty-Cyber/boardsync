"use client";

import Link from "next/link";
import type { State, Unsent } from "@/lib/realtime/connection";

const LABELS: Record<string, { text: string; className: string; title: string }> = {
  live: { text: "Live", className: "bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200", title: "Connected. Changes sync instantly." },
  connecting: { text: "Connecting", className: "bg-neutral-200 text-neutral-800 dark:bg-neutral-800 dark:text-neutral-200", title: "Connecting to the board..." },
  sending: {
    text: "Syncing",
    className: "bg-blue-100 text-blue-900 dark:bg-blue-950 dark:text-blue-200",
    title: "Connected. Sending the changes you made on this device.",
  },
  offline: {
    text: "Offline",
    className: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
    title: "Not connected. Your changes are saved on this device and sync when you reconnect.",
  },
};

export function StatusBadge({ state }: { state: State }) {
  const sending = state.status === "live" && state.unsent === "sending";
  const label = LABELS[sending ? "sending" : state.status] ?? LABELS.connecting!;
  return (
    <span role="status" data-testid="connection-status" data-status={state.status} title={label.title} className={`rounded-full px-2 py-0.5 text-xs font-medium ${label.className}`}>
      {label.text}
      {state.status === "offline" && <span className="sr-only">. {label.title}</span>}
    </span>
  );
}

const UNSENT: Partial<Record<Unsent, string>> = {
  full: "This board has reached its size limit, so your latest changes are saved on this device only. Shorten or clear long card descriptions to make room, and they will be sent.",
  too_large:
    "Some of your changes are too large to send, so your changes are now saved on this device only. Shorten the longest text you added, then reload the page.",
};

/** Shown while edits cannot be sent, so nobody believes the others can see them. */
export function UnsentBanner({ unsent }: { unsent: Unsent | null }) {
  const message = unsent && UNSENT[unsent];
  if (!message) return null;
  return (
    <p role="alert" className="bg-amber-100 px-4 py-2 text-sm text-amber-900">
      {message}
    </p>
  );
}

export function Unavailable({ status, boardId, workspaceId }: { status: "denied" | "gone" | "signed_out"; boardId: string; workspaceId: number }) {
  const message = {
    denied: "You no longer have access to this board. The copy on this device has been removed.",
    gone: "This board was deleted.",
    signed_out: "Your session has ended.",
  }[status];
  return (
    <main className="mx-auto flex max-w-md flex-1 flex-col justify-center gap-4 px-4 py-16 text-center">
      <p role="alert">{message}</p>
      {status === "signed_out" ? (
        <Link href={`/login?next=/boards/${boardId}`} className="text-blue-600 underline">
          Sign in again
        </Link>
      ) : (
        <Link href={`/workspaces/${workspaceId}`} className="text-blue-600 underline">
          Back to the workspace
        </Link>
      )}
    </main>
  );
}
