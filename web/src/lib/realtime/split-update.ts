import * as encoding from "lib0/encoding";
import * as Y from "yjs";

type Struct = Y.Item | Y.GC | Y.Skip;
type Queue = { structs: Struct[]; next: number; stuck: boolean };
type Section = { clock: number; count: number; bytes: Uint8Array[] };

/** Largest encoding of one deleted range: two varints of at most 8 bytes. */
const RANGE_BYTES = 16;

/**
 * Cuts a Yjs update into smaller valid updates of about `target` bytes. Applied
 * in order they give the same document, and every one can be applied at once
 * and kept, so a transfer that is cut off carries on where it stopped.
 *
 * Yjs has no public function for this (it can only trim the start of an
 * update), so this writes update format V1: per client a run of structs, then
 * the deleted ranges.
 *
 * `complete` is false when a single piece of content is over `max` bytes. That
 * piece, and whatever builds on it, is left out.
 */
export function splitUpdate(update: Uint8Array, target: number, max: number): { parts: Uint8Array[]; complete: boolean } {
  if (update.byteLength <= target) return { parts: [update], complete: true };

  const { structs, ds } = Y.decodeUpdate(update);
  const queues = new Map<number, Queue>();
  for (const struct of structs as Struct[]) {
    const queue = queues.get(struct.id.client);
    if (queue) queue.structs.push(struct);
    else queues.set(struct.id.client, { structs: [struct], next: 0, stuck: false });
  }

  const parts: Uint8Array[] = [];
  let sections = new Map<number, Section>();
  let size = 0;
  const flush = () => {
    if (sections.size > 0) parts.push(encodeStructs(sections));
    sections = new Map();
    size = 0;
  };

  // Yjs parks content whose origin or parent it has not seen, and would not
  // count it as received. So a client's run pauses until what it needs is out.
  const ready = (id: Y.ID | null): boolean => {
    const queue = id && queues.get(id.client);
    const head = queue && queue.structs[queue.next];
    return !head || id.clock < head.id.clock;
  };

  for (let progress = true; progress; ) {
    progress = false;
    for (const [client, queue] of queues) {
      while (!queue.stuck && queue.next < queue.structs.length) {
        const struct = queue.structs[queue.next]!;
        if (struct instanceof Y.Item && !(needs(struct, client).every(ready))) break;
        const encoder = new Y.UpdateEncoderV1();
        struct.write(encoder, 0);
        const bytes = encoder.toUint8Array();
        if (bytes.byteLength > max) {
          queue.stuck = true;
          break;
        }
        if (size > 0 && size + bytes.byteLength > target) flush();
        const section = sections.get(client);
        if (section) {
          section.count++;
          section.bytes.push(bytes);
        } else sections.set(client, { clock: struct.id.clock, count: 1, bytes: [bytes] });
        size += bytes.byteLength;
        queue.next++;
        progress = true;
      }
    }
  }
  flush();
  // Last, because a deletion can only be applied to content that has arrived.
  parts.push(...encodeDeletes(ds.clients, Math.max(1, Math.floor(target / RANGE_BYTES))));
  return { parts, complete: [...queues.values()].every((queue) => queue.next === queue.structs.length) };
}

/** Content of other clients this item refers to. Its own client's comes before it anyway. */
function needs(item: Y.Item, client: number): Y.ID[] {
  return [item.origin, item.rightOrigin, item.parent].filter((ref): ref is Y.ID => ref instanceof Y.ID && ref.client !== client);
}

function encodeStructs(sections: Map<number, Section>): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, sections.size);
  for (const [client, section] of sections) {
    encoding.writeVarUint(encoder, section.count);
    encoding.writeVarUint(encoder, client);
    encoding.writeVarUint(encoder, section.clock);
    for (const bytes of section.bytes) encoding.writeUint8Array(encoder, bytes);
  }
  encoding.writeVarUint(encoder, 0); // no deletions
  return encoding.toUint8Array(encoder);
}

function encodeDeletes(clients: Map<number, Array<{ clock: number; len: number }>>, rangesPerPart: number): Uint8Array[] {
  const parts: Uint8Array[] = [];
  let batch: Array<[number, Array<{ clock: number; len: number }>]> = [];
  let count = 0;
  const flush = () => {
    if (batch.length === 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // no structs
    encoding.writeVarUint(encoder, batch.length);
    for (const [client, ranges] of batch) {
      encoding.writeVarUint(encoder, client);
      encoding.writeVarUint(encoder, ranges.length);
      for (const range of ranges) {
        encoding.writeVarUint(encoder, range.clock);
        encoding.writeVarUint(encoder, range.len);
      }
    }
    parts.push(encoding.toUint8Array(encoder));
    batch = [];
    count = 0;
  };
  for (const [client, ranges] of clients) {
    for (let from = 0; from < ranges.length; ) {
      const some = ranges.slice(from, from + rangesPerPart - count);
      batch.push([client, some]);
      from += some.length;
      count += some.length;
      if (count >= rangesPerPart) flush();
    }
  }
  flush();
  return parts;
}
