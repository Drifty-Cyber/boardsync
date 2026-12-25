import "server-only";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { pool, t } from "./db";
import { HttpError } from "./http";

/** At most `max` hits per `seconds`, counted from the first hit. */
export type Limit = { key: string; max: number; seconds: number };

const MINUTE = 60;
const HOUR = 3600;

/**
 * Counts one hit against each limit, in order, and refuses with 429 at the
 * first one that is used up. Counters live in Postgres because serverless
 * instances share no memory. One upsert both counts and reads, so parallel
 * requests cannot slip past a limit together.
 */
export async function enforce(limits: Limit[]): Promise<void> {
  for (const limit of limits) {
    const { rows } = await pool().query<{ hits: number; wait: number }>(
      `INSERT INTO ${t.rate_limits} AS r (key, hits, resets_at) VALUES ($1, 1, now() + make_interval(secs => $2))
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN r.resets_at <= now() THEN 1 ELSE LEAST(r.hits, $3) + 1 END,
         resets_at = CASE WHEN r.resets_at <= now() THEN EXCLUDED.resets_at ELSE r.resets_at END
       RETURNING hits, GREATEST(1, ceil(extract(epoch FROM resets_at - now())))::int AS wait`,
      [createHash("sha256").update(limit.key).digest("hex"), limit.seconds, limit.max],
    );
    if (rows[0]!.hits > limit.max) throw new HttpError(429, "Too Many Attempts.", undefined, { "Retry-After": String(rows[0]!.wait) });
  }
}

/**
 * Bucket for per-IP limits. One household or server usually holds a whole IPv6
 * /64, so counting single IPv6 addresses would hand it endless fresh budgets.
 * Requests with no known address share one bucket: strict, never unlimited.
 */
export function ipBucket(ip: string | null): string {
  if (!ip || !isIP(ip)) return "unknown";
  if (isIP(ip) === 4) return ip;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  // The URL parser gives the canonical compressed form; expand it and keep four groups.
  const canonical = new URL(`http://[${ip.split("%")[0]}]/`).hostname.slice(1, -1);
  const [head, tail] = canonical.split("::") as [string, string | undefined];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return `${groups.slice(0, 4).join(":")}::/64`;
}

export const limits = {
  api: (userId: number): Limit[] => [{ key: `api:${userId}`, max: 240, seconds: MINUTE }],
  login: (email: string, ip: string | null): Limit[] => [
    // Account + IP: stops fast guessing from one place.
    { key: `login:pair:${email}|${ipBucket(ip)}`, max: 5, seconds: MINUTE },
    // IP across accounts: caps credential stuffing from one source.
    { key: `login:ip:${ipBucket(ip)}`, max: 30, seconds: MINUTE },
    // Account from anywhere: caps distributed guessing against one account.
    { key: `login:account:${email}`, max: 30, seconds: HOUR },
  ],
  register: (ip: string | null): Limit[] => [{ key: `register:ip:${ipBucket(ip)}`, max: 10, seconds: HOUR }],
  // Every caller of the clean-up endpoint, right or wrong secret; the scheduler needs one an hour.
  maintenance: (ip: string | null): Limit[] => [{ key: `maintenance:ip:${ipBucket(ip)}`, max: 20, seconds: HOUR }],
  // From anywhere, so a leaked secret cannot be used to keep the database busy.
  prune: (): Limit[] => [{ key: "maintenance:prune", max: 12, seconds: HOUR }],
  workspaceCreate: (userId: number): Limit[] => [{ key: `workspace-create:${userId}`, max: 20, seconds: HOUR }],
  boardCreate: (userId: number): Limit[] => [{ key: `board-create:${userId}`, max: 60, seconds: HOUR }],
  // Adding members by email could be used to probe which emails have accounts.
  memberAdd: (userId: number): Limit[] => [
    { key: `member-add:m:${userId}`, max: 10, seconds: MINUTE },
    { key: `member-add:h:${userId}`, max: 60, seconds: HOUR },
  ],
  // A reconnecting tab asks for one ticket per attempt; backoff keeps honest clients far below this.
  realtimeTicket: (userId: number): Limit[] => [{ key: `realtime-ticket:${userId}`, max: 30, seconds: MINUTE }],
  comments: (userId: number): Limit[] => [
    { key: `comments:m:${userId}`, max: 20, seconds: MINUTE },
    { key: `comments:h:${userId}`, max: 300, seconds: HOUR },
  ],
};
