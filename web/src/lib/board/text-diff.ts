import type * as Y from "yjs";

/**
 * Binds a plain <input>/<textarea> to a Y.Text without a rich editor. Local
 * edits become the smallest delete+insert (common prefix and suffix trimmed),
 * so concurrent typing elsewhere in the text is preserved. Remote edits move
 * the caret through the Yjs delta so it stays where the user was typing.
 */

export type Splice = { index: number; remove: number; insert: string };

export function diff(before: string, after: string): Splice | null {
  if (before === after) return null;
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before[start] === after[start]) start++;

  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  return { index: start, remove: endBefore - start, insert: after.slice(start, endAfter) };
}

export function applyLocalEdit(ytext: Y.Text, after: string, maxLength: number, origin: unknown): void {
  const splice = diff(ytext.toString(), after.slice(0, maxLength));
  if (!splice) return;
  const doc = ytext.doc;
  const run = () => {
    if (splice.remove > 0) ytext.delete(splice.index, splice.remove);
    if (splice.insert) ytext.insert(splice.index, splice.insert);
  };
  if (doc) doc.transact(run, origin);
  else run();
}

type Delta = Array<{ retain?: number; insert?: unknown; delete?: number }>;

/**
 * Where a caret at `index` ends up after a remote change described by `delta`.
 * Positions are walked in the old text: retain and delete consume old
 * characters, inserts do not. Text inserted exactly at the caret stays after it.
 */
export function transformIndex(index: number, delta: Delta): number {
  let pos = 0;
  let shift = 0;
  for (const op of delta) {
    if (pos > index) break;
    if (op.retain !== undefined) {
      pos += op.retain;
    } else if (op.insert !== undefined) {
      if (pos < index) shift += typeof op.insert === "string" ? op.insert.length : 1;
    } else if (op.delete !== undefined) {
      if (pos < index) shift -= Math.min(op.delete, index - pos);
      pos += op.delete;
    }
  }
  return Math.max(0, index + shift);
}
