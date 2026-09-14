// v0.26 (ADR-0041): the order the transcription queue will actually be worked, and
// the arithmetic of dragging a row to a new place in it.
//
// No native imports, deliberately — `db/queries.ts` cannot be reached from jest
// (op-sqlite is JSI-native) and the screen cannot either (gesture-handler,
// reanimated). This is the same split as `moldParse.ts` out of `molding.ts` and
// `db/searchQuery.ts` out of `db/queries.ts`, and it is the only part of the
// reorder feature the suite can settle.
//
// **The ordering rule is one expression, and `queries.ts` must spell the same one:**
//
//     ORDER BY COALESCE(pipeline_priority, created_at) ASC, created_at ASC
//
// That is what makes D3 true without a backfill. `pipeline_priority` is NULL for
// every existing row, so the key is `created_at` and the order is precisely today's
// oldest-first — the Capture Stream's own order, which is the whole reason
// shortest-first was declined. A dragged row pins a number **in the same units**
// (epoch milliseconds), so it can land anywhere in that sequence, including after
// rows that have no priority at all. A scheme where pinned rows sorted as a block
// could not express "put this 28-minute memo at the bottom", which is the one move
// the user actually asked for.

/** The subset of a queue row this module needs. The screen passes more. */
export interface QueueOrderItem {
  id: string;
  /** Capture time, epoch ms. The default sort key. */
  createdAt: number;
  /** A pinned position, epoch ms in the same space as `createdAt`. NULL means
   *  "wherever capture order puts me". */
  priority: number | null;
}

/** One row of `setPipelinePriority` work. */
export interface PriorityWrite {
  id: string;
  priority: number;
}

/** Spacing used when a new key is pinned at either end, and when a run has to be
 *  respaced. One second in key units — large enough that a later midpoint has room,
 *  small enough that it cannot reorder anything by accident. */
export const PRIORITY_GAP = 1000;

export function orderKey(item: QueueOrderItem): number {
  return item.priority ?? item.createdAt;
}

/** The order the queue will be worked. Ties break on `createdAt` and then `id`, so
 *  the sort is total: two rows captured in the same millisecond (three of the four
 *  memos in the report that prompted this phase were recorded inside 65 seconds)
 *  must not swap places between two renders. */
export function sortQueue(items: QueueOrderItem[]): QueueOrderItem[] {
  return items.slice().sort((a, b) => {
    const byKey = orderKey(a) - orderKey(b);
    if (byKey !== 0) return byKey;
    const byCreated = a.createdAt - b.createdAt;
    if (byCreated !== 0) return byCreated;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Apply writes to a list, for an optimistic re-render (and for tests to check that
 *  the writes actually produce the order that was asked for). */
export function withPriorities(items: QueueOrderItem[], writes: PriorityWrite[]): QueueOrderItem[] {
  const byId = new Map(writes.map((w) => [w.id, w.priority]));
  return items.map((item) => {
    const pinned = byId.get(item.id);
    return pinned === undefined ? item : { ...item, priority: pinned };
  });
}

/**
 * The writes that move `id` to `toIndex` in the worked order.
 *
 * Normally exactly one write: the moved row takes a key between its new
 * neighbours. When there is no integer left between them — adjacent captures a
 * millisecond apart, which this phase's own bug report produced three of — the run
 * is respaced instead and several writes come back. Returning writes rather than a
 * new list is what keeps the screen honest: the order it draws is the order that
 * was persisted, not an in-memory arrangement that a relaunch would discard.
 */
export function moveToIndex(
  items: QueueOrderItem[],
  id: string,
  toIndex: number,
): PriorityWrite[] {
  const sorted = sortQueue(items);
  const from = sorted.findIndex((i) => i.id === id);
  if (from === -1) return [];

  const to = Math.max(0, Math.min(sorted.length - 1, Math.trunc(toIndex)));
  if (to === from) return [];

  const moved = sorted[from];
  const rest = sorted.slice(0, from).concat(sorted.slice(from + 1));
  const next = rest.slice(0, to).concat([moved], rest.slice(to));

  const before = next[to - 1];
  const after = next[to + 1];

  if (!before && !after) return [];
  if (!before) return [{ id, priority: orderKey(after) - PRIORITY_GAP }];
  if (!after) return [{ id, priority: orderKey(before) + PRIORITY_GAP }];

  const lo = orderKey(before);
  const hi = orderKey(after);
  // `> 1`, not `> 0`: with a gap of exactly 1 the midpoint floors onto `lo` and the
  // row lands ON its predecessor, where the id tie-break — not the user's drag —
  // decides which comes first.
  if (hi - lo > 1) return [{ id, priority: Math.floor((lo + hi) / 2) }];

  return respace(next);
}

/** Convenience for the row menu's non-gesture path (D: "ship a Move to top row
 *  action alongside the drag"). Reordering must not require a gesture to land. */
export function moveToTop(items: QueueOrderItem[], id: string): PriorityWrite[] {
  return moveToIndex(items, id, 0);
}

export function moveToBottom(items: QueueOrderItem[], id: string): PriorityWrite[] {
  return moveToIndex(items, id, items.length - 1);
}

/** Pin every row in `ordered` to explicit, evenly spaced keys. Used only when a
 *  midpoint has nowhere to go; it writes a priority onto rows that had none, which
 *  is a real cost (they stop tracking capture order) and is why it is the fallback
 *  rather than the mechanism. */
function respace(ordered: QueueOrderItem[]): PriorityWrite[] {
  const base = ordered.length > 0 ? orderKey(ordered[0]) : 0;
  return ordered.map((item, i) => ({ id: item.id, priority: base + i * PRIORITY_GAP }));
}
