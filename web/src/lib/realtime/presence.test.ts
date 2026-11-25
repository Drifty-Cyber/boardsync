import { describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { describeActivity, mergeActivities, timeAgo, type Activity } from "../activity-format";
import { initials, readPeer, readPeers, throttle, uniqueUsers } from "./presence";

const card = "0b8f5a8e-6c1d-4f2a-9e3b-1a2b3c4d5e6f";
const ada = { id: 1, name: "Ada Lovelace", color: "#2563eb" };

describe("presence", () => {
  it("reads a well-formed peer", () => {
    expect(readPeer(5, { user: ada, cursor: { x: 1, y: 2 }, selection: { cardId: card, field: "title" } })).toEqual({
      clientId: 5,
      user: ada,
      cursor: { x: 1, y: 2 },
      selection: { cardId: card, field: "title" },
    });
  });

  it("drops peers whose identity could inject styles or is missing", () => {
    expect(readPeer(1, { user: { ...ada, color: "red; background:url(x)" } })).toBeNull();
    expect(readPeer(1, { user: { id: "1", name: "x", color: "#000000" } })).toBeNull();
    expect(readPeer(1, { cursor: { x: 1, y: 1 } })).toBeNull();
    expect(readPeer(1, null)).toBeNull();
  });

  it("ignores bad cursors and selections without dropping the peer", () => {
    const peer = readPeer(1, { user: ada, cursor: { x: "1", y: Infinity }, selection: { cardId: "<script>", field: "html" } });
    expect(peer?.cursor).toBeNull();
    expect(peer?.selection).toEqual({ cardId: null, field: null });
  });

  it("excludes this tab and dedupes people with several tabs", () => {
    const doc = new Y.Doc();
    const awareness = new Awareness(doc);
    awareness.setLocalState({ user: { id: 9, name: "Me", color: "#000000" } });
    awareness.states.set(101, { user: ada });
    awareness.states.set(102, { user: ada });
    awareness.states.set(103, { user: { id: 2, name: "Grace Hopper", color: "#16a34a" } });

    const peers = readPeers(awareness);
    expect(peers.map((p) => p.clientId)).toEqual([101, 102, 103]);
    expect(uniqueUsers(peers).map((u) => u.name)).toEqual(["Ada Lovelace", "Grace Hopper"]);
  });

  it("makes initials", () => {
    expect(initials("Ada Lovelace")).toBe("AL");
    expect(initials("grace")).toBe("G");
    expect(initials("  ")).toBe("?");
  });

  it("throttles cursor updates but always delivers the last position", () => {
    vi.useFakeTimers();
    let t = 0;
    const sent: number[] = [];
    const send = throttle((n: number) => sent.push(n), 50, () => t);
    send(1);
    t = 10;
    send(2);
    t = 20;
    send(3);
    expect(sent).toEqual([1]);
    t = 50;
    vi.advanceTimersByTime(50);
    expect(sent).toEqual([1, 3]);
    vi.useRealTimers();
  });
});

describe("activity formatting", () => {
  const base: Activity = { id: 1, type: "card.moved", subject_id: card, data: { title: "Ship", from: "Todo", to: "Done" }, user: { id: 1, name: "Ada" }, created_at: "2026-11-25T10:00:00Z" };

  it("describes known entries", () => {
    expect(describeActivity(base)).toBe('Ada moved "Ship" from Todo to Done');
    expect(describeActivity({ ...base, type: "comment.added", data: { card_title: "Ship", excerpt: "looks good" } })).toBe('Ada commented on "Ship": looks good');
    expect(describeActivity({ ...base, type: "board.visibility_changed", data: { to: "private" } })).toBe("Ada made the board private");
  });

  it("survives missing or odd data", () => {
    expect(describeActivity({ ...base, user: null, data: { title: 42 } })).toBe('Someone moved "a card" from a list to a list');
    expect(describeActivity({ ...base, type: "something.new" })).toBe("Ada changed the board");
  });

  it("merges live and fetched entries newest first without duplicates", () => {
    const a = { ...base, id: 1 };
    const b = { ...base, id: 2 };
    const c = { ...base, id: 3 };
    expect(mergeActivities([b, a], [c, b]).map((x) => x.id)).toEqual([3, 2, 1]);
  });

  it("formats relative times", () => {
    const now = Date.parse("2026-11-25T12:00:00Z");
    expect(timeAgo("2026-11-25T11:59:50Z", now)).toBe("just now");
    expect(timeAgo("2026-11-25T11:30:00Z", now)).toBe("30m ago");
    expect(timeAgo("2026-11-25T09:00:00Z", now)).toBe("3h ago");
    expect(timeAgo("2026-11-22T12:00:00Z", now)).toBe("3d ago");
  });
});
