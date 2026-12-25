import WebSocket from "ws";
import * as Y from "yjs";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { readBoard } from "../../src/board-schema.js";
import { MSG_AWARENESS, MSG_EVENT, MSG_SYNC, type ServerEvent } from "../../src/protocol.js";

export const ORIGIN = "http://localhost:3000";

/**
 * A minimal Yjs client speaking the server's protocol, like the web app's
 * provider. The document outlives connections, so tests can edit offline and
 * reconnect with a new ticket.
 */
export class TestClient {
  readonly doc: Y.Doc;
  readonly awareness: awarenessProtocol.Awareness;
  readonly events: ServerEvent[] = [];
  ws: WebSocket | null = null;
  closeCode: number | null = null;
  synced = false;

  constructor(doc = new Y.Doc()) {
    this.doc = doc;
    this.awareness = new awarenessProtocol.Awareness(doc);
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeUpdate(encoder, update);
      this.send(encoding.toUint8Array(encoder));
    });
    this.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      if (origin === this) return;
      const changed = [...added, ...updated, ...removed];
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_AWARENESS);
      encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
      this.send(encoding.toUint8Array(encoder));
    });
  }

  /** Resolves once the socket is open; rejects with the HTTP status if the upgrade is refused. */
  connect(url: string, boardId: string, ticket: string, origin: string | null = ORIGIN): Promise<void> {
    this.closeCode = null;
    this.synced = false;
    const headers: Record<string, string> = {};
    if (origin) headers.Origin = origin;
    const ws = new WebSocket(`${url}/boards/${boardId}?ticket=${ticket}`, { headers });
    ws.binaryType = "nodebuffer";
    this.ws = ws;

    ws.on("message", (data: Buffer) => this.receive(new Uint8Array(data)));
    ws.on("close", (code) => {
      this.closeCode = code;
      this.synced = false;
    });

    return new Promise((resolve, reject) => {
      ws.once("open", () => {
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, MSG_SYNC);
        syncProtocol.writeSyncStep1(encoder, this.doc);
        ws.send(encoding.toUint8Array(encoder));
        if (this.awareness.getLocalState() !== null) {
          const aw = encoding.createEncoder();
          encoding.writeVarUint(aw, MSG_AWARENESS);
          encoding.writeVarUint8Array(aw, awarenessProtocol.encodeAwarenessUpdate(this.awareness, [this.doc.clientID]));
          ws.send(encoding.toUint8Array(aw));
        }
        resolve();
      });
      ws.once("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
      ws.once("error", (error) => reject(error));
    });
  }

  /** Sends an update as it is, whatever this client's own document holds. */
  sendUpdate(update: Uint8Array): void {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.send(encoding.toUint8Array(encoder));
  }

  send(message: Uint8Array): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(message);
  }

  private receive(message: Uint8Array): void {
    const decoder = decoding.createDecoder(message);
    const type = decoding.readVarUint(decoder);
    if (type === MSG_SYNC) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      const sub = syncProtocol.readSyncMessage(decoder, encoder, this.doc, this);
      if (sub === syncProtocol.messageYjsSyncStep2) this.synced = true;
      if (encoding.length(encoder) > 1) this.send(encoding.toUint8Array(encoder));
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(this.awareness, decoding.readVarUint8Array(decoder), this);
    } else if (type === MSG_EVENT) {
      this.events.push(JSON.parse(decoding.readVarString(decoder)) as ServerEvent);
    }
  }

  disconnect(): Promise<void> {
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise((resolve) => {
      ws.once("close", () => resolve());
      ws.close();
    });
  }

  waitForClose(timeoutMs = 3000): Promise<number> {
    return waitFor(() => this.closeCode, timeoutMs, "socket close");
  }

  destroy(): void {
    this.ws?.terminate();
    this.awareness.destroy();
    this.doc.destroy();
  }
}

export async function waitFor<T>(check: () => T | null | undefined | false, timeoutMs = 3000, what = "condition"): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = check();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Same encoded state means same document; the strongest convergence check. */
export function sameState(a: Y.Doc, b: Y.Doc): boolean {
  const sv = (d: Y.Doc) => JSON.stringify([...Y.decodeStateVector(Y.encodeStateVector(d)).entries()].sort((x, y) => x[0] - y[0]));
  return sv(a) === sv(b) && JSON.stringify(readBoard(a)) === JSON.stringify(readBoard(b));
}

export async function waitForAsync<T>(check: () => Promise<T | null | undefined | false>, timeoutMs = 3000, what = "condition"): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value !== null && value !== undefined && value !== false) return value;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
