// v0.45.1: Home's day row and month card. All the dates, none of the drawing. Days are local midnights
// and are stepped with `addDays`, never by 24 hours (`timeline-filter.ts`, rule 2).

import { addDays, monthGrid, startOfDay } from './timeline-filter';

/** How many days either side of the open one the row holds. The outermost are there only to slide in. */
export const STRIP_REACH = 3;

export function stripDays(selected: number): number[] {
  return Array.from({ length: STRIP_REACH * 2 + 1 }, (_, i) => addDays(selected, i - STRIP_REACH));
}

/** Where a day stands from the middle of the row, in dp, and how visible it is. The first ones clear
 *  the date's pill. */
export function stripPlace(offset: number): { x: number; opacity: number } {
  const n = Math.abs(offset);
  return { x: n === 0 ? 0 : Math.sign(offset) * (97 + (n - 1) * 44), opacity: n === 1 ? 1 : n === 2 ? 0.55 : 0 };
}

/** "Mon, 28 Dec", and the year once it isn't this one. */
export function dayTitle(day: number, today: number): string {
  const d = new Date(day);
  const part = (options: Intl.DateTimeFormatOptions) => d.toLocaleDateString(undefined, options);
  const short = `${part({ weekday: 'short' })}, ${d.getDate()} ${part({ month: 'short' })}`;
  return d.getFullYear() === new Date(today).getFullYear() ? short : `${short} ${d.getFullYear()}`;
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
