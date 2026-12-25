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

const POOL = Symbol.for("boardsync.pool");

/** SQLSTATE too_many_connections: every connection the server allows is in use. */
const TOO_MANY_CONNECTIONS = "53300";

/**
 * Small databases allow about 14 connections in total, so a burst of function
 * instances can find them all taken. Idle ones are given back within seconds,
 * so it pays to ask again. Only opening a connection is retried, never a query.
 */
class PatientPool extends pg.Pool {
  override connect(): Promise<pg.PoolClient>;
  override connect(callback: (err: Error | undefined, client: pg.PoolClient | undefined, done: (release?: unknown) => void) => void): void;
  override connect(callback?: (err: Error | undefined, client: pg.PoolClient | undefined, done: (release?: unknown) => void) => void): Promise<pg.PoolClient> | void {
    const client = this.connectPatiently();
    if (!callback) return client;
    client.then(
      (c) => callback(undefined, c, (release) => c.release(release as Error | boolean | undefined)),
      (error: Error) => callback(error, undefined, () => undefined),
    );
  }

  private async connectPatiently(): Promise<pg.PoolClient> {
    for (let wait = 150; ; wait *= 2) {
      try {
        return await super.connect();
      } catch (error) {
        if ((error as { code?: string }).code !== TOO_MANY_CONNECTIONS || wait > 1200) throw error;
        await new Promise((resolve) => setTimeout(resolve, wait * (0.5 + Math.random())));
      }
    }
  }
}

/**
 * Kept on globalThis, not in a module variable: Next.js loads this module once
 * for pages and once for route handlers, and each copy would open its own pool,
 * doubling the connections one process may take.
 */
const holder = globalThis as typeof globalThis & { [POOL]?: pg.Pool };

/** Created on first use, so building the app needs no database settings. */
export function pool(): pg.Pool {
  let shared = holder[POOL];
  if (!shared) {
    const max = Number(process.env.DB_POOL_MAX || (process.env.VERCEL === "1" ? 2 : 5));
    if (!Number.isInteger(max) || max < 1 || max > 50) throw new Error("DB_POOL_MAX must be between 1 and 50.");
    shared = new PatientPool({
      ...connectionConfig(process.env),
      max,
      types,
      idleTimeoutMillis: 5_000,
      connectionTimeoutMillis: 10_000,
      // Give up on the client side; server settings cannot be relied on through a transaction pooler.
      query_timeout: 15_000,
      keepAlive: true,
    });
    // An idle connection dropped by the server must not crash the process.
    shared.on("error", (error) => console.error("idle database connection failed:", error.message));
    // On Vercel: closes idle connections before a function instance is suspended. Elsewhere it does nothing.
    attachDatabasePool(shared);
    holder[POOL] = shared;
  }
  return shared;
}

export async function closePool(): Promise<void> {
  const current = holder[POOL];
  holder[POOL] = undefined;
  await current?.end();
}

export async function transaction<T>(work: (tx: Db) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  let broken: Error | undefined;
  // While checked out, the pool does not listen for errors: without this, losing the server would end the process.
  const onError = (error: Error) => {
    broken = error;
  };
  client.on("error", onError);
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
    client.off("error", onError);
    // A connection that could not roll back is destroyed, never reused mid-transaction.
    client.release(broken);
  }
}

/**
 * True when the database could not be reached or went away, as opposed to
 * refusing a query: network errors, shutdown and start-up states, no free
 * connection, and the timeouts pg reports without a code.
 */
export function isUnavailable(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  if (code) return /^(08...|57P0[1-3]|53300|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE)$/.test(code);
  return /^(Connection terminated|timeout exceeded when trying to connect|Query read timeout|timeout expired|Client has encountered a connection error)/.test(message ?? "");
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
