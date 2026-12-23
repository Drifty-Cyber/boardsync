// Shared by the Next.js server, the migration CLI and the tests, so all of them
// agree on the schema name, the notify channel and TLS. Keep the TLS rules in
// step with realtime/src/pg-options.ts (a separate deployable).

const RESERVED = new Set([
  "public", "information_schema", "auth", "storage", "realtime", "extensions",
  "graphql", "graphql_public", "vault", "cron", "net", "pgbouncer", "pgsodium",
]);

/**
 * The schema everything lives in. Validated because identifiers cannot be bound
 * as query parameters. `public` and Supabase's own schemas are refused: `public`
 * is what Supabase's Data API serves by default.
 *
 * @param {string | undefined} value
 * @returns {string}
 */
export function schemaName(value) {
  const name = (value ?? "").trim() || "boardsync";
  // 40 characters leaves room for the derived channel and cron job names.
  if (!/^[a-z_][a-z0-9_]{0,39}$/.test(name)) throw new Error("DB_SCHEMA must be a plain lowercase name of at most 40 characters.");
  if (RESERVED.has(name) || name.startsWith("pg_") || name.startsWith("supabase")) {
    throw new Error(`DB_SCHEMA must not be "${name}": pick a schema of its own for Boardsync.`);
  }
  return name;
}

/**
 * NOTIFY channels are shared by the whole database, so the channel carries the schema's name.
 *
 * @param {string} schema
 */
export function notifyChannel(schema) {
  return `${schema}_events`;
}

/**
 * node-postgres settings from the environment. TLS is always verified for
 * remote hosts; there is no "encrypt but do not verify" option on purpose.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {{ connectionString: string, ssl: false | { rejectUnauthorized: true, ca?: string }, application_name: string }}
 */
export function connectionConfig(env) {
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not set.");
  let url;
  try {
    url = new URL(env.DATABASE_URL);
  } catch {
    // Never echo the value: it carries the password.
    throw new Error("DATABASE_URL is not a valid URL. Percent-encode special characters in the password.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") throw new Error("DATABASE_URL must start with postgres:// or postgresql://.");

  // pg would dial these instead of the address checked below, which decides whether TLS is needed.
  for (const key of ["host", "port"]) if (url.searchParams.has(key)) throw new Error(`Put the ${key} in the main part of DATABASE_URL, not after the "?".`);

  // pg lets ssl settings in the URL override the ssl object, which could switch verification off.
  for (const key of [...url.searchParams.keys()]) if (key.startsWith("ssl") || key === "uselibpqcompat") url.searchParams.delete(key);

  return { connectionString: url.toString(), ssl: tls(env, url.hostname), application_name: "boardsync-web" };
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} host
 * @returns {false | { rejectUnauthorized: true, ca?: string }}
 */
function tls(env, host) {
  const mode = env.DATABASE_SSL ?? "";
  if (!["", "verify", "disable"].includes(mode)) throw new Error('DATABASE_SSL must be "verify", "disable" or empty.');
  const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host);
  if (mode === "disable" || (mode === "" && loopback)) return false;
  const ca = pem(env.DATABASE_SSL_CA);
  return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
}

/**
 * Accepts the certificate as PEM text (also with literal \n) or as base64 of the PEM file.
 *
 * @param {string | undefined} value
 */
function pem(value) {
  const raw = (value ?? "").trim();
  if (!raw) return undefined;
  const text = raw.includes("-----BEGIN") ? raw.replaceAll("\\n", "\n") : Buffer.from(raw, "base64").toString("utf8");
  if (!text.includes("-----BEGIN CERTIFICATE-----")) throw new Error("DATABASE_SSL_CA must be a PEM certificate, or that file base64 encoded.");
  return text;
}
