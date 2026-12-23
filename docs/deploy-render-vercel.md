# Deploying the Laravel version: Render and Vercel

> **Superseded.** The API now runs inside `web/`: follow [deploy-vercel-supabase.md](deploy-vercel-supabase.md). This page describes the version before ADR 0010, up to commit `a3293d7`, and is kept while `api/` is still in the repository. The current `web/` and `realtime/` no longer read some of the variables below.

| Part | Host | Build | Health check |
| --- | --- | --- | --- |
| `boardsync-api` | Render web service (Docker, free, Frankfurt) | Dockerfile `infra/render/api.Dockerfile`, Docker context `./api` | `/up` |
| `boardsync-realtime` | Render web service (Docker, free, Frankfurt) | Dockerfile `realtime/Dockerfile`, Docker context `./realtime` | `/health` |
| `web` | Vercel, Root Directory `web` (Next.js preset, region `fra1` from `web/vercel.json`) | `npm run build` | none |
| Database | Shared free Render Postgres, schema `boardsync` | | |

Redis is not used. Rate limits live in the database cache table.

## How the pieces talk

```
browser ──HTTPS──> Vercel (web) ──HTTPS + shared secret──> boardsync-api ──> Postgres (schema boardsync)
   │                                                                          ▲  LISTEN/NOTIFY
   └──WSS + single-use ticket──> boardsync-realtime ──────────────────────────┘
```

- **API and realtime never call each other.** Tickets are rows in the database, and access changes travel by Postgres `NOTIFY` on channel `boardsync_events`. So the two Render services share only `DATABASE_URL` and need no secret between them.
- **Browsers never call the API.** The Vercel server calls it, so CORS is only a safety net.
- **Per-IP rate limits.** Vercel's server calls the API from shared egress addresses that change, so per-IP rate limits would count every user together. The web server therefore sends the browser's address in `X-Boardsync-Client-Ip` together with `X-Boardsync-Proxy-Secret`. The API believes that address only when the secret matches (`WEB_PROXY_SECRET`, at least 32 characters, compared in constant time). Otherwise it strips both headers.

## boardsync-api (Render)

| Variable | Value | Kind |
| --- | --- | --- |
| `APP_KEY` | `generateValue: true` | Generated. The entrypoint adds the `base64:` prefix when it is missing |
| `WEB_PROXY_SECRET` | `generateValue: true` | Generated. Copy the same value to Vercel |
| `DATABASE_URL` | `fromDatabase` `connectionString` | Linked from the database |
| `DB_CONNECTION` | `pgsql` | Plain value |
| `DB_SEARCH_PATH` | `boardsync` | Plain value. The entrypoint runs `CREATE SCHEMA IF NOT EXISTS boardsync`, then `migrate --force`. Nothing is ever dropped |
| `DB_SSLMODE` | `prefer` (use `require` if you link the external URL) | Plain value |
| `FRONTEND_URL` | `https://<your-app>.vercel.app` | URL to fill in after deploy. CORS allows only this origin |
| `APP_URL` | `https://boardsync-api.onrender.com` | URL to fill in after deploy |
| `SANCTUM_TOKEN_EXPIRATION_MINUTES` | `10080` | Plain value (optional, this is the default) |
| `REALTIME_TICKET_TTL_SECONDS` | `60` | Plain value (optional, this is the default) |
| `CORS_ALLOWED_ORIGINS` | comma separated origins | Optional plain value. Defaults to `FRONTEND_URL` |

Baked into the image, so there is nothing to set:
- `APP_ENV=production`, `APP_DEBUG=false`, `LOG_CHANNEL=stderr`;
- `MAIL_MAILER=log`, `CACHE_STORE=database`, `SESSION_DRIVER=array`, `QUEUE_CONNECTION=sync`.

Render sets `PORT`. Leave `TRUSTED_PROXIES` unset: the default (loopback) is harmless, and the shared secret covers the real client address.

One container runs FrankenPHP on `$PORT` (4 PHP threads, to fit 512 MB) and `php artisan schedule:work` (hourly ticket pruning) under supervisord. There are no queued jobs, so there is no worker.

## boardsync-realtime (Render)

| Variable | Value | Kind |
| --- | --- | --- |
| `DATABASE_URL` | `fromDatabase` `connectionString` | Linked from the database |
| `DB_SEARCH_PATH` | `boardsync` | Plain value. Sent as `-c search_path=boardsync` on every connection, and validated as plain schema names |
| `DB_POOL_MAX` | `4` | Plain value. Keeps connections low on the shared database |
| `ALLOWED_ORIGINS` | `https://<your-app>.vercel.app` | URL to fill in after deploy. Exact origin, no path or trailing slash. Sockets from any other origin get 403 |
| `TRUSTED_PROXIES` | `10.0.0.0/8` | Plain value. Render's proxy, whose last `X-Forwarded-For` entry is then used for the per-IP upgrade limit. Check after deploy (see below) |

Baked into the image: `NODE_ENV=production`, `HOST=0.0.0.0`, and `NODE_OPTIONS=--max-old-space-size=384`. Render sets `PORT`.

## Vercel (project root `web`)

| Variable | Value | Kind |
| --- | --- | --- |
| `BOARDSYNC_API_URL` | `https://boardsync-api.onrender.com/api/v1` | URL to fill in after deploy |
| `REALTIME_PUBLIC_URL` | `wss://boardsync-realtime.onrender.com` | URL to fill in after deploy. Its origin is the only extra host in the CSP `connect-src` |
| `WEB_PROXY_SECRET` | same value as on `boardsync-api` | Copied from the other service (by hand: Vercel is outside the Blueprint) |
| `TRUST_PROXY` | `1` | Plain value. Vercel overwrites `X-Forwarded-For` with the real client address |

Set them for Production, and for Preview too if previews should work. Previews have other origins, so they also need adding to `ALLOWED_ORIGINS` and `FRONTEND_URL`, or they will be refused.

## Order of first deploy

1. Create the Blueprint (database link and both services), then deploy. The API creates the schema and migrates on start. Realtime only needs the tables when the first board opens.
2. Create the Vercel project with Root Directory `web` and the variables above, then deploy.
3. Fill in `FRONTEND_URL` and `APP_URL` on the API, and `ALLOWED_ORIGINS` on realtime, with the final URLs, then redeploy both.

## Things to know

- **Sleeping.** Free Render services sleep after about 15 minutes without traffic. The first request then takes about a minute while both services wake. Open boards reconnect by themselves with backoff.
- **No data lost on sleep.** Realtime flushes every open board to Postgres when Render stops it (SIGTERM), and board edits are written within about 300 ms anyway.
- **Check `TRUSTED_PROXIES` after deploy.** If the proxy address range is wrong, upgrades are rate-limited per proxy instead of per browser, which shows up as 429 responses on busy boards. The value has not been checked against live Render traffic.
- **Shared database.** Boardsync touches only the `boardsync` schema and the `boardsync_events` notify channel. Never run `migrate:fresh` or `db:wipe` against it.
