import { defineConfig, devices } from "@playwright/test";
import { E2E } from "./e2e/support";

/**
 * End-to-end tests drive two real browsers against the web app and the
 * realtime server, started here on their own ports with their own schema
 * (`boardsync_e2e`, rebuilt on every run) so they never touch development data.
 */
const WEB_PORT = new URL(E2E.webUrl).port;
const database = {
  DATABASE_URL: process.env.E2E_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5432/boardsync_next_test",
  DB_SCHEMA: "boardsync_e2e",
};

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: E2E.webUrl,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
    viewport: { width: 1400, height: 900 },
  },
  webServer: [
    {
      name: "realtime",
      command: "npm run dev",
      cwd: "../realtime",
      port: E2E.realtimePort,
      env: { ...database, PORT: String(E2E.realtimePort), HOST: "127.0.0.1", ALLOWED_ORIGINS: E2E.webUrl },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      name: "web",
      command: `node e2e/reset-schema.mjs && npm run build && npm run start -- --hostname 127.0.0.1 --port ${WEB_PORT}`,
      url: `${E2E.webUrl}/login`,
      env: {
        ...database,
        REALTIME_PUBLIC_URL: `ws://127.0.0.1:${E2E.realtimePort}`,
        // Random test passwords; no reason to ask an outside service about them.
        PASSWORD_BREACH_CHECK: "off",
      },
      reuseExistingServer: false,
      timeout: 300_000,
    },
  ],
});
