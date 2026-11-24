import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { safeNextPath } from "@/lib/safe-path";
import { ClearLocalBoards } from "../clear-local-boards";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in | Boardsync", robots: { index: false, follow: false } };

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-4 py-16">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Sign in to Boardsync</h1>
        <p className="text-sm text-neutral-500">
          New here?{" "}
          <Link href="/register" className="font-medium text-blue-600 underline-offset-4 hover:underline">
            Create an account
          </Link>
        </p>
      </div>
      <Suspense fallback={null}>
        <LoginWithNext searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function LoginWithNext({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const { next, signed_out } = await searchParams;
  return (
    <>
      {/* After sign-out, wipe offline board copies so the next person on this browser cannot read them. */}
      {signed_out === "1" && <ClearLocalBoards />}
      <LoginForm next={safeNextPath(next)} />
    </>
  );
}
