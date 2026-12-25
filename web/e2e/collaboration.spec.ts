import { expect, test } from "@playwright/test";
import { type Account, accounts, addCard, addList, boardFor, cardsIn, cardTile, list, openBoardAs, removeFromWorkspace } from "./support";

/**
 * Two real browsers, two accounts, one board: every edit goes through the
 * Next.js app, the realtime server and Postgres exactly as in production.
 * Each test gets its own workspace and board.
 */

let ada: Account;
let grace: Account;

// Read lazily: spec files are collected before global setup has run.
test.beforeAll(() => {
  ({ ada, grace } = accounts());
});

test("edits, presence and comments reach the other browser live", async ({ browser }) => {
  const { boardId } = await boardFor(ada, [grace]);
  const a = await openBoardAs(browser, ada, boardId, { viaLoginForm: true });
  const b = await openBoardAs(browser, grace, boardId, { viaLoginForm: true });

  await expect(a.page.getByTestId("presence")).toContainText("1 other viewing");
  await expect(b.page.getByTestId("presence").getByLabel("Ada")).toBeVisible();

  await addList(a.page, "Todo");
  await addCard(a.page, "Todo", "Write the brief");
  await expect(cardTile(b.page, "Write the brief")).toBeVisible();

  // Remote cursor follows Ada's mouse.
  await a.page.getByTestId("board").hover({ position: { x: 400, y: 300 } });
  await a.page.mouse.move(420, 320, { steps: 4 });
  await expect(b.page.getByTestId("remote-cursor").filter({ hasText: "Ada" })).toBeVisible();

  // Grace opens the card; Ada sees who has it open.
  await cardTile(b.page, "Write the brief").click();
  await expect(cardTile(a.page, "Write the brief").getByLabel("Open by Grace")).toBeVisible();

  // A comment from Grace lands in Ada's open card, rendered as text, never as HTML.
  await cardTile(a.page, "Write the brief").click();
  const hostile = '<img src=x onerror="window.__pwned=1">Looks good';
  await b.page.getByLabel("Write a comment").fill(hostile);
  await b.page.getByRole("button", { name: "Comment" }).click();
  await expect(a.page.getByTestId("comment").filter({ hasText: "Looks good" })).toContainText("<img src=x");
  expect(await a.page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();

  await a.context.close();
  await b.context.close();
});

test("concurrent typing in one card merges in both browsers", async ({ browser }) => {
  const { boardId } = await boardFor(ada, [grace]);
  const a = await openBoardAs(browser, ada, boardId);
  const b = await openBoardAs(browser, grace, boardId);
  await addList(a.page, "Notes");
  await addCard(a.page, "Notes", "Shared");
  await cardTile(a.page, "Shared").click();
  await cardTile(b.page, "Shared").click();

  const aDesc = a.page.getByLabel("Card description");
  const bDesc = b.page.getByLabel("Card description");
  await aDesc.fill("[middle]");
  await expect(bDesc).toHaveValue("[middle]");

  // Ada types at the start while Grace types at the end, keystrokes interleaved,
  // never waiting for sync in between. Each caret must ride along with the
  // other person's edits, so both words land intact.
  await aDesc.focus();
  await aDesc.press("Home");
  await bDesc.focus();
  await bDesc.press("End");
  await Promise.all([aDesc.pressSequentially("alpha ", { delay: 20 }), bDesc.pressSequentially(" omega", { delay: 20 })]);

  await expect(aDesc).toHaveValue("alpha [middle] omega");
  await expect(bDesc).toHaveValue("alpha [middle] omega");

  await a.context.close();
  await b.context.close();
});

test("a real mouse drag moves a card for everyone", async ({ browser }) => {
  const { boardId } = await boardFor(ada, [grace]);
  const a = await openBoardAs(browser, ada, boardId);
  const b = await openBoardAs(browser, grace, boardId);
  await addList(a.page, "Todo");
  await addList(a.page, "Done");
  await addCard(a.page, "Todo", "One");
  await addCard(a.page, "Todo", "Two");
  await addCard(a.page, "Done", "Three");

  // Native HTML5 drag and drop driven by real mouse events, dropped above "Three".
  await cardTile(a.page, "Two").dragTo(cardTile(a.page, "Three"), { targetPosition: { x: 20, y: 4 } });

  await expect.poll(() => cardsIn(a.page, "Done")).toEqual(["Two", "Three"]);
  await expect.poll(() => cardsIn(b.page, "Done")).toEqual(["Two", "Three"]);
  await expect.poll(() => cardsIn(b.page, "Todo")).toEqual(["One"]);

  // Grace drags too: "One" to the bottom of Done (dropped on the list's add-card box).
  await cardTile(b.page, "One").dragTo(b.page.getByLabel("New card in Done"));
  await expect.poll(() => cardsIn(a.page, "Done")).toEqual(["Two", "Three", "One"]);

  await a.context.close();
  await b.context.close();
});

test("edits made offline sync after reconnecting, alongside edits made meanwhile", async ({ browser }) => {
  // Reconnect backs off with jitter (up to 30 seconds), so allow for one long wait.
  test.setTimeout(120_000);
  const { boardId } = await boardFor(ada, [grace]);
  const a = await openBoardAs(browser, ada, boardId);
  const b = await openBoardAs(browser, grace, boardId);
  await addList(a.page, "Inbox");
  await expect(list(b.page, "Inbox")).toBeVisible();

  await b.net.offline();
  await expect(b.page.getByTestId("connection-status")).toHaveAttribute("data-status", "offline");

  await addCard(b.page, "Inbox", "Written offline");
  await addCard(a.page, "Inbox", "Written online");
  await expect(cardTile(a.page, "Written offline")).toHaveCount(0);

  await b.net.online();
  await expect(b.page.getByTestId("connection-status")).toHaveAttribute("data-status", "live", { timeout: 45_000 });

  await expect(cardTile(a.page, "Written offline")).toBeVisible();
  await expect(cardTile(b.page, "Written online")).toBeVisible();
  await expect.poll(async () => (await cardsIn(a.page, "Inbox")).sort()).toEqual(["Written offline", "Written online"]);
  await expect.poll(async () => (await cardsIn(b.page, "Inbox")).sort()).toEqual(["Written offline", "Written online"]);

  // The merged state was persisted: a fresh browser sees both cards.
  await a.context.close();
  const c = await openBoardAs(browser, ada, boardId);
  await expect.poll(async () => (await cardsIn(c.page, "Inbox")).sort()).toEqual(["Written offline", "Written online"]);
  await c.context.close();
  await b.context.close();
});

test("a large batch of offline work arrives in full, although it is over the size of one message", async ({ browser }) => {
  test.setTimeout(150_000);
  const { boardId } = await boardFor(ada, [grace]);
  const a = await openBoardAs(browser, ada, boardId);
  const b = await openBoardAs(browser, grace, boardId);
  await addList(a.page, "Import");
  await expect(list(b.page, "Import")).toBeVisible();

  await b.net.offline();
  await expect(b.page.getByTestId("connection-status")).toHaveAttribute("data-status", "offline");
  // 12 full descriptions of 3-byte characters: about 720 KB, over the server's 512 KB a message.
  const text = "\u6f22".repeat(20_000);
  for (let i = 0; i < 12; i++) {
    await addCard(b.page, "Import", `Offline ${i} end`);
    await cardTile(b.page, `Offline ${i} end`).click();
    await b.page.getByLabel("Card description").fill(text);
    await b.page.getByRole("button", { name: "Close" }).click();
  }

  await b.net.online();
  await expect(cardTile(a.page, "Offline 11 end")).toBeVisible({ timeout: 45_000 });
  await expect(list(a.page, "Import").locator("[data-card-id]")).toHaveCount(12);
  await expect(b.page.getByTestId("connection-status")).toHaveText("Live", { timeout: 20_000 });
  await cardTile(a.page, "Offline 11 end").click();
  await expect(a.page.getByLabel("Card description")).toHaveValue(text);

  await a.context.close();
  await b.context.close();
});

test("removing a member cuts their live socket and wipes their offline copy", async ({ browser }) => {
  const { boardId, workspaceId } = await boardFor(ada, [grace]);
  const a = await openBoardAs(browser, ada, boardId);
  const b = await openBoardAs(browser, grace, boardId);
  await addList(a.page, "Secret plans");
  await expect(list(b.page, "Secret plans")).toBeVisible();
  const cacheName = `boardsync:${grace.id}:${boardId}`;
  const hasCache = () => b.page.evaluate(async (name) => (await indexedDB.databases()).some((d) => d.name === name), cacheName);
  expect(await hasCache()).toBe(true);

  await removeFromWorkspace(ada, workspaceId, grace);

  await expect(b.page.getByRole("alert").filter({ hasText: "You no longer have access" })).toBeVisible();
  await expect.poll(hasCache).toBe(false);

  // Edits Ada makes afterwards never reach Grace's browser.
  await addList(a.page, "After removal");
  await b.page.goto(`/boards/${boardId}`);
  await expect(b.page.getByText("After removal")).toHaveCount(0);

  await a.context.close();
  await b.context.close();
});
