import * as Y from "yjs";
import { type BoardView, type CardView, readBoard } from "@/lib/board/model";
import { addCard, addList } from "@/lib/board/ops";

/**
 * Two copies of one board, held in memory, for the demo on the landing page.
 * The document, the edits and the merge are the ones the app uses; only the
 * socket is missing, so updates are handed over directly. Nothing here talks
 * to a server or to storage.
 */

export type Side = 0 | 1;
export type Merge = {
  /** Changes each copy made while apart. */
  sent: [number, number];
  /** Cards moved in both copies while apart, and the list each ended up in. */
  clashes: Array<{ title: string; list: string }>;
};

/** Hears about every edit; `arrived` lists the cards that came from the other copy. */
type Listener = (side: Side, arrived: string[]) => void;

const PEER = "peer";
const other = (side: Side): Side => (side === 0 ? 1 : 0);

const LISTS: Array<[string, string[]]> = [
  ["To do", ["Tables", "Posters", "Tea urn"]],
  ["Doing", ["Crates"]],
  ["Done", ["Hall key"]],
];

function moved(before: CardView | undefined, after: CardView | undefined): boolean {
  return !!before && !!after && (before.listId !== after.listId || before.pos !== after.pos);
}

/** Cards that look different in `after`. */
export function changedCards(before: BoardView, after: BoardView): string[] {
  const old = new Map(before.cards.map((c) => [c.id, c]));
  return after.cards.filter((c) => moved(old.get(c.id), c) || old.get(c.id)?.title !== c.title).map((c) => c.id);
}

export class TwoCopies {
  readonly docs: readonly [Y.Doc, Y.Doc] = [new Y.Doc(), new Y.Doc()];
  online = true;
  waiting: [number, number] = [0, 0];
  private apart: BoardView | null = null;
  private listener: Listener = () => undefined;

  constructor() {
    for (const [title, cards] of LISTS) {
      const list = addList(this.docs[0], title);
      for (const card of cards) addCard(this.docs[0], list, card);
    }
    Y.applyUpdate(this.docs[1], Y.encodeStateAsUpdate(this.docs[0]), PEER);
    for (const side of [0, 1] as const) {
      this.docs[side].on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === PEER) return;
        if (this.online) this.deliver(other(side), update);
        else this.waiting[side]++;
        this.listener(side, []);
      });
    }
  }

  subscribe(listener: Listener): () => void {
    this.listener = listener;
    return () => {
      this.listener = () => undefined;
    };
  }

  view(side: Side): BoardView {
    return readBoard(this.docs[side]);
  }

  disconnect(): void {
    if (!this.online) return;
    this.apart = this.view(0);
    this.online = false;
  }

  /** The handshake a real reconnect does: each side sends only what the other is missing. */
  reconnect(): Merge {
    const merge: Merge = { sent: [...this.waiting], clashes: [] };
    if (this.online || !this.apart) return merge;
    const start = new Map(this.apart.cards.map((c) => [c.id, c]));
    const mine = new Map(this.view(0).cards.map((c) => [c.id, c]));
    const both = this.view(1).cards.filter((c) => moved(start.get(c.id), c) && moved(start.get(c.id), mine.get(c.id))).map((c) => c.id);

    const [a, b] = this.docs;
    const forB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
    const forA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
    this.online = true;
    this.waiting = [0, 0];
    this.apart = null;
    this.deliver(1, forB);
    this.deliver(0, forA);

    const now = this.view(0);
    for (const id of both) {
      const card = now.cards.find((c) => c.id === id);
      const list = now.lists.find((l) => l.id === card?.listId);
      if (card && list) merge.clashes.push({ title: card.title, list: list.title });
    }
    return merge;
  }

  /** True when both copies hold the same board. */
  same(): boolean {
    return JSON.stringify(this.view(0)) === JSON.stringify(this.view(1));
  }

  destroy(): void {
    for (const doc of this.docs) doc.destroy();
  }

  private deliver(side: Side, update: Uint8Array): void {
    const before = this.view(side);
    Y.applyUpdate(this.docs[side], update, PEER);
    this.listener(side, changedCards(before, this.view(side)));
  }
}
