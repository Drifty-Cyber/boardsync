import { createHash } from "node:crypto";
import pg from "pg";
import type { ActivityPayload } from "./protocol.js";
import type { CardView, ListView } from "./board-schema.js";

export type TicketClaims = { userId: number; userName: string; role: "admin" | "editor" | "viewer" };

/**
 * Session settings for every connection: UTC (see Database.connect) and, on a
 * shared database, Boardsync's own schema. The schema list is validated by
 * loadConfig, so it is safe to place in the startup options.
 */
export function sessionOptions(searchPath: string | null): string {
  return searchPath ? `-c timezone=UTC -c search_path=${searchPath}` : "-c timezone=UTC";
}

/**
 * Every query the real-time server runs lives here, so the surface it has on
 * the shared database (ADR 0002) is easy to review.
 */
export class Database {
  constructor(readonly pool: pg.Pool) {}

  /**
   * Columns are `timestamp without time zone` written as UTC by Laravel, so
   * every session must run in UTC or `now()` comparisons (ticket expiry) shift
   * by the server's offset.
   */
  static connect(url: string, max = 10, searchPath: string | null = null): Database {
    return new Database(new pg.Pool({ connectionString: url, max, options: sessionOptions(searchPath) }));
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
      `UPDATE realtime_tickets SET used_at = now()
       WHERE token_hash = $1 AND board_id = $2 AND used_at IS NULL AND expires_at > now()
       RETURNING user_id, user_name, role`,
      [hash, boardId],
    );
    const row = result.rows[0];
    if (!row || !["admin", "editor", "viewer"].includes(row.role)) return null;
    return { userId: Number(row.user_id), userName: row.user_name, role: row.role as TicketClaims["role"] };
  }

  async boardExists(boardId: string): Promise<boolean> {
    const result = await this.pool.query("SELECT 1 FROM boards WHERE id = $1", [boardId]);
    return (result.rowCount ?? 0) > 0;
  }

  async loadDocument(boardId: string): Promise<{ snapshot: Uint8Array | null; updates: Uint8Array[]; logCount: number }> {
    const snapshot = await this.pool.query<{ state: Buffer }>("SELECT state FROM board_docs WHERE board_id = $1", [boardId]);
    const updates = await this.pool.query<{ update: Buffer }>(
      'SELECT "update" FROM board_doc_updates WHERE board_id = $1 ORDER BY id',
      [boardId],
    );
    return {
      snapshot: snapshot.rows[0] ? new Uint8Array(snapshot.rows[0].state) : null,
      updates: updates.rows.map((row) => new Uint8Array(row.update)),
      logCount: updates.rowCount ?? 0,
    };
  }

  async appendUpdate(boardId: string, update: Uint8Array): Promise<void> {
    await this.pool.query('INSERT INTO board_doc_updates (board_id, "update") VALUES ($1, $2)', [boardId, Buffer.from(update)]);
  }

  /**
   * Replaces the log with one compacted state in a single transaction, keeps a
   * point-in-time copy, and prunes old copies. Rows appended after `state` was
   * encoded survive, because only ids up to the current maximum are deleted and
   * the state already contains everything in them.
   */
  async compact(boardId: string, state: Uint8Array, reason: string, keepSnapshots: number): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const max = await client.query<{ max: string | null }>(
        "SELECT max(id) AS max FROM board_doc_updates WHERE board_id = $1",
        [boardId],
      );
      const lastId = max.rows[0]?.max ?? "0";
      await client.query(
        `INSERT INTO board_docs (board_id, state, last_update_id, compacted_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (board_id) DO UPDATE SET state = EXCLUDED.state, last_update_id = EXCLUDED.last_update_id, compacted_at = now()`,
        [boardId, Buffer.from(state), lastId],
      );
      await client.query("DELETE FROM board_doc_updates WHERE board_id = $1 AND id <= $2", [boardId, lastId]);
      await client.query("INSERT INTO board_doc_snapshots (board_id, state, reason) VALUES ($1, $2, $3)", [
        boardId,
        Buffer.from(state),
        reason,
      ]);
      await client.query(
        `DELETE FROM board_doc_snapshots WHERE board_id = $1 AND id NOT IN (
           SELECT id FROM board_doc_snapshots WHERE board_id = $1 ORDER BY id DESC LIMIT $2)`,
        [boardId, keepSnapshots],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Mirrors the document into SQL for the API. `ON CONFLICT ... WHERE` stops a
   * malicious editor from hijacking another board's row by reusing its id.
   */
  async project(boardId: string, lists: ListView[], cards: CardView[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM board_lists WHERE board_id = $1 AND NOT (id = ANY($2::uuid[]))", [
        boardId,
        lists.map((l) => l.id),
      ]);
      await client.query("DELETE FROM board_cards WHERE board_id = $1 AND NOT (id = ANY($2::uuid[]))", [
        boardId,
        cards.map((c) => c.id),
      ]);
      if (lists.length > 0) {
        await client.query(
          `INSERT INTO board_lists (id, board_id, title, position, archived, updated_at)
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
          `INSERT INTO board_cards (id, board_id, list_id, title, position, archived, updated_at)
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
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async insertActivity(
    boardId: string,
    userId: number,
    type: string,
    subjectId: string | null,
    data: Record<string, unknown>,
  ): Promise<number> {
    const result = await this.pool.query<{ id: string }>(
      "INSERT INTO activities (board_id, user_id, type, subject_id, data) VALUES ($1, $2, $3, $4, $5) RETURNING id",
      [boardId, userId, type, subjectId, JSON.stringify(data)],
    );
    return Number(result.rows[0]!.id);
  }

  async updateActivityData(id: number, data: Record<string, unknown>): Promise<void> {
    await this.pool.query("UPDATE activities SET data = $2 WHERE id = $1", [id, JSON.stringify(data)]);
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
       FROM activities a LEFT JOIN users u ON u.id = a.user_id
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
