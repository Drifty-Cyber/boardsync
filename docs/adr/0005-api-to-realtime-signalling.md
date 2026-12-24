# ADR 0005: PostgreSQL LISTEN/NOTIFY carries API events to the real-time server

Status: accepted (M1). `web/` now sends the notifications instead of Laravel (ADR 0010).

## Context

The API needs to tell the real-time server about membership changes, deleted boards and new comments. Options: Redis pub/sub, an internal HTTP endpoint with a shared secret, or PostgreSQL `LISTEN/NOTIFY`.

## Decision

`pg_notify('boardsync_events', '<json>')` from Laravel, issued after the transaction commits. The real-time server holds one dedicated `LISTEN` connection. Payloads are small JSON (`{"type":"access_changed","board_id":"...","user_id":1}`), well under the 8000 byte limit, and the real-time server validates every payload before acting.

## Consequences

- No new infrastructure and no shared secret: only something that can already write to the database can send events.
- Delivery is at-most-once and only to connected listeners. Every event is idempotent (close sockets, tell clients to refetch), clients refetch comments and activity on reconnect, and a lost `LISTEN` connection triggers a full re-authorization.
- If the real-time tier is scaled out, every instance listens and acts on its own sockets, so this keeps working.
