export type Activity = {
  id: number;
  type: string;
  subject_id: string | null;
  data: Record<string, unknown>;
  user: { id: number; name: string } | null;
  created_at: string;
};

function s(value: unknown, fallback = "a card"): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 120) : fallback;
}

/**
 * One sentence per entry. Returned as plain text; React escapes it, so stored
 * titles can never become markup.
 */
export function describeActivity(a: Activity): string {
  const who = a.user?.name ?? "Someone";
  const d = a.data ?? {};
  switch (a.type) {
    case "card.created":
      return `${who} added "${s(d.title)}"${typeof d.list === "string" ? ` to ${s(d.list, "a list")}` : ""}`;
    case "card.moved":
      return `${who} moved "${s(d.title)}" from ${s(d.from, "a list")} to ${s(d.to, "a list")}`;
    case "card.renamed":
      return `${who} renamed a card to "${s(d.to)}"`;
    case "card.description_edited":
      return `${who} edited the description of "${s(d.title)}"`;
    case "card.archived":
      return `${who} archived "${s(d.title)}"`;
    case "card.restored":
      return `${who} restored "${s(d.title)}"`;
    case "card.deleted":
      return `${who} deleted a card`;
    case "list.created":
      return `${who} added the list "${s(d.title, "a list")}"`;
    case "list.renamed":
      return `${who} renamed a list to "${s(d.to, "a list")}"`;
    case "list.archived":
      return `${who} archived the list "${s(d.title, "a list")}"`;
    case "list.restored":
      return `${who} restored the list "${s(d.title, "a list")}"`;
    case "comment.added":
      return `${who} commented on "${s(d.card_title)}": ${s(d.excerpt, "")}`;
    case "member.added":
      return `${who} added ${s(d.name, "someone")} as ${s(d.role, "a member")}`;
    case "member.role_changed":
      return `${who} made ${s(d.name, "someone")} ${s(d.role, "a member")}`;
    case "member.removed":
      return `${who} removed ${s(d.name, "someone")} from the board`;
    case "board.renamed":
      return `${who} renamed the board to "${s(d.to, "something new")}"`;
    case "board.visibility_changed":
      return `${who} made the board ${d.to === "private" ? "private" : "visible to the workspace"}`;
    default:
      return `${who} changed the board`;
  }
}

export function timeAgo(iso: string, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 45) return "just now";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86_400)}d ago`;
}

/** Newest first, no duplicates (a live event can race the initial fetch). */
export function mergeActivities(current: Activity[], incoming: Activity[]): Activity[] {
  const byId = new Map<number, Activity>();
  for (const a of [...incoming, ...current]) if (!byId.has(a.id)) byId.set(a.id, a);
  return [...byId.values()].sort((a, b) => b.id - a.id);
}
