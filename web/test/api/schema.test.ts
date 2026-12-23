import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { pool, t } from "@/server/db";
import { connectionConfig, schemaName } from "../../db/connection.mjs";
import { lockdown, migrate } from "../../db/migrate.mjs";
import { createBoard, createSession, createUser } from "../support/api";
import { TEST_DATABASE_URL, TEST_SCHEMA } from "../support/database";

const SCRATCH = `boardsync_web_test_scratch_${process.pid}`;

async function withClient<T>(work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client(TEST_DATABASE_URL);
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

const dropScratch = () => withClient((c) => c.query(`DROP SCHEMA IF EXISTS "${SCRATCH}" CASCADE`));
const tablesIn = async (client: pg.Client, schema: string) =>
  (await client.query<{ relname: string; relrowsecurity: boolean }>(
    `SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') ORDER BY 1`,
    [schema],
  )).rows;

afterAll(async () => {
  await dropScratch();
});

describe("schema names", () => {
  it("accepts plain lowercase names and defaults to boardsync", () => {
    expect(schemaName("boardsync")).toBe("boardsync");
    expect(schemaName(undefined)).toBe("boardsync");
    expect(schemaName("")).toBe("boardsync");
    expect(schemaName("a".repeat(40))).toBe("a".repeat(40));
  });

  it.each(["public", "auth", "storage", "information_schema", "pg_x", "pg_catalog", "supabase_functions", 'bo"ard', "bo'ard", 'evil"; drop table users; --', "Boardsync", "board sync", "1board", "a".repeat(41)])(
    "refuses the schema name %s",
    (name) => {
      expect(() => schemaName(name)).toThrow(/DB_SCHEMA/);
    },
  );

  it("refuses to migrate into a schema name that would need quoting", async () => {
    await withClient(async (client) => {
      await expect(migrate(client, 'evil"; drop table users; --')).rejects.toThrow(/DB_SCHEMA/);
    });
  });
});

describe("migrations", () => {
  it("creates the configured schema, touches nothing else and can run again", async () => {
    await dropScratch();
    await withClient(async (client) => {
      const outside = async () => (await client.query(`SELECT nspname FROM pg_namespace WHERE nspname NOT LIKE 'boardsync_web_test%' AND nspname NOT LIKE 'pg\\_%' ORDER BY 1`)).rows;
      const before = await outside();

      expect(await migrate(client, SCRATCH)).toContain("0001_init.sql");
      expect(await migrate(client, SCRATCH)).toEqual([]);

      expect((await client.query("SELECT 1 FROM pg_namespace WHERE nspname = $1", [SCRATCH])).rowCount).toBe(1);
      expect(await outside()).toEqual(before);
    });
  });

  it("refuses a migration that was edited after it was applied", async () => {
    await withClient(async (client) => {
      await migrate(client, SCRATCH);
      const original = (await client.query(`SELECT checksum FROM "${SCRATCH}".schema_migrations WHERE name = '0001_init.sql'`)).rows[0].checksum;
      await client.query(`UPDATE "${SCRATCH}".schema_migrations SET checksum = $1 WHERE name = '0001_init.sql'`, [createHash("sha256").update("edited").digest("hex")]);

      await expect(migrate(client, SCRATCH)).rejects.toThrow(/edited after it was applied/);

      await client.query(`UPDATE "${SCRATCH}".schema_migrations SET checksum = $1 WHERE name = '0001_init.sql'`, [original]);
      expect(await migrate(client, SCRATCH)).toEqual([]);
    });
  });

  it("lets two runs at once both succeed", async () => {
    await dropScratch();

    const applied = await Promise.all([withClient((c) => migrate(c, SCRATCH)), withClient((c) => migrate(c, SCRATCH))]);

    expect(applied.map((files) => files.length).sort()).toEqual([0, 1]);
  });

  it("enables row level security on every table", async () => {
    const tables = await withClient((client) => tablesIn(client, TEST_SCHEMA));

    expect(tables.length).toBeGreaterThanOrEqual(16);
    expect(tables.filter((table) => !table.relrowsecurity)).toEqual([]);
  });
});

describe("lockdown", () => {
  // Roles are shared by the whole cluster, so everything happens in a transaction that is rolled back.
  it("removes all access for Supabase's anon and authenticated roles", async () => {
    const roles = ["anon", "authenticated"];
    await withClient(async (client) => {
      await migrate(client, SCRATCH);
      const existing = async () => (await client.query("SELECT rolname FROM pg_roles WHERE rolname = ANY($1) ORDER BY 1", [roles])).rows.map((r) => r.rolname);
      const before = await existing();

      await client.query("BEGIN");
      try {
        for (const role of roles) {
          if (!before.includes(role)) await client.query(`CREATE ROLE ${role} NOLOGIN`);
        }
        for (const grantee of [...roles, "PUBLIC"]) {
          await client.query(`GRANT USAGE ON SCHEMA "${SCRATCH}" TO ${grantee}`);
          await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA "${SCRATCH}" TO ${grantee}`);
          await client.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA "${SCRATCH}" TO ${grantee}`);
        }
        const tables = (await tablesIn(client, SCRATCH)).map((table) => table.relname);
        // The grants took effect, so the refusals below are lockdown's doing.
        for (const role of roles) {
          await client.query(`SET LOCAL ROLE ${role}`);
          await client.query(`SELECT * FROM "${SCRATCH}".users`);
          await client.query("RESET ROLE");
        }

        await lockdown(client, SCRATCH);

        const refused = async (sql: string) => {
          await client.query("SAVEPOINT attempt");
          await expect(client.query(sql)).rejects.toMatchObject({ code: "42501" });
          await client.query("ROLLBACK TO SAVEPOINT attempt");
        };
        for (const role of roles) {
          for (const table of tables) {
            const { rows } = await client.query("SELECT has_table_privilege($1, $2, 'SELECT') AS can", [role, `"${SCRATCH}"."${table}"`]);
            expect([role, table, rows[0].can]).toEqual([role, table, false]);
          }
          const { rows } = await client.query("SELECT has_function_privilege($1, p.oid, 'EXECUTE') AS can FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $2", [role, SCRATCH]);
          expect(rows.length).toBeGreaterThan(0);
          expect(rows.every((row) => row.can === false)).toBe(true);

          await client.query(`SET LOCAL ROLE ${role}`);
          for (const table of tables) await refused(`SELECT * FROM "${SCRATCH}"."${table}"`);
          await refused(`SELECT "${SCRATCH}".prune_expired()`);
          await client.query("RESET ROLE");
        }
      } finally {
        await client.query("ROLLBACK");
      }
      expect(await existing()).toEqual(before);
    });
  });
});

describe("connection settings", () => {
  const password = `pw-${randomUUID()}`;
  const url = (host: string, query = "") => `postgres://app:${password}@${host}:5432/db${query}`;
  const certificate = "-----BEGIN CERTIFICATE-----\nnot-a-real-certificate\n-----END CERTIFICATE-----";
  // What node-postgres will really use, after it has read the URL itself.
  const effective = (env: Record<string, string>) => new pg.Client(connectionConfig(env)) as unknown as { host: string; ssl: unknown };

  it("strips sslmode and other ssl settings from the URL", () => {
    const query = "?sslmode=no-verify&ssl=0&sslrootcert=/tmp/x&sslcert=a&sslkey=b&uselibpqcompat=true&options=keep";

    const config = connectionConfig({ DATABASE_URL: url("db.example.com", query) });

    expect([...new URL(config.connectionString).searchParams.keys()]).toEqual(["options"]);
    expect(effective({ DATABASE_URL: url("db.example.com", query) }).ssl).toEqual({ rejectUnauthorized: true });
  });

  it("verifies TLS for remote hosts by default", () => {
    for (const mode of ["", "verify"]) {
      expect(connectionConfig({ DATABASE_URL: url("db.example.com"), DATABASE_SSL: mode }).ssl).toEqual({ rejectUnauthorized: true });
    }
    expect(connectionConfig({ DATABASE_URL: url("127.0.0.1"), DATABASE_SSL: "verify" }).ssl).toEqual({ rejectUnauthorized: true });
  });

  it("has no way to turn certificate verification off", () => {
    for (const mode of ["no-verify", "require", "prefer", "false", "0", "allow"]) {
      expect(() => connectionConfig({ DATABASE_URL: url("db.example.com"), DATABASE_SSL: mode })).toThrow(/DATABASE_SSL/);
    }
    for (const query of ["?sslmode=disable", "?sslmode=require", "?ssl=false", "?ssl=no-verify", "?uselibpqcompat=true&sslmode=require"]) {
      expect(effective({ DATABASE_URL: url("db.example.com", query), NODE_TLS_REJECT_UNAUTHORIZED: "0" }).ssl).toEqual({ rejectUnauthorized: true });
    }
  });

  it("allows plain connections only for loopback or when disabled on purpose", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) expect(connectionConfig({ DATABASE_URL: url(host) }).ssl).toBe(false);
    for (const host of ["localhost.example.com", "127.0.0.1.example.com", "10.0.0.5", "db"]) {
      expect(connectionConfig({ DATABASE_URL: url(host) }).ssl).toEqual({ rejectUnauthorized: true });
    }
    expect(connectionConfig({ DATABASE_URL: url("db.example.com"), DATABASE_SSL: "disable" }).ssl).toBe(false);
  });

  it("refuses a host or port in the query string, which would sidestep the check on the address", () => {
    for (const query of ["?host=db.example.com", "?port=6543"]) {
      expect(() => connectionConfig({ DATABASE_URL: url("localhost", query) })).toThrow(/main part of DATABASE_URL/);
    }
  });

  it.each([
    ["PEM text", certificate],
    ["PEM with escaped newlines", certificate.replaceAll("\n", "\\n")],
    ["base64 of the PEM file", Buffer.from(certificate).toString("base64")],
  ])("accepts a certificate authority as %s", (_label, value) => {
    expect(connectionConfig({ DATABASE_URL: url("db.example.com"), DATABASE_SSL_CA: value }).ssl).toEqual({ rejectUnauthorized: true, ca: certificate });
  });

  it("never puts the password in an error", () => {
    const bad: Record<string, string>[] = [
      { DATABASE_URL: url("[not-a-host") },
      { DATABASE_URL: `postgres://app:${password}#@db:x/db` },
      { DATABASE_URL: `mysql://app:${password}@db.example.com/db` },
      { DATABASE_URL: password },
      { DATABASE_URL: url("db.example.com"), DATABASE_SSL: "nope" },
      { DATABASE_URL: url("db.example.com"), DATABASE_SSL_CA: "not a certificate" },
    ];
    for (const env of bad) {
      let message = "";
      try {
        connectionConfig(env);
      } catch (error) {
        message = `${(error as Error).message} ${String((error as Error).cause ?? "")}`;
      }
      expect(message).toMatch(/DATABASE_/);
      expect(message).not.toContain(password);
    }
  });
});

describe("clean-up", () => {
  it("prunes old tickets, expired sessions and old counters, and keeps live ones", async () => {
    const user = await createUser();
    await createSession(user.id, -60);
    const board = await createBoard();
    for (const [name, minutes] of [["old", -61], ["recent", -30], ["live", 1]] as const) {
      await pool().query(
        `INSERT INTO ${t.realtime_tickets} (token_hash, board_id, user_id, user_name, role, expires_at) VALUES ($1, $2, $3, $4, 'viewer', now() + make_interval(mins => $5))`,
        [createHash("sha256").update(name).digest("hex"), board.id, user.id, name, minutes],
      );
    }
    for (const [name, seconds] of [["old", -5], ["live", 60]] as const) {
      await pool().query(`INSERT INTO ${t.rate_limits} (key, hits, resets_at) VALUES ($1, 1, now() + make_interval(secs => $2))`, [createHash("sha256").update(name).digest("hex"), seconds]);
    }

    await pool().query(`SELECT "${TEST_SCHEMA}".prune_expired()`);

    expect((await pool().query(`SELECT user_name FROM ${t.realtime_tickets} ORDER BY 1`)).rows.map((r) => r.user_name)).toEqual(["live", "recent"]);
    expect((await pool().query(`SELECT 1 FROM ${t.sessions} WHERE expires_at <= now()`)).rowCount).toBe(0);
    // The two live sessions belong to the user above and the board's owner.
    expect((await pool().query(`SELECT 1 FROM ${t.sessions}`)).rowCount).toBe(2);
    expect((await pool().query(`SELECT key FROM ${t.rate_limits}`)).rows).toEqual([{ key: createHash("sha256").update("live").digest("hex") }]);
  });
});
