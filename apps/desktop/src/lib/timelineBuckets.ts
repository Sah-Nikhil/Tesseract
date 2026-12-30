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

/** The first moment after a day or a month: the `before` that lists it from its newest Object. */
export function placeEnd(key: Place): number {
  const d = dateOf(key);
  const wholeMonth = key === monthOf(key);
  return new Date(d.getFullYear(), d.getMonth() + (wholeMonth ? 1 : 0), wholeMonth ? 1 : d.getDate() + 1).getTime();
}

// --- The headings over the rows ---------------------------------------------

/** "Tuesday, December 1", with the year when it isn't this one. */
export function dayTitle(day: DayKey, today: DayKey): string {
  const year = day.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric";
  return dateOf(day).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year });
}

/** What a day's heading says. A phone whose clock runs ahead can send tomorrow's date; that one gets its name. */
export function dayLabel(day: DayKey, today: DayKey): string {
  if (day === today) return "Today";
  const t = dateOf(today);
  if (day === keyOf(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1))) return "Yesterday";
  return dayTitle(day, today);
}

/** Rows under their days, both in the order they came. */
export function groupRows<T extends { createdAt: number }>(rows: readonly T[]): { day: DayKey; rows: T[] }[] {
  const groups = new Map<DayKey, T[]>();
  for (const row of rows) {
    const day = dayKey(row.createdAt);
    const group = groups.get(day);
    if (group) group.push(row);
    else groups.set(day, [row]);
  }
  return [...groups].map(([day, of]) => ({ day, rows: of }));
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

/**
 * How many rows a list that starts below `before` shows above `target`. Not the target's own rows:
 * a jump to a month with a large import must not load all of it.
 */
export function rowsAbove(entries: readonly TimelineEntry[], before: number | null, target: Place): number {
  const from = placeEnd(target);
  return entries.filter((e) => e.createdAt >= from && (before === null || e.createdAt < before)).length;
}

// --- Which rows are listed ---------------------------------------------------

export const PAGE_SIZE = 60;

/**
 * The most rows a jump loads above the place it goes to, so that the list can travel there. Past
 * this the list starts again at that place. A production build draws 1,000 rows in about 150 ms.
 */
export const GLIDE_ROWS = 1000;

/** `pages` of rows, from the newest or from the end of `start`. */
export interface TimelineList {
  start: Place | null;
  pages: number;
}

/**
 * The list to show for a jump to `target`: this one, longer if it has to be; or everything from the
 * newest; or, when both have too many rows above the target, a list that starts at its month, or at
 * the day itself inside a month of thousands. It always asks for a page of rows below the target.
 */
export function listFor(entries: readonly TimelineEntry[], list: TimelineList, target: Place): TimelineList {
  const pagesFor = (above: number) => Math.ceil((above + PAGE_SIZE) / PAGE_SIZE);
  const above = (start: Place | null) => rowsAbove(entries, start === null ? null : placeEnd(start), target);
  if (list.start === null || placeEnd(target) <= placeEnd(list.start)) {
    const here = above(list.start);
    // Rows that are already there cost nothing.
    if (here <= Math.max(GLIDE_ROWS, list.pages * PAGE_SIZE)) {
      return { start: list.start, pages: Math.max(list.pages, pagesFor(here)) };
    }
  }
  for (const start of [null, monthOf(target)]) {
    if (above(start) <= GLIDE_ROWS) return { start, pages: pagesFor(above(start)) };
  }
  return { start: target, pages: 1 };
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
  /** The newest month of an older year: the grid breaks above it, and the year's heading goes there. */
  newYear: boolean;
  /** Newest first. Column 0 is the first day of the week. */
  days: { day: DayKey; row: number; col: number }[];
}

/** Empty rows between two years. */
export const YEAR_GAP = 2;

/**
 * Every day from `newest` back to `oldest`, newest first, in a grid with a row per week, handed out by
 * month. The grid is unbroken inside a year. Between two, the week they share is split and a gap follows.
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
    const newYear = back > 0 && first.getMonth() === 11;
    if (newYear) row += 1 + YEAR_GAP;
    const days: CalendarMonth["days"] = [];
    for (let date = lastDate; date >= firstDate; date--) {
      const col = (first.getDay() + date - 1 - weekStart + 7) % 7;
      // The last column is the newest day of a week: the row above is full.
      if (col === 6 && !((back === 0 || newYear) && date === lastDate)) row++;
      days.push({ day: `${month}-${pad(date)}`, row, col });
    }
    const top = days[0].row;
    out.push({ month, top, bottom: row, nameRow: Math.max(top, (out.at(-1)?.nameRow ?? -1) + 1), newYear, days });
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
