import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Browser, type BrowserContext, expect, type Page, type WebSocketRoute } from "@playwright/test";

export const E2E = {
  apiUrl: "http://127.0.0.1:8474/api/v1",
  webUrl: "http://127.0.0.1:3474",
  realtimePort: 4474,
};

export const ACCOUNTS_FILE = "test-results/e2e-accounts.json";

export type Account = { id: number; name: string; email: string; password: string; token: string };
type Accounts = Record<"ada" | "grace" | "owner" | "outsider", Account>;

/** Accounts registered by global-setup.ts. */
export function accounts(): Accounts {
  return JSON.parse(readFileSync(ACCOUNTS_FILE, "utf8")) as Accounts;
}

async function api<T>(method: string, path: string, token: string | null, body?: unknown): Promise<T> {
  const response = await fetch(`${E2E.apiUrl}${path}`, {
    method,
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`${method} ${path} failed with ${response.status}: ${await response.text()}`);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/** A fresh account with a random password (never hardcoded), registered through the real API. */
export async function register(name: string): Promise<Account> {
  const email = `${name.toLowerCase()}-${randomBytes(6).toString("hex")}@e2e.test`;
  const password = `Pw${randomBytes(12).toString("hex")}9`;
  const res = await api<{ token: string; user: { id: number } }>("POST", "/auth/register", null, {
    name,
    email,
    password,
    device_name: "e2e",
  });
  return { id: res.user.id, name, email, password, token: res.token };
}

/** Workspace owned by `owner` with `others` as members, and one workspace-visible board. */
export async function boardFor(owner: Account, others: Account[]): Promise<{ workspaceId: number; boardId: string }> {
  const ws = await api<{ data: { id: number } }>("POST", "/workspaces", owner.token, { name: `E2E ${randomBytes(3).toString("hex")}` });
  for (const other of others) {
    await api("POST", `/workspaces/${ws.data.id}/members`, owner.token, { email: other.email, role: "member" });
  }
  const board = await api<{ data: { id: string } }>("POST", `/workspaces/${ws.data.id}/boards`, owner.token, { name: "Launch plan" });
  return { workspaceId: ws.data.id, boardId: board.data.id };
}

export async function removeFromWorkspace(owner: Account, workspaceId: number, member: Account): Promise<void> {
  await api("DELETE", `/workspaces/${workspaceId}/members/${member.id}`, owner.token);
}

/** Signs in through the real login form in its own browser context (own cookies, own IndexedDB). */
export type Network = { offline(): Promise<void>; online(): Promise<void> };

/**
 * Lets a test pull the network cable. Context.setOffline alone blocks new
 * requests but leaves an open WebSocket alone, so board sockets are routed
 * through Playwright and closed by hand while offline.
 */
async function networkSwitch(context: BrowserContext): Promise<Network> {
  let down = false;
  const open = new Set<WebSocketRoute>();
  await context.routeWebSocket(/\/boards\//, (ws) => {
    if (down) return void ws.close({ code: 1001, reason: "offline" });
    ws.connectToServer();
    open.add(ws);
  });
  return {
    async offline() {
      down = true;
      await context.setOffline(true);
      for (const ws of open) await ws.close({ code: 1001, reason: "offline" }).catch(() => undefined);
      open.clear();
    },
    async online() {
      down = false;
      await context.setOffline(false);
    },
  };
}

export async function openBoardAs(
  browser: Browser,
  account: Account,
  boardId: string,
  { viaLoginForm = false }: { viaLoginForm?: boolean } = {},
): Promise<{ context: BrowserContext; page: Page; net: Network }> {
  const context = await browser.newContext();
  const net = await networkSwitch(context);
  const page = await context.newPage();
  if (viaLoginForm) {
    await page.goto(`/login?next=${encodeURIComponent(`/boards/${boardId}`)}`);
    await page.locator("#email").fill(account.email);
    await page.locator("#password").fill(account.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(`**/boards/${boardId}`);
  } else {
    // Reuse the token from registration as the httpOnly session cookie, so the
    // suite stays under the API's 5 sign-ins per minute per account and IP.
    await context.addCookies([{ name: "bs_session", value: account.token, url: E2E.webUrl, httpOnly: true, sameSite: "Lax" }]);
    await page.goto(`/boards/${boardId}`);
  }
  await expect(page.getByTestId("connection-status")).toHaveAttribute("data-status", "live");
  return { context, page, net };
}

export function list(page: Page, title: string) {
  return page.getByRole("region", { name: `List ${title}` });
}

export async function addList(page: Page, title: string): Promise<void> {
  await page.getByLabel("New list title").fill(title);
  await page.getByRole("button", { name: "Add list" }).click();
  await expect(list(page, title)).toBeVisible();
}

export async function addCard(page: Page, listTitle: string, title: string): Promise<void> {
  const input = page.getByLabel(`New card in ${listTitle}`);
  await input.fill(title);
  await input.press("Enter");
  await expect(cardTile(page, title)).toBeVisible();
}

export function cardTile(page: Page, title: string) {
  return page.locator("[data-card-id]").filter({ hasText: title });
}

/** Card titles in a list, top to bottom. */
export async function cardsIn(page: Page, listTitle: string): Promise<string[]> {
  return (await list(page, listTitle).locator("[data-card-id] > span:first-child").allTextContents()).map((t) => t.trim());
}
