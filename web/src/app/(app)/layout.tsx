import Link from "next/link";
import { signOut } from "../(auth)/actions";

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b border-neutral-200 bg-white dark:border-neutral-800 dark:bg-neutral-950">
        <nav className="flex w-full items-center justify-between gap-4 px-4 py-2.5">
          <Link href="/workspaces" className="font-semibold tracking-tight">
            Boardsync
          </Link>
          <form action={signOut}>
            <button type="submit" className="text-sm underline-offset-4 hover:underline">
              Sign out
            </button>
          </form>
        </nav>
      </header>
      <div className="flex flex-1 flex-col">{children}</div>
    </div>
  );
}
