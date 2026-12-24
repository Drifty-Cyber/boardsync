# ADR 0001: API bearer tokens held server-side by the web app

Status: accepted (M0). The token API itself is superseded by ADR 0010 (own tokens instead of Sanctum, no Laravel); keeping the token out of the browser still holds.

## Context

The Next.js app and the Laravel API run on different origins in development and may in production. Boardsync also needs the browser to open a WebSocket to a third service, the real-time server. Gatepass already solved the first half (its ADR 0001) and the portfolio benefits from consistency.

## Decision

The API issues Sanctum personal access tokens with an expiry (7 days by default). The web app keeps the token in an httpOnly, SameSite=Lax cookie and calls the API from its server side, so browser JavaScript never sees it. For the WebSocket, the browser asks a same-origin route for a short-lived, single-use, board-scoped ticket (ADR 0004); that ticket is the only credential browser code ever handles.

## Consequences

- No CSRF exposure on the API, which never reads cookies. Same-origin route handlers that mutate state also check the `Origin` header.
- XSS in the web app cannot steal the long-lived token. It could still mint tickets while the page is open, which is the same power the XSS already has.
- Every API call from the browser costs one extra hop through the web server; real-time traffic does not.
