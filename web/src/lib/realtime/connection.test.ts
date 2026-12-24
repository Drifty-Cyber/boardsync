import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { describe, expect, it } from "vitest";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { BoardConnection, CLOSE, MSG_EVENT, MSG_SYNC, reconnectDelay, type TicketResult } from "./connection";

class FakeSocket {
  binaryType = "";
  readyState = 0;
  sent: Uint8Array[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(readonly url: string) {}
  send(data: Uint8Array) {
    this.sent.push(data);
  }
  close(code = 1000) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  open() {
    this.readyState = 1;
    this.onopen?.({});
  }
  serverSends(data: Uint8Array) {
    this.onmessage?.({ data: data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) });
  }
}

function setup(tickets: TicketResult[]) {
  const doc = new Y.Doc();
  const awareness = new awarenessProtocol.Awareness(doc);
  const sockets: FakeSocket[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const clock = { now: 0 };
  const conn = new BoardConnection({
    doc,
    awareness,
    boardId: "b0a7b2c1-0000-4000-8000-000000000001",
    url: "ws://rt.test",
    fetchTicket: async () => tickets.shift() ?? { ok: false, status: 0 },
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: () => undefined,
    random: () => 0.5,
    now: () => clock.now,
  });
  return { doc, awareness, conn, sockets, timers, clock };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const okTicket = (n: string): TicketResult => ({ ok: true, ticket: n.repeat(64).slice(0, 64), role: "editor" });

function serverStep2(serverDoc: Y.Doc, clientDoc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MSG_SYNC);
  syncProtocol.writeSyncStep2(encoder, serverDoc, Y.encodeStateVector(clientDoc));
  return encoding.toUint8Array(encoder);
}

describe("reconnect policy", () => {
  it("backs off exponentially with a cap", () => {
    expect(reconnectDelay(1, null, () => 1)).toBe(1250);
    expect(reconnectDelay(3, null, () => 1)).toBe(4250);
    expect(reconnectDelay(20, null, () => 1)).toBe(30_250);
  });

  it("reconnects quickly after re-authorization and slowly after rate limiting", () => {
    expect(reconnectDelay(5, CLOSE.ACCESS_CHANGED, () => 0)).toBe(100);
    expect(reconnectDelay(0, CLOSE.RATE_LIMITED, () => 0)).toBeGreaterThanOrEqual(10_000);
  });
});

describe("BoardConnection", () => {
  it("uses a fresh ticket per attempt and goes live after the handshake", async () => {
    const { doc, conn, sockets } = setup([okTicket("a")]);
    conn.start();
    await tick();
    expect(sockets[0]!.url).toBe(`ws://rt.test/boards/b0a7b2c1-0000-4000-8000-000000000001?ticket=${"a".repeat(64)}`);

    sockets[0]!.open();
    // First frame is our sync step 1.
    const first = decoding.createDecoder(sockets[0]!.sent[0]!);
    expect(decoding.readVarUint(first)).toBe(MSG_SYNC);

    const server = new Y.Doc();
    server.getMap("lists").set("x", 1);
    sockets[0]!.serverSends(serverStep2(server, doc));
    expect(conn.current.status).toBe("live");
    expect(doc.getMap("lists").get("x")).toBe(1);
  });

  it("keeps offline edits and sends them in the next handshake", async () => {
    const { doc, conn, sockets, timers } = setup([okTicket("a"), okTicket("b")]);
    conn.start();
    await tick();
    sockets[0]!.open();
    const sentBeforeClose = sockets[0]!.sent.length;
    sockets[0]!.close(1006);
    expect(conn.current.status).toBe("offline");

    doc.getMap("lists").set("offline", true);
    expect(sockets[0]!.sent).toHaveLength(sentBeforeClose); // nothing sent while closed

    timers.at(-1)!.fn();
    await tick();
    sockets[1]!.open();
    // The step 1 we send carries our state vector; the server's step 2 reply
    // will then ask for (and receive) the offline change via its own step 1.
    const server = new Y.Doc();
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, server);
    sockets[1]!.serverSends(encoding.toUint8Array(encoder));

    const reply = sockets[1]!.sent.at(-1)!;
    const d = decoding.createDecoder(reply);
    decoding.readVarUint(d);
    syncProtocol.readSyncMessage(d, encoding.createEncoder(), server, null);
    expect(server.getMap("lists").get("offline")).toBe(true);
  });

  it("stops for good when the board is deleted, and on denied or expired sessions", async () => {
    const gone = setup([okTicket("a")]);
    gone.conn.start();
    await tick();
    gone.sockets[0]!.open();
    gone.sockets[0]!.close(CLOSE.BOARD_GONE);
    expect(gone.conn.current.status).toBe("gone");
    expect(gone.timers).toHaveLength(0);

    const denied = setup([{ ok: false, status: 404 }]);
    denied.conn.start();
    await tick();
    expect(denied.conn.current.status).toBe("denied");

    const blocked = setup([{ ok: false, status: 403 }]);
    blocked.conn.start();
    await tick();
    expect(blocked.conn.current.status).toBe("offline"); // retried, not treated as lost access

    const signedOut = setup([{ ok: false, status: 401 }]);
    signedOut.conn.start();
    await tick();
    expect(signedOut.conn.current.status).toBe("signed_out");
  });

  it("re-authorizes quickly when access changes", async () => {
    const { conn, sockets, timers } = setup([okTicket("a"), okTicket("b")]);
    conn.start();
    await tick();
    sockets[0]!.open();
    sockets[0]!.close(CLOSE.ACCESS_CHANGED);
    expect(timers.at(-1)!.ms).toBeLessThan(1000);
  });

  it("retries when the ticket endpoint is unreachable", async () => {
    const { conn, timers } = setup([{ ok: false, status: 503 }]);
    conn.start();
    await tick();
    expect(conn.current.status).toBe("offline");
    expect(timers).toHaveLength(1);
  });

  it("passes server events to listeners and records notices", async () => {
    const { conn, sockets } = setup([okTicket("a")]);
    const seen: string[] = [];
    conn.onEvent((e) => seen.push(e.type));
    conn.start();
    await tick();
    sockets[0]!.open();
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_EVENT);
    encoding.writeVarString(encoder, JSON.stringify({ type: "notice", code: "read_only" }));
    sockets[0]!.serverSends(encoding.toUint8Array(encoder));
    expect(seen).toEqual(["notice"]);
    expect(conn.current.notice).toBe("read_only");
  });
});

describe('lifecycle', () => {
  it('can stop and start again without opening two sockets', async () => {
    const { conn, sockets } = setup([okTicket('a'), okTicket('b'), okTicket('c')]);
    conn.start();
    conn.stop();
    conn.start();
    await tick();
    await tick();
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toContain('b'.repeat(64));
  });
});

/** The limits of realtime/src/config.ts, applied to what a FakeSocket was sent. */
class FakeServer {
  readonly doc = new Y.Doc();
  private read = 0;
  private bytes = 1024 * 1024;
  private at = 0;
  largest = 0;
  constructor(
    private readonly clock: { now: number },
    private readonly frameLimit = 512 * 1024,
  ) {}

  handshake(socket: FakeSocket) {
    this.read = 0;
    this.bytes = 1024 * 1024;
    this.at = this.clock.now;
    socket.open();
    this.askFor(socket);
  }

  askFor(socket: FakeSocket) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeSyncStep1(encoder, this.doc);
    socket.serverSends(encoding.toUint8Array(encoder));
  }

  notice(socket: FakeSocket, code: string) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_EVENT);
    encoding.writeVarString(encoder, JSON.stringify({ type: "notice", code }));
    socket.serverSends(encoding.toUint8Array(encoder));
  }

  /** Reads everything new; closes the socket the way `ws` does on a frame that is too large. */
  receive(socket: FakeSocket) {
    this.bytes = Math.min(1024 * 1024, this.bytes + ((this.clock.now - this.at) / 1000) * 256 * 1024);
    this.at = this.clock.now;
    for (; this.read < socket.sent.length; this.read++) {
      const frame = socket.sent[this.read]!;
      this.largest = Math.max(this.largest, frame.byteLength);
      if (frame.byteLength > this.frameLimit) return socket.close(1009);
      this.bytes -= frame.byteLength;
      expect(this.bytes).toBeGreaterThanOrEqual(0); // over the rate limit
      const decoder = decoding.createDecoder(frame);
      if (decoding.readVarUint(decoder) !== MSG_SYNC) continue;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.readSyncMessage(decoder, encoder, this.doc, "client");
      if (encoding.length(encoder) > 1) socket.serverSends(encoding.toUint8Array(encoder));
    }
  }
}

describe("large batches of offline edits", () => {
  const key = (i: number) => `k${String(i).padStart(3, "0")}`;
  const write = (doc: Y.Doc, from: number, to: number) => {
    for (let i = from; i < to; i++) doc.getMap("cards").set(key(i), "x".repeat(20_000));
  };
  type Setup = ReturnType<typeof setup>;
  /** Lets time pass until nothing is scheduled any more. */
  const drain = ({ timers, clock, sockets }: Setup, server: FakeServer) => {
    server.receive(sockets.at(-1)!);
    for (let i = 0; timers.length > 0; i++) {
      expect(i).toBeLessThan(500);
      const next = timers.shift()!;
      clock.now += next.ms;
      next.fn();
      server.receive(sockets.at(-1)!);
    }
  };

  it("arrive in full, within the frame and rate limits, and say they are on their way", async () => {
    const t = setup([okTicket("a")]);
    const server = new FakeServer(t.clock);
    write(t.doc, 0, 150); // about 3 MB
    t.conn.start();
    await tick();
    server.handshake(t.sockets[0]!);
    server.receive(t.sockets[0]!);
    expect(t.conn.current).toMatchObject({ status: "live", unsent: "sending" });

    write(t.doc, 150, 152); // edited while the rest is being sent
    drain(t, server);
    expect(server.doc.getMap("cards").size).toBe(152);
    expect(server.largest).toBeLessThan(200 * 1024);
    expect(t.conn.current).toMatchObject({ status: "live", unsent: null });
    expect(t.sockets).toHaveLength(1);

    // Afterwards edits go out at once again.
    t.doc.getMap("cards").set("after", 1);
    server.receive(t.sockets[0]!);
    expect(server.doc.getMap("cards").get("after")).toBe(1);
  });

  it("are paced as well when they are made in one go while connected", async () => {
    const t = setup([okTicket("a")]);
    const server = new FakeServer(t.clock);
    t.conn.start();
    await tick();
    server.handshake(t.sockets[0]!);
    server.receive(t.sockets[0]!);
    write(t.doc, 0, 150); // 150 separate edits of 20 KB
    expect(t.conn.current.unsent).toBe("sending");
    drain(t, server);
    expect(server.doc.getMap("cards").size).toBe(150);
    expect(t.conn.current.unsent).toBeNull();
  });

  it("carry on where they stopped when the connection drops", async () => {
    const t = setup([okTicket("a"), okTicket("b")]);
    const server = new FakeServer(t.clock);
    write(t.doc, 0, 100);
    t.conn.start();
    await tick();
    server.handshake(t.sockets[0]!);
    server.receive(t.sockets[0]!);
    const arrived = server.doc.getMap("cards").size;
    expect(arrived).toBeGreaterThan(10);

    t.timers.length = 0;
    t.sockets[0]!.close(1006);
    t.timers.shift()!.fn();
    await tick();
    server.handshake(t.sockets[1]!);
    drain(t, server);
    expect(server.doc.getMap("cards").size).toBe(100);
    const resent = t.sockets[1]!.sent.reduce((sum, frame) => sum + frame.byteLength, 0);
    expect(resent).toBeLessThan((100 - arrived + 7) * 20_100);
  });

  it("wait while the network is still busy with earlier parts", async () => {
    const t = setup([okTicket("a")]);
    write(t.doc, 0, 100);
    t.conn.start();
    await tick();
    const socket = t.sockets[0]! as FakeSocket & { bufferedAmount?: number };
    socket.bufferedAmount = 1e6;
    new FakeServer(t.clock).handshake(socket);
    expect(socket.sent).toHaveLength(2); // only our own step 1 and presence
    expect(t.timers).toHaveLength(1);
  });

  it("stop being sent, with a clear state, when the server refuses the frames whatever their size", async () => {
    const t = setup([okTicket("a"), okTicket("b"), okTicket("c"), okTicket("d")]);
    const server = new FakeServer(t.clock, 1000);
    write(t.doc, 0, 40);
    t.conn.start();
    for (let i = 0; i < 3; i++) {
      await tick();
      server.handshake(t.sockets[i]!);
      server.receive(t.sockets[i]!);
      expect(t.conn.current.status).toBe("offline");
      t.timers.pop()!.fn();
    }
    await tick();
    server.handshake(t.sockets[3]!);
    server.receive(t.sockets[3]!);
    // Connected and receiving, but nothing more goes out and nothing reconnects.
    expect(t.conn.current).toMatchObject({ status: "live", unsent: "too_large" });
    t.doc.getMap("cards").set("later", 1);
    expect(t.sockets[3]!.sent).toHaveLength(2); // step 1 and presence
  });

  it("report content that is too large for any frame instead of sending it", async () => {
    const t = setup([okTicket("a")]);
    const server = new FakeServer(t.clock);
    t.conn.start();
    await tick();
    server.handshake(t.sockets[0]!);
    server.receive(t.sockets[0]!);
    t.doc.getText("huge").insert(0, "x".repeat(600 * 1024));
    server.receive(t.sockets[0]!);
    expect(t.conn.current).toMatchObject({ status: "live", unsent: "too_large" });
    expect(server.largest).toBeLessThan(1024);
  });

  it("are kept back on a full board, except deletions, until the server asks again", async () => {
    const t = setup([okTicket("a")]);
    const server = new FakeServer(t.clock);
    t.conn.start();
    await tick();
    const socket = t.sockets[0]!;
    server.handshake(socket);
    t.doc.getText("notes").insert(0, "long text");
    server.receive(socket);

    server.notice(socket, "doc_too_large");
    expect(t.conn.current.unsent).toBe("full");
    t.doc.getMap("cards").set("waiting", 1);
    t.doc.getText("notes").delete(0, 5);
    server.receive(socket);
    expect(server.doc.getMap("cards").size).toBe(0);
    expect(server.doc.getText("notes").toString()).toBe("text");

    server.askFor(socket);
    server.receive(socket);
    expect(server.doc.getMap("cards").get("waiting")).toBe(1);
    expect(t.conn.current).toMatchObject({ status: "live", unsent: null, notice: null });
  });
});
