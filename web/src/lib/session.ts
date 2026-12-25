import "server-only";
import { cookies } from "next/headers";
import { safeNextPath } from "./safe-path";

const SESSION_COOKIE = "bs_session";
const TOKEN_PATTERN = /^\d{1,15}\|[0-9a-f]{64}$/;

export { safeNextPath };

/** The session token lives only in an httpOnly cookie (ADR 0001); browser scripts never see it. */
export async function setSession(token: string, expiresAt: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires: new Date(expiresAt),
  });
}

export async function readSession(): Promise<string | null> {
  const value = (await cookies()).get(SESSION_COOKIE)?.value;
  return value && TOKEN_PATTERN.test(value) ? value : null;
}

export async function clearSession(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
}
