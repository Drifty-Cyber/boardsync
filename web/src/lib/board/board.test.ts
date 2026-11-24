import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { keyBetween } from "./keys";
import { cardsOf, readBoard } from "./model";
import { addCard, addList, moveCard, moveList, setCardArchived } from "./ops";
import { applyLocalEdit, diff, transformIndex } from "./text-diff";

function sync(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)));
}

function titles(doc: Y.Doc, listId: string): string[] {
  return cardsOf(readBoard(doc), listId).map((c) => c.title);
}

describe("fractional keys", () => {
  it("always lands strictly between neighbours", () => {
    let low: string | null = null;
    let high: string | null = null;
    for (let i = 0; i < 300; i++) {
      const k = keyBetween(low, high);
      if (low !== null) expect(k > low).toBe(true);
      if (high !== null) expect(k < high).toBe(true);
      if (i % 2) low = k;
      else high = k;
    }
  });

  it("copes with equal neighbours after a collision", () => {
    const k = keyBetween("a0", "a0");
    expect(k > "a0").toBe(true);
  });
});

describe("board operations", () => {
  it("adds and reorders cards within and across lists", () => {
    const doc = new Y.Doc();
    const todo = addList(doc, "Todo");
    const done = addList(doc, "Done");
    const a = addCard(doc, todo, "A");
    addCard(doc, todo, "B");
    addCard(doc, todo, "C", 0);
    expect(titles(doc, todo)).toEqual(["C", "A", "B"]);

    moveCard(doc, a, todo, 2);
    expect(titles(doc, todo)).toEqual(["C", "B", "A"]);
    moveCard(doc, a, done, 0);
    expect(titles(doc, todo)).toEqual(["C", "B"]);
    expect(titles(doc, done)).toEqual(["A"]);
  });

  it("reorders lists", () => {
    const doc = new Y.Doc();
    const one = addList(doc, "One");
    addList(doc, "Two");
    addList(doc, "Three");
    moveList(doc, one, 2);
    expect(readBoard(doc).lists.map((l) => l.title)).toEqual(["Two", "Three", "One"]);
  });

  it("places moves among visible cards, ignoring archived ones", () => {
    const doc = new Y.Doc();
    const list = addList(doc, "L");
    const hidden = addCard(doc, list, "hidden");
    addCard(doc, list, "x");
    const y = addCard(doc, list, "y");
    setCardArchived(doc, hidden, true);
    moveCard(doc, y, list, 0);
    expect(titles(doc, list)).toEqual(["y", "x"]);
  });

  it("two replicas moving the same card at once converge on one copy", () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    const todo = addList(a, "Todo");
    const doing = addList(a, "Doing");
    const done = addList(a, "Done");
    const card = addCard(a, todo, "Contested");
    sync(a, b);

    moveCard(a, card, doing, 0);
    moveCard(b, card, done, 0);
    sync(a, b);

    expect(readBoard(a)).toEqual(readBoard(b));
    expect(readBoard(a).cards.filter((c) => c.id === card)).toHaveLength(1);
  });

  it("ignores junk written into the document", () => {
    const doc = new Y.Doc();
    addList(doc, "Real");
    doc.getMap("lists").set("<script>", new Y.Map());
    doc.getMap("cards").set(crypto.randomUUID(), 42 as unknown as Y.Map<unknown>);
    expect(readBoard(doc).lists.map((l) => l.title)).toEqual(["Real"]);
    expect(readBoard(doc).cards).toEqual([]);
  });
});

describe("text binding", () => {
  it("diffs to the smallest splice", () => {
    expect(diff("hello world", "hello brave world")).toEqual({ index: 6, remove: 0, insert: "brave " });
    expect(diff("abc", "ac")).toEqual({ index: 1, remove: 1, insert: "" });
    expect(diff("same", "same")).toBeNull();
  });

  it("applies local edits without clobbering concurrent remote typing", () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.getText("t").insert(0, "Fix bug");
    sync(a, b);

    applyLocalEdit(a.getText("t"), "Fix bug now", 500, "local");
    applyLocalEdit(b.getText("t"), "[P1] Fix bug", 500, "local");
    sync(a, b);

    expect(a.getText("t").toString()).toBe("[P1] Fix bug now");
    expect(b.getText("t").toString()).toBe("[P1] Fix bug now");
  });

  it("enforces the maximum length", () => {
    const doc = new Y.Doc();
    applyLocalEdit(doc.getText("t"), "x".repeat(20), 5, "local");
    expect(doc.getText("t").toString()).toBe("xxxxx");
  });

  it("moves the caret through remote inserts and deletes", () => {
    expect(transformIndex(5, [{ insert: "abc" }])).toBe(8);
    expect(transformIndex(5, [{ retain: 7 }, { insert: "x" }])).toBe(5);
    expect(transformIndex(5, [{ retain: 5 }, { insert: "x" }])).toBe(5);
    expect(transformIndex(5, [{ retain: 1 }, { delete: 2 }])).toBe(3);
    expect(transformIndex(5, [{ retain: 3 }, { delete: 10 }])).toBe(3);
  });
});
