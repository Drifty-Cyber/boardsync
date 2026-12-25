import "server-only";
import { isUuid, positiveId } from "@/lib/safe-path";
import { requireBoard } from "./access";
import { type Db, pool, t, transaction } from "./db";
import { notify, recordActivity } from "./events";
import { type ApiResponse, type Context, forbidden, invalid, notFound } from "./http";
import { string, validate } from "./validate";

const boardId = (c: Context) => c.params[0]!;

type CommentRow = { id: number; card_id: string; body: string; user_id: number | null; user_name: string | null; created_at: Date };
type ActivityRow = { id: number; type: string; subject_id: string | null; data: unknown; user_id: number | null; user_name: string | null; created_at: Date };

const author = (row: { user_id: number | null; user_name: string | null }) => (row.user_id === null ? null : { id: row.user_id, name: row.user_name });

const present = (c: CommentRow) => ({ id: c.id, card_id: c.card_id, body: c.body, user: author(c), created_at: c.created_at.toISOString() });

/** Cards live in the CRDT; the projection tells us which ids exist on this board. Returns the title. */
async function requireCard(db: Db, board: string, card: string): Promise<string> {
  const { rows } = await db.query<{ title: string }>(`SELECT title FROM ${t.board_cards} WHERE board_id = $1 AND id = $2`, [board, card]);
  if (!rows[0]) throw notFound("Card not found. If you just created it, try again in a moment.");
  return rows[0].title;
}

const excerpt = (text: string) => ([...text].length > 120 ? `${[...text].slice(0, 120).join("").trimEnd()}...` : text);

export async function index(c: Context): Promise<ApiResponse> {
  const board = await requireBoard(pool(), c.user.id, boardId(c));
  await requireCard(pool(), board.id, c.params[1]!);
  const { rows } = await pool().query<CommentRow>(
    `SELECT c.id, c.card_id, c.body, c.user_id, u.name AS user_name, c.created_at FROM ${t.comments} c LEFT JOIN ${t.users} u ON u.id = c.user_id
     WHERE c.board_id = $1 AND c.card_id = $2 AND c.deleted_at IS NULL ORDER BY c.id LIMIT 500`,
    [board.id, c.params[1]],
  );
  return { status: 200, body: { data: rows.map(present) } };
}

export async function store(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const board = await requireBoard(tx, c.user.id, boardId(c), "editor", "SHARE");
    const card = c.params[1]!;
    const title = await requireCard(tx, board.id, card);
    const { body } = validate(c.body, { body: string({ max: 5000 }) });
    const { rows } = await tx.query<CommentRow>(
      `INSERT INTO ${t.comments} (board_id, card_id, user_id, body) VALUES ($1, $2, $3, $4) RETURNING id, card_id, body, user_id, created_at`,
      [board.id, card, c.user.id, body],
    );
    await recordActivity(tx, board.id, c.user.id, "comment.added", card, { card_title: excerpt(title), excerpt: excerpt(body) });
    await notify(tx, { type: "comments_changed", board_id: board.id, card_id: card });
    return { status: 201, body: { data: present({ ...rows[0]!, user_name: c.user.name }) } };
  });
}

/** Authors delete their own while they can still edit; board admins delete any. */
export async function destroy(c: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    const board = await requireBoard(tx, c.user.id, boardId(c), "viewer", "SHARE");
    // Scoped to this board, so ids cannot be probed or deleted across boards.
    const { rows } = await tx.query<{ id: number; user_id: number | null; card_id: string }>(
      `SELECT id, user_id, card_id FROM ${t.comments} WHERE id = $1 AND board_id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [Number(c.params[1]), board.id],
    );
    const comment = rows[0];
    if (!comment) throw notFound();
    const own = comment.user_id === c.user.id && board.role === "editor";
    if (!own && board.role !== "admin") throw forbidden();
    await tx.query(`UPDATE ${t.comments} SET deleted_at = now() WHERE id = $1`, [comment.id]);
    await notify(tx, { type: "comments_changed", board_id: board.id, card_id: comment.card_id });
    return { status: 204 };
  });
}

const PAGE = 50;

/** Activity log, newest first, 50 at a time. */
export async function activity(c: Context): Promise<ApiResponse> {
  const board = await requireBoard(pool(), c.user.id, boardId(c));
  const before = c.query.get("before");
  const card = c.query.get("card_id");
  if (before !== null && positiveId(before) === null) throw invalid({ before: "The before field must be a positive integer." });
  if (card !== null && !isUuid(card)) throw invalid({ card_id: "The card id field must be a valid UUID." });

  const { rows } = await pool().query<ActivityRow>(
    `SELECT a.id, a.type, a.subject_id, a.data, a.user_id, u.name AS user_name, a.created_at FROM ${t.activities} a LEFT JOIN ${t.users} u ON u.id = a.user_id
     WHERE a.board_id = $1 AND ($2::bigint IS NULL OR a.id < $2) AND ($3::text IS NULL OR a.subject_id = $3) ORDER BY a.id DESC LIMIT ${PAGE}`,
    [board.id, before, card?.toLowerCase() ?? null],
  );
  return {
    status: 200,
    body: {
      data: rows.map((a) => ({ id: a.id, type: a.type, subject_id: a.subject_id, data: a.data, user: author(a), created_at: a.created_at.toISOString() })),
      next_before: rows.length === PAGE ? rows.at(-1)!.id : null,
    },
  };
}
