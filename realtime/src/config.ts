import type { BlockList } from "node:net";
import { parseTrustedProxies } from "./client-ip.js";
import { pgOptions, type PgOptions } from "./pg-options.js";

export type Limits = {
  /** Largest WebSocket frame accepted, in bytes. */
  maxFrameBytes: number;
  /** Largest encoded board document the server will hold, in bytes. */
  maxDocBytes: number;
  /** Document update messages per second (token bucket refill) and burst size. */
  updatesPerSecond: number;
  updateBurst: number;
  /** Presence (awareness) messages per second and burst size. */
  awarenessPerSecond: number;
  awarenessBurst: number;
  /** Inbound bytes per second and burst size, across all message types. */
  bytesPerSecond: number;
  bytesBurst: number;
  /** Dropped messages tolerated within `violationWindowMs` before the socket is closed. */
  maxViolations: number;
  violationWindowMs: number;
  /** Concurrent sockets one user may hold across all boards. */
  maxConnectionsPerUser: number;
  /** Largest awareness state JSON accepted per client, in bytes. */
  maxAwarenessStateBytes: number;
};

export type Config = {
  port: number;
  host: string;
  connection: PgOptions;
  /** Schema holding the tables (DB_SCHEMA). */
  dbSchema: string;
  /** Postgres channel the API sends its events on. */
  notifyChannel: string;
  /** Pooled connections; keep low on small shared databases. */
  dbPoolMax: number;
  allowedOrigins: string[];
  limits: Limits;
  /** Debounce before buffered updates are written to the database. */
  persistDebounceMs: number;
  /** Log rows after which the document is compacted into one snapshot. */
  compactAfterUpdates: number;
  /** Point-in-time snapshots kept per board. */
  snapshotsToKeep: number;
  /** How long an empty room stays in memory before it is flushed and unloaded. */
  roomIdleMs: number;
  /** Reverse proxies whose X-Forwarded-For is believed for per-IP limits. */
  trustedProxies: BlockList;
};

export const defaultLimits: Limits = {
  maxFrameBytes: 512 * 1024,
  maxDocBytes: 8 * 1024 * 1024,
  updatesPerSecond: 40,
  updateBurst: 120,
  awarenessPerSecond: 20,
  awarenessBurst: 40,
  bytesPerSecond: 256 * 1024,
  bytesBurst: 1024 * 1024,
  maxViolations: 50,
  violationWindowMs: 10_000,
  maxConnectionsPerUser: 20,
  maxAwarenessStateBytes: 2048,
};

function int(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid integer setting: ${value}`);
  }
  return parsed;
}

export function databaseUrlFromEnv(env: NodeJS.ProcessEnv): string {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  const user = encodeURIComponent(env.DB_USERNAME ?? "postgres");
  const password = env.DB_PASSWORD ? `:${encodeURIComponent(env.DB_PASSWORD)}` : "";
  const host = env.DB_HOST ?? "127.0.0.1";
  const port = env.DB_PORT ?? "5432";
  const database = env.DB_DATABASE ?? "boardsync";
  return `postgres://${user}${password}@${host}:${port}/${database}`;
}

/** Plain lowercase names only: identifiers cannot be bound as query parameters. */
export function identifier(value: string | undefined, setting: string, fallback: string): string {
  const name = (value ?? "").trim() || fallback;
  if (!/^[a-z_][a-z0-9_]{0,39}$/.test(name)) {
    throw new Error(`${setting} must be a plain lowercase name of at most 40 characters.`);
  }
  return name;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const origins = (env.ALLOWED_ORIGINS ?? "http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of origins) {
    const parsed = new URL(origin);
    if (parsed.origin !== origin) {
      throw new Error(`ALLOWED_ORIGINS entries must be bare origins, got ${origin}`);
    }
  }

  const dbSchema = identifier(env.DB_SCHEMA, "DB_SCHEMA", "boardsync");
  const channel = env.NOTIFY_CHANNEL?.trim();

  return {
    port: int(env.PORT, 4100),
    host: env.HOST ?? "127.0.0.1",
    connection: pgOptions(databaseUrlFromEnv(env), env),
    dbSchema,
    // Same default as notifyChannel in web/db/connection.mjs.
    notifyChannel: channel ? identifier(channel, "NOTIFY_CHANNEL", "") : `${dbSchema}_events`,
    dbPoolMax: Math.max(1, int(env.DB_POOL_MAX, 10)),
    allowedOrigins: origins,
    limits: defaultLimits,
    persistDebounceMs: int(env.PERSIST_DEBOUNCE_MS, 300),
    compactAfterUpdates: int(env.COMPACT_AFTER_UPDATES, 200),
    snapshotsToKeep: int(env.SNAPSHOTS_TO_KEEP, 20),
    roomIdleMs: int(env.ROOM_IDLE_MS, 30_000),
    trustedProxies: parseTrustedProxies(env.TRUSTED_PROXIES),
  };
}
