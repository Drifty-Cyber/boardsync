# Boardsync web

The Next.js app for Boardsync. Setup, tests and architecture are in the [root README](../README.md).

- `src/lib/realtime/`: socket client, reconnect and presence validation (ADR 0008)
- `src/lib/board/`: the Yjs board model and ordering keys (ADR 0003)
- `src/proxy.ts`, `src/lib/csp.ts`: Content-Security-Policy (ADR 0009)
- `e2e/`: Playwright tests with two browsers (`npm run test:e2e`)
