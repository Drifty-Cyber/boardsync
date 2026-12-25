/**
 * Tests drop and rebuild their own schema, so they refuse any database whose
 * name does not end in _test.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/boardsync_next_test";
/** TEST_SCHEMA lets two runs share the database without sharing tables. */
export const TEST_SCHEMA = process.env.TEST_SCHEMA ?? "boardsync_web_test";

if (!new URL(TEST_DATABASE_URL).pathname.endsWith("_test")) throw new Error("TEST_DATABASE_URL must name a database ending in _test.");
if (!TEST_SCHEMA.startsWith("boardsync_web_test")) throw new Error("TEST_SCHEMA must start with boardsync_web_test.");
