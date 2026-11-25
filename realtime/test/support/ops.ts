import { randomUUID } from "node:crypto";
import { generateKeyBetween } from "fractional-indexing";
import * as Y from "yjs";
import { byPosThenId, readBoard } from "../../src/board-schema.js";

/**
 * Board edits in the same shape the web app makes them (ADR 0003). Kept here
 * so the server tests exercise realistic documents.
 */

const JITTER = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** Same as web/src/lib/board/keys.ts, including the equal-neighbour guard. */
export function keyBetween(before: string | null, after: string | null): string {
  // Two concurrent inserts can land on the same key; there is nothing strictly between them.
  if (before !== null && after !== null && before >= after) after = null;
  const base = generateKeyBetween(before, after);
  const jittered = base + JITTER[Math.floor(Math.random() * JITTER.length)]! + JITTER[Math.floor(Math.random() * JITTER.length)]!;
  return (before === null || jittered > before) && (after === null || jittered < after) ? jittered : base;
}

function text(value: string): Y.Text {
  const t = new Y.Text();
  t.insert(0, value);
  return t;
}

export function addList(doc: Y.Doc, title: string, id = randomUUID()): string {
  const lists = readBoard(doc).lists;
  const pos = keyBetween(lists.at(-1)?.pos ?? null, null);
  const list = new Y.Map<unknown>();
  list.set("title", text(title));
  list.set("pos", pos);
  list.set("archived", false);
  doc.getMap("lists").set(id, list);
  return id;
}

function cardsIn(doc: Y.Doc, listId: string, except?: string) {
  return readBoard(doc).cards.filter((c) => c.listId === listId && c.id !== except).sort(byPosThenId);
}

/** Inserts at `index` within the list (end when omitted). */
export function addCard(doc: Y.Doc, listId: string, title: string, index?: number, id = randomUUID()): string {
  const siblings = cardsIn(doc, listId);
  const at = index ?? siblings.length;
  const pos = keyBetween(siblings[at - 1]?.pos ?? null, siblings[at]?.pos ?? null);
  const card = new Y.Map<unknown>();
  card.set("title", text(title));
  card.set("description", new Y.Text());
  card.set("loc", { listId, pos });
  card.set("archived", false);
  doc.getMap("cards").set(id, card);
  return id;
}

export function moveCard(doc: Y.Doc, cardId: string, listId: string, index?: number): void {
  const siblings = cardsIn(doc, listId, cardId);
  const at = index ?? siblings.length;
  const pos = keyBetween(siblings[at - 1]?.pos ?? null, siblings[at]?.pos ?? null);
  (doc.getMap("cards").get(cardId) as Y.Map<unknown>).set("loc", { listId, pos });
}

export function cardText(doc: Y.Doc, cardId: string, field: "title" | "description"): Y.Text {
  return (doc.getMap("cards").get(cardId) as Y.Map<unknown>).get(field) as Y.Text;
}

export function archiveCard(doc: Y.Doc, cardId: string, archived = true): void {
  (doc.getMap("cards").get(cardId) as Y.Map<unknown>).set("archived", archived);
}

export function listCards(doc: Y.Doc, listId: string): string[] {
  return cardsIn(doc, listId).map((c) => c.title);
}
