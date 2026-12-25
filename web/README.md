# Boardsync web

The Next.js app for Boardsync. Setup, tests and architecture are in the [root README](../README.md).

- `src/server/`: the API; every endpoint is in `router.ts` (ADR 0010)
- `db/`: migrations and the command that applies them (`npm run db:migrate`)
- `test/api/`: API tests against real Postgres
- `src/lib/realtime/`: socket client, reconnect and presence validation (ADR 0008)
- `src/lib/board/`: the Yjs board model and ordering keys (ADR 0003)
- `src/proxy.ts`, `src/lib/csp.ts`: Content-Security-Policy (ADR 0009)
- `src/app/page.tsx`, `src/components/landing/`, `src/lib/demo/`: the landing page and its in-memory demo
- `e2e/`: Playwright tests with two browsers (`npm run test:e2e`)
