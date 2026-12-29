import { capturedWeeks, dayAt, gridSizes, WEEKS_SHOWN } from './captured-days';
import { addDays } from './timeline-filter';

const day = (y: number, m: number, d: number, h = 0) => new Date(y, m, d, h).getTime();
/** A Tuesday. */
const TODAY = day(2026, 11, 29);

describe('v0_45_1 days you captured something', () => {
  test('v0_45_1 the newest week starts on its Monday and has no days still to come', () => {
    const { weeks } = capturedWeeks([], TODAY);
    expect(weeks).toHaveLength(WEEKS_SHOWN);
    expect(weeks[0]!.start).toBe(day(2026, 11, 28));
    expect(weeks[0]!.counts).toEqual([0, 0, null, null, null, null, null]);
    expect(weeks[1]!.counts).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  test('v0_45_1 a Sunday belongs to the week before it, not to the next', () => {
    const sunday = day(2026, 11, 27);
    expect(capturedWeeks([], sunday).weeks[0]!.start).toBe(day(2026, 11, 21));
  });

  test('v0_45_1 captures are counted on their own day, late ones too, and the busiest is known', () => {
    const { weeks, busiest } = capturedWeeks([day(2026, 11, 28, 0), day(2026, 11, 28, 23), day(2026, 11, 22, 12)], TODAY);
    expect(weeks[0]!.counts[0]).toBe(2);
    expect(weeks[1]!.counts[1]).toBe(1);
    expect(busiest).toBe(2);
  });

  test('v0_45_1 it goes back to the first capture, and a clock at zero does not bring fifty years', () => {
    const far = capturedWeeks([day(2026, 0, 1, 9)], TODAY).weeks;
    expect(far[far.length - 1]!.counts[3]).toBe(1);
    expect(far.length).toBe(53);
    expect(capturedWeeks([0], TODAY).weeks.length).toBeLessThanOrEqual(520);
  });

  test('v0_45_1 weeks stay a week apart over clock changes', () => {
    const { weeks } = capturedWeeks([day(2025, 0, 1)], TODAY);
    for (let i = 1; i < weeks.length; i++) {
      expect(addDays(weeks[i]!.start, 7)).toBe(weeks[i - 1]!.start);
      expect(new Date(weeks[i]!.start).getHours()).toBe(0);
    }
  });

  test('v0_45_1 each month is named once, over the week its first day is in', () => {
    const { weeks } = capturedWeeks([day(2025, 11, 1)], TODAY);
    const named = weeks.filter((w) => w.month !== null);
    expect(named).toHaveLength(13);
    for (const w of named) {
      const first = [0, 1, 2, 3, 4, 5, 6].map((i) => new Date(addDays(w.start, i))).filter((d) => d.getDate() === 1);
      expect(first).toHaveLength(1);
    }
  });

  test('v0_45_1 next month is not named before it has begun', () => {
    // Monday 28 December to Sunday 3 January.
    expect(capturedWeeks([], TODAY).weeks[0]!.month).toBeNull();
    expect(capturedWeeks([], day(2027, 0, 1)).weeks[0]!.month).toContain('Jan');
  });

  test('v0_45_1 the ring and its dot share a centre on every screen, to the pixel', () => {
    for (const scale of [1, 1.5, 2, 2.34375, 2.625, 2.75, 3, 3.5]) {
      for (let width = 280; width <= 480; width += 1) {
        const { pitch, dot, ring } = gridSizes(width, scale);
        const px = [pitch, dot, ring, (pitch - dot) / 2, (pitch - 2 * ring - dot) / 2].map((n) => n * scale);
        for (const n of px) expect(Math.abs(n - Math.round(n))).toBeLessThan(1e-6);
        expect(px[4]).toBeGreaterThan(0);
        expect(pitch * WEEKS_SHOWN).toBeLessThanOrEqual(width);
      }
    }
  });

  test('v0_45_1 a tap finds its day, and nothing over the months or on a day to come', () => {
    const [now, before] = capturedWeeks([], TODAY).weeks;
    expect(dayAt(before!, 20, 20, 23)).toBe(day(2026, 11, 21));
    expect(dayAt(before!, 20 + 23 * 6 + 5, 20, 23)).toBe(day(2026, 11, 27));
    expect(dayAt(before!, 12, 20, 23)).toBeNull();
    expect(dayAt(before!, 20 + 23 * 7, 20, 23)).toBeNull();
    expect(dayAt(now!, 20 + 23 * 2, 20, 23)).toBeNull();
  });
});
