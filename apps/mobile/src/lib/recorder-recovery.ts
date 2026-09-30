// v0.31.12 — a native recording the mic button doesn't know about (an "orphan").
//
// audio-studio's recorder is a process-wide native singleton with its own foreground
// service; `useAudioRecorder` is a React hook whose state starts idle on every mount and
// only asks the native side for its status (once a second) while that state already says
// "recording". So when the Stream's React tree is rebuilt while the process lives (the
// recording service keeps it alive after Android destroys the Activity), the new hook is
// idle, nothing ever corrects it, and the native recorder keeps recording. The mic button
// then shows idle and every tap fails with audio-studio's `ALREADY_RECORDING` ("Recording
// is already in progress"), until the process dies — taking the orphan's audio with it.
//
// `hooks/useMemoRecorder.ts` stops such an orphan and keeps its audio as a normal memo.
// The decisions are here, pure, so jest can reach them.

import { ORPHAN_TOASTS } from './toast-messages';

/** audio-studio 3.2.1's rejection code (`AudioRecorderManager.kt`, `startRecording`). */
export const ALREADY_RECORDING_CODE = 'ALREADY_RECORDING';
/** Its message, for a wrapper that drops the code. */
const ALREADY_RECORDING_TEXT = 'Recording is already in progress';

/** Did `startRecording` fail because the native recorder is already recording? The
 *  code is the answer; the text is only a fallback. */
export function isAlreadyRecordingError(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false;
  const { code, message } = e as { code?: unknown; message?: unknown };
  if (code === ALREADY_RECORDING_CODE) return true;
  return typeof message === 'string' && message.includes(ALREADY_RECORDING_TEXT);
}

/** What `AudioStudioModule.status()` returns, as far as this file cares. */
export type NativeRecorderStatus = { isRecording?: unknown; isPaused?: unknown };

/** Is a native recording open? A paused one counts: it reports `isRecording: false`.
 *  And the native `startRecording` refuses only an *unpaused* one — over a paused one it
 *  starts a new recording and the paused one's files are never finished. */
export function nativeSessionOpen(status: NativeRecorderStatus | null | undefined): boolean {
  return status?.isRecording === true || status?.isPaused === true;
}

/** A native recording is open that the hook didn't open (or has forgotten). */
export function hasOrphan(
  status: NativeRecorderStatus | null | undefined,
  hookInSession: boolean,
): boolean {
  return !hookInSession && nativeSessionOpen(status);
}

/** A tap recovers at most once. If `startRecording` still says "already recording" after
 *  a recovery, something else is recording, and a loop would stop it again and again. */
export function shouldRecoverAfterStartError(e: unknown, recoveredThisTap: boolean): boolean {
  return !recoveredThisTap && isAlreadyRecordingError(e);
}

/** The part of audio-studio's stop result this file reads. */
export type OrphanStopResult = {
  fileUri?: string | null;
  durationMs?: number | null;
  compression?: { compressedFileUri?: string | null } | null;
};

/** Shorter than this, the orphan is a start that never really recorded: nothing to keep. */
export const MIN_ORPHAN_KEEP_MS = 1000;

export type OrphanDisposition =
  | { keep: true; wavUri: string; compressedUri: string | null; durationMs: number }
  /** `leftovers`: the files it did write, to delete as a discarded recording's are. */
  | { keep: false; leftovers: string[] };

/**
 * Keep the stopped orphan as a memo, or throw it away?
 *
 * Kept when its WAV is on disk and it is at least `MIN_ORPHAN_KEEP_MS` long: the WAV is
 * Whisper's input and the path a normal stop always moves, so a memo without one would
 * not be a normal memo. The compressed copy is optional, as in a normal stop without one
 * (the WAV is then the memo's audio). The duration is the stop result's own, which
 * audio-studio works out from the WAV's size.
 */
export function orphanDisposition(
  rec: OrphanStopResult | null | undefined,
  exists: (uri: string) => boolean,
): OrphanDisposition {
  if (!rec) return { keep: false, leftovers: [] };
  const wavUri = rec.fileUri || null;
  const compressedUri = rec.compression?.compressedFileUri || null;
  const durationMs = typeof rec.durationMs === 'number' && Number.isFinite(rec.durationMs) ? rec.durationMs : 0;
  const wavThere = wavUri !== null && exists(wavUri);
  const compressedThere = compressedUri !== null && exists(compressedUri);
  if (wavThere && durationMs >= MIN_ORPHAN_KEEP_MS) {
    return { keep: true, wavUri, compressedUri: compressedThere ? compressedUri : null, durationMs };
  }
  const leftovers: string[] = [];
  if (wavThere) leftovers.push(wavUri);
  if (compressedThere) leftovers.push(compressedUri);
  return { keep: false, leftovers };
}

/** How a recovery ended.
 *  - `saved`: stopped, and kept as a memo.
 *  - `discarded`: stopped; nothing worth keeping (or it had already ended).
 *  - `failed`: stopped, but moving its files into `memos/` threw (already toasted).
 *  - `still-open`: the native stop didn't take; the recorder is still open. */
export type OrphanOutcome = 'saved' | 'discarded' | 'failed' | 'still-open';

/** A mic tap found the orphan, or the composer mounting did. */
export type RecoveryTrigger = 'tap' | 'mount';

/**
 * What follows a recovery: a new recording, and which toast.
 *
 * After a tap the new recording starts at once, even when the orphan was saved: the tap
 * meant "record now", the orphan is already safe, and leaving the mic idle would make the
 * tap look like it failed while the user starts talking. A mount starts nothing, because
 * nobody asked. A failed save starts nothing either, so its error toast is not buried under
 * a recording strip. Nothing starts while the recorder is still open: it would only fail.
 */
export function afterOrphan(
  trigger: RecoveryTrigger,
  outcome: OrphanOutcome,
): { startNew: boolean; toast: string | null } {
  switch (outcome) {
    case 'saved':
      return { startNew: trigger === 'tap', toast: ORPHAN_TOASTS.saved };
    case 'discarded':
      return { startNew: trigger === 'tap', toast: null };
    case 'failed':
      return { startNew: false, toast: null };
    case 'still-open':
      return { startNew: false, toast: ORPHAN_TOASTS.stuck };
  }
}
