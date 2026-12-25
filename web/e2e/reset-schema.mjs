// Rebuilds the e2e schema before each run. Refuses anything but a test database.
import pg from "pg";
import { connectionConfig, schemaName } from "../db/connection.mjs";
import { migrate } from "../db/migrate.mjs";

const config = connectionConfig(process.env);
const schema = schemaName(process.env.DB_SCHEMA);
if (!new URL(config.connectionString).pathname.endsWith("_test") || schema !== "boardsync_e2e") {
  throw new Error("The e2e reset only runs on schema boardsync_e2e in a database whose name ends in _test.");
}

const client = new pg.Client(config);
await client.connect();
await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
await migrate(client, schema);
await client.end();
