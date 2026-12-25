import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cardsOf, cardText } from "@/lib/board/model";
import { moveCard } from "@/lib/board/ops";
import { applyLocalEdit } from "@/lib/board/text-diff";
import { type Side, TwoCopies } from "./two-copies";

const listId = (t: TwoCopies, title: string) => t.view(0).lists.find((l) => l.title === title)!.id;
const cardId = (t: TwoCopies, title: string) => t.view(0).cards.find((c) => c.title === title)!.id;
const titles = (t: TwoCopies, side: Side, list: string) => cardsOf(t.view(side), listId(t, list)).map((c) => c.title);

describe("the landing page demo", () => {
  it("shows a move in the other copy at once, and says which card arrived", () => {
    const heard: Array<[Side, string[]]> = [];
    const t = new TwoCopies();
    t.subscribe((side, arrived) => heard.push([side, arrived]));
    const card = cardId(t, "Tables");
    moveCard(t.docs[0], card, listId(t, "Done"), 0);
    expect(titles(t, 1, "Done")).toEqual(["Tables", "Hall key"]);
    expect(heard).toEqual([[1, [card]], [0, []]]);
  });

  it("keeps the copies apart while offline, then merges both sides", () => {
    const t = new TwoCopies();
    t.disconnect();
    moveCard(t.docs[0], cardId(t, "Tables"), listId(t, "Doing"), 0);
    moveCard(t.docs[1], cardId(t, "Tea urn"), listId(t, "Done"), 0);
    expect(t.waiting).toEqual([1, 1]);
    expect(titles(t, 1, "To do")).toContain("Tables");
    expect(t.same()).toBe(false);

    expect(t.reconnect()).toEqual({ sent: [1, 1], clashes: [] });
    expect(t.same()).toBe(true);
    expect(titles(t, 1, "Doing")).toEqual(["Tables", "Crates"]);
    expect(titles(t, 0, "Done")).toEqual(["Tea urn", "Hall key"]);
  });

  it("leaves a card moved on both sides in exactly one list, and merges title edits", () => {
    const t = new TwoCopies();
    const card = cardId(t, "Posters");
    t.disconnect();
    moveCard(t.docs[0], card, listId(t, "Doing"), 0);
    moveCard(t.docs[1], card, listId(t, "Done"), 0);
    applyLocalEdit(cardText(t.docs[0], card, "title")!, "Posters A3", 60, "local");
    applyLocalEdit(cardText(t.docs[1], card, "title")!, "Red Posters", 60, "local");

    const merge = t.reconnect();
    expect(t.same()).toBe(true);
    expect(t.view(0).cards.filter((c) => c.id === card).map((c) => c.title)).toEqual(["Red Posters A3"]);
    expect(merge.sent).toEqual([2, 2]);
    expect(merge.clashes).toEqual([{ title: "Red Posters A3", list: t.view(0).lists.find((l) => l.id === t.view(0).cards.find((c) => c.id === card)!.listId)!.title }]);
  });

  it("has no way to reach a server or storage", () => {
    for (const file of ["src/lib/demo/two-copies.ts", "src/components/landing/merge-demo.tsx"]) {
      expect(readFileSync(file, "utf8")).not.toMatch(/fetch\(|WebSocket|indexedDB|localStorage|client-api|lib\/realtime|local-cache/);
    }
  });
});
