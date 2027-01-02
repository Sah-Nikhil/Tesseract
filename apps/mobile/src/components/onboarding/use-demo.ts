import { useCallback, useEffect, useState } from 'react';
import { useReducedMotion } from 'react-native-reanimated';

export interface Demo {
  /** How far the demo is: `beats[i]` is when phase `i + 1` starts. */
  phase: number;
  /** False once it has run, or once someone took over. "Play again" shows then. */
  playing: boolean;
  /** False with Reduce motion on, where there is nothing to play again. */
  canPlay: boolean;
  /** Start over. */
  play: () => void;
  /** Someone touched it: stop the script and go to `phase`. With `run`, the rest follows from there. */
  take: (phase: number, run?: boolean) => void;
}

/**
 * v0.46: a tour demo as numbered phases on a timer. It plays once by itself; the first touch takes it
 * over. The timers stop when the page is left, because the component unmounts.
 *
 * With Reduce motion on nothing plays: it shows `still`, the phase that says the most in one picture.
 */
export function useDemo(beats: readonly number[], still: number): Demo {
  const calm = useReducedMotion();
  const [phase, setPhase] = useState(calm ? still : 0);
  // The run in progress: which phase it started from. `null` when nothing is playing.
  const [run, setRun] = useState<{ from: number } | null>(calm ? null : { from: 0 });

  useEffect(() => {
    if (!run) return;
    const start = run.from === 0 ? 0 : (beats[run.from - 1] ?? 0);
    const timers = beats.slice(run.from).map((ms, i) =>
      setTimeout(() => {
        setPhase(run.from + i + 1);
        if (run.from + i + 1 === beats.length) setRun(null);
      }, ms - start),
    );
    return () => timers.forEach(clearTimeout);
  }, [run, beats]);

  const play = useCallback(() => {
    setPhase(calm ? still : 0);
    setRun(calm ? null : { from: 0 });
  }, [calm, still]);
  const take = useCallback((next: number, follow = false) => {
    // With Reduce motion on, what would have followed has simply happened.
    setPhase(follow && calm ? beats.length : next);
    setRun(follow && !calm ? { from: next } : null);
  }, [beats, calm]);

  return { phase, playing: run !== null, canPlay: !calm, play, take };
}
