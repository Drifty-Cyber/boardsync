import { expect, type Page, test } from "@playwright/test";
import { accounts, E2E } from "./support";

const copy = (page: Page, side: 0 | 1) => page.getByTestId(`copy-${side}`);
const cards = (page: Page, side: 0 | 1, list: string) => copy(page, side).getByRole("list", { name: list }).getByRole("button");

async function openDemo(page: Page) {
  await page.goto("/");
  await page.getByRole("heading", { name: "Take one copy offline" }).scrollIntoViewIfNeeded();
  await expect(copy(page, 1)).toBeVisible();
}

test("the demo merges two copies by keyboard and mouse, without any network traffic", async ({ page }) => {
  await openDemo(page);
  const sockets: string[] = [];
  const requests: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  page.on("request", (r) => {
    if (["fetch", "xhr", "websocket", "eventsource", "ping"].includes(r.resourceType()) && !r.url().includes("_rsc=")) requests.push(r.url());
  });

  // Keyboard: the focused card moves with the arrows and keeps focus.
  const tables = copy(page, 0).getByRole("button", { name: "Tables", exact: true });
  await tables.focus();
  await page.keyboard.press("ArrowRight");
  await expect(cards(page, 1, "Doing")).toHaveText([/^Tables/, /^Crates/]);
  await expect(tables).toBeFocused();

  // Offline: a real mouse drag in one copy, the clash button's kind of conflict in both.
  await copy(page, 1).getByRole("button", { name: "Go offline" }).click();
  await copy(page, 1).getByRole("button", { name: "Tea urn", exact: true }).dragTo(copy(page, 1).getByRole("button", { name: "Hall key", exact: true }));
  await expect(copy(page, 1)).toContainText("Offline, 1 change waiting");
  await expect(cards(page, 0, "To do")).toHaveText(["Posters", "Tea urn"]);
  await tables.focus();
  await page.keyboard.press("ArrowRight");

  await copy(page, 1).getByRole("button", { name: "Reconnect" }).click();
  await expect(page.getByTestId("demo-status")).toHaveText("Merged 1 change from Ines and 1 change from Tobi. Both copies match.");
  for (const side of [0, 1] as const) {
    await expect(cards(page, side, "Done")).toHaveCount(3);
    await expect(cards(page, side, "To do")).toHaveText(["Posters"]);
  }

  await page.getByRole("button", { name: "Set up a clash for me" }).click();
  await copy(page, 1).getByRole("button", { name: "Reconnect" }).click();
  await expect(page.getByTestId("demo-status")).toContainText('Both moved "Posters", so one move won');
  await expect(copy(page, 0).getByRole("button", { name: "Posters", exact: true })).toHaveCount(1);

  expect(sockets).toEqual([]);
  expect(requests).toEqual([]);
});

test("the landing page offers sign-up to visitors and boards to people signed in", async ({ page, context }) => {
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Create an account" }).first()).toHaveAttribute("href", "/register");
  await expect(page.getByRole("link", { name: "Sign in" }).first()).toHaveAttribute("href", "/login");

  await context.addCookies([{ name: "bs_session", value: accounts().ada.token, url: E2E.webUrl, httpOnly: true, sameSite: "Lax" }]);
  await page.goto("/");
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveCount(0);
  await page.getByRole("link", { name: "Open your boards" }).first().click();
  await expect(page).toHaveURL(/\/workspaces$/);
});

test("the landing page never scrolls sideways", async ({ page }) => {
  for (const width of [320, 375, 768, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    await openDemo(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
});
