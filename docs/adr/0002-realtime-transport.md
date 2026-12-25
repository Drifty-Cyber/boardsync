# ADR 0002: Real-time transport is a Node WebSocket server speaking the Yjs protocol

Status: accepted (M0). Where it says Laravel or `api/`, that part now lives in `web/` (ADR 0010).

## Context

The default stack (from Gatepass) uses Laravel Reverb. Boardsync needs more than broadcast: the server must hold each board's CRDT document in memory, run the Yjs sync handshake (state vectors, diffs) with every client, merge and persist updates, rewrite presence data and enforce per-message limits. The options:

1. **Laravel Reverb.** Pusher protocol. Good for server-to-client events. Client-to-client messages ("whispers") bypass the application, so the server cannot validate, rate-limit per message type, persist or merge them. A Yjs document cannot live in PHP: there is no maintained PHP Yjs implementation, so every merge would have to happen in browsers and the server could never answer a sync handshake on its own.
2. **Node WebSocket server with `yjs` and `y-protocols`.** The reference implementation of the CRDT runs on the server, so the server is a full replica: it can answer sync handshakes, persist the merged state, derive activity entries and project cards into SQL.
3. **Hosted service (Liveblocks, Hocuspocus Cloud).** Less code, but hides exactly the problems this project is meant to demonstrate, and adds a vendor.

## Decision

Option 2. A small TypeScript service (`realtime/`) built on `ws`, `yjs`, `y-protocols` and `pg`. It does not use `y-websocket`'s server or Hocuspocus, because the security work (ticket auth before upgrade, per-socket client ID ownership, presence rewriting, rate limits, revocation) needs control of every message, and the core protocol is small. Laravel stays the system of record for identity, membership and comments, and issues the tickets the real-time server trusts.

## Consequences

- Two back-end runtimes. They share one PostgreSQL database with clear ownership: Laravel owns the schema (all migrations live in `api/`); the real-time server only touches `realtime_tickets`, the `board_doc*` tables, the `board_lists`/`board_cards` projections and `activities`.
- Role rules are not duplicated in Node: the ticket carries the role Laravel computed, and revocation closes sockets so Laravel decides again (ADR 0004).
- One process owns all rooms. Horizontal scaling needs routing by board id (consistent hashing at the load balancer) or pub/sub between instances; deferred and listed in PLAN.md.
