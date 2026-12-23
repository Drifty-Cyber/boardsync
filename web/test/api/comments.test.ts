import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { pool, t } from "@/server/db";
import {
  addToBoard,
  addToWorkspace,
  api,
  count,
  createBoard,
  createUser,
  eventsDuring,
  projectCard,
  type TestBoard,
  type TestUser,
} from "../support/api";

const commentsPath = (board: { id: string }, card: string) => `/boards/${board.id}/cards/${card}/comments`;
const post = (board: TestBoard, card: string, as: TestUser, body: unknown) => api("POST", commentsPath(board, card), { as, body: { body } });
const remove = (board: { id: string }, comment: number, as: TestUser) => api("DELETE", `/boards/${board.id}/comments/${comment}`, { as });

async function insertComment(board: TestBoard, card: string, user: TestUser, body = "mine"): Promise<number> {
  const { rows } = await pool().query<{ id: number }>(
    `INSERT INTO ${t.comments} (board_id, card_id, user_id, body) VALUES ($1, $2, $3, $4) RETURNING id`,
    [board.id, card, user.id, body],
  );
  return rows[0]!.id;
}

async function insertActivities(board: TestBoard, total: number, subject: string | null = null): Promise<void> {
  await pool().query(
    `INSERT INTO ${t.activities} (board_id, user_id, type, subject_id, data)
     SELECT $1, $2, 'card.created', $3, json_build_object('n', n) FROM generate_series(1, $4::int) AS n ORDER BY n`,
    [board.id, board.workspace.owner.id, subject, total],
  );
}

describe("comments", () => {
  it("lets editors comment on cards that exist on the board", async () => {
    const board = await createBoard();
    const editor = await addToWorkspace(board.workspace);
    const card = await projectCard(board, "Ship it");

    const events = await eventsDuring(async () => {
      const response = await post(board, card, editor, "  <script>alert(1)</script> hi  ");
      expect(response.status).toBe(201);
      expect(response.body.data.body).toBe("<script>alert(1)</script> hi");
      expect(response.body.data.user.id).toBe(editor.id);
    });

    const listed = await api("GET", commentsPath(board, card), { as: editor });
    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);

    const { rows } = await pool().query(`SELECT data FROM ${t.activities} WHERE type = 'comment.added'`);
    expect(rows[0].data.card_title).toBe("Ship it");
    expect(events.filter((e) => e.type === "comments_changed")).toEqual([{ type: "comments_changed", board_id: board.id, card_id: card }]);
  });

  it("refuses comments from viewers and outsiders", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const viewer = await addToBoard(board, "viewer");
    const card = await projectCard(board);

    expect((await post(board, card, viewer, "hi")).status).toBe(403);
    expect((await post(board, card, await createUser(), "hi")).status).toBe(404);
    // Viewers can still read.
    expect((await api("GET", commentsPath(board, card), { as: viewer })).status).toBe(200);
    expect(await count("comments")).toBe(0);
  });

  it("refuses cards from another board", async () => {
    const board = await createBoard();
    const other = await createBoard(board.workspace);
    const card = await projectCard(other);
    const owner = board.workspace.owner;

    expect((await post(board, card, owner, "hi")).status).toBe(404);
    expect((await api("GET", commentsPath(board, card), { as: owner })).status).toBe(404);
    expect((await api("GET", commentsPath(board, "not-a-uuid"), { as: owner })).status).toBe(404);
    expect(await count("comments")).toBe(0);
  });

  it("validates comment bodies", async () => {
    const board = await createBoard();
    const card = await projectCard(board);
    const owner = board.workspace.owner;

    for (const body of ["a".repeat(5001), "   ", "", 42, null, ["a"]]) {
      expect((await post(board, card, owner, body)).status, JSON.stringify(body).slice(0, 20)).toBe(422);
    }
    expect(await count("comments")).toBe(0);
  });

  it("counts comment length in characters, not UTF-16 units", async () => {
    const board = await createBoard();
    const card = await projectCard(board);
    const owner = board.workspace.owner;

    const accepted = await post(board, card, owner, "😀".repeat(5000));
    expect(accepted.status).toBe(201);
    expect(accepted.body.data.body).toBe("😀".repeat(5000));
    expect((await post(board, card, owner, "😀".repeat(5001))).status).toBe(422);
  });

  it("refuses NUL bytes and lone surrogates", async () => {
    const board = await createBoard();
    const card = await projectCard(board);

    for (const body of ["a\u0000b", "a\ud800b", "a\udc00"]) {
      const response = await post(board, card, board.workspace.owner, body);
      expect(response.status, JSON.stringify(body)).toBe(422);
      expect(response.body.errors).toHaveProperty("body");
    }
    expect(await count("comments")).toBe(0);
  });

  it("cuts activity excerpts at 120 characters", async () => {
    const board = await createBoard();
    const card = await projectCard(board, "T".repeat(200));
    const owner = board.workspace.owner;

    await post(board, card, owner, "😀".repeat(121));
    await post(board, card, owner, "b".repeat(120));

    const { rows } = await pool().query(`SELECT data FROM ${t.activities} ORDER BY id`);
    expect(rows[0].data).toEqual({ card_title: `${"T".repeat(120)}...`, excerpt: `${"😀".repeat(120)}...` });
    expect(rows[1].data.excerpt).toBe("b".repeat(120));
  });

  it("lets authors and board admins delete comments, nobody else", async () => {
    const board = await createBoard();
    const card = await projectCard(board);
    const author = await addToWorkspace(board.workspace);
    const other = await addToWorkspace(board.workspace);
    const comment = await insertComment(board, card, author);

    expect((await remove(board, comment, other)).status).toBe(403);
    expect((await remove(board, comment, author)).status).toBe(204);

    const second = await insertComment(board, card, author, "again");
    const events = await eventsDuring(async () => {
      expect((await remove(board, second, board.workspace.owner)).status).toBe(204);
    });

    expect(events).toEqual([{ type: "comments_changed", board_id: board.id, card_id: card }]);
    expect((await api("GET", commentsPath(board, card), { as: author })).body.data).toEqual([]);
  });

  it("answers 404 when a comment is deleted twice", async () => {
    const board = await createBoard();
    const card = await projectCard(board);
    const comment = await insertComment(board, card, board.workspace.owner);

    expect((await remove(board, comment, board.workspace.owner)).status).toBe(204);
    expect((await remove(board, comment, board.workspace.owner)).status).toBe(404);
  });

  it("does not let a viewer delete their own old comment", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const card = await projectCard(board);
    const viewer = await addToBoard(board, "viewer");
    const comment = await insertComment(board, card, viewer);

    expect((await remove(board, comment, viewer)).status).toBe(403);
    expect(await count("comments", "deleted_at IS NULL")).toBe(1);
  });

  it("cannot delete a comment through a different board", async () => {
    const board = await createBoard();
    const mine = await createBoard();
    const comment = await insertComment(board, randomUUID(), board.workspace.owner, "x");

    expect((await remove(mine, comment, mine.workspace.owner)).status).toBe(404);
    expect(await count("comments", "deleted_at IS NULL")).toBe(1);
  });

  it("rate limits comments per user", async () => {
    const board = await createBoard();
    const card = await projectCard(board);
    const owner = board.workspace.owner;

    for (let i = 1; i <= 20; i++) expect((await post(board, card, owner, `c${i}`)).status).toBe(201);

    expect((await post(board, card, owner, "spam")).status).toBe(429);
    expect(await count("comments")).toBe(20);
    expect((await post(board, card, await addToWorkspace(board.workspace), "mine")).status).toBe(201);
  });

  it("shows no user on comments and activity by a deleted account", async () => {
    const board = await createBoard();
    const card = await projectCard(board);
    const author = await addToWorkspace(board.workspace);
    expect((await post(board, card, author, "goodbye")).status).toBe(201);

    await pool().query(`DELETE FROM ${t.users} WHERE id = $1`, [author.id]);

    const listed = await api("GET", commentsPath(board, card), { as: board.workspace.owner });
    expect(listed.body.data).toEqual([expect.objectContaining({ body: "goodbye", user: null })]);
    const activity = await api("GET", `/boards/${board.id}/activity`, { as: board.workspace.owner });
    expect(activity.body.data).toEqual([expect.objectContaining({ type: "comment.added", user: null })]);
  });
});

describe("activity log", () => {
  it("pages the activity log newest first", async () => {
    const board = await createBoard();
    await insertActivities(board, 55);
    const as = board.workspace.owner;

    const first = await api("GET", `/boards/${board.id}/activity`, { as });
    expect(first.status).toBe(200);
    expect(first.body.data).toHaveLength(50);
    expect(first.body.data[0].data.n).toBe(55);

    const second = await api("GET", `/boards/${board.id}/activity?before=${first.body.next_before}`, { as });
    expect(second.body.data).toHaveLength(5);
    expect(second.body.next_before).toBeNull();
  });

  it("filters the activity log by card", async () => {
    const board = await createBoard();
    const other = await createBoard(board.workspace);
    const card = randomUUID();
    await insertActivities(board, 2, card);
    await insertActivities(board, 3, randomUUID());
    await insertActivities(other, 1, card);

    const response = await api("GET", `/boards/${board.id}/activity?card_id=${card.toUpperCase()}`, { as: board.workspace.owner });

    expect(response.status).toBe(200);
    expect(response.body.data.map((a: { subject_id: string }) => a.subject_id)).toEqual([card, card]);
  });

  it("refuses an invalid before or card_id", async () => {
    const board = await createBoard();
    const queries = [
      ["before", "0"], ["before", "-1"], ["before", "1.5"], ["before", "abc"], ["before", ""], ["before", "1; DROP TABLE users"],
      ["card_id", "abc"], ["card_id", ""], ["card_id", `${randomUUID()}x`],
    ] as const;

    for (const [field, value] of queries) {
      const response = await api("GET", `/boards/${board.id}/activity?${field}=${encodeURIComponent(value)}`, { as: board.workspace.owner });
      expect(response.status, `${field}=${value}`).toBe(422);
      expect(response.body.errors).toHaveProperty(field);
    }
  });
});
