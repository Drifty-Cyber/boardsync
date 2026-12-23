import "server-only";
import { attachDatabasePool } from "@vercel/functions";
import pg from "pg";
import { connectionConfig, notifyChannel, schemaName } from "../../db/connection.mjs";

/** Anything that can run a query: the pool, or one connection inside a transaction. */
export type Db = Pick<pg.Pool, "query">;

/** bigint ids fit in a double long before this app runs out of them; fail loudly rather than round. */
function parseBigint(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new Error("bigint out of range");
  return n;
}

const types: pg.CustomTypesConfig = {
  getTypeParser: ((oid: number, format?: "text" | "binary") =>
    oid === pg.types.builtins.INT8 && format !== "binary" ? parseBigint : pg.types.getTypeParser(oid, format as "text")) as typeof pg.types.getTypeParser,
};

let shared: pg.Pool | undefined;

/** Created on first use, so building the app needs no database settings. */
export function pool(): pg.Pool {
  if (!shared) {
    const max = Number(process.env.DB_POOL_MAX || 5);
    if (!Number.isInteger(max) || max < 1 || max > 50) throw new Error("DB_POOL_MAX must be between 1 and 50.");
    shared = new pg.Pool({
      ...connectionConfig(process.env),
      max,
      types,
      idleTimeoutMillis: 5_000,
      connectionTimeoutMillis: 10_000,
      // Give up on the client side; server settings cannot be relied on through a transaction pooler.
      query_timeout: 15_000,
    });
    // An idle connection dropped by the server must not crash the process.
    shared.on("error", (error) => console.error("idle database connection failed:", error.message));
    // On Vercel: closes idle connections before a function instance is suspended. Elsewhere it does nothing.
    attachDatabasePool(shared);
  }
  return shared;
}

export async function closePool(): Promise<void> {
  const current = shared;
  shared = undefined;
  await current?.end();
}

export async function transaction<T>(work: (tx: Db) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch((e: Error) => {
      broken = e;
    });
    throw error;
  } finally {
    // A connection that could not roll back is destroyed, never reused mid-transaction.
    client.release(broken);
  }
}

export const isUniqueViolation = (error: unknown): boolean => (error as { code?: string } | null)?.code === "23505";

const NAMES = [
  "users", "sessions", "rate_limits", "workspaces", "workspace_members", "boards", "board_members",
  "realtime_tickets", "board_cards", "activities", "comments",
] as const;

/**
 * Schema-qualified table names. A transaction-mode pooler does not keep
 * search_path between transactions, so no query depends on it. The schema name
 * is validated by schemaName; everything else in a query is a bound parameter.
 */
export const t = Object.fromEntries(
  NAMES.map((name) => [name, `"${schemaName(process.env.DB_SCHEMA)}".${name}`]),
) as Record<(typeof NAMES)[number], string>;

export const channel = (): string => notifyChannel(schemaName(process.env.DB_SCHEMA));
