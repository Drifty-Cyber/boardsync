export const CARD_MIME = "application/x-boardsync-card";
export const LIST_MIME = "application/x-boardsync-list";

/**
 * Index among `elements` (skipping the dragged one) where a drop at `point`
 * lands: before the first element whose midpoint is past the pointer.
 */
export function dropIndex(elements: Element[], point: number, axis: "x" | "y", skipId?: string, idAttr = "data-id"): number {
  const candidates = elements.filter((el) => el.getAttribute(idAttr) !== skipId);
  const index = candidates.findIndex((el) => {
    const r = el.getBoundingClientRect();
    return axis === "y" ? point < r.top + r.height / 2 : point < r.left + r.width / 2;
  });
  return index === -1 ? candidates.length : index;
}
