import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import type { Database } from "../src/db.js";
import { NotifyListener } from "../src/notify.js";
import { CLOSE } from "../src/protocol.js";
import type { RealtimeServer } from "../src/server.js";
import { sleep, TestClient, waitFor } from "./support/client.js";
import { createBoard, createUser, issueTicket, resetDatabase, table, TEST_DATABASE_URL, TEST_SCHEMA, testDatabase } from "./support/db.js";
import { addCard, addList } from "./support/ops.js";
import { startServer, testConfig } from "./support/server.js";

let db: Database;
let server: RealtimeServer;
let url: string;
let clients: TestClient[] = [];
let owner: number;
let board: string;

function client(): TestClient {
  const c = new TestClient();
  clients.push(c);
  return c;
}

beforeAll(() => {
  db = testDatabase();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await resetDatabase(db);
  ({ server, url } = await startServer(db, testConfig({}, { maxConnectionsPerUser: 3 })));
  owner = await createUser(db, "Owner");
  board = await createBoard(db, owner);
});
afterEach(async () => {
  for (const c of clients) c.destroy();
  clients = [];
  await server.close();
});

describe("upgrade authentication", () => {
  it("accepts a valid ticket and tells the client who it is", async () => {
    const c = client();
    await c.connect(url, board, await issueTicket(db, board, owner, "admin", "Owner"));
    const hello = await waitFor(() => c.events.find((e) => e.type === "hello"));
    expect(hello).toMatchObject({ user: { id: owner, name: "Owner" }, role: "admin" });
    await waitFor(() => c.synced, 3000, "sync");
  });

  it("refuses missing, foreign and absent origins", async () => {
    const ticket = await issueTicket(db, board, owner);
    await expect(client().connect(url, board, ticket, "https://evil.example")).rejects.toThrow("HTTP 403");
    await expect(client().connect(url, board, ticket, null)).rejects.toThrow("HTTP 403");
  });

  it("refuses forged, malformed, expired, reused and wrong-board tickets", async () => {
    await expect(client().connect(url, board, "a".repeat(64))).rejects.toThrow("HTTP 401");
    await expect(client().connect(url, board, "short")).rejects.toThrow("HTTP 401");
    await expect(client().connect(url, "not-a-board", await issueTicket(db, board, owner))).rejects.toThrow("HTTP 401");

    const expired = await issueTicket(db, board, owner, "editor", "x", -1);
    await expect(client().connect(url, board, expired)).rejects.toThrow("HTTP 401");

    const other = await createBoard(db, owner);
    const forOther = await issueTicket(db, other, owner);
    await expect(client().connect(url, board, forOther)).rejects.toThrow("HTTP 401");

    const once = await issueTicket(db, board, owner);
    await client().connect(url, board, once);
    await expect(client().connect(url, board, once)).rejects.toThrow("HTTP 401");
  });

  it("accepts tickets written the way Laravel writes them (naive UTC), whatever the server time zone", async () => {
    const ticket = "c".repeat(64);
    const { createHash } = await import("node:crypto");
    const inThirtySeconds = new Date(Date.now() + 30_000).toISOString().replace("T", " ").replace("Z", "");
    await db.pool.query(
      `INSERT INTO ${table("realtime_tickets")} (token_hash, board_id, user_id, user_name, role, expires_at) VALUES ($1, $2, $3, 'Owner', 'admin', $4)`,
      [createHash("sha256").update(ticket).digest("hex"), board, owner, inThirtySeconds],
    );
    const zone = await db.pool.query<{ TimeZone: string }>("SHOW timezone");
    expect(zone.rows[0]!.TimeZone).toBe("UTC");
    await client().connect(url, board, ticket);
  });

  it("lets exactly one of two racing sockets use a ticket", async () => {
    const ticket = await issueTicket(db, board, owner);
    const results = await Promise.allSettled([client().connect(url, board, ticket), client().connect(url, board, ticket)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });

  it("caps sockets per user", async () => {
    for (let i = 0; i < 3; i++) await client().connect(url, board, await issueTicket(db, board, owner));
    await expect(client().connect(url, board, await issueTicket(db, board, owner))).rejects.toThrow("HTTP 429");
  });
});

describe("per-board isolation", () => {
  it("never delivers one board's edits or presence to another board's sockets", async () => {
    const otherBoard = await createBoard(db, owner);
    const stranger = await createUser(db, "Stranger");

    const onA = client();
    const onB = client();
    await onA.connect(url, board, await issueTicket(db, board, owner));
    await onB.connect(url, otherBoard, await issueTicket(db, otherBoard, stranger));
    await waitFor(() => onA.synced && onB.synced);

    const received: Uint8Array[] = [];
    onB.ws!.on("message", (m: Buffer) => received.push(m));
    onA.awareness.setLocalStateField("cursor", { x: 1, y: 2 });
    const list = addList(onA.doc, "Secret plans");
    addCard(onA.doc, list, "Acquire competitor");
    await sleep(300);

    expect(received).toHaveLength(0);
    expect(onB.doc.getMap("lists").size).toBe(0);
    expect(onB.awareness.getStates().size).toBe(1); // only itself
  });

  it("drops document writes from viewers but still syncs to them", async () => {
    const viewerId = await createUser(db, "Viewer");
    const editor = client();
    const viewer = client();
    await editor.connect(url, board, await issueTicket(db, board, owner, "editor"));
    await viewer.connect(url, board, await issueTicket(db, board, viewerId, "viewer"));
    await waitFor(() => editor.synced && viewer.synced);

    addList(viewer.doc, "Viewer wrote this");
    await waitFor(() => viewer.events.find((e) => e.type === "notice" && e.code === "read_only"));
    await sleep(100);
    expect(editor.doc.getMap("lists").size).toBe(0);
    expect(server.peek(board)!.doc.getMap("lists").size).toBe(0);

    addList(editor.doc, "Editor wrote this");
    await waitFor(() => viewer.doc.getMap("lists").size === 2, 3000, "viewer receives editor change");
  });
});

describe("revocation", () => {
  it("closes only the affected user's sockets when their access changes", async () => {
    const memberId = await createUser(db, "Member");
    const ownerSocket = client();
    const memberSocket = client();
    await ownerSocket.connect(url, board, await issueTicket(db, board, owner));
    await memberSocket.connect(url, board, await issueTicket(db, board, memberId));
    await waitFor(() => ownerSocket.synced && memberSocket.synced);

    await server.handleApiEvent({ type: "access_changed", board_id: board, user_id: memberId });

    expect(await memberSocket.waitForClose()).toBe(CLOSE.ACCESS_CHANGED);
    await sleep(100);
    expect(ownerSocket.closeCode).toBeNull();
  });

  it("closes every socket with BOARD_GONE when the board is deleted", async () => {
    const a = client();
    await a.connect(url, board, await issueTicket(db, board, owner));
    await waitFor(() => a.synced);
    await server.handleApiEvent({ type: "board_deleted", board_id: board });
    expect(await a.waitForClose()).toBe(CLOSE.BOARD_GONE);
    expect(server.peek(board)).toBeUndefined();
  });

  it("acts on real NOTIFY messages from the API", async () => {
    const listener = new NotifyListener(testConfig().connection, `${TEST_SCHEMA}_events`, server, { info: () => undefined, warn: () => undefined, error: () => undefined });
    await listener.start();
    try {
      const a = client();
      await a.connect(url, board, await issueTicket(db, board, owner));
      await waitFor(() => a.synced);

      const sender = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await sender.connect();
      // Malformed payloads are ignored, then the real one is acted on.
      await sender.query(`SELECT pg_notify('${TEST_SCHEMA}_events', 'garbage')`);
      await sender.query(`SELECT pg_notify('${TEST_SCHEMA}_events', $1)`, [JSON.stringify({ type: "access_changed", board_id: board, user_id: owner })]);
      await sender.end();

      expect(await a.waitForClose()).toBe(CLOSE.ACCESS_CHANGED);
    } finally {
      await listener.stop();
    }
  });

  it("relays comment and activity notifications to the room", async () => {
    const a = client();
    await a.connect(url, board, await issueTicket(db, board, owner));
    await waitFor(() => a.synced);
    const card = "6f1c1a52-2f4b-4bb8-8d0b-0c6f6e9b2a11";
    await server.handleApiEvent({ type: "comments_changed", board_id: board, card_id: card });
    await waitFor(() => a.events.find((e) => e.type === "comments_changed" && e.cardId === card));

    const id = await db.insertActivity(board, owner, "comment.added", card, { excerpt: "hi" });
    await server.handleApiEvent({ type: "activity_added", board_id: board, activity_id: id });
    const event = await waitFor(() => a.events.find((e) => e.type === "activity"));
    expect(event).toMatchObject({ activity: { id, type: "comment.added", user: { id: owner, name: "Owner" } } });
  });
});
