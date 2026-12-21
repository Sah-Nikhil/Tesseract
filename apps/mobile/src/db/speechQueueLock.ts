// v0.37 (review of 2026-12-10, B3): one lock between "a memo enters the speech queue again" and
// "the previous speech model's file is deleted".
//
// The deletion reads the queue and, if no memo that would run needs a language only the old model
// covers, unlinks its file. A manual retry (`retryPipelineStage`, `retryAllStuckPipeline`) can put
// such a memo back between that read and the unlink. Both take this lock, so the retry lands
// either before the read (and the deletion sees it and keeps the file) or after the unlink (and
// the memo follows `memoCoverage` like any memo no model covers). Held for one statement on the
// retry side and for one read plus a synchronous unlink on the deletion side.
//
// Pure, no native imports: jest drives it directly.

export interface SerialLock {
  run<T>(work: () => Promise<T>): Promise<T>;
}

/** First come, first served; a failed holder releases the lock like a successful one. */
export function createSerialLock(): SerialLock {
  let tail: Promise<void> = Promise.resolve();
  return {
    run<T>(work: () => Promise<T>): Promise<T> {
      const result = tail.then(() => work());
      tail = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}

export const speechQueueLock: SerialLock = createSerialLock();
