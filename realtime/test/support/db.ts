import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Database } from "../../src/db.js";
import { pgOptions } from "../../src/pg-options.js";
import { assertTestDatabase, TEST_DATABASE_URL, TEST_SCHEMA } from "./schema.js";

export { TEST_DATABASE_URL, TEST_SCHEMA };

/** Qualified table name in the test schema, for assertions. */
export const table = (name: string): string => `"${TEST_SCHEMA}".${name}`;

export function testDatabase(): Database {
  assertTestDatabase();
  return Database.connect(pgOptions(TEST_DATABASE_URL, {}), TEST_SCHEMA);
}

export async function resetDatabase(db: Database): Promise<void> {
  const tables = ["users", "workspaces", "boards", "realtime_tickets", "activities"].map(table).join(", ");
  await db.pool.query(`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);
}

export async function createUser(db: Database, name: string): Promise<number> {
  const result = await db.pool.query<{ id: string }>(
    `INSERT INTO ${table("users")} (name, email, password, created_at, updated_at) VALUES ($1, $2, 'x', now(), now()) RETURNING id`,
    [name, `${randomUUID()}@example.test`],
  );
  return Number(result.rows[0]!.id);
}

export async function createBoard(db: Database, ownerId: number): Promise<string> {
  const ws = await db.pool.query<{ id: string }>(
    `INSERT INTO ${table("workspaces")} (name, owner_id, created_at, updated_at) VALUES ('W', $1, now(), now()) RETURNING id`,
    [ownerId],
  );
  const id = randomUUID();
  await db.pool.query(
    `INSERT INTO ${table("boards")} (id, workspace_id, name, visibility, created_by, created_at, updated_at) VALUES ($1, $2, 'B', 'workspace', $3, now(), now())`,
    [id, ws.rows[0]!.id, ownerId],
  );
  return id;
}

/** Mirrors what the API's ticket endpoint stores (hash only). */
export async function issueTicket(
  db: Database,
  boardId: string,
  userId: number,
  role: "admin" | "editor" | "viewer" = "editor",
  name = `User ${userId}`,
  ttlSeconds = 60,
): Promise<string> {
  const ticket = randomBytes(32).toString("hex");
  await db.pool.query(
    `INSERT INTO ${table("realtime_tickets")} (token_hash, board_id, user_id, user_name, role, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
    [createHash("sha256").update(ticket).digest("hex"), boardId, userId, name, role, ttlSeconds],
  );
  return ticket;
}
