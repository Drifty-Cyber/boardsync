"use client";

import { useActionState } from "react";
import { buttonClass, Field, FormError, inputClass } from "@/components/ui";
import { addBoardMember, type SettingsState, updateBoard } from "./actions";

export function BoardSettingsForm({ boardId, name, visibility }: { boardId: string; name: string; visibility: string }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(updateBoard, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="board_id" value={boardId} />
      <Field id="board-name" name="name" label="Name" required maxLength={80} defaultValue={name} error={state.fieldErrors?.name} />
      <label htmlFor="board-visibility" className="text-sm font-medium">
        Who can open it
      </label>
      <select id="board-visibility" name="visibility" defaultValue={visibility} className={inputClass}>
        <option value="workspace">Everyone in the workspace</option>
        <option value="private">Only people added below (and workspace admins)</option>
      </select>
      <FormError message={state.error} />
      {state.ok && <p className="text-sm text-green-700">Saved.</p>}
      <button type="submit" disabled={pending} className={buttonClass}>
        Save
      </button>
    </form>
  );
}

export function AddBoardMemberForm({ boardId }: { boardId: string }) {
  const [state, action, pending] = useActionState<SettingsState, FormData>(addBoardMember, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="board_id" value={boardId} />
      <Field id="board-member-email" name="email" type="email" label="Email of a workspace member" required error={state.fieldErrors?.email} />
      <select name="role" aria-label="Board role" defaultValue="editor" className={inputClass}>
        <option value="viewer">Viewer (read only)</option>
        <option value="editor">Editor</option>
        <option value="admin">Admin</option>
      </select>
      <FormError message={state.error} />
      {state.ok && <p className="text-sm text-green-700">Added.</p>}
      <button type="submit" disabled={pending} className={buttonClass}>
        Add to board
      </button>
    </form>
  );
}
