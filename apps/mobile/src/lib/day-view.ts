// v0.45.1: Home's day row and month card. All the dates, none of the drawing. Days are local midnights
// and are stepped with `addDays`, never by 24 hours (`timeline-filter.ts`, rule 2).

import { monthGrid, startOfDay } from './timeline-filter';

/** How many days either side of the middle one the row draws. The outermost are there only to slide in. */
export const STRIP_REACH = 4;
/** From the middle of the pill to a neighbouring day, and from one small day to the next, in dp. */
const FIRST = 97;
const NEXT = 44;
/** How far a finger moves for one day. */
export const DRAG_PER_DAY = 88;
/** A quick flick goes on by itself, this many days at most. */
const FLICK_MAX = 3;

/** Whole days from `a` to `b`, both local midnights. Rounded, because a day can have 23 or 25 hours. */
export function daysBetween(a: number, b: number): number {
  return Math.round((b - a) / 86_400_000);
}

/** Where a small day is, from the middle of the row, and how visible. `offset` is in days and is
 *  anything in between while the row moves. The pill covers the middle, so a day slides in under its edge. */
export function stripPlace(offset: number): { x: number; opacity: number } {
  'worklet';
  const n = Math.abs(offset);
  const x = n <= 1 ? offset * FIRST : Math.sign(offset) * (FIRST + (n - 1) * NEXT);
  const opacity = n <= 1 ? 1 : n <= 2 ? 1 - (n - 1) * 0.45 : Math.max(0, 0.55 - (n - 2) * 0.55);
  return { x, opacity };
}

/** The same day's full date inside the pill: it comes in from the side its small one went under. */
export function pillPlace(offset: number): { x: number; opacity: number } {
  'worklet';
  const n = Math.abs(offset);
  return { x: offset * 72, opacity: Math.max(0, 1 - n * 1.7) };
}

/** The day the row comes to rest on when it is let go at `at`, moving at `speed` days a second. */
export function restingDay(start: number, at: number, speed: number): number {
  'worklet';
  const wanted = Math.round(at + speed * 0.12);
  return Math.min(start + FLICK_MAX, Math.max(start - FLICK_MAX, wanted));
}

/** "Mon, 28 Dec", or "28 Dec 2025" for another year: the pill has room for one of the two. */
export function dayTitle(day: number, today: number): string {
  const d = new Date(day);
  const part = (options: Intl.DateTimeFormatOptions) => d.toLocaleDateString(undefined, options);
  const date = `${d.getDate()} ${part({ month: 'short' })}`;
  return d.getFullYear() === new Date(today).getFullYear() ? `${part({ weekday: 'short' })}, ${date}` : `${date} ${d.getFullYear()}`;
}

/** The days something was captured on. */
export function daysOf(createdAts: readonly number[]): Set<number> {
  return new Set(createdAts.map(startOfDay));
}

/** The month's own weeks, Monday first, without the empty ones the filter sheet keeps for its height. */
export function monthWeeks(year: number, month: number): (number | null)[][] {
  return monthGrid(year, month).weeks.filter((week) => week.some((day) => day !== null));
}

export function monthRange(year: number, month: number): { from: number; to: number } {
  return { from: new Date(year, month, 1).getTime(), to: new Date(year, month + 1, 1).getTime() };
}
