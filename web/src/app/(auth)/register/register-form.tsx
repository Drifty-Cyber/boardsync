"use client";

import { useActionState } from "react";
import { buttonClass, Field, FormError } from "@/components/ui";
import { type AuthState, register } from "../actions";

export function RegisterForm() {
  const [state, action, pending] = useActionState<AuthState, FormData>(register, {});
  const errors = state.fieldErrors ?? {};

  return (
    <form action={action} className="flex flex-col gap-4">
      <Field id="name" name="name" label="Your name" required maxLength={80} autoComplete="name" defaultValue={state.name} error={errors.name} />
      <Field id="email" name="email" type="email" label="Email" required autoComplete="email" defaultValue={state.email} error={errors.email} />
      <Field
        id="password"
        name="password"
        type="password"
        label="Password (10+ characters, letters and numbers)"
        required
        minLength={10}
        maxLength={128}
        autoComplete="new-password"
        error={errors.password}
      />
      <FormError message={state.error} />
      <button type="submit" disabled={pending} className={buttonClass}>
        {pending ? "Creating account..." : "Create account"}
      </button>
    </form>
  );
}
