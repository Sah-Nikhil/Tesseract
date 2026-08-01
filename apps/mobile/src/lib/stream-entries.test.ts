import { mergeStreamEntries, type DeletedCapture } from './stream-entries';

// No array destructuring and no spread anywhere in this file — `@babel/runtime` is
// not hoisted into apps/mobile/node_modules under bun's flattened layout, so any
// construct that emits a runtime helper fails the whole suite at import time
// (apps/mobile/CLAUDE.md). Plain index access and `.concat()` only.

type Live = { id: string; createdAt: number };

function live(id: string, createdAt: number): Live {
  return { id: id, createdAt: createdAt };
}

function trashed(id: string, createdAt: number): DeletedCapture {
  return { id: id, type: 'voice_memo', createdAt: createdAt, state: 'trashed' };
}

function purged(id: string, createdAt: number): DeletedCapture {
  return { id: id, type: 'note', createdAt: createdAt, state: 'purged' };
}

describe('v0_20_1 mergeStreamEntries', () => {
  it('v0_20_1 returns an empty list when there is nothing at all', () => {
    expect(mergeStreamEntries<Live>([], [])).toEqual([]);
  });

  it('v0_20_1 interleaves deletions into the live stream by capture time, newest first', () => {
    // The whole point of ADR-0027: the marker sits where the capture WAS, so it must
    // sort on the original created_at — not on when the desktop deleted it, and not
    // pinned to either end of the list.
    const rows = mergeStreamEntries<Live>(
      [live('c', 300), live('a', 100)],
      [trashed('b', 200)],
    );
    expect(rows.map((r) => r.id)).toEqual(['c', 'b', 'a']);
    expect(rows.map((r) => r.kind)).toEqual(['live', 'deleted', 'live']);
  });

  it('v0_20_1 carries both deletion states through, distinguishably', () => {
    const rows = mergeStreamEntries<Live>([], [trashed('t', 200), purged('p', 100)]);
    const first = rows[0];
    const second = rows[1];
    expect(first?.kind).toBe('deleted');
    expect(second?.kind).toBe('deleted');
    // The bubble renders "In Trash — restore on desktop" off this, and only this.
    expect(first?.kind === 'deleted' ? first.deleted.state : null).toBe('trashed');
    expect(second?.kind === 'deleted' ? second.deleted.state : null).toBe('purged');
    // And the icon comes off the type, which must survive the merge unchanged.
    expect(first?.kind === 'deleted' ? first.deleted.type : null).toBe('voice_memo');
  });

  it('v0_20_1 lets a deletion win over a live row with the same id', () => {
    // A partially-applied sync can briefly show an id in both sets (step 5 re-pulls
    // tombstones from the OLD cursor). Rendering the live bubble there would show
    // content for something already deleted; showing the marker cannot be wrong for
    // more than one refetch.
    const rows = mergeStreamEntries<Live>([live('x', 100)], [trashed('x', 100)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.kind).toBe('deleted');
  });

  it('v0_20_1 lets a purge win over a trash for the same id', () => {
    // Order-independent: the caller concatenates trashed-then-purged, so this must
    // not depend on which arm came first in the array.
    const trashFirst = mergeStreamEntries<Live>([], [trashed('x', 100), purged('x', 100)]);
    const purgeFirst = mergeStreamEntries<Live>([], [purged('x', 100), trashed('x', 100)]);
    const a = trashFirst[0];
    const b = purgeFirst[0];
    expect(trashFirst).toHaveLength(1);
    expect(purgeFirst).toHaveLength(1);
    expect(a?.kind === 'deleted' ? a.deleted.state : null).toBe('purged');
    expect(b?.kind === 'deleted' ? b.deleted.state : null).toBe('purged');
  });

  it('v0_20_1 truncates to the limit after merging, keeping the newest', () => {
    // Each source query is LIMITed independently, so the merged list can exceed the
    // limit; trimming has to happen after the sort or the oldest rows would win.
    const rows = mergeStreamEntries<Live>([live('a', 100), live('b', 400)], [trashed('c', 300)], 2);
    expect(rows.map((r) => r.id)).toEqual(['b', 'c']);
  });

  it('v0_20_1 orders equal timestamps deterministically', () => {
    // Two captures can land in the same millisecond; an unstable order would make
    // bubbles swap places on every 4s refetch.
    const once = mergeStreamEntries<Live>([live('b', 100), live('a', 100)], []);
    const twice = mergeStreamEntries<Live>([live('a', 100), live('b', 100)], []);
    expect(once.map((r) => r.id)).toEqual(['a', 'b']);
    expect(twice.map((r) => r.id)).toEqual(['a', 'b']);
  });
});
