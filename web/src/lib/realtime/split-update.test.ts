import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { addCard, addList, moveCard, setCardArchived } from "@/lib/board/ops";
import { cardText, readBoard } from "@/lib/board/model";
import { splitUpdate } from "./split-update";

const TARGET = 16 * 1024;
const MAX = 128 * 1024;

const stateOf = (doc: Y.Doc) => [...Y.decodeStateVector(Y.encodeStateVector(doc))].sort(([a], [b]) => a - b);
const parked = (doc: Y.Doc) => doc.store.pendingStructs !== null || doc.store.pendingDs !== null;

/** A board edited by several sessions, each building on the others' content. */
function busyBoard(): Y.Doc {
  let doc = new Y.Doc();
  const list = addList(doc, "Todo");
  const cards: string[] = [];
  for (let session = 0; session < 6; session++) {
    for (let i = 0; i < 8; i++) {
      const id = addCard(doc, list, `Card ${session}.${i}`, 0);
      cards.push(id);
      cardText(doc, id, "description")!.insert(0, `${session}é✓`.repeat(1500));
    }
    for (const id of cards.slice(0, 20)) {
      const text = cardText(doc, id, "description")!;
      text.insert(Math.floor(text.length / 2), `edited in ${session} `);
      text.delete(3, 40);
    }
    moveCard(doc, cards[session]!, list, 3);
    setCardArchived(doc, cards[session + 3]!, true);
    // A reload: same content, new Yjs client.
    const next = new Y.Doc();
    Y.applyUpdate(next, Y.encodeStateAsUpdate(doc));
    doc = next;
  }
  return doc;
}

describe("splitUpdate", () => {
  it("leaves small updates alone", () => {
    const update = new Uint8Array([0, 0]);
    expect(splitUpdate(update, TARGET, MAX)).toEqual({ parts: [update], complete: true });
  });

  it("gives parts that rebuild the same document, each usable the moment it arrives", () => {
    const doc = busyBoard();
    const { parts, complete } = splitUpdate(Y.encodeStateAsUpdate(doc), TARGET, MAX);
    expect(complete).toBe(true);
    expect(parts.length).toBeGreaterThan(5);

    const copy = new Y.Doc();
    for (const part of parts) {
      expect(part.byteLength).toBeLessThan(TARGET * 2);
      Y.applyUpdate(copy, part);
      expect(parked(copy)).toBe(false);
    }
    expect(readBoard(copy)).toEqual(readBoard(doc));
    expect(stateOf(copy)).toEqual(stateOf(doc));
    expect(Y.encodeStateAsUpdate(copy).byteLength).toBe(Y.encodeStateAsUpdate(doc).byteLength);
  });

  it("splits a partial update against what the server already has, and can stop and resume anywhere", () => {
    const server = busyBoard();
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const list = readBoard(client).lists[0]!.id;
    for (const card of readBoard(client).cards.slice(0, 10)) cardText(client, card.id, "description")!.delete(0, 100);
    for (let i = 0; i < 30; i++) cardText(client, addCard(client, list, `Offline ${i}`), "description")!.insert(0, "x".repeat(5000));

    // Every connection gets three parts through and then drops.
    let rounds = 0;
    while (JSON.stringify(readBoard(server)) !== JSON.stringify(readBoard(client))) {
      const { parts } = splitUpdate(Y.encodeStateAsUpdate(client, Y.encodeStateVector(server)), TARGET, MAX);
      for (const part of parts.slice(0, 3)) Y.applyUpdate(server, part);
      expect(++rounds).toBeLessThan(20);
    }
    expect(rounds).toBeGreaterThan(2);
    expect(stateOf(server)).toEqual(stateOf(client));
  });

  it("splits long lists of deletions too", () => {
    const doc = new Y.Doc({ gc: true });
    const text = doc.getText("t");
    text.insert(0, "x".repeat(20_000));
    const before = new Y.Doc();
    Y.applyUpdate(before, Y.encodeStateAsUpdate(doc));
    doc.transact(() => {
      for (let i = 9_999; i >= 0; i--) text.delete(i * 2, 1);
    });
    const { parts, complete } = splitUpdate(Y.encodeStateAsUpdate(doc, Y.encodeStateVector(before)), 4096, MAX);
    expect(complete).toBe(true);
    expect(parts.length).toBeGreaterThan(5);
    for (const part of parts) {
      expect(part.byteLength).toBeLessThanOrEqual(4096 + 64);
      Y.applyUpdate(before, part);
    }
    expect(before.getText("t").toString()).toBe(text.toString());
  });

  it("says so when one piece of content is too large for any part, and still gives the rest", () => {
    const doc = new Y.Doc();
    doc.getMap("a").set("fine", "small");
    const other = new Y.Doc();
    other.getText("huge").insert(0, "x".repeat(MAX + 1));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    const { parts, complete } = splitUpdate(Y.encodeStateAsUpdate(doc), TARGET, MAX);
    expect(complete).toBe(false);
    const copy = new Y.Doc();
    for (const part of parts) Y.applyUpdate(copy, part);
    expect(copy.getMap("a").get("fine")).toBe("small");
    expect(copy.getText("huge").length).toBe(0);
  });
});
