"use client";

import { useActionState } from "react";
import { buttonClass, Field, FormError } from "@/components/ui";
import { type AuthState, signIn } from "../actions";

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState<AuthState, FormData>(signIn, {});

  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <Field id="email" name="email" type="email" label="Email" required autoComplete="username" defaultValue={state.email} />
      <Field id="password" name="password" type="password" label="Password" required autoComplete="current-password" />
      <FormError message={state.error} />
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "Signing in..." : "Sign in"}
      </button>
    </form>
  );
}
