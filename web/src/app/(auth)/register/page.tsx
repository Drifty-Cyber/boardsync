import type { Metadata } from "next";
import Link from "next/link";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Create account | Boardsync", robots: { index: false, follow: false } };

export default function RegisterPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-6 px-4 py-16">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Create your account</h1>
        <p className="text-sm text-neutral-500">
          Already have one?{" "}
          <Link href="/login" className="font-medium text-blue-600 underline-offset-4 hover:underline">
            Sign in
          </Link>
        </p>
      </div>
      <RegisterForm />
    </main>
  );
}
