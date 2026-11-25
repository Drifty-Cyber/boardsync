# ADR 0008: Browser sync client, offline cache and local data hygiene

Status: accepted (M3)

## Context

The browser needs a Yjs provider that understands this server's tickets, close codes and notices (ADR 0004, ADR 0007), keeps working offline, and does not leave board contents behind on shared machines.

## Decision

- **Own provider.** `web/src/lib/realtime/connection.ts` (about 300 lines) instead of `y-websocket`'s client. Every connection attempt fetches a fresh single-use ticket from a same-origin route. Close codes drive behaviour: 4001/4003 reconnect within half a second (the API decides again), 4004 stops for good, 4008/4009 back off 10 to 20 seconds, anything else backs off exponentially with full jitter up to 30 seconds. A `rate_limited` notice schedules a client-side resync (close 4100 and reconnect) so updates the server dropped are resent by the handshake. `start()`/`stop()` are idempotent and guarded by a generation counter, so React StrictMode's double effects cannot open two sockets.
- **Offline cache.** `y-indexeddb` stores each board in its own database, named `boardsync:<userId>:<boardId>`, so two accounts on one browser never share a cache. Edits made offline sit in the document and IndexedDB; the next sync handshake exchanges them. The board renders from the cache before the network answers.
- **Local data hygiene.** Database names are also recorded in localStorage. Signing out wipes every Boardsync database (via `indexedDB.databases()` and the registry). Losing access (the API answers 404 for a ticket) or a deleted board wipes that board's database. Other ticket failures (403 from the same-origin check, 5xx, network) are retried, never treated as lost access, so a misconfigured proxy cannot destroy offline edits.
- **Text editing.** Plain `<input>`/`<textarea>` bound to `Y.Text` by a minimal diff (common prefix and suffix), and the caret is moved through remote deltas, so concurrent typing merges without a rich-text editor. Remote text is rendered synchronously (`flushSync`) with the caret restored in the same tick; M5 e2e found that deferring it let keystrokes land at the end of the field.
- **Drag and drop.** Native HTML5 drag and drop computes a slot from element midpoints. The card dialog also offers "move to list and position" controls, so every move is possible from the keyboard.

## Consequences

- No third-party provider to audit, at the cost of owning reconnect logic (unit tested with a fake socket).
- A user who signs out by closing the browser, rather than with the Sign out button, leaves their cache until the next sign-out on that browser; the server never sends a board's data to anyone without a valid ticket, so the risk is limited to someone with access to the same OS account.
- Undo/redo is not implemented (`Y.UndoManager` scoped to the local origin is the natural next step).

## Update (M4): presence

- Each tab publishes `{ cursor, selection: { cardId, field } }` through Yjs awareness. Cursor positions are in board content coordinates (so they scroll with the board) and throttled to about 15 a second, under the server's presence limit (ADR 0007).
- Received presence is validated again in the browser (`lib/realtime/presence.ts`): colours must be `#rrggbb`, names are rendered as text, ids must be UUIDs, even though the server already rewrote the identity.
- Comments and activity use same-origin route handlers that proxy to the API with the httpOnly session; mutating routes check that `Origin` matches the `Host` the browser used. Live updates arrive as server events on the board socket (`comments_changed`, `activity`) and trigger a refetch or a merge by id.
