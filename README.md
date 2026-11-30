# Boardsync

A real-time collaborative kanban board. Teams work in workspaces and boards with lists and cards. Several people edit the same board at once and see each other's edits, cursors and open cards live. Edits made offline merge when the network returns. Cards carry comments, and every board keeps an activity log.

| Part | What it is |
| --- | --- |
| `api/` | Laravel 13 (PHP 8.4) API: accounts, workspaces, boards, members and roles, comments, activity, single-use socket tickets |
| `realtime/` | Node 24 + TypeScript WebSocket server: one Yjs document per board, ticket auth, rate limits, persistence and snapshots |
| `web/` | Next.js 16 app: the board UI, presence, offline cache in IndexedDB |
| `infra/` | Docker Compose with Caddy for HTTPS |
| `docs/adr/` | Why things are built the way they are (start with 0003 for conflict resolution) |

```
browser ──HTTPS──> web (Next.js) ──HTTP──> api (Laravel) ──> Postgres
   │                                              │ NOTIFY
   └──WSS + ticket──> realtime (Node, Yjs) <──LISTEN┘──> Postgres
```

The browser never holds the API token: it lives in an httpOnly cookie and the web server calls the API. To open a board socket, the browser asks the web server for a ticket that is used once and expires after 60 seconds, then presents it to the realtime server.

## Run it locally

You need PHP 8.4 with `pdo_pgsql` (Laravel Herd on Windows works), Composer, Node 24 and PostgreSQL 17 on `127.0.0.1:5432`.

1. Create the databases. Each part uses only these:

   ```powershell
   psql -U postgres -c "CREATE DATABASE boardsync" -c "CREATE DATABASE boardsync_test"
   ```

2. API on port 8000:

   ```powershell
   cd api; composer install; Copy-Item .env.example .env; php artisan key:generate; php artisan migrate
   ```

   ```powershell
   php artisan serve --port=8000
   ```

   Optional demo data: `php artisan db:seed --class=DemoSeeder` creates two users and a board. It writes their random passwords to `api/storage/app/private/demo-credentials.txt`, which is gitignored. It refuses to run in production.

3. Realtime server on port 4100. Copy `.env.example` to `.env` and set `ALLOWED_ORIGINS` to the web app's origin (`http://127.0.0.1:3000`):

   ```powershell
   cd realtime; npm install; Copy-Item .env.example .env; npm run dev
   ```

4. Web app on port 3000. The defaults in `.env.example` point at the two servers above:

   ```powershell
   cd web; npm install; Copy-Item .env.example .env.local; npm run dev
   ```

Open <http://127.0.0.1:3000>, register, create a workspace and a board. To see collaboration, sign in as a second user in another browser profile, or in a private window, after adding them to the workspace.

## Tests

| Command | What it covers |
| --- | --- |
| `cd api; php artisan test` | Auth, rate limits, roles and policies on every endpoint, tickets, NOTIFY events, comments, activity (uses `boardsync_test`) |
| `cd realtime; npm test` | Ticket auth, origin checks, multi-client concurrency (random concurrent edits converge), offline merge, rate limits, presence spoofing, persistence and snapshots (uses `boardsync_test`, migrated by the API tests) |
| `cd web; npm test` | Board model and ordering keys, text diffing, reconnect logic, presence validation, same-origin and CSP rules |
| `cd web; npm run test:e2e` | Two real Chromium browsers against all three services: live edits, presence, comments, concurrent typing, mouse drag and drop, offline then reconnect, revocation, CSP enforcement, outsider blocked. Starts its own servers on ports 8474, 4474 and 3474 and recreates the `boardsync_e2e` database each run. First run: `npx playwright install chromium` |

Lint: `cd api; vendor/bin/pint --test`, `cd realtime; npm run lint; npm run typecheck`, `cd web; npm run lint`.

## Live demo hosting

The free demo runs the API and the realtime server on Render's free tier and the web app on Vercel; see [docs/deploy-render-vercel.md](docs/deploy-render-vercel.md). Free Render services sleep after about 15 minutes without traffic, so the first load after a quiet spell can take about a minute while they wake. Open boards reconnect on their own.

## Deploy with Docker

```powershell
Copy-Item infra/.env.example infra/.env
```

Fill in the domains, `APP_KEY` and `DB_PASSWORD` (the file says how to generate each), then:

```powershell
docker compose -f infra/docker-compose.yml --env-file infra/.env up -d --build
```

Caddy is the only service with public ports and gets certificates for `WEB_DOMAIN` and `WS_DOMAIN`. The API has no public address. A one-shot `migrate` container runs migrations before the API and the realtime server start.

## Configuration that matters for security

| Setting | Where | Meaning |
| --- | --- | --- |
| `ALLOWED_ORIGINS` | realtime | Exact web origins allowed to open sockets |
| `TRUSTED_PROXIES` | api, realtime | Proxies whose `X-Forwarded-For` is believed for per-IP limits. Default: loopback for the API, none for realtime |
| `TRUST_PROXY=1` | web | Set only when a proxy that overwrites `X-Forwarded-For` (such as Caddy) is in front |
| `REALTIME_PUBLIC_URL` | web | Socket URL for browsers; its origin is the only extra host in the CSP `connect-src` |
| `WEB_PROXY_SECRET` | api, web | Shared secret (32+ characters) that lets the web server report the browser's IP when it calls the API from shared egress addresses (Vercel) |
| `DB_SEARCH_PATH` | api, realtime | Schema on a shared database (`boardsync`); the API creates it if missing and never drops anything |
| `FRONTEND_URL` | api | The web app's origin; CORS allows only this |
| `SANCTUM_TOKEN_EXPIRATION_MINUTES` | api | Session lifetime (7 days by default) |

The security review and the risks still open are in [docs/adr/0009-security-review.md](docs/adr/0009-security-review.md).
