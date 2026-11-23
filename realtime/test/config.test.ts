import { describe, expect, it } from "vitest";
import { databaseUrlFromEnv, loadConfig } from "../src/config.js";

describe("config", () => {
  it("builds a database URL from Laravel style variables", () => {
    expect(databaseUrlFromEnv({ DB_USERNAME: "pg", DB_PASSWORD: "p@ss", DB_DATABASE: "bs" })).toBe(
      "postgres://pg:p%40ss@127.0.0.1:5432/bs",
    );
  });

  it("rejects origins with paths so the allowlist cannot be widened by accident", () => {
    expect(() => loadConfig({ ALLOWED_ORIGINS: "http://localhost:3000/app" })).toThrow();
  });

  it("parses an origin allowlist", () => {
    expect(loadConfig({ ALLOWED_ORIGINS: "http://a.test, https://b.test" }).allowedOrigins).toEqual([
      "http://a.test",
      "https://b.test",
    ]);
  });
});
