import { createHash, randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import type { BoardRole, WorkspaceRole } from "@/lib/api-types";
import { channel, pool, t } from "@/server/db";
import { handleApiRequest } from "@/server/route-handler";
import { TEST_DATABASE_URL } from "./database";

/** Requests go through the real /api/v1 handler and real Postgres; only HTTP itself is skipped. */
export type TestResponse = { status: number; headers: Headers; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function api(
  method: string,
  path: string,
  { as, body, headers = {}, ip = "198.51.100.1" }: { as?: TestUser | string; body?: unknown; headers?: Record<string, string>; ip?: string | null } = {},
): Promise<TestResponse> {
  const token = typeof as === "string" ? as : as?.token;
  const response = await handleApiRequest(
    new Request(`http://boardsync.test/api/v1${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(ip ? { "X-Forwarded-For": ip } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : undefined };
}

export type TestUser = { id: number; name: string; email: string; token: string };
export type TestWorkspace = { id: number; name: string; owner: TestUser };
export type TestBoard = { id: string; name: string; workspace: TestWorkspace };

/** Inserts a user with a live session directly, so tests do not spend the sign-up limit. */
export async function createUser(overrides: { name?: string; email?: string; password?: string } = {}): Promise<TestUser> {
  const email = overrides.email ?? `${randomUUID()}@example.test`;
  const name = overrides.name ?? "Test User";
  const { rows } = await pool().query<{ id: number }>(`INSERT INTO ${t.users} (name, email, password) VALUES ($1, $2, $3) RETURNING id`, [
    name, email, overrides.password ?? "no-login",
  ]);
  return { id: rows[0]!.id, name, email, token: await createSession(rows[0]!.id) };
}

export async function createSession(userId: number, ttlSeconds = 3600): Promise<string> {
  const secret = randomBytes(32).toString("hex");
  const { rows } = await pool().query<{ id: number }>(
    `INSERT INTO ${t.sessions} (user_id, device_name, token_hash, expires_at) VALUES ($1, 'test', $2, now() + make_interval(secs => $3)) RETURNING id`,
    [userId, createHash("sha256").update(secret).digest("hex"), ttlSeconds],
  );
  return `${rows[0]!.id}|${secret}`;
}

export async function createWorkspace(owner?: TestUser, name = "Acme"): Promise<TestWorkspace> {
  const user = owner ?? (await createUser({ name: "Owner" }));
  const { rows } = await pool().query<{ id: number }>(`INSERT INTO ${t.workspaces} (name, owner_id) VALUES ($1, $2) RETURNING id`, [name, user.id]);
  await addToWorkspace({ id: rows[0]!.id }, "owner", user);
  return { id: rows[0]!.id, name, owner: user };
}

export async function addToWorkspace(workspace: { id: number }, role: WorkspaceRole = "member", user?: TestUser): Promise<TestUser> {
  const member = user ?? (await createUser());
  await pool().query(`INSERT INTO ${t.workspace_members} (workspace_id, user_id, role) VALUES ($1, $2, $3)`, [workspace.id, member.id, role]);
  return member;
}

export async function createBoard(
  workspace?: TestWorkspace,
  { name = "Launch plan", visibility = "workspace" }: { name?: string; visibility?: "workspace" | "private" } = {},
): Promise<TestBoard> {
  const ws = workspace ?? (await createWorkspace());
  const id = randomUUID();
  await pool().query(`INSERT INTO ${t.boards} (id, workspace_id, name, visibility, created_by) VALUES ($1, $2, $3, $4, $5)`, [id, ws.id, name, visibility, ws.owner.id]);
  return { id, name, workspace: ws };
}

/** Adds an explicit board row; without a user, a new workspace member is created first. */
export async function addToBoard(board: TestBoard, role: BoardRole, user?: TestUser): Promise<TestUser> {
  const member = user ?? (await addToWorkspace(board.workspace));
  await pool().query(`INSERT INTO ${t.board_members} (board_id, user_id, role) VALUES ($1, $2, $3)`, [board.id, member.id, role]);
  return member;
}

/** The user's effective role on a board as the API reports it, or null when the board is hidden from them. */
export async function roleOn(board: { id: string }, user: TestUser): Promise<BoardRole | null> {
  const response = await api("GET", `/boards/${board.id}`, { as: user });
  return response.status === 200 ? response.body.data.my_role : null;
}

/** Puts a card in the projection the realtime server normally writes. */
export async function projectCard(board: { id: string }, title = "A card", cardId: string = randomUUID()): Promise<string> {
  await pool().query(`INSERT INTO ${t.board_cards} (id, board_id, title, position) VALUES ($1, $2, $3, 'a0')`, [cardId, board.id, title]);
  return cardId;
}

export async function count(table: keyof typeof t, where = "true", values: unknown[] = []): Promise<number> {
  const { rows } = await pool().query<{ n: number }>(`SELECT count(*) AS n FROM ${t[table]} WHERE ${where}`, values);
  return rows[0]!.n;
}

export type SentEvent = { type: string } & Record<string, unknown>;

/**
 * Runs `work` while a second connection LISTENs like the realtime server does,
 * and returns every event that actually arrived.
 */
export async function eventsDuring(work: () => Promise<unknown>): Promise<SentEvent[]> {
  const listener = new pg.Client(TEST_DATABASE_URL);
  await listener.connect();
  const events: SentEvent[] = [];
  let finished: () => void = () => undefined;
  const done = new Promise<void>((resolve) => (finished = resolve));
  listener.on("notification", (message) => {
    if (message.payload === "end-of-test") finished();
    else events.push(JSON.parse(message.payload ?? "null") as SentEvent);
  });
  try {
    await listener.query(`LISTEN ${channel()}`);
    await work();
    // Notifications arrive in commit order, so everything sent by `work` is here before this one.
    await pool().query("SELECT pg_notify($1, 'end-of-test')", [channel()]);
    await done;
    return events;
  } finally {
    await listener.end();
  }
}
