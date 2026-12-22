// v0.37.1 fix round 1 (S6): one queue for every re-derive of the phone's Hindi transcripts — the
// sync's pass and the setting change's pass. Run separately, a sync pass that planned in Latin
// could write after the Devanagari pass had finished, leaving memos in the old script with
// nothing left to correct them. Queued, the newer pass always runs after the older one ends, and
// the older one stops writing once its script is no longer current (`rederiveTranscripts`).
// Pure, so jest reaches it.

export interface SerialQueue {
  run<T>(task: () => Promise<T>): Promise<T>;
}

export function createSerialQueue(): SerialQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const next = tail.then(task, task);
      tail = next.catch(() => undefined);
      return next;
    },
  };
}

/** The app's one re-derive queue. */
export const rederiveQueue = createSerialQueue();
