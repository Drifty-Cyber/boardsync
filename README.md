# Boardsync

A real-time collaborative kanban board. Teams work in workspaces and boards with lists and cards. Several people edit the same board at once and see each other's edits, cursors and open cards live. Edits made offline merge when the network returns. Cards carry comments, and every board keeps an activity log.

## Project layout

This repository is two apps that share one Postgres database, and nothing else.

| Folder | What it is |
| --- | --- |
| `web/` | The Next.js 16 app: pages, board UI, offline cache in IndexedDB, and the whole API (`src/server`): accounts, workspaces, boards, roles, comments, activity and socket tickets. It owns the database schema (`db/`) |
| `realtime/` | The Node 24 + TypeScript WebSocket server: one Yjs document per board, ticket checks, rate limits, saving and snapshots. Separate because it has to keep running and hold sockets open ([ADR 0010](docs/adr/0010-api-in-nextjs-on-supabase.md)) |
| `infra/` | Docker Compose with Caddy, to run everything on one machine |
| `docs/` | Deploy guides, and in `adr/` why things are built the way they are (start with 0003 for conflict resolution) |

The first version had a Laravel API; the last commit that contains it is [`cf31ff5`](https://github.com/Drifty-Cyber/boardsync/tree/cf31ff542067056d93bec965a294ab94bf59af9e/api).

## How it fits together

```
browser ──HTTPS──> web (Next.js pages + API) ──> Postgres (Aiven)
   │                                              │ NOTIFY
   └──WSS + ticket──> realtime (Node, Yjs) <──────┘ LISTEN
```

The browser never holds the session token: it lives in an httpOnly cookie that scripts cannot read. To open a board socket, the browser asks the web server for a ticket that is used once and expires after 60 seconds, then presents it to the realtime server.

The API is also served at `/api/v1` for clients that send a bearer token. Every endpoint is listed in one table, [web/src/server/router.ts](web/src/server/router.ts).

## Run it locally

You need Node 24 and PostgreSQL 17 or 18 on `127.0.0.1:5432`.

1. Create the databases:

   ```powershell
   psql -U postgres -c "CREATE DATABASE boardsync_next ENCODING 'UTF8' TEMPLATE template0" -c "CREATE DATABASE boardsync_next_test ENCODING 'UTF8' TEMPLATE template0"
   ```

2. Web app and API on port 3000. The defaults in `.env.example` suit a local Postgres without a password:

   ```powershell
   cd web; npm install; Copy-Item .env.example .env.local; npm run db:migrate; npm run dev
   ```

3. In another terminal, the realtime server on port 4100:

   ```powershell
   cd realtime; npm install; Copy-Item .env.example .env; npm run dev
   ```

Open <http://localhost:3000>, register, create a workspace and a board. To see collaboration, sign in as a second user in another browser profile, or in a private window, after adding them to the workspace.

## Tests

| Command | What it covers |
| --- | --- |
| `cd web; npm test` | The API against real Postgres: sign-in, rate limits, roles on every endpoint, tickets, NOTIFY events, comments, activity, migrations, schema lockdown, TLS with a private CA, database outages and the clean-up endpoint. Also the board model, reconnect logic, presence validation, same-origin and CSP rules |
| `cd realtime; npm test` | Ticket auth, origin checks, revocation, multi-client concurrency (random concurrent edits converge), offline merge, rate limits, presence spoofing, persistence and snapshots, database outages, TLS with a private CA |
| `cd web; npm run test:e2e` | Two real Chromium browsers against both services: live edits, presence, comments, concurrent typing, mouse drag and drop, offline then reconnect, revocation, CSP enforcement, outsider blocked. Also the landing page and its demo. Starts its own servers on ports 3474 and 4474. First run: `npx playwright install chromium` |

All of them use the database `boardsync_next_test`, each in a schema of its own that is rebuilt every run. They refuse a database whose name does not end in `_test`. Set `TEST_DATABASE_URL` (or `E2E_DATABASE_URL`) to use another server.

Lint and types: `npm run lint; npm run typecheck` in `web` and in `realtime`.

## Hosting

The web app and API run on Vercel, Postgres on Aiven's free plan, and the realtime server on any host that keeps a Node process running, such as Render. `pg_cron` in the database removes expired rows every hour. Step by step, including what to do when Aiven powers the database off: [docs/deploy-vercel-aiven.md](docs/deploy-vercel-aiven.md). Supabase also works: [docs/deploy-vercel-supabase.md](docs/deploy-vercel-supabase.md).

## Deploy with Docker

```powershell
Copy-Item infra/.env.example infra/.env
```

Fill in the domains and `DB_PASSWORD` (the file says how to generate it), then:

```powershell
docker compose -f infra/docker-compose.yml --env-file infra/.env up -d --build
```

Caddy is the only service with public ports and gets certificates for `WEB_DOMAIN` and `WS_DOMAIN`. A one-shot `migrate` container runs migrations before the web app and the realtime server start, and a small `prune` container removes expired rows every hour.

## Configuration that matters for security

| Setting | Where | Meaning |
| --- | --- | --- |
| `DATABASE_URL` | web, realtime | Postgres connection. The same Aiven Service URI for both |
| `DB_POOL_MAX` | web, realtime | Connections per instance. Aiven's free plan allows about 14 in total |
| `MAINTENANCE_SECRET` | web | Optional. Turns on an endpoint that runs the clean-up, for servers without `pg_cron`. Off without at least 32 characters |
| `DATABASE_SSL_CA`, `DATABASE_SSL` | web, realtime | TLS to a remote database is always verified; this is the CA to verify against. `disable` is only for a private network |
| `DB_SCHEMA` | web, realtime | Schema that holds every table (`boardsync`). `web` refuses `public`, which Supabase's Data API serves |
| `ALLOWED_ORIGINS` | realtime | Exact web origins allowed to open sockets |
| `TRUSTED_PROXIES` | realtime | Proxies whose `X-Forwarded-For` is believed for per-IP limits. None by default |
| `TRUST_PROXY=1` | web | Set only when a proxy that overwrites `X-Forwarded-For` (such as Caddy) is in front. Vercel is recognised by itself |
| `REALTIME_PUBLIC_URL` | web | Socket URL for browsers; its origin is the only extra host in the CSP `connect-src` |
| `SESSION_TTL_MINUTES` | web | Session lifetime (7 days by default) |

Every variable is explained in [web/.env.example](web/.env.example) and [realtime/.env.example](realtime/.env.example).

The security review and the risks still open are in [ADR 0009](docs/adr/0009-security-review.md), [ADR 0010](docs/adr/0010-api-in-nextjs-on-supabase.md) and [ADR 0011](docs/adr/0011-dedicated-aiven-database.md).
