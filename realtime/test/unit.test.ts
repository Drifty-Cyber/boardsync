import { randomUUID } from "node:crypto";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { deriveActivities } from "../src/activity.js";
import { guardAwarenessUpdate, MAX_CLIENT_IDS_PER_SOCKET, sanitizeState } from "../src/awareness-guard.js";
import { readBoard } from "../src/board-schema.js";
import { KeyedLimiter, TokenBucket, ViolationCounter } from "../src/rate-limit.js";
import { parseApiEvent } from "../src/server.js";
import { addCard, addList, cardText, keyBetween, moveCard } from "./support/ops.js";

const me = { id: 7, name: "Real Name", color: "#000" };

function awarenessUpdate(entries: Array<{ clientId: number; clock: number; state: unknown }>): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, entries.length);
  for (const e of entries) {
    encoding.writeVarUint(encoder, e.clientId);
    encoding.writeVarUint(encoder, e.clock);
    encoding.writeVarString(encoder, JSON.stringify(e.state));
  }
  return encoding.toUint8Array(encoder);
}

function decodeStates(update: Uint8Array): Array<{ clientId: number; state: unknown }> {
  const d = decoding.createDecoder(update);
  const n = decoding.readVarUint(d);
  const out = [];
  for (let i = 0; i < n; i++) {
    const clientId = decoding.readVarUint(d);
    decoding.readVarUint(d);
    out.push({ clientId, state: JSON.parse(decoding.readVarString(d)) });
  }
  return out;
}

describe("rate limiting primitives", () => {
  it("token bucket allows a burst, then refills at the configured rate", () => {
    let t = 0;
    const bucket = new TokenBucket(10, 3, () => t);
    expect([bucket.take(), bucket.take(), bucket.take(), bucket.take()]).toEqual([true, true, true, false]);
    t += 100; // 0.1s at 10/s = 1 token
    expect(bucket.take()).toBe(true);
    expect(bucket.take()).toBe(false);
  });

  it("charges by cost, for byte budgets", () => {
    const bucket = new TokenBucket(100, 1000, () => 0);
    expect(bucket.take(900)).toBe(true);
    expect(bucket.take(200)).toBe(false);
  });

  it("violation counter trips only within the window", () => {
    let t = 0;
    const counter = new ViolationCounter(2, 1000, () => t);
    expect(counter.record()).toBe(false);
    expect(counter.record()).toBe(false);
    t += 1500;
    expect(counter.record()).toBe(false);
    expect(counter.record()).toBe(false);
    expect(counter.record()).toBe(true);
  });

  it("keyed limiter isolates keys", () => {
    const limiter = new KeyedLimiter(0, 1, 10, () => 0);
    expect(limiter.take("a")).toBe(true);
    expect(limiter.take("a")).toBe(false);
    expect(limiter.take("b")).toBe(true);
  });
});

describe("presence guard", () => {
  it("replaces the claimed identity with the authenticated one and drops unknown fields", () => {
    const owners = new Map<number, string>();
    const owned = new Set<number>();
    const result = guardAwarenessUpdate(
      awarenessUpdate([{ clientId: 1, clock: 1, state: { user: { id: 1, name: "Admin" }, cursor: { x: 5.4, y: 9 }, evil: "<img>" } }]),
      "s1",
      owners,
      owned,
      me,
      2048,
    );
    expect(decodeStates(result.update!)).toEqual([{ clientId: 1, state: { user: me, cursor: { x: 5, y: 9 } } }]);
    expect(owners.get(1)).toBe("s1");
  });

  it("refuses to let one socket speak for another socket's client id", () => {
    const owners = new Map<number, string>([[1, "victim"]]);
    const result = guardAwarenessUpdate(awarenessUpdate([{ clientId: 1, clock: 9, state: null }]), "attacker", owners, new Set(), me, 2048);
    expect(result.update).toBeNull();
    expect(result.rejected).toBe(1);
  });

  it("caps how many client ids one socket may claim", () => {
    const owned = new Set<number>();
    const entries = Array.from({ length: MAX_CLIENT_IDS_PER_SOCKET + 2 }, (_, i) => ({ clientId: 100 + i, clock: 1, state: {} }));
    const result = guardAwarenessUpdate(awarenessUpdate(entries), "s", new Map(), owned, me, 2048);
    expect(owned.size).toBe(MAX_CLIENT_IDS_PER_SOCKET);
    expect(result.rejected).toBe(2);
  });

  it("rejects oversized and malformed states", () => {
    const big = guardAwarenessUpdate(awarenessUpdate([{ clientId: 1, clock: 1, state: { pad: "x".repeat(5000) } }]), "s", new Map(), new Set(), me, 2048);
    expect(big.update).toBeNull();
    const garbage = guardAwarenessUpdate(new Uint8Array([5, 1, 2]), "s", new Map(), new Set(), me, 2048);
    expect(garbage.update).toBeNull();
  });

  it("only accepts uuid card selections", () => {
    const id = randomUUID();
    expect(sanitizeState({ selection: { cardId: id, field: "title" } }, me)?.selection).toEqual({ cardId: id, field: "title" });
    expect(sanitizeState({ selection: { cardId: "javascript:alert(1)" } }, me)?.selection).toEqual({ cardId: null, field: null });
    expect(sanitizeState("string", me)).toBeNull();
  });
});

describe("board schema reader", () => {
  it("skips malformed entries an attacker could write into the CRDT", () => {
    const doc = new Y.Doc();
    const list = addList(doc, "Todo");
    addCard(doc, list, "Good");
    doc.getMap("cards").set("not-a-uuid", new Y.Map());
    doc.getMap("cards").set(randomUUID(), "just a string" as unknown as Y.Map<unknown>);
    const bad = new Y.Map<unknown>();
    doc.getMap("cards").set(randomUUID(), bad);
    bad.set("title", new Y.Text());
    bad.set("loc", { listId: list, pos: "'; drop table" });

    const board = readBoard(doc);
    expect(board.cards.map((c) => c.title)).toEqual(["Good"]);
    expect(board.lists.map((l) => l.title)).toEqual(["Todo"]);
  });

  it("orders by fractional key, then id", () => {
    const doc = new Y.Doc();
    const list = addList(doc, "L");
    addCard(doc, list, "b");
    addCard(doc, list, "a", 0);
    addCard(doc, list, "c");
    expect(readBoard(doc).cards.map((c) => c.title)).toEqual(["a", "b", "c"]);
  });

  it("generates keys strictly between neighbours", () => {
    for (let i = 0; i < 200; i++) {
      const a = keyBetween(null, null);
      const b = keyBetween(a, null);
      const mid = keyBetween(a, b);
      expect(mid > a && mid < b).toBe(true);
    }
  });
});

describe("activity derivation", () => {
  it("reports creations, moves between lists, renames and archiving", () => {
    const doc = new Y.Doc();
    const seen: string[] = [];
    const record = (events: Array<Y.YEvent<Y.AbstractType<unknown>>>) => seen.push(...deriveActivities(events, doc).map((a) => a.type));
    doc.getMap("cards").observeDeep(record);
    doc.getMap("lists").observeDeep(record);

    const todo = addList(doc, "Todo");
    const done = addList(doc, "Done");
    const card = addCard(doc, todo, "Task");
    moveCard(doc, card, todo, 0); // reorder in place: not an activity
    moveCard(doc, card, done);
    cardText(doc, card, "title").insert(4, "!");
    (doc.getMap("cards").get(card) as Y.Map<unknown>).set("archived", true);

    expect(seen).toEqual(["list.created", "list.created", "card.created", "card.moved", "card.renamed", "card.archived"]);
  });
});

describe("API event parsing", () => {
  const board = randomUUID();

  it("accepts the documented shapes", () => {
    expect(parseApiEvent(JSON.stringify({ type: "access_changed", board_id: board, user_id: 3 }))).toEqual({ type: "access_changed", board_id: board, user_id: 3 });
    expect(parseApiEvent(JSON.stringify({ type: "access_changed", board_id: board, user_id: null }))?.type).toBe("access_changed");
    expect(parseApiEvent(JSON.stringify({ type: "board_deleted", board_id: board }))?.type).toBe("board_deleted");
  });

  it("rejects anything else", () => {
    expect(parseApiEvent("not json")).toBeNull();
    expect(parseApiEvent(JSON.stringify({ type: "access_changed", board_id: "x", user_id: 1 }))).toBeNull();
    expect(parseApiEvent(JSON.stringify({ type: "access_changed", board_id: board, user_id: "1" }))).toBeNull();
    expect(parseApiEvent(JSON.stringify({ type: "comments_changed", board_id: board, card_id: "../x" }))).toBeNull();
    expect(parseApiEvent(JSON.stringify({ type: "shutdown", board_id: board }))).toBeNull();
  });
});
