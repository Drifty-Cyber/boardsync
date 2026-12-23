// npm run db:migrate   create or update the schema, and schedule the clean-up where pg_cron exists
// npm run db:prune     run the clean-up once (for hosts without pg_cron)
import pg from "pg";
import { connectionConfig, schemaName } from "./connection.mjs";
import { migrate, scheduleCleanup } from "./migrate.mjs";

const command = process.argv[2];
const schema = schemaName(process.env.DB_SCHEMA);
const client = new pg.Client(connectionConfig(process.env));

try {
  await client.connect();
  if (command === "migrate") {
    const applied = await migrate(client, schema);
    console.info(applied.length ? `Applied to schema ${schema}: ${applied.join(", ")}` : `Schema ${schema} is up to date.`);
    // The tables are ready at this point; a missing cron permission must not fail a deploy.
    try {
      const scheduled = await scheduleCleanup(client, schema);
      console.info(scheduled ? "Hourly clean-up scheduled with pg_cron." : "pg_cron is not available here: run `npm run db:prune` hourly instead.");
    } catch (error) {
      console.warn(`Could not schedule the clean-up with pg_cron (${error.message}). Run \`npm run db:prune\` hourly instead.`);
    }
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
