import { createCommandLoop, type CommandLoopIo } from './command-loop';

/**
 * **No `async`/`await` anywhere in this file, deliberately.** Babel compiles either
 * into a `@babel/runtime` helper, and that package is not resolvable from
 * `apps/mobile/node_modules` under bun's flattened layout — the suite then fails at
 * import with `Cannot find module '@babel/runtime/helpers/interopRequireDefault'`,
 * which is the trap already written down in apps/mobile/CLAUDE.md § Testing. Returning
 * a promise from `it` is exactly as good, and object spread is out for the same reason.
 */

/**
 * A poll that never resolves on its own — the real one parks for ~25 seconds, and
 * every interesting case here is about what happens to a run that is still parked
 * when the app moves underneath it.
 */
function parkedPoll() {
  let live = 0;
  let peak = 0;
  const io: CommandLoopIo = {
    isPaired: () => Promise.resolve(true),
    poll: (signal) =>
      new Promise<string[]>((_resolve, reject) => {
        live += 1;
        peak = Math.max(peak, live);
        signal.addEventListener('abort', () => {
          live -= 1;
          reject(new Error('aborted'));
        });
      }),
    run: () => Promise.resolve(),
    delay: () => Promise.resolve(),
  };
  return {
    io,
    /** Requests parked right now. */
    get live() {
      return live;
    },
    /** The most that were ever parked at once — the number the bug inflated. */
    get peak() {
      return peak;
    },
  };
}

/** Let every pending microtask settle, the way a real tick would. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('v0_27 createCommandLoop', () => {
  it('parks exactly one request', () => {
    const p = parkedPoll();
    const loop = createCommandLoop(p.io, 1);

    loop.restart();
    return settle().then(() => {
      expect(p.live).toBe(1);
      loop.cancel();
    });
  });

  /**
   * The regression. Cancelling aborts the parked request, but its rejection lands a
   * microtask later — so a restart that arrives before then used to leave the old run
   * alive beside the new one. **This is the assertion that fails against a boolean
   * flag**, and it fails by reporting 2.
   */
  it('never leaves two runs alive when a restart beats the abort rejection', () => {
    const p = parkedPoll();
    const loop = createCommandLoop(p.io, 1);

    loop.restart();
    return settle()
      .then(() => {
        // Background, then foreground again immediately — no wait between them, which
        // is the whole point: the first run has not yet observed its own abort.
        loop.cancel();
        loop.restart();
        return settle();
      })
      .then(() => {
        expect(p.live).toBe(1);
        expect(p.peak).toBe(1);
        loop.cancel();
      });
  });

  it('survives a burst of toggles with one run standing', () => {
    const p = parkedPoll();
    const loop = createCommandLoop(p.io, 1);

    for (let i = 0; i < 8; i += 1) {
      loop.restart();
      loop.cancel();
    }
    loop.restart();

    return settle().then(() => {
      expect(p.live).toBe(1);
      expect(p.peak).toBe(1);
      loop.cancel();
    });
  });

  it('stops for good when cancelled', () => {
    const p = parkedPoll();
    const loop = createCommandLoop(p.io, 1);

    loop.restart();
    return settle()
      .then(() => {
        loop.cancel();
        return settle();
      })
      .then(() => {
        expect(p.live).toBe(0);
      });
  });

  it('does not poll at all when the phone is not paired', () => {
    let polled = false;
    const io: CommandLoopIo = {
      isPaired: () => Promise.resolve(false),
      poll: () => {
        polled = true;
        return new Promise<string[]>(() => {});
      },
      run: () => Promise.resolve(),
      delay: () => Promise.resolve(),
    };
    const loop = createCommandLoop(io, 1);

    loop.restart();
    return settle().then(() => {
      // An unpaired app must be genuinely idle, not retrying a request that cannot be
      // built. A revoked phone would otherwise hammer this for the life of the app.
      expect(polled).toBe(false);
      loop.cancel();
    });
  });

  it('runs a command the desktop sent, then parks again', () => {
    const ran: string[] = [];
    let polls = 0;
    const io: CommandLoopIo = {
      isPaired: () => Promise.resolve(true),
      poll: () => {
        polls += 1;
        // Answer once, then park forever, so "reconnect immediately after a normal
        // return" is observable without the loop running away.
        return polls === 1 ? Promise.resolve(['sync']) : new Promise<string[]>(() => {});
      },
      run: (c) => {
        ran.push(c);
        return Promise.resolve();
      },
      delay: () => Promise.resolve(),
    };
    const loop = createCommandLoop(io, 1);

    loop.restart();
    return settle().then(() => {
      expect(ran).toEqual(['sync']);
      expect(polls).toBe(2);
      loop.cancel();
    });
  });

  it('does not act on a command that arrives after it has been retired', () => {
    const ran: string[] = [];
    let deliver: ((commands: string[]) => void) | null = null;
    const io: CommandLoopIo = {
      isPaired: () => Promise.resolve(true),
      poll: () =>
        new Promise<string[]>((resolve) => {
          deliver = resolve;
        }),
      run: (c) => {
        ran.push(c);
        return Promise.resolve();
      },
      delay: () => Promise.resolve(),
    };
    const loop = createCommandLoop(io, 1);

    loop.restart();
    return settle()
      .then(() => {
        loop.cancel();
        // The desktop's answer was already on the wire when the app backgrounded.
        // Acting on it would start a sync the phone has no channel to report on.
        deliver?.(['sync']);
        return settle();
      })
      .then(() => {
        expect(ran).toEqual([]);
      });
  });
});
