// TLS rules are kept in step with connectionConfig in web/db/connection.mjs (a separate deployable).

export type PgOptions = {
  connectionString: string;
  ssl: false | { rejectUnauthorized: true; ca?: string };
  application_name: string;
};

/**
 * node-postgres settings, shared by the pool and the LISTEN client. TLS is
 * always verified for remote hosts; there is no unverified mode on purpose.
 */
export function pgOptions(connectionString: string, env: Record<string, string | undefined>): PgOptions {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    // Never echo the value: it carries the password.
    throw new Error("The database URL is not valid. Percent-encode special characters in the password.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error("DATABASE_URL must start with postgres:// or postgresql://.");
  }

  // pg lets `host` and `port` parameters override the URL itself, so judge what it will really dial.
  const host = url.searchParams.get("host") || url.hostname;
  const port = url.searchParams.get("port") || url.port;
  if (port === "6543") {
    throw new Error("Port 6543 is Supabase's transaction pooler, where LISTEN does not work. Use a direct connection or the session pooler (port 5432).");
  }

  // Settings in the URL override the ones passed to pg, and ssl ones could switch verification off.
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith("ssl") || key === "uselibpqcompat" || key === "application_name") url.searchParams.delete(key);
  }

  return { connectionString: url.toString(), ssl: tls(env, host), application_name: "boardsync-realtime" };
}

function tls(env: Record<string, string | undefined>, host: string): PgOptions["ssl"] {
  const mode = env.DATABASE_SSL ?? "";
  if (!["", "verify", "disable"].includes(mode)) throw new Error('DATABASE_SSL must be "verify", "disable" or empty.');
  const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host);
  if (mode === "disable" || (mode === "" && loopback)) return false;
  const ca = pem(env.DATABASE_SSL_CA);
  return ca ? { rejectUnauthorized: true, ca } : { rejectUnauthorized: true };
}

/** Accepts the certificate as PEM text (also with literal \n) or as base64 of the PEM file. */
function pem(value: string | undefined): string | undefined {
  const raw = (value ?? "").trim();
  if (!raw) return undefined;
  const text = raw.includes("-----BEGIN") ? raw.replaceAll("\\n", "\n") : Buffer.from(raw, "base64").toString("utf8");
  if (!text.includes("-----BEGIN CERTIFICATE-----")) {
    throw new Error("DATABASE_SSL_CA must be a PEM certificate, or that file base64 encoded.");
  }
  return text;
}
