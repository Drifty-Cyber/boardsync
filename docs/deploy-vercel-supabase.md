# Alternative: Supabase as the database

> **Not the current setup.** Boardsync uses a database of its own at Aiven: follow [deploy-vercel-aiven.md](deploy-vercel-aiven.md). This page is for running on Supabase instead. The code supports both, and neither has been run for real yet.

| Part | Host | Notes |
| --- | --- | --- |
| `web/` (pages and API) | Vercel, Root Directory `web`, region `fra1` (`web/vercel.json`) | Next.js preset, no extra build settings |
| Database | Supabase, schema `boardsync` | Can share a project with other apps |
| `realtime/` | Render web service (Docker), or any host that keeps a Node process running | Vercel cannot hold these sockets (ADR 0010) |

```
browser ──HTTPS──> Vercel (web + API) ──transaction pooler :6543──> Supabase Postgres
   │                                                                   │ LISTEN/NOTIFY
   └──WSS + single-use ticket──> realtime ──session pooler :5432───────┘
```

The two services never call each other, so they share no secret except the database connection.

None of this has been run against a real Supabase project yet. The checks at the end cover what still needs proving.

## 1. Supabase

1. Create a project (or use an existing one: Boardsync touches only its own schema). Pick a region near `fra1`, such as Frankfurt, and keep the database password.
2. **Connect** button, then copy two connection strings and put the password in each. Percent-encode special characters:
   - **Transaction pooler** (port 6543), for `web/`.
   - **Session pooler** (port 5432), for `realtime/`. The "Direct connection" is IPv6 only on the free plan and Render cannot reach it.
3. **Database > Settings > SSL Configuration**: download the CA certificate. Both services check the server against it. It is public, not a secret.
4. Leave **Data API > Exposed schemas** as it is. Never add `boardsync` to it. If no other app in the project uses the Data API, turn it off.

## 2. Create the tables

Copy `web/.env.example` to `web/.env.local` and fill in `DATABASE_URL` (transaction pooler) and `DATABASE_SSL_CA`. Then:

```powershell
npm --prefix web run db:migrate
```

This creates the schema, closes it to Supabase's API roles, and schedules the hourly clean-up with `pg_cron`. It should print `Hourly clean-up scheduled with pg_cron.` If it prints a warning instead, enable **pg_cron** under Integrations > Cron and run it again, or set up the hourly workflow described in the Aiven guide.

Run the same command after pulling a version with new migrations, before deploying it. It is safe to repeat and never drops anything.

## 3. Realtime server (Render)

New Web Service, Docker, Root Directory `realtime`, region Frankfurt, health check path `/health`.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Session pooler string (port 5432). Secret |
| `DATABASE_SSL_CA` | The CA certificate, as PEM text or base64 |
| `DB_SCHEMA` | `boardsync`, the same as `web/` |
| `DB_POOL_MAX` | `4`. The session pooler allows about 15 connections per user on the smallest plan, and `LISTEN` takes one more |
| `ALLOWED_ORIGINS` | The web app's exact origin, such as `https://<your-app>.vercel.app`, without a trailing slash |
| `TRUSTED_PROXIES` | `10.0.0.0/8`, a guess at Render's proxy range (see the checks below) |

## 4. Web app (Vercel)

New Project, Root Directory `web`.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Transaction pooler string (port 6543). Secret, so mark it Sensitive |
| `DATABASE_SSL_CA` | The CA certificate, as PEM text or base64 |
| `DB_POOL_MAX` | `5`. The transaction pooler shares its connections, so more fit than the default of 2 |
| `REALTIME_PUBLIC_URL` | `wss://<your-realtime-service>.onrender.com`. Also the only extra host the Content-Security-Policy allows |
| `DB_SCHEMA` | `boardsync` (the default, so optional) |

Leave `TRUST_PROXY` unset: Vercel is recognised by itself. If you put another proxy in front of Vercel, per-IP limits would count that proxy instead of the visitor.

Preview deployments have other origins. Give them a different `DB_SCHEMA` and realtime server, or leave their variables empty, so that they never write to the live data.

## 5. Check after the first deploy

1. Sign up, create a workspace and a board. The status shows **live**.
2. Open the board as a second member, then remove that person from the workspace. Their board must close within a second. This proves `NOTIFY` from the transaction pooler reaches the realtime server.
3. In the Supabase SQL editor, `select jobname, schedule from cron.job;` lists `boardsync-prune`.
4. In the SQL editor, `begin; set local role anon; select * from boardsync.users; rollback;` fails with "permission denied".
5. If visitors see 429 errors when opening boards, `TRUSTED_PROXIES` is wrong: every visitor is sharing one limit.

## Things to know

- **Sleeping.** Render's free services stop after 15 minutes without traffic and take about a minute to wake. Boards still open from the offline copy and sync when the socket returns.
- **Pausing.** Supabase pauses free projects after about a week with little activity. Resume it in the dashboard. The free plan allows two active projects and 500 MB each.
- **No data lost on restart.** Realtime writes edits within about 300 ms and flushes every open board on SIGTERM.
- **Never commit** connection strings. They belong in `web/.env.local`, `realtime/.env` (both gitignored) and the hosts' settings.
