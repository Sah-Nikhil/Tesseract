import { boardCard, expect, openBoard, open, pass, rail, searchFor, sent, settings, test, withMock, type Page } from "./fixtures";

/**
 * Re-tagging what you choose, in the background. "Exactly the ticked Objects" is a claim about the call
 * that is sent, so that is what these look at; what Rust does with it is `cargo test retag`.
 */

/** A run as the bar reads it. */
const run = (page: Page, r: { total: number; done: number; failed?: number; active: boolean }) =>
  withMock(page, (mock, r) => mock.setCommand("retag_progress", () => ({ startedAt: 1, failed: 0, ...r })), r);
const estimate = (page: Page, objects: number) =>
  withMock(page, (mock, objects) => mock.setCommand("retag_preview", () => ({ objects, secondsPerObject: 3.6 })), objects);
const started = async (page: Page) => (await sent(page, "start_retag")).map((a) => a.scope);
const question = (page: Page) => page.getByRole("alertdialog");

/** Give a screen's list these `n` Objects, in this order, so a row's place says which one it is. */
const pinResults = (page: Page, command: "run_search" | "list_timeline", n: number) =>
  withMock(
    page,
    (mock, [command, n]) => {
      const all = mock.getCommand("list_timeline")!({ filter: {}, before: null, limit: 60 }) as { id: string; type: string }[];
      const picked = all.filter((o) => o.type !== "custom_canvas").slice(0, n);
      mock.setCommand(command, () => (command === "run_search" ? { results: picked, vectorUsed: true } : picked));
      return picked.map((o) => o.id);
    },
    [command, n] as const,
  );

test("the Rebuild dialog says how many and how long, and starts the scope that was chosen", async ({ page }) => {
  await open(page);
  await estimate(page, 212);
  await settings(page, "AI models");
  await page.getByRole("button", { name: "Rebuild…" }).click();
  const dialog = page.getByRole("dialog");
  const says = dialog.getByTestId("retag-estimate");
  const daysField = dialog.getByRole("spinbutton", { name: "Days" });
  await expect(says).toHaveText("212 Objects · about 13 min");
  await dialog.getByRole("radio", { name: "Created in the last N days" }).click();
  await daysField.fill("");
  await expect(says).toHaveText("Enter a number");
  await expect(dialog.getByRole("button", { name: "Start" })).toBeDisabled();
  await daysField.fill("7");
  await expect(says).toHaveText("212 Objects · about 13 min");
  await dialog.getByRole("button", { name: "Start" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await started(page)).toEqual([{ kind: "createdWithinDays", days: 7 }]);
});

test("a run's bar fills in Settings and in Background work; Cancel stops it, and the end says how many", async ({ page }) => {
  await open(page);
  await run(page, { total: 212, done: 80, failed: 5, active: true });
  await settings(page, "AI models");
  const bar = page.getByRole("progressbar", { name: "Re-tagging" });
  await expect(bar).toHaveAttribute("aria-valuenow", "40");
  await expect(page.getByText("Re-tagging · 40%")).toBeVisible();
  await expect(page.getByRole("button", { name: "Rebuild…" })).toHaveCount(0);
  await run(page, { total: 212, done: 106, active: true });
  await expect(page.getByText("Re-tagging · 50%")).toBeVisible();

  await rail(page, "Insights");
  await page.getByTitle("Background work").click();
  const panel = page.getByTestId("retag-progress");
  await expect(panel).toContainText("Re-tagging · 50%");
  await withMock(page, (mock) =>
    mock.setCommand("cancel_retag", () => {
      mock.setCommand("retag_progress", () => ({ startedAt: 1, failed: 0, total: 106, done: 106, active: false }));
      return { removed: 106, done: 106 };
    }),
  );
  await panel.getByRole("button", { name: "Cancel" }).click();
  await expect(question(page)).toHaveCount(0); // what is done stays done, so nothing is asked
  await expect(page.getByText("Stopped. 106 Objects re-tagged; the other 106 keep their tags.")).toBeVisible();
  await expect(panel).toHaveCount(0);
  await pass(page, 2000);
  expect(await page.getByText(/^Re-tagged \d+ Objects?\./).count()).toBe(0); // not the other ending too

  await withMock(page, (mock) => mock.setCommand("retag_progress", () => ({ startedAt: 9, failed: 0, total: 212, done: 211, active: true })));
  await settings(page, "AI models");
  await expect(page.getByText("Re-tagging · 99%")).toBeVisible();
  await withMock(page, (mock) => mock.setCommand("retag_progress", () => ({ startedAt: 9, failed: 0, total: 212, done: 212, active: false })));
  await expect(page.getByText("Re-tagged 212 Objects.")).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Rebuild…" })).toBeVisible();
});

test("Search: the board ticks every card, the list only after Select, and exactly the ticked ones get jobs", async ({ page }) => {
  await open(page);
  const ids = await pinResults(page, "run_search", 6);
  await estimate(page, 4);
  await searchFor(page, "note");
  await expect(page.getByRole("button", { name: /^Drop .* from the selection$/ })).toHaveCount(6);
  await expect(page.getByRole("button", { name: /^Re-tag these 6$/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^File as Collection 6$/ })).toBeVisible();
  const select = page.getByRole("button", { name: "Select", exact: true });
  await expect(select).toHaveCount(0);

  await page.getByRole("radio", { name: "List view" }).click();
  const boxes = page.getByRole("checkbox", { name: /^Keep / });
  await expect(select).toBeEnabled();
  await expect(boxes).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Re-tag these|File as Collection)/ })).toHaveCount(0);
  await select.click();
  await expect(boxes).toHaveCount(6);
  await boxes.nth(1).uncheck();
  await page.getByRole("listitem").nth(2).getByRole("button").click(); // on the row: ticks, and opens nothing
  await expect(boxes.nth(2)).not.toBeChecked();

  await page.getByRole("button", { name: /^Re-tag these 4$/ }).click();
  await expect(question(page).getByRole("heading")).toHaveText("Re-tag 4 Objects?");
  await expect(question(page)).toContainText("under a minute");
  await question(page).getByRole("button", { name: "Re-tag" }).click();
  const scope = { kind: "objects", ids: [ids[0], ids[3], ids[4], ids[5]] };
  await expect.poll(() => started(page)).toEqual([scope]);
  expect((await sent(page, "retag_preview")).at(-1)).toEqual({ scope });
  await expect(boxes).toHaveCount(0); // a started run ends the selecting
  await expect(select).toBeVisible();
});

test("Timeline: Re-tag… puts a box on every row; Cancel starts nothing, Re-tag sends the ticked rows", async ({ page }) => {
  await open(page);
  const ids = await pinResults(page, "list_timeline", 8);
  await estimate(page, 6);
  await rail(page, "Timeline");
  const boxes = page.getByRole("checkbox", { name: /^Re-tag / });
  const choose = page.getByRole("button", { name: "Re-tag…" });
  await choose.click();
  await expect(boxes).toHaveCount(8);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(boxes).toHaveCount(0);
  expect(await started(page)).toEqual([]);

  await choose.click();
  await boxes.nth(0).uncheck();
  await boxes.nth(3).uncheck();
  for (const checked of [false, true]) {
    await boxes.nth(5).locator("xpath=..").click(); // on the row: ticks, and opens nothing
    await expect(boxes.nth(5)).toBeChecked({ checked });
  }
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  await page.getByRole("button", { name: "Re-tag 6 results" }).click();
  await question(page).getByRole("button", { name: "Re-tag" }).click();
  await expect.poll(() => started(page)).toEqual([{ kind: "objects", ids: [ids[1], ids[2], ids[4], ids[5], ids[6], ids[7]] }]);
  await expect(boxes).toHaveCount(0);
});

test("a card's Re-tag re-tags that card without asking, and the Inbox shows no bar for it", async ({ page }) => {
  await openBoard(page);
  await boardCard(page, "Cosine similarity over raw").click({ button: "right" });
  await page.getByRole("button", { name: "Re-tag", exact: true }).click();
  await expect(page.getByText("Re-tagging 1 Object in the background.")).toBeVisible();
  expect(await started(page)).toEqual([{ kind: "objects", ids: ["obj-note-embeddings"] }]);
  await expect(page.getByRole("dialog").or(question(page))).toHaveCount(0);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.locator(".board-pill-dock").locator(".animate-spin, .animate-pulse")).toHaveCount(0);
});
