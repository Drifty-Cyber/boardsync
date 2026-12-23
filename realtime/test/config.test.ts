import { describe, expect, it } from "vitest";
import { databaseUrlFromEnv, loadConfig } from "../src/config.js";
import { pgOptions } from "../src/pg-options.js";

const PEM = "-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----\n";
const remote = "postgres://u:s3cret@db.example:5432/postgres";

describe("config", () => {
  it("uses DATABASE_URL as given (Render hands out one URL)", () => {
    expect(databaseUrlFromEnv({ DATABASE_URL: "postgres://u:p@db.example:5432/shared" })).toBe("postgres://u:p@db.example:5432/shared");
  });

  it("defaults to the boardsync schema and its channel", () => {
    const config = loadConfig({});
    expect(config.dbSchema).toBe("boardsync");
    expect(config.notifyChannel).toBe("boardsync_events");
  });

  it("derives the channel from DB_SCHEMA, allows public, and lets NOTIFY_CHANNEL override it", () => {
    const config = loadConfig({ DB_SCHEMA: "other_app", DB_POOL_MAX: "4" });
    expect(config.notifyChannel).toBe("other_app_events");
    expect(config.dbPoolMax).toBe(4);
    const laravel = loadConfig({ DB_SCHEMA: "public", NOTIFY_CHANNEL: "boardsync_events" });
    expect(laravel.dbSchema).toBe("public");
    expect(laravel.notifyChannel).toBe("boardsync_events");
  });

  it("refuses schema and channel names that are not plain lowercase identifiers", () => {
    for (const bad of ['a";DROP SCHEMA public;--', "Boardsync", "a,public", "1a", "a".repeat(41)]) {
      expect(() => loadConfig({ DB_SCHEMA: bad })).toThrow("DB_SCHEMA");
      expect(() => loadConfig({ NOTIFY_CHANNEL: bad })).toThrow("NOTIFY_CHANNEL");
    }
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

describe("database connection settings", () => {
  it("leaves TLS off for loopback hosts and verifies it for everything else", () => {
    expect(pgOptions("postgres://u@127.0.0.1:5432/db", {}).ssl).toBe(false);
    expect(pgOptions("postgres://u@localhost/db", {}).ssl).toBe(false);
    expect(pgOptions(remote, {}).ssl).toEqual({ rejectUnauthorized: true });
    expect(pgOptions("postgres://u@localhost/db?host=db.example", {}).ssl).toEqual({ rejectUnauthorized: true });
    expect(loadConfig({ DB_HOST: "db.example" }).connection.ssl).toEqual({ rejectUnauthorized: true });
  });

  it("honours DATABASE_SSL and refuses any other mode", () => {
    expect(pgOptions("postgres://u@localhost/db", { DATABASE_SSL: "verify" }).ssl).toEqual({ rejectUnauthorized: true });
    expect(pgOptions(remote, { DATABASE_SSL: "disable" }).ssl).toBe(false);
    expect(() => pgOptions(remote, { DATABASE_SSL: "no-verify" })).toThrow("DATABASE_SSL");
  });

  it("accepts the CA as PEM, PEM with literal newlines or base64", () => {
    const ca = (value: string) => pgOptions(remote, { DATABASE_SSL_CA: value }).ssl;
    expect(ca(PEM)).toEqual({ rejectUnauthorized: true, ca: PEM.trim() });
    expect(ca(PEM.trim().replaceAll("\n", "\\n"))).toEqual({ rejectUnauthorized: true, ca: PEM.trim() });
    expect(ca(Buffer.from(PEM).toString("base64"))).toEqual({ rejectUnauthorized: true, ca: PEM });
    expect(() => pgOptions(remote, { DATABASE_SSL_CA: "bm90IGEgY2VydA==" })).toThrow("DATABASE_SSL_CA");
  });

  it("strips URL settings that would override the TLS rules or the application name", () => {
    const options = pgOptions(`${remote}?sslmode=no-verify&sslrootcert=x&uselibpqcompat=true&application_name=x`, {});
    expect(options.connectionString).toBe(remote);
    expect(options.application_name).toBe("boardsync-realtime");
  });

  it("refuses the transaction pooler port", () => {
    expect(() => pgOptions("postgres://u@db.example:6543/postgres", {})).toThrow("6543");
    expect(() => pgOptions(`${remote}?port=6543`, {})).toThrow("6543");
    expect(() => loadConfig({ DB_PORT: "6543" })).toThrow("session pooler");
  });

  it("never puts the URL in an error", () => {
    for (const url of ["postgres://u:s3cret@[bad", "mysql://u:s3cret@db.example/x", "postgres://u:s3cret@db.example:6543/x"]) {
      let message = "";
      try {
        pgOptions(url, {});
      } catch (error) {
        message = String(error);
      }
      expect(message).not.toBe("");
      expect(message).not.toContain("s3cret");
    }
  });
});
