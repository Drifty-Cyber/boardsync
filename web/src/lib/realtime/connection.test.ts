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
  });
  return { doc, awareness, conn, sockets, timers };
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
