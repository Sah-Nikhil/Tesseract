/**
 * v0.27 (ADR-0042) — who owns the command channel, with the IO lifted out.
 *
 * This is the `moldParse.ts` split: `api/use-command-channel.ts` imports the API
 * client (and through it react-native-zeroconf), so it can never be reached from
 * jest. The part worth testing is not the fetch, it is **the ownership rule** — and
 * that rule had a real bug before it was extracted here.
 *
 * The bug: backgrounding aborted the parked request, but the rejection arrives a
 * microtask later. With ownership tracked as a boolean, a background→foreground
 * toggle faster than that let the *old* run observe the flag already flipped back to
 * "go" and carry on, beside the new one. Two loops then park in turn, each displacing
 * the other on the desktop, forever — which on a phone reads as a connection that
 * flickers after a few app switches, i.e. as a bad network.
 *
 * A generation counter makes "am I still the run that owns this?" a question with an
 * answer, rather than one inferred from a flag that can be flipped twice.
 */

/** Everything the loop does to the outside world. */
export interface CommandLoopIo {
  /** Is there a pairing to hold a channel to at all? */
  isPaired: () => Promise<boolean>;
  /** One parked request. Rejects on abort, transport error, or an older desktop. */
  poll: (signal: AbortSignal) => Promise<string[]>;
  /** Act on one command the desktop sent. Must not throw. */
  run: (command: string) => Promise<void>;
  /** Wait out the reconnect backoff, returning early if `signal` aborts. */
  delay: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface CommandLoop {
  /** Retire whatever is running, then start exactly one run. */
  restart: () => void;
  /** Retire whatever is running and start nothing. */
  cancel: () => void;
}

export function createCommandLoop(io: CommandLoopIo, backoffMs: number): CommandLoop {
  /**
   * Which run owns the channel. Only the run holding the current value may act; every
   * other run is retiring and must return at its next checkpoint.
   */
  let generation = 0;
  /**
   * The current run's abort handle. One controller per iteration, covering both the
   * parked request and the backoff after it — so a cancel ends whichever of the two
   * is in flight, with no second wake-up mechanism to keep in step.
   *
   * Written only from inside the loop body, which a retiring run never re-enters.
   */
  let abort: AbortController | null = null;

  const cancel = () => {
    generation += 1;
    abort?.abort();
    abort = null;
  };

  const loop = async (mine: number) => {
    // Nothing to hold a channel to. Returning rather than backing off means an
    // unpaired app is genuinely idle; the caller restarts it when a pairing lands.
    if (!(await io.isPaired())) return;
    if (mine !== generation) return;

    while (mine === generation) {
      const controller = new AbortController();
      abort = controller;
      try {
        const commands = await io.poll(controller.signal);
        // Every checkpoint after an `await` re-asks the question. This is the line
        // whose boolean predecessor could answer "yes" for two runs at once.
        if (mine !== generation) return;
        for (const command of commands) {
          await io.run(command);
          if (mine !== generation) return;
        }
      } catch {
        if (mine !== generation) return;
        // Unreachable, refused, aborted, or a desktop too old to know this route.
        // All of them mean the same thing here: wait, then try again.
        await io.delay(backoffMs, controller.signal);
      }
    }
  };

  return {
    restart: () => {
      cancel();
      void loop(generation);
    },
    cancel,
  };
}
