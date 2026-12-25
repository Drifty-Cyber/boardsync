import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { schemaName } from "./connection.mjs";

const DIR = new URL("./migrations/", import.meta.url);

/** @param {string} file */
const read = (file) => readFileSync(new URL(file, DIR), "utf8").replaceAll("\r\n", "\n");

/**
 * Applies pending migrations, in file order, inside one transaction, then
 * locks the schema down. Safe to run on every deploy and from two places at
 * once: a transaction-scoped advisory lock makes the second one wait, and it
 * also works through a transaction-mode pooler. Nothing is ever dropped.
 *
 * @param {{ query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }> }} client one connection, not a pool
 * @param {string} schema
 * @returns {Promise<string[]>} names of the migrations applied now
 */
export async function migrate(client, schema) {
  const s = schemaName(schema);
  const { rows: encoding } = await client.query("SHOW server_encoding");
  if (encoding[0].server_encoding !== "UTF8") throw new Error("The database must use UTF8 encoding, or emoji and many languages cannot be stored.");
  const applied = [];
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`boardsync-migrate:${s}`]);
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${s}"`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS "${s}".schema_migrations (
         name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    const done = new Map((await client.query(`SELECT name, checksum FROM "${s}".schema_migrations`)).rows.map((r) => [r.name, r.checksum]));

    for (const file of readdirSync(DIR).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort()) {
      const sql = read(file);
      const checksum = createHash("sha256").update(sql).digest("hex");
      if (done.has(file)) {
        if (done.get(file) !== checksum) throw new Error(`${file} was edited after it was applied. Add a new migration instead.`);
        continue;
      }
      await client.query(sql.replaceAll("__SCHEMA__", `"${s}"`));
      await client.query(`INSERT INTO "${s}".schema_migrations (name, checksum) VALUES ($1, $2)`, [file, checksum]);
      applied.push(file);
    }
    await lockdown(client, s);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
  return applied;
}

/**
 * Keeps Supabase's Data API roles out, whatever the dashboard's defaults are:
 * no privileges for them or PUBLIC, and row level security with no policies on
 * every table. The app connects as the owner, which RLS does not apply to.
 * Runs after every migration, so new tables are covered automatically.
 *
 * @param {{ query: (text: string) => Promise<unknown> }} client
 * @param {string} s
 */
export async function lockdown(client, s) {
  await client.query(`
    DO $lockdown$
    DECLARE r record; grantee text;
    BEGIN
      FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = '${s}' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity LOOP
        EXECUTE format('ALTER TABLE "${s}".%I ENABLE ROW LEVEL SECURITY', r.relname);
      END LOOP;
      FOR grantee IN SELECT 'PUBLIC' UNION ALL
          SELECT quote_ident(rolname) FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role') LOOP
        EXECUTE 'REVOKE ALL ON SCHEMA "${s}" FROM ' || grantee;
        EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA "${s}" FROM ' || grantee;
        EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA "${s}" FROM ' || grantee;
        EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA "${s}" FROM ' || grantee;
        EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA "${s}" REVOKE ALL ON TABLES FROM ' || grantee;
        EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA "${s}" REVOKE ALL ON SEQUENCES FROM ' || grantee;
        EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA "${s}" REVOKE ALL ON FUNCTIONS FROM ' || grantee;
      END LOOP;
    END
    $lockdown$`);
}

/**
 * Schedules the hourly clean-up with pg_cron where the server offers it. cron.schedule replaces a job of the same name.
 *
 * @param {{ query: (text: string, values?: unknown[]) => Promise<{ rows: any[] }> }} client
 * @param {string} schema
 * @returns {Promise<{ scheduled: boolean, reason?: string }>} never throws: the tables are ready
 *   by now, so a server that lists pg_cron but refuses to let us use it must not fail a deploy
 */
export async function scheduleCleanup(client, schema) {
  const s = schemaName(schema);
  try {
    const available = await client.query("SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron'");
    if (available.rows.length === 0) return { scheduled: false, reason: "pg_cron is not available here" };
    await client.query("CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog");
    await client.query("SELECT cron.schedule($1, '7 * * * *', $2)", [`${s}-prune`, `SELECT "${s}".prune_expired()`]);
    return { scheduled: true };
  } catch (error) {
    return { scheduled: false, reason: `pg_cron refused: ${error instanceof Error ? error.message : "unknown error"}` };
  }
}
