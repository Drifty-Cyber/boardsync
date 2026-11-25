import { defineConfig, devices } from "@playwright/test";
import { E2E } from "./e2e/support";

/**
 * End-to-end tests drive two real browsers against all three services, started
 * here on their own ports with their own database (`boardsync_e2e`, recreated
 * on every run) so they never touch development data.
 *
 * PHP_BINARY overrides the PHP executable (Herd's php84 on Windows by default).
 */
const PHP = process.env.PHP_BINARY ?? (process.platform === "win32" ? "C:/Users/rapha/.config/herd/bin/php84/php.exe" : "php");
const API_PORT = new URL(E2E.apiUrl).port;
const REALTIME_PORT = E2E.realtimePort;
const WEB_PORT = new URL(E2E.webUrl).port;
const DATABASE = "boardsync_e2e";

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
      name: "api",
      // `artisan serve` rebuilds its child's environment from .env, which would point at the
      // development database, so PHP's built-in server is started directly instead.
      command: `"${PHP}" artisan migrate:fresh --force -n && cd public && "${PHP}" -S 127.0.0.1:${API_PORT} ../vendor/laravel/framework/src/Illuminate/Foundation/resources/server.php`,
      cwd: "../api",
      url: `http://127.0.0.1:${API_PORT}/up`,
      env: { DB_DATABASE: DATABASE, APP_ENV: "local" },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      name: "realtime",
      command: "npm run dev",
      cwd: "../realtime",
      port: REALTIME_PORT,
      env: {
        PORT: String(REALTIME_PORT),
        HOST: "127.0.0.1",
        DATABASE_URL: process.env.E2E_DATABASE_URL ?? `postgres://postgres@127.0.0.1:5432/${DATABASE}`,
        ALLOWED_ORIGINS: E2E.webUrl,
      },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      name: "web",
      command: `npm run build && npm run start -- --hostname 127.0.0.1 --port ${WEB_PORT}`,
      url: `${E2E.webUrl}/login`,
      env: {
        BOARDSYNC_API_URL: `http://127.0.0.1:${API_PORT}/api/v1`,
        REALTIME_PUBLIC_URL: `ws://127.0.0.1:${REALTIME_PORT}`,
      },
      reuseExistingServer: false,
      timeout: 300_000,
    },
  ],
});
