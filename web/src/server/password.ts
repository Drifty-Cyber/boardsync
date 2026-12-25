import "server-only";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

// OWASP's scrypt setting with 32 MB per hash, which fits small function instances.
const COST = { N: 2 ** 15, r: 8, p: 3 };
const KEY_LENGTH = 32;

function derive(password: string, salt: Buffer, cost: typeof COST): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFC"), salt, KEY_LENGTH, { ...cost, maxmem: 256 * cost.N * cost.r }, (error, key) => (error ? reject(error) : resolve(key))),
  );
}

/** Stored as scrypt$N$r$p$salt$key, so the cost can be raised later without breaking old hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return ["scrypt", COST.N, COST.r, COST.p, salt.toString("base64url"), key.toString("base64url")].join("$");
}

let dummy: Promise<string> | undefined;

/**
 * Checks a password. With no stored hash (unknown email) it does the same work
 * against a dummy, so response time does not reveal whether an account exists.
 */
export async function verifyPassword(password: string, stored: string | undefined): Promise<boolean> {
  dummy ??= hashPassword(randomBytes(16).toString("hex"));
  // Awaited for known accounts too, or the first sign-in on a new instance would tell them apart.
  const fallback = await dummy;
  const [scheme, N, r, p, salt, key] = (stored ?? fallback).split("$");
  if (scheme !== "scrypt" || !salt || !key) return false;
  const actual = await derive(password, Buffer.from(salt, "base64url"), { N: Number(N), r: Number(r), p: Number(p) });
  const expected = Buffer.from(key, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected) && stored !== undefined;
}

/** Problems with a new password, or an empty list. */
export async function passwordProblems(password: string): Promise<string[]> {
  const problems: string[] = [];
  if ([...password].length < 10) problems.push("The password field must be at least 10 characters.");
  if (!/\p{L}/u.test(password)) problems.push("The password field must contain at least one letter.");
  if (!/\p{N}/u.test(password)) problems.push("The password field must contain at least one number.");
  if (problems.length === 0 && breachCheckEnabled() && (await isBreached(password))) {
    problems.push("The given password has appeared in a data leak. Please choose a different password.");
  }
  return problems;
}

const breachCheckEnabled = () => (process.env.PASSWORD_BREACH_CHECK || (process.env.NODE_ENV === "production" ? "on" : "off")) === "on";

/**
 * Have I Been Pwned range lookup: only the first five characters of the SHA-1
 * leave this server. If the service is down, sign-up carries on without it.
 */
async function isBreached(password: string): Promise<boolean> {
  const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
  try {
    const response = await fetch(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`, {
      headers: { "Add-Padding": "true" },
      cache: "no-store",
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok) return false;
    return (await response.text()).split("\n").some((line) => {
      const [suffix, count] = line.trim().split(":");
      return suffix === hash.slice(5) && Number(count) > 0;
    });
  } catch {
    return false;
  }
}
