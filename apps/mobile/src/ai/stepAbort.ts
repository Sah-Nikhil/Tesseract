// v0.37 — stopping a model call when its queue step runs out of time, and keeping the next
// model from loading beside one that has not let go yet.
//
// The pipeline races every step against a deadline (`withDeadline`, v0.31.1). Before this, the
// race only stopped *waiting*: the native call kept running, its context stayed resident, and a
// call that finished late could still promote a trial, log a speed, write a transcript and
// delete the WAV after the queue had already recorded a timeout and scheduled a retry. Now the
// deadline aborts a `StepAbort`; the engine call stops the native job, releases its context once
// the call settles, and turns any result that arrives after the abort into `StepAbortedError`;
// every write after a model call checks `throwIfAborted()` first; and `ModelGate` holds the next
// model load until the previous context is released.
//
// Pure, no native imports, so jest pins the behaviour with promises that never settle or settle
// late (apps/mobile/CLAUDE.md, "Only pure logic is tested").

/** A call stopped because its step ran out of time. Never a model or transcription failure:
 *  nothing is written for it. */
export class StepAbortedError extends Error {
  constructor(message = 'the step was stopped when it ran out of time') {
    super(message);
    this.name = 'StepAbortedError';
  }
}

export interface StepAbort {
  readonly aborted: boolean;
  /** Abort once; later calls do nothing. Listeners run synchronously, in order. */
  abort(): void;
  /** Runs `fn` on abort (at once if already aborted). Returns an unsubscribe. */
  onAbort(fn: () => void): () => void;
  /** Throws `StepAbortedError` when aborted: the guard before every write after a model call. */
  throwIfAborted(): void;
}

export function createStepAbort(): StepAbort {
  let aborted = false;
  const listeners = new Set<() => void>();
  return {
    get aborted() {
      return aborted;
    },
    abort() {
      if (aborted) return;
      aborted = true;
      for (const fn of [...listeners]) {
        try {
          fn();
        } catch {
          // a listener's failure must not keep the others from running
        }
      }
      listeners.clear();
    },
    onAbort(fn) {
      if (aborted) {
        fn();
        return () => undefined;
      }
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    throwIfAborted() {
      if (aborted) throw new StepAbortedError();
    },
  };
}

/** An abort that never fires, for callers with no deadline (the lab benchmark). */
export const NEVER_ABORTED: StepAbort = {
  aborted: false,
  abort: () => undefined,
  onAbort: () => () => undefined,
  throwIfAborted: () => undefined,
};

export function isStepAborted(e: unknown): boolean {
  return e instanceof StepAbortedError;
}

/** The native pieces of one model call: load a context, start a job on it (whisper.rn's
 *  `{ stop, promise }`), release the context. */
export interface EngineCall<Ctx, R> {
  load(): Promise<Ctx>;
  start(ctx: Ctx): { stop: () => Promise<void> | void; promise: Promise<R> };
  release(ctx: Ctx): Promise<void> | void;
}

/**
 * Run one model call under `abort`:
 *
 * - aborted before the load finishes → once the load settles, the context is released and the
 *   call rejects with `StepAbortedError` (a native load cannot be interrupted);
 * - aborted while the job runs → the job's native `stop` is called at once; when the job
 *   settles, its result (even a success) is discarded and the call rejects with
 *   `StepAbortedError`;
 * - the context is released exactly once, after the job settles, whatever happened.
 *
 * Load failures reject with the load's own error, mapped by `onLoadError` (the transcribe step
 * tells a bad model file from a failed transcription by it).
 */
export async function runEngineCall<Ctx, R>(
  call: EngineCall<Ctx, R>,
  abort: StepAbort,
  onLoadError: (e: unknown) => unknown = (e) => e,
): Promise<R> {
  abort.throwIfAborted();
  let ctx: Ctx;
  try {
    ctx = await call.load();
  } catch (e) {
    throw abort.aborted ? new StepAbortedError() : onLoadError(e);
  }
  try {
    abort.throwIfAborted();
    const job = call.start(ctx);
    const unsubscribe = abort.onAbort(() => {
      void Promise.resolve()
        .then(() => job.stop())
        .catch(() => undefined);
    });
    try {
      const result = await job.promise;
      abort.throwIfAborted();
      return result;
    } catch (e) {
      if (abort.aborted) throw new StepAbortedError();
      throw e;
    } finally {
      unsubscribe();
    }
  } finally {
    await call.release(ctx);
  }
}

/**
 * One model resident at a time across steps: `run` waits for the previous holder's work —
 * including its context release — to settle before starting. A call the deadline gave up on
 * keeps the gate until it really lets go, so the next memo's model never loads beside it; if it
 * never lets go, later steps wait under their own deadlines instead of risking a low-memory kill.
 */
export interface ModelGate {
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Whether a holder has not settled yet (diagnostics and tests). */
  readonly busy: boolean;
}

export function createModelGate(): ModelGate {
  let tail: Promise<void> = Promise.resolve();
  let pending = 0;
  return {
    get busy() {
      return pending > 0;
    },
    run<T>(work: () => Promise<T>): Promise<T> {
      pending += 1;
      const result = tail.then(() => work());
      tail = result.then(
        () => {
          pending -= 1;
        },
        () => {
          pending -= 1;
        },
      );
      return result;
    },
  };
}
