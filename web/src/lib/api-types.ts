/** Shapes the API returns, shared by the server modules, pages and components. */

export type Me = { id: number; name: string; email: string };
export type WorkspaceRole = "owner" | "admin" | "member";
export type BoardRole = "admin" | "editor" | "viewer";

export type BoardSummary = {
  id: string;
  name: string;
  visibility: "workspace" | "private";
  workspace: { id: number; name: string };
  my_role: BoardRole | null;
  archived_at: string | null;
  created_at: string | null;
};

export type WorkspaceSummary = { id: number; name: string; my_role: WorkspaceRole };
export type WorkspaceDetail = { id: number; name: string; my_role: WorkspaceRole; boards: BoardSummary[] };
export type WorkspaceMember = { id: number; name: string; email: string; role: WorkspaceRole };
export type BoardMember = { id: number; name: string; role: BoardRole };

export type Ticket = { ticket: string; expires_at: string; role: BoardRole; user: { id: number; name: string } };
