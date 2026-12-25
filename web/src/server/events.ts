import "server-only";
import { channel, type Db, t } from "./db";

/**
 * Messages for the realtime server (ADR 0005). Always sent on the transaction
 * that makes the change: Postgres delivers a NOTIFY only if and when that
 * transaction commits, so a listener never acts on something that was undone.
 */
export type BoardEvent =
  | { type: "access_changed"; board_id: string; user_id: number | null }
  | { type: "board_deleted"; board_id: string }
  | { type: "comments_changed"; board_id: string; card_id: string }
  | { type: "activity_added"; board_id: string; activity_id: number };

export async function notify(tx: Db, event: BoardEvent): Promise<void> {
  await tx.query("SELECT pg_notify($1, $2)", [channel(), JSON.stringify(event)]);
}

/**
 * Someone's access to boards changed (everyone's when userId is null). Closes
 * their live sockets and also withdraws tickets issued but not used yet, which
 * would otherwise still open a socket for up to a minute afterwards.
 */
export async function accessChanged(tx: Db, boardIds: string[], userId: number | null): Promise<void> {
  if (boardIds.length === 0) return;
  await tx.query(
    `DELETE FROM ${t.realtime_tickets} WHERE board_id = ANY($1::uuid[]) AND used_at IS NULL AND ($2::bigint IS NULL OR user_id = $2)`,
    [boardIds, userId],
  );
  await tx.query(
    `SELECT pg_notify($1, json_build_object('type', 'access_changed', 'board_id', b, 'user_id', $3::bigint)::text) FROM unnest($2::uuid[]) AS b`,
    [channel(), boardIds, userId],
  );
}

export async function recordActivity(
  tx: Db,
  boardId: string,
  actorId: number,
  type: string,
  subjectId: string | null,
  data: Record<string, unknown>,
): Promise<void> {
  const { rows } = await tx.query<{ id: number }>(
    `INSERT INTO ${t.activities} (board_id, user_id, type, subject_id, data) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [boardId, actorId, type, subjectId, JSON.stringify(data)],
  );
  await notify(tx, { type: "activity_added", board_id: boardId, activity_id: rows[0]!.id });
}
