"use client";

import { useActionState } from "react";
import { buttonClass, Field, FormError, inputClass } from "@/components/ui";
import { addWorkspaceMember, createBoard, createWorkspace, type FormState } from "./actions";

export function CreateWorkspaceForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(createWorkspace, {});
  return (
    <form action={action} className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <div className="flex-1">
        <Field id="workspace-name" name="name" label="Name" required maxLength={80} error={state.fieldErrors?.name} />
      </div>
      <button type="submit" disabled={pending} className={buttonClass}>
        Create workspace
      </button>
      <FormError message={state.error} />
    </form>
  );
}

export function CreateBoardForm({ workspaceId }: { workspaceId: number }) {
  const [state, action, pending] = useActionState<FormState, FormData>(createBoard, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="workspace_id" value={workspaceId} />
      <Field id="board-name" name="name" label="Board name" required maxLength={80} error={state.fieldErrors?.name} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="board-visibility" className="text-sm font-medium">
          Who can open it
        </label>
        <select id="board-visibility" name="visibility" className={inputClass} defaultValue="workspace">
          <option value="workspace">Everyone in the workspace</option>
          <option value="private">Only people I add</option>
        </select>
      </div>
      <FormError message={state.error} />
      <button type="submit" disabled={pending} className={buttonClass}>
        Create board
      </button>
    </form>
  );
}

export function AddMemberForm({ workspaceId, canGrantAdmin }: { workspaceId: number; canGrantAdmin: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(addWorkspaceMember, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="workspace_id" value={workspaceId} />
      <Field id="member-email" name="email" type="email" label="Email of an existing Boardsync user" required error={state.fieldErrors?.email} />
      <select name="role" aria-label="Role" className={inputClass} defaultValue="member">
        <option value="member">Member</option>
        {canGrantAdmin && <option value="admin">Admin</option>}
      </select>
      <FormError message={state.error} />
      {state.ok && <p className="text-sm text-green-700">Added.</p>}
      <button type="submit" disabled={pending} className={buttonClass}>
        Add member
      </button>
    </form>
  );
}
