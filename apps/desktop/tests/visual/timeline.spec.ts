import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.40.4: the Timeline's rows, headings and month column. The older rows are
 * `TIMELINE_ARCHIVE` in `src/mock/vault.ts`; "now" is September 15, 2026, in UTC.
 */

const timeline = async (page: Page) => {
  await open(page);
  await rail(page, "Timeline");
  await expect(page.getByRole("heading", { name: /^Today/ })).toBeVisible();
  await page.waitForTimeout(400);
};
const months = (page: Page) => page.getByRole("navigation", { name: "Months" });
const month = (page: Page, name: string) => months(page).getByRole("button", { name: new RegExp(`^${name},`) });
const days = (page: Page) => months(page).getByRole("group");
const banner = (page: Page) => page.getByText(/ and earlier$/);

/** How far below the top of the page something is. */
const topOf = async (page: Page, selector: string) =>
  page.evaluate((s) => document.querySelector(s)!.getBoundingClientRect().top, selector);

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ theme });

    test(`v0_40_4 the Timeline, in ${theme}`, async ({ page }) => {
      await timeline(page);
      await expect(page).toHaveScreenshot(`timeline-top-${theme}.png`);
      await month(page, "August 2026").click();
      await page.mouse.move(400, 400);
      await page.waitForTimeout(400);
      await expect(page).toHaveScreenshot(`timeline-month-${theme}.png`);
      expect(await unhandledCommands(page)).toEqual([]);
    });
  });
}

test("v0_40_4 a heading counts every item under it, not only the loaded rows", async ({ page }) => {
  await timeline(page);
  // August has 58 in the archive and one of the fixtures; one page is 60 rows of everything.
  const august = page.locator('[data-month="2026-08"]');
  const loaded = await august.locator("[data-day]").count();
  const said = Number((await august.getByRole("heading").innerText()).match(/(\d+) items/)![1]);
  expect(said).toBeGreaterThan(loaded);
  await expect(month(page, "August 2026")).toHaveAccessibleName(`August 2026, ${said} items`);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(august.locator("[data-day]")).toHaveCount(said);
});

test("v0_40_4 a month far back is loaded on its own, and Back to newest returns", async ({ page }) => {
  await timeline(page);
  await month(page, "November 2025").click();
  await expect(banner(page)).toHaveText("November 2025 and earlier");
  await expect(page.locator("[data-month]").first()).toHaveAttribute("data-month", "2025-11");
  await expect(month(page, "November 2025")).toHaveAttribute("aria-current", "true");
  await expect(days(page)).toHaveAccessibleName("Days in November 2025");
  await page.getByRole("button", { name: "Back to newest" }).click();
  await expect(page.getByRole("heading", { name: /^Today/ })).toBeInViewport();
  await expect(banner(page)).toHaveCount(0);
  await page.mouse.move(400, 400);
  await expect(month(page, "September 2026")).toHaveAttribute("aria-current", "true");
});

test("v0_40_4 a day's dot takes the list to that day, loaded or not", async ({ page }) => {
  await timeline(page);
  await month(page, "June 2026").click();
  // The month's first day is its last row, more than a page below its heading.
  const dot = days(page).getByRole("button").first();
  const day = (await dot.getAttribute("data-dot"))!;
  await dot.click();
  await expect(page.locator(`[data-day="${day}"]`).first()).toBeInViewport();
  await page.waitForTimeout(300);
  const top = await topOf(page, `[data-day="${day}"]`);
  expect(top).toBeGreaterThan(40);
  expect(top).toBeLessThan(120);
  await expect(month(page, "June 2026")).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveScreenshot("timeline-day.png");
});

test("v0_40_4 the open month follows the list, and stays put under the mouse", async ({ page }) => {
  await timeline(page);
  const scrollTo = (key: string) =>
    page.evaluate((k) => {
      const el = document.querySelector(`[data-month="${k}"]`)!;
      el.scrollIntoView({ block: "start" });
    }, key);
  await page.mouse.move(400, 400);
  await scrollTo("2026-08");
  await expect(month(page, "August 2026")).toHaveAttribute("aria-expanded", "true");
  await expect(month(page, "September 2026")).toHaveAttribute("aria-expanded", "false");

  // With the mouse in the column the mark still moves, and nothing opens or closes.
  await month(page, "February 2026").hover();
  await page.evaluate(() => {
    document.querySelector('[data-month="2026-08"]')!.closest(".overflow-y-auto")!.scrollTop = 0;
  });
  await expect(month(page, "September 2026")).toHaveAttribute("aria-current", "true");
  await expect(month(page, "August 2026")).toHaveAttribute("aria-expanded", "true");
  await page.mouse.move(400, 400);
  await expect(month(page, "September 2026")).toHaveAttribute("aria-expanded", "true");
});

test("v0_40_4 the calendar is one tab stop, and arrow keys go between its days", async ({ page }) => {
  await timeline(page);
  await month(page, "August 2026").focus();
  await page.keyboard.press("Enter");
  await expect(days(page)).toHaveAccessibleName("Days in August 2026");
  expect(await days(page).locator('[tabindex="0"]').count()).toBe(1);
  await page.keyboard.press("Tab");
  const focused = () => page.evaluate(() => (document.activeElement as HTMLElement).dataset.dot);
  const first = await focused();
  expect(first).toMatch(/^2026-08-/);
  await page.keyboard.press("ArrowRight");
  expect((await focused())! > first!).toBe(true);
  await page.keyboard.press("ArrowLeft");
  expect(await focused()).toBe(first);
  // Tab leaves the calendar for the next month.
  await page.keyboard.press("Tab");
  await expect(month(page, "July 2026")).toBeFocused();
});

test("v0_40_4 filters apply to the headings, the months and the dots", async ({ page }) => {
  await timeline(page);
  const all = await month(page, "August 2026").getAttribute("aria-label");
  await page.getByRole("combobox").filter({ hasText: "Type" }).click();
  await page.getByRole("option", { name: "voice memo" }).click();
  await page.keyboard.press("Escape");
  await expect(month(page, "August 2026")).not.toHaveAccessibleName(all!);
  await month(page, "August 2026").click();
  const dot = days(page).getByRole("button").first();
  await dot.hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toContainText("Voice memo");
  await expect(tip).not.toContainText("Note");
});

test("v0_40_4 a day's tooltip says what it holds", async ({ page }) => {
  await timeline(page);
  await month(page, "June 2026").click();
  // The fullest dot.
  await days(page).locator("button:has(.bg-primary)").first().hover();
  await expect(page.getByRole("tooltip")).toHaveText(/^\w{3}, Jun \d+\n\d+\sitems: \d+\s\w+.* · /);
  await expect(page).toHaveScreenshot("timeline-tooltip.png");
});

test("v0_40_4 a picture that can't be loaded leaves no box", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __tesseract_mock?: { writeFile: (p: string, u: string) => void } };
    const wait = setInterval(() => {
      if (!w.__tesseract_mock) return;
      clearInterval(wait);
      w.__tesseract_mock.writeFile("C:/Vault/attachments/whiteboard.png", "data:image/png;base64,AAAA");
    }, 0);
  });
  await timeline(page);
  const row = page.locator("[data-day]").filter({ hasText: "Whiteboard: the two version counters" });
  await expect(row).toBeVisible();
  await expect(row.locator("img")).toHaveCount(0);
  await expect(page.locator("[data-day]").filter({ hasText: "Architecture Decision" }).locator("img")).toHaveCount(1);
});

test("v0_40_4 a failed load says so", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const w = window as unknown as { __tesseract_mock: { setCommand: (c: string, h: () => unknown) => void } };
    for (const command of ["list_timeline", "timeline_entries"]) {
      w.__tesseract_mock.setCommand(command, () => Promise.reject(new Error("vault not initialized")));
    }
  });
  await rail(page, "Timeline");
  await expect(page.getByText("Couldn't load the Timeline.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Couldn't load the months.")).toBeVisible();
  await expect(page.getByText("Nothing here.")).toHaveCount(0);
});

test.describe("a small window", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("v0_40_4 the months step aside", async ({ page }) => {
    await timeline(page);
    await expect(months(page)).toHaveCount(0);
    const row = (await page.locator("[data-day]").first().boundingBox())!;
    expect(row.width).toBeGreaterThan(600);
    await expect(page).toHaveScreenshot("timeline-narrow.png");
  });
});
