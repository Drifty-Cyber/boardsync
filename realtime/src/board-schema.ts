import * as Y from "yjs";

/**
 * Shape of a board document (ADR 0003):
 *
 *   lists: Y.Map<listId, Y.Map{ title: Y.Text, pos: string, archived: boolean }>
 *   cards: Y.Map<cardId, Y.Map{ title: Y.Text, description: Y.Text,
 *                               loc: { listId, pos }, archived: boolean }>
 *
 * Any editor can write anything into a CRDT, so every reader validates and
 * skips malformed entries instead of trusting the document.
 */

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POS = /^[0-9A-Za-z]{1,64}$/;

export const MAX_TITLE = 500;
export const MAX_DESCRIPTION = 20_000;

export type ListView = { id: string; title: string; pos: string; archived: boolean };
export type CardView = {
  id: string;
  listId: string;
  pos: string;
  title: string;
  description: string;
  archived: boolean;
};

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function isPos(value: unknown): value is string {
  return typeof value === "string" && POS.test(value);
}

function text(value: unknown, max: number): string | null {
  if (value instanceof Y.Text) return value.toString().slice(0, max);
  return null;
}

export function readLoc(value: unknown): { listId: string; pos: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const { listId, pos } = value as Record<string, unknown>;
  return isUuid(listId) && isPos(pos) ? { listId, pos } : null;
}

export function byPosThenId(a: { pos: string; id: string }, b: { pos: string; id: string }): number {
  if (a.pos !== b.pos) return a.pos < b.pos ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function readList(id: string, value: unknown): ListView | null {
  if (!isUuid(id) || !(value instanceof Y.Map)) return null;
  const title = text(value.get("title"), MAX_TITLE);
  const pos = value.get("pos");
  if (title === null || !isPos(pos)) return null;
  return { id, title, pos, archived: value.get("archived") === true };
}

export function readCard(id: string, value: unknown): CardView | null {
  if (!isUuid(id) || !(value instanceof Y.Map)) return null;
  const title = text(value.get("title"), MAX_TITLE);
  const description = text(value.get("description"), MAX_DESCRIPTION) ?? "";
  const loc = readLoc(value.get("loc"));
  if (title === null || loc === null) return null;
  return { id, listId: loc.listId, pos: loc.pos, title, description, archived: value.get("archived") === true };
}

export function readBoard(doc: Y.Doc): { lists: ListView[]; cards: CardView[] } {
  const lists: ListView[] = [];
  doc.getMap("lists").forEach((value, id) => {
    const list = readList(id, value);
    if (list) lists.push(list);
  });

  const cards: CardView[] = [];
  doc.getMap("cards").forEach((value, id) => {
    const card = readCard(id, value);
    if (card) cards.push(card);
  });

  lists.sort(byPosThenId);
  cards.sort(byPosThenId);
  return { lists, cards };
}
