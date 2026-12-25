import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.31.23: re-tag what you choose, in the background.
 *
 * Behaviour as well as pictures, like `confirm.spec.ts`: each test records the arguments
 * the screen sends to `start_retag`, because "exactly the ticked Objects get jobs" is a
 * claim about that call. What Rust does with it is `sync::retag`'s tests; the run's
 * numbers here are set by the spec through `window.__retag`.
 */

type Run = { startedAt: number; total: number; done: number; failed: number; active: boolean };

/**
 * Route the four re-tag commands through `window.__retag` (the run the bar reads) and
 * record every call's arguments in `window.__calls`.
 */
async function stubRetag(page: Page, run: Run | null, preview = { objects: 212, secondsPerObject: 3.6 }) {
  await page.addInitScript(
    ({ run: initial, preview: p }) => {
      const w = window as unknown as {
        __retag: Run | null;
        __calls: Record<string, unknown[]>;
        __tesseract_mock?: { setCommand: (c: string, h: (a: Record<string, unknown>) => unknown) => void };
      };
      w.__retag = initial;
      w.__calls = {};
      const record = (name: string, a: unknown) => (w.__calls[name] ??= []).push(a);
      const install = window.setInterval(() => {
        const mock = w.__tesseract_mock;
        if (!mock) return;
        window.clearInterval(install);
        mock.setCommand("retag_progress", () => w.__retag);
        mock.setCommand("retag_preview", (a) => {
          record("retag_preview", a.scope);
          return p;
        });
        mock.setCommand("start_retag", (a) => {
          record("start_retag", a.scope);
          const scope = a.scope as { ids?: string[] };
          return { objects: scope.ids?.length ?? p.objects, skipped: 0 };
        });
        mock.setCommand("cancel_retag", () => {
          record("cancel_retag", null);
          const r = w.__retag;
          if (!r) return { removed: 0, done: 0 };
          w.__retag = { ...r, total: r.done + r.failed, active: false };
          return { removed: r.total - r.done - r.failed, done: r.done };
        });
      }, 0);
    },
    { run, preview },
  );
}

const calls = (page: Page, name: string) =>
  page.evaluate((n) => (window as unknown as { __calls: Record<string, unknown[]> }).__calls[n] ?? [], name);

const setRun = (page: Page, run: Run | null) =>
  page.evaluate((r) => {
    (window as unknown as { __retag: Run | null }).__retag = r;
  }, run);

async function openRebuildRow(page: Page) {
  await open(page);
  await rail(page, "Settings");
  await page.getByRole("button", { name: "AI models", exact: true }).click();
  await page.getByText("Rebuild AI tags", { exact: true }).scrollIntoViewIfNeeded();
}

test("v0_31_23 the Rebuild dialog shows how many and how long, and starts the scope you chose", async ({ page }) => {
  await stubRetag(page, null);
  await openRebuildRow(page);
  await page.getByRole("button", { name: "Rebuild…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Rebuild AI tags" })).toBeVisible();
  await expect(dialog.getByTestId("retag-estimate")).toHaveText("212 Objects · about 13 min");

  await dialog.getByRole("radio", { name: "Created in the last N days" }).click();
  await dialog.getByRole("spinbutton", { name: "Days" }).fill("7");
  await expect(dialog.getByTestId("retag-estimate")).toHaveText("212 Objects · about 13 min");
  await page.waitForTimeout(300);
  await dialog.screenshot({ path: "../../screenshots/desktop/retag-dialog.png" });

  await dialog.getByRole("spinbutton", { name: "Days" }).fill("");
  await expect(dialog.getByTestId("retag-estimate")).toHaveText("Enter a number");
  await expect(dialog.getByRole("button", { name: "Start" })).toBeDisabled();
  await dialog.getByRole("spinbutton", { name: "Days" }).fill("7");

  await dialog.getByRole("button", { name: "Start" }).click();
  await expect(dialog).toBeHidden();
  expect(await calls(page, "start_retag")).toEqual([{ kind: "createdWithinDays", days: 7 }]);
  await expect(page.getByText("Re-tagging 212 Objects in the background.")).toBeVisible();
  expect(await unhandledCommands(page)).toEqual([]);
});

test("v0_31_23 the bar fills by percentage, in Settings and in Background work, and Cancel stops it", async ({ page }) => {
  await stubRetag(page, { startedAt: 1, total: 212, done: 80, failed: 5, active: true });
  await openRebuildRow(page);
  const row = page.getByText("Rebuild AI tags", { exact: true }).locator("xpath=ancestor::div[contains(@class,'px-4')][1]");
  const bar = row.getByRole("progressbar", { name: "Re-tagging" });
  await expect(bar).toBeVisible();
  await expect(bar).toHaveAttribute("aria-valuenow", "40");
  await expect(row.getByText("Re-tagging · 40%")).toBeVisible();
  await expect(row.getByRole("button", { name: "Rebuild…" })).toHaveCount(0);
  await page.waitForTimeout(300);
  await row.screenshot({ path: "../../screenshots/desktop/retag-settings-bar.png" });

  await setRun(page, { startedAt: 1, total: 212, done: 106, failed: 0, active: true });
  await expect(row.getByText("Re-tagging · 50%")).toBeVisible({ timeout: 4000 });

  await rail(page, "Insights");
  await page.getByTitle("Background work").click();
  const panel = page.getByTestId("retag-progress");
  await expect(panel.getByText("Re-tagging · 50%")).toBeVisible();
  await page.waitForTimeout(300);
  await page.locator("aside").filter({ hasText: "Background work" }).screenshot({
    path: "../../screenshots/desktop/retag-background-work.png",
  });

  // Cancel asks nothing (the plan: what is done stays done) and the bar goes.
  await panel.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByText("Stopped. 106 Objects re-tagged; the other 106 keep their tags.")).toBeVisible();
  await expect(panel).toHaveCount(0);
  expect((await calls(page, "cancel_retag")).length).toBe(1);
  // No end-of-run toast on top of Cancel's own.
  await page.waitForTimeout(1500);
  await expect(page.getByText(/^Re-tagged \d+ Objects?\./)).toHaveCount(0);
});

test("v0_31_23 the bar reaches 100% and goes, and the toast says how many were re-tagged", async ({ page }) => {
  await stubRetag(page, { startedAt: 9, total: 212, done: 211, failed: 0, active: true });
  await openRebuildRow(page);
  await expect(page.getByText("Re-tagging · 99%")).toBeVisible();
  await setRun(page, { startedAt: 9, total: 212, done: 212, failed: 0, active: false });
  await expect(page.getByText("Re-tagging · 100%")).toBeVisible({ timeout: 4000 });
  await expect(page.getByText("Re-tagged 212 Objects.")).toBeVisible();
  await expect(page.getByRole("progressbar", { name: "Re-tagging" })).toHaveCount(0, { timeout: 4000 });
  await expect(page.getByRole("button", { name: "Rebuild…" })).toBeVisible();
});

test("v0_31_23 the Inbox shows no bar while a run goes; the pill just counts", async ({ page }) => {
  await stubRetag(page, { startedAt: 1, total: 212, done: 85, failed: 0, active: true });
  await open(page);
  await page.locator(".board-card").first().waitFor();
  await page.waitForTimeout(600);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.locator(".board-pill-dock .animate-spin, .board-pill-dock .animate-pulse")).toHaveCount(0);
});

/**
 * Pin a screen's result list to `n` known Objects, in a known order, so a spec can say
 * which ids the ticked rows are. `command` is the list's own read (`run_search` or
 * `list_timeline`); the rows render in the order it returns.
 */
async function pinResults(page: Page, command: "run_search" | "list_timeline", n: number): Promise<string[]> {
  return page.evaluate(
    async ({ command: c, n: count }) => {
      const w = window as unknown as {
        __TAURI_INTERNALS__: { invoke: (cmd: string, args?: unknown) => Promise<unknown> };
        __tesseract_mock: { setCommand: (cmd: string, h: () => unknown) => void };
      };
      const all = (await w.__TAURI_INTERNALS__.invoke("list_timeline", { filter: {}, before: null, limit: 60 })) as {
        id: string;
        type: string;
      }[];
      const picked = all.filter((o) => o.type !== "custom_canvas").slice(0, count);
      w.__tesseract_mock.setCommand(c, () => (c === "run_search" ? { results: picked, vectorUsed: true } : picked));
      return picked.map((o) => o.id);
    },
    { command, n },
  );
}

test("v0_31_23 Search: untick two rows, Re-tag these, and exactly the ticked ones get jobs", async ({ page }) => {
  await stubRetag(page, null, { objects: 4, secondsPerObject: 3.6 });
  await open(page);
  const ids = await pinResults(page, "run_search", 6);
  // The way `screens.spec.ts` reaches the results: Ctrl+K, a query, Enter.
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("note");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await page.getByRole("radio", { name: "List view" }).click();
  const boxes = page.getByRole("checkbox", { name: /^Keep / });
  // List view shows no checkboxes, and neither action, until Select.
  await expect(page.getByRole("button", { name: "Select", exact: true })).toBeEnabled();
  await expect(boxes).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Re-tag these/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^File as Collection/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await expect(boxes).toHaveCount(6);
  await boxes.nth(1).uncheck();
  // Clicking a row's label while selecting ticks it rather than opening it.
  await page.getByRole("listitem").nth(2).getByRole("button").click();
  await expect(boxes.nth(2)).not.toBeChecked();

  const button = page.getByRole("button", { name: /^Re-tag these 4$/ });
  await expect(button).toHaveAttribute("title", "Re-tag these 4 results");
  await page.waitForTimeout(300);
  await page.locator("header").first().screenshot({ path: "../../screenshots/desktop/retag-search-header.png" });
  await button.click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm.getByRole("heading")).toHaveText("Re-tag 4 Objects?");
  await expect(confirm).toContainText("under a minute");
  await confirm.getByRole("button", { name: "Re-tag" }).click();

  expect(await calls(page, "retag_preview")).toEqual([{ kind: "objects", ids: [ids[0], ids[3], ids[4], ids[5]] }]);
  expect(await calls(page, "start_retag")).toEqual([{ kind: "objects", ids: [ids[0], ids[3], ids[4], ids[5]] }]);
  await expect(page.getByText("Re-tagging 4 Objects in the background.")).toBeVisible();
  // A started run leaves selection mode.
  await expect(boxes).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Select", exact: true })).toBeVisible();
});

test("v0_31_23 Search: Board view keeps its card ticks and both actions without Select", async ({ page }) => {
  await stubRetag(page, null, { objects: 6, secondsPerObject: 3.6 });
  await open(page);
  await pinResults(page, "run_search", 6);
  await page.locator("body").press("Control+k");
  await page.waitForTimeout(300);
  await page.keyboard.type("note");
  await page.waitForTimeout(600);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: /^Drop .* from the selection$/ })).toHaveCount(6);
  await expect(page.getByRole("button", { name: /^Re-tag these 6$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^File as Collection 6$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Select", exact: true })).toHaveCount(0);
});

test("v0_31_23 Timeline: Re-tag… shows a checkbox per row, and Re-tag sends the ticked rows", async ({ page }) => {
  await stubRetag(page, null, { objects: 6, secondsPerObject: 3.6 });
  await open(page);
  const ids = await pinResults(page, "list_timeline", 8);
  await rail(page, "Timeline");
  const boxes = page.getByRole("checkbox", { name: /^Re-tag / });
  // No checkboxes until you choose to re-tag: always on, the list read as a checklist.
  await expect(page.getByRole("button", { name: "Re-tag…" })).toBeEnabled();
  await expect(boxes).toHaveCount(0);
  await page.getByRole("button", { name: "Re-tag…" }).click();
  await expect(boxes).toHaveCount(8);
  await expect(page.getByRole("button", { name: "Re-tag 8 results" })).toBeVisible();

  // Unticking doesn't open the row; neither does clicking the row, which ticks it.
  await boxes.nth(0).uncheck();
  await boxes.nth(3).uncheck();
  await boxes.nth(5).locator("xpath=..").click();
  await expect(boxes.nth(5)).not.toBeChecked();
  await boxes.nth(5).locator("xpath=..").click();
  await expect(boxes.nth(5)).toBeChecked();
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  const button = page.getByRole("button", { name: "Re-tag 6 results" });
  await expect(button).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page).toHaveScreenshot("retag-timeline.png");

  await button.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Re-tag" }).click();
  expect(await calls(page, "start_retag")).toEqual([
    { kind: "objects", ids: [ids[1], ids[2], ids[4], ids[5], ids[6], ids[7]] },
  ]);
  // A started run leaves selection mode.
  await expect(boxes).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Re-tag…" })).toBeVisible();
});

test("v0_31_23 Timeline: Cancel leaves selection mode and starts nothing", async ({ page }) => {
  await stubRetag(page, null, { objects: 6, secondsPerObject: 3.6 });
  await open(page);
  await pinResults(page, "list_timeline", 4);
  await rail(page, "Timeline");
  await page.getByRole("button", { name: "Re-tag…" }).click();
  await expect(page.getByRole("checkbox", { name: /^Re-tag / })).toHaveCount(4);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("checkbox", { name: /^Re-tag / })).toHaveCount(0);
  expect(await calls(page, "start_retag")).toEqual([]);
});
test("v0_31_23 a card's Re-tag re-tags that one card, with no dialog", async ({ page }) => {
  await stubRetag(page, null);
  await open(page);
  const card = page.locator(".board-card").first();
  await card.waitFor();
  await page.waitForTimeout(600);
  await card.click({ button: "right" });
  await expect(page.getByRole("button", { name: "Re-tag", exact: true })).toBeVisible();
  await page.locator(".ctx-menu").screenshot({ path: "../../screenshots/desktop/retag-card-menu.png" });
  await page.getByRole("button", { name: "Re-tag", exact: true }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const sent = (await calls(page, "start_retag")) as { kind: string; ids: string[] }[];
  expect(sent).toHaveLength(1);
  expect(sent[0].kind).toBe("objects");
  expect(sent[0].ids).toHaveLength(1);
  await expect(page.getByText("Re-tagging 1 Object in the background.")).toBeVisible();
});
