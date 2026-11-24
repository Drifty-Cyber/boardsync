import Link from "next/link";
import { buttonClass, subtleButtonClass } from "@/components/ui";

export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-6 px-4 py-16">
      <h1 className="text-4xl font-semibold tracking-tight">Boardsync</h1>
      <p className="text-lg text-neutral-600 dark:text-neutral-400">
        Kanban boards your whole team edits at once. See each other&apos;s cursors, keep working offline, and never lose a change.
      </p>
      <div className="flex gap-3">
        <Link href="/register" className={buttonClass}>
          Create an account
        </Link>
        <Link href="/login" className={subtleButtonClass + " h-10"}>
          Sign in
        </Link>
      </div>
    </main>
  );
}
