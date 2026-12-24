# ADR 0004: Single-use board tickets authorize WebSocket connections

Status: accepted (M1). Where it says Laravel policies, that logic now lives in `web/src/server/access.ts` (ADR 0010).

## Context

A socket must only ever receive updates for one board the user can access, and must lose access promptly when membership changes. The browser has no API token (ADR 0001), and the real-time server should not reimplement the role rules.

## Decision

- `POST /v1/boards/{board}/realtime-ticket` checks the `view` policy, generates 32 random bytes (`random_bytes`), stores the SHA-256 hash with board id, user id, user name, effective role and a 60 second expiry, and returns the ticket. Rate limited per user.
- The client connects to `wss://<realtime>/boards/{boardId}?ticket=...`. Before completing the upgrade the server checks the `Origin` header against an allowlist and consumes the ticket with one atomic `UPDATE ... SET used_at = now() WHERE token_hash = $1 AND board_id = $2 AND used_at IS NULL AND expires_at > now() RETURNING ...`. Any failure returns HTTP 401 and no socket is created.
- The socket is bound to that one room. Fan-out is per room, so a socket can never receive another board's traffic. Viewers' document updates are dropped with a notice; viewers may still send presence.
- On membership or board changes the API sends `NOTIFY boardsync_events` (ADR 0005). The server closes affected sockets with code 4003 (access changed) or 4004 (board gone); the client fetches a fresh ticket and the API decides again.
- The ticket rides in the query string because browsers cannot set headers on WebSocket requests. It is single use and expires in a minute, the server never logs URLs, and only the hash is stored.

## Consequences

- Role logic lives only in Laravel policies.
- A missed `NOTIFY` (database connection blip) could leave a revoked socket open, so whenever the server re-establishes its `LISTEN` connection it closes every socket to force re-authorization.
- Each connect costs one API call and one database write.
