import * as Y from "yjs";
import { MAX_TITLE, readCard, readList, readLoc } from "./board-schema.js";

/**
 * Turns document changes into activity entries. The server derives these from
 * what actually changed in the CRDT, attributed to the authenticated socket
 * that sent the update, so clients cannot forge or skip them.
 */

export type DerivedActivity = {
  type: string;
  subjectId: string | null;
  data: Record<string, unknown>;
  /** Entries with the same key from the same user within a short window are merged (typing). */
  coalesceKey?: string;
};

function keyInParent(type: { _item: Y.Item | null }): string | null {
  return type._item?.parentSub ?? null;
}

function listTitle(lists: Y.Map<unknown>, listId: string): string | null {
  const list = readList(listId, lists.get(listId));
  return list ? list.title : null;
}

export function deriveActivities(events: Array<Y.YEvent<Y.AbstractType<unknown>>>, doc: Y.Doc): DerivedActivity[] {
  const cards = doc.getMap("cards");
  const lists = doc.getMap("lists");
  const out: DerivedActivity[] = [];

  for (const event of events) {
    const target = event.target;

    if (target === cards) {
      event.changes.keys.forEach((change, key) => {
        if (change.action === "add") {
          const card = readCard(key, cards.get(key));
          if (card) out.push({ type: "card.created", subjectId: key, data: { title: card.title, list: listTitle(lists, card.listId) } });
        } else if (change.action === "delete") {
          out.push({ type: "card.deleted", subjectId: key, data: {} });
        }
      });
      continue;
    }

    if (target === lists) {
      event.changes.keys.forEach((change, key) => {
        if (change.action === "add") {
          const list = readList(key, lists.get(key));
          if (list) out.push({ type: "list.created", subjectId: key, data: { title: list.title } });
        }
      });
      continue;
    }

    // A field of one card or list changed.
    if (target instanceof Y.Map && (target.parent === cards || target.parent === lists)) {
      const id = keyInParent(target);
      if (!id) continue;
      const isCard = target.parent === cards;
      const title = isCard ? readCard(id, target)?.title : readList(id, target)?.title;

      event.changes.keys.forEach((change, key) => {
        if (key === "loc" && isCard && change.action === "update") {
          const before = readLoc(change.oldValue);
          const after = readLoc(target.get("loc"));
          if (before && after && before.listId !== after.listId) {
            out.push({
              type: "card.moved",
              subjectId: id,
              data: { title, from: listTitle(lists, before.listId), to: listTitle(lists, after.listId) },
            });
          }
        }
        if (key === "archived") {
          const now = target.get("archived") === true;
          if (now !== (change.oldValue === true)) {
            out.push({
              type: `${isCard ? "card" : "list"}.${now ? "archived" : "restored"}`,
              subjectId: id,
              data: { title },
            });
          }
        }
      });
      continue;
    }

    // Typing inside a title or description.
    if (target instanceof Y.Text && target.parent instanceof Y.Map) {
      const parent = target.parent;
      const field = keyInParent(target);
      const id = keyInParent(parent);
      if (!id || !field) continue;

      if (parent.parent === cards && field === "title") {
        out.push({ type: "card.renamed", subjectId: id, data: { to: target.toString().slice(0, MAX_TITLE) }, coalesceKey: `card.title:${id}` });
      } else if (parent.parent === cards && field === "description") {
        out.push({ type: "card.description_edited", subjectId: id, data: { title: readCard(id, parent)?.title }, coalesceKey: `card.desc:${id}` });
      } else if (parent.parent === lists && field === "title") {
        out.push({ type: "list.renamed", subjectId: id, data: { to: target.toString().slice(0, MAX_TITLE) }, coalesceKey: `list.title:${id}` });
      }
    }
  }

  // One transaction can touch the same text several times; keep the last.
  const seen = new Map<string, number>();
  const result: DerivedActivity[] = [];
  for (const entry of out) {
    if (entry.coalesceKey && seen.has(entry.coalesceKey)) {
      result[seen.get(entry.coalesceKey)!] = entry;
      continue;
    }
    if (entry.coalesceKey) seen.set(entry.coalesceKey, result.length);
    result.push(entry);
  }
  return result;
}
