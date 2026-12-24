import Link from "next/link";
import { Suspense } from "react";
import { readSession } from "@/lib/session";

function SignedOut() {
  return (
    <>
      <Link href="/register" className="btn btn-main">
        Create an account
      </Link>
      <Link href="/login" className="btn btn-plain">
        Sign in
      </Link>
    </>
  );
}

/** Only looks at the cookie: the boards page does the real check. */
async function Choice() {
  return (await readSession()) ? (
    <Link href="/workspaces" className="btn btn-main">
      Open your boards
    </Link>
  ) : (
    <SignedOut />
  );
}

/** The page is static; this one spot is filled in per visitor. */
export function AuthLinks() {
  return (
    <div className="auth">
      <Suspense fallback={<SignedOut />}>
        <Choice />
      </Suspense>
    </div>
  );
}
