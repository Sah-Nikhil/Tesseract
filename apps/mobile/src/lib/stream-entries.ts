import type { ObjectType } from '@tesseract/shared';

// v0.20.1, ADR-0027: the Capture Stream renders two kinds of thing now — a live
// Object, and a Deletion Marker standing where a deleted one was. They arrive from
// three separate queries (live captures, trashed captures, purged captures) because
// each selects a different, deliberately minimal set of columns; this module is the
// pure seam that folds them back into one chronological list.
//
// Pure (no native imports, no db, no icons) for the same reason as
// stream-sections.ts and timeline-buckets.ts: the ordering rules are the part that
// can actually be wrong, and jest can only reach them if they live outside op-sqlite.

/** What survives of a deleted capture: enough to place a Marker and pick its icon,
 *  and nothing else. No title, no content — see ADR-0027 D3. */
export type DeletedCapture = {
  id: string;
  type: ObjectType;
  createdAt: number;
  /** `trashed` is restorable on the desktop (still inside the 15-day window,
   *  ADR-0014); `purged` is gone for good and the marker is all that is left. */
  state: 'trashed' | 'purged';
};

export type StreamEntry<T> =
  | { kind: 'live'; id: string; createdAt: number; object: T }
  | { kind: 'deleted'; id: string; createdAt: number; deleted: DeletedCapture };

/**
 * Merge the Stream's three sources into one newest-first list.
 *
 * Every input is already `created_at DESC` from SQLite, so this is a sort over
 * pre-sorted input rather than a real sort — but it is written as one anyway: the
 * inputs are independently `LIMIT`ed, and reasoning about a hand-rolled 3-way merge
 * under truncation is not worth the microseconds at n=200.
 *
 * Dedupe by id, purged winning over trashed winning over live. The states are
 * mutually exclusive in a consistent database (a purged Object has no `objects` row
 * left to be trashed or live), so a collision means a partially-applied sync — the
 * cursor gap in step 5, say, or a pull that landed between the two queries. Taking
 * the most-deleted state is the safe direction: it can briefly under-report a live
 * capture, never render content for something that has been deleted.
 */
export function mergeStreamEntries<T extends { id: string; createdAt: number }>(
  live: T[],
  deleted: DeletedCapture[],
  limit = 200,
): Array<StreamEntry<T>> {
  const entries: Array<StreamEntry<T>> = [];
  const claimed = new Set<string>();

  // Two passes so the precedence above holds regardless of what order the caller
  // concatenated its queries in: purged first, then trashed, then live.
  for (const d of deleted) {
    if (d.state !== 'purged' || claimed.has(d.id)) continue;
    claimed.add(d.id);
    entries.push({ kind: 'deleted', id: d.id, createdAt: d.createdAt, deleted: d });
  }
  for (const d of deleted) {
    if (claimed.has(d.id)) continue;
    claimed.add(d.id);
    entries.push({ kind: 'deleted', id: d.id, createdAt: d.createdAt, deleted: d });
  }
  for (const o of live) {
    if (claimed.has(o.id)) continue;
    claimed.add(o.id);
    entries.push({ kind: 'live', id: o.id, createdAt: o.createdAt, object: o });
  }

  // Newest first — what the inverted FlatList wants, and what sectionCaptureStream
  // assumes. Ties break on id so the order is stable across refetches (two captures
  // can share a millisecond; UUIDv7 ids are themselves time-ordered).
  entries.sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return entries.slice(0, limit);
}
