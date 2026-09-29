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
