# ADR 0007: Socket messages are limited per connection with token buckets

Status: accepted (M2)

## Context

Once a socket is open, HTTP rate limiting no longer applies. A buggy or hostile client can flood edits or presence updates, bloat the document, or amplify traffic to everyone else in the room.

## Decision

Per connection, three token buckets, checked before a message is decoded:

| Bucket | Default rate | Burst | Covers |
|---|---|---|---|
| Bytes | 256 KB/s | 1 MB | every inbound frame |
| Document | 40/s | 120 | sync step 1, step 2 and updates |
| Presence | 20/s | 40 | awareness updates |

Plus:

- Frames over 512 KB are refused by `ws` (close 1009); text frames and malformed messages close the socket (4400). Updates are decoded and validated before Yjs sees them, because Yjs logs and swallows malformed updates.
- A message over its limit is dropped and the client gets a `rate_limited` notice (itself limited to one per second). More than 50 drops in 10 seconds closes the socket with 4008.
- Each user may hold at most 20 sockets across all boards; upgrade attempts are limited per IP; the API limits ticket issuance to 30 a minute per user.
- Document writes stop with a `doc_too_large` notice once a board passes 8 MB. The limit is on the encoded document, not on traffic: the server adds up accepted bytes, which is never less than the real size, and encodes the document to correct that sum before it refuses anything. Near the limit it does so at most once a second and for at most a twentieth of the time. In between, a board may run over by an eighth (9 MB). Updates that only delete are taken up to 10 MB, or nobody could make room on a full board.
- When a full board has shrunk below 95% of the limit, the server sends sync step 1 again to every socket it refused, and they answer with the edits it does not have.
- The web client sends anything large in parts of about 128 KB, at most 192 KB/s after the first 512 KB (`web/src/lib/realtime/split-update.ts`). Every part is a valid Yjs update that is kept when it arrives, so a dropped connection resumes instead of starting over, and the frame limit stays at 512 KB. Text fields are limited to 20,000 characters, so no single piece comes near it. If one ever does, or the server closes with 1009 three times although the parts get smaller, the client stays connected, stops sending and says that the changes are only on this device.
- Presence and edits use separate buckets, so a cursor storm cannot block a real edit.

## Consequences

- Honest clients never hit these: the web client batches typing into Yjs transactions and throttles cursor updates.
- Limits are per process. With several real-time instances the per-user socket cap would need shared state; noted in ADR 0002.
- Dropping a document update means that client's replica is ahead of the server until its next sync handshake, which happens on reconnect. The client treats a `rate_limited` notice as a reason to reconnect after a backoff, so nothing is lost.
