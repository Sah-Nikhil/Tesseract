/**
 * The Timeline's date filter (v0.24.10) — all of its arithmetic, none of its UI.
 *
 * Split out of the screen for the same reason `moldParse.ts`, `searchQuery.ts` and
 * `collectionCounts.ts` were: the screen and the sheet import reanimated, gorhom
 * and react-native-css and are unreachable from jest, while everything here that
 * can actually be wrong is a date calculation. This file imports nothing.
 *
 * Three rules the rest of the feature leans on:
 *
 * 1. **A `DateRange` is half-open, `[from, to)`, in local-midnight ms.** That is
 *    what lets "the 14th" include 23:59:59.999 on the 14th without anyone writing
 *    an `endOfDay`, and it is exactly the shape `listTimeline`'s
 *    `created_at >= ? AND created_at < ?` wants. A `DaySpan` is the other thing —
 *    two INCLUSIVE local midnights, which is what a calendar grid produces when
 *    you tap the 8th and then the 14th. `resolveFilter` is the only conversion
 *    between them, and the two names exist so a caller can't confuse the ends.
 *
 * 2. **Day arithmetic goes through the `Date(y, m, d + n)` constructor, never
 *    `+ 86_400_000`.** A day either side of a DST boundary is 23 or 25 hours, so
 *    fixed-ms stepping loses or duplicates a day twice a year — a bug nobody
 *    attributes correctly because it is invisible for months at a time.
 *    (`bucketTimeline` predates this and still steps in ms; changing the section
 *    labels on a shipped screen is not this phase's job, but new code doesn't
 *    copy it.)
 *
 * 3. **The `week` preset must agree with `bucketTimeline`'s "This Week" bucket.**
 *    They render on the same screen, one inside the other: filter to This week and
 *    the section headers above the rows are produced by the *other* function. If
 *    the two disagreed about where the week starts, the screen would show a "May"
 *    header inside a This-week filter and there would be no way to tell which half
 *    was lying.
 */

export type TimelinePresetId = 'all' | 'today' | 'week' | 'month' | 'last30';

/** Half-open `[from, to)`, both local-midnight ms. See rule 1. */
export interface DateRange {
  from: number;
  to: number;
}

/** Two INCLUSIVE local midnights — what the calendar grid produces. See rule 1. */
export interface DaySpan {
  startDay: number;
  endDay: number;
}

/**
 * What the screen holds. `all` is a preset rather than `null` so the sheet always
 * has exactly one segment selected — a segmented control with nothing chosen has
 * no way to show that "no filter" is itself a state.
 */
export type TimelineFilter =
  | { kind: 'preset'; preset: TimelinePresetId }
  | { kind: 'span'; span: DaySpan };

export const ALL_FILTER: TimelineFilter = { kind: 'preset', preset: 'all' };

/** Display order in the sheet. `all` leads because it is the state you return to. */
export const PRESETS: { id: TimelinePresetId; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This week' },
  { id: 'month', label: 'This month' },
  { id: 'last30', label: 'Last 30 days' },
];

/** Local midnight of the day containing `ms`. */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** `n` days later in local time, DST included. See rule 2. */
export function addDays(dayMs: number, n: number): number {
  const d = new Date(dayMs);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
}

/** `null` means "no date restriction" — the caller must not turn that into a range. */
export function resolvePreset(preset: TimelinePresetId, now: number): DateRange | null {
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  const d = new Date(now);

  switch (preset) {
    case 'all':
      return null;
    case 'today':
      return { from: today, to: tomorrow };
    // The last seven days, today included — `bucketTimeline`'s "This Week" bucket
    // exactly (it admits `day > today - 7d`, i.e. today-6 through today). Rule 3.
    case 'week':
      return { from: addDays(today, -6), to: tomorrow };
    // The CALENDAR month, not the last 30 days: "This month" on the 3rd means
    // three days, and a user who wanted a rolling window has `last30` beside it.
    case 'month':
      return {
        from: new Date(d.getFullYear(), d.getMonth(), 1).getTime(),
        to: new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(),
      };
    case 'last30':
      return { from: addDays(today, -29), to: tomorrow };
  }
}

export function resolveFilter(filter: TimelineFilter, now: number): DateRange | null {
  if (filter.kind === 'preset') return resolvePreset(filter.preset, now);
  // The span's end is an inclusive day; the range's `to` is exclusive. This one
  // `addDays(…, 1)` is the whole difference between the two types, and it is why
  // there is only one place that converts.
  return { from: filter.span.startDay, to: addDays(filter.span.endDay, 1) };
}

/** v0.31.1: the `before` cursor for the Timeline's next page, or `undefined` when the
 *  page came back short (the range is exhausted). The Timeline read stopped at
 *  `PAGE_SIZE` with no next page, so on the 2026-09-29 phone "This month" ended at
 *  yesterday evening: 88 today + 12 yesterday filled the 100, and 2–26 Sep were
 *  unreachable. `listTimeline`'s `created_at < before` is strict, so two Objects
 *  created in the same millisecond across a page boundary would lose the second;
 *  captures are milliseconds apart at the least, so that is left alone. */
export function nextTimelineCursor(page: readonly { createdAt: number }[], pageSize: number): number | undefined {
  if (page.length < pageSize) return undefined;
  return page[page.length - 1].createdAt;
}

/** False only for the `all` preset — i.e. "is there a chip to show?". */
export function isFiltered(filter: TimelineFilter): boolean {
  return !(filter.kind === 'preset' && filter.preset === 'all');
}

function sameYear(dayMs: number, now: number): boolean {
  return new Date(dayMs).getFullYear() === new Date(now).getFullYear();
}

/** "Aug 8", or "Aug 8, 2025" once the year stops being obvious. */
export function formatDay(dayMs: number, now: number): string {
  return new Date(dayMs).toLocaleDateString(
    undefined,
    sameYear(dayMs, now)
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' },
  );
}

/** "Aug 8 – Aug 14", or just "Aug 8" for a single day. */
export function formatSpan(span: DaySpan, now: number): string {
  const start = formatDay(span.startDay, now);
  if (span.startDay === span.endDay) return start;
  return `${start} – ${formatDay(span.endDay, now)}`;
}

/** What the header chip says. */
export function filterLabel(filter: TimelineFilter, now: number): string {
  if (filter.kind === 'span') return formatSpan(filter.span, now);
  const preset = PRESETS.find((p) => p.id === filter.preset);
  return preset ? preset.label : 'All';
}

// --- The calendar grid ---

export interface MonthGrid {
  year: number;
  /** 0-11, `Date`'s convention. */
  month: number;
  /** "August 2026". */
  label: string;
  /** Always SIX rows of seven cells, Monday first (v0.45.1, with Home's month); `null` is padding. */
  weeks: (number | null)[][];
}

/**
 * Always six rows, even when four would hold the month. The sheet is
 * `enableDynamicSizing`, so a grid whose height depends on the month makes the
 * whole sheet jump every time you page — and paging is the one thing you do
 * repeatedly in it.
 */
export function monthGrid(year: number, month: number): MonthGrid {
  const first = new Date(year, month, 1);
  // Day 0 of the next month is the last day of this one.
  const dayCount = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [];

  for (let i = 0; i < (first.getDay() + 6) % 7; i++) cells.push(null);
  for (let d = 1; d <= dayCount; d++) cells.push(new Date(year, month, d).getTime());
  while (cells.length < 42) cells.push(null);

  const weeks: (number | null)[][] = [];
  for (let i = 0; i < 42; i += 7) weeks.push(cells.slice(i, i + 7));

  return {
    year,
    month,
    label: first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }),
    weeks,
  };
}

/**
 * Column headings for the grid, Monday first, in the device's language.
 *
 * Built from real dates rather than a hardcoded `['S','M','T',…]` so a phone set
 * to any other language gets its own initials. 5 January 1970 was a Monday, which
 * is the only fact this needs. Module scope, not render: it is deterministic, and
 * seven `toLocaleDateString` calls per frame is not.
 */
export const WEEKDAY_INITIALS: string[] = (() => {
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    out.push(new Date(1970, 0, 5 + i).toLocaleDateString(undefined, { weekday: 'narrow' }));
  }
  return out;
})();

/** Paging the calendar. Goes through `Date` so December + 1 is January of next year. */
export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const d = new Date(year, month + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() };
}

/** A span being built: `endDay: null` means one end is picked and the next tap closes it. */
export interface DraftSpan {
  startDay: number;
  endDay: number | null;
}

/**
 * Tap-to-pick, the whole state machine.
 *
 * A complete span (or nothing) starts a new one; a half-open span closes. Tapping
 * a day EARLIER than the open start closes backwards rather than being ignored —
 * picking the end first is a normal thing to do when you can see the month, and
 * refusing it silently is the worst of the three options.
 */
export function pickDay(draft: DraftSpan | null, day: number): DraftSpan {
  if (draft === null || draft.endDay !== null) return { startDay: day, endDay: null };
  if (day < draft.startDay) return { startDay: day, endDay: draft.startDay };
  return { startDay: draft.startDay, endDay: day };
}

/** A draft only becomes a filter once both ends exist. */
export function completedSpan(draft: DraftSpan | null): DaySpan | null {
  if (draft === null || draft.endDay === null) return null;
  return { startDay: draft.startDay, endDay: draft.endDay };
}

/** How a single cell draws. `single` covers both the one-day span and the
 *  half-picked state, which look the same and mean "this end is set". */
export type DayState = 'none' | 'single' | 'start' | 'between' | 'end';

export function dayState(draft: DraftSpan | null, day: number): DayState {
  if (draft === null) return 'none';
  const end = draft.endDay;
  if (end === null) return day === draft.startDay ? 'single' : 'none';
  if (day === draft.startDay && day === end) return 'single';
  if (day === draft.startDay) return 'start';
  if (day === end) return 'end';
  if (day > draft.startDay && day < end) return 'between';
  return 'none';
}
