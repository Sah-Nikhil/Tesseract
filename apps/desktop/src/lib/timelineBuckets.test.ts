import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  calendarMonths,
  countEntries,
  dateOf,
  dayForKey,
  dayKey,
  dayLabel,
  dotStep,
  firstDayOfWeek,
  groupRows,
  GLIDE_ROWS,
  listFor,
  PAGE_SIZE,
  placeEnd,
  rowsAbove,
  YEAR_GAP,
  type TimelineEntry,
} from "./timelineBuckets";

// Bun runs tests in UTC, where local time and UTC are the same and none of this can go wrong.
const realZone = process.env.TZ;
const useZone = (zone: string) => {
  process.env.TZ = zone;
  // By the clock, not the name: macOS calls Asia/Kolkata "Asia/Calcutta".
  const noon = new Date(Date.UTC(2026, 11, 25, 12));
  expect(noon.toLocaleString("en-US")).toBe(noon.toLocaleString("en-US", { timeZone: zone }));
};
beforeEach(() => useZone("America/New_York"));
afterAll(() => {
  if (realZone === undefined) delete process.env.TZ;
  else process.env.TZ = realZone;
});

const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const entry = (createdAt: number, type = "note"): TimelineEntry => ({ createdAt, type });
/** Friday. */
const NOW = new Date(2026, 11, 25, 15, 0);
const label = (ts: number, now = NOW) => dayLabel(dayKey(ts), dayKey(now.getTime()));

describe("v0_40_4 Timeline headings", () => {
  test("v0_40_4 a day starts at local midnight, not at UTC's", () => {
    expect(label(at(2026, 12, 25, 0, 0))).toBe("Today");
    expect(label(at(2026, 12, 24, 23, 59))).toBe("Yesterday");
    // 8 pm on the 24th in New York is already the 25th in UTC.
    const evening = at(2026, 12, 24, 20);
    expect(new Date(evening).toISOString()).toStartWith("2026-12-25");
    expect(dayKey(evening)).toBe("2026-12-24");
    // And just after midnight in Kolkata it is still the day before in UTC.
    useZone("Asia/Kolkata");
    const early = at(2026, 12, 25, 0, 30);
    expect(new Date(early).toISOString()).toStartWith("2026-12-24");
    expect(label(early, new Date(2026, 11, 25, 9))).toBe("Today");
  });

  test("v0_40_4 every day has its own name, with the year once it is another one", () => {
    expect(label(at(2026, 12, 23))).toBe("Wednesday, December 23");
    expect(label(at(2026, 12, 1))).toBe("Tuesday, December 1");
    expect(label(at(2026, 1, 1))).toBe("Thursday, January 1");
    expect(label(at(2025, 12, 31))).toBe("Wednesday, December 31, 2025");
    // In the first days of January, yesterday is in another year.
    const now = new Date(2027, 0, 1, 9);
    expect(label(at(2026, 12, 31), now)).toBe("Yesterday");
    expect(label(at(2026, 12, 30), now)).toBe("Wednesday, December 30, 2026");
  });

  test("v0_40_4 yesterday is yesterday across a 23-hour and a 25-hour day", () => {
    // New York's clocks go forward on March 8 and back on November 1, 2026.
    expect(label(at(2026, 3, 8, 0, 30), new Date(2026, 2, 9, 0, 10))).toBe("Yesterday");
    expect(label(at(2026, 11, 1, 0, 30), new Date(2026, 10, 2, 23, 50))).toBe("Yesterday");
    expect(label(at(2026, 10, 31, 23, 59), new Date(2026, 10, 2, 0, 5))).toBe("Saturday, October 31");
  });

  test("v0_40_4 a date from a clock that runs ahead gets its own day, not today's", () => {
    expect(label(at(2026, 12, 26))).toBe("Saturday, December 26");
  });

  test("v0_40_4 rows keep their order under their own days", () => {
    const rows = [at(2026, 12, 25, 9), at(2026, 12, 25, 8), at(2026, 12, 2), at(2026, 12, 1), at(2026, 10, 3)].map((t) =>
      entry(t),
    );
    expect(groupRows(rows).map((g) => [g.day, g.rows.map((r) => rows.indexOf(r))])).toEqual([
      ["2026-12-25", [0, 1]],
      ["2026-12-02", [2]],
      ["2026-12-01", [3]],
      ["2026-10-03", [4]],
    ]);
  });
});

describe("v0_40_4 Timeline counts", () => {
  // Built inside each test's zone: at the top of the block they would be UTC's moments.
  let entries: TimelineEntry[] = [];
  let counts = countEntries([]);
  const build = () => [
    entry(at(2026, 12, 25, 9), "voice_memo"),
    entry(at(2026, 12, 25, 8), "note"),
    entry(at(2026, 12, 25, 7), "voice_memo"),
    entry(at(2026, 12, 2)),
    entry(at(2026, 12, 1, 0, 0)),
    entry(at(2026, 11, 30, 23, 59)),
    entry(at(2025, 11, 5)),
  ];
  beforeEach(() => {
    entries = build();
    counts = countEntries(entries);
  });

  test("v0_40_4 months are newest first, split at local midnight, and two Novembers stay apart", () => {
    expect(counts.months).toEqual(["2026-12", "2026-11", "2025-11"]);
    expect(counts.total).toBe(7);
    expect(counts.busiestDay).toBe(3);
  });

  test("v0_40_4 a day's types are counted, the most common first", () => {
    expect(counts.days.get("2026-12-25")).toEqual({
      count: 3,
      types: [
        { type: "voice_memo", count: 2 },
        { type: "note", count: 1 },
      ],
    });
    expect(counts.days.has("2026-12-24")).toBe(false);
  });

  test("v0_40_4 an empty Timeline counts to nothing", () => {
    expect(countEntries([])).toEqual({ total: 0, months: [], days: new Map(), busiestDay: 0 });
  });

  test("v0_40_4 a list that starts at a month's end knows how many rows come before a day in it", () => {
    expect(dateOf("2026-12").getTime()).toBe(at(2026, 12, 1, 0));
    expect(placeEnd("2026-12")).toBe(at(2027, 1, 1, 0));
    expect(placeEnd("2026-12-31")).toBe(at(2027, 1, 1, 0));
    // A day of 25 hours.
    expect(placeEnd("2026-11-01")).toBe(at(2026, 11, 2, 0));
    expect(rowsAbove(entries, placeEnd("2026-12"), "2026-12-02")).toBe(3);
    expect(rowsAbove(entries, placeEnd("2026-11"), "2026-11-30")).toBe(0);
    expect(rowsAbove(entries, null, "2026-11")).toBe(5);
    // A month starts its own list, so a month of thousands asks for one page.
    expect(rowsAbove(entries, placeEnd("2026-12"), "2026-12")).toBe(0);
  });
});

describe("v0_40_4 what a jump lists", () => {
  /** Newest first: `perDay` items on every day of these months. */
  const vault = (perDay: number, ...months: string[]) =>
    months.flatMap((m) => {
      const { days } = calendarMonths(dayKey(placeEnd(m) - 1), `${m}-01`, 0)[0];
      return days.flatMap(({ day }) => Array.from({ length: perDay }, () => entry(dateOf(day).getTime() + 3_600_000)));
    });
  const top = { start: null, pages: 1 };

  test("v0_40_4 it keeps the list and makes it long enough, never shorter", () => {
    const all = vault(2, "2026-12", "2026-11", "2026-10"); // 184 rows
    expect(listFor(all, top, "2026-12-30")).toEqual({ start: null, pages: 2 });
    // 62 rows of December, then 60 more for November itself.
    expect(listFor(all, top, "2026-11")).toEqual({ start: null, pages: 3 });
    expect(listFor(all, { start: null, pages: 7 }, "2026-11")).toEqual({ start: null, pages: 7 });
  });

  test("v0_40_4 past the limit it starts at the month, and rows that are there are used", () => {
    const all = vault(20, "2026-12", "2026-11", "2026-10", "2026-09");
    const above = 20 * (31 + 30);
    expect(above).toBeGreaterThan(GLIDE_ROWS);
    expect(listFor(all, top, "2026-10")).toEqual({ start: "2026-10", pages: 1 });
    expect(listFor(all, top, "2026-10-30")).toEqual({ start: "2026-10", pages: 2 });
    // Loaded by hand as far as that: nothing to replace.
    const long = { start: null, pages: Math.ceil(above / PAGE_SIZE) };
    expect(listFor(all, long, "2026-10")).toEqual({ start: null, pages: Math.ceil((above + PAGE_SIZE) / PAGE_SIZE) });
    // From a list that starts further back: older days are further down it, newer ones are not in it.
    const october = { start: "2026-10", pages: 1 };
    expect(listFor(all, october, "2026-09").start).toBe("2026-10");
    expect(listFor(all, october, "2026-11")).toEqual({ start: null, pages: 12 });
  });

  test("v0_40_4 one click never asks for thousands of rows, even inside one month", () => {
    const all = vault(300, "2026-12", "2026-11"); // an import: 9,300 in December
    for (const target of ["2026-12", "2026-12-30", "2026-12-02", "2026-11", "2026-11-28", "2026-11-03"]) {
      const { start, pages } = listFor(all, top, target);
      expect(pages * PAGE_SIZE).toBeLessThanOrEqual(GLIDE_ROWS + 2 * PAGE_SIZE);
      // And it does hold the target.
      expect(rowsAbove(all, start === null ? null : placeEnd(start), target)).toBeLessThan(pages * PAGE_SIZE);
    }
    expect(listFor(all, top, "2026-12-02")).toEqual({ start: "2026-12-02", pages: 1 });
    // The rest of that month is not in a list that starts at one of its days.
    expect(listFor(all, { start: "2026-12-02", pages: 1 }, "2026-12").start).toBeNull();
  });
});

describe("v0_40_4 the calendar of dots", () => {
  const cells = (newest: string, oldest: string, weekStart = 0) =>
    calendarMonths(newest, oldest, weekStart).flatMap((m) => m.days);

  test("v0_40_4 every day is there once, a week to a row, under its own weekday", () => {
    for (const weekStart of [0, 1, 6]) {
      const all = cells("2026-12-25", "2024-01-31", weekStart);
      // 2024 from January 31 (a leap year), 2025, and 2026 to December 25.
      expect(all).toHaveLength(336 + 365 + 359);
      const newest = new Date(2026, 11, 25);
      const rowEnd = 6 - ((newest.getDay() - weekStart + 7) % 7);
      all.forEach(({ day, row, col }, back) => {
        expect(day).toBe(dayKey(new Date(2026, 11, 25 - back, 12).getTime()));
        expect(col).toBe((dateOf(day).getDay() - weekStart + 7) % 7);
        // Unbroken inside a year: a month's end moves nothing.
        if (day.startsWith("2026")) expect(row).toBe(Math.floor((back + rowEnd) / 7));
        const newer = all[back - 1];
        if (!newer) return;
        if (newer.day.slice(0, 4) === day.slice(0, 4)) expect(row - newer.row).toBe(col === 6 ? 1 : 0);
        // The week two years share is split, with empty rows between, whatever its days.
        else expect(row - newer.row).toBe(1 + YEAR_GAP);
      });
    }
  });

  test("v0_40_4 a month's name is on the row where it begins from the top, shared week or not", () => {
    // Friday, December 25. December 1 is a Tuesday, so its week also holds the end of November.
    const months = calendarMonths("2026-12-25", "2026-10-03", 0);
    expect(months.map((m) => [m.month, m.top, m.bottom, m.nameRow])).toEqual([
      ["2026-12", 0, 3, 0],
      ["2026-11", 3, 7, 3],
      ["2026-10", 8, 12, 8],
    ]);
    expect(months[2].days.at(-1)?.day).toBe("2026-10-03");
  });

  test("v0_40_4 only the first month down of an older year says so", () => {
    const months = calendarMonths("2027-01-01", "2024-11-02", 1);
    expect(months.filter((m) => m.newYear).map((m) => m.month)).toEqual(["2026-12", "2025-12", "2024-12"]);
    // January 1 alone, two empty rows, then December 31 beside its own name.
    expect(months.slice(0, 2).map((m) => [m.top, m.bottom, m.nameRow])).toEqual([
      [0, 0, 0],
      [3, 7, 3],
    ]);
    // A calendar that starts in December has no older year above it.
    expect(calendarMonths("2026-12-25", "2026-12-01", 0)[0].newYear).toBe(false);
  });

  test("v0_40_4 on the first of a month its name doesn't sit on the last month's", () => {
    // Tuesday, December 1: the same row holds November 29 and 30.
    const [december, november] = calendarMonths("2026-12-01", "2026-11-02", 0);
    expect([december.top, november.top]).toEqual([0, 0]);
    expect([december.nameRow, november.nameRow]).toEqual([0, 1]);
  });

  test("v0_40_4 a calendar of one day is one dot", () => {
    expect(cells("2026-12-25", "2026-12-25")).toEqual([{ day: "2026-12-25", row: 0, col: 5 }]);
  });

  test("v0_40_4 the week starts where the locale says, and on Sunday when nothing says", () => {
    expect(firstDayOfWeek("en-US")).toBe(0);
    expect(firstDayOfWeek("en-GB")).toBe(1);
    expect(firstDayOfWeek("not a locale")).toBe(0);
  });

  test("v0_40_4 a dot grows with the day, and nothing is always the empty dot", () => {
    const steps = (busiest: number, ...n: number[]) => n.map((c) => dotStep(c, busiest));
    expect(steps(20, 0, 1, 4, 10, 20)).toEqual([0, 1, 2, 3, 4]);
    for (const busiest of [1, 3, 8, 50, 900]) {
      const all = Array.from({ length: busiest + 1 }, (_, c) => dotStep(c, busiest));
      expect(all).toEqual([...all].sort());
      expect(all.slice(1)).not.toContain(0);
    }
  });

  test("v0_40_4 a nearly empty Vault has no full dots, and one huge day leaves the others visible", () => {
    expect(dotStep(1, 1)).toBe(1);
    expect(dotStep(3, 3)).toBeLessThan(4);
    expect(dotStep(400, 400)).toBe(4);
    expect(dotStep(60, 400)).toBeGreaterThan(dotStep(5, 400));
  });

  test("v0_40_4 arrow keys go between the days that have something, as they lie", () => {
    const days = ["2026-12-25", "2026-12-09", "2026-12-04", "2026-12-01", "2026-11-26"];
    const go = (from: string, key: string) => dayForKey(days, from, key)?.slice(5);
    expect(go("2026-12-04", "ArrowRight")).toBe("12-09");
    expect(go("2026-12-04", "ArrowLeft")).toBe("12-01");
    expect(go("2026-12-01", "ArrowLeft")).toBe("11-26");
    // Older days are further down. The next month is only the next row.
    expect(go("2026-12-25", "ArrowDown")).toBe("12-09");
    expect(go("2026-12-04", "ArrowDown")).toBe("11-26");
    expect(go("2026-11-26", "ArrowUp")).toBe("12-04");
    expect(go("2026-12-25", "ArrowUp")).toBe("12-25");
    expect(go("2026-11-26", "ArrowDown")).toBe("11-26");
    expect(go("2026-12-04", "Home")).toBe("12-25");
    expect(go("2026-12-04", "End")).toBe("11-26");
    expect(dayForKey(days, "2026-12-04", "Enter")).toBeNull();
  });
});
