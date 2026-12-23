import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "../src/db.js";
import { NotifyListener, type ListenerTiming } from "../src/notify.js";
import { pgOptions } from "../src/pg-options.js";
import { CLOSE } from "../src/protocol.js";
import type { ApiEvent, RealtimeServer } from "../src/server.js";
import { sleep, TestClient, waitFor } from "./support/client.js";
import { createBoard, createUser, issueTicket, resetDatabase, TEST_DATABASE_URL, TEST_SCHEMA, testDatabase } from "./support/db.js";
import { startProxy } from "./support/proxy.js";
import { startServer } from "./support/server.js";

/** Revocation end to end: a real transaction on another connection, NOTIFY, a real listener. */

const CHANNEL = `${TEST_SCHEMA}_events`;
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

let db: Database;
let server: RealtimeServer;
let url: string;
let api: pg.Client;
let board: string;
let owner: number;
let member: number;
let clients: TestClient[] = [];
let listeners: NotifyListener[] = [];

function client(): TestClient {
  const c = new TestClient();
  clients.push(c);
  return c;
}

async function join(userId: number): Promise<TestClient> {
  const c = client();
  await c.connect(url, board, await issueTicket(db, board, userId));
  await waitFor(() => c.synced);
  return c;
}

function listener(databaseUrl = TEST_DATABASE_URL, timing: Partial<ListenerTiming> = {}): NotifyListener {
  const l = new NotifyListener(pgOptions(databaseUrl, {}), CHANNEL, server, quiet, timing);
  listeners.push(l);
  return l;
}

async function publish(event: ApiEvent, channel = CHANNEL, end: "COMMIT" | "ROLLBACK" = "COMMIT"): Promise<void> {
  await api.query("BEGIN");
  await api.query("SELECT pg_notify($1, $2)", [channel, JSON.stringify(event)]);
  await api.query(end);
}

const accessChanged = (userId: number | null): ApiEvent => ({ type: "access_changed", board_id: board, user_id: userId });

/** Makes the next call of a database method wait until released, to hold an upgrade mid-flight. */
function hold(method: "consumeTicket" | "loadDocument") {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let reached = false;
  const original = db[method].bind(db) as (...args: string[]) => Promise<never>;
  vi.spyOn(db, method).mockImplementationOnce(async (...args: string[]) => {
    reached = true;
    await gate;
    return original(...args);
  });
  return { entered: () => waitFor(() => reached, 3000, `${method} called`), release };
}

beforeAll(async () => {
  db = testDatabase();
  api = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await api.connect();
});
afterAll(async () => {
  await api.end();
  await db.close();
});
beforeEach(async () => {
  await resetDatabase(db);
  ({ server, url } = await startServer(db));
  owner = await createUser(db, "Owner");
  member = await createUser(db, "Member");
  board = await createBoard(db, owner);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of clients) c.destroy();
  clients = [];
  for (const l of listeners) await l.stop();
  listeners = [];
  await server.close();
});

describe("revocation through Postgres", () => {
  it("closes the member's live socket when the transaction commits", async () => {
    await listener().start();
    const ownerSocket = await join(owner);
    const memberSocket = await join(member);

    await publish(accessChanged(member));

    expect(await memberSocket.waitForClose()).toBe(CLOSE.ACCESS_CHANGED);
    expect(ownerSocket.closeCode).toBeNull();
  });

  it("does nothing when the transaction rolls back", async () => {
    await listener().start();
    const memberSocket = await join(member);

    await publish(accessChanged(member), CHANNEL, "ROLLBACK");
    await sleep(200);

    expect(memberSocket.closeCode).toBeNull();
  });

  it("ignores events on another schema's channel", async () => {
    await listener().start();
    const memberSocket = await join(member);

    await publish(accessChanged(member), "boardsync_events");
    await publish(accessChanged(member), "boardsync_other_events");
    await sleep(200);

    expect(memberSocket.closeCode).toBeNull();
  });
});

describe("the LISTEN connection", () => {
  it("is not reported started until LISTEN is active", async () => {
    const proxy = await startProxy();
    try {
      proxy.refuse(true);
      let started = false;
      const starting = listener(proxy.url, { retryMs: 20 }).start().then(() => (started = true));
      await sleep(150);
      expect(started).toBe(false);

      proxy.refuse(false);
      await starting;
      const memberSocket = await join(member);
      await publish(accessChanged(member));
      expect(await memberSocket.waitForClose()).toBe(CLOSE.ACCESS_CHANGED);
    } finally {
      await proxy.close();
    }
  });

  it("can be stopped while it is still trying to connect", async () => {
    const proxy = await startProxy();
    try {
      proxy.refuse(true);
      const l = listener(proxy.url, { retryMs: 10_000 });
      const starting = l.start();
      await sleep(100);
      await l.stop();
      await starting;
    } finally {
      await proxy.close();
    }
  });

  it("notices a silently dead connection, reconnects and makes every socket re-authorize", async () => {
    const proxy = await startProxy();
    try {
      await listener(proxy.url, { heartbeatMs: 50, timeoutMs: 500, retryMs: 20 }).start();
      const first = await join(member);
      await sleep(200);
      expect(first.closeCode).toBeNull(); // healthy heartbeats change nothing

      proxy.blackhole();
      expect(await first.waitForClose(5000)).toBe(CLOSE.REAUTH);

      const second = await join(member);
      await publish(accessChanged(member));
      expect(await second.waitForClose()).toBe(CLOSE.ACCESS_CHANGED);
    } finally {
      await proxy.close();
    }
  });
});

describe("revocation while a socket is still being set up", () => {
  async function upgradeDuring(method: "consumeTicket" | "loadDocument", act: () => Promise<void>): Promise<void> {
    await listener().start();
    const ticket = await issueTicket(db, board, member);
    const held = hold(method);
    const connecting = client().connect(url, board, ticket);
    connecting.catch(() => undefined);
    await held.entered();
    await act();
    held.release();
    await connecting;
  }

  /** Publishes and waits until the server has acted on it. */
  async function deliver(event: ApiEvent): Promise<void> {
    const spy = vi.spyOn(server, "handleApiEvent");
    await publish(event);
    await waitFor(() => spy.mock.calls.length > 0, 3000, "event delivered");
  }

  it("refuses a member removed while the room loads", async () => {
    await expect(upgradeDuring("loadDocument", () => deliver(accessChanged(member)))).rejects.toThrow("HTTP 401");
  });

  it("refuses it when the user is not yet known", async () => {
    await expect(upgradeDuring("consumeTicket", () => deliver(accessChanged(member)))).rejects.toThrow("HTTP 401");
  });

  it("refuses when access changes for everyone or the board is deleted", async () => {
    await expect(upgradeDuring("loadDocument", () => deliver(accessChanged(null)))).rejects.toThrow("HTTP 401");
    await waitFor(() => server.peek(board) === undefined, 3000, "unused room unloaded");
    const gone: ApiEvent = { type: "board_deleted", board_id: board };
    await expect(upgradeDuring("loadDocument", () => deliver(gone))).rejects.toThrow("HTTP 401");
  });

  it("refuses when the feed reconnects and everyone must re-authorize", async () => {
    await expect(upgradeDuring("loadDocument", async () => server.reauthorizeAll("test"))).rejects.toThrow("HTTP 401");
  });

  it("unloads the room it loaded for a refused socket", async () => {
    await expect(upgradeDuring("loadDocument", () => deliver(accessChanged(member)))).rejects.toThrow("HTTP 401");
    await waitFor(() => server.peek(board) === undefined, 3000, "room unload");
  });

  it("lets the socket in when the change is about someone else or another board", async () => {
    await upgradeDuring("loadDocument", async () => {
      await deliver(accessChanged(owner));
      await deliver({ type: "board_deleted", board_id: await createBoard(db, owner) });
    });
  });
});
