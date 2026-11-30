import { describe, expect, it } from "vitest";
import { databaseUrlFromEnv, loadConfig, searchPathFromEnv } from "../src/config.js";
import { sessionOptions } from "../src/db.js";

describe("config", () => {
  it("uses DATABASE_URL as given (Render hands out one URL)", () => {
    expect(databaseUrlFromEnv({ DATABASE_URL: "postgres://u:p@db.example:5432/shared" })).toBe("postgres://u:p@db.example:5432/shared");
  });

  it("puts every connection in Boardsync's own schema on a shared database", () => {
    const config = loadConfig({ ALLOWED_ORIGINS: "http://a.test", DB_SEARCH_PATH: "boardsync", DB_POOL_MAX: "4" });
    expect(config.dbSearchPath).toBe("boardsync");
    expect(config.dbPoolMax).toBe(4);
    expect(sessionOptions(config.dbSearchPath)).toBe("-c timezone=UTC -c search_path=boardsync");
    expect(sessionOptions(null)).toBe("-c timezone=UTC");
  });

  it("refuses schema names that could smuggle other settings into the connection", () => {
    expect(() => searchPathFromEnv("boardsync -c statement_timeout=0")).toThrow();
    expect(() => searchPathFromEnv('"Boardsync"')).toThrow();
    expect(searchPathFromEnv(" boardsync , public ")).toBe("boardsync,public");
    expect(searchPathFromEnv(undefined)).toBeNull();
  });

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
