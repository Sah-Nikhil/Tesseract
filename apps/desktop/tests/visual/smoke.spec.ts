import {
  beforeBoot,
  boardCard,
  emit,
  expect,
  fitted,
  inspect,
  open,
  openBoard,
  rail,
  railButton,
  sent,
  settings,
  shot,
  test,
  withMock,
  type Page,
} from "./fixtures";

/**
 * Walks through every screen. Each stop asserts something only that screen draws, never the rail's own
 * caption, which is there even when the screen has crashed. The `page` fixture fails the test if
 * anything crashed on the way or asked for a command the mock doesn't know.
 */

const crashed = (page: Page) => page.getByText("Something went wrong on this screen");

/** Go to a rail screen: it is the current one, drew `landmark`, and didn't crash. */
async function visit(page: Page, caption: string, landmark: (page: Page) => ReturnType<Page["locator"]>) {
  await rail(page, caption);
  await expect(landmark(page).or(crashed(page)).first()).toBeVisible();
  await expect(crashed(page)).toHaveCount(0);
  await expect(railButton(page, caption)).toHaveAttribute("aria-current", "page");
}

const SCREENS: [string, (page: Page) => ReturnType<Page["locator"]>][] = [
  ["Notes", (p) => p.locator("aside").getByText("Cosine similarity over raw")],
  ["Folders", (p) => p.locator(".folders-content-header").getByText("Quick Open")],
  ["Timeline", (p) => p.getByRole("heading", { level: 1, name: "Timeline" })],
  ["Insights", (p) => p.getByText("These two look alike")],
  ["Trash", (p) => p.getByTitle("Delete permanently now").first()],
  ["Inbox", (p) => p.locator(".board-box").first()],
];

const PANES: [string, (page: Page) => ReturnType<Page["locator"]>][] = [
  ["General", (p) => p.getByRole("radio", { name: "Dark theme" })],
  ["Keyboard", (p) => p.getByText("Search", { exact: true }).last()],
  ["AI models", (p) => p.getByText("Rebuild AI tags", { exact: true })],
  ["Phone sync", (p) => p.locator("#settings-max-devices")],
  ["Backup", (p) => p.getByRole("button", { name: "Back up now" })],
  ["Import", (p) => p.getByText("Obsidian vault", { exact: true })],
  ["About", (p) => p.getByText("Third-party licences")],
];

test("every rail screen and every page of Settings draws its own content", async ({ page }) => {
  await open(page);
  // Rust holds ✕ back for the app only once it has said it listens.
  await expect.poll(() => sent(page, "close_listener_ready")).not.toEqual([]);
  for (const [caption, landmark] of SCREENS) {
    await visit(page, caption, landmark);
    await shot(page, `smoke-${caption.toLowerCase()}`);
  }
  for (const [pane, landmark] of PANES) {
    await settings(page, pane);
    await expect(landmark(page).first()).toBeVisible();
    await shot(page, `smoke-settings-${pane.toLowerCase().replace(" ", "-")}`);
  }
});

test("everything that opens from a card, a row or a shortcut draws its own content", async ({ page }) => {
  await openBoard(page);
  await boardCard(page, "voice memo").dblclick();
  await expect(page.getByTestId("memo-lines")).toBeVisible();
  await shot(page, "smoke-memo");

  await rail(page, "Inbox");
  await fitted(page);
  await boardCard(page, "Field notes").dblclick();
  await expect(page.locator(".canvas-crumbs")).toContainText("Field notes");
  await expect(boardCard(page, "They never named a folder")).toBeVisible();
  await shot(page, "smoke-canvas");

  await rail(page, "Folders");
  await page.getByText("Research", { exact: true }).first().click();
  await expect(page.locator(".content-row").first()).toBeVisible();
  await page.getByRole("tab", { name: "Tags" }).click();
  await expect(page.getByPlaceholder("Search tags…")).toBeVisible();

  await rail(page, "Notes");
  await page.getByText("Cosine similarity over raw").first().click();
  await expect(page.locator(".ProseMirror")).toContainText("Subtract the mean");
  await shot(page, "smoke-note");
  // Stored as markdown, so it goes through the load and save codec.
  await page.getByText("0.11.0", { exact: true }).first().click();
  await expect(page.locator(".ProseMirror h1, .ProseMirror h2").first()).toBeVisible();

  await page.keyboard.press("Control+/");
  await expect(page.getByRole("dialog")).toContainText("Keyboard shortcuts");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Search your Vault…").fill("vec");
  await expect(page.getByRole("option").nth(1)).toBeVisible();
  await shot(page, "smoke-search-popup");
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^\d+ results? for/)).toBeVisible();
  await shot(page, "smoke-search-results");

  await rail(page, "Inbox");
  await fitted(page);
  await boardCard(page, "Drawing").dblclick();
  await expect(page.locator(".excalidraw__canvas.interactive")).toBeVisible();
  await shot(page, "smoke-drawing");
});

test.describe("in light", () => {
  test.use({ theme: "light" });
  test("the screens draw, and the page and the rail are painted light", async ({ page }) => {
    await beforeBoot(page, (mock) => {
      mock.setCommand("pending_insights_count", () => 508);
      mock.setCommand("failed_jobs", () => []);
    });
    await open(page);
    // The badge has room for two digits; the number itself is its tooltip.
    await expect(railButton(page, "Insights").getByText("99+", { exact: true })).toHaveAttribute("title", "508");
    for (const [caption, landmark] of SCREENS) {
      await visit(page, caption, landmark);
      await shot(page, `smoke-${caption.toLowerCase()}-light`);
    }
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
    // The token, and then what the browser painted: a stylesheet could still win over the token.
    const [lightness, rail, body] = await page.evaluate(() => {
      const painted = (el: Element) => getComputedStyle(el).backgroundColor;
      const token = getComputedStyle(document.documentElement).getPropertyValue("--background");
      return [Number(/oklch\(\s*([0-9.]+)/.exec(token)?.[1]), painted(document.querySelector("nav")!), painted(document.body)];
    });
    expect(lightness).toBeGreaterThan(0.5);
    expect(rail).toBe(body);
  });
});

test("an empty Vault says so on every screen", async ({ page }) => {
  await beforeBoot(page, (mock) => {
    for (const list of ["list_canvas_objects", "list_collections", "list_objects", "list_insights", "list_trash", "failed_jobs", "queue_summary", "list_timeline", "timeline_entries"])
      mock.setCommand(list, () => []);
    mock.setCommand("pending_insights_count", () => 0);
    mock.setCommand("list_collections_with_counts", () => ({ collections: [], unfiledCount: 0 }));
  });
  await open(page);
  await expect(page.locator(".board-toolbar")).toBeVisible();
  await expect(page.locator(".board-card, .board-box")).toHaveCount(0);
  await shot(page, "smoke-inbox-empty");
  const says: [string, RegExp][] = [
    ["Notes", /No notes/],
    ["Folders", /No folders/],
    ["Timeline", /Nothing/],
    ["Insights", /Nothing to suggest/],
    ["Trash", /Trash is empty/],
  ];
  for (const [caption, text] of says) await visit(page, caption, (p) => p.getByText(text).first());
});

// --- What nothing else would notice breaking -------------------------------------------------

test("the Inspector tags an Object and opens the Note it is linked to", async ({ page }) => {
  await openBoard(page);
  const inspector = await inspect(page, "Cosine similarity over raw");
  const tag = inspector.getByPlaceholder(/add one…|Add tag…/i);
  await tag.fill("  vectors ");
  await tag.press("Enter");
  await expect(page.getByText("Tag added")).toBeVisible();
  expect(await sent(page, "add_tag")).toEqual([expect.objectContaining({ objectId: "obj-note-embeddings", name: "vectors" })]);

  await inspector.getByRole("button", { name: "vec0 has no ON CONFLICT", exact: true }).click();
  await expect(page.locator(".ProseMirror")).toContainText("The virtual table takes the insert");
});

test("Settings downloads the AI engine, and keeps the tag fields that were typed", async ({ page }) => {
  await beforeBoot(page, (mock) => {
    const status = mock.getCommand("model_status")!;
    mock.setCommand("model_status", (a) => ({ ...(status(a) as object), llamaServerInstalled: false }));
  });
  await open(page);
  await settings(page, "AI models");
  await page.getByRole("button", { name: "Download engine" }).click();
  await expect.poll(async () => (await sent(page, "download_llama_server")).length).toBe(1);

  await settings(page, "Import");
  const row = page.locator("div.px-4").filter({ hasText: "Turn these frontmatter fields into tags" });
  await row.getByRole("textbox").fill("Topics, , Area ");
  await row.getByRole("button", { name: "Apply" }).click();
  await expect(row.getByRole("button", { name: "Apply" })).toBeHidden();
  await expect(row.getByRole("textbox")).toHaveValue("topics, area");
});

test("a phone asking to pair is answered once, also when its dialog is closed mid-answer", async ({ page }) => {
  await open(page);
  const ask = (requestId: string) =>
    emit(page, "pairing-request", { requestId, deviceName: "Pixel 9", platform: "android", remoteAddr: "100.92.14.9" });
  const dialog = page.getByRole("dialog", { name: "Pair this device?" });
  await ask("req-1");
  await expect(dialog).toContainText("Pixel 9");
  await expect(dialog).toContainText("100.92.14.9");
  await shot(page, "smoke-pairing");
  // Closing it is a no, the safe answer.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await withMock(page, (mock) => {
    const w = window as unknown as { answered: () => void };
    mock.setCommand("answer_pairing", () => new Promise((answer) => (w.answered = () => answer(null))));
  });
  await ask("req-2");
  await dialog.getByRole("button", { name: "Approve" }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.evaluate(() => (window as unknown as { answered: () => void }).answered());
  await expect(page.getByText("Pixel 9 is now paired.")).toBeVisible();
  expect(await sent(page, "answer_pairing")).toEqual([
    { requestId: "req-1", approved: false },
    { requestId: "req-2", approved: true },
  ]);
});
