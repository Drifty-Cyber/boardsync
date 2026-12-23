import "server-only";
import type { BoardRole, WorkspaceRole } from "@/lib/api-types";
import { type Db, t } from "./db";
import { forbidden, notFound } from "./http";

/**
 * Who may do what. Every handler starts with one of the require* functions.
 * People with no role get 404, so ids cannot be probed; people whose role is
 * too low get 403.
 */

const RANK: Record<BoardRole, number> = { viewer: 1, editor: 2, admin: 3 };

export type Workspace = { id: number; name: string; role: WorkspaceRole };
export type Board = {
  id: string;
  name: string;
  visibility: "workspace" | "private";
  archived_at: Date | null;
  created_at: Date;
  workspace_id: number;
  workspace_name: string;
  role: BoardRole;
};

/**
 * Row lock on the workspace for the rest of the transaction. Changes to people
 * or boards take "NO KEY UPDATE", ticket issuing takes "SHARE", so a ticket is
 * never handed out from a role that is being taken away at that moment. Always
 * taken before a board's data is read, and always the workspace row, so there
 * is a single lock order and no deadlock. Only the caller's own workspaces are
 * locked, so outsiders cannot make anyone wait.
 */
export type Lock = "NO KEY UPDATE" | "SHARE";

async function lockWorkspace(db: Db, userId: number, workspace: string, id: number | string, lock: Lock): Promise<void> {
  await db.query(
    `SELECT 1 FROM ${t.workspaces} w WHERE w.id = ${workspace}
       AND EXISTS (SELECT 1 FROM ${t.workspace_members} m WHERE m.workspace_id = w.id AND m.user_id = $2) FOR ${lock} OF w`,
    [id, userId],
  );
}

export async function requireWorkspace(db: Db, userId: number, workspaceId: number, allowed?: WorkspaceRole[], lock?: Lock): Promise<Workspace> {
  if (lock) await lockWorkspace(db, userId, "$1::bigint", workspaceId, lock);
  const { rows } = await db.query<Workspace>(
    `SELECT w.id, w.name, m.role FROM ${t.workspaces} w
     JOIN ${t.workspace_members} m ON m.workspace_id = w.id AND m.user_id = $2 WHERE w.id = $1`,
    [workspaceId, userId],
  );
  const workspace = rows[0];
  if (!workspace) throw notFound();
  if (allowed && !allowed.includes(workspace.role)) throw forbidden();
  return workspace;
}

/**
 * Effective board role, as SQL over `b` (boards), `m` (the user's workspace
 * row, inner joined, so leaving the workspace ends all board access) and `bm`
 * (their explicit board row, if any): managers are admins everywhere, members
 * edit workspace-visible boards, and an explicit row can only raise that.
 */
const ROLE = `CASE
  WHEN m.role IN ('owner', 'admin') OR bm.role = 'admin' THEN 'admin'
  WHEN bm.role = 'editor' OR (m.role = 'member' AND b.visibility = 'workspace') THEN 'editor'
  ELSE bm.role END`;

const BOARDS = `SELECT b.id, b.name, b.visibility, b.archived_at, b.created_at, b.workspace_id, w.name AS workspace_name, ${ROLE} AS role
  FROM ${t.boards} b
  JOIN ${t.workspaces} w ON w.id = b.workspace_id
  JOIN ${t.workspace_members} m ON m.workspace_id = b.workspace_id AND m.user_id = $1
  LEFT JOIN ${t.board_members} bm ON bm.board_id = b.id AND bm.user_id = $1`;

export async function requireBoard(db: Db, userId: number, boardId: string, needed: BoardRole = "viewer", lock?: Lock): Promise<Board> {
  if (lock) await lockWorkspace(db, userId, `(SELECT workspace_id FROM ${t.boards} WHERE id = $1)`, boardId, lock);
  const { rows } = await db.query<Omit<Board, "role"> & { role: BoardRole | null }>(`${BOARDS} WHERE b.id = $2`, [userId, boardId]);
  const board = rows[0];
  if (!board?.role) throw notFound();
  if (RANK[board.role] < RANK[needed]) throw forbidden();
  return board as Board;
}

/** Open (not archived) boards of a workspace the user may see. Others are never loaded. */
export async function visibleBoards(db: Db, userId: number, workspaceId: number): Promise<Board[]> {
  const { rows } = await db.query<Board>(
    `SELECT * FROM (${BOARDS} WHERE b.workspace_id = $2 AND b.archived_at IS NULL) boards WHERE role IS NOT NULL ORDER BY name, id`,
    [userId, workspaceId],
  );
  return rows;
}

export const presentBoard = (b: Board) => ({
  id: b.id,
  name: b.name,
  visibility: b.visibility,
  workspace: { id: b.workspace_id, name: b.workspace_name },
  my_role: b.role,
  archived_at: b.archived_at?.toISOString() ?? null,
  created_at: b.created_at.toISOString(),
});
