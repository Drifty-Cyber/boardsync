import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readBoard } from "../src/board-schema.js";
import type { Database } from "../src/db.js";
import type { RealtimeServer } from "../src/server.js";
import { sameState, sleep, TestClient, waitFor } from "./support/client.js";
import { createBoard, createUser, issueTicket, resetDatabase, testDatabase } from "./support/db.js";
import { addCard, addList, archiveCard, cardText, listCards, moveCard } from "./support/ops.js";
import { startServer } from "./support/server.js";

/**
 * Multi-client tests over real sockets. "Concurrent" means every client edits
 * its local replica before any other client's change can arrive, which is what
 * two people pressing at the same moment looks like to the server.
 */

let db: Database;
let server: RealtimeServer;
let url: string;
let board: string;
let userIds: number[];
let clients: TestClient[] = [];

async function connected(n: number): Promise<TestClient[]> {
  const out: TestClient[] = [];
  for (let i = 0; i < n; i++) {
    const c = new TestClient();
    clients.push(c);
    await c.connect(url, board, await issueTicket(db, board, userIds[i % userIds.length]!));
    out.push(c);
  }
  await waitFor(() => out.every((c) => c.synced), 5000, "all clients synced");
  return out;
}

async function converged(all: TestClient[]): Promise<void> {
  const serverDoc = server.peek(board)!.doc;
  await waitFor(() => all.every((c) => sameState(c.doc, serverDoc)), 5000, "convergence");
}

/** Seeds the board through one client and waits until everyone has it. */
async function seed(all: TestClient[], build: (doc: Y.Doc) => void): Promise<void> {
  build(all[0]!.doc);
  await converged(all);
}

beforeAll(() => {
  db = testDatabase();
});
afterAll(async () => {
  await db.close();
});
beforeEach(async () => {
  await resetDatabase(db);
  ({ server, url } = await startServer(db));
  userIds = [await createUser(db, "Ada"), await createUser(db, "Grace"), await createUser(db, "Linus")];
  board = await createBoard(db, userIds[0]!);
});
afterEach(async () => {
  for (const c of clients) c.destroy();
  clients = [];
  await server.close();
});

describe("concurrent edits of the same card", () => {
  it("two simultaneous moves of one card to different lists leave exactly one copy, the same everywhere", async () => {
    const [a, b, observer] = await connected(3);
    let todo = "", doing = "", done = "", card = "";
    await seed([a!, b!, observer!], (doc) => {
      todo = addList(doc, "Todo");
      doing = addList(doc, "Doing");
      done = addList(doc, "Done");
      card = addCard(doc, todo, "Contested");
    });

    moveCard(a!.doc, card, doing);
    moveCard(b!.doc, card, done);
    await converged([a!, b!, observer!]);

    for (const c of [a!, b!, observer!]) {
      const cards = readBoard(c.doc).cards.filter((x) => x.title === "Contested");
      expect(cards).toHaveLength(1);
      expect([doing, done]).toContain(cards[0]!.listId);
    }
    expect(listCards(a!.doc, todo)).toEqual([]);
  });

  it("a move and a rename at the same time both apply", async () => {
    const [a, b] = await connected(2);
    let todo = "", done = "", card = "";
    await seed([a!, b!], (doc) => {
      todo = addList(doc, "Todo");
      done = addList(doc, "Done");
      card = addCard(doc, todo, "Draft");
    });

    moveCard(a!.doc, card, done);
    const title = cardText(b!.doc, card, "title");
    title.delete(0, title.length);
    title.insert(0, "Final");
    await converged([a!, b!]);

    expect(listCards(a!.doc, done)).toEqual(["Final"]);
    expect(listCards(b!.doc, done)).toEqual(["Final"]);
  });

  it("two people typing in the same title merge character by character", async () => {
    const [a, b] = await connected(2);
    let card = "";
    await seed([a!, b!], (doc) => {
      card = addCard(doc, addList(doc, "L"), "Fix bug");
    });

    cardText(a!.doc, card, "title").insert(0, "[P1] ");
    cardText(b!.doc, card, "title").insert(7, " in login");
    await converged([a!, b!]);

    expect(cardText(a!.doc, card, "title").toString()).toBe("[P1] Fix bug in login");
  });

  it("archiving while someone edits keeps both the flag and the edit", async () => {
    const [a, b] = await connected(2);
    let card = "";
    await seed([a!, b!], (doc) => {
      card = addCard(doc, addList(doc, "L"), "Card");
    });

    archiveCard(a!.doc, card);
    cardText(b!.doc, card, "description").insert(0, "Important notes");
    await converged([a!, b!]);

    const view = readBoard(b!.doc).cards.find((c) => c.id === card)!;
    expect(view.archived).toBe(true);
    expect(view.description).toBe("Important notes");
  });

  it("simultaneous inserts at the same position keep both cards in the same order everywhere", async () => {
    const [a, b, c] = await connected(3);
    let list = "";
    await seed([a!, b!, c!], (doc) => {
      list = addList(doc, "L");
      addCard(doc, list, "first");
      addCard(doc, list, "last");
    });

    addCard(a!.doc, list, "from A", 1);
    addCard(b!.doc, list, "from B", 1);
    addCard(c!.doc, list, "from C", 1);
    await converged([a!, b!, c!]);

    const order = listCards(a!.doc, list);
    expect(order).toHaveLength(5);
    expect(order[0]).toBe("first");
    expect(order[4]).toBe("last");
    expect(listCards(b!.doc, list)).toEqual(order);
    expect(listCards(c!.doc, list)).toEqual(order);
  });

  it("many clients making random edits at once all converge with the server", async () => {
    const all = await connected(6);
    const lists: string[] = [];
    await seed(all, (doc) => {
      for (const name of ["A", "B", "C"]) lists.push(addList(doc, name));
      for (let i = 0; i < 6; i++) addCard(doc, lists[i % 3]!, `seed ${i}`);
    });

    // Deterministic pseudo-random so failures reproduce.
    let s = 42;
    const rand = (n: number) => {
      s = (s * 1103515245 + 12345) % 2 ** 31;
      return s % n;
    };

    for (let round = 0; round < 5; round++) {
      for (const c of all) {
        const cards = readBoard(c.doc).cards;
        const pick = cards[rand(cards.length)]!;
        switch (rand(4)) {
          case 0:
            moveCard(c.doc, pick.id, lists[rand(3)]!, rand(3));
            break;
          case 1:
            cardText(c.doc, pick.id, "title").insert(0, "*");
            break;
          case 2:
            addCard(c.doc, lists[rand(3)]!, `new ${round}`, rand(3));
            break;
          default:
            archiveCard(c.doc, pick.id, rand(2) === 0);
        }
      }
      await sleep(rand(30));
    }

    await converged(all);
    const reference = JSON.stringify(readBoard(all[0]!.doc));
    for (const c of all) expect(JSON.stringify(readBoard(c.doc))).toBe(reference);
    // No card was duplicated by concurrent moves.
    const ids = readBoard(all[0]!.doc).cards.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("reconnect and offline edits", () => {
  it("edits made on both sides while one client is offline merge on reconnect", async () => {
    const [a, b] = await connected(2);
    let list = "", card = "";
    await seed([a!, b!], (doc) => {
      list = addList(doc, "Todo");
      card = addCard(doc, list, "Shared");
    });

    await b!.disconnect();
    // Offline edits on B, online edits on A, touching the same card.
    addCard(b!.doc, list, "Written offline");
    cardText(b!.doc, card, "description").insert(0, "offline note");
    addCard(a!.doc, list, "Written online");
    cardText(a!.doc, card, "title").insert(6, " (edited)");
    await sleep(100);
    expect(listCards(a!.doc, list)).not.toContain("Written offline");

    await b!.connect(url, board, await issueTicket(db, board, userIds[1]!));
    await converged([a!, b!]);

    expect(listCards(a!.doc, list).sort()).toEqual(["Shared (edited)", "Written offline", "Written online"]);
    expect(cardText(a!.doc, card, "description").toString()).toBe("offline note");
  });

  it("replaying the same updates twice is harmless (idempotent)", async () => {
    const [a, b] = await connected(2);
    await seed([a!, b!], (doc) => {
      addCard(doc, addList(doc, "L"), "Once");
    });
    const before = JSON.stringify(readBoard(b!.doc));

    // Reconnect twice in a row; each handshake resends everything B has.
    for (let i = 0; i < 2; i++) {
      await b!.disconnect();
      await b!.connect(url, board, await issueTicket(db, board, userIds[1]!));
      await waitFor(() => b!.synced);
    }
    await converged([a!, b!]);
    expect(JSON.stringify(readBoard(a!.doc))).toBe(before);
  });

  it("survives a server restart: state comes back from the database and offline edits merge", async () => {
    const [a] = await connected(1);
    let list = "";
    await seed([a!], (doc) => {
      list = addList(doc, "Persisted");
      addCard(doc, list, "Before restart");
    });

    await server.close(); // flushes and compacts
    await a!.waitForClose();
    addCard(a!.doc, list, "While server was down");

    ({ server, url } = await startServer(db));
    const fresh = new TestClient();
    clients.push(fresh);
    await fresh.connect(url, board, await issueTicket(db, board, userIds[1]!));
    await waitFor(() => fresh.synced);
    expect(listCards(fresh.doc, list)).toEqual(["Before restart"]);

    await a!.connect(url, board, await issueTicket(db, board, userIds[0]!));
    await converged([a!, fresh]);
    expect(listCards(fresh.doc, list).sort()).toEqual(["Before restart", "While server was down"]);
  });
});
