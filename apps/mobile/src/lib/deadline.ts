// v0.31: wait for a promise, but not past a deadline. Pure, so jest reaches it.
//
// The share task needs this because Android freezes a background process about 9 s after
// its Activity has gone (measured 2026-09-28: `freezing <pid>` 9 s into a headless task
// whose sync was still trying Tailscale, the LAN and mDNS against a desktop that was off).
// A frozen process runs nothing, so a task that waits for the sync to finish holds its
// service and wake lock until something unfreezes the app. It has to stop waiting first.

/** Resolves `{ done: true, value }` if `work` settles in time, `{ done: false }` if the
 *  deadline comes first. A rejection before the deadline rejects. `work` is not cancelled:
 *  it keeps running if the process does, and can still finish later. */
export function withDeadline<T>(
  work: Promise<T>,
  ms: number,
): Promise<{ done: true; value: T } | { done: false }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ done: false }), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve({ done: true, value });
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}
