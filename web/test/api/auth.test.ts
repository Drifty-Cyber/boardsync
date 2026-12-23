import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pool, t } from "@/server/db";
import { hashPassword } from "@/server/password";
import { handleApiRequest } from "@/server/route-handler";
import { api, count, createSession, createUser } from "../support/api";

const PASSWORD = "correct-horse-42";
const WRONG = "wrong-pass-1";

const payload = (overrides: Record<string, unknown> = {}) => ({ name: "Ada Lovelace", email: "Ada@Example.com", password: PASSWORD, device_name: "web", ...overrides });
const register = (email: string, options: { ip?: string | null; headers?: Record<string, string> } = {}) =>
  api("POST", "/auth/register", { ...options, body: payload({ email }) });
const login = (email: string, password: string, ip?: string) => api("POST", "/auth/login", { ip, body: { email, password, device_name: "web" } });
const account = async (email = "ada@example.com") => createUser({ email, password: await hashPassword(PASSWORD) });
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const expireLimits = () => pool().query(`UPDATE ${t.rate_limits} SET resets_at = now() - interval '1 second'`);
const corsHeaders = (headers: Headers) => [...headers.keys()].filter((name) => name.toLowerCase().startsWith("access-control-"));

async function raw(path: string, body: string, ip = "198.51.100.1", headers: Record<string, string> = {}) {
  const response = await handleApiRequest(
    new Request(`http://boardsync.test/api/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, ...headers }, body }),
  );
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("accounts and sessions", () => {
  it("registers a user and returns an expiring token", async () => {
    const response = await api("POST", "/auth/register", { body: payload() });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ token_type: "Bearer", user: { name: "Ada Lovelace", email: "ada@example.com" } });
    expect(typeof response.body.token).toBe("string");
    expect(Date.parse(response.body.expires_at)).toBeGreaterThan(Date.now());
    expect(typeof response.body.user.id).toBe("number");
    expect(response.body.user).not.toHaveProperty("password");
    expect(await count("users", "email = 'ada@example.com'")).toBe(1);
    expect(await count("sessions", "expires_at > now()")).toBe(1);
  });

  it("stores only hashes of tokens and passwords", async () => {
    const response = await api("POST", "/auth/register", { body: payload() });
    const secret = (response.body.token as string).split("|")[1]!;

    const users = (await pool().query(`SELECT * FROM ${t.users}`)).rows;
    const sessions = (await pool().query(`SELECT * FROM ${t.sessions}`)).rows;
    expect(users[0].password).toMatch(/^scrypt\$\d+\$\d+\$\d+\$[\w-]+\$[\w-]+$/);
    expect(sessions[0].token_hash).toBe(sha256(secret));
    expect(JSON.stringify([users, sessions])).not.toContain(PASSWORD);
    expect(JSON.stringify([users, sessions])).not.toContain(secret);
  });

  it("rejects weak passwords and duplicate emails", async () => {
    await createUser({ email: "ada@example.com" });
    const response = await api("POST", "/auth/register", { body: payload({ password: "short" }) });

    expect(response.status).toBe(422);
    expect(Object.keys(response.body.errors)).toEqual(expect.arrayContaining(["password", "email"]));
  });

  it("gives one of two simultaneous registrations of the same email", async () => {
    const responses = await Promise.all([register("twin@example.com"), register("TWIN@example.com")]);

    expect(responses.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(responses.find((r) => r.status === 422)!.body.errors).toHaveProperty("email");
    expect(await count("users")).toBe(1);
  });

  it("logs in with valid credentials", async () => {
    await account();
    const response = await login("ADA@example.com", PASSWORD);

    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty("token");
    expect(response.body).toHaveProperty("expires_at");
  });

  it("returns the same error for a wrong password and an unknown email", async () => {
    await account();
    const wrong = await login("ada@example.com", "nope-nope-1");
    const unknown = await login("ghost@example.com", "nope-nope-1");

    expect(wrong.status).toBe(422);
    expect(unknown.status).toBe(422);
    expect(wrong.body).toEqual(unknown.body);
  });

  it("returns the current user and revokes the token on logout", async () => {
    const user = await createUser();

    const me = await api("GET", "/auth/me", { as: user });
    expect(me.status).toBe(200);
    expect(me.body.data.id).toBe(user.id);
    expect((await api("POST", "/auth/logout", { as: user, body: {} })).status).toBe(204);

    expect(await count("sessions")).toBe(0);
    expect((await api("GET", "/auth/me", { as: user })).status).toBe(401);
  });

  it("ends only the session that logs out", async () => {
    const user = await createUser();
    const other = await createSession(user.id);

    expect((await api("POST", "/auth/logout", { as: user })).status).toBe(204);
    expect((await api("GET", "/auth/me", { as: user })).status).toBe(401);
    expect((await api("GET", "/auth/me", { as: other })).status).toBe(200);
  });

  it("rejects expired tokens", async () => {
    const user = await createUser();
    const expired = await createSession(user.id, -60);

    expect((await api("GET", "/auth/me", { as: expired })).status).toBe(401);
  });

  it("rejects tampered tokens", async () => {
    const mine = await createUser();
    const theirs = await createUser();
    const [myId, mySecret] = mine.token.split("|") as [string, string];
    const theirId = theirs.token.split("|")[0]!;
    const flipped = (mySecret[0] === "0" ? "1" : "0") + mySecret.slice(1);

    for (const token of [`${myId}|${flipped}`, `${theirId}|${mySecret}`, mySecret, `${myId}|`]) {
      expect((await api("GET", "/auth/me", { as: token })).status).toBe(401);
    }
  });

  it("does not authenticate the API with a session cookie alone", async () => {
    const user = await createUser();

    for (const cookie of [`bs_session=${user.token}`, `bs_session=${encodeURIComponent(user.token)}`]) {
      expect((await api("GET", "/auth/me", { headers: { Cookie: cookie } })).status).toBe(401);
    }
    expect((await api("POST", "/auth/logout", { headers: { Cookie: `bs_session=${user.token}` } })).status).toBe(401);
    expect(await count("sessions")).toBe(1);
  });

  it("sends security headers and no-store on API responses", async () => {
    const response = await api("GET", "/auth/me");

    expect(response.status).toBe(401);
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
    expect(response.headers.get("Cache-Control")).toBe("no-store, private");
  });
});

describe("rate limits", () => {
  it("locks out repeated login attempts against one account", async () => {
    await account();
    for (let i = 0; i < 5; i++) expect((await login("ada@example.com", WRONG)).status).toBe(422);

    // Even the right password is refused while locked out.
    expect((await login("ada@example.com", PASSWORD)).status).toBe(429);
  });

  it("locks an account after 30 attempts an hour from many addresses", { timeout: 60_000 }, async () => {
    await account();
    for (let i = 0; i < 30; i++) expect((await login("ada@example.com", WRONG, `203.0.113.${i + 1}`)).status).toBe(422);

    const blocked = await login("ada@example.com", PASSWORD, "192.0.2.77");
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(60);
    expect(Number(blocked.headers.get("Retry-After"))).toBeLessThanOrEqual(3600);
  });

  it("locks an address after 30 attempts a minute across many accounts", { timeout: 60_000 }, async () => {
    await account();
    for (let i = 0; i < 30; i++) expect((await login(`nobody${i}@example.com`, WRONG, "203.0.113.5")).status).toBe(422);

    expect((await login("ada@example.com", PASSWORD, "203.0.113.5")).status).toBe(429);
    expect((await login("ada@example.com", PASSWORD, "203.0.113.6")).status).toBe(200);
  });

  it("does not let parallel login attempts exceed the limit", async () => {
    await account();
    const responses = await Promise.all(Array.from({ length: 15 }, () => login("ada@example.com", WRONG)));
    const statuses = responses.map((r) => r.status);

    expect(statuses.filter((s) => s === 422)).toHaveLength(5);
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
  });

  it("sends Retry-After and lets the user back in after the window", async () => {
    await account();
    for (let i = 0; i < 5; i++) await login("ada@example.com", WRONG);
    const blocked = await login("ada@example.com", PASSWORD);

    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect(Number(blocked.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
    await expireLimits();
    expect((await login("ada@example.com", PASSWORD)).status).toBe(200);
  });

  it("caps registrations per IP", async () => {
    for (let i = 1; i <= 10; i++) expect((await register(`user${i}@example.com`)).status).toBe(201);

    expect((await register("one-more@example.com")).status).toBe(429);
  });

  it("counts per-IP limits against the address the trusted proxy appended", async () => {
    for (let i = 0; i < 10; i++) expect((await register(`a${i}@example.com`, { ip: "203.0.113.1" })).status).toBe(201);

    expect((await register("a-more@example.com", { ip: "203.0.113.1" })).status).toBe(429);
    expect((await register("b@example.com", { ip: "203.0.113.2" })).status).toBe(201);
  });

  it("gives no new budget for forged earlier X-Forwarded-For entries", async () => {
    for (let i = 0; i < 10; i++) expect((await register(`f${i}@example.com`, { ip: `192.0.2.${i}, 203.0.113.1` })).status).toBe(201);

    expect((await register("f-more@example.com", { ip: "192.0.2.200, 203.0.113.1" })).status).toBe(429);
  });

  it("ignores the old shared-secret proxy headers", async () => {
    const forged = (i: number) => ({ "X-Boardsync-Proxy-Secret": "not-used-anymore", "X-Boardsync-Client-Ip": `198.51.100.${i}` });
    for (let i = 0; i < 10; i++) expect((await register(`c${i}@example.com`, { headers: forged(i + 10) })).status).toBe(201);

    expect((await register("c-more@example.com", { headers: forged(99) })).status).toBe(429);
  });

  it("ignores X-Forwarded-For when no proxy is trusted, so everyone shares one budget", async () => {
    vi.stubEnv("TRUST_PROXY", "");
    for (let i = 0; i < 10; i++) expect((await register(`d${i}@example.com`, { ip: `192.0.2.${i}` })).status).toBe(201);

    expect((await register("d-more@example.com", { ip: "192.0.2.200" })).status).toBe(429);
  });

  it("puts forwarded values that are not IP addresses in one shared budget", async () => {
    for (let i = 0; i < 10; i++) expect((await register(`e${i}@example.com`, { ip: `not-an-ip-${i}` })).status).toBe(201);

    expect((await register("e-more@example.com", { ip: "nope" })).status).toBe(429);
  });
});

describe("cross-origin requests", () => {
  it("never answers a foreign origin with any Access-Control-Allow header", async () => {
    const user = await createUser();
    const origin = { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" };

    const responses = [
      await api("OPTIONS", "/auth/login", { headers: origin }),
      await api("OPTIONS", "/workspaces", { headers: origin }),
      await api("POST", "/auth/login", { headers: origin, body: {} }),
      await api("GET", "/auth/me", { as: user, headers: origin }),
    ];

    for (const response of responses) expect(corsHeaders(response.headers)).toEqual([]);
  });
});

describe("hostile input", () => {
  const bodies: [string, string][] = [
    ["null", "null"],
    ["an array", "[1,2]"],
    ["a string", '"email"'],
    ["a number", "42"],
    ["NUL bytes", JSON.stringify(payload({ name: "a\u0000b", email: "a\u0000b@example.com", password: "a\u0000bcdefghij1", device_name: "\u0000" }))],
    ["lone surrogates", JSON.stringify(payload({ name: "\ud800", email: "\ud800@example.com", password: "\ud800bcdefghij1", device_name: "\ud800" }))],
    ["a __proto__ key", `{"__proto__":${JSON.stringify(payload())}}`],
    ["objects as fields", JSON.stringify(payload({ name: {}, email: { toString: "x" }, password: ["a"], device_name: true }))],
  ];

  it.each(bodies)("answers %s with a client error, never a server error", async (_label, body) => {
    for (const path of ["/auth/register", "/auth/login"]) {
      const response = await raw(path, body);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    }
    expect(await count("users")).toBe(0);
  });

  it("answers malformed JSON with 400", async () => {
    expect((await raw("/auth/login", '{"email":')).status).toBe(400);
    expect((await raw("/auth/register", "not json")).status).toBe(400);
  });

  it("answers a body over 64 KB with 413", async () => {
    const body = JSON.stringify({ email: "a".repeat(64 * 1024) });

    expect((await raw("/auth/login", body)).status).toBe(413);
    expect((await raw("/auth/login", body, "198.51.100.1", { "Content-Length": "2" })).status).toBe(413);
  });
});

describe("breached passwords", () => {
  const password = `Breached-${randomUUID()}`;
  const hash = createHash("sha1").update(password).digest("hex").toUpperCase();
  const signUp = () => api("POST", "/auth/register", { body: payload({ password }) });

  it("rejects a breached password and sends only the first five characters of its hash", async () => {
    vi.stubEnv("PASSWORD_BREACH_CHECK", "on");
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(`${hash.slice(5)}:12\r\n${"0".repeat(35)}:1`));
    vi.stubGlobal("fetch", fetch);

    const response = await signUp();

    expect(response.status).toBe(422);
    expect(response.body.errors).toHaveProperty("password");
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`);
    expect(init?.body).toBeUndefined();
    expect(JSON.stringify(init?.headers)).not.toContain(hash.slice(5));
    expect(await count("users")).toBe(0);
  });

  it.each([
    ["is unreachable", async (): Promise<Response> => Promise.reject(new Error("offline"))],
    ["answers with an error", async () => new Response("busy", { status: 503 })],
  ])("still signs people up when the breach service %s", async (_label, respond) => {
    vi.stubEnv("PASSWORD_BREACH_CHECK", "on");
    const fetch = vi.fn(respond);
    vi.stubGlobal("fetch", fetch);

    expect((await signUp()).status).toBe(201);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
