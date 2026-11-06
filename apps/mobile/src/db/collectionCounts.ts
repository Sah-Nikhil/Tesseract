// v0.24.8 — the arithmetic behind a folder tile's type chips.
//
// Split out of `db/queries.ts` for the same reason `searchQuery.ts` and `moldParse.ts`
// were: that file imports `@op-engineering/op-sqlite`, which is JSI-native and
// unreachable from jest, so anything living inside it is untestable by construction.
// What can actually be *wrong* here is the bucketing and the sort order — the two
// things that make the phone's chips agree with the laptop's — so they live where the
// suite can reach them.

import { typeCountLabel } from '@/lib/object-display';
import type { ObjectType, TypeCount } from '@tesseract/shared';

/** One row of the histogram query. `cid` is `COALESCE(primary_collection_id, '')`,
 *  so the empty string is the **Unfiled** bucket — the same sentinel the Browse
 *  screen already uses for its synthetic Unfiled collection. A real Collection id is
 *  a UUIDv7 and can never collide with it. */
export interface TypeCountRow {
  cid: string;
  type: ObjectType;
  n: number;
}

/**
 * Bucket the histogram by Collection, ordered **count desc, then type asc**.
 *
 * That ordering is not a preference: it is the desktop's
 * `list_collections_with_counts_core` (`commands/canvas.rs`), whose SQL ends
 * `GROUP BY o.type ORDER BY COUNT(*) DESC, o.type`. The two apps compute this
 * histogram with completely different code — Rust over the Vault DB, this over the
 * phone's replica — and nothing in the build ties them together, so a folder showing
 * three different chips on the laptop and the phone would look like a sync bug and be
 * a sort bug. The test pins the order for exactly that reason.
 *
 * SQLite is asked for no ordering at all; sorting here keeps the contract in one place
 * and lets the test see it.
 */
export function groupTypeCounts(rows: TypeCountRow[]): Record<string, TypeCount[]> {
  const out: Record<string, TypeCount[]> = {};
  for (const row of rows) {
    const bucket = out[row.cid];
    const entry: TypeCount = { type: row.type, count: row.n };
    if (bucket) bucket.push(entry);
    else out[row.cid] = [entry];
  }
  for (const cid of Object.keys(out)) {
    out[cid]?.sort((a, b) => (b.count - a.count) || (a.type < b.type ? -1 : a.type > b.type ? 1 : 0));
  }
  return out;
}

/** The desktop's `MAX_GLYPHS` (`components/CollectionCard.tsx`), as arithmetic rather
 *  than JSX: the first `max` chips, plus how many kinds did not fit. `rest` is a count
 *  of *types* left over, never of Objects — it renders as `+2`, meaning "two more kinds
 *  of thing in here", which is why it must not be a sum of their counts. */
export function coverGlyphs(
  counts: TypeCount[],
  max = 3,
): { glyphs: TypeCount[]; rest: number } {
  return { glyphs: counts.slice(0, max), rest: Math.max(0, counts.length - max) };
}

/** What a tile prints under its name: "2 Notes · 1 PDF · 3 more", the same words as the
 *  desktop's `CollectionCard`. `rest` counts types, not Objects, as `coverGlyphs` does. */
export function coverSummary(counts: TypeCount[], max = 2): string {
  if (counts.length === 0) return 'Empty';
  const cover = coverGlyphs(counts, max);
  const parts = cover.glyphs.map((t) => typeCountLabel(t.type, t.count));
  if (cover.rest > 0) parts.push(`${cover.rest} more`);
  return parts.join(' · ');
}
