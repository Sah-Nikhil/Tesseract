import {
  ALL_FILTER,
  addDays,
  completedSpan,
  dayState,
  filterLabel,
  formatSpan,
  isFiltered,
  monthGrid,
  nextTimelineCursor,
  pickDay,
  resolveFilter,
  resolvePreset,
  shiftMonth,
  startOfDay,
  type DraftSpan,
} from './timeline-filter';
import { bucketTimeline } from './timeline-buckets';
import type { TesseractObject } from '@tesseract/shared';

// Fixed "now": 2026-08-17 14:30 local — a Monday, mid-month, mid-year, so
// "this month", "this year" and "the last seven days" are all unambiguous
// regardless of when the suite runs. Same device `timeline-buckets.test.ts` uses.
const NOW = new Date(2026, 7, 17, 14, 30, 0).getTime();
const day = (y: number, m: number, d: number) => new Date(y, m, d).getTime();

describe('v0_24_10 resolvePreset', () => {
  it('all means no date restriction at all, not an enormous range', () => {
    expect(resolvePreset('all', NOW)).toBeNull();
  });

  it('today runs from local midnight to the next local midnight, exclusive', () => {
    const range = resolvePreset('today', NOW);
    expect(range).toEqual({ from: day(2026, 7, 17), to: day(2026, 7, 18) });
  });

  it('the last instant of the day is inside today, and the first of tomorrow is not', () => {
    const range = resolvePreset('today', NOW)!;
    const lastInstant = day(2026, 7, 17) + 86_399_999;
    expect(lastInstant >= range.from && lastInstant < range.to).toBe(true);
    expect(day(2026, 7, 18) < range.to).toBe(false);
  });

  it('this week is the last seven days including today', () => {
    expect(resolvePreset('week', NOW)).toEqual({ from: day(2026, 7, 11), to: day(2026, 7, 18) });
  });

  it('this month is the calendar month, not a rolling thirty days', () => {
    expect(resolvePreset('month', NOW)).toEqual({ from: day(2026, 7, 1), to: day(2026, 8, 1) });
  });

  it('last 30 days spans thirty days ending today, crossing the month boundary', () => {
    expect(resolvePreset('last30', NOW)).toEqual({ from: day(2026, 6, 19), to: day(2026, 7, 18) });
  });

  it('this month on the first of the month is one day long', () => {
    const firstOfMonth = new Date(2026, 7, 1, 9, 0, 0).getTime();
    expect(resolvePreset('month', firstOfMonth)).toEqual({ from: day(2026, 7, 1), to: day(2026, 8, 1) });
  });

  it('this month in December rolls the year, not just the month', () => {
    const inDecember = new Date(2026, 11, 20, 9, 0, 0).getTime();
    expect(resolvePreset('month', inDecember)).toEqual({ from: day(2026, 11, 1), to: day(2027, 0, 1) });
  });
});

// Rule 3 in timeline-filter.ts: the `week` preset and `bucketTimeline`'s "This
// Week" section header render on the same screen, one inside the other. This test
// is what keeps them from drifting apart — it fails if either side changes its
// idea of where the week starts.
describe('v0_24_10 the week preset agrees with the section headers above it', () => {
  function noteAt(id: string, createdAt: number): TesseractObject {
    return {
      id,
      type: 'note',
      title: id,
      aiTitle: null,
      aiSummary: null,
      content: null,
      source: 'capture_stream',
      createdAt,
      modifiedAt: createdAt,
      primaryCollectionId: null,
      pinned: false,
      listPinned: false,
      canvasId: null,
      canvasX: null,
      canvasY: null,
      deletedAt: null,
      aiEnrichedBy: null,
      contentFormat: 'tiptap',
      durationMs: null,
    };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('every object the week preset admits lands in Today, Yesterday or This Week', () => {
    const range = resolvePreset('week', NOW)!;
    const candidates: TesseractObject[] = [];
    for (let back = 0; back < 10; back++) {
      const at = new Date(2026, 7, 17 - back, 10, 0, 0).getTime();
      candidates.push(noteAt(`d-${back}`, at));
    }

    const admitted = candidates.filter((o) => o.createdAt >= range.from && o.createdAt < range.to);
    const titles = bucketTimeline(admitted).map((s) => s.title);

    expect(admitted).toHaveLength(7);
    expect(titles.sort()).toEqual(['This Week', 'Today', 'Yesterday']);
  });

  it('the oldest object the week preset admits is not bucketed into a month name', () => {
    const range = resolvePreset('week', NOW)!;
    const oldest = noteAt('oldest', range.from);
    expect(bucketTimeline([oldest])[0].title).toBe('This Week');
  });
});

describe('v0_24_10 resolveFilter', () => {
  it('turns an inclusive two-ended span into a half-open range', () => {
    const filter = { kind: 'span' as const, span: { startDay: day(2026, 7, 8), endDay: day(2026, 7, 14) } };
    expect(resolveFilter(filter, NOW)).toEqual({ from: day(2026, 7, 8), to: day(2026, 7, 15) });
  });

  it('a single-day span still covers that whole day', () => {
    const filter = { kind: 'span' as const, span: { startDay: day(2026, 7, 8), endDay: day(2026, 7, 8) } };
    expect(resolveFilter(filter, NOW)).toEqual({ from: day(2026, 7, 8), to: day(2026, 7, 9) });
  });

  it('the all filter resolves to null', () => {
    expect(resolveFilter(ALL_FILTER, NOW)).toBeNull();
  });
});

describe('v0_24_10 addDays and startOfDay', () => {
  it('steps by calendar day and always lands on local midnight', () => {
    // The invariant fixed-millisecond stepping breaks across a DST boundary. The
    // suite cannot choose its own timezone, so this asserts the property rather
    // than reproducing a specific DST night — in a zone that observes DST, a
    // `+ 86_400_000` implementation returns 23:00 or 01:00 here and fails.
    let cursor = day(2026, 2, 1);
    for (let i = 0; i < 400; i++) {
      cursor = addDays(cursor, 1);
      expect(new Date(cursor).getHours()).toBe(0);
    }
    // 2026-03-01 + 400 days: 365 of them reach 2027-03-01 (Feb 2027 is not a
    // leap February), and the remaining 35 reach 2027-04-05.
    expect(cursor).toBe(day(2027, 3, 5));
  });

  it('crosses a month end and a leap-year February', () => {
    expect(addDays(day(2026, 0, 31), 1)).toBe(day(2026, 1, 1));
    expect(addDays(day(2024, 1, 28), 1)).toBe(day(2024, 1, 29));
    expect(addDays(day(2026, 1, 28), 1)).toBe(day(2026, 2, 1));
  });

  it('steps backwards across a year boundary', () => {
    expect(addDays(day(2026, 0, 1), -1)).toBe(day(2025, 11, 31));
  });

  it('startOfDay strips the time of day', () => {
    expect(startOfDay(new Date(2026, 7, 17, 23, 59, 59, 999).getTime())).toBe(day(2026, 7, 17));
    expect(startOfDay(day(2026, 7, 17))).toBe(day(2026, 7, 17));
  });
});

describe('v0_24_10 monthGrid', () => {
  it('always returns six rows of seven, whatever the month', () => {
    // February 2026 starts on a Sunday and has 28 days — exactly four rows of
    // real days, the month most likely to collapse the grid and resize the sheet.
    const feb = monthGrid(2026, 1);
    expect(feb.weeks).toHaveLength(6);
    for (const week of feb.weeks) expect(week).toHaveLength(7);

    const aug = monthGrid(2026, 7);
    expect(aug.weeks).toHaveLength(6);
  });

  it('pads the lead-in with nulls up to the first weekday', () => {
    // 1 August 2026 is a Saturday, so six leading blanks.
    const aug = monthGrid(2026, 7);
    expect(aug.weeks[0].slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(aug.weeks[0][6]).toBe(day(2026, 7, 1));
  });

  it('holds every day of the month exactly once, in order', () => {
    const days: number[] = [];
    for (const week of monthGrid(2026, 7).weeks) {
      for (const cell of week) if (cell !== null) days.push(cell);
    }
    expect(days).toHaveLength(31);
    expect(days[0]).toBe(day(2026, 7, 1));
    expect(days[30]).toBe(day(2026, 7, 31));
  });

  it('handles a leap February', () => {
    const days: number[] = [];
    for (const week of monthGrid(2024, 1).weeks) {
      for (const cell of week) if (cell !== null) days.push(cell);
    }
    expect(days).toHaveLength(29);
  });

  it('every cell is a local midnight', () => {
    for (const week of monthGrid(2026, 7).weeks) {
      for (const cell of week) if (cell !== null) expect(new Date(cell).getHours()).toBe(0);
    }
  });
});

describe('v0_24_10 shiftMonth', () => {
  it('rolls the year forwards off December and backwards off January', () => {
    expect(shiftMonth(2026, 11, 1)).toEqual({ year: 2027, month: 0 });
    expect(shiftMonth(2026, 0, -1)).toEqual({ year: 2025, month: 11 });
  });

  it('is an ordinary step inside a year', () => {
    expect(shiftMonth(2026, 7, -1)).toEqual({ year: 2026, month: 6 });
  });
});

describe('v0_24_10 pickDay', () => {
  it('the first tap opens a span with no end yet', () => {
    expect(pickDay(null, day(2026, 7, 8))).toEqual({ startDay: day(2026, 7, 8), endDay: null });
  });

  it('the second tap closes it', () => {
    const open: DraftSpan = { startDay: day(2026, 7, 8), endDay: null };
    expect(pickDay(open, day(2026, 7, 14))).toEqual({ startDay: day(2026, 7, 8), endDay: day(2026, 7, 14) });
  });

  it('tapping backwards closes the span the other way rather than doing nothing', () => {
    const open: DraftSpan = { startDay: day(2026, 7, 14), endDay: null };
    expect(pickDay(open, day(2026, 7, 8))).toEqual({ startDay: day(2026, 7, 8), endDay: day(2026, 7, 14) });
  });

  it('tapping the same day twice is a one-day span', () => {
    const open: DraftSpan = { startDay: day(2026, 7, 8), endDay: null };
    expect(pickDay(open, day(2026, 7, 8))).toEqual({ startDay: day(2026, 7, 8), endDay: day(2026, 7, 8) });
  });

  it('a tap on a complete span starts over instead of extending it', () => {
    const done: DraftSpan = { startDay: day(2026, 7, 8), endDay: day(2026, 7, 14) };
    expect(pickDay(done, day(2026, 7, 20))).toEqual({ startDay: day(2026, 7, 20), endDay: null });
  });
});

describe('v0_24_10 completedSpan', () => {
  it('refuses a half-picked draft, so Apply cannot commit one end', () => {
    expect(completedSpan(null)).toBeNull();
    expect(completedSpan({ startDay: day(2026, 7, 8), endDay: null })).toBeNull();
  });

  it('passes a finished one through', () => {
    expect(completedSpan({ startDay: day(2026, 7, 8), endDay: day(2026, 7, 14) })).toEqual({
      startDay: day(2026, 7, 8),
      endDay: day(2026, 7, 14),
    });
  });
});

describe('v0_24_10 dayState', () => {
  const draft: DraftSpan = { startDay: day(2026, 7, 8), endDay: day(2026, 7, 14) };

  it('marks the two ends and the days between them', () => {
    expect(dayState(draft, day(2026, 7, 8))).toBe('start');
    expect(dayState(draft, day(2026, 7, 14))).toBe('end');
    expect(dayState(draft, day(2026, 7, 11))).toBe('between');
  });

  it('marks nothing outside the span', () => {
    expect(dayState(draft, day(2026, 7, 7))).toBe('none');
    expect(dayState(draft, day(2026, 7, 15))).toBe('none');
    expect(dayState(null, day(2026, 7, 8))).toBe('none');
  });

  it('a half-picked draft marks only the day that is set', () => {
    const open: DraftSpan = { startDay: day(2026, 7, 8), endDay: null };
    expect(dayState(open, day(2026, 7, 8))).toBe('single');
    expect(dayState(open, day(2026, 7, 9))).toBe('none');
  });

  it('a one-day span is single, not a start with no end', () => {
    expect(dayState({ startDay: day(2026, 7, 8), endDay: day(2026, 7, 8) }, day(2026, 7, 8))).toBe('single');
  });
});

describe('v0_24_10 labels', () => {
  it('names each preset', () => {
    expect(filterLabel(ALL_FILTER, NOW)).toBe('All');
    expect(filterLabel({ kind: 'preset', preset: 'last30' }, NOW)).toBe('Last 30 days');
  });

  it('a span reads as two dates', () => {
    const span = { startDay: day(2026, 7, 8), endDay: day(2026, 7, 14) };
    expect(formatSpan(span, NOW)).toBe('Aug 8 – Aug 14');
  });

  it('a single-day span reads as one date, not a range of one', () => {
    expect(formatSpan({ startDay: day(2026, 7, 8), endDay: day(2026, 7, 8) }, NOW)).toBe('Aug 8');
  });

  it('a span in another year carries the year, so it cannot be misread as recent', () => {
    const span = { startDay: day(2024, 2, 3), endDay: day(2024, 2, 9) };
    expect(formatSpan(span, NOW)).toBe('Mar 3, 2024 – Mar 9, 2024');
  });
});

describe('v0_24_10 isFiltered', () => {
  it('is false only for all — that is what decides whether a chip shows', () => {
    expect(isFiltered(ALL_FILTER)).toBe(false);
    expect(isFiltered({ kind: 'preset', preset: 'today' })).toBe(true);
    expect(isFiltered({ kind: 'span', span: { startDay: 1, endDay: 2 } })).toBe(true);
  });
});

describe('v0_31_1 Timeline pages', () => {
  it('v0_31_1 a full page asks for the next one from its oldest row', () => {
    // The 2026-09-29 phone: "This month" held 100+ Objects and stopped at the 100th.
    const page = Array.from({ length: 100 }, (_, i) => ({ createdAt: 1_000_000 - i }));
    expect(nextTimelineCursor(page, 100)).toBe(1_000_000 - 99);
  });

  it('v0_31_1 a short page is the end of the range', () => {
    expect(nextTimelineCursor([{ createdAt: 5 }], 100)).toBeUndefined();
    expect(nextTimelineCursor([], 100)).toBeUndefined();
  });
});