import { useCallback, useEffect, useRef, useState } from "react";
import { reducedMotion } from "../../../lib/entering";

export type Beat = [atMs: number, run: () => void];

/**
 * Plays a demo's beats once when it mounts. `stop` leaves the scene as it is and hands it to the
 * person; `play` starts over. With reduced motion only the last state is shown.
 */
export function useScript(beats: () => Beat[]): { play: () => void; stop: () => void; over: boolean } {
  const timers = useRef<number[]>([]);
  const [over, setOver] = useState(false);
  const latest = useRef(beats);
  useEffect(() => {
    latest.current = beats;
  });
  const clear = () => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  };
  const stop = useCallback(() => {
    clear();
    setOver(true);
  }, []);
  const play = useCallback(() => {
    clear();
    const list = latest.current();
    if (reducedMotion()) {
      for (const [, run] of list) run();
      setOver(true);
      return;
    }
    setOver(false);
    const end = Math.max(...list.map(([at]) => at)) + 200;
    timers.current = [...list, [end, () => setOver(true)] as Beat].map(([at, run]) => window.setTimeout(run, at));
  }, []);
  useEffect(() => {
    play();
    return clear;
  }, [play]);
  return { play, stop, over };
}

/** `text` typed out from `from`, one letter every `each` ms. */
export const typed = (text: string, from: number, each: number, set: (s: string) => void): Beat[] =>
  [...text].map((_, i) => [from + i * each, () => set(text.slice(0, i + 1))]);
