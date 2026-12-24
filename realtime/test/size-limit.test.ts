import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Limits } from "../src/config.js";
import type { Database } from "../src/db.js";
import type { RealtimeServer } from "../src/server.js";
import { sameState, sleep, TestClient, waitFor, waitForAsync } from "./support/client.js";
import { createBoard, createUser, issueTicket, resetDatabase, table, testDatabase } from "./support/db.js";
import { addCard, addList, cardText } from "./support/ops.js";
import { startServer, testConfig } from "./support/server.js";

let db: Database;
let server: RealtimeServer;
let url: string;
let board: string;
let ada: number;
let grace: number;
let clients: TestClient[] = [];

const CAP = 64 * 1024;
/** High enough that only the size limit can refuse anything here. */
const roomy: Partial<Limits> = { updatesPerSecond: 10_000, updateBurst: 10_000, bytesPerSecond: 1e9, bytesBurst: 1e9 };

async function join(userId: number, doc?: Y.Doc): Promise<TestClient> {
  const c = new TestClient(doc);
  clients.push(c);
  await c.connect(url, board, await issueTicket(db, board, userId, "editor", `User ${userId}`));
  await waitFor(() => c.synced);
  return c;
}

const start = async (maxDocBytes = CAP, config: Parameters<typeof testConfig>[0] = {}) => {
  ({ server, url } = await startServer(db, testConfig(config, { ...roomy, maxDocBytes })));
};
const refused = (c: TestClient) => c.events.some((e) => e.type === "notice" && e.code === "doc_too_large");
const serverDoc = () => server.peek(board)!.doc;
const encodedSize = () => Y.encodeStateAsUpdate(serverDoc()).byteLength;

function rewrite(c: TestClient, card: string, value: string): void {
  const text = cardText(c.doc, card, "description");
  c.doc.transact(() => {
    text.delete(0, text.length);
    text.insert(0, value);
  });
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
  grace = await createUser(db, "Grace");
  board = await createBoard(db, ada);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of clients) c.destroy();
  clients = [];
  await server.close();
});

describe("board size limit", () => {
  it("measures the document, not the traffic: many rewrites of one card never fill a small board", async () => {
    await start();
    const a = await join(ada);
    const g = await join(grace);
    const list = addList(a.doc, "Todo");
    const card = addCard(a.doc, list, "Rewritten often");
    for (let i = 0; i < 60; i++) rewrite(a, card, (i % 2 ? "a" : "b").repeat(8000)); // about 7 times the cap
    await waitFor(() => sameState(a.doc, serverDoc()), 5000, "every rewrite to arrive");
    await waitFor(() => sameState(g.doc, a.doc), 5000, "Grace to catch up");

    const small = addCard(g.doc, list, "From someone who never edited before");
    await waitFor(() => serverDoc().getMap("cards").has(small), 3000, "the small card");
    expect(refused(a) || refused(g)).toBe(false);
    expect(encodedSize()).toBeLessThan(CAP / 4);
  });

  it("still refuses a board that really is too big, and never holds much more than the limit", async () => {
    await start();
    const a = await join(ada);
    const list = addList(a.doc, "Todo");
    for (let i = 0; i < 40; i++) cardText(a.doc, addCard(a.doc, list, `Card ${i}`), "description").insert(0, "x".repeat(8000));
    await waitFor(() => refused(a));
    await sleep(100);
    expect(encodedSize()).toBeLessThanOrEqual(CAP * 1.125);
  });

  it("counts updates Yjs cannot apply yet, so they cannot pile up in memory unseen", async () => {
    await start();
    const a = await join(ada);
    // Every second update is withheld, so the server can only park the rest.
    const hostile = new Y.Doc();
    const updates: Uint8Array[] = [];
    hostile.on("update", (u: Uint8Array) => updates.push(u));
    for (let i = 0; i < 80; i++) hostile.getArray("junk").push(["x".repeat(4000)]);
    updates.filter((_, i) => i % 2 === 1).forEach((u) => Y.applyUpdate(a.doc, u));
    // applyUpdate parks them locally without an event, so send them by hand.
    for (const u of updates.filter((_, i) => i % 2 === 1)) a.sendUpdate(u);
    await waitFor(() => refused(a));
    expect(encodedSize()).toBeLessThanOrEqual(CAP * 1.125);
  });

  it("lets people clear text on a full board, then takes the edits that were waiting", async () => {
    await start();
    const a = await join(ada);
    const g = await join(grace);
    const list = addList(a.doc, "Todo");
    const cards: string[] = [];
    for (let i = 0; i < 7; i++) {
      cards.push(addCard(a.doc, list, `Card ${i}`));
      cardText(a.doc, cards[i]!, "description").insert(0, "x".repeat(8000));
    }
    await waitFor(() => sameState(a.doc, serverDoc()) && sameState(g.doc, a.doc));

    const waiting = addCard(g.doc, list, "Waiting");
    cardText(g.doc, waiting, "description").insert(0, "y".repeat(16_000));
    await waitFor(() => refused(g), 3000, "the refusal");

    for (const id of cards.slice(0, 4)) cardText(a.doc, id, "description").delete(0, 8000);
    await waitFor(() => sameState(g.doc, serverDoc()) && sameState(a.doc, g.doc), 8000, "the waiting card to go in");
    expect(cardText(serverDoc(), waiting, "description").length).toBe(16_000);
  });

  it("does not measure a full board again for every message a client throws at it", async () => {
    await start();
    const a = await join(ada);
    const list = addList(a.doc, "Todo");
    for (let i = 0; i < 40; i++) cardText(a.doc, addCard(a.doc, list, `Card ${i}`), "description").insert(0, "x".repeat(8000));
    await waitFor(() => refused(a));
    const room = server.peek(board)!;
    const before = room.sizeChecks;
    const t0 = Date.now();
    for (let i = 0; i < 2000; i++) a.doc.getMap("lists").set(`junk-${i}`, i);
    await sleep(500);
    // At most one a second.
    expect(room.sizeChecks - before).toBeLessThanOrEqual(2 + (Date.now() - t0) / 1000);
  });

  it("compacts the stored log by size as well as by count, so rewrites cannot fill the database", async () => {
    await start(CAP, { compactAfterUpdates: 1_000_000 });
    const a = await join(ada);
    const card = addCard(a.doc, addList(a.doc, "Todo"), "Rewritten often");
    const logged = async () => {
      const { rows } = await db.pool.query<{ n: string }>(`SELECT coalesce(sum(length("update")), 0) AS n FROM ${table("board_doc_updates")} WHERE board_id = $1`, [board]);
      return Number(rows[0]!.n);
    };
    for (let i = 0; i < 30; i++) {
      rewrite(a, card, (i % 2 ? "a" : "b").repeat(8000));
      await sleep(30);
    }
    await waitFor(() => sameState(a.doc, serverDoc()));
    await server.peek(board)!.flush();
    expect(await logged()).toBeLessThan(CAP);
    await waitForAsync(async () => {
      const { rows } = await db.pool.query(`SELECT 1 FROM ${table("board_docs")} WHERE board_id = $1`, [board]);
      return rows.length === 1;
    });
  });
});

describe("loading while another process compacts", () => {
  it("never sees the log emptied by a compaction whose snapshot it missed", async () => {
    await start();
    const doc = new Y.Doc();
    const append = async (key: string) => {
      const before = Y.encodeStateVector(doc);
      doc.getMap("lists").set(key, 1);
      await db.appendUpdate(board, Y.encodeStateAsUpdate(doc, before));
    };
    await append("first");
    await db.compact(board, Y.encodeStateAsUpdate(doc), "test", 5);
    await append("second");

    // As when a deploy overlaps: the old process compacts right after the new one's first read.
    const other = testDatabase();
    const query = db.pool.query.bind(db.pool) as (...args: unknown[]) => Promise<unknown>;
    let compacted = false;
    vi.spyOn(db.pool, "query").mockImplementation((async (...args: unknown[]) => {
      const result = await query(...args);
      if (!compacted) {
        compacted = true;
        await other.compact(board, Y.encodeStateAsUpdate(doc), "test", 5);
      }
      return result;
    }) as never);
    const stored = await db.loadDocument(board);
    vi.restoreAllMocks();
    await other.close();

    const loaded = new Y.Doc();
    if (stored.snapshot) Y.applyUpdate(loaded, stored.snapshot);
    for (const u of stored.updates) Y.applyUpdate(loaded, u);
    expect([...loaded.getMap("lists").keys()].sort()).toEqual(["first", "second"]);
  });
});
