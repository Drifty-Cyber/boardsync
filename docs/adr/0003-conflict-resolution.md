# ADR 0003: Yjs CRDT for convergence, fractional index keys for order

Status: accepted (M0)

## Context

Two users can move, rename, reorder or archive the same card at the same moment, and a user can edit for an hour offline. The brief allowed either a CRDT or fractional indexing with server-authoritative ordering.

**Server-authoritative ordering** (every op goes to the server, which assigns positions and versions) is simple to reason about but has no good answer for offline editing: every queued op needs a rebase rule, text edits need operational transform, and a client cannot treat its own change as final until the server replies.

**A CRDT alone** has its own trap for kanban: if a list is a `Y.Array` of card ids, a move is delete plus insert, and two concurrent moves of the same card produce two copies.

## Decision

Use both, each for what it is good at.

- One Yjs document per board, with top-level maps `lists` and `cards` keyed by UUID.
- A card is a `Y.Map` with `title` and `description` as `Y.Text` (character-level merge), `archived` as a boolean, and `loc` as one plain object `{listId, pos}`. Writing `loc` is a single last-writer-wins register (Yjs breaks ties deterministically by client id), so a concurrent move/move leaves the card in exactly one list on every replica. A concurrent move and rename touch different keys, so both apply.
- Order within a list is a fractional index key (`fractional-indexing`, base 62) plus two random characters, sorted by `(pos, id)`. Two users inserting at the same spot get different keys; if they ever collide, the id tie-break still gives every replica the same order. Siblings are never renumbered, so a reorder writes one card.
- Archive is a flag, never a delete of the map entry, so an edit made while someone archives the card is kept and visible on restore. Hard deletion is not offered in the MVP.
- Every reader treats the document as untrusted input: it validates the shape and skips malformed entries, because any editor can write anything into the CRDT.

## Consequences

- Offline edits and reconnects need no special code beyond the Yjs handshake; Yjs updates are commutative, associative and idempotent.
- Last-writer-wins on `loc` means one of two simultaneous moves "loses". That is the expected behaviour (the card ends up where someone put it) and both users see the same result within one round trip.
- Keys grow slowly when users insert repeatedly between the same two cards. Fine at kanban sizes; a rebalance could rewrite keys for one list if it ever matters.
- Yjs keeps tombstones, so documents grow over time. Compaction (ADR 0006) keeps load time bounded, and a document size cap stops abuse.
