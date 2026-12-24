// npm run db:migrate   create or update the schema, and schedule the clean-up where pg_cron exists
// npm run db:prune     run the clean-up once (for hosts without pg_cron)
import pg from "pg";
import { connectionConfig, schemaName } from "./connection.mjs";
import { migrate, scheduleCleanup } from "./migrate.mjs";

const command = process.argv[2];
const schema = schemaName(process.env.DB_SCHEMA);
const client = new pg.Client({ ...connectionConfig(process.env), connectionTimeoutMillis: 15_000 });
// Losing the server mid-command is reported by the query that was running.
client.on("error", () => undefined);

try {
  await client.connect();
  if (command === "migrate") {
    const applied = await migrate(client, schema);
    console.info(applied.length ? `Applied to schema ${schema}: ${applied.join(", ")}` : `Schema ${schema} is up to date.`);
    const { scheduled, reason } = await scheduleCleanup(client, schema);
    console.info(scheduled ? "Hourly clean-up scheduled with pg_cron." : `Clean-up not scheduled (${reason}). Use the hourly workflow or \`npm run db:prune\`.`);
  } else if (command === "prune") {
    await client.query(`SELECT "${schema}".prune_expired()`);
    console.info("Expired tickets, sessions and rate limit counters removed.");
  } else {
    throw new Error("Usage: node db/cli.mjs migrate|prune");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
