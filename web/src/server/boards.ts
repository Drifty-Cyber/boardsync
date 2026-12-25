import "server-only";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type Board, presentBoard, requireBoard, requireWorkspace } from "./access";
import { type Db, pool, t, transaction } from "./db";
import { accessChanged, notify, recordActivity } from "./events";
import { type ApiResponse, type Context, HttpError, invalid, notFound, unauthenticated } from "./http";
import { boolean, email, oneOf, optional, string, validate } from "./validate";

const name = string({ max: 80 });
const visibility = oneOf("workspace", "private");
const role = oneOf("admin", "editor", "viewer");
const boardId = (c: Context) => c.params[0]!;
const memberId = (c: Context) => Number(c.params[1]);

export async function store(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    // SHARE: the creator cannot be removed from the workspace halfway through.
    const w = await requireWorkspace(tx, c.user.id, Number(c.params[0]), undefined, "SHARE");
    const data = validate(c.body, { name, visibility: optional(visibility) });
    const id = randomUUID();
    await tx.query(`INSERT INTO ${t.boards} (id, workspace_id, name, visibility, created_by) VALUES ($1, $2, $3, $4, $5)`, [
      id, w.id, data.name, data.visibility ?? "workspace", c.user.id,
    ]);
    // The creator administers the board even if it is private.
    await tx.query(`INSERT INTO ${t.board_members} (board_id, user_id, role) VALUES ($1, $2, 'admin')`, [id, c.user.id]);
    return { status: 201, body: { data: presentBoard(await requireBoard(tx, c.user.id, id)) } };
  });
}

export async function show(c: Context): Promise<ApiResponse> {
  return { status: 200, body: { data: presentBoard(await requireBoard(pool(), c.user.id, boardId(c))) } };
}

export async function update(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const board = await requireBoard(tx, c.user.id, boardId(c), "admin", "NO KEY UPDATE");
    const data = validate(c.body, { name: optional(name), visibility: optional(visibility), archived: optional(boolean) });
    const next = { name: data.name ?? board.name, visibility: data.visibility ?? board.visibility };

    await tx.query(
      `UPDATE ${t.boards} SET name = $2, visibility = $3, updated_at = now(),
         archived_at = CASE WHEN $4::boolean IS NULL THEN archived_at WHEN $4 THEN COALESCE(archived_at, now()) END
       WHERE id = $1`,
      [board.id, next.name, next.visibility, data.archived ?? null],
    );
    if (next.name !== board.name) await recordActivity(tx, board.id, c.user.id, "board.renamed", null, { from: board.name, to: next.name });
    if (next.visibility !== board.visibility) await recordActivity(tx, board.id, c.user.id, "board.visibility_changed", null, { to: next.visibility });
    // Everyone re-authorizes; the ticket endpoint decides who still gets in, and as what.
    if (next.visibility !== board.visibility || data.archived !== undefined) await accessChanged(tx, [board.id], null);
    return { status: 200, body: { data: presentBoard(await requireBoard(tx, c.user.id, board.id)) } };
  });
}

export async function destroy(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const board = await requireBoard(tx, c.user.id, boardId(c), "admin", "NO KEY UPDATE");
    await notify(tx, { type: "board_deleted", board_id: board.id });
    await tx.query(`DELETE FROM ${t.boards} WHERE id = $1`, [board.id]);
    return { status: 204 };
  });
}

/*
 * Explicit board memberships. People must already be in the workspace;
 * workspace managers are board admins everywhere and need no row here.
 */

type Member = { id: number; name: string; role: "admin" | "editor" | "viewer" };

async function findMember(tx: Db, board: Board, userId: number): Promise<Member> {
  const { rows } = await tx.query<Member>(
    `SELECT u.id, u.name, bm.role FROM ${t.board_members} bm JOIN ${t.users} u ON u.id = bm.user_id WHERE bm.board_id = $1 AND bm.user_id = $2`,
    [board.id, userId],
  );
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** A board must never be left without anyone who can manage it. */
async function ensureAnotherAdminRemains(tx: Db, board: Board, member: Member): Promise<void> {
  if (member.role !== "admin") return;
  const { rows } = await tx.query(
    `SELECT 1 FROM ${t.board_members} bm JOIN ${t.workspace_members} m ON m.user_id = bm.user_id AND m.workspace_id = $2
       WHERE bm.board_id = $1 AND bm.role = 'admin' AND bm.user_id <> $3
     UNION ALL
     SELECT 1 FROM ${t.workspace_members} WHERE workspace_id = $2 AND role IN ('owner', 'admin') AND user_id <> $3 LIMIT 1`,
    [board.id, board.workspace_id, member.id],
  );
  if (rows.length === 0) throw new HttpError(422, "A board needs at least one admin.");
}

export async function members(c: Context): Promise<ApiResponse> {
  const board = await requireBoard(pool(), c.user.id, boardId(c));
  const { rows } = await pool().query(
    `SELECT u.id, u.name, bm.role FROM ${t.board_members} bm JOIN ${t.users} u ON u.id = bm.user_id WHERE bm.board_id = $1 ORDER BY u.name, u.id`,
    [board.id],
  );
  return { status: 200, body: { data: rows } };
}

export async function addMember(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const board = await requireBoard(tx, c.user.id, boardId(c), "admin", "NO KEY UPDATE");
    const data = validate(c.body, { email, role });
    const { rows } = await tx.query<{ id: number; name: string }>(
      `SELECT u.id, u.name FROM ${t.users} u JOIN ${t.workspace_members} m ON m.user_id = u.id AND m.workspace_id = $2 WHERE u.email = $1`,
      [data.email, board.workspace_id],
    );
    const user = rows[0];
    if (!user) throw invalid({ email: "Add them to the workspace first." });
    const added = await tx.query(
      `INSERT INTO ${t.board_members} (board_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [board.id, user.id, data.role],
    );
    if (!added.rowCount) throw invalid({ email: "That person is already on this board." });
    await recordActivity(tx, board.id, c.user.id, "member.added", String(user.id), { name: user.name, role: data.role });
    await accessChanged(tx, [board.id], user.id);
    return { status: 201, body: { data: { ...user, role: data.role } } };
  });
}

export async function updateMember(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const board = await requireBoard(tx, c.user.id, boardId(c), "admin", "NO KEY UPDATE");
    const data = validate(c.body, { role });
    const member = await findMember(tx, board, memberId(c));
    if (data.role !== "admin") await ensureAnotherAdminRemains(tx, board, member);
    await tx.query(`UPDATE ${t.board_members} SET role = $3 WHERE board_id = $1 AND user_id = $2`, [board.id, member.id, data.role]);
    await recordActivity(tx, board.id, c.user.id, "member.role_changed", String(member.id), { name: member.name, role: data.role });
    await accessChanged(tx, [board.id], member.id);
    return { status: 200, body: { data: { id: member.id, role: data.role } } };
  });
}

/** Admins remove others; anyone may take themselves off a board. */
export async function removeMember(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const board = await requireBoard(tx, c.user.id, boardId(c), c.user.id === memberId(c) ? "viewer" : "admin", "NO KEY UPDATE");
    const member = await findMember(tx, board, memberId(c));
    await ensureAnotherAdminRemains(tx, board, member);
    await tx.query(`DELETE FROM ${t.board_members} WHERE board_id = $1 AND user_id = $2`, [board.id, member.id]);
    await recordActivity(tx, board.id, c.user.id, "member.removed", String(member.id), { name: member.name });
    await accessChanged(tx, [board.id], member.id);
    return { status: 204 };
  });
}

function ticketSeconds(): number {
  const seconds = Number(process.env.REALTIME_TICKET_TTL_SECONDS || 60);
  if (!Number.isInteger(seconds) || seconds < 5 || seconds > 300) throw new Error("REALTIME_TICKET_TTL_SECONDS must be between 5 and 300.");
  return seconds;
}

/** Issues a single-use ticket the realtime server consumes on upgrade (ADR 0004). */
export async function issueTicket(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    // Holding the session row makes a sign-out at the same moment wait, then withdraw this ticket.
    const session = await tx.query(`SELECT 1 FROM ${t.sessions} WHERE id = $1 FOR SHARE`, [c.user.sessionId]);
    if (session.rows.length === 0) throw unauthenticated();
    // SHARE waits for a removal in progress, and makes later removals wait and then withdraw this ticket.
    const board = await requireBoard(tx, c.user.id, boardId(c), "viewer", "SHARE");
    // Archived boards stay readable but nobody can change them.
    const granted = board.archived_at ? "viewer" : board.role;
    const ticket = randomBytes(32).toString("hex");
    const { rows } = await tx.query<{ expires_at: Date }>(
      `INSERT INTO ${t.realtime_tickets} (token_hash, board_id, user_id, user_name, role, expires_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6)) RETURNING expires_at`,
      [createHash("sha256").update(ticket).digest("hex"), board.id, c.user.id, c.user.name, granted, ticketSeconds()],
    );
    return {
      status: 201,
      body: { ticket, expires_at: rows[0]!.expires_at.toISOString(), role: granted, user: { id: c.user.id, name: c.user.name } },
    };
  });
}
