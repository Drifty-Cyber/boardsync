"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { call, firstErrors } from "@/lib/api";
import { requireToken } from "@/lib/auth";
import { isUuid, positiveId } from "@/lib/safe-path";

export type SettingsState = { error?: string; fieldErrors?: Record<string, string>; ok?: boolean };

const ROLES = ["admin", "editor", "viewer"] as const;
type Role = (typeof ROLES)[number];
const role = (v: FormDataEntryValue | null): Role => (ROLES.includes(v as Role) ? (v as Role) : "viewer");

function boardId(formData: FormData): string | null {
  const id = String(formData.get("board_id") ?? "");
  return isUuid(id) ? id : null;
}

export async function updateBoard(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const id = boardId(formData);
  if (!id) return { error: "Unknown board." };
  const token = await requireToken(`/boards/${id}/settings`);
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const visibility = formData.get("visibility") === "private" ? "private" : "workspace";

  const result = await call(token, "PATCH", `/boards/${id}`, { name, visibility });
  if (!result.ok) return { error: result.error.status === 403 ? "Only board admins can change settings." : result.error.message, fieldErrors: firstErrors(result.error) };
  revalidatePath(`/boards/${id}/settings`);
  return { ok: true };
}

export async function addBoardMember(_prev: SettingsState, formData: FormData): Promise<SettingsState> {
  const id = boardId(formData);
  if (!id) return { error: "Unknown board." };
  const token = await requireToken(`/boards/${id}/settings`);
  const email = String(formData.get("email") ?? "").trim().slice(0, 254);

  const result = await call(token, "POST", `/boards/${id}/members`, { email, role: role(formData.get("role")) });
  if (!result.ok) {
    if (result.error.status === 429) return { error: "Slow down a little and try again." };
    return { error: result.error.fieldErrors ? undefined : result.error.message, fieldErrors: firstErrors(result.error) };
  }
  revalidatePath(`/boards/${id}/settings`);
  return { ok: true };
}

export async function changeBoardMember(formData: FormData): Promise<void> {
  const id = boardId(formData);
  const userId = positiveId(String(formData.get("user_id") ?? ""));
  if (!id || !userId) return;
  const token = await requireToken(`/boards/${id}/settings`);
  if (formData.get("intent") === "remove") await call(token, "DELETE", `/boards/${id}/members/${userId}`);
  else await call(token, "PATCH", `/boards/${id}/members/${userId}`, { role: role(formData.get("role")) });
  revalidatePath(`/boards/${id}/settings`);
}

export async function deleteBoard(formData: FormData): Promise<void> {
  const id = boardId(formData);
  const workspaceId = positiveId(String(formData.get("workspace_id") ?? ""));
  if (!id || formData.get("confirm") !== "delete") return;
  const token = await requireToken(`/boards/${id}/settings`);
  const result = await call(token, "DELETE", `/boards/${id}`);
  if (result.ok) redirect(workspaceId ? `/workspaces/${workspaceId}` : "/workspaces");
}
