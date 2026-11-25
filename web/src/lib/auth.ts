import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { call, type Me } from "./api";
import { clientIpFrom } from "./client-ip";
import { readSession } from "./session";

/** Data access layer: every authenticated page goes through here. */
export async function requireToken(next: string): Promise<string> {
  const token = await readSession();
  if (!token) redirect(`/login?next=${encodeURIComponent(next)}`);
  return token;
}

export async function requireUser(next: string): Promise<{ token: string; user: Me }> {
  const token = await requireToken(next);
  const me = await call<{ data: Me }>(token, "GET", "/auth/me");
  if (!me.ok) redirect(`/login?next=${encodeURIComponent(next)}`);
  return { token, user: me.data.data };
}

/** See clientIpFrom: X-Forwarded-For counts only behind a proxy named by TRUST_PROXY=1. */
export async function clientIp(): Promise<string | null> {
  return clientIpFrom((await headers()).get("x-forwarded-for"), process.env.TRUST_PROXY === "1");
}
