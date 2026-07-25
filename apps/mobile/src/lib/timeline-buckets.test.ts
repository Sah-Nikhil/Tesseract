import type { TesseractObject } from '@tesseract/shared';
import { bucketTimeline } from './timeline-buckets';

function obj(id: string, createdAt: number): TesseractObject {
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

describe('v0_11 bucketTimeline', () => {
  // Fixed "now": 2026-07-15 12:00:00 local time — a Wednesday, mid-year, so
  // "this year" and "a prior year" are unambiguous regardless of when this runs.
  const NOW = new Date(2026, 6, 15, 12, 0, 0).getTime();

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('buckets today, yesterday, this week, a month this year, and a prior year separately', () => {
    const today = obj('today', new Date(2026, 6, 15, 9, 0, 0).getTime());
    const yesterday = obj('yesterday', new Date(2026, 6, 14, 23, 0, 0).getTime());
    const thisWeek = obj('this-week', new Date(2026, 6, 11, 8, 0, 0).getTime());
    const inMay = obj('in-may', new Date(2026, 4, 3, 8, 0, 0).getTime());
    const lastYear = obj('last-year', new Date(2024, 2, 3, 8, 0, 0).getTime());

    const sections = bucketTimeline([today, yesterday, thisWeek, inMay, lastYear]);

    expect(sections.map((s) => s.title)).toEqual(['Today', 'Yesterday', 'This Week', 'May', '2024']);
    expect(sections[0].data).toEqual([today]);
    expect(sections[4].data).toEqual([lastYear]);
  });

  it('a moment just after local midnight lands in Today, not Yesterday', () => {
    const justAfterMidnight = obj('midnight', new Date(2026, 6, 15, 0, 1, 0).getTime());
    const sections = bucketTimeline([justAfterMidnight]);
    expect(sections).toEqual([{ title: 'Today', data: [justAfterMidnight] }]);
  });

  it('returns no sections for an empty list', () => {
    expect(bucketTimeline([])).toEqual([]);
  });

  it('groups multiple objects from the same day into one Today section, in input order', () => {
    const first = obj('first', new Date(2026, 6, 15, 8, 0, 0).getTime());
    const second = obj('second', new Date(2026, 6, 15, 10, 0, 0).getTime());
    const sections = bucketTimeline([second, first]); // caller already sorts DESC by created_at
    expect(sections).toEqual([{ title: 'Today', data: [second, first] }]);
  });
});
