import * as Y from "yjs";

/**
 * Board document shape (ADR 0003). Mirrors realtime/src/board-schema.ts; both
 * treat the CRDT as untrusted input and skip malformed entries.
 *
 *   lists: Y.Map<listId, Y.Map{ title: Y.Text, pos: string, archived: boolean }>
 *   cards: Y.Map<cardId, Y.Map{ title: Y.Text, description: Y.Text,
 *                               loc: { listId, pos }, archived: boolean }>
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const POS = /^[0-9A-Za-z]{1,64}$/;

export const MAX_TITLE = 500;
export const MAX_DESCRIPTION = 20_000;

export type ListView = { id: string; title: string; pos: string; archived: boolean };
export type CardView = { id: string; listId: string; pos: string; title: string; description: string; archived: boolean };
export type BoardView = { lists: ListView[]; cards: CardView[] };

export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
export const isPos = (v: unknown): v is string => typeof v === "string" && POS.test(v);

export function byPosThenId(a: { pos: string; id: string }, b: { pos: string; id: string }): number {
  if (a.pos !== b.pos) return a.pos < b.pos ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function text(value: unknown, max: number): string | null {
  return value instanceof Y.Text ? value.toString().slice(0, max) : null;
}

export function readLoc(value: unknown): { listId: string; pos: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const { listId, pos } = value as Record<string, unknown>;
  return isUuid(listId) && isPos(pos) ? { listId, pos } : null;
}

export function readBoard(doc: Y.Doc): BoardView {
  const lists: ListView[] = [];
  doc.getMap("lists").forEach((value, id) => {
    if (!isUuid(id) || !(value instanceof Y.Map)) return;
    const title = text(value.get("title"), MAX_TITLE);
    const pos = value.get("pos");
    if (title === null || !isPos(pos)) return;
    lists.push({ id, title, pos, archived: value.get("archived") === true });
  });

  const cards: CardView[] = [];
  doc.getMap("cards").forEach((value, id) => {
    if (!isUuid(id) || !(value instanceof Y.Map)) return;
    const title = text(value.get("title"), MAX_TITLE);
    const loc = readLoc(value.get("loc"));
    if (title === null || loc === null) return;
    const description = text(value.get("description"), MAX_DESCRIPTION) ?? "";
    cards.push({ id, listId: loc.listId, pos: loc.pos, title, description, archived: value.get("archived") === true });
  });

  lists.sort(byPosThenId);
  cards.sort(byPosThenId);
  return { lists, cards };
}

/** Cards of one list in display order; cards whose list is missing are shown nowhere. */
export function cardsOf(view: BoardView, listId: string, includeArchived = false): CardView[] {
  return view.cards.filter((c) => c.listId === listId && (includeArchived || !c.archived));
}

export function cardText(doc: Y.Doc, cardId: string, field: "title" | "description"): Y.Text | null {
  const card = doc.getMap("cards").get(cardId);
  if (!(card instanceof Y.Map)) return null;
  const value = card.get(field);
  return value instanceof Y.Text ? value : null;
}

export function listText(doc: Y.Doc, listId: string): Y.Text | null {
  const list = doc.getMap("lists").get(listId);
  if (!(list instanceof Y.Map)) return null;
  const value = list.get("title");
  return value instanceof Y.Text ? value : null;
}
