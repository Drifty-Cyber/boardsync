import * as Y from "yjs";
import { keyBetween } from "./keys";
import { byPosThenId, cardsOf, MAX_TITLE, readBoard } from "./model";

/**
 * Every board edit. Each runs in one Yjs transaction so peers see it as one
 * change, and moves write `loc` as a single value so a concurrent move can
 * never duplicate a card (ADR 0003).
 */

function newId(): string {
  return crypto.randomUUID();
}

function textOf(value: string, max: number): Y.Text {
  const t = new Y.Text();
  t.insert(0, value.slice(0, max));
  return t;
}

/** Key for slot `index` among `siblings` (already sorted, excluding the moved item). */
function slotKey(siblings: Array<{ pos: string }>, index: number): string {
  const at = Math.max(0, Math.min(index, siblings.length));
  return keyBetween(siblings[at - 1]?.pos ?? null, siblings[at]?.pos ?? null);
}

export function addList(doc: Y.Doc, title: string): string {
  const id = newId();
  const lists = readBoard(doc).lists;
  doc.transact(() => {
    const list = new Y.Map<unknown>();
    list.set("title", textOf(title, MAX_TITLE));
    list.set("pos", slotKey(lists, lists.length));
    list.set("archived", false);
    doc.getMap("lists").set(id, list);
  });
  return id;
}

export function moveList(doc: Y.Doc, listId: string, index: number): void {
  const siblings = readBoard(doc).lists.filter((l) => l.id !== listId);
  const list = doc.getMap("lists").get(listId);
  if (list instanceof Y.Map) list.set("pos", slotKey(siblings, index));
}

export function setListArchived(doc: Y.Doc, listId: string, archived: boolean): void {
  const list = doc.getMap("lists").get(listId);
  if (list instanceof Y.Map) list.set("archived", archived);
}

export function addCard(doc: Y.Doc, listId: string, title: string, index?: number): string {
  const id = newId();
  const siblings = cardsOf(readBoard(doc), listId, true);
  doc.transact(() => {
    const card = new Y.Map<unknown>();
    card.set("title", textOf(title, MAX_TITLE));
    card.set("description", new Y.Text());
    card.set("loc", { listId, pos: slotKey(siblings, index ?? siblings.length) });
    card.set("archived", false);
    doc.getMap("cards").set(id, card);
  });
  return id;
}

/**
 * Moves a card to `index` among the visible (unarchived) cards of `listId`.
 * Archived cards keep their keys, so the slot is computed among visible ones.
 */
export function moveCard(doc: Y.Doc, cardId: string, listId: string, index: number): void {
  const siblings = cardsOf(readBoard(doc), listId).filter((c) => c.id !== cardId).sort(byPosThenId);
  const card = doc.getMap("cards").get(cardId);
  if (card instanceof Y.Map) card.set("loc", { listId, pos: slotKey(siblings, index) });
}

export function setCardArchived(doc: Y.Doc, cardId: string, archived: boolean): void {
  const card = doc.getMap("cards").get(cardId);
  if (card instanceof Y.Map) card.set("archived", archived);
}
