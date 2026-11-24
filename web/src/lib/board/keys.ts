import { generateKeyBetween } from "fractional-indexing";

/**
 * Fractional index keys with two random characters appended, so two people
 * inserting at the same spot almost never produce the same key (ADR 0003).
 * Sorting by (pos, id) keeps order identical everywhere even if they do.
 */
const JITTER = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function randomChar(random: () => number): string {
  return JITTER[Math.floor(random() * JITTER.length)]!;
}

export function keyBetween(before: string | null, after: string | null, random: () => number = Math.random): string {
  // Equal neighbours (a rare collision) have nothing between them; place after both.
  if (before !== null && after !== null && before >= after) after = null;
  const base = generateKeyBetween(before, after);
  const jittered = base + randomChar(random) + randomChar(random);
  return (before === null || jittered > before) && (after === null || jittered < after) ? jittered : base;
}
