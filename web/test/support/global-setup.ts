import pg from "pg";
import { migrate } from "../../db/migrate.mjs";
import { TEST_DATABASE_URL, TEST_SCHEMA } from "./database";

export default async function setup(): Promise<void> {
  const client = new pg.Client(TEST_DATABASE_URL);
  await client.connect();
  try {
    await client.query(`DROP SCHEMA IF EXISTS "${TEST_SCHEMA}" CASCADE`);
    await migrate(client, TEST_SCHEMA);
  } finally {
    await client.end();
  }
}
