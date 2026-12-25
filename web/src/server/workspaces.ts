import "server-only";
import type { WorkspaceRole } from "@/lib/api-types";
import { presentBoard, requireWorkspace, visibleBoards } from "./access";
import { type Db, pool, t, transaction } from "./db";
import { accessChanged, notify } from "./events";
import { type ApiResponse, type Context, forbidden, HttpError, invalid, notFound } from "./http";
import { email, oneOf, string, validate } from "./validate";

const MANAGERS: WorkspaceRole[] = ["owner", "admin"];
const name = string({ max: 80 });
const workspaceId = (c: Context) => Number(c.params[0]);
const memberId = (c: Context) => Number(c.params[1]);

async function present(db: Db, userId: number, id: number) {
  const w = await requireWorkspace(db, userId, id);
  return { id: w.id, name: w.name, my_role: w.role, boards: (await visibleBoards(db, userId, id)).map(presentBoard) };
}

export async function index({ user }: Context): Promise<ApiResponse> {
  const { rows } = await pool().query(
    `SELECT w.id, w.name, m.role AS my_role FROM ${t.workspaces} w
     JOIN ${t.workspace_members} m ON m.workspace_id = w.id WHERE m.user_id = $1 ORDER BY w.name, w.id`,
    [user.id],
  );
  return { status: 200, body: { data: rows } };
}

export async function store({ user, body }: Context): Promise<ApiResponse> {
  const data = validate(body, { name });
  return transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number }>(`INSERT INTO ${t.workspaces} (name, owner_id) VALUES ($1, $2) RETURNING id`, [data.name, user.id]);
    const id = rows[0]!.id;
    await tx.query(`INSERT INTO ${t.workspace_members} (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [id, user.id]);
    return { status: 201, body: { data: await present(tx, user.id, id) } };
  });
}

export async function show(c: Context): Promise<ApiResponse> {
  return { status: 200, body: { data: await present(pool(), c.user.id, workspaceId(c)) } };
}

export async function update(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const w = await requireWorkspace(tx, c.user.id, workspaceId(c), MANAGERS, "NO KEY UPDATE");
    const data = validate(c.body, { name });
    await tx.query(`UPDATE ${t.workspaces} SET name = $2, updated_at = now() WHERE id = $1`, [w.id, data.name]);
    return { status: 200, body: { data: await present(tx, c.user.id, w.id) } };
  });
}

export async function destroy(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const w = await requireWorkspace(tx, c.user.id, workspaceId(c), ["owner"], "NO KEY UPDATE");
    for (const id of await boardIds(tx, w.id)) await notify(tx, { type: "board_deleted", board_id: id });
    await tx.query(`DELETE FROM ${t.workspaces} WHERE id = $1`, [w.id]);
    return { status: 204 };
  });
}

async function boardIds(db: Db, id: number): Promise<string[]> {
  return (await db.query<{ id: string }>(`SELECT id FROM ${t.boards} WHERE workspace_id = $1`, [id])).rows.map((r) => r.id);
}

async function roleOf(db: Db, id: number, userId: number): Promise<WorkspaceRole | undefined> {
  const { rows } = await db.query<{ role: WorkspaceRole }>(`SELECT role FROM ${t.workspace_members} WHERE workspace_id = $1 AND user_id = $2`, [id, userId]);
  return rows[0]?.role;
}

/** Only the owner hands out or takes away admin rights. */
function ensureCanManageAdmins(actor: WorkspaceRole): void {
  if (actor !== "owner") throw forbidden("Only the owner can manage admins.");
}

export async function members(c: Context): Promise<ApiResponse> {
  const w = await requireWorkspace(pool(), c.user.id, workspaceId(c));
  const { rows } = await pool().query(
    `SELECT u.id, u.name, u.email, m.role FROM ${t.workspace_members} m JOIN ${t.users} u ON u.id = m.user_id
     WHERE m.workspace_id = $1 ORDER BY u.name, u.id`,
    [w.id],
  );
  return { status: 200, body: { data: rows } };
}

export async function addMember(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const w = await requireWorkspace(tx, c.user.id, workspaceId(c), MANAGERS, "NO KEY UPDATE");
    const data = validate(c.body, { email, role: oneOf("admin", "member") });
    if (data.role === "admin") ensureCanManageAdmins(w.role);

    const { rows } = await tx.query<{ id: number; name: string; email: string }>(`SELECT id, name, email FROM ${t.users} WHERE email = $1`, [data.email]);
    const user = rows[0];
    if (!user) throw invalid({ email: "No Boardsync account uses that email. Ask them to sign up first." });
    if (await roleOf(tx, w.id, user.id)) throw invalid({ email: "That person is already a member." });

    await tx.query(`INSERT INTO ${t.workspace_members} (workspace_id, user_id, role) VALUES ($1, $2, $3)`, [w.id, user.id, data.role]);
    await accessChanged(tx, await boardIds(tx, w.id), user.id);
    return { status: 201, body: { data: { ...user, role: data.role } } };
  });
}

export async function updateMember(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const w = await requireWorkspace(tx, c.user.id, workspaceId(c), MANAGERS, "NO KEY UPDATE");
    const data = validate(c.body, { role: oneOf("admin", "member") });
    const current = await roleOf(tx, w.id, memberId(c));
    if (!current) throw notFound();
    if (current === "owner") throw new HttpError(422, "The owner's role cannot be changed.");
    if (data.role === "admin" || current === "admin") ensureCanManageAdmins(w.role);

    await tx.query(`UPDATE ${t.workspace_members} SET role = $3 WHERE workspace_id = $1 AND user_id = $2`, [w.id, memberId(c), data.role]);
    await accessChanged(tx, await boardIds(tx, w.id), memberId(c));
    return { status: 200, body: { data: { id: memberId(c), role: data.role } } };
  });
}

/** Managers remove others; anyone but the owner may leave. */
export async function removeMember(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const leaving = c.user.id === memberId(c);
    const w = await requireWorkspace(tx, c.user.id, workspaceId(c), leaving ? undefined : MANAGERS, "NO KEY UPDATE");
    const target = await roleOf(tx, w.id, memberId(c));
    if (!target) throw notFound();
    if (target === "owner") throw new HttpError(422, "The owner cannot be removed.");
    if (!leaving && target === "admin") ensureCanManageAdmins(w.role);

    const boards = await boardIds(tx, w.id);
    await tx.query(`DELETE FROM ${t.board_members} WHERE board_id = ANY($1::uuid[]) AND user_id = $2`, [boards, memberId(c)]);
    await tx.query(`DELETE FROM ${t.workspace_members} WHERE workspace_id = $1 AND user_id = $2`, [w.id, memberId(c)]);
    await accessChanged(tx, boards, memberId(c));
    return { status: 204 };
  });
}
