# ADR 0006: Yjs state is stored as an update log plus compacted snapshots

Status: accepted (M2)

## Context

The real-time server holds each open board's document in memory. It must survive restarts and crashes, load quickly, and keep growth bounded. Writing the full encoded document on every keystroke is wasteful; writing every raw update makes loads slow.

## Decision

- **Append.** Incoming updates are buffered for a short debounce (300 ms by default), merged with `Y.mergeUpdates` and appended as one row to `board_doc_updates`. Writes for a room are serialized through one promise chain so rows land in order.
- **Compact.** When the log for a board reaches a threshold (200 rows by default, or 8 MB), when the room unloads after the last socket leaves, and on shutdown, the server encodes the whole document and, in one transaction, upserts `board_docs`, deletes log rows up to the current maximum id, inserts a copy into `board_doc_snapshots` and prunes snapshots beyond the newest 20. Rows appended after the state was encoded are not deleted, and replaying them is harmless because Yjs updates are idempotent.
- **Load.** Snapshot first, then the remaining log in id order, read by one SQL statement so both come from the same moment. Two statements would let another process (the old one, while a deploy overlaps) compact in between, and this one would miss the edits that moved from the log to the snapshot. They are applied in one Yjs transaction tagged so it is not re-persisted.
- **Project.** After each append the server rewrites the `board_lists` and `board_cards` projection for the API. The upsert only updates rows that already belong to the same board, so a malicious editor cannot take over another board's card id.
- **Failures.** If a write fails, the batch goes back into the buffer and is retried. Updates lost in a hard crash inside the debounce window are still held by connected clients (and their IndexedDB copies) and return in the next sync handshake.
- **Unload races.** A socket that arrives while a room is being written out waits for that write and then loads a fresh room, never the one being destroyed.

## Consequences

- Load cost is bounded by one snapshot plus at most a threshold's worth of rows.
- Snapshots allow manual recovery today; an in-app history and restore is listed as later work.
- Yjs garbage collection is on, so deleted content does not grow the document forever, but tombstone metadata still does. A document size cap (8 MB, ADR 0007) stops abuse.
