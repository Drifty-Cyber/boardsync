import * as encoding from "lib0/encoding";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "../src/db.js";
import { CLOSE, MSG_AWARENESS, MSG_SYNC } from "../src/protocol.js";
import type { RealtimeServer } from "../src/server.js";
import { sleep, TestClient, waitFor } from "./support/client.js";
import { createBoard, createUser, issueTicket, resetDatabase, testDatabase } from "./support/db.js";
import { addList } from "./support/ops.js";
import { startServer, testConfig } from "./support/server.js";

let db: Database;
let server: RealtimeServer;
let url: string;
let board: string;
let ada: number;
let grace: number;
let clients: TestClient[] = [];

async function join(userId: number, name: string): Promise<TestClient> {
  const c = new TestClient();
  clients.push(c);
  await c.connect(url, board, await issueTicket(db, board, userId, "editor", name));
  await waitFor(() => c.synced);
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
  ada = await createUser(db, "Ada");
  grace = await createUser(db, "Grace");
  board = await createBoard(db, ada);
});
afterEach(async () => {
  for (const c of clients) c.destroy();
  clients = [];
  await server.close();
});

describe("presence", () => {
  beforeEach(async () => {
    ({ server, url } = await startServer(db));
  });

  it("shows each viewer with their real identity, whatever name they claim", async () => {
    const a = await join(ada, "Ada");
    const g = await join(grace, "Grace");

    a.awareness.setLocalState({ user: { id: grace, name: "Grace (fake)" }, cursor: { x: 10, y: 20 }, selection: { cardId: null } });

    const seen = await waitFor(() => g.awareness.getStates().get(a.doc.clientID) as { user: { id: number; name: string }; cursor: unknown } | undefined);
    expect(seen.user).toMatchObject({ id: ada, name: "Ada" });
    expect(seen.cursor).toEqual({ x: 10, y: 20 });
  });

  it("sends existing presence to people who join later and removes it when they leave", async () => {
    const a = await join(ada, "Ada");
    a.awareness.setLocalState({ cursor: { x: 1, y: 1 } });
    await waitFor(() => server.peek(board)!.awareness.getStates().has(a.doc.clientID));

    const g = await join(grace, "Grace");
    await waitFor(() => g.awareness.getStates().has(a.doc.clientID), 3000, "late joiner sees presence");

    await a.disconnect();
    await waitFor(() => !g.awareness.getStates().has(a.doc.clientID), 3000, "presence removed");
  });

  it("does not let a socket overwrite or remove someone else's presence", async () => {
    const a = await join(ada, "Ada");
    const g = await join(grace, "Grace");
    a.awareness.setLocalState({ cursor: { x: 1, y: 1 } });
    await waitFor(() => g.awareness.getStates().has(a.doc.clientID));

    // Grace hand-crafts an update for Ada's client id.
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_AWARENESS);
    const inner = encoding.createEncoder();
    encoding.writeVarUint(inner, 1);
    encoding.writeVarUint(inner, a.doc.clientID);
    encoding.writeVarUint(inner, 999);
    encoding.writeVarString(inner, "null");
    encoding.writeVarUint8Array(encoder, encoding.toUint8Array(inner));
    g.send(encoding.toUint8Array(encoder));

    await waitFor(() => g.events.find((e) => e.type === "notice" && e.code === "presence_rejected"));
    expect(server.peek(board)!.awareness.getStates().has(a.doc.clientID)).toBe(true);
  });
});

describe("socket rate limits", () => {
  it("drops floods, warns, then disconnects the flooder while others carry on", async () => {
    ({ server, url } = await startServer(
      db,
      testConfig({}, { updatesPerSecond: 5, updateBurst: 10, maxViolations: 20, violationWindowMs: 10_000 }),
    ));
    const flooder = await join(ada, "Ada");
    const calm = await join(grace, "Grace");

    for (let i = 0; i < 100; i++) addList(flooder.doc, `spam ${i}`);

    expect(await flooder.waitForClose()).toBe(CLOSE.RATE_LIMITED);
    expect(flooder.events.some((e) => e.type === "notice" && e.code === "rate_limited")).toBe(true);
    // Only the burst got through.
    expect(server.peek(board)!.doc.getMap("lists").size).toBeLessThanOrEqual(12);

    addList(calm.doc, "Still works");
    await waitFor(() => [...server.peek(board)!.doc.getMap("lists").keys()].length > 0 && calm.closeCode === null);
    await sleep(100);
    expect(calm.closeCode).toBeNull();
  });

  it("limits presence messages separately from edits", async () => {
    ({ server, url } = await startServer(db, testConfig({}, { awarenessPerSecond: 1, awarenessBurst: 3 })));
    const a = await join(ada, "Ada");
    for (let i = 0; i < 20; i++) a.awareness.setLocalStateField("cursor", { x: i, y: i });
    await waitFor(() => a.events.find((e) => e.type === "notice" && e.code === "rate_limited"));

    // Edits still flow.
    addList(a.doc, "edit");
    await waitFor(() => server.peek(board)!.doc.getMap("lists").size === 1);
  });

  it("closes sockets that send oversized frames, text frames or garbage", async () => {
    ({ server, url } = await startServer(db, testConfig({}, { maxFrameBytes: 1024 })));

    const big = await join(ada, "Ada");
    big.ws!.send(new Uint8Array(4096));
    expect(await big.waitForClose()).toBe(1009);

    const text = await join(ada, "Ada");
    text.ws!.send("hello");
    expect(await text.waitForClose()).toBe(CLOSE.PROTOCOL_ERROR);

    const garbage = await join(grace, "Grace");
    garbage.send(new Uint8Array([MSG_SYNC, 2, 50, 1, 2, 3]));
    expect(await garbage.waitForClose()).toBe(CLOSE.PROTOCOL_ERROR);
  });

  it("refuses updates once the document reaches its size cap", async () => {
    ({ server, url } = await startServer(db, testConfig({}, { maxDocBytes: 2000 })));
    const a = await join(ada, "Ada");
    for (let i = 0; i < 20; i++) addList(a.doc, "x".repeat(200));
    await waitFor(() => a.events.find((e) => e.type === "notice" && e.code === "doc_too_large"));
  });
});
