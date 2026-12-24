# Deploying: Vercel, Aiven and one small Node host

| Part | Host | Notes |
| --- | --- | --- |
| `web/` (pages and API) | Vercel, Root Directory `web` | Next.js preset, no extra build settings |
| Database | Aiven for PostgreSQL, free plan, one service for Boardsync alone | 1 CPU, 1 GB memory, 1 GB storage, 20 connections, no pooler |
| `realtime/` | Render web service (Docker), or any host that keeps a Node process running | Vercel cannot hold these sockets (ADR 0010) |
| Hourly clean-up | GitHub Actions, `.github/workflows/cleanup.yml` | Calls the web app; never sees the database URL |

```
browser ──HTTPS──> Vercel (web + API) ──direct, verified TLS──> Aiven Postgres
   │                       ▲                                       │ LISTEN/NOTIFY
   │                       └── hourly clean-up (GitHub)            │
   └──WSS + single-use ticket──> realtime ──direct, verified TLS───┘
```

The two services never call each other, so they share no secret except the database connection.

None of this has been run against a real Aiven service yet. The checks at the end cover what still needs proving. Why Aiven, and what it costs us: [ADR 0011](adr/0011-dedicated-aiven-database.md).

## 1. Aiven

1. Wait until the service (`boardsync-pg`) shows **Running**.
2. On its **Overview** page, under **Connection information**, copy the **Service URI** and download the **CA Certificate**. The URI is a secret. The certificate is not.
3. Use the URI as it is. The port is not 5432, and that is normal. It ends in `?sslmode=require`, which only encrypts: Boardsync ignores that part and always verifies the server against the certificate.

## 2. Create the tables

Copy `web/.env.example` to `web/.env.local`, and fill in `DATABASE_URL` and `DATABASE_SSL_CA`. To put the certificate on one line:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("$HOME\Downloads\ca.pem")) | Set-Clipboard
```

Then:

```powershell
npm --prefix web run db:migrate
```

It creates the schema `boardsync` and says whether the clean-up could be scheduled with `pg_cron`. Either answer is fine: Aiven lists the extension, but does not say that it works on the free plan, so step 5 does not depend on it.

Run the same command after pulling a version with new migrations, before deploying it. It is safe to repeat and never drops anything.

## 3. Realtime server (Render)

New Web Service, Docker, Root Directory `realtime`, health check path `/health`.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | The Service URI. Secret |
| `DATABASE_SSL_CA` | The CA certificate, as PEM text or base64 |
| `DB_POOL_MAX` | `3` (the default). `LISTEN` takes one more |
| `SNAPSHOTS_TO_KEEP` | `5`, to go easy on 1 GB of storage |
| `ALLOWED_ORIGINS` | The web app's exact origin, such as `https://<your-app>.vercel.app`, without a trailing slash |
| `TRUSTED_PROXIES` | `10.0.0.0/8`, a guess at Render's proxy range (see the checks below) |

## 4. Web app (Vercel)

New Project, Root Directory `web`.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | The Service URI. Mark it Sensitive |
| `DATABASE_SSL_CA` | The CA certificate, as PEM text or base64 |
| `REALTIME_PUBLIC_URL` | `wss://<your-realtime-service>.onrender.com`. Also the only extra host the Content-Security-Policy allows |
| `MAINTENANCE_SECRET` | At least 32 random characters, for step 5. Mark it Sensitive |
| `DB_POOL_MAX` | Leave unset: it is 2 per instance on Vercel |

Generate the secret:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Functions run in `fra1` (`web/vercel.json`). Aiven picks the free plan's region, so if the service is somewhere else, change `regions` to the closest one, and choose the same area on Render. Every page makes several queries, so distance shows.

Leave `TRUST_PROXY` unset: Vercel is recognised by itself. If you put another proxy in front of Vercel, per-IP limits would count that proxy instead of the visitor.

Leave the variables empty for Preview deployments, so that they never write to the live data or use up its connections.

## 5. Hourly clean-up

In the GitHub repository, under **Settings > Secrets and variables > Actions**:

- **Variables:** `BOARDSYNC_URL`, the web app's origin, such as `https://<your-app>.vercel.app`
- **Secrets:** `MAINTENANCE_SECRET`, the same value as in Vercel

Then run **Actions > Clean-up > Run workflow** once: it should end with "Clean-up done." While either value is missing, the workflow skips itself without failing.

Scheduled workflows only run from the default branch, so this starts once the workflow is on `main`. In a public repository, GitHub switches schedules off after 60 days without activity in the repository, and they have to be enabled again under Actions. A missed clean-up is harmless: expiry is checked on every use, and old rows only take up space.

## 6. Check after the first deploy

1. Sign up, create a workspace and a board. The status shows **live**.
2. Open the board as a second member, then remove that person from the workspace. Their board must close within a second. This proves that `NOTIFY` reaches the realtime server.
3. Remove `DATABASE_SSL_CA` from a local `.env.local` and run `npm --prefix web run db:prune`. It must fail with a certificate error. Put it back and it must succeed.
4. If `db:migrate` said it scheduled `pg_cron`, look an hour later at `select status, return_message from cron.job_run_details order by start_time desc limit 5;`. Failures there do not matter while step 5 works.
5. If visitors see 429 errors when opening boards, `TRUSTED_PROXIES` is wrong: every visitor is sharing one limit.

## Connections

The free plan allows 20 connections. Aiven keeps three for its own administration and up to three for monitoring, which leaves about **14**. There is no PgBouncer on this plan.

| Who | Connections |
| --- | --- |
| `realtime/` | 3 pooled + 1 for `LISTEN` = 4 |
| A second copy while Render deploys | 4 more, for a minute or so |
| `web/` | 2 per Vercel instance, so 3 fully busy instances even during a deploy, 5 otherwise |

Idle connections close after 5 seconds, and on Vercel before an instance is suspended. When every connection is taken, the web app waits and asks again for about two seconds, then answers 503. If the logs show `too many clients` or `remaining connection slots are reserved` often, set `DB_POOL_MAX=1` on Vercel, or move to a paid plan, which includes PgBouncer. With PgBouncer, only `web/` may use the pooled address: `LISTEN` needs a direct connection.

## When Aiven powers the service off

Aiven switches a free service off when it is not used within its first hours, or later when it sees no continued activity, after a notice by email. It does not document how it measures activity, so do not count on the hourly clean-up to prevent this. **It does not come back by itself**: in the Aiven console, open the service and choose **Actions > Power on service**. Aiven deletes services that stay off for more than 180 days.

Powering on restores the latest backup, which can take from minutes to hours. Changes made after that backup may be missing. If the service had no backup yet, its data is lost.

| Meanwhile | Afterwards |
| --- | --- |
| Pages and forms say Boardsync is temporarily unavailable, and the API answers 503. Nobody is signed out | Works again with the next request, no redeploy |
| Boards that are open keep working. The realtime server holds the edits in memory and retries every 2 seconds, and each browser keeps its own copy | Edits are stored |
| Nobody can open a new live connection, because tickets cannot be checked | Browsers reconnect by themselves |
| The realtime server retries `LISTEN` at most every 30 seconds | Every open board has to sign in again, because a removal may have been missed. Then it is written in full, in case the backup was older |

**A restored backup also brings back old access.** Members removed, roles lowered and sessions signed out after the backup are valid again. Check the member lists, and sign everyone out by running this in a SQL client:

```sql
DELETE FROM boardsync.sessions;
DELETE FROM boardsync.realtime_tickets;
```

Two limits: a realtime server that restarts during the outage loses the edits it held, and they return when a browser that made them opens the board again. And a realtime server that starts during an outage waits for the database before it accepts connections, so a deploy at that moment can fail its health check. Deploy again afterwards.

## Things to know

- **Sleeping.** Render's free services stop after 15 minutes without traffic and take about a minute to wake. Boards still open from the offline copy and sync when the socket returns.
- **Backups.** The free plan keeps a single backup for disaster recovery and does not let you download it. For your own copy, run `pg_dump` with the Service URI now and then.
- **Storage.** 1 GB in total. Aiven does not document what happens on this plan when it is full, so keep an eye on the graph in the console.
- **New CA.** Aiven renews its project CA from time to time and announces it. Download the new certificate, put the old and the new one together in `DATABASE_SSL_CA` in both services, and redeploy. Several certificates in one file are supported.
- **Maintenance.** Restarts by Aiven drop connections for a moment. Both services reconnect by themselves.
- **Never commit** the Service URI or the clean-up secret. They belong in `web/.env.local`, `realtime/.env` (both gitignored) and the hosts' settings.
