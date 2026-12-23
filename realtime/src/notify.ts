import pg from "pg";
import type { PgOptions } from "./pg-options.js";
import { parseApiEvent, type RealtimeServer } from "./server.js";

type Logger = Pick<Console, "info" | "warn" | "error">;

export type ListenerTiming = {
  /** Pause between `SELECT 1` checks of the LISTEN connection. */
  heartbeatMs: number;
  /** Limit for connecting and for each query on that connection. */
  timeoutMs: number;
  /** First reconnect delay; it doubles up to 30 s. */
  retryMs: number;
};

const defaultTiming: ListenerTiming = { heartbeatMs: 30_000, timeoutMs: 10_000, retryMs: 500 };

/**
 * Holds one LISTEN connection (ADR 0005). NOTIFY is at-most-once, so after any
 * reconnect every socket is told to re-authorize: a revocation sent while we
 * were away must not leave a socket open. A connection can also die without any
 * error reaching us, which only the heartbeat notices.
 */
export class NotifyListener {
  private client: pg.Client | null = null;
  private stopped = false;
  private attempt = 0;
  private connectedOnce = false;
  private heartbeat: NodeJS.Timeout | null = null;
  private wake: (() => void) | null = null;
  private readonly timing: ListenerTiming;

  constructor(
    private readonly connection: PgOptions,
    private readonly channel: string,
    private readonly server: RealtimeServer,
    private readonly log: Logger = console,
    timing: Partial<ListenerTiming> = {},
  ) {
    this.timing = { ...defaultTiming, ...timing };
  }

  /** Resolves once LISTEN is active (or stop was called), retrying until then. */
  async start(): Promise<void> {
    this.stopped = false;
    await this.connect();
  }

  private async connect(): Promise<void> {
    while (!this.stopped) {
      const client = new pg.Client({
        ...this.connection,
        keepAlive: true,
        connectionTimeoutMillis: this.timing.timeoutMs,
        query_timeout: this.timing.timeoutMs,
      });
      client.on("notification", (message) => this.receive(message));
      client.on("error", (error) => {
        this.log.warn("LISTEN connection error", error.message);
        this.lost(client);
      });
      client.on("end", () => this.lost(client));

      try {
        await client.connect();
        await client.query(`LISTEN ${client.escapeIdentifier(this.channel)}`);
      } catch (error) {
        this.log.warn("LISTEN connect failed", (error as Error).message);
        void client.end().catch(() => undefined);
        await this.backoff();
        continue;
      }
      if (this.stopped) {
        await client.end().catch(() => undefined);
        return;
      }

      this.client = client;
      this.attempt = 0;
      if (this.connectedOnce) this.server.reauthorizeAll("revocation feed reconnected");
      this.connectedOnce = true;
      this.scheduleHeartbeat(client);
      return;
    }
  }

  private receive(message: pg.Notification): void {
    if (message.channel !== this.channel || !message.payload) return;
    const event = parseApiEvent(message.payload);
    if (!event) {
      this.log.warn("ignored malformed API event");
      return;
    }
    void this.server.handleApiEvent(event).catch((error: unknown) => this.log.error("API event failed", (error as Error).message));
  }

  private scheduleHeartbeat(client: pg.Client): void {
    this.heartbeat = setTimeout(() => {
      client.query("SELECT 1").then(
        () => {
          if (this.client === client) this.scheduleHeartbeat(client);
        },
        (error: unknown) => {
          this.log.warn("LISTEN heartbeat failed", (error as Error).message);
          this.lost(client);
        },
      );
    }, this.timing.heartbeatMs);
    this.heartbeat.unref();
  }

  /** Drops the live connection and replaces it. Failures while connecting are handled by connect itself. */
  private lost(client: pg.Client): void {
    if (this.client !== client) return;
    this.client = null;
    if (this.heartbeat) clearTimeout(this.heartbeat);
    // With a query still waiting, as after a timeout, pg destroys the socket instead of saying goodbye.
    void client.end().catch(() => undefined);
    void this.backoff().then(() => this.connect());
  }

  /** Not unref'ed: during startup this timer may be all that keeps the process alive. */
  private backoff(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    const delay = Math.min(30_000, this.timing.retryMs * 2 ** this.attempt++);
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, delay);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.heartbeat) clearTimeout(this.heartbeat);
    this.wake?.();
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
  }
}
