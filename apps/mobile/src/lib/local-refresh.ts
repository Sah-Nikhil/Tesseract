/**
 * v0.31.17: when the lists read from the phone's own database are read again.
 *
 * React Query fetches a list once, when its screen mounts, and tab screens stay mounted.
 * Its other refetch triggers (window focus, reconnect) are browser events React Native
 * never sends, and nothing invalidated these lists after a sync pulled rows or a capture
 * landed. So Timeline, Notes and Browse showed what the database held when each tab was
 * first opened, until the app was killed (2026-10-02 phone run: Timeline "Today 40" for
 * hours, a relaunch "Today 47"). The Stream never had this: it polls every 4 s.
 *
 * Two moments refresh them now: a sync run ending (`onRunEnd`, whatever it pulled), and a
 * tab coming into focus (a capture on the Stream, then a switch to Timeline).
 */

/** The query keys of every list read from the local database that does not poll.
 *  Prefixes: `['timeline']` covers every filter's key, `['collectionMembers']` every
 *  folder. Search is the keyword half only; a semantic search asks the desktop, and
 *  re-sending it after every sync would cost a model call each time. */
export const LOCAL_LIST_QUERY_KEYS: readonly (readonly string[])[] = [
  ['timeline'],
  ['notes'],
  // v0.45.1: Home's day, every day, the dots of its month and its grid, and the profile page's counts.
  ['day'],
  ['capturedDays'],
  ['countByType'],
  ['collections'],
  ['unfiledCount'],
  ['unfiledTypeCounts'],
  ['tags'],
  ['collectionMembers'],
  // v0.31.30: an open Tag's Objects in Browse, every Tag.
  ['tagMembers'],
  ['search', 'keyword'],
  // v0.37.1 round 7 (review S5): Settings' learned spellings, which a sync can change (a spelling
  // or a delete made on the desktop).
  ['learned-spellings'],
];

/**
 * A listener for `subscribeSyncActivity` that calls `onEnd` once each time a run
 * finishes. The activity event fires both when a run starts and when it ends, so the
 * listener keeps the last state it saw and acts only on busy → idle.
 */
export function onRunEnd(isBusy: () => boolean, onEnd: () => void): () => void {
  let wasBusy = isBusy();
  return () => {
    const busy = isBusy();
    if (wasBusy && !busy) onEnd();
    wasBusy = busy;
  };
}
