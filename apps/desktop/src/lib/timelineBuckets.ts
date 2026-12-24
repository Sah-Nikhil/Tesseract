/**
 * v0.40.4: how the Timeline groups and counts Objects: the headings over the rows and the
 * calendar of dots.
 *
 * Everything is in the viewer's local time, worked out here because SQLite's date functions are
 * UTC and put a note made just after midnight on the wrong day. Days are stepped with
 * `new Date(y, m, d)`, never by adding 24 hours: two days a year are 23 or 25 hours long.
 */

/** One Object, as `timeline_entries` counts it. */
export interface TimelineEntry {
  createdAt: number;
  type: string;
}

/** A local calendar day, "2026-12-05", and a local month, "2026-12". Both sort as text. */
export type DayKey = string;
export type MonthKey = string;
/** Either of them: somewhere the list can go. */
export type Place = string;

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (d: Date): DayKey => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export const dayKey = (ts: number): DayKey => keyOf(new Date(ts));
export const monthOf = (day: DayKey): MonthKey => day.slice(0, 7);

/** Local midnight at the start of a day, or of a month's first day. */
export function dateOf(key: Place): Date {
  const [y, m, d = 1] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** The first moment after a month: the `before` that lists it from its newest Object. */
export function monthEnd(month: MonthKey): number {
  const d = dateOf(month);
  return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
}

// --- The headings over the rows ---------------------------------------------

/** This many days, today included, have a heading of their own; older ones share their month's. */
const DAYS_WITH_HEADINGS = 7;

export interface Bucket {
  key: Place;
  kind: "day" | "month";
  label: string;
  month: MonthKey;
}

export function bucketOf(ts: number, now: Date): Bucket {
  const day = dayKey(ts);
  const month = monthOf(day);
  const daysAgo = (n: number) => keyOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n));
  const oldestDay = daysAgo(DAYS_WITH_HEADINGS - 1);
  // A phone whose clock runs ahead can send tomorrow's date; it gets a day heading too.
  if (day >= oldestDay) {
    const label =
      day === daysAgo(0)
        ? "Today"
        : day === daysAgo(1)
          ? "Yesterday"
          : dateOf(day).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    return { key: day, kind: "day", label, month };
  }
  const start = dateOf(month);
  const name = start.toLocaleDateString(undefined, { month: "long" });
  // The month the day headings run into: this group holds only what they left of it.
  if (month === monthOf(oldestDay)) return { key: month, kind: "month", label: `Earlier in ${name}`, month };
  const thisYear = start.getFullYear() === now.getFullYear();
  return {
    key: month,
    kind: "month",
    label: thisYear ? name : start.toLocaleDateString(undefined, { month: "long", year: "numeric" }),
    month,
  };
}

/** Rows under their headings, both in the order they came. */
export function groupRows<T extends { createdAt: number }>(rows: readonly T[], now: Date): { bucket: Bucket; rows: T[] }[] {
  const groups = new Map<string, { bucket: Bucket; rows: T[] }>();
  for (const row of rows) {
    const bucket = bucketOf(row.createdAt, now);
    const group = groups.get(bucket.key);
    if (group) group.rows.push(row);
    else groups.set(bucket.key, { bucket, rows: [row] });
  }
  return [...groups.values()];
}

// --- Counts -----------------------------------------------------------------

export interface DayCount {
  count: number;
  /** Most common type first. */
  types: { type: string; count: number }[];
}

export interface TimelineCounts {
  total: number;
  /** Months with something in them, newest first. */
  months: MonthKey[];
  days: Map<DayKey, DayCount>;
  busiestDay: number;
}

export function countEntries(entries: readonly TimelineEntry[]): TimelineCounts {
  const byDay = new Map<DayKey, Map<string, number>>();
  for (const e of entries) {
    const key = dayKey(e.createdAt);
    let types = byDay.get(key);
    if (!types) byDay.set(key, (types = new Map<string, number>()));
    types.set(e.type, (types.get(e.type) ?? 0) + 1);
  }
  const days = new Map<DayKey, DayCount>();
  let busiestDay = 0;
  for (const [key, byType] of byDay) {
    const types = [...byType]
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
    const count = types.reduce((n, t) => n + t.count, 0);
    days.set(key, { count, types });
    busiestDay = Math.max(busiestDay, count);
  }
  return {
    total: entries.length,
    months: [...new Set([...days.keys()].map(monthOf))].sort().reverse(),
    days,
    busiestDay,
  };
}

/** How many Objects each heading stands for, by bucket key: all of them, loaded or not. */
export function headingCounts(counts: TimelineCounts, now: Date): Map<string, number> {
  const out = new Map<string, number>();
  for (const [day, { count }] of counts.days) {
    const { key } = bucketOf(dateOf(day).getTime(), now);
    out.set(key, (out.get(key) ?? 0) + count);
  }
  return out;
}

/**
 * How many rows a list that starts below `before` shows above `target`. Not the target's own rows:
 * a jump to a month with a large import must not load all of it.
 */
export function rowsAbove(entries: readonly TimelineEntry[], before: number | null, target: Place): number {
  const d = dateOf(target);
  const from =
    target.length === 7 ? monthEnd(target) : new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  return entries.filter((e) => e.createdAt >= from && (before === null || e.createdAt < before)).length;
}

// --- The calendar of dots ----------------------------------------------------

/** The first day of the week here, 0 = Sunday. Sunday when the browser can't say. */
export function firstDayOfWeek(locale: string = new Intl.DateTimeFormat().resolvedOptions().locale): number {
  try {
    // `getWeekInfo()` in newer engines, `weekInfo` in older ones; TypeScript knows neither.
    const l = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const firstDay = (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay; // 1 = Monday … 7 = Sunday
    return firstDay === undefined ? 0 : firstDay % 7;
  } catch {
    return 0;
  }
}

export interface CalendarMonth {
  month: MonthKey;
  /** The rows from its newest day to its oldest, the first and the last often shared with the
   *  months beside it. Row 0 is the newest week of the whole calendar. */
  top: number;
  bottom: number;
  /** Where its name goes: its top row, or the one below when the month before has that. */
  nameRow: number;
  /** Newest first. Column 0 is the first day of the week. */
  days: { day: DayKey; row: number; col: number }[];
}

/**
 * Every day from `newest` back to `oldest`, newest first, in one unbroken grid with a row per week,
 * handed out by month.
 */
export function calendarMonths(newest: DayKey, oldest: DayKey, weekStart: number): CalendarMonth[] {
  const out: CalendarMonth[] = [];
  const end = dateOf(newest);
  let row = 0;
  for (let back = 0; ; back++) {
    const first = new Date(end.getFullYear(), end.getMonth() - back, 1);
    const month = monthOf(keyOf(first));
    if (month < monthOf(oldest)) return out;
    const lastDate = back === 0 ? end.getDate() : new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
    const firstDate = month === monthOf(oldest) ? Number(oldest.slice(8)) : 1;
    const days: CalendarMonth["days"] = [];
    for (let date = lastDate; date >= firstDate; date--) {
      const col = (first.getDay() + date - 1 - weekStart + 7) % 7;
      // The last column is the newest day of a week: the row above is full.
      if (col === 6 && !(back === 0 && date === lastDate)) row++;
      days.push({ day: `${month}-${pad(date)}`, row, col });
    }
    const top = days[0].row;
    out.push({ month, top, bottom: row, nameRow: Math.max(top, (out.at(-1)?.nameRow ?? -1) + 1), days });
  }
}

/** A busiest day smaller than this counts as this, so that one note is never a full dot. */
const FULL_DOT_MIN = 8;

/**
 * How strong a day's dot is, 0 (nothing) to 4 (as busy as it gets). Measured against the busiest
 * day by square root, so one day of importing hundreds of files doesn't fade all the others.
 */
export function dotStep(count: number, busiestDay: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0) return 0;
  const share = Math.sqrt(count / Math.max(busiestDay, FULL_DOT_MIN));
  return Math.min(4, Math.max(1, Math.round(4 * share))) as 1 | 2 | 3 | 4;
}

/**
 * Where an arrow key goes among the days that have something (newest first), as they lie in the
 * calendar: left and right to the day before and after, down to at least a week earlier, up to at
 * least a week later, Home to the top. `null` for any other key.
 */
export function dayForKey(days: readonly DayKey[], from: DayKey, key: string): DayKey | null {
  const at = days.indexOf(from);
  if (at < 0) return null;
  const d = dateOf(from);
  const weekFrom = (n: number) => keyOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n));
  switch (key) {
    case "ArrowRight":
      return days[at - 1] ?? from;
    case "ArrowLeft":
      return days[at + 1] ?? from;
    case "ArrowDown":
      return days.find((day) => day <= weekFrom(-7)) ?? from;
    case "ArrowUp":
      return days.filter((day) => day >= weekFrom(7)).at(-1) ?? from;
    case "Home":
      return days[0];
    case "End":
      return days[days.length - 1];
    default:
      return null;
  }
}
