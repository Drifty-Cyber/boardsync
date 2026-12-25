import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { call, type Me } from "./api";
import { clientIpFrom, trustsProxy } from "./client-ip";
import { stopPage } from "./page-error";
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
  if (!me.ok) stopPage(me.error, next);
  return { token, user: me.data.data };
}

/** See clientIpFrom: X-Forwarded-For counts only behind a trusted proxy. */
export async function clientIp(): Promise<string | null> {
  return clientIpFrom((await headers()).get("x-forwarded-for"), trustsProxy(process.env));
}
