import {
  moveToBottom,
  moveToIndex,
  moveToTop,
  orderKey,
  PRIORITY_GAP,
  sortQueue,
  withPriorities,
  type QueueOrderItem,
} from './queue-reorder';

function item(id: string, createdAt: number, priority: number | null = null): QueueOrderItem {
  return { id, createdAt, priority };
}

/** The order a list is actually worked in, as ids — what every assertion below is
 *  really about. */
function order(items: QueueOrderItem[]): string[] {
  return sortQueue(items).map((i) => i.id);
}

/** Apply the writes a move produced, then read the resulting order back. This is
 *  the only honest way to test a reorder: a write list that "looks right" and does
 *  not reproduce the requested order is exactly the bug. */
function afterMove(items: QueueOrderItem[], id: string, toIndex: number): string[] {
  return order(withPriorities(items, moveToIndex(items, id, toIndex)));
}

describe('v0_26 sortQueue', () => {
  it('v0_26 falls back to capture order when nothing is pinned', () => {
    // D3: NULL priority everywhere must sort exactly as today's `created_at ASC`,
    // or the queue screen becomes a second source of truth about an order the
    // Capture Stream already shows.
    const items = [item('c', 300), item('a', 100), item('b', 200)];
    expect(order(items)).toEqual(['a', 'b', 'c']);
  });

  it('v0_26 lets a pinned row sort among unpinned ones, not ahead of them', () => {
    // The reason priority is in the same units as createdAt. A scheme that put
    // pinned rows in a block ahead of unpinned ones could not express "send the
    // 28-minute memo to the bottom", which is the move the queue exists for.
    const items = [item('a', 100), item('long', 200, 10_000), item('c', 300)];
    expect(order(items)).toEqual(['a', 'c', 'long']);
  });

  it('v0_26 breaks ties totally, so same-millisecond captures cannot swap', () => {
    // Three of the four memos in the report that prompted this phase were recorded
    // inside one 65-second window. Two rows sharing a key must have one fixed
    // order, or the list reshuffles itself between renders.
    const items = [item('b', 100), item('a', 100)];
    expect(order(items)).toEqual(['a', 'b']);
    expect(order(items.slice().reverse())).toEqual(['a', 'b']);
  });

  it('v0_26 does not mutate its input', () => {
    const items = [item('c', 300), item('a', 100)];
    sortQueue(items);
    expect(items.map((i) => i.id)).toEqual(['c', 'a']);
  });

  it('v0_26 orderKey prefers a pinned priority over capture time', () => {
    expect(orderKey(item('a', 100))).toBe(100);
    expect(orderKey(item('a', 100, 5))).toBe(5);
  });
});

describe('v0_26 moveToIndex', () => {
  const four = [item('a', 1000), item('b', 2000), item('c', 3000), item('d', 4000)];

  it('v0_26 sends a row to the bottom — exit criterion 5 s actual move', () => {
    expect(afterMove(four, 'a', 3)).toEqual(['b', 'c', 'd', 'a']);
  });

  it('v0_26 brings a row to the top', () => {
    expect(afterMove(four, 'd', 0)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('v0_26 drops a row between two others', () => {
    expect(afterMove(four, 'a', 2)).toEqual(['b', 'c', 'a', 'd']);
    expect(afterMove(four, 'd', 1)).toEqual(['a', 'd', 'b', 'c']);
  });

  it('v0_26 writes exactly one row when there is room between the neighbours', () => {
    // The cheap path, and the common one: a single UPDATE, no renumbering of rows
    // the user did not touch.
    expect(moveToIndex(four, 'a', 2)).toHaveLength(1);
    expect(moveToIndex(four, 'd', 0)).toHaveLength(1);
  });

  it('v0_26 writes nothing for a no-op, an unknown id, or a single-row queue', () => {
    expect(moveToIndex(four, 'b', 1)).toEqual([]);
    expect(moveToIndex(four, 'nope', 0)).toEqual([]);
    expect(moveToIndex([item('only', 1)], 'only', 0)).toEqual([]);
  });

  it('v0_26 clamps an out-of-range index instead of losing the row', () => {
    expect(afterMove(four, 'a', 99)).toEqual(['b', 'c', 'd', 'a']);
    expect(afterMove(four, 'd', -5)).toEqual(['d', 'a', 'b', 'c']);
  });

  it('v0_26 respaces when adjacent keys leave no integer between them', () => {
    // Captures a millisecond apart. The midpoint of 1000 and 1001 floors onto 1000,
    // which would put the moved row ON its predecessor and let the id tie-break —
    // not the drag — decide the order. This is the case the `hi - lo > 1` guard
    // exists for, and it is reachable: UUIDv7 rows recorded back to back are
    // milliseconds apart by construction.
    const tight = [item('a', 1000), item('b', 1001), item('z', 9000)];
    const writes = moveToIndex(tight, 'z', 1);
    expect(writes.length).toBeGreaterThan(1);
    expect(order(withPriorities(tight, writes))).toEqual(['a', 'z', 'b']);
  });

  it('v0_26 respacing leaves strictly increasing keys, so the next move has room', () => {
    const tight = [item('a', 1000), item('b', 1001), item('z', 9000)];
    const once = withPriorities(tight, moveToIndex(tight, 'z', 1));
    const keys = sortQueue(once).map(orderKey);
    for (let i = 1; i < keys.length; i++) {
      expect(keys[i] - keys[i - 1]).toBeGreaterThanOrEqual(PRIORITY_GAP);
    }
    // And a second move still lands where it was asked to.
    expect(order(withPriorities(once, moveToIndex(once, 'a', 2)))).toEqual(['z', 'b', 'a']);
  });

  it('v0_26 a move survives a reload — the writes are the whole state', () => {
    // Exit criterion 5's "force-quit, relaunch, the order holds". Re-reading rows
    // from storage is modelled here as building fresh objects from the persisted
    // priorities, with nothing carried over in memory.
    const writes = moveToIndex(four, 'a', 3);
    const reloaded = four.map((i) => {
      const w = writes.find((x) => x.id === i.id);
      return item(i.id, i.createdAt, w ? w.priority : i.priority);
    });
    expect(order(reloaded)).toEqual(['b', 'c', 'd', 'a']);
  });
});

describe('v0_26 moveToTop / moveToBottom', () => {
  const four = [item('a', 1000), item('b', 2000), item('c', 3000), item('d', 4000)];

  it('v0_26 give the row menu a non-gesture path to the same two ends', () => {
    expect(order(withPriorities(four, moveToTop(four, 'c')))).toEqual(['c', 'a', 'b', 'd']);
    expect(order(withPriorities(four, moveToBottom(four, 'a')))).toEqual(['b', 'c', 'd', 'a']);
  });
});
