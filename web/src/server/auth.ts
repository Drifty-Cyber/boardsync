import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { isUniqueViolation, pool, t, transaction } from "./db";
import { accessChanged } from "./events";
import { type ApiRequest, type ApiResponse, type Context, invalid, unauthenticated } from "./http";
import { hashPassword, passwordProblems, verifyPassword } from "./password";
import { enforce, limits } from "./rate-limit";
import { email, string, validate } from "./validate";

export type User = { id: number; name: string; email: string; sessionId: number };

const present = (u: { id: number; name: string; email: string }) => ({ id: u.id, name: u.name, email: u.email });
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Tokens look like "<session id>|<64 hex characters>"; only the SHA-256 of the secret part is stored. */
const TOKEN = /^(\d{1,15})\|([0-9a-f]{64})$/;

function sessionMinutes(): number {
  const minutes = Number(process.env.SESSION_TTL_MINUTES || 10_080);
  if (!Number.isInteger(minutes) || minutes < 1) throw new Error("SESSION_TTL_MINUTES must be a positive whole number.");
  return minutes;
}

export async function authenticate(token: string | null): Promise<User> {
  const match = TOKEN.exec(token ?? "");
  if (!match) throw unauthenticated();
  const { rows } = await pool().query<User>(
    `SELECT u.id, u.name, u.email, s.id AS "sessionId" FROM ${t.sessions} s JOIN ${t.users} u ON u.id = s.user_id
     WHERE s.id = $1 AND s.token_hash = $2 AND s.expires_at > now()`,
    [match[1], sha256(match[2]!)],
  );
  if (!rows[0]) throw unauthenticated();
  return rows[0];
}

async function startSession(user: { id: number; name: string; email: string }, deviceName: string, status: number): Promise<ApiResponse> {
  const secret = randomBytes(32).toString("hex");
  const { rows } = await pool().query<{ id: number; expires_at: Date }>(
    `INSERT INTO ${t.sessions} (user_id, device_name, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4)) RETURNING id, expires_at`,
    [user.id, deviceName, sha256(secret), sessionMinutes()],
  );
  const session = rows[0]!;
  return {
    status,
    body: { token: `${session.id}|${secret}`, token_type: "Bearer", expires_at: session.expires_at.toISOString(), user: present(user) },
  };
}

const TAKEN = "The email has already been taken.";

export async function register(req: ApiRequest): Promise<ApiResponse> {
  await enforce(limits.register(req.ip));
  const errors: Record<string, string | string[]> = {};
  const check = <T>(run: () => T): T | undefined => {
    try {
      return run();
    } catch (error) {
      Object.assign(errors, (error as { errors?: Record<string, string[]> }).errors ?? {});
      if (!(error as { errors?: unknown }).errors) throw error;
    }
  };
  // Checked separately so the form can show a weak password and a taken email at the same time.
  const password = check(() => validate(req.body, { password: string({ max: 128, trim: false }) }).password);
  const address = check(() => validate(req.body, { email }).email);
  const rest = check(() => validate(req.body, { name: string({ max: 80 }), device_name: string({ max: 100 }) }));

  if (password !== undefined) {
    const problems = await passwordProblems(password);
    if (problems.length > 0) errors.password = problems;
  }
  if (address !== undefined && (await pool().query(`SELECT 1 FROM ${t.users} WHERE email = $1`, [address])).rowCount) errors.email = TAKEN;
  if (Object.keys(errors).length > 0 || password === undefined || address === undefined || !rest) throw invalid(errors);

  try {
    const { rows } = await pool().query<{ id: number; name: string; email: string }>(
      `INSERT INTO ${t.users} (name, email, password) VALUES ($1, $2, $3) RETURNING id, name, email`,
      [rest.name, address, await hashPassword(password)],
    );
    return await startSession(rows[0]!, rest.device_name, 201);
  } catch (error) {
    // Two sign-ups with one address at the same moment: the unique index picks the winner.
    if (isUniqueViolation(error)) throw invalid({ email: TAKEN });
    throw error;
  }
}

export async function login(req: ApiRequest): Promise<ApiResponse> {
  const raw = (req.body as { email?: unknown } | null | undefined)?.email;
  // Counted before validation and before the password is looked at, right or wrong.
  await enforce(limits.login(typeof raw === "string" ? raw.trim().toLowerCase().slice(0, 254) : "", req.ip));
  const data = validate(req.body, { email, password: string({ max: 128, trim: false }), device_name: string({ max: 100 }) });

  const { rows } = await pool().query<{ id: number; name: string; email: string; password: string }>(
    `SELECT id, name, email, password FROM ${t.users} WHERE email = $1`,
    [data.email],
  );
  const user = rows[0];
  if (!(await verifyPassword(data.password, user?.password)) || !user) {
    throw invalid({ email: "These credentials do not match our records." });
  }
  return startSession(user, data.device_name, 200);
}

/**
 * Ends this session. Sockets do not know which session opened them, so all of
 * the user's sockets are closed; devices still signed in reconnect by themselves.
 */
export async function logout({ user }: Context): Promise<ApiResponse> {
  return transaction(async (tx) => {
    await tx.query(`DELETE FROM ${t.sessions} WHERE id = $1 AND user_id = $2`, [user.sessionId, user.id]);
    const { rows } = await tx.query<{ id: string }>(
      `SELECT b.id FROM ${t.boards} b JOIN ${t.workspace_members} m ON m.workspace_id = b.workspace_id WHERE m.user_id = $1`,
      [user.id],
    );
    await accessChanged(tx, rows.map((r) => r.id), user.id);
    return { status: 204 };
  });
}

export async function me({ user }: Context): Promise<ApiResponse> {
  return { status: 200, body: { data: present(user) } };
}
