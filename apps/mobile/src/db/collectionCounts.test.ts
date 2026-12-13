// No array destructuring and no spread anywhere in this file: bun's flattened
// node_modules doesn't hoist `@babel/runtime` into apps/mobile, so a helper emitted
// for either construct fails the WHOLE suite at import (apps/mobile/CLAUDE.md).

import { coverGlyphs, coverSummary, groupTypeCounts, type TypeCountRow } from './collectionCounts';

const rows: TypeCountRow[] = [
  { cid: 'coll-a', type: 'note', n: 2 },
  { cid: 'coll-a', type: 'image', n: 5 },
  { cid: '', type: 'bookmark', n: 3 },
  { cid: 'coll-b', type: 'task', n: 1 },
];

describe('v0_24_8 groupTypeCounts', () => {
  it('v0_24_8 buckets rows by collection id', () => {
    const out = groupTypeCounts(rows);
    expect(Object.keys(out).sort()).toEqual(['', 'coll-a', 'coll-b']);
    expect(out['coll-b']).toEqual([{ type: 'task', count: 1 }]);
  });

  it("v0_24_8 puts unfiled rows in the '' bucket", () => {
    // `COALESCE(primary_collection_id, '')` — the same sentinel the Browse screen's
    // synthetic Unfiled collection carries. A real id is a UUIDv7, so no collision.
    const out = groupTypeCounts(rows);
    expect(out['']).toEqual([{ type: 'bookmark', count: 3 }]);
  });

  it('v0_24_8 sorts count desc then type asc, matching the desktop ORDER BY', () => {
    // Pinned against `list_collections_with_counts_core`'s
    // `ORDER BY COUNT(*) DESC, o.type`. Nothing in the build ties the two together,
    // so this test is the contract: same folder, same three chips, both apps.
    const tied: TypeCountRow[] = [
      { cid: 'c', type: 'task', n: 4 },
      { cid: 'c', type: 'note', n: 9 },
      { cid: 'c', type: 'bookmark', n: 4 },
    ];
    expect(groupTypeCounts(tied)['c']).toEqual([
      { type: 'note', count: 9 },
      { type: 'bookmark', count: 4 },
      { type: 'task', count: 4 },
    ]);
  });

  it('v0_24_8 returns no bucket for a collection with no rows', () => {
    // The caller defaults a missing bucket to `[]` — an empty Collection has no rows
    // in the histogram at all, so it must not read as `undefined` on the tile.
    const out = groupTypeCounts(rows);
    expect(out['coll-empty']).toBeUndefined();
    expect(out['coll-empty'] ?? []).toEqual([]);
  });

  it('v0_24_8 groups an empty histogram to an empty record', () => {
    expect(groupTypeCounts([])).toEqual({});
  });
});

describe('v0_24_8 coverGlyphs', () => {
  const five = [
    { type: 'note', count: 9 },
    { type: 'image', count: 5 },
    { type: 'task', count: 4 },
    { type: 'bookmark', count: 2 },
    { type: 'pdf', count: 1 },
  ] as const;

  it('v0_24_8 keeps the first three and counts the kinds left over', () => {
    const out = coverGlyphs(five.slice(), 3);
    expect(out.glyphs.length).toBe(3);
    expect(out.glyphs[2]).toEqual({ type: 'task', count: 4 });
    // `rest` counts TYPES that did not fit, never their objects: `+2`, not `+3`.
    expect(out.rest).toBe(2);
  });

  it('v0_24_8 has no overflow at exactly the limit', () => {
    expect(coverGlyphs(five.slice(0, 3), 3).rest).toBe(0);
  });

  it('v0_24_8 never reports negative overflow for a short list', () => {
    const out = coverGlyphs(five.slice(0, 1), 3);
    expect(out.glyphs.length).toBe(1);
    expect(out.rest).toBe(0);
  });

  it('v0_24_8 handles an empty collection', () => {
    const out = coverGlyphs([], 3);
    expect(out.glyphs).toEqual([]);
    expect(out.rest).toBe(0);
  });
});

describe('v0_35 coverSummary', () => {
  const note = { type: 'note' as const, count: 2 };
  const pdf = { type: 'pdf' as const, count: 1 };
  const image = { type: 'image' as const, count: 4 };
  const task = { type: 'task' as const, count: 1 };

  it('v0_35 names up to two types, with a plural only above one', () => {
    expect(coverSummary([note, pdf])).toBe('2 Notes · 1 PDF');
  });

  it('v0_35 counts the types it left out', () => {
    expect(coverSummary([image, note, pdf, task])).toBe('4 Images · 2 Notes · 2 more');
  });

  it('v0_35 says when a folder is empty', () => {
    expect(coverSummary([])).toBe('Empty');
  });
});
