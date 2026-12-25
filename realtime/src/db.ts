import { createHash } from "node:crypto";
import pg from "pg";
import { identifier } from "./config.js";
import type { PgOptions } from "./pg-options.js";
import type { ActivityPayload } from "./protocol.js";
import type { CardView, ListView } from "./board-schema.js";

export type TicketClaims = { userId: number; userName: string; role: "admin" | "editor" | "viewer" };

const TABLES = [
  "users",
  "boards",
  "realtime_tickets",
  "board_docs",
  "board_doc_updates",
  "board_doc_snapshots",
  "board_lists",
  "board_cards",
  "activities",
] as const;

/**
 * Every query the real-time server runs lives here, so the surface it has on
 * the shared database (ADR 0002) is easy to review.
 */
export class Database {
  /** Schema-qualified names: a shared pooler cannot be relied on to keep search_path. */
  private readonly t: Record<(typeof TABLES)[number], string>;

  constructor(
    readonly pool: pg.Pool,
    schema: string,
  ) {
    const quoted = `"${identifier(schema, "DB_SCHEMA", "boardsync")}"`;
    this.t = Object.fromEntries(TABLES.map((name) => [name, `${quoted}.${name}`])) as typeof this.t;
    // An idle connection dropped by the server must not crash the process.
    pool.on("error", (error) => console.error("idle database connection failed:", error.message));
  }

  static connect(options: PgOptions, schema: string, max = 3): Database {
    const pool = new pg.Pool({
      ...options,
      max,
      // A database that is switched off may never answer nor close the connection.
      // Without limits, one such query would block its board for good.
      connectionTimeoutMillis: 10_000,
      query_timeout: 15_000,
      idleTimeoutMillis: 5_000,
      keepAlive: true,
      // The Laravel tables are `timestamp without time zone` holding UTC, so every
      // session must run in UTC or `now()` comparisons (ticket expiry) shift.
      onConnect: async (client) => {
        await client.query("SET timezone = 'UTC'");
      },
    });
    return new Database(pool, schema);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  /**
   * Consumes a ticket atomically: the first caller wins, everyone else (replay,
   * race, wrong board, expired) gets null. Only the SHA-256 hash is stored.
   */
  async consumeTicket(ticket: string, boardId: string): Promise<TicketClaims | null> {
    const hash = createHash("sha256").update(ticket).digest("hex");
    const result = await this.pool.query<{ user_id: string; user_name: string; role: string }>(
      `UPDATE ${this.t.realtime_tickets} SET used_at = now()
       WHERE token_hash = $1 AND board_id = $2 AND used_at IS NULL AND expires_at > now()
       RETURNING user_id, user_name, role`,
      [hash, boardId],
    );
    const row = result.rows[0];
    if (!row || !["admin", "editor", "viewer"].includes(row.role)) return null;
    return { userId: Number(row.user_id), userName: row.user_name, role: row.role as TicketClaims["role"] };
  }

  async boardExists(boardId: string): Promise<boolean> {
    const result = await this.pool.query(`SELECT 1 FROM ${this.t.boards} WHERE id = $1`, [boardId]);
    return (result.rowCount ?? 0) > 0;
  }

  /**
   * One statement, so both parts come from the same moment. With two, another
   * process (the old one during a deploy) could compact in between: this would
   * miss both the new snapshot and the log rows folded into it.
   */
  async loadDocument(boardId: string): Promise<{ snapshot: Uint8Array | null; updates: Uint8Array[]; logCount: number }> {
    const { rows } = await this.pool.query<{ data: Buffer; is_snapshot: boolean }>(
      `SELECT state AS data, true AS is_snapshot, 0 AS id FROM ${this.t.board_docs} WHERE board_id = $1
       UNION ALL
       SELECT "update", false, id FROM ${this.t.board_doc_updates} WHERE board_id = $1
       ORDER BY is_snapshot DESC, id`,
      [boardId],
    );
    const snapshot = rows.find((row) => row.is_snapshot);
    const updates = rows.filter((row) => !row.is_snapshot).map((row) => new Uint8Array(row.data));
    return { snapshot: snapshot ? new Uint8Array(snapshot.data) : null, updates, logCount: updates.length };
  }

  async appendUpdate(boardId: string, update: Uint8Array): Promise<void> {
    await this.pool.query(`INSERT INTO ${this.t.board_doc_updates} (board_id, "update") VALUES ($1, $2)`, [boardId, Buffer.from(update)]);
  }

  /**
   * Runs `work` in a transaction that first locks the board's row. Deleting a
   * board locks its row and then its lists and cards; writing those first and
   * needing the board afterwards (foreign keys) would deadlock with that.
   */
  private async transaction(boardId: string, work: (client: pg.PoolClient) => Promise<void>): Promise<void> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    // While checked out, the pool does not listen for errors: without this, losing the server would end the process.
    const onError = (error: Error): void => {
      broken = error;
    };
    client.on("error", onError);
    try {
      await client.query("BEGIN");
      await client.query(`SELECT 1 FROM ${this.t.boards} WHERE id = $1 FOR KEY SHARE`, [boardId]);
      await work(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch((e: Error) => {
        broken = e;
      });
      throw error;
    } finally {
      client.off("error", onError);
      // A connection that could not roll back is destroyed, never reused mid-transaction.
      client.release(broken);
    }
  }

  /**
   * Replaces the log with one compacted state in a single transaction, keeps a
   * point-in-time copy, and prunes old copies. Rows appended after `state` was
   * encoded survive, because only ids up to the current maximum are deleted and
   * the state already contains everything in them.
   */
  async compact(boardId: string, state: Uint8Array, reason: string, keepSnapshots: number): Promise<void> {
    await this.transaction(boardId, async (client) => {
      const max = await client.query<{ max: string | null }>(
        `SELECT max(id) AS max FROM ${this.t.board_doc_updates} WHERE board_id = $1`,
        [boardId],
      );
      const lastId = max.rows[0]?.max ?? "0";
      await client.query(
        `INSERT INTO ${this.t.board_docs} (board_id, state, last_update_id, compacted_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (board_id) DO UPDATE SET state = EXCLUDED.state, last_update_id = EXCLUDED.last_update_id, compacted_at = now()`,
        [boardId, Buffer.from(state), lastId],
      );
      await client.query(`DELETE FROM ${this.t.board_doc_updates} WHERE board_id = $1 AND id <= $2`, [boardId, lastId]);
      await client.query(`INSERT INTO ${this.t.board_doc_snapshots} (board_id, state, reason) VALUES ($1, $2, $3)`, [
        boardId,
        Buffer.from(state),
        reason,
      ]);
      await client.query(
        `DELETE FROM ${this.t.board_doc_snapshots} WHERE board_id = $1 AND id NOT IN (
           SELECT id FROM ${this.t.board_doc_snapshots} WHERE board_id = $1 ORDER BY id DESC LIMIT $2)`,
        [boardId, keepSnapshots],
      );
    });
  }

  /**
   * Mirrors the document into SQL for the API. `ON CONFLICT ... WHERE` stops a
   * malicious editor from hijacking another board's row by reusing its id.
   */
  async project(boardId: string, lists: ListView[], cards: CardView[]): Promise<void> {
    await this.transaction(boardId, async (client) => {
      await client.query(`DELETE FROM ${this.t.board_lists} WHERE board_id = $1 AND NOT (id = ANY($2::uuid[]))`, [
        boardId,
        lists.map((l) => l.id),
      ]);
      await client.query(`DELETE FROM ${this.t.board_cards} WHERE board_id = $1 AND NOT (id = ANY($2::uuid[]))`, [
        boardId,
        cards.map((c) => c.id),
      ]);
      if (lists.length > 0) {
        await client.query(
          `INSERT INTO ${this.t.board_lists} AS board_lists (id, board_id, title, position, archived, updated_at)
           SELECT u.id, $1, u.title, u.position, u.archived, now()
           FROM unnest($2::uuid[], $3::text[], $4::text[], $5::boolean[]) AS u(id, title, position, archived)
           ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, position = EXCLUDED.position,
             archived = EXCLUDED.archived, updated_at = now()
           WHERE board_lists.board_id = EXCLUDED.board_id`,
          [boardId, lists.map((l) => l.id), lists.map((l) => l.title.slice(0, 200)), lists.map((l) => l.pos), lists.map((l) => l.archived)],
        );
      }
      if (cards.length > 0) {
        await client.query(
          `INSERT INTO ${this.t.board_cards} AS board_cards (id, board_id, list_id, title, position, archived, updated_at)
           SELECT u.id, $1, u.list_id, u.title, u.position, u.archived, now()
           FROM unnest($2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::boolean[]) AS u(id, list_id, title, position, archived)
           ON CONFLICT (id) DO UPDATE SET list_id = EXCLUDED.list_id, title = EXCLUDED.title,
             position = EXCLUDED.position, archived = EXCLUDED.archived, updated_at = now()
           WHERE board_cards.board_id = EXCLUDED.board_id`,
          [
            boardId,
            cards.map((c) => c.id),
            cards.map((c) => c.listId),
            cards.map((c) => c.title),
            cards.map((c) => c.pos),
            cards.map((c) => c.archived),
          ],
        );
      }
    });
  }

  async insertActivity(
    boardId: string,
    userId: number,
    type: string,
    subjectId: string | null,
    data: Record<string, unknown>,
  ): Promise<number> {
    const result = await this.pool.query<{ id: string }>(
      `INSERT INTO ${this.t.activities} (board_id, user_id, type, subject_id, data) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [boardId, userId, type, subjectId, JSON.stringify(data)],
    );
    return Number(result.rows[0]!.id);
  }

  async updateActivityData(id: number, data: Record<string, unknown>): Promise<void> {
    await this.pool.query(`UPDATE ${this.t.activities} SET data = $2 WHERE id = $1`, [id, JSON.stringify(data)]);
  }

  async findActivity(boardId: string, id: number): Promise<ActivityPayload | null> {
    const result = await this.pool.query<{
      id: string;
      type: string;
      subject_id: string | null;
      data: Record<string, unknown>;
      user_id: string | null;
      user_name: string | null;
      created_at: Date;
    }>(
      `SELECT a.id, a.type, a.subject_id, a.data, a.user_id, u.name AS user_name, a.created_at
       FROM ${this.t.activities} a LEFT JOIN ${this.t.users} u ON u.id = a.user_id
       WHERE a.board_id = $1 AND a.id = $2`,
      [boardId, id],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: Number(row.id),
      type: row.type,
      subject_id: row.subject_id,
      data: row.data,
      user: row.user_id ? { id: Number(row.user_id), name: row.user_name ?? "" } : null,
      created_at: row.created_at.toISOString(),
    };
  }
}

/** The row points at a board that no longer exists, so writing it again can never work. */
export const isBoardGone = (error: unknown): boolean => (error as { code?: string } | null)?.code === "23503";
