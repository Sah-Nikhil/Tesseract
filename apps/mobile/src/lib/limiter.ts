// v0.31.15: at most `max` tasks at once; the rest wait their turn, first come first served.
// Pure, for jest. `api/attachments.ts` uses it for downloads: after a fresh pull the Stream
// asked for every photo and memo on screen at once, and on a slow link each one's reads
// stalled past the 10 s limit, so none ever finished (2026-10-01, "Photo (downloading…)").

export function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  const next = () => {
    if (running >= max) return;
    const start = waiting.shift();
    if (start) start();
  };
  return <T>(task: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      waiting.push(() => {
        running += 1;
        // A task that throws synchronously still frees its slot.
        Promise.resolve()
          .then(task)
          .then(resolve, reject)
          .finally(() => {
            running -= 1;
            next();
          });
      });
      next();
    });
}
