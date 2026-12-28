import { daysOf, dayTitle, monthRange, monthWeeks, STRIP_REACH, stripDays, stripPlace } from './day-view';

const day = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m, d, h, min).getTime();

describe('v0_45_1 the day row and the month', () => {
  test('v0_45_1 the open day is in the middle, and the row crosses a year', () => {
    const days = stripDays(day(2026, 11, 31));
    expect(days[STRIP_REACH]).toBe(day(2026, 11, 31));
    expect(days[STRIP_REACH + 2]).toBe(day(2027, 0, 2));
    expect(days).toHaveLength(7);
  });

  test('v0_45_1 every day of the row is a midnight, clock changes included', () => {
    for (const start of [day(2026, 2, 29), day(2026, 9, 25), day(2026, 2, 8), day(2026, 10, 1)]) {
      for (const d of stripDays(start)) expect(new Date(d).getHours()).toBe(0);
    }
  });

  test('v0_45_1 two days show on each side, and the middle is left to the pill', () => {
    expect([-3, -2, -1, 0, 1, 2, 3].map((o) => stripPlace(o).opacity > 0)).toEqual([false, true, true, false, true, true, false]);
    expect(stripPlace(-1).x).toBe(-stripPlace(1).x);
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
    expect(dayTitle(day(2027, 0, 4), day(2026, 11, 28))).toBe('Mon, 4 Jan 2027');
  });
});
