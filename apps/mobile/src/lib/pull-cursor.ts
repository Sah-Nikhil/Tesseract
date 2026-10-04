/**
 * v0.31.1: where an object pull starts, and what it leaves for the next one.
 *
 * A pulled row whose Collection (or a tag) the phone doesn't have yet is stored
 * without that link, because the foreign key would otherwise abort the sync. The pull
 * only ever re-sends rows past its cursor, so that link used to be lost for good: a
 * freshly paired phone's folders held only what the desktop had touched since the
 * pairing. Now the pull remembers where the page that dropped a link began, and the
 * next run starts there again, when the vocabulary has landed.
 *
 * The saved cursor still moves forward every run, so this can never wedge the pull;
 * a link that stays unresolvable costs a re-pull of the pages after it, no more.
 */

/** The watermark this run's object pull starts from. */
export function pullStart(cursor: number, repullFrom: number | null): number {
  return repullFrom === null ? cursor : Math.min(cursor, repullFrom)
}

/** The earliest page start in this run that dropped a link, or null if none did. */
export function laterRepullFrom(current: number | null, pageSince: number): number {
  return current === null ? pageSince : Math.min(current, pageSince)
}

/** The two durable watermarks a finished pull leaves behind. */
export interface PullPoint {
  /** `serverTime` from the last page — never a locally computed clock. */
  cursor: number
  /** Where the next pull must start again, or null if this run dropped no link. */
  repullFrom: number | null
}

/** The writes `commitPullPoint` performs, each one its own statement. */
export interface PullPointWriter {
  repullFrom(value: number | null): Promise<void>
  cursor(value: number): Promise<void>
}

/**
 * v0.31.19: the repair point is written **before** the cursor, and the order is
 * load-bearing.
 *
 * They are two statements, so the phone can die between them — Android kills a headless
 * drain or a backgrounded app at any line. Dying after the cursor had advanced but before
 * the repair point was stored loses the dropped Collection and tag links for good: the
 * cursor sits past the pages that dropped them, `repullFrom` still holds whatever the
 * previous run left (often nothing), and no later pull ever asks for those rows again.
 *
 * In this order the same death leaves a repair point with an un-advanced cursor, and the
 * next run re-pulls a superset of what it would have pulled anyway. Both orders cost the
 * same on a run that finishes; only one of them is safe on a run that doesn't.
 */
export async function commitPullPoint(point: PullPoint, write: PullPointWriter): Promise<void> {
  await write.repullFrom(point.repullFrom)
  await write.cursor(point.cursor)
}
