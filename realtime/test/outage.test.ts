import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCa, startRelay } from "../../web/test/support/relay.mjs";
import { readBoard } from "../src/board-schema.js";
import { Database } from "../src/db.js";
import { NotifyListener } from "../src/notify.js";
import { pgOptions } from "../src/pg-options.js";
import type { RealtimeServer } from "../src/server.js";
import { sleep, TestClient, waitFor, waitForAsync } from "./support/client.js";
import { createBoard, createUser, issueTicket, resetDatabase, table, TEST_DATABASE_URL, TEST_SCHEMA, testDatabase } from "./support/db.js";
import { addList } from "./support/ops.js";
import { startServer, testConfig } from "./support/server.js";

/** A hosted database that is powered off, restarted or restored while boards are open. */

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
let direct: Database; // for assertions, not through the relay
let db: Database;
let relay: Awaited<ReturnType<typeof startRelay>>;
let server: RealtimeServer;
let url: string;
let board: string;
let ada: number;
let client: TestClient;

beforeEach(async () => {
  direct = testDatabase();
  await resetDatabase(direct);
  ada = await createUser(direct, "Ada");
  board = await createBoard(direct, ada);
  relay = await startRelay(TEST_DATABASE_URL);
  db = Database.connect(pgOptions(relay.url(), {}), TEST_SCHEMA);
  ({ server, url } = await startServer(db, testConfig({ roomIdleMs: 100 })));
  client = new TestClient();
});
afterEach(async () => {
  relay.setDown(false);
  client.destroy();
  await server.close();
  await db.close();
  await relay.close();
  await direct.close();
});

async function join(): Promise<void> {
  await client.connect(url, board, await issueTicket(direct, board, ada));
  await waitFor(() => client.synced);
}

async function storedTitles(): Promise<string[]> {
  const stored = await direct.loadDocument(board);
  const doc = new Y.Doc();
  if (stored.snapshot) Y.applyUpdate(doc, stored.snapshot);
  for (const update of stored.updates) Y.applyUpdate(doc, update);
  return readBoard(doc).lists.map((l) => l.title).sort();
}

const stored = (titles: string[]) =>
  waitForAsync(async () => ((await storedTitles()).join() === titles.join() ? true : null), 8000, `stored lists ${titles.join()}`);

describe("while the database is away", () => {
  it("keeps edits after everyone has left and stores them when it is back", async () => {
    await join();
    addList(client.doc, "Before");
    await stored(["Before"]);

    relay.setDown(true);
    addList(client.doc, "During");
    await waitFor(() => server.peek(board)!.doc.getMap("lists").size === 2);
    client.destroy();
    await sleep(500); // several idle periods
    expect(server.peek(board)).toBeDefined();

    relay.setDown(false);
    await stored(["Before", "During"]);
    await waitFor(() => server.peek(board) === undefined, 8000);
  });

  it("does not queue up work while a write hangs, however much is typed", async () => {
    await join();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const append = db.appendUpdate.bind(db);
    let calls = 0;
    db.appendUpdate = async (...args) => {
      if (++calls === 1) {
        await gate;
        throw new Error("timed out");
      }
      return append(...args);
    };
    for (let i = 0; i < 10; i++) {
      addList(client.doc, `List ${i}`);
      await sleep(40); // longer than the write delay, so each edit asks for a write of its own
    }
    release();
    await stored(Array.from({ length: 10 }, (_, i) => `List ${i}`));
    expect(calls).toBeLessThanOrEqual(3);
  });

  it("refuses new sockets with 503 and accepts them again afterwards", async () => {
    relay.setDown(true);
    const ticket = await issueTicket(direct, board, ada);
    await expect(client.connect(url, board, ticket)).rejects.toThrow("503");
    relay.setDown(false);
    await join();
  });

  it("does not end the process when a connection is lost inside a transaction", async () => {
    const blocker = await direct.pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query(`SELECT 1 FROM ${table("boards")} WHERE id = $1 FOR UPDATE`, [board]);
      const write = db.project(board, [], []);
      const failed = expect(write).rejects.toThrow();
      await waitForAsync(async () => {
        const { rows } = await direct.pool.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%FOR KEY SHARE%'");
        return rows.length > 0 ? rows : null;
      }, 3000, "the write to wait");
      relay.setDown(true);
      await failed;
    } finally {
      await blocker.query("ROLLBACK");
      blocker.release();
    }
    relay.setDown(false);
    await db.project(board, [], []);
  });

  it("puts a limit on every wait, for a server that vanishes without a word", () => {
    expect(db.pool.options.connectionTimeoutMillis).toBeGreaterThan(0);
    expect((db.pool.options as { query_timeout?: number }).query_timeout).toBeGreaterThan(0);
  });
});

describe("once the database is back", () => {
  it("writes the whole board again, in case it was restored from an older backup", async () => {
    const listener = new NotifyListener(pgOptions(relay.url(), {}), `${TEST_SCHEMA}_events`, server, quiet, { retryMs: 50 });
    try {
      await listener.start();
      await join();
      addList(client.doc, "One");
      addList(client.doc, "Two");
      await stored(["One", "Two"]);

      relay.setDown(true);
      for (const name of ["board_doc_updates", "board_docs"]) await direct.pool.query(`DELETE FROM ${table(name)} WHERE board_id = $1`, [board]);
      expect(await storedTitles()).toEqual([]);
      relay.setDown(false);

      await stored(["One", "Two"]);
    } finally {
      await listener.stop();
    }
  });

  it("gives up on a board that no longer exists instead of retrying for ever", async () => {
    await join();
    await direct.pool.query(`DELETE FROM ${table("boards")} WHERE id = $1`, [board]);
    addList(client.doc, "Too late");
    await sleep(200);
    client.destroy();
    await waitFor(() => server.peek(board) === undefined, 3000);
  });
});

it("does not store edits again when only the projection fails", async () => {
  let failures = 0;
  const project = db.project.bind(db);
  db.project = async (...args) => {
    if (failures++ < 2) throw new Error("projection failed");
    return project(...args);
  };
  await join();
  addList(client.doc, "Once");
  await waitForAsync(async () => ((await direct.pool.query(`SELECT 1 FROM ${table("board_lists")} WHERE board_id = $1`, [board])).rowCount ? true : null), 8000, "projection");
  expect((await direct.pool.query(`SELECT 1 FROM ${table("board_doc_updates")} WHERE board_id = $1`, [board])).rowCount).toBe(1);
});

describe("TLS with the provider's own CA", () => {
  const attempt = async (databaseUrl: string, ca?: string): Promise<boolean> => {
    const secure = Database.connect(pgOptions(databaseUrl, { DATABASE_SSL: "verify", DATABASE_SSL_CA: ca }), TEST_SCHEMA);
    try {
      return !(await secure.boardExists(randomUUID()));
    } catch {
      return false;
    } finally {
      await secure.close();
    }
  };

  it("verifies the server for queries and for LISTEN", async () => {
    const ca = createCa();
    const secure = await startRelay(TEST_DATABASE_URL, { ca });
    const options = pgOptions(secure.url(), { DATABASE_SSL: "verify", DATABASE_SSL_CA: ca.pem });
    const trusted = new NotifyListener(options, `${TEST_SCHEMA}_events`, server, quiet);
    let started = false;
    const untrusted = new NotifyListener({ ...options, ssl: { rejectUnauthorized: true } }, `${TEST_SCHEMA}_events`, server, quiet, { retryMs: 20 });
    try {
      expect(await attempt(secure.url(), ca.pem)).toBe(true);
      expect(await attempt(secure.url(), createCa("Old CA").pem + ca.pem)).toBe(true); // both during a CA rotation
      expect(await attempt(secure.url())).toBe(false);
      expect(await attempt(secure.url(), createCa().pem)).toBe(false);
      expect(await attempt(secure.url("127.0.0.1"), ca.pem)).toBe(false); // certificate is for another name
      expect(await attempt(`${secure.url()}?sslmode=no-verify`)).toBe(false);

      await trusted.start();
      void untrusted.start().then(() => (started = true));
      await sleep(300);
      expect(started).toBe(false);
    } finally {
      await trusted.stop();
      await untrusted.stop();
      await secure.close();
    }
  });

  it("never falls back to plain text", async () => {
    const plain = await startRelay(TEST_DATABASE_URL, { noTls: true });
    try {
      expect(await attempt(plain.url(), createCa().pem)).toBe(false);
      expect(plain.leaked()).toBe(0);
    } finally {
      await plain.close();
    }
  });
});
