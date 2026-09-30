import {
  isAtEnd,
  KEPT_POSITIONS_MAX,
  keepPosition,
  mayWarm,
  positionToKeep,
  resumeFrom,
  tapAction,
} from './memo-playback';

describe('v0_31_9 a paused memo keeps its place, and only a few do', () => {
  it('v0_31_9 going back to a memo resumes where it was left', () => {
    // The user's case: memo 1 halfway, play memo 2, back to memo 1 → from the middle.
    const kept = new Map<string, number>();
    keepPosition(kept, 'memo1', positionToKeep(12.4, 30, false));
    expect(resumeFrom(kept.get('memo1'), 30)).toBe(12.4);
  });

  it('v0_31_9 at most three paused memos are remembered, the oldest goes first', () => {
    const kept = new Map<string, number>();
    for (const id of ['a', 'b', 'c', 'd', 'e']) keepPosition(kept, id, 5);
    expect(kept.size).toBe(KEPT_POSITIONS_MAX);
    expect([...kept.keys()]).toEqual(['c', 'd', 'e']);
    expect(KEPT_POSITIONS_MAX).toBeLessThanOrEqual(3);
  });

  it('v0_31_9 leaving a memo again makes it the most recent, not a duplicate', () => {
    const kept = new Map<string, number>();
    keepPosition(kept, 'a', 5);
    keepPosition(kept, 'b', 6);
    keepPosition(kept, 'a', 7);
    keepPosition(kept, 'c', 8);
    keepPosition(kept, 'd', 9);
    expect([...kept.entries()]).toEqual([['a', 7], ['c', 8], ['d', 9]]);
  });

  it('v0_31_9 the start and the end are not worth keeping', () => {
    expect(positionToKeep(0.2, 30, false)).toBeNull();
    expect(positionToKeep(29.9, 30, false)).toBeNull(); // next Play replays
    expect(positionToKeep(15, 30, true)).toBeNull(); // it finished
    expect(positionToKeep(Number.NaN, 30, false)).toBeNull();
    const kept = new Map([['a', 5]]);
    keepPosition(kept, 'a', null);
    expect(kept.has('a')).toBe(false);
    expect(resumeFrom(undefined, 30)).toBe(0);
  });
});

describe('v0_31_9 what a tap on Play does', () => {
  const base = { loaded: true, playing: false, finished: false, currentTime: 4, durationS: 30 };

  it('v0_31_9 pause, play, replay or switch', () => {
    expect(tapAction({ ...base, playing: true })).toBe('pause');
    expect(tapAction(base)).toBe('play');
    expect(tapAction({ ...base, finished: true })).toBe('replay');
    expect(tapAction({ ...base, currentTime: 29.95 })).toBe('replay');
    expect(tapAction({ ...base, loaded: false, playing: true })).toBe('switch');
    expect(isAtEnd(10, null)).toBe(false);
  });

  it('v0_31_9 a finger on Play never cuts off a memo that is playing', () => {
    // onPressIn also fires at the start of a scroll gesture.
    expect(mayWarm({ playing: true, alreadyLoaded: false })).toBe(false);
    expect(mayWarm({ playing: false, alreadyLoaded: true })).toBe(false);
    expect(mayWarm({ playing: false, alreadyLoaded: false })).toBe(true);
  });
});
