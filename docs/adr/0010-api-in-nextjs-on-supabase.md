# ADR 0010: The API moves into Next.js, with Postgres on Supabase

Status: accepted, except that the database is hosted on Aiven, with other pooling and clean-up: see ADR 0011. Replaces the Laravel parts of ADR 0001 and ADR 0005; their security decisions still hold.

## Context

Boardsync ran as three services: Laravel (API), Node (realtime) and Next.js (web). The API was only ever called by the web server, so it cost a second runtime, a network hop and a shared secret for client addresses, and gave little back. The API now lives in the Next.js app, and the database moves to Supabase. The behaviour, limits and access rules must stay the same.

## Decisions

### The realtime server stays separate

Vercel Functions can now accept WebSockets, but a socket ends when the function reaches its maximum duration (300 seconds on the free plan), and two people on one board can land on different instances with no shared memory. A Yjs room needs one long-lived process that owns the document, batches writes and holds a `LISTEN` connection. So `realtime/` remains a small always-on Node service.

### One route table, two ways in

`web/src/server/router.ts` lists every endpoint. Pages, actions and same-origin route handlers call it directly through `call()`. `/api/v1/*` serves the same table over HTTP to clients that send a bearer token. Both go through the same authentication, limits, validation and access checks, so there is no second, weaker path. The HTTP side ignores cookies (no CSRF) and sends no CORS headers.

### Data access: `pg` with SQL

Queries are plain parameterised SQL through `pg`, the library the realtime server already uses. The queries that matter here are locks, upserts that count, and `pg_notify`, and an ORM hides exactly those. Rejected: Drizzle and Prisma (another schema language on top of the SQL we need anyway) and `supabase-js` (goes through the Data API, which we keep closed).

Table names are written with their schema. A transaction-mode pooler does not keep `search_path`, so nothing depends on it.

### Migrations belong to `web/`

`web/db/migrations/*.sql`, applied by `npm run db:migrate`: numbered files, checksums, one transaction, and a transaction-scoped advisory lock, which works through every pooler mode. It never drops anything. The realtime server only reads and writes tables; its tests build their schema with the same runner.

Everything lives in one schema (`DB_SCHEMA`, default `boardsync`). `public` and Supabase's own schemas are refused, because `public` is what the Data API serves and because several apps share one Supabase project.

### Supabase's Data API stays shut

The browser never talks to Supabase. The schema is not in the exposed list, and every migration run also revokes all rights from `PUBLIC`, `anon`, `authenticated` and `service_role`, and enables row level security with no policies on every table. If someone exposes the schema by mistake, the tables still return nothing. The app connects as the table owner, which RLS does not restrict; access rules are enforced in `access.ts`.

### Accounts and sessions

We keep our own accounts instead of Supabase Auth: the same rules as before (limits, identical errors, expiring sessions) and nothing to configure. Session tokens are 256 random bits, stored as SHA-256, valid for 7 days, and kept in an httpOnly cookie. Passwords use scrypt from Node's standard library (N=32768, r=8, p=3, about 32 MB each). Laravel's bcrypt hashes are not accepted, since no accounts are being moved.

### Rate limits in Postgres

Serverless instances share no memory, so counters are rows. One upsert counts and reads in a single statement, so parallel requests cannot slip through together. Keys are hashed. IPv6 addresses count per /64, because one client usually owns a whole /64.

### Pooling

| Who | Connection | Why |
| --- | --- | --- |
| `web/` on Vercel | Transaction pooler, port 6543 | Many short-lived instances. No named prepared statements, session settings or session locks are used |
| `realtime/` | Session pooler, port 5432 | `LISTEN` needs a session. The direct host is IPv6 only on the free plan, which Render cannot reach |
| Migrations | Same as `web/` | One transaction, so any mode works |

TLS is verified for every remote host, with Supabase's CA in `DATABASE_SSL_CA`. There is no setting for "encrypt but do not verify". `ssl*` parameters in the URL are removed, because `pg` lets them replace the verified settings.

### NOTIFY and LISTEN

`pg_notify` now runs inside the transaction that makes the change. Postgres delivers it only on commit, so an event can neither be sent for a change that failed nor be lost between commit and send. The channel is `<schema>_events`, because channels are shared by the whole database. Pooler modes do not matter to the sender: Postgres delivers to any session listening in the same database.

### Tickets and removed members

Reviewing revocation turned up a gap that also exists in the Laravel version: a ticket issued just before someone was removed stayed usable for up to 60 seconds, and a socket opened with it stayed open. Now:

- every access change deletes that person's unused tickets in the same transaction;
- issuing a ticket takes a share lock on the workspace row and access changes take a conflicting one, so neither can miss the other;
- signing out also closes that person's sockets and withdraws their tickets, so a stolen session loses its live connection too (their other devices reconnect by themselves);
- the realtime server re-checks for revocations that arrive while a socket is still being set up.

### Scheduled clean-up

`prune_expired()` in the database removes old tickets, expired sessions and old counters. `db:migrate` schedules it hourly with `pg_cron` where that exists. Elsewhere, run `npm run db:prune` hourly (Docker Compose does). Nothing depends on it for safety: expiry is checked on every use.

## Risks

- **Not yet run on Supabase.** Development and CI use plain Postgres 17. The pooler modes, the CA certificate, `pg_cron` and `NOTIFY` from the transaction pooler to a session listener follow the documentation but need checking on the real project.
- **The free plan pauses a project after about a week with little activity**, and Render's free tier sleeps after 15 minutes. While the realtime server is down, boards work offline and sync later.
- **The app's database role owns its tables**, so an SQL injection would not be contained by RLS. Every value is a bound parameter; the only text built into SQL is the validated schema name and constants.
- **Sign-up still says when an email is taken**, and adding a member says when an email has no account. Both are rate limited. Fixing it needs email verification, which needs a mail provider.
- **Someone can lock a known account's sign-in for up to an hour** by using up its 30 attempts per hour. That is the price of a limit that follows the account across addresses.
