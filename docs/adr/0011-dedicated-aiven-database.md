# ADR 0011: One free Aiven database for Boardsync alone

Status: accepted. Replaces the hosting, pooling and clean-up parts of ADR 0010. The rest of it still holds.

## Context

ADR 0010 planned to share one Supabase project between several apps. Each app now gets a free database of its own. The realtime server needs one connection that stays open for `LISTEN`, which rules out hosts that suspend an idle database, such as Neon's free plan. Aiven's free PostgreSQL is an ordinary, always-on server, with 20 connections, no pooler, and a certificate from Aiven's private CA. It can also be switched off for inactivity.

## Decisions

### Direct connections, counted

About 14 of the 20 connections are usable. The realtime server uses 4, a second copy during a deploy another 4, and each Vercel instance at most 2. Idle connections close after 5 seconds. When the server has none left (SQLSTATE 53300), the web app retries opening a connection for about two seconds and then answers 503. Only opening is retried, never a query, so nothing can run twice. The pool is shared through `globalThis`, because Next.js loads the module separately for pages and for route handlers, which gave each process two pools until the first run on Aiven showed it.

Queries still name their schema and use no session state, so a transaction pooler can be put in front of `web/` later without code changes.

### TLS

Unchanged: remote hosts are always verified, against `DATABASE_SSL_CA`, and there is no fallback. Tests now prove it with a throwaway private CA for the web app, the migration command, the realtime pool and `LISTEN`: a missing or wrong CA, a wrong host name, `sslmode` in the URL and a server without TLS are all refused.

### Clean-up with pg_cron

`db:migrate` schedules `prune_expired()` hourly with `pg_cron`, and carries on if a server refuses it. Aiven's documentation does not say whether that works on the free plan. Tried on the real service, it does, so an hourly GitHub Actions workflow made for the opposite case was removed again.

`POST /api/maintenance/prune` stays as a fallback for a scheduler that should not hold the database URL. It takes no input and returns no data. It is off unless its secret has at least 32 characters, compares in constant time, and is limited to 20 calls an hour per address and 12 runs an hour in total.

### Surviving an outage

Reviewing what happens when the database disappears turned up problems that had nothing to do with Aiven:

- losing a connection in the middle of a transaction ended the Node process, in both services;
- the realtime server had no time limits, so a server that vanished silently would block a board for good;
- a board that everyone had left was unloaded even when its last edits could not be stored.

All three are fixed. An empty board now stays in memory until its edits are stored, and a retry writes the whole document, so a long outage does not pile up updates. The same full write happens for every open board once `LISTEN` is back, because Aiven restores a backup when a service is powered on, and that backup may be older than the copy in memory.

## Risks

- **Tested on Aiven from a development computer only.** Vercel and Render are still untried.
- **A powered-off service needs a person** to switch it on, and may lose what changed since the last backup.
- **Many simultaneous visitors can use up the connections.** Requests then get 503 until some are free. Revocation is delayed only if the realtime server loses its `LISTEN` connection at that moment. It retries at least every 30 seconds and makes everyone re-authorize once it is back.
- **Restoring a backup undoes removals.** Someone removed after it was made has access again until that is repeated. The guide says what to do.
- **Edits made during an outage live in the realtime server's memory** and in the browsers that made them. If the server restarts meanwhile, they return only when one of those browsers opens the board again.
- **The app connects as `avnadmin`**, the owner of the service. The database holds nothing but Boardsync, so there is nothing else to protect from it.
- **A leaked clean-up secret**, if one is set, lets someone run the clean-up up to 12 times an hour, or use up that allowance. Neither exposes or removes live data.
