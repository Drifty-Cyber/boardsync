import { createHash } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { pool, t } from "@/server/db";
import {
  addToBoard,
  addToWorkspace,
  api,
  count,
  createBoard,
  createUser,
  createWorkspace,
  eventsDuring,
  type TestBoard,
  type TestUser,
} from "../support/api";
import { TEST_DATABASE_URL } from "../support/database";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const issue = (board: { id: string }, as?: TestUser) => api("POST", `/boards/${board.id}/realtime-ticket`, { as });
const unused = (user: TestUser, board?: TestBoard) =>
  count("realtime_tickets", "user_id = $1 AND used_at IS NULL AND ($2::uuid IS NULL OR board_id = $2)", [user.id, board?.id ?? null]);

async function tickets(board: TestBoard, ...users: TestUser[]): Promise<void> {
  for (const user of users) expect((await issue(board, user)).status).toBe(201);
}

describe("realtime tickets", () => {
  it("issues a single-use ticket bound to board, user and role, storing only its hash", async () => {
    const board = await createBoard();
    const editor = await addToWorkspace(board.workspace);

    const response = await issue(board, editor);
    expect(response.status).toBe(201);
    expect(response.body.role).toBe("editor");
    const { ticket } = response.body;
    expect(ticket).toMatch(/^[0-9a-f]{64}$/);

    const { rows } = await pool().query(`SELECT * FROM ${t.realtime_tickets}`);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.token_hash).toBe(sha256(ticket));
    expect(row.token_hash).not.toBe(ticket);
    expect(row.board_id).toBe(board.id);
    expect(row.user_id).toBe(editor.id);
    expect(row.role).toBe("editor");
    expect(row.used_at).toBeNull();

    // The same statement realtime/src/db.ts consumes tickets with.
    const consume = () =>
      pool().query(
        `UPDATE ${t.realtime_tickets} SET used_at = now() WHERE token_hash = $1 AND board_id = $2 AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
        [sha256(ticket), board.id],
      );
    expect((await consume()).rowCount).toBe(1);
    expect((await consume()).rowCount).toBe(0);
  });

  it("lets a ticket live for at most 60 seconds by default", async () => {
    expect(process.env.REALTIME_TICKET_TTL_SECONDS).toBeFalsy();
    const board = await createBoard();

    const response = await issue(board, board.workspace.owner);

    const { rows } = await pool().query(`SELECT extract(epoch FROM expires_at - created_at)::float AS seconds, expires_at FROM ${t.realtime_tickets}`);
    expect(rows[0].seconds).toBeGreaterThan(0);
    expect(rows[0].seconds).toBeLessThanOrEqual(60);
    expect(response.body.expires_at).toBe(rows[0].expires_at.toISOString());
  });

  it("generates a different ticket every time", async () => {
    const board = await createBoard();

    const a = await issue(board, board.workspace.owner);
    const b = await issue(board, board.workspace.owner);

    expect(a.body.ticket).not.toBe(b.body.ticket);
  });

  it("refuses tickets for boards the user cannot see", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const member = await addToWorkspace(board.workspace);

    expect((await issue(board, member)).status).toBe(404);
    expect((await issue(board, await createUser())).status).toBe(404);
    expect((await issue(board)).status).toBe(401);
    expect(await count("realtime_tickets")).toBe(0);
  });

  it("gives viewers a viewer ticket and archived boards read-only tickets", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const viewer = await addToBoard(board, "viewer");

    expect((await issue(board, viewer)).body.role).toBe("viewer");

    await pool().query(`UPDATE ${t.boards} SET archived_at = now() WHERE id = $1`, [board.id]);
    expect((await issue(board, board.workspace.owner)).body.role).toBe("viewer");
    expect(await count("realtime_tickets", "role <> 'viewer'")).toBe(0);
  });

  it("rate limits ticket issuance per user", async () => {
    const board = await createBoard();

    for (let i = 0; i < 30; i++) expect((await issue(board, board.workspace.owner)).status).toBe(201);

    expect((await issue(board, board.workspace.owner)).status).toBe(429);
    expect(await count("realtime_tickets")).toBe(30);
  });

  it("prunes long-expired tickets", async () => {
    const board = await createBoard();
    await pool().query(
      `INSERT INTO ${t.realtime_tickets} (token_hash, board_id, user_id, user_name, role, expires_at)
       VALUES ($1, $3, $4, 'x', 'admin', now() - interval '2 hours'), ($2, $3, $4, 'x', 'admin', now() + interval '1 minute')`,
      ["a".repeat(64), "b".repeat(64), board.id, board.workspace.owner.id],
    );

    await pool().query(`SELECT "${process.env.DB_SCHEMA}".prune_expired()`);

    const { rows } = await pool().query(`SELECT token_hash FROM ${t.realtime_tickets}`);
    expect(rows).toEqual([{ token_hash: "b".repeat(64) }]);
  });
});

describe("withdrawing tickets", () => {
  async function scene(visibility: "workspace" | "private" = "workspace") {
    const workspace = await createWorkspace();
    const board = await createBoard(workspace, { visibility });
    const second = await createBoard(workspace, { visibility });
    const person = await addToBoard(board, "editor");
    await addToBoard(second, "editor", person);
    const bystander = await addToBoard(board, "editor");
    await addToBoard(second, "editor", bystander);
    for (const b of [board, second]) await tickets(b, person, bystander);
    return { workspace, board, second, person, bystander, owner: workspace.owner };
  }

  it("deletes a person's unused tickets when they are removed from the workspace", async () => {
    const { workspace, person, bystander, owner } = await scene();
    const elsewhere = await createBoard();
    await addToWorkspace(elsewhere.workspace, "member", person);
    await tickets(elsewhere, person);

    expect((await api("DELETE", `/workspaces/${workspace.id}/members/${person.id}`, { as: owner })).status).toBe(204);

    expect(await unused(person)).toBe(1);
    expect(await unused(person, elsewhere)).toBe(1);
    expect(await unused(bystander)).toBe(2);
  });

  it("deletes a person's unused tickets for a private board when they are removed from it", async () => {
    const { board, second, person, bystander, owner } = await scene("private");

    expect((await api("DELETE", `/boards/${board.id}/members/${person.id}`, { as: owner })).status).toBe(204);

    expect(await unused(person, board)).toBe(0);
    expect(await unused(person, second)).toBe(1);
    expect(await unused(bystander)).toBe(2);
  });

  it("deletes a person's unused tickets when their board role changes", async () => {
    const { board, second, person, bystander, owner } = await scene("private");

    expect((await api("PATCH", `/boards/${board.id}/members/${person.id}`, { as: owner, body: { role: "viewer" } })).status).toBe(200);

    expect(await unused(person, board)).toBe(0);
    expect(await unused(person, second)).toBe(1);
    expect(await unused(bystander)).toBe(2);
  });

  it("deletes a person's unused tickets when their workspace role changes", async () => {
    const { workspace, person, bystander, owner } = await scene();

    expect((await api("PATCH", `/workspaces/${workspace.id}/members/${person.id}`, { as: owner, body: { role: "admin" } })).status).toBe(200);

    expect(await unused(person)).toBe(0);
    expect(await unused(bystander)).toBe(2);
  });

  it("deletes every unused ticket of a board made private, and keeps used ones and other boards", async () => {
    const { board, second, person, bystander, owner } = await scene();
    await pool().query(`UPDATE ${t.realtime_tickets} SET used_at = now() WHERE board_id = $1 AND user_id = $2`, [board.id, bystander.id]);
    await tickets(board, bystander);

    expect((await api("PATCH", `/boards/${board.id}`, { as: owner, body: { visibility: "private" } })).status).toBe(200);

    expect(await count("realtime_tickets", "board_id = $1 AND used_at IS NULL", [board.id])).toBe(0);
    expect(await count("realtime_tickets", "board_id = $1 AND used_at IS NOT NULL", [board.id])).toBe(1);
    expect(await unused(person, second)).toBe(1);
    expect(await unused(bystander, second)).toBe(1);
  });

  it("limits how fast board members can be added", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const add = async () => {
      const person = await addToWorkspace(board.workspace);
      return api("POST", `/boards/${board.id}/members`, { as: board.workspace.owner, body: { email: person.email, role: "viewer" } });
    };

    for (let i = 0; i < 10; i++) expect((await add()).status).toBe(201);

    expect((await add()).status).toBe(429);
    expect(await count("board_members")).toBe(10);
  });

  it("limits board member additions per hour as well", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const person = await addToWorkspace(board.workspace);
    await pool().query(`INSERT INTO ${t.rate_limits} (key, hits, resets_at) VALUES ($1, 60, now() + interval '1 hour')`, [
      sha256(`member-add:h:${board.workspace.owner.id}`),
    ]);

    const response = await api("POST", `/boards/${board.id}/members`, { as: board.workspace.owner, body: { email: person.email, role: "viewer" } });

    expect(response.status).toBe(429);
    expect(await count("board_members")).toBe(0);
  });

  it("makes a ticket request wait for a removal in progress and then refuses it", async () => {
    const board = await createBoard();
    const person = await addToWorkspace(board.workspace);
    const remover = new pg.Client(TEST_DATABASE_URL);
    await remover.connect();
    try {
      // What removeMember does, held open before COMMIT.
      await remover.query("BEGIN");
      await remover.query(`SELECT 1 FROM ${t.workspaces} WHERE id = $1 FOR NO KEY UPDATE`, [board.workspace.id]);
      await remover.query(`DELETE FROM ${t.workspace_members} WHERE workspace_id = $1 AND user_id = $2`, [board.workspace.id, person.id]);

      let settled = false;
      const pending = issue(board, person).finally(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false);

      await remover.query("COMMIT");
      expect((await pending).status).toBe(404);
      expect(await unused(person)).toBe(0);
    } finally {
      await remover.end();
    }
  });

  it("leaves no usable ticket when tickets are requested while the member is being removed", async () => {
    let issued = 0;
    for (let i = 0; i < 15; i++) {
      const fromBoard = i % 2 === 0;
      const board = await createBoard(undefined, { visibility: fromBoard ? "private" : "workspace" });
      const person = fromBoard ? await addToBoard(board, "editor") : await addToWorkspace(board.workspace);
      const path = fromBoard ? `/boards/${board.id}/members/${person.id}` : `/workspaces/${board.workspace.id}/members/${person.id}`;

      // The removal starts at a different point among the requests on each run.
      const requests = Array.from({ length: 8 }, () => issue(board, person));
      const removal = new Promise((resolve) => setTimeout(resolve, i * 2)).then(() => api("DELETE", path, { as: board.workspace.owner }));
      const [removed, ...responses] = await Promise.all([removal, ...requests]);

      expect(removed.status, `iteration ${i}`).toBe(204);
      for (const response of responses) expect([201, 404], `iteration ${i}`).toContain(response.status);
      issued += responses.filter((r) => r.status === 201).length;
      expect(await unused(person), `iteration ${i}`).toBe(0);
    }
    // Without this the test could pass because no request ever got in first.
    expect(issued).toBeGreaterThan(0);
  });
});

describe("signing out", () => {
  it("closes the person's sockets and withdraws their tickets, but not anyone else's", async () => {
    const board = await createBoard();
    const person = await addToWorkspace(board.workspace);
    await tickets(board, person, board.workspace.owner);

    const events = await eventsDuring(async () => expect((await api("POST", "/auth/logout", { as: person })).status).toBe(204));

    expect(events).toEqual([{ type: "access_changed", board_id: board.id, user_id: person.id }]);
    expect(await unused(person)).toBe(0);
    expect(await unused(board.workspace.owner)).toBe(1);
  });

  it("leaves no usable ticket when one is issued at the same moment", async () => {
    for (let i = 0; i < 15; i++) {
      const board = await createBoard();
      const person = await addToWorkspace(board.workspace);
      await Promise.all([issue(board, person), issue(board, person), api("POST", "/auth/logout", { as: person })]);
      expect(await unused(person)).toBe(0);
    }
  });
});

it("does not let an outsider's request wait on someone else's workspace", async () => {
  const board = await createBoard();
  const outsider = await createUser();
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT 1 FROM ${t.workspaces} WHERE id = $1 FOR UPDATE`, [board.workspace.id]);
    expect((await api("PATCH", `/workspaces/${board.workspace.id}`, { as: outsider, body: { name: "x" } })).status).toBe(404);
    expect((await api("DELETE", `/boards/${board.id}`, { as: outsider })).status).toBe(404);
  } finally {
    await client.query("ROLLBACK");
    client.release();
  }
});
