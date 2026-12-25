"use server";

import { redirect } from "next/navigation";
import { call, firstErrors, type Me } from "@/lib/api";
import { clientIp } from "@/lib/auth";
import { clearSession, readSession, safeNextPath, setSession } from "@/lib/session";

export type AuthState = { error?: string; fieldErrors?: Record<string, string>; name?: string; email?: string };

type TokenResponse = { token: string; expires_at: string; user: Me };

export async function signIn(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const email = String(formData.get("email") ?? "").trim().slice(0, 254);
  const password = String(formData.get("password") ?? "").slice(0, 128);
  const next = safeNextPath(formData.get("next"));
  if (!email || !password) return { error: "Enter your email and password.", email };

  const result = await call<TokenResponse>(null, "POST", "/auth/login", { email, password, device_name: "boardsync-web" }, await clientIp());
  if (!result.ok) {
    return {
      error: result.error.status === 429 ? "Too many attempts. Wait a minute and try again." : result.error.status >= 500 ? result.error.message : "Email or password is incorrect.",
      email,
    };
  }

  await setSession(result.data.token, result.data.expires_at);
  redirect(next);
}

export async function register(_prev: AuthState, formData: FormData): Promise<AuthState> {
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const email = String(formData.get("email") ?? "").trim().slice(0, 254);
  const password = String(formData.get("password") ?? "").slice(0, 128);

  const result = await call<TokenResponse>(null, "POST", "/auth/register", { name, email, password, device_name: "boardsync-web" }, await clientIp());
  if (!result.ok) {
    return {
      error: result.error.status === 429 ? "Too many sign-ups from this network. Try again later." : result.error.status >= 500 ? result.error.message : "Please check the highlighted fields.",
      fieldErrors: firstErrors(result.error),
      name,
      email,
    };
  }

  await setSession(result.data.token, result.data.expires_at);
  redirect("/workspaces");
}

export async function signOut(): Promise<void> {
  const token = await readSession();
  if (token) await call(token, "POST", "/auth/logout");
  await clearSession();
  redirect("/login?signed_out=1");
}
