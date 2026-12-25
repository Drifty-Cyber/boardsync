import { describe, expect, it } from "vitest";
import { addToBoard, addToWorkspace, api, count, createBoard, createUser, createWorkspace, eventsDuring, roleOn, type TestResponse } from "../support/api";

const workspaceRole = async (workspaceId: number, userId: number) => {
  for (const role of ["owner", "admin", "member"]) {
    if (await count("workspace_members", "workspace_id = $1 AND user_id = $2 AND role = $3", [workspaceId, userId, role])) return role;
  }
  return null;
};
const names = (response: TestResponse): string[] => response.body.data.boards.map((b: { name: string }) => b.name).sort();

const ROUTES = (id: number | string, userId: number | string): [string, string, unknown?][] => [
  ["GET", `/workspaces/${id}`],
  ["PATCH", `/workspaces/${id}`, { name: "Hacked" }],
  ["DELETE", `/workspaces/${id}`],
  ["GET", `/workspaces/${id}/members`],
  ["POST", `/workspaces/${id}/members`, { email: "x@example.com", role: "member" }],
  ["PATCH", `/workspaces/${id}/members/${userId}`, { role: "member" }],
  ["DELETE", `/workspaces/${id}/members/${userId}`],
  ["POST", `/workspaces/${id}/boards`, { name: "Sneaky", visibility: "workspace" }],
];

describe("workspaces", () => {
  it("creates a workspace owned by the creator", async () => {
    const user = await createUser();

    const response = await api("POST", "/workspaces", { as: user, body: { name: "  Acme  " } });

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ name: "Acme", my_role: "owner" });
    expect(await workspaceRole(response.body.data.id, user.id)).toBe("owner");
  });

  it("requires authentication on every route", async () => {
    const workspace = await createWorkspace();

    for (const [method, path, body] of [["GET", "/workspaces"], ["POST", "/workspaces", { name: "x" }], ...ROUTES(workspace.id, workspace.owner.id)] as [string, string, unknown?][]) {
      expect([method, path, (await api(method, path, { body })).status]).toEqual([method, path, 401]);
    }
    expect(await count("workspaces")).toBe(1);
  });

  it("lists only workspaces the user belongs to", async () => {
    const mine = await createWorkspace();
    await createWorkspace();

    const response = await api("GET", "/workspaces", { as: mine.owner });

    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
    expect(response.body.data[0].id).toBe(mine.id);
  });

  it("hides workspaces from outsiders as not found", async () => {
    const workspace = await createWorkspace();
    const outsider = await createUser();

    for (const userId of [workspace.owner.id, outsider.id]) {
      for (const [method, path, body] of ROUTES(workspace.id, userId)) {
        expect([method, path, (await api(method, path, { as: outsider, body })).status]).toEqual([method, path, 404]);
      }
    }
    expect(await count("workspaces", "name = 'Acme'")).toBe(1);
    expect(await count("workspace_members")).toBe(1);
    expect(await count("boards")).toBe(0);
  });

  it("shows members only the boards they may open", async () => {
    const workspace = await createWorkspace();
    await createBoard(workspace, { name: "Open" });
    await createBoard(workspace, { name: "Secret", visibility: "private" });
    const invited = await createBoard(workspace, { name: "Invited", visibility: "private" });
    const member = await addToWorkspace(workspace);
    await addToBoard(invited, "viewer", member);

    const response = await api("GET", `/workspaces/${workspace.id}`, { as: member });
    expect(response.status).toBe(200);
    expect(names(response)).toEqual(["Invited", "Open"]);

    // Owners administer everything.
    expect(names(await api("GET", `/workspaces/${workspace.id}`, { as: workspace.owner }))).toContain("Secret");
  });

  it("lets only managers rename and only the owner delete", async () => {
    const workspace = await createWorkspace();
    const member = await addToWorkspace(workspace);
    const admin = await addToWorkspace(workspace, "admin");

    expect((await api("PATCH", `/workspaces/${workspace.id}`, { as: member, body: { name: "X" } })).status).toBe(403);
    expect((await api("PATCH", `/workspaces/${workspace.id}`, { as: admin, body: { name: "Renamed" } })).status).toBe(200);
    expect((await api("DELETE", `/workspaces/${workspace.id}`, { as: admin })).status).toBe(403);
    expect((await api("DELETE", `/workspaces/${workspace.id}`, { as: member })).status).toBe(403);
    expect(await count("workspaces", "name = 'Renamed'")).toBe(1);
  });

  it("tells the real-time server every board is gone when a workspace is deleted", async () => {
    const workspace = await createWorkspace();
    const boards = [await createBoard(workspace), await createBoard(workspace)];

    const events = await eventsDuring(async () => {
      expect((await api("DELETE", `/workspaces/${workspace.id}`, { as: workspace.owner })).status).toBe(204);
    });

    expect(events.filter((e) => e.type === "board_deleted").map((e) => e.board_id).sort()).toEqual(boards.map((b) => b.id).sort());
    expect(await count("boards")).toBe(0);
  });

  it("validates workspace names", async () => {
    const user = await createUser();

    for (const name of ["a".repeat(81), ["array"], "   ", 5, "a\u0000b", undefined]) {
      expect((await api("POST", "/workspaces", { as: user, body: { name } })).status).toBe(422);
    }
    expect(await count("workspaces")).toBe(0);
  });

  it("validates names when renaming", async () => {
    const workspace = await createWorkspace();
    const rename = (name: unknown) => api("PATCH", `/workspaces/${workspace.id}`, { as: workspace.owner, body: { name } });

    for (const name of ["a".repeat(81), ["array"], { a: 1 }, "", "   ", 5, null, "a\u0000b", "\ud800", undefined]) {
      const response = await rename(name);
      expect(response.status).toBe(422);
      expect(response.body.errors).toHaveProperty("name");
    }
    expect(await count("workspaces", "name = 'Acme'")).toBe(1);
    // The limit counts characters, not bytes or UTF-16 units.
    expect((await rename("\u{1F600}".repeat(80))).status).toBe(200);
  });

  it("limits how many workspaces one user can create in an hour", async () => {
    const user = await createUser();
    for (let i = 0; i < 20; i++) expect((await api("POST", "/workspaces", { as: user, body: { name: `W${i}` } })).status).toBe(201);

    const blocked = await api("POST", "/workspaces", { as: user, body: { name: "One more" } });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await count("workspaces")).toBe(20);
    expect((await api("POST", "/workspaces", { as: await createUser(), body: { name: "Mine" } })).status).toBe(201);
  });

  it("answers non-numeric, zero and huge ids with not found", async () => {
    const workspace = await createWorkspace();
    const as = workspace.owner;

    for (const id of ["abc", "0", "-1", "1.5", `0${workspace.id}`, "1e3", "999999999999", "99999999999999999999", "1%27%20OR%201=1"]) {
      for (const [method, path, body] of ROUTES(id, as.id)) {
        expect([method, path, (await api(method, path, { as, body })).status]).toEqual([method, path, 404]);
      }
      expect((await api("PATCH", `/workspaces/${workspace.id}/members/${id}`, { as, body: { role: "member" } })).status).toBe(404);
      expect((await api("DELETE", `/workspaces/${workspace.id}/members/${id}`, { as })).status).toBe(404);
    }
    expect(await count("workspaces")).toBe(1);
  });

  it("answers unknown methods and paths with not found", async () => {
    const workspace = await createWorkspace();
    const as = workspace.owner;

    for (const [method, path] of [["PUT", `/workspaces/${workspace.id}`], ["DELETE", "/workspaces"], ["GET", "/workspaces/"], ["GET", `/workspaces/${workspace.id}/nope`], ["GET", "/nope"]] as const) {
      expect([method, path, (await api(method, path, { as })).status]).toEqual([method, path, 404]);
    }
  });
});

describe("workspace members", () => {
  it("lets managers add existing users by email", async () => {
    const workspace = await createWorkspace();
    const board = await createBoard(workspace);
    const newbie = await createUser({ email: "new@example.com" });

    const events = await eventsDuring(async () => {
      const response = await api("POST", `/workspaces/${workspace.id}/members`, { as: workspace.owner, body: { email: "NEW@example.com", role: "member" } });
      expect(response.status).toBe(201);
    });

    expect(await workspaceRole(workspace.id, newbie.id)).toBe("member");
    expect(events).toContainEqual({ type: "access_changed", board_id: board.id, user_id: newbie.id });
  });

  it("refuses members who try to add people", async () => {
    const workspace = await createWorkspace();
    const member = await addToWorkspace(workspace);
    await createUser({ email: "friend@example.com" });

    const response = await api("POST", `/workspaces/${workspace.id}/members`, { as: member, body: { email: "friend@example.com", role: "member" } });

    expect(response.status).toBe(403);
    expect(await count("workspace_members")).toBe(2);
  });

  it("only lets the owner create or demote admins", async () => {
    const workspace = await createWorkspace();
    const admin = await addToWorkspace(workspace, "admin");
    const otherAdmin = await addToWorkspace(workspace, "admin");
    await createUser({ email: "x@example.com" });
    const demote = `/workspaces/${workspace.id}/members/${otherAdmin.id}`;

    expect((await api("POST", `/workspaces/${workspace.id}/members`, { as: admin, body: { email: "x@example.com", role: "admin" } })).status).toBe(403);
    expect((await api("PATCH", demote, { as: admin, body: { role: "member" } })).status).toBe(403);
    expect((await api("DELETE", demote, { as: admin })).status).toBe(403);
    expect((await api("PATCH", demote, { as: workspace.owner, body: { role: "member" } })).status).toBe(200);
  });

  it("never allows the owner to be demoted, removed or granted", async () => {
    const workspace = await createWorkspace();
    const admin = await addToWorkspace(workspace, "admin");
    const owner = `/workspaces/${workspace.id}/members/${workspace.owner.id}`;
    await createUser({ email: "a@b.co" });

    expect((await api("PATCH", owner, { as: admin, body: { role: "member" } })).status).toBe(422);
    expect((await api("DELETE", owner, { as: admin })).status).toBe(422);
    expect((await api("DELETE", owner, { as: workspace.owner })).status).toBe(422);
    expect((await api("POST", `/workspaces/${workspace.id}/members`, { as: workspace.owner, body: { email: "a@b.co", role: "owner" } })).status).toBe(422);
    expect(await workspaceRole(workspace.id, workspace.owner.id)).toBe("owner");
    expect(await count("workspace_members")).toBe(2);
  });

  it("removes a member from every board in the workspace and kicks their sockets", async () => {
    const workspace = await createWorkspace();
    const board = await createBoard(workspace, { visibility: "private" });
    const member = await addToWorkspace(workspace);
    await addToBoard(board, "editor", member);

    const events = await eventsDuring(async () => {
      expect((await api("DELETE", `/workspaces/${workspace.id}/members/${member.id}`, { as: workspace.owner })).status).toBe(204);
    });

    expect(await count("board_members", "board_id = $1 AND user_id = $2", [board.id, member.id])).toBe(0);
    expect(await roleOn(board, member)).toBeNull();
    expect(events).toContainEqual({ type: "access_changed", board_id: board.id, user_id: member.id });
  });

  it("lets members leave on their own", async () => {
    const workspace = await createWorkspace();
    const member = await addToWorkspace(workspace);

    expect((await api("DELETE", `/workspaces/${workspace.id}/members/${member.id}`, { as: member })).status).toBe(204);
    expect(await workspaceRole(workspace.id, member.id)).toBeNull();
  });

  it("rate limits adding members, which could be used to probe emails", async () => {
    const workspace = await createWorkspace();
    const add = (i: number) => api("POST", `/workspaces/${workspace.id}/members`, { as: workspace.owner, body: { email: `nobody${i}@example.com`, role: "member" } });

    for (let i = 1; i <= 10; i++) expect((await add(i)).status).toBe(422);
    expect((await add(11)).status).toBe(429);
  });

  it("adds a person once when two requests arrive together", async () => {
    const workspace = await createWorkspace();
    const user = await createUser({ email: "twice@example.com" });
    const add = () => api("POST", `/workspaces/${workspace.id}/members`, { as: workspace.owner, body: { email: "twice@example.com", role: "member" } });

    const responses = await Promise.all([add(), add()]);

    expect(responses.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await count("workspace_members", "user_id = $1", [user.id])).toBe(1);
  });
});
