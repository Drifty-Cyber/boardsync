import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { clientIpFrom, trustsProxy } from "@/lib/client-ip";
import { schemaName } from "../../db/connection.mjs";
import { isUnavailable, pool } from "./db";
import { HttpError } from "./http";
import { enforce, limits } from "./rate-limit";
import { toResponse } from "./route-handler";

const MIN_SECRET_LENGTH = 32;

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * POST /api/maintenance/prune: the clean-up, for servers without pg_cron and
 * schedulers that should not hold the database URL. It takes no input and returns no data, so the
 * worst a stolen secret allows is running the clean-up up to 12 times an hour.
 * Without a long enough MAINTENANCE_SECRET the endpoint does not exist.
 */
export async function handlePrune(request: Request): Promise<Response> {
  const secret = process.env.MAINTENANCE_SECRET ?? "";
  if (secret.length < MIN_SECRET_LENGTH) return toResponse({ status: 404, body: { message: "Not found." } });
  try {
    // Counted before the secret is looked at, so guessing is capped too.
    await enforce(limits.maintenance(clientIpFrom(request.headers.get("x-forwarded-for"), trustsProxy(process.env))));
    const given = /^Bearer (\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
    // Equal length digests, so the comparison takes the same time whatever was sent.
    if (!timingSafeEqual(digest(given), digest(secret))) return toResponse({ status: 401, body: { message: "Unauthenticated." } });
    await enforce(limits.prune());
    await pool().query(`SELECT "${schemaName(process.env.DB_SCHEMA)}".prune_expired()`);
    return toResponse({ status: 204 });
  } catch (error) {
    if (error instanceof HttpError) return toResponse({ status: error.status, body: { message: error.message }, headers: error.headers });
    console.error("clean-up failed:", error instanceof Error ? error.message : "unknown error");
    return toResponse({ status: isUnavailable(error) ? 503 : 500, body: { message: "Clean-up failed." } });
  }
}
