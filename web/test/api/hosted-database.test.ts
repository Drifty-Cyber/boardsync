import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePool, isUnavailable, pool, t, transaction } from "@/server/db";
import { connectionConfig } from "../../db/connection.mjs";
import { scheduleCleanup } from "../../db/migrate.mjs";
import { api, createUser } from "../support/api";
import { TEST_DATABASE_URL, TEST_SCHEMA } from "../support/database";
import { createCa, startRelay } from "../support/relay.mjs";

/** What a small hosted Postgres (Aiven's free plan) does that a local one does not. */

const CLI = fileURLToPath(new URL("../../db/cli.mjs", import.meta.url));
type Relay = Awaited<ReturnType<typeof startRelay>>;
let relay: Relay | undefined;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  await closePool();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await relay?.close();
  relay = undefined;
});

/** Points the app's own pool somewhere else until the end of the test. */
async function useDatabase(env: Record<string, string>): Promise<void> {
  await closePool();
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
}

async function connects(env: Record<string, string>): Promise<true | Error> {
  const client = new pg.Client({ ...connectionConfig({ DATABASE_SSL: "verify", ...env }), connectionTimeoutMillis: 5000 });
  client.on("error", () => undefined);
  try {
    await client.connect();
    await client.query("SELECT 1");
    return true;
  } catch (error) {
    return error as Error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const cli = (command: string, env: Record<string, string>) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    execFile(process.execPath, [CLI, command], { env: { ...process.env, DB_SCHEMA: TEST_SCHEMA, ...env } }, (error, stdout, stderr) =>
      resolve({ code: error ? 1 : 0, output: stdout + stderr }),
    );
  });

describe("TLS with the provider's own CA", () => {
  it("connects only when that CA is given and the host name matches", async () => {
    const ca = createCa();
    relay = await startRelay(TEST_DATABASE_URL, { ca });

    expect(await connects({ DATABASE_URL: relay.url(), DATABASE_SSL_CA: ca.pem })).toBe(true);
    expect(await connects({ DATABASE_URL: relay.url() })).toBeInstanceOf(Error);
    expect(await connects({ DATABASE_URL: relay.url(), DATABASE_SSL_CA: createCa().pem })).toBeInstanceOf(Error);
    expect(await connects({ DATABASE_URL: relay.url("127.0.0.1"), DATABASE_SSL_CA: ca.pem })).toBeInstanceOf(Error);
  });

  it("is not weakened by the sslmode in the provider's URL", async () => {
    relay = await startRelay(TEST_DATABASE_URL, { ca: createCa() });
    for (const mode of ["require", "no-verify", "prefer", "disable"]) {
      expect(await connects({ DATABASE_URL: `${relay.url()}?sslmode=${mode}` })).toBeInstanceOf(Error);
    }
  });

  it("accepts the old and the new CA together, as during a CA rotation", async () => {
    const [old, next] = [createCa("Old CA"), createCa("New CA")];
    relay = await startRelay(TEST_DATABASE_URL, { ca: next });
    expect(await connects({ DATABASE_URL: relay.url(), DATABASE_SSL_CA: old.pem + next.pem })).toBe(true);
  });

  it("sends nothing in plain text when the server offers no TLS", async () => {
    relay = await startRelay(TEST_DATABASE_URL, { noTls: true });
    expect(await connects({ DATABASE_URL: relay.url(), DATABASE_SSL_CA: createCa().pem })).toBeInstanceOf(Error);
    expect(relay.leaked()).toBe(0);
  });

  it("works for the app's pool and for the migration command", async () => {
    const ca = createCa();
    relay = await startRelay(TEST_DATABASE_URL, { ca });
    const env = { DATABASE_URL: relay.url(), DATABASE_SSL: "verify", DATABASE_SSL_CA: Buffer.from(ca.pem).toString("base64") };

    expect(await cli("migrate", env)).toMatchObject({ code: 0, output: expect.stringContaining("up to date") });
    expect(await cli("prune", env)).toMatchObject({ code: 0 });
    expect(await cli("prune", { ...env, DATABASE_SSL_CA: "" })).toMatchObject({ code: 1 });

    await useDatabase(env);
    expect((await pool().query("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
  });
});

describe("when the database goes away", () => {
  it("answers 503 while it is off and recovers by itself when it is back", async () => {
    const user = await createUser();
    relay = await startRelay(TEST_DATABASE_URL);
    await useDatabase({ DATABASE_URL: relay.url() });
    expect((await api("GET", "/auth/me", { as: user })).status).toBe(200);

    relay.setDown(true);
    for (let i = 0; i < 3; i++) {
      const response = await api("GET", "/auth/me", { as: user });
      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("30");
      expect(JSON.stringify(response.body)).not.toMatch(/connect|127\.0\.0\.1|postgres/i);
    }

    relay.setDown(false);
    expect((await api("GET", "/auth/me", { as: user })).status).toBe(200);
  });

  it("survives losing the connection in the middle of a transaction", async () => {
    const lost = transaction(async (tx) => {
      const { rows } = await tx.query("SELECT pg_backend_pid() AS pid");
      await pool().query("SELECT pg_terminate_backend($1)", [rows[0].pid]);
      await new Promise((resolve) => setTimeout(resolve, 200)); // nothing is running when the news arrives
      await tx.query(`DELETE FROM ${t.users}`);
    });
    await expect(lost).rejects.toThrow();
    expect((await pool().query("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
  });

  it("tells an outage from an ordinary error", () => {
    for (const code of ["ECONNREFUSED", "ENOTFOUND", "57P01", "57P03", "53300", "08006"]) expect(isUnavailable({ code })).toBe(true);
    for (const message of ["Connection terminated unexpectedly", "timeout exceeded when trying to connect", "Query read timeout"]) {
      expect(isUnavailable(new Error(message))).toBe(true);
    }
    for (const error of [{ code: "23505" }, { code: "42P01", message: "Query read timeout" }, new Error("bug"), null]) expect(isUnavailable(error)).toBe(false);
  });
});

describe("a small connection limit", () => {
  const role = `boardsync_web_test_limited_${process.pid}`;

  it("waits for a free connection instead of failing at once", async () => {
    const password = randomBytes(16).toString("hex");
    const admin = new pg.Client(TEST_DATABASE_URL);
    await admin.connect();
    const url = new URL(TEST_DATABASE_URL);
    url.username = role;
    url.password = password;
    const other = new pg.Client(url.toString());
    try {
      await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}' CONNECTION LIMIT 1`);
      await other.connect();
      await useDatabase({ DATABASE_URL: url.toString() });

      setTimeout(() => void other.end(), 300);
      expect((await pool().query("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
    } finally {
      await closePool();
      await other.end().catch(() => undefined);
      await vi.waitFor(() => admin.query(`DROP ROLE IF EXISTS ${role}`));
      await admin.end();
    }
  });

  it("shares one pool between the copies Next.js makes of the module", async () => {
    const first = pool();
    vi.resetModules();
    const copy = await import("@/server/db");
    expect(copy.pool).not.toBe(pool);
    expect(copy.pool()).toBe(first);
  });

  it("keeps two connections per instance on Vercel unless told otherwise", async () => {
    await useDatabase({ VERCEL: "1", DB_POOL_MAX: "" });
    expect(pool().options.max).toBe(2);
    await useDatabase({ VERCEL: "1", DB_POOL_MAX: "1" });
    expect(pool().options.max).toBe(1);
  });
});

describe("scheduling the clean-up with pg_cron", () => {
  const server = (answers: (sql: string) => { rows: unknown[] }) => {
    const sent: string[] = [];
    return { sent, query: async (sql: string) => (sent.push(sql), answers(sql)) };
  };

  it("schedules it where pg_cron works", async () => {
    const client = server(() => ({ rows: [{}] }));
    expect(await scheduleCleanup(client, "boardsync")).toEqual({ scheduled: true });
    expect(client.sent.at(-1)).toContain("cron.schedule");
  });

  it("only reports it when pg_cron is missing", async () => {
    const client = server(() => ({ rows: [] }));
    expect(await scheduleCleanup(client, "boardsync")).toMatchObject({ scheduled: false });
    expect(client.sent).toHaveLength(1);
  });

  it.each(["CREATE EXTENSION", "cron.schedule"])("does not fail when the server refuses %s", async (refused) => {
    const client = server((sql) => {
      if (sql.includes(refused)) throw new Error("permission denied");
      return { rows: [{}] };
    });
    expect(await scheduleCleanup(client, "boardsync")).toEqual({ scheduled: false, reason: "pg_cron refused: permission denied" });
  });
});
