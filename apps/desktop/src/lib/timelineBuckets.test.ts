import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  bucketOf,
  countEntries,
  dateOf,
  dayForKey,
  dayKey,
  dotStep,
  firstDayOfWeek,
  groupRows,
  headingCounts,
  monthEnd,
  monthGrid,
  rowsAbove,
  type TimelineEntry,
} from "./timelineBuckets";

// Bun runs tests in UTC, where local time and UTC are the same and none of this can go wrong.
const realZone = process.env.TZ;
const useZone = (zone: string) => {
  process.env.TZ = zone;
  expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(zone);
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
const label = (ts: number, now = NOW) => bucketOf(ts, now).label;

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
    expect(bucketOf(early, new Date(2026, 11, 25, 9)).label).toBe("Today");
  });

  test("v0_40_4 a week of days, then months, with the year once it is another one", () => {
    expect(label(at(2026, 12, 23))).toBe("Wednesday, December 23");
    expect(bucketOf(at(2026, 12, 19), NOW).kind).toBe("day");
    expect(bucketOf(at(2026, 12, 18), NOW)).toEqual({
      key: "2026-12",
      kind: "month",
      label: "Earlier in December",
      month: "2026-12",
    });
    expect(label(at(2026, 11, 30))).toBe("November");
    expect(label(at(2025, 12, 31))).toBe("December 2025");
  });

  test("v0_40_4 in the first days of January, last year's days are days and its month is what is left", () => {
    const now = new Date(2027, 0, 2, 9);
    expect(label(at(2027, 1, 1), now)).toBe("Yesterday");
    expect(label(at(2026, 12, 31), now)).toBe("Thursday, December 31");
    expect(label(at(2026, 12, 20), now)).toBe("Earlier in December");
    expect(label(at(2026, 11, 20), now)).toBe("November 2026");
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

  test("v0_40_4 rows keep their order under one heading each", () => {
    const rows = [at(2026, 12, 25, 9), at(2026, 12, 25, 8), at(2026, 12, 2), at(2026, 12, 1), at(2026, 10, 3)].map((t) =>
      entry(t),
    );
    expect(groupRows(rows, NOW).map((g) => [g.bucket.label, g.rows.map((r) => rows.indexOf(r))])).toEqual([
      ["Today", [0, 1]],
      ["Earlier in December", [2, 3]],
      ["October", [4]],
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
    expect(counts.months).toEqual([
      { month: "2026-12", year: 2026, count: 5 },
      { month: "2026-11", year: 2026, count: 1 },
      { month: "2025-11", year: 2025, count: 1 },
    ]);
    expect(counts.total).toBe(7);
    expect(counts.busiestMonth).toBe(5);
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

  test("v0_40_4 a heading counts everything it stands for, and all of it once", () => {
    const headings = headingCounts(counts, NOW);
    expect(Object.fromEntries(headings)).toEqual({ "2026-12-25": 3, "2026-12": 2, "2026-11": 1, "2025-11": 1 });
    // The same buckets the rows are put in.
    for (const g of groupRows(entries, NOW)) expect(headings.get(g.bucket.key)).toBe(g.rows.length);
  });

  test("v0_40_4 an empty Timeline counts to nothing", () => {
    expect(countEntries([])).toEqual({ total: 0, months: [], days: new Map(), busiestMonth: 0, busiestDay: 0 });
  });

  test("v0_40_4 a list that starts at a month's end knows how many rows come before a day in it", () => {
    expect(dateOf("2026-12").getTime()).toBe(at(2026, 12, 1, 0));
    expect(monthEnd("2026-12")).toBe(at(2027, 1, 1, 0));
    expect(rowsAbove(entries, monthEnd("2026-12"), "2026-12-02")).toBe(3);
    expect(rowsAbove(entries, monthEnd("2026-11"), "2026-11-30")).toBe(0);
    expect(rowsAbove(entries, null, "2026-11")).toBe(5);
    // A month starts its own list, so a month of thousands asks for one page.
    expect(rowsAbove(entries, monthEnd("2026-12"), "2026-12")).toBe(0);
  });
});

describe("v0_40_4 the calendar of dots", () => {
  test("v0_40_4 a month's days fall under their weekdays, for a Sunday and a Monday start", () => {
    // December 1, 2026 is a Tuesday.
    const sunday = monthGrid("2026-12", 0);
    expect(sunday.indexOf("2026-12-01")).toBe(2);
    expect(monthGrid("2026-12", 1).indexOf("2026-12-01")).toBe(1);
    expect(sunday.filter(Boolean)).toHaveLength(31);
    expect(sunday.at(-1)).toBe("2026-12-31");
    // A month that starts on the last column, and one with a clock change in it.
    expect(monthGrid("2026-11", 1).indexOf("2026-11-01")).toBe(6);
    expect(new Set(monthGrid("2026-11", 0)).size).toBe(30);
    expect(monthGrid("2028-02", 0).filter(Boolean)).toHaveLength(29);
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

  test("v0_40_4 arrow keys go between the days that have something", () => {
    const days = ["2026-12-01", "2026-12-04", "2026-12-09", "2026-12-25"];
    const go = (from: string, key: string) => dayForKey(days, from, key)?.slice(8);
    expect(go("2026-12-04", "ArrowRight")).toBe("09");
    expect(go("2026-12-04", "ArrowLeft")).toBe("01");
    expect(go("2026-12-01", "ArrowDown")).toBe("09");
    expect(go("2026-12-25", "ArrowUp")).toBe("09");
    expect(go("2026-12-25", "ArrowDown")).toBe("25");
    expect(go("2026-12-09", "Home")).toBe("01");
    expect(go("2026-12-09", "End")).toBe("25");
    expect(dayForKey(days, "2026-12-04", "Enter")).toBeNull();
  });
});
