"use client";

import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { dropIndex } from "@/components/board/drag";
import { cardsOf, cardText } from "@/lib/board/model";
import { moveCard } from "@/lib/board/ops";
import { applyLocalEdit } from "@/lib/board/text-diff";
import { type Merge, type Side, TwoCopies } from "@/lib/demo/two-copies";

const PEOPLE = ["Ines", "Tobi"] as const;
const MIME = "application/x-boardsync-demo";
const COLOURS = ["butter", "mint", "sky", "coral", "white"];
const MAX = 24;
const START = "Both copies match.";

const plural = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;

function describe(merge: Merge, same: boolean): string {
  const [ines, tobi] = merge.sent;
  const clash = merge.clashes[0];
  return [
    ines + tobi === 0 ? "Reconnected. Nothing had changed." : `Merged ${plural(ines)} from Ines and ${plural(tobi)} from Tobi.`,
    clash ? `Both moved "${clash.title}", so one move won: it is in ${clash.list}, once.` : "",
    same ? START : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Slides cards from where they were to where they are now. */
function useSlide(root: RefObject<HTMLElement | null>) {
  const last = useRef(new Map<string, DOMRect>());
  useLayoutEffect(() => {
    if (!root.current) return;
    const origin = root.current.getBoundingClientRect();
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const next = new Map<string, DOMRect>();
    for (const el of root.current.querySelectorAll<HTMLElement>("[data-card-id]")) {
      const r = el.getBoundingClientRect();
      const box = new DOMRect(r.x - origin.x, r.y - origin.y, r.width, r.height);
      const was = last.current.get(el.dataset.cardId!);
      next.set(el.dataset.cardId!, box);
      if (was && !still && (Math.abs(was.x - box.x) > 1 || Math.abs(was.y - box.y) > 1)) {
        el.animate(
          [{ transform: `translate(${was.x - box.x}px, ${was.y - box.y}px) rotate(-3deg)`, zIndex: 2 }, { transform: "none", zIndex: 2 }],
          { duration: 260, easing: "cubic-bezier(.2,.8,.3,1)" },
        );
      }
    }
    last.current = next;
  });
}

type CopyProps = {
  side: Side;
  demo: TwoCopies;
  arrived: string[];
  colours: Map<string, string>;
  children?: React.ReactNode;
};

function Copy({ side, demo, arrived, colours, children }: CopyProps) {
  const root = useRef<HTMLDivElement>(null);
  const refocus = useRef<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const doc = demo.docs[side];
  const view = demo.view(side);
  const card = view.cards.find((c) => c.id === picked);
  const title = card && cardText(doc, card.id, "title");
  const waiting = demo.waiting[side];
  useSlide(root);

  useLayoutEffect(() => {
    if (!refocus.current) return;
    root.current?.querySelector<HTMLElement>(`[data-card-id="${refocus.current}"]`)?.focus();
    refocus.current = null;
  });

  /** Moves a card one step; returns false at the edge of the board. */
  const step = (id: string, dx: number, dy: number): boolean => {
    const from = view.cards.find((c) => c.id === id);
    if (!from) return false;
    const list = view.lists[view.lists.findIndex((l) => l.id === from.listId) + dx];
    if (!list) return false;
    const index = cardsOf(view, from.listId).findIndex((c) => c.id === id) + dy;
    const last = cardsOf(view, list.id).length - (dx === 0 ? 1 : 0);
    if (dy !== 0 && (index < 0 || index > last)) return false;
    moveCard(doc, id, list.id, Math.min(index, last));
    return true;
  };

  const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

  return (
    <div role="group" aria-label={`${PEOPLE[side]}'s copy`} className={`copy copy-${side}`} ref={root} data-testid={`copy-${side}`}>
      <div className="copy-bar">
        <span className="who">{PEOPLE[side]}</span>
        <span className="net" data-on={demo.online || side === 0}>
          {demo.online || side === 0 ? "Online" : "Offline"}
          {waiting > 0 && `, ${plural(waiting)} waiting`}
        </span>
        {children}
      </div>
      <div className="copy-lists">
        {view.lists.map((list) => (
          <div
            key={list.id}
            className="copy-list"
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(MIME)) e.preventDefault();
            }}
            onDrop={(e) => {
              const id = e.dataTransfer.getData(MIME);
              if (!view.cards.some((c) => c.id === id)) return;
              e.preventDefault();
              moveCard(doc, id, list.id, dropIndex([...e.currentTarget.querySelectorAll("[data-card-id]")], e.clientY, "y", id, "data-card-id"));
            }}
          >
            <h3>{list.title}</h3>
            <ul aria-label={`${list.title}, ${PEOPLE[side]}'s copy`}>
              {cardsOf(view, list.id).map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={`slip ${colours.get(c.id)}`}
                    data-card-id={c.id}
                    aria-pressed={picked === c.id}
                    aria-describedby="demo-keys"
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(MIME, c.id);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onClick={() => setPicked(picked === c.id ? null : c.id)}
                    onKeyDown={(e) => {
                      const arrow = ARROWS[e.key];
                      if (!arrow || e.altKey || e.ctrlKey || e.metaKey) return;
                      e.preventDefault();
                      refocus.current = c.id;
                      if (!step(c.id, ...arrow)) refocus.current = null;
                    }}
                  >
                    {c.title || "Untitled"}
                    {arrived.includes(c.id) && (
                      <span aria-hidden className={`tag tag-${side === 0 ? 1 : 0}`}>
                        {PEOPLE[side === 0 ? 1 : 0]}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="copy-tools">
        {card && title ? (
          <>
            <input
              aria-label={`Card title, ${PEOPLE[side]}'s copy`}
              value={title.toString()}
              maxLength={MAX}
              onChange={(e) => applyLocalEdit(title, e.target.value, MAX, "local")}
            />
            {(
              [
                ["left", "←", -1, 0],
                ["up", "↑", 0, -1],
                ["down", "↓", 0, 1],
                ["right", "→", 1, 0],
              ] as const
            ).map(([name, arrow, dx, dy]) => (
              <button key={name} type="button" aria-label={`Move ${card.title || "card"} ${name}`} onClick={() => step(card.id, dx, dy)}>
                {arrow}
              </button>
            ))}
          </>
        ) : (
          <p>Pick a card to move or rename it.</p>
        )}
      </div>
    </div>
  );
}

export default function MergeDemo() {
  const [round, setRound] = useState(0);
  return <Boards key={round} onReset={() => setRound(round + 1)} />;
}

function Boards({ onReset }: { onReset: () => void }) {
  const [, redraw] = useState(0);
  const [arrived, setArrived] = useState<[string[], string[]]>([[], []]);
  const [message, setMessage] = useState(START);
  const [demo] = useState(() => new TwoCopies());
  // Colours follow the card, so it is easy to spot in the other copy.
  const [colours] = useState(() => new Map(demo.view(0).cards.map((c, i) => [c.id, COLOURS[i % COLOURS.length]!])));

  useEffect(
    () =>
      demo.subscribe((side, cards) => {
        redraw((n) => n + 1);
        if (cards.length > 0) setArrived((now) => (side === 0 ? [cards, now[1]] : [now[0], cards]));
      }),
    [demo],
  );

  useEffect(() => {
    if (arrived[0].length + arrived[1].length === 0) return;
    const timer = setTimeout(() => setArrived([[], []]), 2200);
    return () => clearTimeout(timer);
  }, [arrived]);

  const disconnect = () => {
    demo.disconnect();
    setMessage("Tobi is offline. Change something in both copies, then reconnect.");
  };
  const reconnect = () => {
    const merge = demo.reconnect();
    setMessage(describe(merge, demo.same()));
  };
  const clash = () => {
    demo.disconnect();
    const view = demo.view(0);
    const card = cardsOf(view, view.lists[0]!.id)[0] ?? view.cards[0]!;
    const [first, second] = view.lists.filter((l) => l.id !== card.listId);
    moveCard(demo.docs[0], card.id, first!.id, 0);
    moveCard(demo.docs[1], card.id, second!.id, 0);
    setMessage(`Tobi is offline. Ines moved "${card.title}" to ${first!.title}, Tobi moved it to ${second!.title}. Reconnect to see which move wins.`);
  };

  return (
    <div className="demo">
      <div className="copies">
        <Copy side={0} demo={demo} arrived={arrived[0]} colours={colours} />
        <Copy side={1} demo={demo} arrived={arrived[1]} colours={colours}>
          <button type="button" className="plug" onClick={demo.online ? disconnect : reconnect}>
            {demo.online ? "Go offline" : "Reconnect"}
          </button>
        </Copy>
      </div>
      <div className="demo-foot">
        <p role="status" data-testid="demo-status">
          {message}
        </p>
        <div>
          <button type="button" className="link" onClick={clash} disabled={!demo.online}>
            Set up a clash for me
          </button>
          <button type="button" className="link" onClick={onReset}>
            Start over
          </button>
        </div>
      </div>
    </div>
  );
}
