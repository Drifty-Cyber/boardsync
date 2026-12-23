import pg from "pg";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/boardsync_next_test";
export const TEST_SCHEMA = "boardsync_rt_test";

/** The tests drop a schema and truncate tables, so only a database named for testing will do. */
export function assertTestDatabase(): void {
  const { database } = new pg.Client({ connectionString: TEST_DATABASE_URL });
  if (!database?.endsWith("_test")) throw new Error("TEST_DATABASE_URL must name a database ending in _test.");
}
