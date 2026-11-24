import pg from "pg";
import { parseApiEvent, type RealtimeServer } from "./server.js";

type Logger = Pick<Console, "info" | "warn" | "error">;

export const NOTIFY_CHANNEL = "boardsync_events";

/**
 * Holds one LISTEN connection (ADR 0005). NOTIFY is at-most-once, so after any
 * reconnect every socket is told to re-authorize: a revocation sent while we
 * were away must not leave a socket open.
 */
export class NotifyListener {
  private client: pg.Client | null = null;
  private stopped = false;
  private attempt = 0;
  private connectedOnce = false;

  constructor(
    private readonly url: string,
    private readonly server: RealtimeServer,
    private readonly log: Logger = console,
  ) {}

  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  private async connect(): Promise<void> {
    const client = new pg.Client({ connectionString: this.url });
    client.on("notification", (message) => {
      if (message.channel !== NOTIFY_CHANNEL || !message.payload) return;
      const event = parseApiEvent(message.payload);
      if (!event) {
        this.log.warn("ignored malformed API event");
        return;
      }
      void this.server.handleApiEvent(event).catch((error: unknown) => this.log.error("API event failed", (error as Error).message));
    });
    client.on("error", (error) => {
      this.log.warn("LISTEN connection error", error.message);
      void this.reconnect(client);
    });
    client.on("end", () => void this.reconnect(client));

    try {
      await client.connect();
      await client.query(`LISTEN ${NOTIFY_CHANNEL}`);
    } catch (error) {
      this.log.warn("LISTEN connect failed", (error as Error).message);
      await client.end().catch(() => undefined);
      return this.reconnect(client);
    }

    this.client = client;
    this.attempt = 0;
    if (this.connectedOnce) this.server.reauthorizeAll("revocation feed reconnected");
    this.connectedOnce = true;
  }

  private async reconnect(failed: pg.Client): Promise<void> {
    if (this.stopped || (this.client !== null && this.client !== failed)) return;
    this.client = null;
    const delay = Math.min(30_000, 500 * 2 ** this.attempt++);
    await new Promise((resolve) => setTimeout(resolve, delay).unref());
    if (!this.stopped && this.client === null) await this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
  }
}
