import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readBoard } from "../src/board-schema.js";
import type { Database } from "../src/db.js";
import type { RealtimeServer } from "../src/server.js";
import { TestClient, waitFor, waitForAsync } from "./support/client.js";
import { createBoard, createUser, issueTicket, resetDatabase, table, testDatabase } from "./support/db.js";
import { addCard, addList, cardText, moveCard } from "./support/ops.js";
import { startServer, testConfig } from "./support/server.js";

let db: Database;
let server: RealtimeServer;
let url: string;
let board: string;
let ada: number;
let clients: TestClient[] = [];

async function join(): Promise<TestClient> {
  const c = new TestClient();
  clients.push(c);
  await c.connect(url, board, await issueTicket(db, board, ada, "editor", "Ada"));
  await waitFor(() => c.synced);
  return c;
}

async function count(name: string): Promise<number> {
  const r = await db.pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${table(name)} WHERE board_id = $1`, [board]);
  return Number(r.rows[0]!.n);
}

async function storedDoc(): Promise<Y.Doc> {
  const stored = await db.loadDocument(board);
  const doc = new Y.Doc();
  if (stored.snapshot) Y.applyUpdate(doc, stored.snapshot);
  for (const u of stored.updates) Y.applyUpdate(doc, u);
  return doc;
}

beforeAll(() => {
  db = testDatabase();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await resetDatabase(db);
  ada = await createUser(db, "Ada");
  board = await createBoard(db, ada);
  ({ server, url } = await startServer(db, testConfig({ compactAfterUpdates: 5, snapshotsToKeep: 3 })));
});
afterEach(async () => {
  for (const c of clients) c.destroy();
  clients = [];
  await server.close();
});

describe("persistence and snapshots", () => {
  it("appends merged updates and rebuilds the same document from the database", async () => {
    const a = await join();
    const list = addList(a.doc, "Todo");
    addCard(a.doc, list, "One");
    await waitForAsync(async () => (await count("board_doc_updates")) > 0, 3000, "persisted update");
    expect(JSON.stringify(readBoard(await storedDoc()))).toBe(JSON.stringify(readBoard(a.doc)));
  });

  it("compacts the log into one state past the threshold, keeping a bounded set of snapshots", async () => {
    const a = await join();
    const list = addList(a.doc, "L");
    for (let i = 0; i < 25; i++) {
      addCard(a.doc, list, `card ${i}`);
      await new Promise((r) => setTimeout(r, 30)); // one persisted batch each
    }
    await server.peek(board)!.flush();

    const docs = await db.pool.query(`SELECT 1 FROM ${table("board_docs")} WHERE board_id = $1`, [board]);
    expect(docs.rowCount).toBe(1);
    expect(await count("board_doc_updates")).toBeLessThan(5);
    expect(await count("board_doc_snapshots")).toBeLessThanOrEqual(3);
    expect(readBoard(await storedDoc()).cards).toHaveLength(25);
  });

  it("flushes and compacts when the last person leaves and the room unloads", async () => {
    const a = await join();
    addCard(a.doc, addList(a.doc, "L"), "Saved on unload");
    await a.disconnect();
    await waitFor(() => server.peek(board) === undefined, 3000, "room unload");
    await waitForAsync(async () => (await count("board_doc_snapshots")) > 0, 3000, "unload snapshot");

    expect(await count("board_doc_updates")).toBe(0);
    expect(readBoard(await storedDoc()).cards.map((c) => c.title)).toEqual(["Saved on unload"]);
    const snap = await db.pool.query<{ reason: string }>(`SELECT reason FROM ${table("board_doc_snapshots")} WHERE board_id = $1 ORDER BY id DESC LIMIT 1`, [board]);
    expect(snap.rows[0]?.reason).toBe("unload");
  });

  it("projects lists and cards into SQL for the API", async () => {
    const a = await join();
    const todo = addList(a.doc, "Todo");
    const done = addList(a.doc, "Done");
    const card = addCard(a.doc, todo, "Write tests");
    moveCard(a.doc, card, done);
    cardText(a.doc, card, "title").insert(11, "!");
    await new Promise((r) => setTimeout(r, 50));
    await server.peek(board)!.flush();

    const rows = await db.pool.query<{ id: string; list_id: string; title: string }>(`SELECT id, list_id, title FROM ${table("board_cards")} WHERE board_id = $1`, [board]);
    expect(rows.rows).toEqual([{ id: card, list_id: done, title: "Write tests!" }]);
    expect(await count("board_lists")).toBe(2);
  });

  it("cannot hijack another board's projected card by reusing its id", async () => {
    const victimBoard = await createBoard(db, ada);
    const victimCard = randomUUID();
    await db.project(victimBoard, [], [{ id: victimCard, listId: randomUUID(), pos: "a0", title: "Victim", description: "", archived: false }]);

    const a = await join();
    addCard(a.doc, addList(a.doc, "L"), "Attacker", undefined, victimCard);
    await new Promise((r) => setTimeout(r, 50));
    await server.peek(board)!.flush();

    const row = await db.pool.query<{ board_id: string; title: string }>(`SELECT board_id, title FROM ${table("board_cards")} WHERE id = $1`, [victimCard]);
    expect(row.rows).toEqual([{ board_id: victimBoard, title: "Victim" }]);
  });

  it("waits for a board that is being deleted before touching its rows, so the two cannot deadlock", async () => {
    const list = { id: randomUUID(), title: "Todo", pos: "a0", archived: false };
    await db.project(board, [list], []);

    const deleting = await db.pool.connect();
    let write: Promise<void>;
    try {
      // A delete locks the board first, then the rows that hang off it.
      await deleting.query("BEGIN");
      await deleting.query(`SELECT 1 FROM ${table("boards")} WHERE id = $1 FOR UPDATE`, [board]);
      write = db.project(board, [{ ...list, title: "Renamed" }], []);
      await waitForAsync(async () => {
        const { rows } = await db.pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FOR KEY SHARE%'");
        return rows.length > 0 ? rows : null;
      }, 3000, "the write to wait");
      // NOWAIT fails if the waiting write already holds the list row.
      await deleting.query(`SELECT 1 FROM ${table("board_lists")} WHERE board_id = $1 FOR UPDATE NOWAIT`, [board]);
    } finally {
      await deleting.query("ROLLBACK");
      deleting.release();
    }
    await write;
  });

  it("records activity attributed to the authenticated user and coalesces typing", async () => {
    const a = await join();
    const todo = addList(a.doc, "Todo");
    const done = addList(a.doc, "Done");
    const card = addCard(a.doc, todo, "Task");
    for (const ch of " one") {
      cardText(a.doc, card, "title").insert(cardText(a.doc, card, "title").length, ch);
      await new Promise((r) => setTimeout(r, 5));
    }
    moveCard(a.doc, card, done);

    const result = await waitForAsync(async () => {
      const r = await db.pool.query<{ type: string; user_id: string; data: Record<string, unknown> }>(
        `SELECT type, user_id, data FROM ${table("activities")} WHERE board_id = $1 ORDER BY id`,
        [board],
      );
      return r.rows.some((x) => x.type === "card.moved") ? r.rows : null;
    }, 3000, "activity rows");

    expect(result.map((r) => r.type)).toEqual(["list.created", "list.created", "card.created", "card.renamed", "card.moved"]);
    expect(result.every((r) => Number(r.user_id) === ada)).toBe(true);
    expect(result.find((r) => r.type === "card.renamed")!.data).toEqual({ to: "Task one" });
    expect(result.find((r) => r.type === "card.moved")!.data).toMatchObject({ from: "Todo", to: "Done" });
    await waitFor(() => a.events.some((e) => e.type === "activity" && e.activity.type === "card.moved"));
  });
});
