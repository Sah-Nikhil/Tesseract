import { useEffect, useEffectEvent, useState } from 'react';
import { useReducedMotion } from 'react-native-reanimated';

/** When it happens, in milliseconds from the start, and what it does. */
export type Beat = readonly [ms: number, act: () => void];

/**
 * v0.46: a demo that plays itself on the small app (`mini-app.tsx`). The beats do what a finger would, so
 * whoever takes over finds the app as the script left it. The first touch stops it for good; `play`
 * starts again. Leaving the page unmounts it, which clears the timers.
 *
 * With Reduce motion on it never plays: the caller opens on the picture that says the most.
 */
export function useScript(beats: () => readonly Beat[], reset: () => void) {
  const calm = useReducedMotion();
  const [run, setRun] = useState(calm ? 0 : 1);
  const read = useEffectEvent(beats);

  useEffect(() => {
    if (run === 0) return;
    const script = read();
    const timers = script.map(([ms, act]) => setTimeout(act, ms));
    timers.push(setTimeout(() => setRun(0), Math.max(0, ...script.map(([ms]) => ms)) + 300));
    return () => timers.forEach(clearTimeout);
  }, [run]);

  return {
    playing: run !== 0,
    canPlay: !calm,
    stop: () => setRun(0),
    play: () => {
      reset();
      setRun((n) => n + 1);
    },
  };
}
