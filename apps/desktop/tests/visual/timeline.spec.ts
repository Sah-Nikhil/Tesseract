import type { Locator } from "@playwright/test";
import { emit, expect, open, rail, test, unhandledCommands, type Page } from "./fixtures";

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

/** A day's rows, and everything of a month. */
const section = (page: Page, day: string) => page.locator(`[data-section="${day}"]`);
const rows = (page: Page) => page.locator("[data-object]");

/** How far a day is below the line where reading starts: under the bar of a list that starts further back. */
const offTop = (page: Page, day: string) =>
  section(page, day).evaluate((el) => {
    const bar = document.querySelector<HTMLElement>("[role=status]")?.offsetHeight ?? 0;
    return el.getBoundingClientRect().top - el.closest(".overflow-y-auto")!.getBoundingClientRect().top - bar;
  });
const scrollTop = (page: Page) => rows(page).first().evaluate((el) => el.closest(".overflow-y-auto")!.scrollTop);
const setScroll = (page: Page, top: number) =>
  rows(page).first().evaluate((el, to) => void (el.closest(".overflow-y-auto")!.scrollTop = to), top);
/** Waits until the list has stopped, bounce and all. */
const still = async (page: Page) => {
  await expect(page.locator("[data-gliding]")).toHaveCount(0);
  let last = -1;
  await expect
    .poll(async () => {
      const [before, now] = [last, await scrollTop(page)];
      last = now;
      return now === before;
    }, { intervals: [150] })
    .toBe(true);
};

/** Notes the scroll position on every frame from here on. `path` stops, and gives the ones that differ. */
const watchScroll = (page: Page) =>
  rows(page).first().evaluate((el) => {
    const list = el.closest(".overflow-y-auto")!;
    const w = window as unknown as { __path: number[] | null };
    const path = (w.__path = [list.scrollTop]);
    const frame = () => {
      if (w.__path !== path) return;
      if (list.scrollTop !== path.at(-1)) path.push(list.scrollTop);
      requestAnimationFrame(frame);
    };
    frame();
  });
const path = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __path: number[] | null };
    const seen = w.__path!;
    w.__path = null;
    return seen;
  });
/** Seen on the way: many steps in one direction, none of them most of the way, then a little back. At the
 *  very top there is nothing to bounce into. */
const expectGlide = (seen: number[], bounce = true) => {
  expect(seen.length).toBeGreaterThan(10);
  const way = seen.at(-1)! - seen[0];
  const gone = seen.map((y) => (y - seen[0]) * Math.sign(way));
  const far = gone.indexOf(Math.max(...gone));
  const steps = gone.slice(1).map((y, i) => y - gone[i]);
  expect(Math.min(...steps.slice(0, far))).toBeGreaterThan(0);
  expect(Math.max(...steps)).toBeLessThan(Math.abs(way) / 3);
  const past = gone[far] - Math.abs(way);
  if (!bounce) return expect(past).toBe(0);
  expect(past).toBeGreaterThan(3);
  expect(past).toBeLessThan(15);
  // Back in steps too small to see as a jump.
  expect(steps.slice(far).length).toBeGreaterThan(5);
  expect(Math.max(...steps.slice(far))).toBeLessThan(0.01);
  expect(Math.min(...steps.slice(far))).toBeGreaterThan(-5);
};

/** A Vault of `perDay` items on each of `days` days back from today, made of the fixtures' own. */
const bigVault = (page: Page, perDay: number, days: number) =>
  page.evaluate(
    ([n, count]) => {
      type Item = { id: string; createdAt: number; type: string };
      type Handler = (a: { filter?: object; before?: number | null; limit?: number }) => Item[];
      const m = (window as unknown as { __tesseract_mock: { getCommand: (c: string) => Handler; setCommand: (c: string, h: Handler) => void } })
        .__tesseract_mock;
      const some = m.getCommand("list_timeline")({ filter: {}, before: null, limit: 400 });
      const all = Array.from({ length: n * count }, (_, i) => ({
        ...some[i % some.length],
        id: `big-${i}`,
        createdAt: Date.now() - Math.floor(i / n) * 86_400_000 - (i % n) * 60_000,
      }));
      m.setCommand("list_timeline", (a) => all.filter((o) => a.before == null || o.createdAt < a.before).slice(0, a.limit));
      m.setCommand("timeline_entries", () => all.map(({ id, createdAt, type }) => ({ id, createdAt, type })));
    },
    [perDay, days],
  );
const bigTimeline = async (page: Page, perDay = 5, daysBack = 500) => {
  await open(page);
  await bigVault(page, perDay, daysBack);
  await rail(page, "Timeline");
  await expect(days(page, "September 2026")).toHaveCount(15);
  await page.waitForTimeout(300);
};

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ theme });

    test(`v0_40_4 the Timeline, in ${theme}`, async ({ page }) => {
      await timeline(page);
      await expect(page).toHaveScreenshot(`timeline-top-${theme}.png`);
      await month(page, "August 2026").click();
      await page.mouse.move(400, 400);
      await still(page);
      await expect(page).toHaveScreenshot(`timeline-month-${theme}.png`);
      await month(page, "December 2025").click();
      await page.mouse.move(400, 400);
      await still(page);
      await calendar(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
      await expect(page).toHaveScreenshot(`timeline-far-${theme}.png`);
      for (const [name, at] of [["December 2025", "december"], ["January 2026", "january"]]) {
        await month(page, name).hover();
        await page.waitForTimeout(300);
        await expect(page).toHaveScreenshot(`timeline-year-${at}-${theme}.png`);
      }
      await days(page, "November 2025").nth(3).hover();
      await expect(page.getByRole("tooltip")).toBeVisible();
      await page.waitForTimeout(300);
      await expect(page).toHaveScreenshot(`timeline-card-${theme}.png`);
      expect(await unhandledCommands(page)).toEqual([]);
    });
  });
}

test("v0_40_4 every day has a heading that counts all of it, not only the loaded rows", async ({ page }) => {
  await timeline(page);
  const said = (el: { innerText: () => Promise<string> }) => el.innerText().then((t) => Number(t.match(/(\d+) items?$/)![1]));
  // Of the last day only some rows fit on the first page of 60.
  const last = page.locator("[data-section]").last();
  const day = (await last.getAttribute("data-section"))!;
  const total = await said(section(page, day).getByRole("heading"));
  expect(total).toBeGreaterThan(await section(page, day).locator("[data-object]").count());
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(section(page, day).locator("[data-object]")).toHaveCount(total);
  // One heading per day, and its rows are that day's.
  const all = await page.locator("[data-section]").evaluateAll((els) =>
    els.map((el) => ({
      day: (el as HTMLElement).dataset.section,
      rows: [...new Set([...el.querySelectorAll<HTMLElement>("[data-day]")].map((r) => r.dataset.day))],
      heading: el.querySelector("h2")!.innerText,
    })),
  );
  for (const s of all) expect(s.rows).toEqual([s.day]);
  expect(new Set(all.map((s) => s.day)).size).toBe(all.length);
  expect(all[0].heading).toMatch(/^Today\s+\d+ items?$/);
  expect(all.filter((s) => s.day!.startsWith("2026-08"))[0].heading).toMatch(/^[A-Z]\w+day, August \d+\s+\d+ items?$/);
  // And the calendar says the same.
  await expect(calendar(page).locator(`[data-dot="${day}"]`)).toHaveAttribute("aria-label", new RegExp(`, ${total} items$`));
});

test("v0_40_4 the calendar stands at the window's edge, with no empty column beside it", async ({ page }) => {
  for (const width of [900, 1190, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await timeline(page);
    const [name, row, dots] = [
      (await calendar(page).locator("[data-name]").first().boundingBox())!,
      (await rows(page).first().boundingBox())!,
      (await calendar(page).boundingBox())!,
    ];
    expect(width - (name.x + name.width)).toBeLessThan(48);
    expect(row.x + row.width).toBeLessThan(dots.x);
    // The rows take the room there is, up to a width that can still be read.
    expect(row.width).toBeGreaterThan(Math.min(960, width - 300));
  }
});

test("v0_40_4 the day being read stays at the top, and rows go under it", async ({ page }) => {
  await timeline(page);
  await days(page, "August 2026").first().click();
  await still(page);
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 330);
  await still(page);
  const top = await page.evaluate(() => {
    const list = document.querySelector("[data-object]")!.closest(".overflow-y-auto")!.getBoundingClientRect();
    const el = document.elementFromPoint(list.left + 100, list.top + 4)!;
    const under = [...document.querySelectorAll<HTMLElement>("[data-day]")].find((r) => r.getBoundingClientRect().bottom > list.top + 2)!;
    const h = el.closest("h2");
    return { offset: h && h.getBoundingClientRect().top - list.top, heading: h?.closest<HTMLElement>("[data-section]")?.dataset.section, reading: under.dataset.day, solid: h && getComputedStyle(h).backgroundColor };
  });
  expect(top.heading).toBe(top.reading);
  expect(top.offset).toBe(0);
  expect(top.solid).not.toMatch(/, 0\)|transparent|\/ 0/);
  await expect(page).toHaveScreenshot("timeline-sticky.png");
});

test("v0_40_4 a place beyond the loaded rows is loaded and travelled to, down and up", async ({ page }) => {
  await timeline(page);
  // Rows before its first day, all newer than the end of the first page.
  const dot = days(page, "June 2026").last();
  const day = (await dot.getAttribute("data-dot"))!;
  await expect(section(page, day)).toHaveCount(0);
  await watchScroll(page);
  await dot.click();
  await expect(section(page, day)).toHaveCount(1);
  await still(page);
  expectGlide(await path(page));
  expect(Math.abs(await offTop(page, day))).toBeLessThan(1);
  await expect(section(page, day).getByRole("heading")).toBeInViewport();
  await expect(month(page, "June 2026")).toHaveAttribute("aria-current", "true");
  await expect(page).toHaveScreenshot("timeline-day.png");
  // The list still begins today.
  await expect(banner(page)).toHaveCount(0);
  await expect(page.locator("[data-section]").first()).toHaveAttribute("data-section", "2026-09-15");

  // A month's name goes to its newest day, and up is the same.
  await watchScroll(page);
  await month(page, "August 2026").click();
  await still(page);
  expectGlide((await path(page)));
  const newest = (await days(page, "August 2026").first().getAttribute("data-dot"))!;
  expect(Math.abs(await offTop(page, newest))).toBeLessThan(1);

  // The very oldest day reaches the top too, though there is nothing under it.
  const oldest = calendar(page).locator("[data-dot]").last();
  const first = (await oldest.getAttribute("data-dot"))!;
  await oldest.click();
  await expect(section(page, first)).toHaveCount(1);
  await still(page);
  expect(Math.abs(await offTop(page, first))).toBeLessThan(1);

  await watchScroll(page);
  await calendar(page).locator('[data-dot="2026-09-15"]').evaluate((el) => (el as HTMLElement).click());
  await still(page);
  expectGlide(await path(page), false);
  expect(await scrollTop(page)).toBe(0);
});

test("v0_40_4 the wheel during the bounce stops it where it is", async ({ page }) => {
  await bigTimeline(page);
  const day = (await days(page, "July 2026").first().getAttribute("data-dot"))!;
  // The wheel turns on the first frame on which the list has gone past the day.
  await rows(page).first().evaluate((el, target) => {
    const list = el.closest(".overflow-y-auto")!;
    const w = window as unknown as { __caught: number | null };
    w.__caught = null;
    const frame = () => {
      const heading = document.querySelector(`[data-section="${target}"]`);
      const past = heading ? list.getBoundingClientRect().top - heading.getBoundingClientRect().top : 0;
      if (past > 3 && past < 15 && list.matches("[data-gliding]")) {
        list.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
        w.__caught = list.scrollTop;
        return;
      }
      requestAnimationFrame(frame);
    };
    frame();
  }, day);
  await days(page, "July 2026").first().click();
  const caught = () => page.evaluate(() => (window as unknown as { __caught: number | null }).__caught);
  await expect.poll(caught).not.toBeNull();
  await expect(page.locator("[data-gliding]")).toHaveCount(0);
  await still(page);
  expect(await scrollTop(page)).toBe(await caught());
});

test("v0_40_4 the month chosen stays marked on the way, and the wheel takes over at once", async ({ page }) => {
  await timeline(page);
  await month(page, "January 2026").click();
  await still(page);
  await page.evaluate(() => {
    const seen = ((window as unknown as { __marked: Set<string> }).__marked = new Set());
    new MutationObserver(() => {
      for (const el of document.querySelectorAll<HTMLElement>("[data-name][aria-current]")) seen.add(el.dataset.name!);
    }).observe(document.querySelector("nav[aria-label=Calendar]")!, { subtree: true, attributes: true });
  });
  await month(page, "August 2026").evaluate((el) => (el as HTMLElement).click());
  await still(page);
  expect(await page.evaluate(() => [...(window as unknown as { __marked: Set<string> }).__marked])).toEqual(["2026-08"]);

  await page.mouse.move(400, 400);
  const from = await scrollTop(page);
  await month(page, "January 2026").evaluate((el) => (el as HTMLElement).click());
  await expect.poll(() => scrollTop(page), { intervals: [20] }).toBeGreaterThan(from + 1000);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(400);
  const stopped = await scrollTop(page);
  await page.waitForTimeout(500);
  expect(await scrollTop(page)).toBe(stopped);
  const newest = (await days(page, "January 2026").first().getAttribute("data-dot"))!;
  expect(await offTop(page, newest)).toBeGreaterThan(500);
  // A key does the same, but not one that moves about in the calendar.
  await month(page, "January 2026").focus();
  await page.keyboard.press("Enter");
  await page.waitForTimeout(100);
  await page.keyboard.press("ArrowDown");
  await still(page);
  expect(Math.abs(await offTop(page, newest))).toBeLessThan(1);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await month(page, "August 2026").evaluate((el) => (el as HTMLElement).click());
  await expect.poll(() => offTop(page, newest), { intervals: [20] }).toBeGreaterThan(1000);
  await page.keyboard.press("ArrowDown");
  await still(page);
  const august = (await days(page, "August 2026").first().getAttribute("data-dot"))!;
  expect(await offTop(page, august)).toBeLessThan(-500);
  // The month where it stopped is the one that is marked.
  const reading = await page.evaluate(
    () => [...document.querySelectorAll<HTMLElement>("[data-section]")].filter((s) => s.getBoundingClientRect().top <= 2).at(-1)!.dataset.month,
  );
  await expect(calendar(page).locator("[data-name][aria-current]")).toHaveAttribute("data-name", reading!);
});

test("v0_40_4 with too many rows on the way the list starts there, sliding in", async ({ page }) => {
  await bigTimeline(page);
  await page.evaluate(() => {
    const w = window as unknown as { __slides: { from: string; ms: number }[]; __limits: number[] };
    w.__slides = [];
    const real = Object.getOwnPropertyDescriptor(Element.prototype, "animate")!.value as (...a: unknown[]) => Animation;
    Element.prototype.animate = function (frames, options) {
      if (Array.isArray(frames)) w.__slides.push({ from: String(frames[0].transform), ms: (options as KeyframeAnimationOptions).duration as number });
      return real.call(this, frames, options);
    };
  });
  const slides = () => page.evaluate(() => (window as unknown as { __slides: { from: string; ms: number }[] }).__slides);
  await month(page, "December 2025").click();
  await expect(banner(page)).toHaveText("December 2025 and earlier");
  await expect(page.locator("[data-section]").first()).toHaveAttribute("data-section", "2025-12-31");
  await expect(month(page, "December 2025")).toHaveAttribute("aria-current", "true");
  await expect(rows(page)).toHaveCount(60);
  expect(await slides()).toEqual([{ from: "translateY(2rem)", ms: 350 }]);
  await page.waitForTimeout(400);
  expect(Math.abs(await offTop(page, "2025-12-31"))).toBeLessThan(1);
  await expect(page).toHaveScreenshot("timeline-start.png");

  // Further down in the same list is travelled to again, under the bar.
  await watchScroll(page);
  await calendar(page).locator('[data-dot="2025-11-20"]').evaluate((el) => (el as HTMLElement).click());
  await expect(section(page, "2025-11-20")).toHaveCount(1);
  await still(page);
  expectGlide(await path(page));
  expect(Math.abs(await offTop(page, "2025-11-20"))).toBeLessThan(1);
  await expect(banner(page)).toHaveText("December 2025 and earlier");

  await page.getByRole("button", { name: "Back to newest" }).click();
  await expect(page.getByRole("heading", { name: /^Today/ })).toBeInViewport();
  await expect(banner(page)).toHaveCount(0);
  expect(await scrollTop(page)).toBe(0);
  expect((await slides()).slice(1)).toEqual([{ from: "translateY(-2rem)", ms: 350 }]);
  await expect(month(page, "September 2026")).toHaveAttribute("aria-current", "true");
});

test("v0_40_4 a day deep inside a month of thousands starts its own list", async ({ page }) => {
  await bigTimeline(page, 200, 40);
  await calendar(page).locator('[data-dot="2026-08-20"]').click();
  await expect(banner(page)).toHaveText("August 20, 2026 and earlier");
  await expect(rows(page)).toHaveCount(60);
  await expect.poll(async () => Math.abs(await offTop(page, "2026-08-20"))).toBeLessThan(1);
});

/** Whether all of something in the calendar can be seen: inside its own scrolled area and the window. */
const inView = (el: Locator) =>
  el.evaluate((e) => {
    const box = e.closest("nav")!.getBoundingClientRect();
    const { top, bottom } = e.getBoundingClientRect();
    return top >= box.top && bottom <= Math.min(box.bottom, window.innerHeight);
  });
const scrollList = (page: Page, key: string) =>
  page.evaluate((k) => {
    // Not `scrollIntoView`, which leaves room for the day's heading.
    const el = document.querySelector(`[data-month="${k}"]`)!;
    const list = el.closest(".overflow-y-auto")!;
    list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top;
  }, key);
const column = (page: Page) => calendar(page).evaluate((el) => el.scrollTop);
/** What an Object arriving from the phone does. */
const refetch = (page: Page) => emit(page, "objects-changed", {});

test("v0_40_4 the calendar follows the list when it reaches another month", async ({ page }) => {
  await timeline(page);
  // Reading on, with the mouse over the list all the while.
  const more = page.getByRole("button", { name: "Load more" });
  for (let n = 60; (await page.locator('[data-month="2025-12"]').count()) === 0; n += 60) {
    await more.evaluate((el) => (el as HTMLElement).click());
    await expect.poll(() => rows(page).count()).toBeGreaterThan(n);
  }
  await page.mouse.move(400, 400);
  expect(await column(page)).toBe(0);
  await scrollList(page, "2025-12");
  await expect(month(page, "December 2025")).toHaveAttribute("aria-current", "true");
  await expect.poll(() => column(page)).toBeGreaterThan(20);
  await expect.poll(() => inView(month(page, "December 2025"))).toBe(true);
  await expect(calendar(page).locator("[aria-current]")).toHaveCount(1);
  await scrollList(page, "2026-09");
  await expect.poll(() => column(page)).toBe(0);
});

test("v0_40_4 the calendar never goes back by itself: not when the mouse leaves, nor for new counts", async ({ page }) => {
  await bigTimeline(page);
  await calendar(page).hover();
  await page.mouse.wheel(0, 700);
  await page.waitForTimeout(400);
  const there = await column(page);
  expect(there).toBeGreaterThan(400);
  const add = () =>
    page.evaluate(() => {
      type H = (a: object) => { createdAt: number; type: string }[];
      const m = (window as unknown as { __tesseract_mock: { getCommand: (c: string) => H; setCommand: (c: string, h: H) => void } }).__tesseract_mock;
      const entries = m.getCommand("timeline_entries");
      // A day older than all the others as well: the months themselves are new.
      m.setCommand("timeline_entries", (a) => {
        const all = entries(a);
        return [{ createdAt: Date.now(), type: "note" }, ...all, { createdAt: all.at(-1)!.createdAt - 86_400_000, type: "note" }];
      });
    });
  for (const x of [null, 400, null]) {
    if (x !== null) await page.mouse.move(x, 400);
    else await calendar(page).hover();
    for (let i = 0; i < 2; i++) {
      const before = await calendar(page).locator('[data-dot="2026-09-15"]').getAttribute("aria-label");
      await add();
      await refetch(page);
      await expect(calendar(page).locator('[data-dot="2026-09-15"]')).not.toHaveAttribute("aria-label", before!);
    }
    await page.waitForTimeout(600);
    expect(await column(page)).toBe(there);
  }
  // Nor when the keyboard leaves it, once it is where the user put it.
  await month(page, "September 2026").focus();
  await page.keyboard.press("ArrowDown");
  await calendar(page).evaluate((el, top) => (el.scrollTop = top), there);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.waitForTimeout(500);
  expect(await column(page)).toBe(there);
  // Its own end doesn't scroll the page.
  await calendar(page).hover();
  await calendar(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
  const listAt = await scrollTop(page);
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(400);
  expect(await scrollTop(page)).toBe(listAt);
});

test("v0_40_4 opening a row brings its day into view in the calendar and rings it", async ({ page }) => {
  await bigTimeline(page);
  await outside(page);
  const ringed = calendar(page).locator("[data-opened]");
  await calendar(page).hover();
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(400);
  const picture = rows(page).filter({ hasText: "· Image" }).first();
  await picture.click();
  await expect(ringed).toHaveAttribute("data-dot", (await picture.getAttribute("data-day"))!);
  await expect.poll(() => inView(ringed)).toBe(true);

  // The same day again, after the column was moved by hand; and in view already, nothing moves.
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.locator(".board-lightbox")).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await calendar(page).hover();
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(400);
  expect(await inView(ringed)).toBe(false);
  await picture.click();
  await expect.poll(() => inView(ringed)).toBe(true);
  await expect(async () => {
    await page.keyboard.press("Escape");
    await expect(page.locator(".board-lightbox")).toHaveCount(0, { timeout: 500 });
  }).toPass();
  await page.waitForTimeout(600);
  // The first week is out of view, and the link's is not.
  await calendar(page).evaluate((el) => (el.scrollTop = 12));
  const link = page.locator('[data-section]:not([data-section="2026-09-15"], [data-section="2026-09-14"], [data-section="2026-09-13"]) [data-object]').filter({ hasText: "· Bookmark" }).first();
  const day = (await link.getAttribute("data-day"))!;
  await link.click();
  await expect(ringed).toHaveAttribute("data-dot", day);
  await page.waitForTimeout(500);
  expect(await column(page)).toBe(12);

  // Choosing rows to re-tag opens nothing, so it rings nothing.
  await page.getByRole("button", { name: "Re-tag…" }).click();
  await section(page, "2026-09-14").locator("[data-object]").first().click();
  await expect(ringed).toHaveAttribute("data-dot", day);
  // Reading on into another month leaves it behind.
  await month(page, "August 2026").click();
  await expect(ringed).toHaveCount(0);
});

test("v0_40_4 Back from a note returns to the same rows, filter and calendar, and the rail starts afresh", async ({ page }) => {
  await timeline(page);
  await page.getByRole("combobox").filter({ hasText: "Type" }).click();
  await page.getByRole("option", { name: "note" }).click();
  await page.keyboard.press("Escape");
  await month(page, "February 2026").click();
  await still(page);
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 150);
  await still(page);
  const list = page.locator("[data-object]");
  const count = await list.count();
  const visible = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("[data-object]")]
        .map((r) => [r.dataset.object, Math.round(r.getBoundingClientRect().top)] as const)
        .filter(([, top]) => top > -80 && top < window.innerHeight),
    );
  const before = await visible();
  // A place of the user's own, which the calendar would not choose.
  await calendar(page).evaluate((el) => (el.scrollTop += 10));
  const at = await column(page);
  expect(at).toBeGreaterThan(9);
  const row = page.locator(`[data-object="${before[4][0]}"]`);
  const day = (await row.getAttribute("data-day"))!;
  await row.click();
  await expect(calendar(page)).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as { __tops: number[] };
    w.__tops = [];
    const look = () => {
      const el = document.querySelector("[data-object]")?.closest(".overflow-y-auto");
      if (el) w.__tops.push(el.scrollTop);
      requestAnimationFrame(look);
    };
    look();
  });
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(calendar(page)).toBeVisible();
  await page.waitForTimeout(600);
  await expect(list).toHaveCount(count);
  expect(await visible()).toEqual(before);
  // There at once, with nothing moving.
  expect(new Set(await page.evaluate(() => (window as unknown as { __tops: number[] }).__tops)).size).toBe(1);
  expect(await column(page)).toBe(at);
  const ringed = calendar(page).locator("[data-opened]");
  await expect(ringed).toHaveAttribute("data-dot", day);
  expect(await inView(ringed)).toBe(true);
  await expect(page.locator("[data-object]").filter({ hasText: "Voice memo" })).toHaveCount(0);
  await page.mouse.move(400, 300);
  await expect(page).toHaveScreenshot("timeline-back.png");

  // Clicked from the Timeline itself, and from elsewhere.
  for (let i = 0; i < 2; i++) {
    await rail(page, "Timeline");
    await expect(page.getByRole("heading", { name: /^Today/ })).toBeInViewport();
    expect(await scrollTop(page)).toBe(0);
    await expect(ringed).toHaveCount(0);
    await rail(page, "Notes");
  }
});

test("v0_40_4 the calendar is unbroken inside a year, and breaks clean between two", async ({ page }) => {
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
  // A row for every week but the two between the years.
  const filled = new Set(centers.map((c) => Math.floor(Number(c.split(",")[1]) / 15.5)));
  const empty = Array.from({ length: Math.max(...filled) }, (_, row) => row).filter((row) => !filled.has(row));
  expect(empty).toHaveLength(2);
  expect(empty[1]).toBe(empty[0] + 1);
  // The year is in that gap, on the dots' own left edge, and nowhere else.
  await expect(calendar(page).getByText(/\d{4}/)).toHaveText(["2025"]);
  await expect(calendar(page).locator('[data-name="2025-12"]')).toHaveText("Dec");
  const at = await calendar(page).evaluate((nav) => {
    const grid = nav.querySelector("[data-year]")!.parentElement!.getBoundingClientRect();
    const words = document.createRange();
    words.selectNodeContents(nav.querySelector("[data-year]")!);
    const { left, top, bottom } = words.getBoundingClientRect();
    const lines = (m: string) => nav.querySelector(`[data-calendar-month="${m}"] [data-lines]`)!.getAttribute("d")!;
    return { left: left - grid.left, top: (top - grid.top) / 15.5, bottom: (bottom - grid.top) / 15.5, january: lines("2026-01"), december: lines("2025-12") };
  });
  expect(at.left).toBeCloseTo(15.5 / 2 - 5.5, 0);
  expect(at.top).toBeGreaterThanOrEqual(empty[0]);
  expect(at.bottom).toBeLessThanOrEqual(empty[1] + 1);
  // January ends at a flat line and December begins at one, with the gap between them.
  expect(at.january).toMatch(new RegExp(`M0 ${empty[0] * 15.5}H108.5$`));
  expect(at.december).toMatch(new RegExp(`^M0 ${(empty[1] + 1) * 15.5}H108.5M`));
  await expect(calendar(page).locator("[data-today]")).toHaveCount(1);
});

test("v0_40_4 a scroll while a far month loads doesn't mark another month", async ({ page }) => {
  await bigTimeline(page);
  await page.evaluate(() => {
    type Handler = (a: Record<string, unknown>) => unknown;
    const m = (window as unknown as { __tesseract_mock: { getCommand: (c: string) => Handler; setCommand: (c: string, h: Handler) => void } })
      .__tesseract_mock;
    const list = m.getCommand("list_timeline");
    m.setCommand("list_timeline", (a) => new Promise((done) => setTimeout(() => done(list(a)), 600)));
  });
  await month(page, "December 2025").click();
  await setScroll(page, 900);
  await page.waitForTimeout(150);
  await expect(banner(page)).toHaveCount(0);
  expect(await calendar(page).locator("[data-name][aria-current]").getAttribute("data-name")).toBe("2025-12");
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
  await still(page);
  await expect(page.locator('[data-month="2026-03"]').first().getByRole("heading")).toBeInViewport();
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
  expect(await inView(calendar(page).locator(`[data-dot="${last}"]`))).toBe(true);
  // Enter goes there, like a click.
  await page.keyboard.press("Enter");
  await expect(page.locator(`[data-day="${last}"]`).first()).toBeInViewport();
  await still(page);
  // And the calendar is one press of Tab to leave.
  await page.locator(`[data-dot="${last}"]`).focus();
  await page.keyboard.press("Tab");
  expect((await focused()).dot).toBeUndefined();
  expect((await focused()).name).toBeUndefined();
});

test("v0_40_4 filters apply to the headings and the dots", async ({ page }) => {
  await timeline(page);
  const heading = page.getByRole("heading", { name: /^Today/ });
  const all = await heading.innerText();
  const busy = await days(page, "August 2026").count();
  await page.getByRole("combobox").filter({ hasText: "Type" }).click();
  await page.getByRole("option", { name: "voice memo" }).click();
  await page.keyboard.press("Escape");
  await expect(heading).not.toHaveText(all);
  expect(await days(page, "August 2026").count()).toBeLessThan(busy);
  await days(page, "August 2026").first().hover();
  await expect(page.getByRole("tooltip")).toHaveText(/^\w+day, August \d+\s*\d+ Voice memos?\s*\d+ items?$/);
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

  test("v0_40_4 a jump is there at once", async ({ page }) => {
    await timeline(page);
    await month(page, "August 2026").click();
    const newest = (await days(page, "August 2026").first().getAttribute("data-dot"))!;
    expect(Math.abs(await offTop(page, newest))).toBeLessThan(1);
    // And one that has to load first.
    await watchScroll(page);
    await month(page, "January 2026").click();
    const january = (await days(page, "January 2026").first().getAttribute("data-dot"))!;
    await expect(section(page, january)).toHaveCount(1);
    await page.waitForTimeout(200);
    expect(await path(page)).toHaveLength(2);
    expect(Math.abs(await offTop(page, january))).toBeLessThan(1);
  });
});

test("v0_40_4 a day's card has its date, a line with an icon for each kind and the total", async ({ page }) => {
  await timeline(page);
  const june = days(page, "June 2026");
  const labels = await june.evaluateAll((all) => all.map((d) => Number(d.getAttribute("aria-label")!.match(/(\d+) items?$/)![1])));
  const busy = june.nth(labels.indexOf(Math.max(...labels)));
  await expect(busy).not.toHaveAttribute("title");
  await busy.hover();
  const card = page.getByRole("tooltip");
  await expect(card).toHaveCount(0);
  await expect(card).toBeVisible();
  const [title, ...lines] = (await card.innerText()).split("\n").filter(Boolean);
  expect(title).toMatch(/^\w+day, June \d+$/);
  const total = lines.pop()!;
  expect(total).toMatch(/^\d+ items$/);
  const counts = lines.map((k) => parseInt(k, 10));
  expect(counts.length).toBeGreaterThan(1);
  expect(counts.reduce((a, b) => a + b, 0)).toBe(parseInt(total, 10));
  expect(counts).toEqual([...counts].sort((a, b) => b - a));
  await expect(card.locator("svg")).toHaveCount(counts.length);
  // Not one run of words: the date is larger and heavier than the lines, and the total is quieter.
  const look = await card.evaluate((el) =>
    [...el.firstElementChild!.children].map((c) => {
      const s = getComputedStyle(c);
      return { size: parseFloat(s.fontSize), weight: Number(s.fontWeight), color: s.color, line: s.borderTopWidth };
    }),
  );
  expect(look[0].size).toBeGreaterThan(look[1].size);
  expect(look[0].weight).toBeGreaterThan(look[1].weight);
  expect(look.at(-1)!.color).not.toBe(look[1].color);
  expect(look.at(-1)!.line).toBe("1px");

  // Beside the calendar, never over it, and level with the day.
  await page.waitForTimeout(250);
  const beside = async (dot: Locator) => {
    const [box, grid, d] = [(await card.boundingBox())!, (await calendar(page).boundingBox())!, (await dot.boundingBox())!];
    expect(box.x + box.width).toBeLessThanOrEqual(grid.x);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(720);
    expect(box.y).toBeLessThanOrEqual(d.y + d.height);
    expect(box.y + box.height).toBeGreaterThanOrEqual(d.y);
  };
  await beside(busy);
  expect(await looks(page)).toEqual({ faded: [], lined: [] });
  await expect(page).toHaveScreenshot("timeline-tooltip.png");

  // At once on the next day, right to the edge of the window.
  const low = calendar(page).locator("[data-dot]").filter({ visible: true });
  const last = low.nth(await low.evaluateAll((all) => all.filter((d) => d.getBoundingClientRect().bottom < window.innerHeight).length - 1));
  await last.hover();
  await expect(card).not.toContainText(title, { timeout: 200 });
  await beside(last);

  // Gone on a click, and not back until the mouse goes to another day.
  await last.click();
  await expect(card).toHaveCount(0);
  await page.waitForTimeout(500);
  await expect(card).toHaveCount(0);
  await still(page);
  // On a scroll, and on leaving.
  await june.first().hover();
  await expect(card).toBeVisible();
  await page.mouse.wheel(0, 40);
  await expect(card).toHaveCount(0);
  await june.nth(1).hover();
  await expect(card).toBeVisible();
  await page.mouse.move(400, 400);
  await expect(card).toHaveCount(0);
  // Not for the keyboard.
  await june.first().focus();
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(500);
  await expect(card).toHaveCount(0);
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
    const row = (await rows(page).first().boundingBox())!;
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
  await expect(calendar(page).getByText("2025")).toBeAttached();
  await expect(calendar(page).getByText(/19\d\d|200\d/)).toHaveCount(0);
});

test("v0_40_4 the wheel over a calendar too short to scroll scrolls the page, and stops a jump", async ({ page }) => {
  await bigTimeline(page, 5, 100);
  const box = (await calendar(page).boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 60);
  await page.mouse.wheel(0, 300);
  await still(page);
  expect(await scrollTop(page)).toBeGreaterThan(250);

  await days(page, "July 2026").last().click();
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(1500);
  await page.mouse.wheel(0, 40); // without moving the mouse off the calendar
  await still(page);
  const stopped = await scrollTop(page);
  await page.waitForTimeout(700);
  expect(await scrollTop(page)).toBe(stopped);
  expect(Math.abs(await offTop(page, "2026-07-01"))).toBeGreaterThan(200);
});

test("v0_40_4 the room under the last row goes once it is out of sight", async ({ page }) => {
  await bigTimeline(page, 1, 60);
  const under = () =>
    rows(page).last().evaluate((el) => {
      const list = el.closest(".overflow-y-auto")!;
      return list.scrollHeight - list.scrollTop - (el.getBoundingClientRect().bottom - list.getBoundingClientRect().top);
    });
  const before = await under();
  await calendar(page).locator("[data-dot]").last().click();
  await still(page);
  expect(await under()).toBeGreaterThan(before + 200);
  const list = (await rows(page).first().boundingBox())!;
  await page.mouse.move(list.x + 200, 300);
  await page.mouse.wheel(0, -1500);
  await still(page);
  await expect.poll(under).toBeLessThan(before + 2);
});

test("v0_40_4 Back from a Canvas returns to the Timeline", async ({ page }) => {
  await timeline(page);
  await page.getByRole("button", { name: "Field notes" }).first().click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  // From the Inbox the path is enough.
  await rail(page, "Inbox");
  await page.locator(".board-card").filter({ hasText: "Field notes" }).first().dblclick();
  await expect(page.locator(".canvas-crumbs")).toContainText("Field notes");
  await expect(page.getByRole("button", { name: "Back", exact: true })).toHaveCount(0);
});

test("v0_40_4 dates travel with their rows during a jump, and stay at the top again after it", async ({ page }) => {
  await bigTimeline(page);
  await setScroll(page, 900); // in the middle of a day, so that a date is standing at the top
  await still(page);
  await rows(page).first().evaluate((el) => {
    const list = el.closest(".overflow-y-auto")!;
    const w = window as unknown as { __stacked: number; __frames: number };
    w.__stacked = w.__frames = 0;
    const before = list.scrollTop;
    const frame = () => {
      const top = list.getBoundingClientRect().top;
      if (Math.abs(list.scrollTop - before) > 200) w.__frames++;
      // The one being left fades out where it stands.
      for (const h of list.querySelectorAll<HTMLElement>("[data-section] > h2:not([data-stuck])")) {
        const section = h.parentElement!.getBoundingClientRect().top;
        const visible = Number(getComputedStyle(h).opacity) > 0.05;
        // Held back at the top while its own rows are already past it.
        if (visible && section < top - 1 && h.getBoundingClientRect().top - section > 1 && list.matches("[data-gliding]")) {
          if (Math.abs(list.scrollTop - before) > 200) w.__stacked++;
        }
      }
      requestAnimationFrame(frame);
    };
    frame();
  });
  const day = (await days(page, "June 2026").first().getAttribute("data-dot"))!;
  await days(page, "June 2026").first().click();
  await still(page);
  const seen = await page.evaluate(() => {
    const w = window as unknown as { __stacked: number; __frames: number };
    return { stacked: w.__stacked, frames: w.__frames };
  });
  expect(seen.frames).toBeGreaterThan(10);
  expect(seen.stacked).toBe(0);
  expect(Math.abs(await offTop(page, day))).toBeLessThan(1);
  await expect(page.locator("[data-gliding], [data-stuck]")).toHaveCount(0);

  // Reading on, the date stands at the top as before.
  await setScroll(page, (await scrollTop(page)) + 120);
  const heading = (await section(page, day).getByRole("heading").boundingBox())!;
  expect(Math.abs(heading.y)).toBeLessThan(1);
  await expect(section(page, day).getByRole("heading")).toHaveCSS("opacity", "1");
});
