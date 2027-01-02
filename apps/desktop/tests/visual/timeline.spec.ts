import type { Locator } from "@playwright/test";
import { beforeBoot, boardCard, emit, expect, fail, hold, open, pass, rail, sent, test, withMock, type Page } from "./fixtures";

/**
 * The Timeline's rows, headings and calendar. The older rows are `TIMELINE_ARCHIVE` in `src/mock/vault.ts`;
 * "now" is September 15, 2026, in UTC. How a glide is shaped is `lib/glide.test.ts`, and which rows go
 * together `lib/timelineBuckets.test.ts`; here it has to arrive at the right place.
 */

const TODAY = "2026-09-15";
const today = (page: Page) => page.getByRole("heading", { name: /^Today/ });
const calendar = (page: Page) => page.getByRole("navigation", { name: "Calendar" });
const month = (page: Page, name: string) => calendar(page).getByRole("button", { name, exact: true });
/** The days of a month that have something in them, newest first. */
const days = (page: Page, name: string) => calendar(page).getByRole("group", { name }).locator("[data-dot]");
const dot = (page: Page, day: string) => calendar(page).locator(`[data-dot="${day}"]`);
const dayOf = async (l: Locator) => (await l.getAttribute("data-dot"))!;
const marked = (page: Page) => calendar(page).locator("[data-name][aria-current]");
/** Says that the list starts further back than today. */
const banner = (page: Page) => page.getByText(/ and earlier$/);
const section = (page: Page, day: string) => page.locator(`[data-section="${day}"]`);
const rows = (page: Page) => page.locator("[data-object]");
const row = (page: Page, text: string) => page.locator("[data-day]").filter({ hasText: text }).first();
const toast = (page: Page) => page.locator("[data-sonner-toast]");
const filterBy = async (page: Page, type: string) => {
  await page.getByRole("combobox").filter({ hasText: "Type" }).click();
  await page.getByRole("option", { name: type }).click();
  await page.keyboard.press("Escape");
};

/** How far a day is below the line where reading starts: under the bar of a list that starts further back. */
const offTop = (page: Page, day: string) =>
  section(page, day).evaluate((el) => {
    const bar = document.querySelector<HTMLElement>("[role=status]")?.offsetHeight ?? 0;
    return el.getBoundingClientRect().top - el.closest(".overflow-y-auto")!.getBoundingClientRect().top - bar;
  });
const scrollTop = (page: Page) => rows(page).first().evaluate((el) => el.closest(".overflow-y-auto")!.scrollTop);
const setScroll = (page: Page, top: number) =>
  rows(page).first().evaluate((el, to) => void (el.closest(".overflow-y-auto")!.scrollTop = to), top);
const column = (page: Page) => calendar(page).evaluate((el) => el.scrollTop);
/** Waits until the list has stopped, bounce and all. */
async function still(page: Page) {
  await expect(page.locator("[data-gliding]")).toHaveCount(0);
  let last = -1;
  await expect
    .poll(async () => {
      const before = last;
      last = await scrollTop(page);
      return last === before;
    }, { intervals: [100] })
    .toBe(true);
}
/** The list has stopped with this day at its top. */
async function arrivedAt(page: Page, day: string) {
  await expect(section(page, day)).toHaveCount(1);
  await still(page);
  await expect.poll(async () => Math.abs(await offTop(page, day))).toBeLessThan(1);
}

async function timeline(page: Page) {
  await open(page);
  await rail(page, "Timeline");
  await expect(today(page)).toBeVisible();
  await expect(days(page, "September 2026").first()).toBeVisible();
}
/** A Vault of `perDay` items on each of `back` days back from today, made of the fixtures' own. */
async function bigTimeline(page: Page, perDay = 5, back = 500) {
  await open(page);
  await withMock(
    page,
    (mock, [n, count]) => {
      const some = mock.getCommand("list_timeline")!({ filter: {}, before: null, limit: 400 }) as { createdAt: number; type: string }[];
      const all = Array.from({ length: n * count }, (_, i) => ({
        ...some[i % some.length],
        id: `big-${i}`,
        createdAt: Date.now() - Math.floor(i / n) * 86_400_000 - (i % n) * 60_000,
      }));
      mock.setCommand("list_timeline", (a) => all.filter((o) => a.before == null || o.createdAt < Number(a.before)).slice(0, Number(a.limit)));
      mock.setCommand("timeline_entries", () => all.map(({ id, createdAt, type }) => ({ id, createdAt, type })));
    },
    [perDay, back],
  );
  await rail(page, "Timeline");
  await expect(days(page, "September 2026")).toHaveCount(15);
}

// --- Rows and headings --------------------------------------------------------------------------------

test("every day has a heading that counts all of it, not only the loaded rows, and filters count too", async ({ page }) => {
  await timeline(page);
  const count = async (day: string) => Number((await section(page, day).getByRole("heading").innerText()).match(/(\d+) items?$/)![1]);
  // Of the last day only some rows fit on the first page of 60.
  const day = (await page.locator("[data-section]").last().getAttribute("data-section"))!;
  const total = await count(day);
  expect(total).toBeGreaterThan(await section(page, day).locator("[data-object]").count());
  await page.getByRole("button", { name: "Load more" }).click();
  await expect(section(page, day).locator("[data-object]")).toHaveCount(total);
  await expect(dot(page, day)).toHaveAttribute("aria-label", new RegExp(`, ${total} items$`)); // the calendar says the same

  const all = await page.locator("[data-section]").evaluateAll((els) =>
    els.map((el) => ({
      day: (el as HTMLElement).dataset.section!,
      rows: [...new Set([...el.querySelectorAll<HTMLElement>("[data-day]")].map((r) => r.dataset.day))],
      heading: el.querySelector("h2")!.innerText,
    })),
  );
  for (const s of all) expect(s.rows).toEqual([s.day]);
  expect(new Set(all.map((s) => s.day)).size).toBe(all.length);
  expect(all[0].heading).toMatch(/^Today\s+\d+ items?$/);
  expect(all.find((s) => s.day.startsWith("2026-08"))!.heading).toMatch(/^[A-Z]\w+day, August \d+\s+\d+ items?$/);

  const before = await count(TODAY);
  const busy = await days(page, "August 2026").count();
  await filterBy(page, "voice memo");
  await expect.poll(() => count(TODAY)).toBeLessThan(before);
  expect(await days(page, "August 2026").count()).toBeLessThan(busy);
  await days(page, "August 2026").first().hover();
  await expect(page.getByRole("tooltip")).toHaveText(/^\w+day, August \d+\s*\d+ Voice memos?\s*\d+ items?$/);
});

test("the calendar stands at the window's edge, the rows take the rest, and in a small window it steps aside", async ({ page }) => {
  await timeline(page);
  for (const width of [900, 1190, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(calendar(page)).toBeVisible();
    const box = async (l: Locator) => (await l.boundingBox())!;
    const [name, first, dots] = [await box(calendar(page).locator("[data-name]").first()), await box(rows(page).first()), await box(calendar(page))];
    expect(width - (name.x + name.width)).toBeLessThan(48);
    expect(first.x + first.width).toBeLessThan(dots.x);
    expect(first.width).toBeGreaterThan(Math.min(960, width - 300)); // up to a width that can still be read
  }
  await page.setViewportSize({ width: 800, height: 600 });
  await expect(calendar(page)).toHaveCount(0);
  await expect.poll(async () => (await rows(page).first().boundingBox())!.width).toBeGreaterThan(600);
});

test("the day being read stays at the top, solid, and rows go under it", async ({ page }) => {
  await timeline(page);
  await days(page, "August 2026").first().click();
  await still(page);
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 330);
  await still(page);
  const top = await page.evaluate(() => {
    const list = document.querySelector("[data-object]")!.closest(".overflow-y-auto")!.getBoundingClientRect();
    const h = document.elementFromPoint(list.left + 100, list.top + 4)!.closest("h2")!;
    const under = [...document.querySelectorAll<HTMLElement>("[data-day]")].find((r) => r.getBoundingClientRect().bottom > list.top + 2)!;
    return { offset: h.getBoundingClientRect().top - list.top, heading: h.closest<HTMLElement>("[data-section]")!.dataset.section, reading: under.dataset.day, colour: getComputedStyle(h).backgroundColor };
  });
  expect(top.heading).toBe(top.reading);
  expect(top.offset).toBe(0);
  expect(top.colour).not.toMatch(/, 0\)|transparent|\/ 0/);
});

// --- Going somewhere ------------------------------------------------------------------------------------

/** Each place the list was on its way, one per frame. */
const watchScroll = (page: Page) =>
  rows(page).first().evaluateHandle((el) => {
    const list = el.closest(".overflow-y-auto")!;
    const path = [list.scrollTop];
    const frame = () => {
      if (list.scrollTop !== path.at(-1)) path.push(list.scrollTop);
      requestAnimationFrame(frame);
    };
    frame();
    return path;
  });

test("a place beyond the loaded rows is loaded and glided to, down and up, also the oldest day", async ({ page }) => {
  await timeline(page);
  const target = days(page, "June 2026").last();
  const day = await dayOf(target);
  await expect(section(page, day)).toHaveCount(0);
  const path = await watchScroll(page);
  await target.click();
  await arrivedAt(page, day);
  const seen = await path.jsonValue();
  expect(seen.length).toBeGreaterThan(3); // on the way, not in one jump
  expect(Math.max(...seen)).toBeGreaterThan(seen.at(-1)!); // a little past it, and back
  await expect(month(page, "June 2026")).toHaveAttribute("aria-current", "true");
  await expect(banner(page)).toHaveCount(0); // the list still begins today
  await expect(page.locator("[data-section]").first()).toHaveAttribute("data-section", TODAY);

  await month(page, "August 2026").click(); // a month's name goes to its newest day
  await arrivedAt(page, await dayOf(days(page, "August 2026").first()));
  const oldest = calendar(page).locator("[data-dot]").last(); // there is nothing under it to scroll
  const first = await dayOf(oldest);
  await oldest.click();
  await arrivedAt(page, first);
  await dot(page, TODAY).evaluate((el) => (el as HTMLElement).click());
  await still(page);
  expect(await scrollTop(page)).toBe(0);
  // A month with nothing in it goes to the next older one that has something.
  await expect(days(page, "April 2026")).toHaveCount(0);
  await month(page, "April 2026").click();
  await expect(month(page, "March 2026")).toHaveAttribute("aria-current", "true");
  await arrivedAt(page, await dayOf(days(page, "March 2026").first()));
});

test("with too many rows on the way the list starts there, sliding in, and Back to newest returns", async ({ page }) => {
  await bigTimeline(page);
  const slides = await page.evaluateHandle(() => {
    const seen: string[] = [];
    const real = Object.getOwnPropertyDescriptor(Element.prototype, "animate")!.value as (...a: unknown[]) => Animation;
    Element.prototype.animate = function (frames, options) {
      if (Array.isArray(frames)) seen.push(`${String(frames[0].transform)} ${(options as KeyframeAnimationOptions).duration as number}`);
      return real.call(this, frames, options);
    };
    return seen;
  });
  await month(page, "December 2025").click();
  await expect(banner(page)).toHaveText("December 2025 and earlier");
  await expect(page.locator("[data-section]").first()).toHaveAttribute("data-section", "2025-12-31");
  await expect(month(page, "December 2025")).toHaveAttribute("aria-current", "true");
  await expect(rows(page)).toHaveCount(60);
  expect(await slides.jsonValue()).toEqual(["translateY(2rem) 350"]);
  await arrivedAt(page, "2025-12-31");
  // Further down in the same list is travelled to again, under the bar.
  await dot(page, "2025-11-20").evaluate((el) => (el as HTMLElement).click());
  await arrivedAt(page, "2025-11-20");
  await expect(banner(page)).toHaveText("December 2025 and earlier");

  await page.getByRole("button", { name: "Back to newest" }).click();
  await expect(today(page)).toBeInViewport();
  await expect(banner(page)).toHaveCount(0);
  expect(await scrollTop(page)).toBe(0);
  expect((await slides.jsonValue()).slice(1)).toEqual(["translateY(-2rem) 350"]);
  await expect(month(page, "September 2026")).toHaveAttribute("aria-current", "true");
});

test("a day deep inside a month of thousands starts its own list", async ({ page }) => {
  await bigTimeline(page, 200, 40);
  await dot(page, "2026-08-20").click();
  await expect(banner(page)).toHaveText("August 20, 2026 and earlier");
  await expect(rows(page)).toHaveCount(60);
  await expect.poll(async () => Math.abs(await offTop(page, "2026-08-20"))).toBeLessThan(1);
});

test("the month chosen stays marked on the way, also while it loads and the list is scrolled", async ({ page }) => {
  await bigTimeline(page);
  const names = await calendar(page).evaluateHandle((nav) => {
    const seen = new Set<string>();
    new MutationObserver(() => {
      for (const el of nav.querySelectorAll<HTMLElement>("[data-name][aria-current]")) seen.add(el.dataset.name!);
    }).observe(nav, { subtree: true, attributes: true });
    return seen;
  });
  await month(page, "July 2026").click();
  await still(page);
  expect(await names.evaluate((s) => [...s])).not.toContain("2026-08"); // which it passed
  await expect(marked(page)).toHaveAttribute("data-name", "2026-07");

  const load = await hold(page, "list_timeline");
  await month(page, "December 2025").click();
  await load.reached();
  await setScroll(page, 900);
  await pass(page, 200);
  await expect(banner(page)).toHaveCount(0);
  await expect(marked(page)).toHaveAttribute("data-name", "2025-12");
  await load.release();
  await expect(banner(page)).toHaveText("December 2025 and earlier");
  await pass(page, 200);
  await expect(month(page, "December 2025")).toHaveAttribute("aria-current", "true");
});

test("the wheel and the arrow keys take over from a glide at once, and it stays where they stopped it", async ({ page }) => {
  await bigTimeline(page);
  /** Start a glide, and stop it with `stop` on the first frame on which it is well on its way. */
  const catchGlide = (day: string, stop: "wheel" | "key") =>
    rows(page).first().evaluate(
      (el, [day, stop]) =>
        new Promise<number>((done) => {
          const list = el.closest(".overflow-y-auto")!;
          const from = list.scrollTop;
          const frame = () => {
            if (!list.matches("[data-gliding]") || Math.abs(list.scrollTop - from) < 300) return void requestAnimationFrame(frame);
            if (stop === "wheel") list.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
            else document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
            done(list.scrollTop);
          };
          requestAnimationFrame(frame);
          document.querySelector<HTMLElement>(`[data-dot="${day}"]`)!.click();
        }),
      [day, stop] as const,
    );
  for (const [day, stop] of [["2026-07-31", "wheel"], ["2026-05-10", "key"]] as const) {
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    const at = await catchGlide(day, stop);
    await expect(page.locator("[data-gliding]")).toHaveCount(0);
    await pass(page, 1000);
    expect(Math.abs((await scrollTop(page)) - at)).toBeLessThan(1);
    // The month where it stopped is the one that is marked.
    const reading = await page.evaluate(
      () => [...document.querySelectorAll<HTMLElement>("[data-section]")].filter((s) => s.getBoundingClientRect().top <= 2).at(-1)!.dataset.month!,
    );
    await expect(marked(page)).toHaveAttribute("data-name", reading);
  }
  // A key that moves about in the calendar doesn't.
  await month(page, "August 2026").press("Enter");
  await page.keyboard.press("ArrowDown");
  await arrivedAt(page, "2026-08-31");
});

test("a date travels with its rows during a glide, and stands at the top again after it", async ({ page }) => {
  await bigTimeline(page);
  await setScroll(page, 900); // in the middle of a day, so that a date is standing at the top
  await still(page);
  /** Frames on which a date was held back at the top while its own rows were already past it. */
  const held = await rows(page).first().evaluateHandle((el) => {
    const list = el.closest(".overflow-y-auto")!;
    const seen = { frames: 0, held: 0 };
    const from = list.scrollTop;
    const frame = () => {
      requestAnimationFrame(frame);
      if (!list.matches("[data-gliding]") || Math.abs(list.scrollTop - from) < 200) return;
      seen.frames++;
      const top = list.getBoundingClientRect().top;
      // The one being left fades out where it stands, so `data-stuck` doesn't count.
      for (const h of list.querySelectorAll<HTMLElement>("[data-section] > h2:not([data-stuck])")) {
        const rowsTop = h.parentElement!.getBoundingClientRect().top;
        if (Number(getComputedStyle(h).opacity) > 0.05 && rowsTop < top - 1 && h.getBoundingClientRect().top - rowsTop > 1) seen.held++;
      }
    };
    requestAnimationFrame(frame);
    return seen;
  });
  const day = await dayOf(days(page, "June 2026").first());
  await dot(page, day).click();
  await arrivedAt(page, day);
  const seen = await held.jsonValue();
  expect(seen.frames).toBeGreaterThan(0);
  expect(seen.held).toBe(0);
  await expect(page.locator("[data-gliding], [data-stuck]")).toHaveCount(0);
  await setScroll(page, (await scrollTop(page)) + 120);
  const heading = section(page, day).getByRole("heading");
  await expect.poll(async () => Math.abs((await heading.boundingBox())!.y)).toBeLessThan(1);
  await expect(heading).toHaveCSS("opacity", "1");
});

test("the wheel over a calendar too short to scroll scrolls the page; the room under the last row goes once out of sight", async ({ page }) => {
  await bigTimeline(page, 1, 60);
  const over = (await calendar(page).boundingBox())!;
  await page.mouse.move(over.x + 60, over.y + 60);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(250);

  const under = () =>
    rows(page).last().evaluate((el) => {
      const list = el.closest(".overflow-y-auto")!;
      return list.scrollHeight - list.scrollTop - (el.getBoundingClientRect().bottom - list.getBoundingClientRect().top);
    });
  const before = await under();
  await calendar(page).locator("[data-dot]").last().click();
  await still(page);
  expect(await under()).toBeGreaterThan(before + 200);
  await page.mouse.move((await rows(page).first().boundingBox())!.x + 200, 300);
  await page.mouse.wheel(0, -1500);
  await still(page);
  await expect.poll(under).toBeLessThan(before + 2);
});

test.describe("with less motion", () => {
  test.use({ contextOptions: { reducedMotion: "reduce" } });
  test("a jump is there at once, and a month's lines come and go at once", async ({ page }) => {
    await timeline(page);
    const fades = await calendar(page).evaluate((nav) => {
      const month = nav.querySelector("[data-calendar-month]")!;
      return [month, month.querySelector("[data-lines]")!].map((el) => getComputedStyle(el).transitionProperty);
    });
    expect(fades).toEqual(["none", "none"]);
    await month(page, "August 2026").click();
    expect(Math.abs(await offTop(page, await dayOf(days(page, "August 2026").first())))).toBeLessThan(1);
    const path = await watchScroll(page); // and one that has to load first
    await month(page, "January 2026").click();
    await arrivedAt(page, await dayOf(days(page, "January 2026").first()));
    expect(await path.jsonValue()).toHaveLength(2);
  });
});

// --- The calendar ------------------------------------------------------------------------------------------

/** Whether all of something in the calendar can be seen: inside its own scrolled area and the window. */
const inView = (el: Locator) =>
  el.evaluate((e) => {
    const box = e.closest("nav")!.getBoundingClientRect();
    const { top, bottom } = e.getBoundingClientRect();
    return top >= box.top && bottom <= Math.min(box.bottom, window.innerHeight);
  });

test("the calendar follows the list into another month", async ({ page }) => {
  await timeline(page);
  const more = page.getByRole("button", { name: "Load more" });
  while ((await page.locator('[data-month="2025-12"]').count()) === 0) {
    const loaded = await rows(page).count();
    await more.evaluate((el) => (el as HTMLElement).click());
    await expect.poll(() => rows(page).count()).toBeGreaterThan(loaded);
  }
  await page.mouse.move(400, 400); // over the list all the while
  const read = (key: string) =>
    page.evaluate((k) => {
      // Not `scrollIntoView`, which leaves room for the day's heading.
      const el = document.querySelector(`[data-month="${k}"]`)!;
      const list = el.closest(".overflow-y-auto")!;
      list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top;
    }, key);
  expect(await column(page)).toBe(0);
  await read("2025-12");
  await expect(month(page, "December 2025")).toHaveAttribute("aria-current", "true");
  await expect.poll(() => column(page)).toBeGreaterThan(20);
  await expect.poll(() => inView(month(page, "December 2025"))).toBe(true);
  await expect(calendar(page).locator("[aria-current]")).toHaveCount(1);
  await read("2026-09");
  await expect.poll(() => column(page)).toBe(0);
});

test("the calendar never goes back by itself: not when the mouse or the keyboard leaves it, nor for new counts", async ({ page }) => {
  await bigTimeline(page);
  const scrolledTo = async (by: number) => {
    await calendar(page).hover();
    await page.mouse.wheel(0, by);
  };
  await scrolledTo(700);
  await expect.poll(() => column(page)).toBeGreaterThan(400);
  await pass(page, 500);
  const there = await column(page);
  const label = () => dot(page, TODAY).getAttribute("aria-label");
  for (const overCalendar of [true, false]) {
    if (!overCalendar) await page.mouse.move(400, 400);
    const before = await label();
    await withMock(page, (mock) => {
      const entries = mock.getCommand("timeline_entries")!;
      // One today, and a day older than all the others: the months themselves are new.
      mock.setCommand("timeline_entries", (a) => {
        const all = entries(a) as { createdAt: number; type: string }[];
        return [{ createdAt: Date.now(), type: "note" }, ...all, { createdAt: all.at(-1)!.createdAt - 86_400_000, type: "note" }];
      });
    });
    await emit(page, "objects-changed", {}); // what an Object arriving from the phone does
    await expect.poll(label).not.toBe(before);
    await pass(page, 1000);
    expect(await column(page)).toBe(there);
  }
  await month(page, "September 2026").focus();
  await page.keyboard.press("ArrowDown");
  await calendar(page).evaluate((el, top) => (el.scrollTop = top), there);
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await pass(page, 1000);
  expect(await column(page)).toBe(there);
  // Its own end doesn't scroll the page.
  await calendar(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
  await calendar(page).hover();
  const list = await scrollTop(page);
  await page.mouse.wheel(0, 900);
  await pass(page, 500);
  expect(await scrollTop(page)).toBe(list);
});

test("the calendar is unbroken inside a year, breaks clean between two, and ignores an item without a real date", async ({ page }) => {
  await beforeBoot(page, (mock) => {
    const entries = mock.getCommand("timeline_entries")!;
    mock.setCommand("timeline_entries", (a) => [...(entries(a) as unknown[]), { createdAt: 0, type: "note" }]);
  });
  await timeline(page);
  // Every day from today back to the oldest, drawn once, on one pitch.
  const { centers, oldest } = await calendar(page).evaluate((nav) => {
    const at = [...nav.querySelectorAll("path")].flatMap((p) =>
      [...p.getAttribute("d")!.matchAll(/M([\d.]+) ([\d.]+)a([\d.]+)/g)].map((m) => `${Number(m[1]) + Number(m[3])},${m[2]}`),
    );
    return { centers: at, oldest: [...nav.querySelectorAll<HTMLElement>("[data-dot]")].at(-1)!.dataset.dot! };
  });
  expect(oldest).toMatch(/^2025-/); // not 1970
  const count = Math.round((Date.parse(TODAY) - Date.parse(oldest)) / 86_400_000) + 1;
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

test("the calendar is two tab stops, with arrow keys inside each", async ({ page }) => {
  await timeline(page);
  await expect(calendar(page).locator('[data-dot][tabindex="0"]')).toHaveCount(1);
  await expect(calendar(page).locator('[data-name][tabindex="0"]')).toHaveCount(1);
  const focused = () => page.evaluate(() => ({ ...(document.activeElement as HTMLElement).dataset }));
  await month(page, "September 2026").press("ArrowDown");
  expect(await focused()).toMatchObject({ name: "2026-08" });
  await page.keyboard.press("Home");
  await page.keyboard.press("Tab");
  expect((await focused()).dot).toBe(TODAY);
  await page.keyboard.press("ArrowDown");
  expect(Date.parse(TODAY) - Date.parse((await focused()).dot!)).toBeGreaterThanOrEqual(7 * 86_400_000);
  await page.keyboard.press("End");
  const last = (await focused()).dot!;
  expect(last).toMatch(/^2025-/);
  expect(await inView(dot(page, last))).toBe(true);
  await page.keyboard.press("Enter"); // goes there, like a click
  await arrivedAt(page, last);
  await dot(page, last).press("Tab"); // one press to leave
  expect(await focused()).not.toHaveProperty("dot");
  expect(await focused()).not.toHaveProperty("name");
});

test("a month's lines show only while its name is pointed at or focused, and no dot moves", async ({ page }) => {
  await timeline(page);
  /** The months that are faded, and those with their lines drawn. */
  const looks = () =>
    calendar(page).evaluate((nav) => {
      const months = [...nav.querySelectorAll<HTMLElement>("[data-calendar-month]")];
      const those = (test: (m: HTMLElement) => boolean) => months.filter(test).map((m) => m.dataset.calendarMonth);
      return {
        faded: those((m) => getComputedStyle(m).opacity !== "1"),
        lined: those((m) => getComputedStyle(m.querySelector("[data-lines]")!).opacity !== "0"),
      };
    });
  const plain = { faded: [], lined: [] };
  const dots = () => calendar(page).evaluate((nav) => [...nav.querySelectorAll("[data-dot], path")].map((d) => JSON.stringify(d.getBoundingClientRect())));
  const before = await dots();
  expect(await looks()).toEqual(plain);
  await month(page, "June 2026").hover();
  await expect.poll(async () => (await looks()).lined).toEqual(["2026-06"]);
  await expect.poll(async () => (await looks()).faded.length).toBe((await calendar(page).getByRole("group").count()) - 1);
  expect((await looks()).faded).not.toContain("2026-06");
  expect(await dots()).toEqual(before);
  await page.mouse.move(400, 400);
  await expect.poll(looks).toEqual(plain);
  await month(page, "September 2026").press("ArrowDown"); // the same from the keyboard
  await expect.poll(async () => (await looks()).lined).toEqual(["2026-08"]);
  await page.keyboard.press("Tab");
  await expect.poll(looks).toEqual(plain);
});

test("a day's card has its date, a line for each kind and the total, beside the calendar, and only for the mouse", async ({ page }) => {
  await timeline(page);
  const june = days(page, "June 2026");
  const counts = await june.evaluateAll((all) => all.map((d) => Number(d.getAttribute("aria-label")!.match(/(\d+) items?$/)![1])));
  const busy = june.nth(counts.indexOf(Math.max(...counts)));
  const card = page.getByRole("tooltip");
  const quiet = async () => {
    await pass(page, 1000);
    await expect(card).toHaveCount(0);
  };
  await expect(busy).not.toHaveAttribute("title");
  await busy.hover();
  await expect(card).toBeVisible();
  const [title, ...lines] = (await card.innerText()).split("\n").filter(Boolean);
  expect(title).toMatch(/^\w+day, June \d+$/);
  const total = lines.pop()!;
  expect(total).toMatch(/^\d+ items$/);
  const kinds = lines.map((k) => parseInt(k, 10));
  expect(kinds.length).toBeGreaterThan(1);
  expect(kinds.reduce((a, b) => a + b, 0)).toBe(parseInt(total, 10));
  expect(kinds).toEqual([...kinds].sort((a, b) => b - a));
  await expect(card.locator("svg")).toHaveCount(kinds.length);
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

  const beside = async (day: Locator) => {
    const [box, grid, d] = [(await card.boundingBox())!, (await calendar(page).boundingBox())!, (await day.boundingBox())!];
    expect(box.x + box.width).toBeLessThanOrEqual(grid.x);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(720);
    expect(box.y).toBeLessThanOrEqual(d.y + d.height);
    expect(box.y + box.height).toBeGreaterThanOrEqual(d.y);
  };
  await beside(busy);
  // On the next day too, down to the edge of the window.
  const visible = calendar(page).locator("[data-dot]").filter({ visible: true });
  const last = visible.nth((await visible.evaluateAll((all) => all.filter((d) => d.getBoundingClientRect().bottom < window.innerHeight).length)) - 1);
  await last.hover();
  await expect(card).not.toContainText(title);
  await beside(last);

  await last.click(); // gone, and not back until the mouse goes to another day
  await expect(card).toHaveCount(0);
  await quiet();
  await still(page);
  await june.first().hover();
  await expect(card).toBeVisible();
  await page.mouse.wheel(0, 40);
  await expect(card).toHaveCount(0);
  await june.nth(1).hover();
  await expect(card).toBeVisible();
  await page.mouse.move(400, 400);
  await expect(card).toHaveCount(0);
  await june.first().press("ArrowDown");
  await quiet();
});

// --- Opening ------------------------------------------------------------------------------------------------

const lightbox = (page: Page) => page.locator(".board-lightbox");
/** The preview listens for Escape a moment after it is drawn. */
const closePreview = (page: Page) =>
  expect(async () => {
    await page.keyboard.press("Escape");
    await expect(lightbox(page)).toHaveCount(0, { timeout: 500 });
  }).toPass();

test("a click opens a picture, a link and a PDF; only rows that open have the pointer", async ({ page }) => {
  await timeline(page);
  const cursor = (text: string) => row(page, text).evaluate((el) => getComputedStyle(el).cursor);
  expect(await cursor("Retrieval-augmented generation")).toBe("pointer");
  expect(await cursor("Install 0.11.0 on the phone")).not.toBe("pointer");
  await row(page, "Whiteboard: the two version counters").click();
  await expect(lightbox(page).locator("img")).toBeVisible();
  await closePreview(page);
  await row(page, "How to choose paint for small rooms").click();
  await expect.poll(() => sent(page, "plugin:opener|open_url")).toEqual([expect.objectContaining({ url: "https://www.example.com/rooms" })]);
  await row(page, "Retrieval-augmented generation").click();
  await row(page, "Retrieval-augmented generation").getByRole("button").press("Enter"); // the keyboard has the same way in
  await expect.poll(() => sent(page, "open_attachment")).toEqual([{ objectId: "obj-pdf-rag" }, { objectId: "obj-pdf-rag" }]);
  await expect(toast(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Re-tag…" }).click(); // choosing rows opens none
  await row(page, "Retrieval-augmented generation").click();
  await expect(row(page, "Retrieval-augmented generation").getByRole("checkbox")).not.toBeChecked();
  await row(page, "Whiteboard: the two version counters").click();
  await pass(page, 500);
  await expect(lightbox(page)).toHaveCount(0);
  expect(await sent(page, "open_attachment")).toHaveLength(2);
});

test("the Inbox and the Folder view open files and links the same way", async ({ page }) => {
  await open(page);
  const pdf = boardCard(page, "Retrieval-augmented generation");
  await pdf.dblclick();
  await expect.poll(() => sent(page, "open_attachment")).toEqual([{ objectId: "obj-pdf-rag" }]);
  await fail(page, "open_attachment", "its file is missing");
  await pdf.dblclick();
  await expect(toast(page).filter({ hasText: "its file is missing" })).toBeVisible();

  await rail(page, "Folders");
  const item = (text: string) => page.locator(".content-row").filter({ hasText: text });
  await item("Whiteboard: the two version counters").dblclick();
  await expect(lightbox(page).locator("img")).toBeVisible();
  await lightbox(page).click({ position: { x: 5, y: 5 } });
  await item("Architecture Decision Records").dblclick();
  await expect.poll(async () => (await sent(page, "plugin:opener|open_url")).map((a) => a.url)).toEqual([expect.stringContaining("adr.github.io")]);
});

test("a picture or a file that isn't there says so and leaves no box; a failed load is not called empty", async ({ page }) => {
  await beforeBoot(page, (mock) => mock.writeFile("C:/Vault/attachments/whiteboard.png", "data:image/png;base64,AAAA"));
  await timeline(page);
  const picture = row(page, "Whiteboard: the two version counters");
  await expect(picture.locator("img")).toHaveCount(0);
  await expect(row(page, "Architecture Decision").locator("img")).toHaveCount(1);
  await picture.click();
  await expect(toast(page)).toContainText("its file is missing or damaged");
  await expect(lightbox(page)).toHaveCount(0);
  await fail(page, "open_attachment", "its file isn't on this computer");
  await row(page, "Heater manual").click();
  await expect(toast(page).filter({ hasText: "Couldn't open “Heater manual”: its file isn't on this computer" })).toBeVisible();

  await rail(page, "Notes");
  await fail(page, "list_timeline", "vault not initialized");
  await fail(page, "timeline_entries", "vault not initialized");
  await page.reload(); // nothing kept from before
  await open(page);
  await fail(page, "list_timeline", "vault not initialized");
  await fail(page, "timeline_entries", "vault not initialized");
  await rail(page, "Timeline");
  await pass(page, 10_000); // the query's own retries
  await expect(page.getByText("Couldn't load the Timeline.")).toBeVisible();
  await expect(page.getByText("Couldn't load the calendar.")).toBeVisible();
  await expect(page.getByText("Nothing here.")).toHaveCount(0);
});

test("opening a row brings its day into view in the calendar and rings it, and moves nothing that is in view", async ({ page }) => {
  await bigTimeline(page);
  const ringed = calendar(page).locator("[data-opened]");
  const away = async () => {
    await calendar(page).hover();
    await page.mouse.wheel(0, 900);
    await expect.poll(() => inView(dot(page, TODAY))).toBe(false);
    await pass(page, 500);
  };
  const picture = rows(page).filter({ hasText: "· Image" }).first();
  const day = (await picture.getAttribute("data-day"))!;
  for (let i = 0; i < 2; i++) {
    await away(); // the second time the same day, after the column was moved by hand
    await picture.click();
    await expect(ringed).toHaveAttribute("data-dot", day);
    await expect.poll(() => inView(ringed)).toBe(true);
    await closePreview(page);
  }
  await pass(page, 1000);
  await calendar(page).evaluate((el) => (el.scrollTop = 12)); // the first week is out of view, and the link's is not
  const link = page
    .locator('[data-section]:not([data-section="2026-09-15"], [data-section="2026-09-14"], [data-section="2026-09-13"]) [data-object]')
    .filter({ hasText: "· Bookmark" })
    .first();
  const other = (await link.getAttribute("data-day"))!;
  await link.click();
  await expect(ringed).toHaveAttribute("data-dot", other);
  await pass(page, 500);
  expect(await column(page)).toBe(12);

  await page.getByRole("button", { name: "Re-tag…" }).click(); // opens nothing, so it rings nothing
  await section(page, "2026-09-14").locator("[data-object]").first().click();
  await expect(ringed).toHaveAttribute("data-dot", other);
  await month(page, "August 2026").click(); // reading on into another month leaves it behind
  await expect(ringed).toHaveCount(0);
});

test("Back from a Note returns to the same rows, filter and calendar with nothing moving; the rail starts afresh", async ({ page }) => {
  await timeline(page);
  await filterBy(page, "note");
  await month(page, "February 2026").click();
  await still(page);
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, 150);
  await still(page);
  const count = await rows(page).count();
  const visible = () =>
    rows(page).evaluateAll((all) =>
      all
        .map((r) => [(r as HTMLElement).dataset.object!, Math.round(r.getBoundingClientRect().top)] as const)
        .filter(([, top]) => top > -80 && top < window.innerHeight),
    );
  const before = await visible();
  await calendar(page).evaluate((el) => (el.scrollTop += 10)); // a place of the person's own
  const at = await column(page);
  const opened = page.locator(`[data-object="${before[4][0]}"]`);
  const day = (await opened.getAttribute("data-day"))!;
  await opened.click();
  await expect(calendar(page)).toHaveCount(0);
  const tops = await page.evaluateHandle(() => {
    const seen = new Set<number>();
    const look = () => {
      const list = document.querySelector("[data-object]")?.closest(".overflow-y-auto");
      if (list) seen.add(list.scrollTop);
      requestAnimationFrame(look);
    };
    look();
    return seen;
  });
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(calendar(page)).toBeVisible();
  await pass(page, 1000);
  await expect(rows(page)).toHaveCount(count);
  expect(await visible()).toEqual(before);
  expect(await tops.evaluate((s) => s.size)).toBe(1);
  expect(await column(page)).toBe(at);
  const ringed = calendar(page).locator("[data-opened]");
  await expect(ringed).toHaveAttribute("data-dot", day);
  expect(await inView(ringed)).toBe(true);
  await expect(rows(page).filter({ hasText: "Voice memo" })).toHaveCount(0);

  for (const from of ["Timeline", "Notes"]) {
    await rail(page, from); // clicked from the Timeline itself, and from elsewhere
    await rail(page, "Timeline");
    await expect(today(page)).toBeInViewport();
    expect(await scrollTop(page)).toBe(0);
    await expect(ringed).toHaveCount(0);
  }
  // A Canvas opened from here has a Back; one opened from the Inbox has its path.
  const back = page.getByRole("button", { name: "Back", exact: true });
  await page.getByRole("button", { name: "Field notes" }).first().click();
  await back.click();
  await expect(page.getByRole("heading", { name: "Timeline" })).toBeVisible();
  await rail(page, "Inbox");
  await boardCard(page, "Field notes").dblclick();
  await expect(page.locator(".canvas-crumbs")).toContainText("Field notes");
  await expect(back).toHaveCount(0);
});
