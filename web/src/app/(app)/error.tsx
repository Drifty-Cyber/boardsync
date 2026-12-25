"use client";

import { subtleButtonClass } from "@/components/ui";

export default function AppError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="mx-auto flex max-w-md flex-col items-start gap-4 px-4 py-16">
      <h1 className="text-xl font-semibold tracking-tight">Boardsync is temporarily unavailable</h1>
      <p className="text-neutral-600 dark:text-neutral-400">You are still signed in. Try again in a moment.</p>
      <button type="button" className={subtleButtonClass} onClick={() => retry()}>
        Try again
      </button>
    </main>
  );
}
