import { randomBytes } from "node:crypto";
import { request as httpRequest } from "node:http";
import { expect, test } from "@playwright/test";
import { type Account, accounts, boardFor, E2E } from "./support";

let owner: Account;
let outsider: Account;

test.beforeAll(() => {
  ({ owner, outsider } = accounts());
});

/** Raw WebSocket upgrade against the realtime server; resolves with the HTTP status (101 on success). */
function upgrade(path: string, origin: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: E2E.realtimePort,
      path,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        Origin: origin,
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
      },
    });
    req.on("upgrade", (_res, socket) => {
      socket.destroy();
      resolve(101);
    });
    req.on("response", (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

test("pages carry a Content-Security-Policy the browser enforces", async ({ page }) => {
  const response = await page.goto("/login");
  const csp = response!.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("object-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("connect-src 'self' ws://127.0.0.1:4474");
  expect(csp).not.toContain("unsafe-eval");

  // A script from another origin is refused by the browser.
  const violation = page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        document.addEventListener("securitypolicyviolation", (e) => resolve(e.violatedDirective), { once: true });
        const s = document.createElement("script");
        s.src = "https://cdn.example.com/x.js";
        document.head.append(s);
      }),
  );
  expect(await violation).toMatch(/^script-src/);
});

test("an outsider cannot open the board, get a ticket, or open a socket", async ({ page, request }) => {
  const { boardId } = await boardFor(owner, []);

  await page.goto("/login");
  await page.locator("#email").fill(outsider.email);
  await page.locator("#password").fill(outsider.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL("**/workspaces**");

  await page.goto(`/boards/${boardId}`);
  await expect(page.getByTestId("board")).toHaveCount(0);

  // Same-origin ticket request with a valid session still gets nothing: the API hides the board.
  const status = await page.evaluate(async (id) => (await fetch(`/boards/${id}/ticket`, { method: "POST" })).status, boardId);
  expect(status).toBe(404);

  // A cross-site POST to the ticket route is refused before the API is asked.
  const forged = await request.post(`/boards/${boardId}/ticket`, { headers: { Origin: "https://evil.example" } });
  expect(forged.status()).toBe(403);

  // The socket server refuses foreign origins, missing tickets and made-up tickets.
  expect(await upgrade(`/boards/${boardId}?ticket=${"a".repeat(64)}`, "https://evil.example")).toBe(403);
  expect(await upgrade(`/boards/${boardId}`, E2E.webUrl)).toBe(401);
  expect(await upgrade(`/boards/${boardId}?ticket=${"a".repeat(64)}`, E2E.webUrl)).toBe(401);
});
