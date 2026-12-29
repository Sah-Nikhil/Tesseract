// v0.45.1: "Days you captured something" on Home: the desktop Timeline's dot calendar laid on its side, a
// column for each week. Days are local midnights and are stepped with `addDays`, never by 24 hours.

import { addDays, startOfDay } from './timeline-filter';

/** What fits across a phone, and the least there is to see. */
export const WEEKS_SHOWN = 16;
/** Ten years. A capture dated 1970 (a clock at zero) must not bring half a century of empty weeks. */
const WEEKS_MAX = 520;

export interface CapturedWeek {
  /** Its Monday. */
  start: number;
  /** Monday to Sunday: how much was captured, or null for a day still to come. */
  counts: (number | null)[];
  /** The month it brings in, over its column. */
  month: string | null;
}

function mondayOf(day: number): number {
  return addDays(day, -((new Date(day).getDay() + 6) % 7));
}

/** The weeks from this one back to the first capture, newest first, and the busiest day among them. */
export function capturedWeeks(createdAts: readonly number[], today: number): { weeks: CapturedWeek[]; busiest: number } {
  const perDay = new Map<number, number>();
  let oldest = today;
  for (const at of createdAts) {
    const day = startOfDay(at);
    perDay.set(day, (perDay.get(day) ?? 0) + 1);
    if (day < oldest) oldest = day;
  }
  const until = mondayOf(oldest);
  const weeks: CapturedWeek[] = [];
  let busiest = 0;
  for (let start = mondayOf(today); weeks.length < WEEKS_MAX; start = addDays(start, -7)) {
    if (weeks.length >= WEEKS_SHOWN && start < until) break;
    const counts = Array.from({ length: 7 }, (_, i) => {
      const day = addDays(start, i);
      if (day > today) return null;
      const n = perDay.get(day) ?? 0;
      busiest = Math.max(busiest, n);
      return n;
    });
    // A month belongs to the column its first day is in.
    const last = new Date(addDays(start, 6));
    const begins = last.getDate() <= 7 && new Date(last.getFullYear(), last.getMonth(), 1).getTime() <= today;
    const month =
      begins
        ? last.toLocaleDateString(undefined, last.getMonth() === 0 ? { month: 'short', year: '2-digit' } : { month: 'short' })
        : null;
    weeks.push({ start, counts, month });
  }
  return { weeks, busiest };
}

export interface GridSizes {
  /** From one dot to the next, and the ring around one. */
  pitch: number;
  dot: number;
  ring: number;
}

/**
 * The grid's sizes for `width` dp, on a screen of `scale` pixels per dp. Every one is a whole number of pixels
 * and leaves the same number on both sides of a dot: in between, the ring and the dot in it are rounded apart
 * and the dot sits a pixel low (the user's screenshot, 2026-12-30).
 */
export function gridSizes(width: number, scale: number): GridSizes {
  const pitch = Math.floor((width * scale) / WEEKS_SHOWN);
  const near = Math.round(pitch * 0.7);
  const dot = (pitch - near) % 2 === 0 ? near : near - 1;
  return { pitch: pitch / scale, dot: dot / scale, ring: Math.max(1, Math.round(1.5 * scale)) / scale };
}

/** The day at `y` in a column whose first dot starts at `top`, or null between and past them. */
export function dayAt(week: CapturedWeek, y: number, top: number, pitch: number): number | null {
  const row = Math.floor((y - top) / pitch);
  return row >= 0 && row < 7 && week.counts[row] !== null ? addDays(week.start, row) : null;
}
