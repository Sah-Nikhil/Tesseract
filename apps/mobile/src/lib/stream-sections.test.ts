import { dayLabel, sectionCaptureStream } from './stream-sections';

const item = (id: string, createdAt: number) => ({ id, createdAt });

describe('v0_12 sectionCaptureStream', () => {
  // Fixed "now": 2026-07-15 12:00 local — same anchor as timeline-buckets.test.ts.
  const NOW = new Date(2026, 6, 15, 12, 0, 0).getTime();
  const TODAY_9AM = new Date(2026, 6, 15, 9, 0, 0).getTime();
  const YESTERDAY = new Date(2026, 6, 14, 18, 0, 0).getTime();
  const LAST_WEEK = new Date(2026, 6, 8, 10, 0, 0).getTime();

  it('empty stream yields no rows', () => {
    expect(sectionCaptureStream([], NOW)).toEqual([]);
  });

  it('one marker per day, placed after the day group (inverted-list order)', () => {
    const rows = sectionCaptureStream(
      [item('c', TODAY_9AM + 60_000), item('b', TODAY_9AM), item('a', YESTERDAY)],
      NOW,
    );
    expect(rows.map((r) => (r.kind === 'object' ? r.object.id : r.label))).toEqual([
      'c',
      'b',
      'Today',
      'a',
      'Yesterday',
    ]);
  });

  it('marker keys are stable per calendar day', () => {
    const rows = sectionCaptureStream([item('a', TODAY_9AM), item('b', LAST_WEEK)], NOW);
    const markers = rows.filter((r) => r.kind === 'marker');
    expect(markers).toHaveLength(2);
    expect(new Set(markers.map((m) => m.key)).size).toBe(2);
    expect(markers.every((m) => m.key.startsWith('day-'))).toBe(true);
  });
});

describe('v0_12 dayLabel', () => {
  const NOW = new Date(2026, 6, 15, 12, 0, 0).getTime();

  it('today / yesterday are named', () => {
    expect(dayLabel(new Date(2026, 6, 15, 0, 0, 1).getTime(), NOW)).toBe('Today');
    expect(dayLabel(new Date(2026, 6, 14, 23, 59, 0).getTime(), NOW)).toBe('Yesterday');
  });

  it('same-year dates omit the year, older ones include it', () => {
    expect(dayLabel(new Date(2026, 6, 8).getTime(), NOW)).not.toMatch(/2026/);
    expect(dayLabel(new Date(2025, 11, 31).getTime(), NOW)).toMatch(/2025/);
  });
});
