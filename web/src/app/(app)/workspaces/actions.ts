"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { call, firstErrors, type BoardSummary } from "@/lib/api";
import { requireToken } from "@/lib/auth";
import { positiveId } from "@/lib/safe-path";

export type FormState = { error?: string; fieldErrors?: Record<string, string>; ok?: boolean };

function text(formData: FormData, key: string, max: number): string {
  return String(formData.get(key) ?? "").trim().slice(0, max);
}

function errorState(error: { status: number; message: string; fieldErrors?: Record<string, string[]> }): FormState {
  if (error.status === 429) return { error: "Slow down a little and try again." };
  if (error.status === 403) return { error: "You do not have permission to do that." };
  return { error: error.fieldErrors ? undefined : error.message, fieldErrors: firstErrors(error) };
}

export async function createWorkspace(_prev: FormState, formData: FormData): Promise<FormState> {
  const token = await requireToken("/workspaces");
  const name = text(formData, "name", 80);
  if (!name) return { fieldErrors: { name: "Give it a name." } };

  const result = await call<{ data: { id: number } }>(token, "POST", "/workspaces", { name });
  if (!result.ok) return errorState(result.error);
  redirect(`/workspaces/${result.data.data.id}`);
}

export async function createBoard(_prev: FormState, formData: FormData): Promise<FormState> {
  const workspaceId = positiveId(String(formData.get("workspace_id") ?? ""));
  if (!workspaceId) return { error: "Unknown workspace." };
  const token = await requireToken(`/workspaces/${workspaceId}`);
  const name = text(formData, "name", 80);
  const visibility = formData.get("visibility") === "private" ? "private" : "workspace";
  if (!name) return { fieldErrors: { name: "Give it a name." } };

  const result = await call<{ data: BoardSummary }>(token, "POST", `/workspaces/${workspaceId}/boards`, { name, visibility });
  if (!result.ok) return errorState(result.error);
  redirect(`/boards/${result.data.data.id}`);
}

export async function addWorkspaceMember(_prev: FormState, formData: FormData): Promise<FormState> {
  const workspaceId = positiveId(String(formData.get("workspace_id") ?? ""));
  if (!workspaceId) return { error: "Unknown workspace." };
  const token = await requireToken(`/workspaces/${workspaceId}`);
  const email = text(formData, "email", 254);
  const role = formData.get("role") === "admin" ? "admin" : "member";

  const result = await call(token, "POST", `/workspaces/${workspaceId}/members`, { email, role });
  if (!result.ok) return errorState(result.error);
  revalidatePath(`/workspaces/${workspaceId}`);
  return { ok: true };
}

export async function removeWorkspaceMember(formData: FormData): Promise<void> {
  const workspaceId = positiveId(String(formData.get("workspace_id") ?? ""));
  const userId = positiveId(String(formData.get("user_id") ?? ""));
  if (!workspaceId || !userId) return;
  const token = await requireToken(`/workspaces/${workspaceId}`);
  await call(token, "DELETE", `/workspaces/${workspaceId}/members/${userId}`);
  revalidatePath(`/workspaces/${workspaceId}`);
}

export async function changeWorkspaceRole(formData: FormData): Promise<void> {
  const workspaceId = positiveId(String(formData.get("workspace_id") ?? ""));
  const userId = positiveId(String(formData.get("user_id") ?? ""));
  if (!workspaceId || !userId) return;
  const role = formData.get("role") === "admin" ? "admin" : "member";
  const token = await requireToken(`/workspaces/${workspaceId}`);
  await call(token, "PATCH", `/workspaces/${workspaceId}/members/${userId}`, { role });
  revalidatePath(`/workspaces/${workspaceId}`);
}
