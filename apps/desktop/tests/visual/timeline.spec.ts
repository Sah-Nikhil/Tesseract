import { expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

/**
 * v0.40.4: the Timeline's rows, headings and calendar. The older rows are
 * `TIMELINE_ARCHIVE` in `src/mock/vault.ts`; "now" is September 15, 2026, in UTC.
 */

const timeline = async (page: Page) => {
  await open(page);
  await rail(page, "Timeline");
  await expect(page.getByRole("heading", { name: /^Today/ })).toBeVisible();
  await page.waitForTimeout(400);
};
const calendar = (page: Page) => page.getByRole("navigation", { name: "Calendar" });
const month = (page: Page, name: string) => calendar(page).getByRole("button", { name, exact: true });
/** The days of a month that have something in them, newest first. */
const days = (page: Page, name: string) => calendar(page).getByRole("group", { name }).locator("[data-dot]");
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
      await month(page, "December 2025").click();
      await page.mouse.move(400, 400);
      await page.waitForTimeout(700);
      await expect(page).toHaveScreenshot(`timeline-far-${theme}.png`);
      await month(page, "October 2025").hover();
      await page.waitForTimeout(300);
      await expect(page).toHaveScreenshot(`timeline-far-lines-${theme}.png`);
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
  // And the calendar's days add up to it.
  const labels = await days(page, "August 2026").evaluateAll((all) => all.map((d) => d.getAttribute("aria-label")!));
  expect(labels.reduce((n, l) => n + Number(l.match(/(\d+) items?$/)![1]), 0)).toBe(said);
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(august.locator("[data-day]")).toHaveCount(said);
});

test("v0_40_4 a month far back is loaded on its own, and Back to newest returns", async ({ page }) => {
  await timeline(page);
  await month(page, "November 2025").click();
  await expect(banner(page)).toHaveText("November 2025 and earlier");
  await expect(page.locator("[data-month]").first()).toHaveAttribute("data-month", "2025-11");
  await expect(month(page, "November 2025")).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "Back to newest" }).click();
  await expect(page.getByRole("heading", { name: /^Today/ })).toBeInViewport();
  await expect(banner(page)).toHaveCount(0);
  await page.mouse.move(400, 400);
  await expect(month(page, "September 2026")).toHaveAttribute("aria-current", "true");
});

test("v0_40_4 a day's dot takes the list to that day, loaded or not", async ({ page }) => {
  await timeline(page);
  // The month's first day is its last row, more than a page below its heading.
  const dot = days(page, "June 2026").last();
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

/** Whether all of a month's name can be seen: inside the calendar's own scrolled area and the window. */
const inView = (page: Page, name: string) =>
  month(page, name).evaluate((el) => {
    const box = el.closest("nav")!.getBoundingClientRect();
    const { top, bottom } = el.getBoundingClientRect();
    return top >= box.top && bottom <= Math.min(box.bottom, window.innerHeight);
  });
const scrollList = (page: Page, key: string) =>
  page.evaluate((k) => document.querySelector(`[data-month="${k}"]`)!.scrollIntoView({ block: "start" }), key);

test("v0_40_4 the calendar follows the list, and stays put under the mouse", async ({ page }) => {
  await timeline(page);
  const position = () => calendar(page).evaluate((el) => el.scrollTop);
  await month(page, "November 2025").click();
  await expect(month(page, "November 2025")).toHaveAttribute("aria-current", "true");
  await page.mouse.move(400, 400);
  await expect.poll(() => inView(page, "November 2025")).toBe(true);
  await page.waitForTimeout(500);
  const far = await position();
  expect(far).toBeGreaterThan(50);

  // With the mouse in it the name still changes, and nothing moves.
  await calendar(page).hover();
  await page.getByRole("button", { name: "Back to newest" }).evaluate((el) => (el as HTMLElement).click());
  await expect(month(page, "September 2026")).toHaveAttribute("aria-current", "true");
  await page.waitForTimeout(500);
  expect(await position()).toBe(far);

  await page.mouse.move(400, 400);
  await expect.poll(position).toBe(0);
  await scrollList(page, "2026-08");
  await expect(month(page, "August 2026")).toHaveAttribute("aria-current", "true");
  // Reading on, with the mouse over the list all the while.
  const more = page.getByRole("button", { name: "Load more" });
  for (let rows = 60; (await page.locator('[data-month="2025-12"]').count()) === 0; rows += 60) {
    await more.evaluate((el) => (el as HTMLElement).click());
    await expect.poll(() => page.locator("[data-day]").count()).toBeGreaterThan(rows);
  }
  await scrollList(page, "2025-12");
  await expect(month(page, "December 2025")).toHaveAttribute("aria-current", "true");
  await expect.poll(position).toBeGreaterThan(20);
  await expect.poll(() => inView(page, "December 2025")).toBe(true);
  await expect(calendar(page).locator("[aria-current]")).toHaveCount(1);
});

test("v0_40_4 the calendar is one unbroken grid back to the first Object", async ({ page }) => {
  await timeline(page);
  // Every day from today back to the oldest, drawn once, on one pitch.
  const { centers, oldest } = await calendar(page).evaluate((nav) => {
    const at = [...nav.querySelectorAll("path")].flatMap((p) =>
      [...p.getAttribute("d")!.matchAll(/M([\d.]+) ([\d.]+)a([\d.]+)/g)].map((m) => `${Number(m[1]) + Number(m[3])},${m[2]}`),
    );
    return { centers: at, oldest: [...nav.querySelectorAll<HTMLElement>("[data-dot]")].at(-1)!.dataset.dot! };
  });
  const count = Math.round((Date.UTC(2026, 8, 15) - Date.parse(oldest)) / 86_400_000) + 1;
  expect(count).toBeGreaterThan(350);
  expect(new Set(centers).size).toBe(count);
  expect(centers).toHaveLength(count);
  for (const c of centers) for (const n of c.split(",")) expect((Number(n) / 15.5) % 1).toBeCloseTo(0.5, 5);
  // The year once, where it changes.
  await expect(calendar(page).getByText(/\d{4}/)).toHaveText(["Dec 2025"]);
  await expect(calendar(page).locator("[data-today]")).toHaveCount(1);
});

test("v0_40_4 a scroll while a far month loads doesn't mark another month", async ({ page }) => {
  await timeline(page);
  await page.evaluate(() => {
    type Handler = (a: Record<string, unknown>) => unknown;
    const m = (window as unknown as { __tesseract_mock: { getCommand: (c: string) => Handler; setCommand: (c: string, h: Handler) => void } })
      .__tesseract_mock;
    const list = m.getCommand("list_timeline");
    m.setCommand("list_timeline", (a) => new Promise((done) => setTimeout(() => done(list(a)), 600)));
  });
  await month(page, "December 2025").click();
  await scrollList(page, "2026-08");
  await expect(banner(page)).toHaveText("December 2025 and earlier");
  await expect(page.locator("[data-month]").first()).toHaveAttribute("data-month", "2025-12");
  await page.waitForTimeout(200);
  await expect(month(page, "December 2025")).toHaveAttribute("aria-current", "true");
});

test("v0_40_4 a month with nothing in it goes to the next older one that has something", async ({ page }) => {
  await timeline(page);
  await expect(days(page, "April 2026")).toHaveCount(0);
  await month(page, "April 2026").click();
  await expect(month(page, "March 2026")).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("heading", { name: /^March/ })).toBeInViewport();
});

test("v0_40_4 the calendar is two tab stops, with arrow keys inside each", async ({ page }) => {
  await timeline(page);
  await expect(calendar(page).locator('[data-dot][tabindex="0"]')).toHaveCount(1);
  await expect(calendar(page).locator('[data-name][tabindex="0"]')).toHaveCount(1);
  const focused = () => page.evaluate(() => ({ ...(document.activeElement as HTMLElement).dataset }));
  await month(page, "September 2026").focus();
  await page.keyboard.press("ArrowDown");
  expect(await focused()).toMatchObject({ name: "2026-08" });
  await page.keyboard.press("Home");
  await page.keyboard.press("Tab");
  const first = (await focused()).dot!;
  expect(first).toBe("2026-09-15");
  await page.keyboard.press("ArrowDown");
  const down = (await focused()).dot!;
  expect(Date.parse(first) - Date.parse(down)).toBeGreaterThanOrEqual(7 * 86_400_000);
  await page.keyboard.press("End");
  const last = (await focused()).dot!;
  expect(last).toMatch(/^2025-/);
  // Enter goes there, like a click.
  await page.keyboard.press("Enter");
  await expect(page.locator(`[data-day="${last}"]`).first()).toBeInViewport();
  // And the calendar is one press of Tab to leave.
  await page.locator(`[data-dot="${last}"]`).focus();
  await page.keyboard.press("Tab");
  expect((await focused()).dot).toBeUndefined();
  expect((await focused()).name).toBeUndefined();
});

test("v0_40_4 filters apply to the headings and the dots", async ({ page }) => {
  await timeline(page);
  const heading = page.locator('[data-month="2026-08"]').getByRole("heading");
  const all = await heading.innerText();
  const busy = await days(page, "August 2026").count();
  await page.getByRole("combobox").filter({ hasText: "Type" }).click();
  await page.getByRole("option", { name: "voice memo" }).click();
  await page.keyboard.press("Escape");
  await expect(heading).not.toHaveText(all);
  expect(await days(page, "August 2026").count()).toBeLessThan(busy);
  await days(page, "August 2026").first().hover();
  await expect(page.getByRole("tooltip")).toHaveText(/^\w{3}, Aug \d+\n\d+ items?\n\d+ Voice memos?$/);
  await expect(page).toHaveScreenshot("timeline-filtered.png");
});

/** The months that are faded, and those with their lines drawn. */
const looks = (page: Page) =>
  calendar(page).evaluate((nav) => {
    const months = [...nav.querySelectorAll<HTMLElement>("[data-calendar-month]")];
    const those = (test: (m: HTMLElement) => boolean) => months.filter(test).map((m) => m.dataset.calendarMonth);
    return {
      faded: those((m) => getComputedStyle(m).opacity !== "1"),
      lined: those((m) => getComputedStyle(m.querySelector("[data-lines]")!).opacity !== "0"),
    };
  });

test("v0_40_4 a month's lines show only while its name is pointed at or focused, and no dot moves", async ({ page }) => {
  await timeline(page);
  const plain = { faded: [], lined: [] };
  const dots = () => calendar(page).evaluate((nav) => [...nav.querySelectorAll("[data-dot], path")].map((d) => JSON.stringify(d.getBoundingClientRect())));
  const before = await dots();
  expect(await looks(page)).toEqual(plain);

  await month(page, "June 2026").hover();
  await page.waitForTimeout(300);
  const { faded, lined } = await looks(page);
  expect(lined).toEqual(["2026-06"]);
  expect(faded).not.toContain("2026-06");
  expect(faded).toHaveLength((await calendar(page).getByRole("group").count()) - 1);
  expect(await dots()).toEqual(before);
  await expect(page).toHaveScreenshot("timeline-month-lines.png");

  await page.mouse.move(400, 400);
  await expect.poll(() => looks(page)).toEqual(plain);

  // The same from the keyboard.
  await month(page, "September 2026").focus();
  await page.keyboard.press("ArrowDown");
  await expect.poll(async () => (await looks(page)).lined).toEqual(["2026-08"]);
  await page.keyboard.press("Tab");
  await expect.poll(() => looks(page)).toEqual(plain);
});

test.describe("with less motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });

  test("v0_40_4 the lines come and go at once", async ({ page }) => {
    await timeline(page);
    const fade = await calendar(page).evaluate((nav) => {
      const month = nav.querySelector("[data-calendar-month]")!;
      return [month, month.querySelector("[data-lines]")!].map((el) => getComputedStyle(el).transitionProperty);
    });
    expect(fade).toEqual(["none", "none"]);
  });
});

test("v0_40_4 a day's tooltip has a line for each kind, the most common first", async ({ page }) => {
  await timeline(page);
  const labels = await days(page, "June 2026").evaluateAll((all) =>
    all.map((d) => Number(d.getAttribute("aria-label")!.match(/(\d+) items?$/)![1])),
  );
  await days(page, "June 2026").nth(labels.indexOf(Math.max(...labels))).hover();
  const tip = page.getByRole("tooltip");
  await expect(tip).toHaveText(/^\w{3}, Jun \d+\n\d+ items(\n\d+ [A-Z][\w ]+){2,}$/);
  const [, total, ...kinds] = (await tip.innerText()).split("\n");
  const counts = kinds.map((k) => parseInt(k, 10));
  expect(counts.reduce((a, b) => a + b, 0)).toBe(parseInt(total, 10));
  expect(counts).toEqual([...counts].sort((a, b) => b - a));
  // Beside the calendar, never over it.
  const [bubble, grid] = [(await tip.boundingBox())!, (await calendar(page).boundingBox())!];
  expect(bubble.x + bubble.width).toBeLessThanOrEqual(grid.x);
  // Pointing at a day dims nothing and draws no lines.
  expect(await looks(page)).toEqual({ faded: [], lined: [] });
  await expect(page).toHaveScreenshot("timeline-tooltip.png");
});

/** Records what the app hands to the computer, and lets a test refuse it. */
const outside = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as {
      __opened: unknown[];
      __tesseract_mock: { setCommand: (c: string, h: (a: Record<string, unknown>) => unknown) => void };
    };
    w.__opened = [];
    w.__tesseract_mock.setCommand("plugin:opener|open_url", (a) => void w.__opened.push(a.url));
    w.__tesseract_mock.setCommand("open_attachment", (a) =>
      a.objectId === "obj-pdf-rag"
        ? void w.__opened.push(a.objectId)
        : Promise.reject(new Error("its file isn't on this computer")),
    );
  });
const opened = (page: Page) => page.evaluate(() => (window as unknown as { __opened: unknown[] }).__opened);
const row = (page: Page, text: string) => page.locator("[data-day]").filter({ hasText: text }).first();
const toast = (page: Page) => page.locator("[data-sonner-toast]");

test("v0_40_4 a click opens a picture, a link and a PDF", async ({ page }) => {
  await timeline(page);
  await outside(page);
  await row(page, "Whiteboard: the two version counters").click();
  await expect(page.locator(".board-lightbox img")).toBeVisible();
  // The preview starts listening for Escape a moment after it is drawn.
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.locator(".board-lightbox")).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await row(page, "How to choose paint for small rooms").click();
  await row(page, "Retrieval-augmented generation").click();
  await expect.poll(() => opened(page)).toEqual(["https://www.example.com/rooms", "obj-pdf-rag"]);
  await expect(toast(page)).toHaveCount(0);
  // The keyboard has the same way in.
  await row(page, "Retrieval-augmented generation").getByRole("button").press("Enter");
  await expect.poll(async () => (await opened(page)).length).toBe(3);
});

test("v0_40_4 a file that isn't there says so", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __tesseract_mock?: { writeFile: (p: string, u: string) => void } };
    const wait = setInterval(() => {
      if (!w.__tesseract_mock) return;
      clearInterval(wait);
      w.__tesseract_mock.writeFile("C:/Vault/attachments/whiteboard.png", "data:image/png;base64,AAAA");
    }, 0);
  });
  await timeline(page);
  await outside(page);
  await row(page, "Whiteboard: the two version counters").click();
  await expect(toast(page)).toContainText("its file is missing or damaged");
  await expect(page.locator(".board-lightbox")).toHaveCount(0);
  await row(page, "Heater manual").click();
  await expect(toast(page).filter({ hasText: "Couldn't open “Heater manual”: its file isn't on this computer" })).toBeVisible();
  // And one the computer refuses to open.
  await page.evaluate(() => {
    const w = window as unknown as { __tesseract_mock: { setCommand: (c: string, h: () => unknown) => void } };
    w.__tesseract_mock.setCommand("open_attachment", () => Promise.reject(new Error("no program for it")));
  });
  await row(page, "Retrieval-augmented generation").click();
  await expect(toast(page).filter({ hasText: "no program for it" })).toBeVisible();
});

test("v0_40_4 a PDF opens from the Inbox too, and says so when it can't", async ({ page }) => {
  await open(page);
  await outside(page);
  const card = page.locator(".board-card").filter({ hasText: "Retrieval-augmented generation" }).first();
  await card.dblclick();
  await expect.poll(() => opened(page)).toEqual(["obj-pdf-rag"]);
  await page.evaluate(() => {
    const w = window as unknown as { __tesseract_mock: { setCommand: (c: string, h: () => unknown) => void } };
    w.__tesseract_mock.setCommand("open_attachment", () => Promise.reject(new Error("its file is missing")));
  });
  await card.dblclick();
  await expect(toast(page).filter({ hasText: "its file is missing" })).toBeVisible();
});

test("v0_40_4 only rows that open have the pointer, and choosing rows to re-tag opens none", async ({ page }) => {
  await timeline(page);
  await outside(page);
  const cursor = (text: string) => row(page, text).evaluate((el) => getComputedStyle(el).cursor);
  expect(await cursor("Retrieval-augmented generation")).toBe("pointer");
  expect(await cursor("Install 0.11.0 on the phone")).not.toBe("pointer");
  await page.getByRole("button", { name: "Re-tag…" }).click();
  await row(page, "Retrieval-augmented generation").click();
  await expect(row(page, "Retrieval-augmented generation").getByRole("checkbox")).not.toBeChecked();
  await row(page, "Whiteboard: the two version counters").click();
  await page.waitForTimeout(200);
  expect(await opened(page)).toEqual([]);
  await expect(page.locator(".board-lightbox")).toHaveCount(0);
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
  await expect(page.getByText("Couldn't load the calendar.")).toBeVisible();
  await expect(page.getByText("Nothing here.")).toHaveCount(0);
});

test.describe("a small window", () => {
  test.use({ viewport: { width: 800, height: 600 } });

  test("v0_40_4 the calendar steps aside", async ({ page }) => {
    await timeline(page);
    await expect(calendar(page)).toHaveCount(0);
    const row = (await page.locator("[data-day]").first().boundingBox())!;
    expect(row.width).toBeGreaterThan(600);
    await expect(page).toHaveScreenshot("timeline-narrow.png");
  });
});

test("v0_40_4 the Folder view opens a picture and a link the same way", async ({ page }) => {
  await open(page);
  await outside(page);
  await rail(page, "Folders");
  const item = (text: string) => page.locator(".content-row").filter({ hasText: text });
  await item("Whiteboard: the two version counters").dblclick();
  await expect(page.locator(".board-lightbox img")).toBeVisible();
  await page.locator(".board-lightbox").click({ position: { x: 5, y: 5 } });
  await item("Architecture Decision Records").dblclick();
  await expect.poll(() => opened(page)).toEqual([expect.stringContaining("adr.github.io")]);
});

test("v0_40_4 an item without a real date does not stretch the calendar back to 1970", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    type H = (a: Record<string, unknown>) => { createdAt: number; type: string }[];
    const m = (window as unknown as { __tesseract_mock: { setCommand: (c: string, h: H) => void; getCommand: (c: string) => H } })
      .__tesseract_mock;
    const entries = m.getCommand("timeline_entries");
    m.setCommand("timeline_entries", (a) => [...entries(a), { createdAt: 0, type: "note" }]);
  });
  await rail(page, "Timeline");
  await expect(calendar(page).getByRole("button", { name: /Sep/ }).first()).toBeVisible();
  await expect(calendar(page).getByText(/2025/).first()).toBeAttached();
  await expect(calendar(page).getByText(/19\d\d|200\d/)).toHaveCount(0);
});
