import { daysBetween, daysOf, dayTitle, monthRange, monthWeeks, pillPlace, restingDay, stripPlace } from './day-view';

const day = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m, d, h, min).getTime();

describe('v0_45_1 the day row and the month', () => {
  test('v0_45_1 at rest two days show on each side, clear of the pill', () => {
    expect([-3, -2, -1, 1, 2, 3].map((o) => stripPlace(o).opacity > 0)).toEqual([false, true, true, true, true, false]);
    expect(stripPlace(1).x - 22).toBeGreaterThan(73);
    expect(stripPlace(-1).x).toBe(-stripPlace(1).x);
  });

  test('v0_45_1 the row never jumps while it is dragged', () => {
    for (const place of [stripPlace, pillPlace]) {
      for (let o = -4; o < 4; o += 0.01) {
        const a = place(o);
        const b = place(o + 0.01);
        expect(b.x).toBeGreaterThan(a.x);
        expect(b.x - a.x).toBeLessThan(1.1);
        expect(Math.abs(b.opacity - a.opacity)).toBeLessThan(0.03);
      }
    }
  });

  test('v0_45_1 the pill shows one date at rest, and both only while they cross', () => {
    expect([-1, 0, 1].map((o) => pillPlace(o).opacity)).toEqual([0, 1, 0]);
    expect(pillPlace(0.5).opacity).toBeCloseTo(pillPlace(-0.5).opacity);
    expect(pillPlace(0.5).opacity).toBeGreaterThan(0);
  });

  test('v0_45_1 let go, it rests on the nearest day, and a flick goes on but not far', () => {
    expect(restingDay(0, 0.4, 0)).toBe(0);
    expect(restingDay(0, 0.6, 0)).toBe(1);
    expect(restingDay(0, 0.35, 6)).toBe(1);
    expect(restingDay(0, -0.35, -6)).toBe(-1);
    // An unhurried swipe of about one day stays at one (tried on the phone, 2026-12-29).
    expect(restingDay(0, 1.26, 3.6)).toBe(1);
    expect(restingDay(10, 11, 90)).toBe(13);
  });

  test('v0_45_1 days are counted right over a clock change and a new year', () => {
    expect(daysBetween(day(2026, 2, 1), day(2026, 3, 1))).toBe(31);
    expect(daysBetween(day(2026, 9, 1), day(2026, 10, 30))).toBe(60);
    expect(daysBetween(day(2027, 0, 2), day(2026, 11, 28))).toBe(-5);
  });

  test('v0_45_1 a capture belongs to the day it was made on, up to the last minute', () => {
    const days = daysOf([day(2026, 11, 28, 0, 0), day(2026, 11, 28, 23, 59), day(2026, 11, 29, 0, 0)]);
    expect([...days]).toEqual([day(2026, 11, 28), day(2026, 11, 29)]);
  });

  test('v0_45_1 the weeks start on Monday and none is empty', () => {
    const weeks = monthWeeks(2026, 11);
    expect(weeks).toHaveLength(5);
    expect(weeks[0]).toEqual([null, ...[1, 2, 3, 4, 5, 6].map((d) => day(2026, 11, d))]);
    expect(weeks[4]).toEqual([...[28, 29, 30, 31].map((d) => day(2026, 11, d)), null, null, null]);
  });

  test('v0_45_1 December ends where January starts', () => {
    expect(monthRange(2026, 11)).toEqual({ from: day(2026, 11, 1), to: day(2027, 0, 1) });
  });

  test('v0_45_1 the year is named only when it is another one', () => {
    expect(dayTitle(day(2026, 11, 28), day(2026, 11, 28))).toBe('Mon, 28 Dec');
    expect(dayTitle(day(2027, 0, 4), day(2026, 11, 28))).toBe('4 Jan 2027');
  });
});
