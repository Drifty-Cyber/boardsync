import { createHash, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { Database } from "../../src/db.js";

/**
 * Integration tests use the API's test database, whose schema comes from the
 * Laravel migrations (run `php artisan migrate --env=testing` or the API tests first).
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/boardsync_test";

export function testDatabase(): Database {
  return new Database(new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 10 }));
}

export async function resetDatabase(db: Database): Promise<void> {
  await db.pool.query("TRUNCATE users, workspaces, boards, realtime_tickets, activities RESTART IDENTITY CASCADE");
}

export async function createUser(db: Database, name: string): Promise<number> {
  const result = await db.pool.query<{ id: string }>(
    "INSERT INTO users (name, email, password, created_at, updated_at) VALUES ($1, $2, 'x', now(), now()) RETURNING id",
    [name, `${randomUUID()}@example.test`],
  );
  return Number(result.rows[0]!.id);
}

export async function createBoard(db: Database, ownerId: number): Promise<string> {
  const ws = await db.pool.query<{ id: string }>(
    "INSERT INTO workspaces (name, owner_id, created_at, updated_at) VALUES ('W', $1, now(), now()) RETURNING id",
    [ownerId],
  );
  const id = randomUUID();
  await db.pool.query(
    "INSERT INTO boards (id, workspace_id, name, visibility, created_by, created_at, updated_at) VALUES ($1, $2, 'B', 'workspace', $3, now(), now())",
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
    `INSERT INTO realtime_tickets (token_hash, board_id, user_id, user_name, role, expires_at)
     VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))`,
    [createHash("sha256").update(ticket).digest("hex"), boardId, userId, name, role, ttlSeconds],
  );
  return ticket;
}
