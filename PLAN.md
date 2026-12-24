# Boardsync: plan

A real-time collaborative kanban board. Teams create workspaces and boards with lists and cards. Several people edit the same board at once and see each other's changes, cursors and open cards instantly. Edits made offline merge cleanly when the network returns. Cards carry comments, and every board keeps an activity log.

The portfolio goal is to show senior-level handling of concurrent editing, offline merge, WebSocket security and durable CRDT storage, with proof (multi-client tests, written trade-offs) in the repo.

## Stack

| Layer | Choice |
|---|---|
| API | Next.js 16 route handlers and server modules in `web/src/server` (ADR 0010); the original Laravel 13 API is still in `api/` |
| Database | PostgreSQL 17, hosted on Aiven's free plan, schema `boardsync` (ADR 0011) |
| Real-time | Node 24 + TypeScript WebSocket server speaking the Yjs sync and awareness protocols (ADR 0002) |
| Shared state | Yjs CRDT document per board, fractional index keys for ordering (ADR 0003) |
| API to real-time signalling | PostgreSQL `LISTEN/NOTIFY` (ADR 0005) |
| Web | Next.js 16, TypeScript, Yjs client, IndexedDB offline cache |
| Infra | Docker Compose locally, GitHub Actions CI |
| Testing | Vitest against real Postgres (API and real-time server), Vitest (web), Playwright (two-browser e2e) |

Repo layout (monorepo):

```
Boardsync/
  api/        the original Laravel API, replaced by web/src/server
  realtime/   Node WebSocket server: Yjs rooms, auth, rate limits, persistence
  web/        Next.js app: board UI, presence, offline cache, and the API and database schema
  infra/      docker compose
  docs/       ADRs
```

## MVP features

- Register, log in, log out (API tokens held server-side by the web app, as in Gatepass).
- Workspaces with members and roles (owner, admin, member).
- Boards inside a workspace, either visible to the whole workspace or private to invited members. Board roles: admin, editor, viewer.
- Lists and cards on a board: create, rename, reorder, move between lists, archive. Card title and description edited collaboratively.
- Live sync: every change shows up on every open copy of the board within one round trip.
- Presence: avatars of who is viewing, live mouse cursors and which card each person has open.
- Offline: the board keeps working without a network; edits are stored in IndexedDB and merge on reconnect.
- Comments on cards; activity log per board (card created, moved, renamed, archived, commented; list changes; membership changes).

Later: labels, due dates, attachments, email invitations, board history restore, search, horizontal scaling of the real-time tier.

## Data model (core)

- `users`
- `workspaces`: id, name, owner_id
- `workspace_members`: workspace_id, user_id, role (owner, admin, member)
- `boards`: id (uuid), workspace_id, name, visibility (workspace, private), created_by, archived_at
- `board_members`: board_id, user_id, role (admin, editor, viewer)
- `realtime_tickets`: token_hash (unique), board_id, user_id, role, expires_at, used_at
- `board_docs`: board_id (pk), state (bytea, compacted Yjs update), state_vector, last_update_id, compacted_at
- `board_doc_updates`: id, board_id, update (bytea), user_id, created_at (append-only log since the last compaction)
- `board_doc_snapshots`: id, board_id, state (bytea), reason, created_at (point-in-time copies kept for recovery)
- `board_lists`, `board_cards`: read projection of the Yjs document (id, board_id, title, list_id, position, archived) written by the real-time server, used by the API to validate comments and show counts
- `comments`: id, board_id, card_id, user_id, body, created_at, deleted_at
- `activities`: id, board_id, user_id, type, subject_id, data (jsonb), created_at

Effective board role: the highest that applies. Workspace owners and admins are board admins on every board in the workspace, workspace members are editors on a `workspace` visibility board, and an explicit `board_members` row can raise that but not lower it. So `viewer` only limits people on private boards. Without any of these there is no access.

## Hard problems

### 1. Two users move or edit the same card at the same moment

Each board is one Yjs document. A card is a `Y.Map` whose `loc` field holds `{listId, pos}` as one value, so a move is a single last-writer-wins write: two concurrent moves of the same card leave it in exactly one list on every replica, never duplicated and never half-moved. Order inside a list comes from fractional index keys (`pos`) with a random suffix, sorted by `(pos, id)`, so concurrent inserts at the same spot both survive in the same order everywhere. Title and description are `Y.Text`, so concurrent typing merges character by character. Archive is a flag, not a delete, so "archive while someone edits" keeps both. Proof: multi-client tests over real sockets assert convergence for move/move, move/rename, insert/insert, type/type and archive/edit races. Trade-offs in ADR 0003.

### 2. Reconnect and offline edits

Clients keep the document in IndexedDB. On reconnect the Yjs sync handshake exchanges state vectors and sends only what each side is missing, in both directions. Because Yjs updates are commutative and idempotent, replays and reordering are harmless. Proof: a test disconnects one client, edits on both sides, reconnects and asserts identical state; another restarts the server between edits.

### 3. WebSocket auth and per-board authorization

The browser never holds the API token. It asks the web server for a single-use ticket; the API checks the user's role on that board, stores a SHA-256 hash of a 256-bit random ticket with a 60 second expiry and returns it. The real-time server consumes the ticket atomically on upgrade, checks the Origin header against an allowlist and binds the socket to exactly one board room with the role from the ticket. Messages are only ever fanned out inside a room. Viewers' document writes are dropped. When membership changes or a board is deleted, the API sends `NOTIFY` and the real-time server closes the affected sockets, so the client must fetch a new ticket and the API decides again. Presence data is rewritten by the server with the authenticated identity, and a socket may only speak for its own Yjs client IDs. Proof: tests for wrong board, expired, reused and forged tickets, viewer writes, revocation, cross-board leakage and presence spoofing.

### 4. Socket message rate limiting

Token buckets per connection for document updates, presence updates and bytes, plus a cap on connections per user and a ticket issuance limit in the API. Over-limit messages are dropped with a notice; sustained abuse closes the socket with code 4008. Maximum frame size and maximum document size are enforced. Proof: tests flood a socket and assert drops, notices and disconnects while a well-behaved client on the same board is unaffected.

### 5. Persisting CRDT state and snapshots

Incoming updates are merged and appended to `board_doc_updates` in short batches. When the log grows past a threshold, or the room unloads, the server writes the full encoded state to `board_docs` and deletes the folded log rows in one transaction, and keeps a point-in-time copy in `board_doc_snapshots`. Loading a room is snapshot plus remaining log. Any update lost in a crash between batches is still held by connected clients and comes back in the next sync handshake. Proof: tests for load after restart, compaction equivalence and snapshot retention. Details in ADR 0006; limits in ADR 0007.

## Security baseline

- Rate limits per IP and per account on login and registration; per user on ticket issuance and comments.
- Tickets from a CSPRNG, hashed at rest, 60 second expiry, single use, bound to one board and user.
- Policies on every API endpoint (workspace and board roles); no endpoint returns data for a board the caller cannot see.
- Origin allowlist and authentication before the WebSocket upgrade completes.
- Server-side identity for presence; per-socket client ID ownership.
- Input validation on every request, size caps on socket frames, updates and documents; the web app renders all user text as text.
- Secrets only in env; no secrets committed.
- Tests prove each protection.

## Milestones

- [x] M0: repo skeleton, PLAN, ADRs, CI, auth (register, login, logout, me)
- [x] M1: workspaces, boards, members, roles and policies, real-time tickets (comment and activity endpoints landed here too)
- [x] M2: real-time server: ticket auth, rooms, Yjs sync, persistence and snapshots, rate limits, revocation; multi-client concurrency tests
- [x] M3: web app: auth, workspaces, board UI on Yjs with drag and drop, offline cache and reconnect (ADR 0008)
- [x] M4: presence and live cursors, comments, activity log
- [x] M5: two-browser Playwright e2e, Docker Compose, README, security review

## Moving the API into Next.js (branch `feat/nextjs-api`, ADR 0010)

The Laravel API moves into `web/`, with Postgres on a hosted server (first planned on Supabase, now Aiven). `realtime/` stays a separate Node service. `api/` stays in the repo, working, until the user decides what to do with it.

- [x] N0: ADR for data access, migrations, auth, pooling and signalling
- [x] N1: schema, migration runner, data layer, registration, login, logout, sessions, workspaces, members, roles
- [x] N2: boards, board members, comments, activity, tickets, NOTIFY signalling, scheduled clean-up
- [x] N3: `web/` on the in-app backend, realtime and e2e tests without Laravel, Docker Compose
- [x] N4: CI, README, deploy guide, security review, pull request
- [x] N5: dedicated Aiven database: connection budget, private CA, outage recovery, clean-up with `pg_cron`, tried on the real service (ADR 0011)
