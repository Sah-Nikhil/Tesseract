// v0.35 round 8 (R6-3): the object pull's page loop, as plain JS so jest can run it
// against a fake server that pages the way ADR-0028 says the desktop does.
//
// The pull pages on the composite cursor `(watermark, id)` (ADR-0028 D4): within a run,
// each page after the first starts at the previous page's last watermark W *and* its
// last id, so a page can begin in the middle of a group of rows that share W. When a
// row on such a page is skipped (a note a restore holds, a page older than a restore, a
// Collection or tag the phone lacks), the run records where to fetch again next time.
// That point used to be W itself. But the next run begins with no id (D5: the id is
// never persisted), and `since` without an id is strictly exclusive (D4), so every row
// at W, the skipped one included, was left out for good.
//
// `repairPointFor` returns a watermark strictly below W when the page began inside a
// tie (W − 1: watermarks are integer milliseconds), so the next run's exclusive bound
// takes in every row at W again. Re-pulling the rest of that group is harmless (D3:
// "re-pulling a row costs nothing; skipping one is the bug"). Only a watermark is kept,
// as D5 requires.

import { laterRepullFrom } from './pull-cursor';

/** One page of `GET /objects` (`ObjectsPage`), reduced to what the loop reads. */
export interface PullPageOf<T> {
  objects: T[];
  serverTime: number;
  nextCursor: number | null;
  nextCursorId?: string | null;
}

/**
 * The watermark to fetch again from so that the page starting at `(pageSince,
 * pageSinceId)` comes back whole when the next run starts with no id (exclusive).
 */
export function repairPointFor(pageSince: number, pageSinceId: string): number {
  return pageSinceId ? pageSince - 1 : pageSince;
}

export interface PullLoopOptions<T> {
  /** Where this run starts (`pullStart(cursor, repullFrom)`), with no id. */
  since: number;
  fetchPage: (since: number, sinceId: string) => Promise<PullPageOf<T>>;
  /** Store one row; true when its page must be fetched again next run. */
  store: (row: T) => Promise<boolean>;
  onPage?: (pageNo: number) => void;
  onRow?: (pulled: number, pageNo: number) => void;
}

export interface PullLoopResult {
  /** The last page's `serverTime`, or null when no page came back. */
  serverTime: number | null;
  /** Where the next run must start again, or null when nothing was skipped. */
  repullFrom: number | null;
  pulled: number;
}

export async function pullAllPages<T>(opts: PullLoopOptions<T>): Promise<PullLoopResult> {
  let since = opts.since;
  let sinceId = '';
  let repullFrom: number | null = null;
  let serverTime: number | null = null;
  let pulled = 0;
  for (let pageNo = 1; ; pageNo++) {
    opts.onPage?.(pageNo);
    const pageSince = since;
    const pageSinceId = sinceId;
    const page = await opts.fetchPage(since, sinceId);
    for (const row of page.objects) {
      if (await opts.store(row)) repullFrom = laterRepullFrom(repullFrom, repairPointFor(pageSince, pageSinceId));
      pulled += 1;
      opts.onRow?.(pulled, pageNo);
    }
    serverTime = page.serverTime;
    if (page.nextCursor == null) break;
    since = page.nextCursor;
    sinceId = page.nextCursorId ?? '';
  }
  return { serverTime, repullFrom, pulled };
}
