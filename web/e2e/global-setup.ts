import { mkdirSync, writeFileSync } from "node:fs";
import { ACCOUNTS_FILE, register } from "./support";

/**
 * Registers the test accounts once per run (after the servers are up), so
 * retries and per-file workers never repeat sign-ups against the API's
 * per-IP registration limit. Passwords are random and live only in the
 * gitignored test-results folder and the throwaway e2e database.
 */
export default async function globalSetup(): Promise<void> {
  const accounts = {
    ada: await register("Ada"),
    grace: await register("Grace"),
    owner: await register("Owner"),
    outsider: await register("Outsider"),
  };
  mkdirSync("test-results", { recursive: true });
  writeFileSync(ACCOUNTS_FILE, JSON.stringify(accounts), { mode: 0o600 });
}
