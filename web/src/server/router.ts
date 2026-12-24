import "server-only";
import * as auth from "./auth";
import * as boards from "./boards";
import * as comments from "./comments";
import { isUnavailable } from "./db";
import { type ApiRequest, type ApiResponse, type Context, HttpError, notFound } from "./http";
import { enforce, type Limit, limits } from "./rate-limit";
import * as workspaces from "./workspaces";

/**
 * Every API endpoint, in one table (the counterpart of api/routes/api.php).
 * Pages and actions reach it through `call` in lib/api.ts without a network
 * hop; /api/v1 serves the same table over HTTP to clients with a bearer token.
 */
type Handler = (c: Context) => Promise<ApiResponse>;
type Route = { method: string; pattern: RegExp; handler: Handler; limit?: (userId: number) => Limit[] };

const SEGMENTS: Record<string, string> = {
  ":id": "([1-9]\\d{0,11})",
  ":uuid": "([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})",
};

function route(method: string, path: string, handler: Handler, limit?: Route["limit"]): Route {
  return { method, pattern: new RegExp(`^${path.replace(/:\w+/g, (name) => SEGMENTS[name]!)}$`), handler, limit };
}

/** No session needed. These two apply their own limits, per address and per account. */
const PUBLIC: Record<string, (req: ApiRequest) => Promise<ApiResponse>> = {
  "POST /auth/register": auth.register,
  "POST /auth/login": auth.login,
};

/** A valid session is required for everything here, before the handler runs. */
const ROUTES: Route[] = [
  route("GET", "/auth/me", auth.me),
  route("POST", "/auth/logout", auth.logout),

  route("GET", "/workspaces", workspaces.index),
  route("POST", "/workspaces", workspaces.store, limits.workspaceCreate),
  route("GET", "/workspaces/:id", workspaces.show),
  route("PATCH", "/workspaces/:id", workspaces.update),
  route("DELETE", "/workspaces/:id", workspaces.destroy),
  route("GET", "/workspaces/:id/members", workspaces.members),
  route("POST", "/workspaces/:id/members", workspaces.addMember, limits.memberAdd),
  route("PATCH", "/workspaces/:id/members/:id", workspaces.updateMember),
  route("DELETE", "/workspaces/:id/members/:id", workspaces.removeMember),
  route("POST", "/workspaces/:id/boards", boards.store, limits.boardCreate),

  route("GET", "/boards/:uuid", boards.show),
  route("PATCH", "/boards/:uuid", boards.update),
  route("DELETE", "/boards/:uuid", boards.destroy),
  route("GET", "/boards/:uuid/members", boards.members),
  route("POST", "/boards/:uuid/members", boards.addMember, limits.memberAdd),
  route("PATCH", "/boards/:uuid/members/:id", boards.updateMember),
  route("DELETE", "/boards/:uuid/members/:id", boards.removeMember),
  route("POST", "/boards/:uuid/realtime-ticket", boards.issueTicket, limits.realtimeTicket),
  route("GET", "/boards/:uuid/activity", comments.activity),
  route("GET", "/boards/:uuid/cards/:uuid/comments", comments.index),
  route("POST", "/boards/:uuid/cards/:uuid/comments", comments.store, limits.comments),
  route("DELETE", "/boards/:uuid/comments/:id", comments.destroy),
];

async function respond(req: ApiRequest): Promise<ApiResponse> {
  const open = PUBLIC[`${req.method} ${req.path}`];
  if (open) return open(req);

  for (const { method, pattern, handler, limit } of ROUTES) {
    if (method !== req.method) continue;
    const match = pattern.exec(req.path);
    if (!match) continue;
    const user = await auth.authenticate(req.token);
    await enforce([...limits.api(user.id), ...(limit?.(user.id) ?? [])]);
    // Ids are compared and announced in lower case everywhere.
    return handler({ ...req, user, params: match.slice(1).map((p) => p.toLowerCase()) });
  }
  throw notFound();
}

/** Never throws: expected failures keep their status, anything else is logged and hidden. */
export async function dispatch(req: ApiRequest): Promise<ApiResponse> {
  try {
    return await respond(req);
  } catch (error) {
    if (error instanceof HttpError) {
      return { status: error.status, body: { message: error.message, ...(error.errors ? { errors: error.errors } : {}) }, headers: error.headers };
    }
    // The path holds only ids. Bodies, tokens and query values are never logged.
    console.error(`${req.method} ${req.path} failed:`, error instanceof Error ? error.message : "unknown error");
    // Clients retry on 503. Pools reconnect by themselves once the database is back.
    if (isUnavailable(error)) return { status: 503, body: { message: "The service is temporarily unavailable. Try again shortly." }, headers: { "Retry-After": "30" } };
    return { status: 500, body: { message: "Server Error" } };
  }
}
