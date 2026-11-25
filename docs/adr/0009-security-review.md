# ADR 0009: Content-Security-Policy, client addresses and the M5 security review

Status: accepted (M5)

## Context

Before calling the MVP done, every boundary was reviewed again: browser to web server, web server to API, browser to realtime server, and the deployment around them. Two gaps were found and closed, and one hardening header was added.

## Decisions

### Content-Security-Policy

`web/src/proxy.ts` sets a CSP on every page at request time (`web/src/lib/csp.ts`):

- `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`.
- `connect-src 'self'` plus the origin of `REALTIME_PUBLIC_URL` only. The value is parsed; anything that is not a plain `ws:`/`wss:` origin is dropped instead of widening the policy.
- `script-src 'self' 'unsafe-inline'`, with `'unsafe-eval'` only under `next dev`.
- `style-src 'self' 'unsafe-inline'`, because presence colours and cursor positions are inline style attributes.

Nonces were rejected: Cache Components prerenders static shells, and the Next.js guide states that partial prerendering is incompatible with nonce-based CSP. So inline scripts cannot be pinned, and XSS defence rests on React's escaping. There is no `dangerouslySetInnerHTML` in the codebase, and comments, names and titles always render as text (an e2e test posts an `<img onerror>` comment and checks it stays inert). The CSP still blocks foreign script hosts, plugins, framing, form hijacking and data exfiltration to other origins over fetch or WebSocket. A browser test checks that the browser enforces it.

### Client addresses behind a proxy

- **Web server.** The web server used to forward the first `X-Forwarded-For` entry to the API for per-IP limits. A client could set that entry to anything and dodge the per-IP login and registration limits. The per-account limits still held. Now the header is believed only when `TRUST_PROXY=1` (a proxy such as Caddy is in front), and then only its last entry, which the proxy wrote. The value must parse as an IP address.
- **Realtime server.** It rate-limits upgrades by socket peer address. Behind Caddy, every peer would be Caddy, so one client could exhaust the limit for everyone. `TRUSTED_PROXIES` (addresses or CIDR ranges) names the proxies whose last `X-Forwarded-For` entry is used instead. By default no proxy is trusted.

## Review checklist (all verified, with tests)

| Area | Protection | Proof |
| --- | --- | --- |
| Sign-in and sign-up | Per pair, account and IP limits; random passwords; token expiry | API tests, `client-ip.test.ts` |
| Every API endpoint | Policy check; outsiders get 404, insiders with a low role get 403 | API feature tests |
| Ticket route | Same-origin check, then the API decides; never cached | `proxy.test.ts`, e2e `security.spec.ts` |
| WebSocket upgrade | Origin allowlist, single-use 60-second ticket, per-IP upgrade limit | realtime `auth.test.ts`, e2e |
| Socket messages | Size caps, token buckets, update validation, viewers read-only | realtime `presence-and-limits.test.ts` |
| Revocation | NOTIFY closes sockets within the request; the client wipes its cache | realtime tests, e2e revocation test |
| Rendered content | Text only, no HTML sinks; CSP | e2e comment test, `csp.test.ts` |
| Secrets | `.env` files gitignored; Docker reads secrets from `infra/.env`; demo passwords random | `.gitignore`, `DemoSeeder` |

## Risks not closed

- `'unsafe-inline'` for scripts, as explained above. If Cache Components is ever dropped, switch to nonces.
- No account lockout notification or email verification. Sign-up accepts any address, and the email is used only to add members.
- The browser's offline copy stays on disk if the user closes the browser without signing out (ADR 0008).
- A user's API token lives up to 7 days in the httpOnly cookie, and there is no "sign out everywhere" button yet.
