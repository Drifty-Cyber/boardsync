import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as route from "@/app/api/maintenance/prune/route";
import { count, createSession, createUser } from "../support/api";

const secret = randomBytes(32).toString("hex");

function prune(authorization?: string, { ip = "198.51.100.7", headers = {} }: { ip?: string; headers?: Record<string, string> } = {}): Promise<Response> {
  return route.POST(
    new Request("http://boardsync.test/api/maintenance/prune", {
      method: "POST",
      headers: { "X-Forwarded-For": ip, ...(authorization ? { Authorization: authorization } : {}), ...headers },
    }),
  );
}

describe("the clean-up endpoint", () => {
  beforeEach(async () => {
    vi.stubEnv("MAINTENANCE_SECRET", secret);
    await createSession((await createUser()).id, -60);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("removes expired rows and returns nothing about them", async () => {
    const response = await prune(`Bearer ${secret}`);
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(await count("sessions", "expires_at <= now()")).toBe(0);
    expect(await count("sessions")).toBe(1);
  });

  it("refuses anything but the exact secret in the Authorization header", async () => {
    const wrong = [undefined, "Bearer", `Bearer ${secret}x`, `Bearer ${secret.slice(0, -1)}`, `Basic ${secret}`, secret, `Bearer ${randomBytes(32).toString("hex")}`];
    for (const value of wrong) expect((await prune(value)).status).toBe(401);
    expect((await prune(undefined, { headers: { Cookie: `bs_session=${secret}` } })).status).toBe(401);
    expect(await count("sessions", "expires_at <= now()")).toBe(1);
  });

  it("does not accept a user's session token", async () => {
    expect((await prune(`Bearer ${(await createUser()).token}`)).status).toBe(401);
  });

  it("does not exist without a secret of at least 32 characters", async () => {
    for (const weak of ["", "short", "x".repeat(31)]) {
      vi.stubEnv("MAINTENANCE_SECRET", weak);
      expect((await prune(`Bearer ${weak}`)).status).toBe(404);
    }
  });

  it("caps guesses per address, even when the last guess is right", async () => {
    for (let i = 0; i < 20; i++) expect((await prune("Bearer wrong")).status).toBe(401);
    const blocked = await prune(`Bearer ${secret}`);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect((await prune(`Bearer ${secret}`, { ip: "198.51.100.8" })).status).toBe(204);
  });

  it("caps how often it runs, from however many addresses", async () => {
    for (let i = 0; i < 12; i++) expect((await prune(`Bearer ${secret}`, { ip: `203.0.113.${i}` })).status).toBe(204);
    expect((await prune(`Bearer ${secret}`, { ip: "203.0.113.99" })).status).toBe(429);
  });

  it("only answers POST", () => {
    expect(Object.keys(route)).toEqual(["POST"]);
  });
});
