// v0.31.9: the rules of the app's one memo player, pure so jest can reach them. The
// player itself (`components/ui/memo-player.ts`) imports expo-audio and can't be.
//
// Why one player: expo-audio builds a native ExoPlayer and a MediaSession for every
// `useAudioPlayer` the moment it mounts, file or no file. The Stream kept ~32 of them
// alive (33 media sessions on the test phone, 2026-09-30; Android refuses a 101st and
// the constructor then crashes), the hook never frees its native map entry, and two
// memos could play at once. Only one memo plays at a time anyway.

/** What a memo's controls show. Stable objects per state, for `useSyncExternalStore`. */
export interface MemoPlaybackView {
  playing: boolean;
  /** Seconds. The live position for the loaded memo, the kept one for a paused memo. */
  currentTime: number;
  /** Seconds the decoder reports; 0 until the file is loaded. */
  duration: number;
}

export const IDLE_VIEW: MemoPlaybackView = Object.freeze({ playing: false, currentTime: 0, duration: 0 });

/** Closer to the end than this counts as finished: a paused memo there replays. */
export const END_MARGIN_S = 0.3;
/** A position this early isn't worth keeping or seeking to. */
export const START_MARGIN_S = 0.5;

/** Whether `currentTime` is at the end of a memo `durationS` long (unknown → no). */
export function isAtEnd(currentTime: number, durationS: number | null): boolean {
  return durationS != null && durationS > 0 && currentTime >= durationS - END_MARGIN_S;
}

/**
 * The position to remember for a memo that is being left (paused, or swapped out for
 * another), or null to forget it: at the very start, or at the end (next Play replays).
 */
export function positionToKeep(currentTime: number, durationS: number | null, finished: boolean): number | null {
  if (finished || !Number.isFinite(currentTime)) return null;
  if (currentTime < START_MARGIN_S) return null;
  if (isAtEnd(currentTime, durationS)) return null;
  return currentTime;
}

/** How many paused memos keep their place, besides the one loaded (the user's rule:
 *  two or three, never a growing list). */
export const KEPT_POSITIONS_MAX = 3;

/**
 * Remember (or, with null, forget) where `memoId` was left. Most recent last; past
 * `KEPT_POSITIONS_MAX` the memo left longest ago loses its place. Mutates and returns
 * `kept`, a Map in insertion order.
 */
export function keepPosition(
  kept: Map<string, number>,
  memoId: string,
  position: number | null,
  max = KEPT_POSITIONS_MAX,
): Map<string, number> {
  kept.delete(memoId);
  if (position === null) return kept;
  kept.set(memoId, position);
  while (kept.size > max) {
    const oldest = kept.keys().next().value;
    if (oldest === undefined) break;
    kept.delete(oldest);
  }
  return kept;
}

/** Where Play should start a memo that is being loaded: its kept position, or 0. */
export function resumeFrom(kept: number | undefined, durationS: number | null): number {
  if (kept === undefined) return 0;
  return positionToKeep(kept, durationS, false) ?? 0;
}

/**
 * What a tap on Play does.
 * - `pause`: this memo is playing.
 * - `replay`: this memo is loaded and at its end.
 * - `play`: this memo is loaded; start (seeking to its kept position first if needed).
 * - `switch`: another memo (or nothing) is loaded; load this one, then as `play`.
 */
export type TapAction = 'pause' | 'replay' | 'play' | 'switch';

export function tapAction(input: {
  loaded: boolean;
  playing: boolean;
  finished: boolean;
  currentTime: number;
  durationS: number | null;
}): TapAction {
  if (!input.loaded) return 'switch';
  if (input.playing) return 'pause';
  if (input.finished || isAtEnd(input.currentTime, input.durationS)) return 'replay';
  return 'play';
}

/**
 * Whether a finger landing on a memo's Play may start loading it (the warm-up that
 * hides most of the decoder and audio-output start before the finger lifts). Never
 * while something plays: a touch that is really the start of a scroll must not cut
 * off the memo being listened to.
 */
export function mayWarm(input: { playing: boolean; alreadyLoaded: boolean }): boolean {
  return !input.playing && !input.alreadyLoaded;
}
