import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { TEST_DATABASE_URL, TEST_SCHEMA } from "./test/support/database";

const resolve = {
  alias: {
    "@": fileURLToPath(new URL("./src", import.meta.url)),
    "server-only": fileURLToPath(new URL("./test/support/server-only-stub.ts", import.meta.url)),
  },
};

export default defineConfig({
  test: {
    // The api files share one schema, so files run one at a time.
    fileParallelism: false,
    projects: [
      { resolve, test: { name: "unit", environment: "node", include: ["src/**/*.test.ts"] } },
      {
        resolve,
        test: {
          name: "api",
          environment: "node",
          include: ["test/api/**/*.test.ts"],
          globalSetup: "./test/support/global-setup.ts",
          setupFiles: "./test/support/setup.ts",
          testTimeout: 20_000,
          hookTimeout: 20_000,
          env: { DATABASE_URL: TEST_DATABASE_URL, DB_SCHEMA: TEST_SCHEMA, DB_POOL_MAX: "5", TRUST_PROXY: "1", VERCEL: "", PASSWORD_BREACH_CHECK: "off" },
        },
      },
    ],
  },
});
