import { afterAll, beforeEach } from "vitest";
import { closePool, pool, t } from "@/server/db";

beforeEach(async () => {
  await pool().query(`TRUNCATE ${t.users}, ${t.rate_limits} RESTART IDENTITY CASCADE`);
});

afterAll(closePool);
