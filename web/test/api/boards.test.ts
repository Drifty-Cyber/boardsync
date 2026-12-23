import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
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
  projectCard,
  roleOn,
  type TestBoard,
  type TestUser,
} from "../support/api";

const schema = () => `"${process.env.DB_SCHEMA}"`;

describe("effective board role", () => {
  it("computes the effective role from workspace and board membership", async () => {
    const workspace = await createWorkspace();
    const open = await createBoard(workspace);
    const hidden = await createBoard(workspace, { visibility: "private" });
    const admin = await addToWorkspace(workspace, "admin");
    const member = await addToWorkspace(workspace);
    const viewer = await addToWorkspace(workspace);
    await addToBoard(hidden, "viewer", viewer);
    const outsider = await createUser();

    expect(await roleOn(open, workspace.owner)).toBe("admin");
    expect(await roleOn(hidden, admin)).toBe("admin");
    expect(await roleOn(open, member)).toBe("editor");
    expect(await roleOn(hidden, member)).toBeNull();
    expect(await roleOn(hidden, viewer)).toBe("viewer");
    expect(await roleOn(open, outsider)).toBeNull();
  });

  it("picks the highest role when several apply", async () => {
    const open = await createBoard();
    const member = await addToWorkspace(open.workspace);
    await addToBoard(open, "viewer", member);

    // Workspace visibility gives editor, which beats the explicit viewer row.
    expect(await roleOn(open, member)).toBe("editor");
  });

  it("ignores board rows for people no longer in the workspace", async () => {
    const hidden = await createBoard(undefined, { visibility: "private" });
    const ghost = await createUser();
    await addToBoard(hidden, "admin", ghost);

    expect(await roleOn(hidden, ghost)).toBeNull();
  });
});

describe("boards", () => {
  it("creates boards for workspace members with the creator as board admin", async () => {
    const workspace = await createWorkspace();
    const member = await addToWorkspace(workspace);

    const response = await api("POST", `/workspaces/${workspace.id}/boards`, { as: member, body: { name: "Roadmap", visibility: "private" } });

    expect(response.status).toBe(201);
    expect(response.body.data.my_role).toBe("admin");
    expect(await roleOn({ id: response.body.data.id }, member)).toBe("admin");
    expect(await count("board_members", "board_id = $1 AND user_id = $2 AND role = 'admin'", [response.body.data.id, member.id])).toBe(1);
  });

  it("refuses board creation in someone else's workspace", async () => {
    const workspace = await createWorkspace();

    const response = await api("POST", `/workspaces/${workspace.id}/boards`, { as: await createUser(), body: { name: "X" } });

    expect(response.status).toBe(404);
    expect(await count("boards")).toBe(0);
  });

  it("refuses board creation without a token", async () => {
    const workspace = await createWorkspace();

    expect((await api("POST", `/workspaces/${workspace.id}/boards`, { body: { name: "X" } })).status).toBe(401);
    expect(await count("boards")).toBe(0);
  });

  it("returns 404 for private boards you are not on, and for malformed ids", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const member = await addToWorkspace(board.workspace);

    for (const path of [`/boards/${board.id}`, `/boards/${board.id}/activity`, `/boards/${board.id}/members`, "/boards/not-a-uuid"]) {
      expect((await api("GET", path, { as: member })).status, path).toBe(404);
    }
  });

  it("lets only board admins rename, change visibility or delete", async () => {
    const board = await createBoard();
    const editor = await addToWorkspace(board.workspace);

    expect((await api("PATCH", `/boards/${board.id}`, { as: editor, body: { name: "Mine now" } })).status).toBe(403);
    expect((await api("DELETE", `/boards/${board.id}`, { as: editor })).status).toBe(403);

    const events = await eventsDuring(async () => {
      const response = await api("PATCH", `/boards/${board.id}`, { as: board.workspace.owner, body: { visibility: "private" } });
      expect(response.status).toBe(200);
      expect(response.body.data.visibility).toBe("private");
    });

    // Visibility changes force everyone on the board to re-authorize.
    expect(events).toContainEqual({ type: "access_changed", board_id: board.id, user_id: null });
    expect(await roleOn(board, editor)).toBeNull();
  });

  it("announces board deletion to the real-time server", async () => {
    const board = await createBoard();

    const events = await eventsDuring(async () => {
      expect((await api("DELETE", `/boards/${board.id}`, { as: board.workspace.owner })).status).toBe(204);
    });

    expect(events.filter((e) => e.type === "board_deleted")).toEqual([{ type: "board_deleted", board_id: board.id }]);
  });

  it("sets and clears the archived flag and tells everyone to re-authorize each time", async () => {
    const board = await createBoard();
    const owner = board.workspace.owner;
    const patch = (archived: boolean) => api("PATCH", `/boards/${board.id}`, { as: owner, body: { archived } });
    const changed = { type: "access_changed", board_id: board.id, user_id: null };

    let archivedAt = "";
    const onArchive = await eventsDuring(async () => {
      const response = await patch(true);
      expect(response.status).toBe(200);
      archivedAt = response.body.data.archived_at;
    });
    expect(archivedAt).toEqual(expect.any(String));
    expect(onArchive).toEqual([changed]);

    // Archiving again keeps the first timestamp.
    expect((await patch(true)).body.data.archived_at).toBe(archivedAt);

    const onRestore = await eventsDuring(async () => {
      expect((await patch(false)).body.data.archived_at).toBeNull();
    });
    expect(onRestore).toEqual([changed]);
  });

  it("records a rename as activity and announces it", async () => {
    const board = await createBoard(undefined, { name: "Before" });

    const events = await eventsDuring(async () => {
      expect((await api("PATCH", `/boards/${board.id}`, { as: board.workspace.owner, body: { name: "After" } })).status).toBe(200);
    });

    const { rows } = await pool().query(`SELECT id, type, data FROM ${t.activities}`);
    expect(rows).toEqual([{ id: expect.any(Number), type: "board.renamed", data: { from: "Before", to: "After" } }]);
    expect(events).toEqual([{ type: "activity_added", board_id: board.id, activity_id: rows[0].id }]);
  });

  it("records nothing when the name does not change", async () => {
    const board = await createBoard(undefined, { name: "Same" });

    const events = await eventsDuring(async () => {
      expect((await api("PATCH", `/boards/${board.id}`, { as: board.workspace.owner, body: { name: "  Same  " } })).status).toBe(200);
    });

    expect(events).toEqual([]);
    expect(await count("activities")).toBe(0);
  });

  it("limits board creation to 60 an hour per user", async () => {
    const workspace = await createWorkspace();
    const key = createHash("sha256").update(`board-create:${workspace.owner.id}`).digest("hex");
    await pool().query(`INSERT INTO ${t.rate_limits} (key, hits, resets_at) VALUES ($1, 59, now() + interval '1 hour')`, [key]);
    const create = (as: TestUser) => api("POST", `/workspaces/${workspace.id}/boards`, { as, body: { name: "One more" } });

    expect((await create(workspace.owner)).status).toBe(201);
    const refused = await create(workspace.owner);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await count("boards")).toBe(1);

    // The budget is per user, not per workspace.
    expect((await create(await addToWorkspace(workspace))).status).toBe(201);
  });

  it("sends no event when the change is rolled back", async () => {
    const board = await createBoard();
    const owner = board.workspace.owner;
    expect((await api("POST", `/boards/${board.id}/realtime-ticket`, { as: owner })).status).toBe(201);
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Deferred, so it fails at COMMIT, after the handler has queued every notification.
    await pool().query(
      `CREATE OR REPLACE FUNCTION ${schema()}.fail_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced rollback'; END $$`,
    );
    await pool().query(
      `CREATE CONSTRAINT TRIGGER fail_commit AFTER UPDATE OR DELETE ON ${t.boards} DEFERRABLE INITIALLY DEFERRED
       FOR EACH ROW EXECUTE FUNCTION ${schema()}.fail_commit()`,
    );
    try {
      const events = await eventsDuring(async () => {
        const patched = await api("PATCH", `/boards/${board.id}`, { as: owner, body: { name: "New", visibility: "private", archived: true } });
        expect(patched.status).toBe(500);
        expect((await api("DELETE", `/boards/${board.id}`, { as: owner })).status).toBe(500);
      });

      expect(events).toEqual([]);
      expect(await count("activities")).toBe(0);
      expect(await count("realtime_tickets")).toBe(1);
      expect(await count("boards", "name = $1 AND visibility = 'workspace' AND archived_at IS NULL", [board.name])).toBe(1);
    } finally {
      await pool().query(`DROP TRIGGER fail_commit ON ${t.boards}`);
      await pool().query(`DROP FUNCTION ${schema()}.fail_commit()`);
      log.mockRestore();
    }
  });

  async function fill(board: TestBoard) {
    const owner = board.workspace.owner;
    const card = await projectCard(board);
    expect((await api("POST", `/boards/${board.id}/cards/${card}/comments`, { as: owner, body: { body: "hello" } })).status).toBe(201);
    expect((await api("POST", `/boards/${board.id}/realtime-ticket`, { as: owner })).status).toBe(201);
  }

  const contents = async (board: TestBoard) => ({
    comments: await count("comments", "board_id = $1", [board.id]),
    realtime_tickets: await count("realtime_tickets", "board_id = $1", [board.id]),
    activities: await count("activities", "board_id = $1", [board.id]),
  });

  it("deletes a board's comments, tickets and activities with the board", async () => {
    const board = await createBoard();
    const other = await createBoard(board.workspace);
    await fill(board);
    await fill(other);

    expect((await api("DELETE", `/boards/${board.id}`, { as: board.workspace.owner })).status).toBe(204);

    expect(await contents(board)).toEqual({ comments: 0, realtime_tickets: 0, activities: 0 });
    expect(await contents(other)).toEqual({ comments: 1, realtime_tickets: 1, activities: 1 });
  });

  it("deletes comments, tickets and activities with the workspace", async () => {
    const board = await createBoard();
    const elsewhere = await createBoard();
    await fill(board);
    await fill(elsewhere);

    expect((await api("DELETE", `/workspaces/${board.workspace.id}`, { as: board.workspace.owner })).status).toBe(204);

    expect(await count("boards", "id = $1", [board.id])).toBe(0);
    expect(await contents(board)).toEqual({ comments: 0, realtime_tickets: 0, activities: 0 });
    expect(await contents(elsewhere)).toEqual({ comments: 1, realtime_tickets: 1, activities: 1 });
  });
});

describe("board members", () => {
  it("adds workspace members to a private board and logs it", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const member = await addToWorkspace(board.workspace);

    const events = await eventsDuring(async () => {
      const response = await api("POST", `/boards/${board.id}/members`, { as: board.workspace.owner, body: { email: member.email, role: "viewer" } });
      expect(response.status).toBe(201);
    });

    expect(await roleOn(board, member)).toBe("viewer");
    expect(await count("activities", "type = 'member.added'")).toBe(1);
    expect(events).toContainEqual({ type: "access_changed", board_id: board.id, user_id: member.id });
  });

  it("refuses people outside the workspace", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const stranger = await createUser();

    const response = await api("POST", `/boards/${board.id}/members`, { as: board.workspace.owner, body: { email: stranger.email, role: "editor" } });

    expect(response.status).toBe(422);
    expect(response.body.errors).toHaveProperty("email");
    expect(await count("board_members")).toBe(0);
  });

  it("stops editors and viewers from managing members", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const editor = await addToBoard(board, "editor");
    const viewer = await addToBoard(board, "viewer");
    const target = await addToWorkspace(board.workspace);

    for (const actor of [editor, viewer]) {
      expect((await api("POST", `/boards/${board.id}/members`, { as: actor, body: { email: target.email, role: "admin" } })).status).toBe(403);
      expect((await api("PATCH", `/boards/${board.id}/members/${actor.id}`, { as: actor, body: { role: "admin" } })).status).toBe(403);
    }
    expect(await count("board_members", "role = 'admin'")).toBe(0);
  });

  it("kicks a removed member's sockets", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const editor = await addToBoard(board, "editor");

    const events = await eventsDuring(async () => {
      expect((await api("DELETE", `/boards/${board.id}/members/${editor.id}`, { as: board.workspace.owner })).status).toBe(204);
    });

    expect(await roleOn(board, editor)).toBeNull();
    expect(events).toContainEqual({ type: "access_changed", board_id: board.id, user_id: editor.id });
  });

  it("keeps at least one admin when no workspace manager exists besides them", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const boardAdmin = await addToBoard(board, "admin");

    // Only the workspace owner remains as a manager, so demotion is fine.
    expect((await api("PATCH", `/boards/${board.id}/members/${boardAdmin.id}`, { as: boardAdmin, body: { role: "editor" } })).status).toBe(200);
  });

  it("refuses to remove or demote the last admin when nobody else could manage the board", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const owner = board.workspace.owner;
    await addToBoard(board, "admin", owner);
    await addToBoard(board, "editor");

    const events = await eventsDuring(async () => {
      const demoted = await api("PATCH", `/boards/${board.id}/members/${owner.id}`, { as: owner, body: { role: "editor" } });
      expect(demoted.status).toBe(422);
      expect(demoted.body.message).toBe("A board needs at least one admin.");
      expect((await api("DELETE", `/boards/${board.id}/members/${owner.id}`, { as: owner })).status).toBe(422);
    });

    expect(events).toEqual([]);
    expect(await count("board_members", "user_id = $1 AND role = 'admin'", [owner.id])).toBe(1);
  });

  it("does not count an admin row left by someone who is no longer in the workspace", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const owner = board.workspace.owner;
    await addToBoard(board, "admin", owner);
    await addToBoard(board, "admin", await createUser());

    expect((await api("DELETE", `/boards/${board.id}/members/${owner.id}`, { as: owner })).status).toBe(422);
  });

  it("lets the last board row admin go when another board admin remains", async () => {
    const board = await createBoard(undefined, { visibility: "private" });
    const owner = board.workspace.owner;
    await addToBoard(board, "admin", owner);
    await addToBoard(board, "admin");

    expect((await api("DELETE", `/boards/${board.id}/members/${owner.id}`, { as: owner })).status).toBe(204);
  });
});

const ACTORS = ["no token", "outsider", "workspace member not on the board", "viewer", "editor", "board admin"] as const;
type Actor = (typeof ACTORS)[number];

async function fixture() {
  const board = await createBoard(undefined, { visibility: "private" });
  const viewer = await addToBoard(board, "viewer");
  const editor = await addToBoard(board, "editor");
  const admin = await addToBoard(board, "admin");
  const target = await addToBoard(board, "viewer");
  const candidate = await addToWorkspace(board.workspace);
  const card = await projectCard(board);
  const { rows } = await pool().query<{ id: number }>(
    `INSERT INTO ${t.comments} (board_id, card_id, user_id, body) VALUES ($1, $2, $3, 'by the admin') RETURNING id`,
    [board.id, card, admin.id],
  );
  const users: Record<Actor, TestUser | undefined> = {
    "no token": undefined,
    outsider: await createUser(),
    "workspace member not on the board": await addToWorkspace(board.workspace),
    viewer,
    editor,
    "board admin": admin,
  };
  return { base: `/boards/${board.id}`, users, target, candidate, card, comment: rows[0]!.id };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
type Row = {
  name: string;
  route: string;
  path: (f: Fixture, actor?: TestUser) => string;
  body?: (f: Fixture) => unknown;
  /** Expected statuses for viewer, editor and board admin. Everyone before them gets 401 or 404. */
  allowed: [number, number, number];
};

const MATRIX: Row[] = [
  { name: "read a board", route: "GET /boards/:uuid", path: (f) => f.base, allowed: [200, 200, 200] },
  { name: "update a board", route: "PATCH /boards/:uuid", path: (f) => f.base, body: () => ({ name: "Renamed" }), allowed: [403, 403, 200] },
  { name: "delete a board", route: "DELETE /boards/:uuid", path: (f) => f.base, allowed: [403, 403, 204] },
  { name: "list members", route: "GET /boards/:uuid/members", path: (f) => `${f.base}/members`, allowed: [200, 200, 200] },
  { name: "add a member", route: "POST /boards/:uuid/members", path: (f) => `${f.base}/members`, body: (f) => ({ email: f.candidate.email, role: "editor" }), allowed: [403, 403, 201] },
  { name: "change a member's role", route: "PATCH /boards/:uuid/members/:id", path: (f) => `${f.base}/members/${f.target.id}`, body: () => ({ role: "editor" }), allowed: [403, 403, 200] },
  { name: "remove someone else", route: "DELETE /boards/:uuid/members/:id", path: (f) => `${f.base}/members/${f.target.id}`, allowed: [403, 403, 204] },
  { name: "leave the board", route: "DELETE /boards/:uuid/members/:id", path: (f, actor) => `${f.base}/members/${actor?.id ?? f.target.id}`, allowed: [204, 204, 204] },
  { name: "get a realtime ticket", route: "POST /boards/:uuid/realtime-ticket", path: (f) => `${f.base}/realtime-ticket`, allowed: [201, 201, 201] },
  { name: "read the activity log", route: "GET /boards/:uuid/activity", path: (f) => `${f.base}/activity`, allowed: [200, 200, 200] },
  { name: "read comments", route: "GET /boards/:uuid/cards/:uuid/comments", path: (f) => `${f.base}/cards/${f.card}/comments`, allowed: [200, 200, 200] },
  { name: "write a comment", route: "POST /boards/:uuid/cards/:uuid/comments", path: (f) => `${f.base}/cards/${f.card}/comments`, body: () => ({ body: "hi" }), allowed: [403, 201, 201] },
  { name: "delete another person's comment", route: "DELETE /boards/:uuid/comments/:id", path: (f) => `${f.base}/comments/${f.comment}`, allowed: [403, 403, 204] },
];

/** Everything a refused request could have changed. */
async function state() {
  const { rows } = await pool().query(
    `SELECT (SELECT json_agg(b.name) FROM ${t.boards} b) AS boards,
            (SELECT json_agg(m.user_id || ':' || m.role ORDER BY m.user_id) FROM ${t.board_members} m) AS members,
            (SELECT count(*) FROM ${t.comments} WHERE deleted_at IS NULL) AS comments,
            (SELECT count(*) FROM ${t.realtime_tickets}) AS tickets,
            (SELECT count(*) FROM ${t.activities}) AS activities`,
  );
  return rows[0];
}

describe("authorization matrix", () => {
  it("covers every board route in the router", () => {
    const source = readFileSync(new URL("../../src/server/router.ts", import.meta.url), "utf8");
    const routes = [...source.matchAll(/route\("([A-Z]+)", "(\/boards[^"]*)"/g)].map((m) => `${m[1]} ${m[2]}`);

    expect(routes.length).toBeGreaterThan(0);
    expect([...new Set(MATRIX.map((row) => row.route))].sort()).toEqual(routes.sort());
  });

  it.each(MATRIX)("only lets the right people $name", async (row) => {
    const expected = [401, 404, 404, ...row.allowed];
    for (const [i, actor] of ACTORS.entries()) {
      const f = await fixture();
      const user = f.users[actor];
      const before = await state();

      const response = await api(row.route.split(" ")[0]!, row.path(f, user), { as: user, body: row.body?.(f) });

      expect(response.status, actor).toBe(expected[i]);
      if (response.status >= 400) expect(await state(), actor).toEqual(before);
    }
  });

  it("returns 404 for a board that does not exist", async () => {
    const user = (await createWorkspace()).owner;

    expect((await api("GET", `/boards/${randomUUID()}`, { as: user })).status).toBe(404);
  });
});
