import pg from "pg";
import { migrate } from "../../../web/db/migrate.mjs";
import { assertTestDatabase, TEST_DATABASE_URL, TEST_SCHEMA } from "./schema.js";

/** Builds the test schema from the web app's migrations, the same way a deploy does. */
export default async function setup(): Promise<void> {
  assertTestDatabase();
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${TEST_SCHEMA}" CASCADE`);
    await migrate(client, TEST_SCHEMA);
  } finally {
    await client.end();
  }
}
