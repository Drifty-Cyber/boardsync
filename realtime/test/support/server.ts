import { defaultLimits, loadConfig, type Config, type Limits } from "../../src/config.js";
import type { Database } from "../../src/db.js";
import { RealtimeServer } from "../../src/server.js";
import { ORIGIN } from "./client.js";
import { TEST_DATABASE_URL, TEST_SCHEMA } from "./schema.js";

const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

export function testConfig(overrides: Partial<Config> = {}, limits: Partial<Limits> = {}): Config {
  return {
    ...loadConfig({ ALLOWED_ORIGINS: ORIGIN, DATABASE_URL: TEST_DATABASE_URL, DB_SCHEMA: TEST_SCHEMA }),
    port: 0,
    persistDebounceMs: 20,
    roomIdleMs: 200,
    ...overrides,
    limits: { ...defaultLimits, ...limits },
  };
}

export async function startServer(db: Database, config = testConfig()): Promise<{ server: RealtimeServer; url: string }> {
  const server = new RealtimeServer(config, db, quiet);
  const address = await server.listen(0, "127.0.0.1");
  return { server, url: `ws://127.0.0.1:${address.port}` };
}
