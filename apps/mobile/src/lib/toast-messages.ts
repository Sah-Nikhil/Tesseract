// v0.31.12 — the fixed sentences the app shows as a toast (`lib/toast.ts`).
//
// Android's toast shows two lines and cuts the rest. The mic-permission message read
// "Tesseract needs the microphone to record. Allow it in the phone's Set…" on the phone
// (2026-09-30), so the one instruction in it lost its end. A sentence here has to fit;
// the test pins the limit. Pure, no native imports, so jest can reach it.

import { INTERRUPTED_BUSY_TOAST, INTERRUPTED_FIRST_TOAST } from './recording-interrupt';

/** About two lines of an Android toast at the default font size. */
export const TOAST_MAX_CHARS = 70;

/** Why a recording could not start. */
export const MIC_TOASTS = {
  /** Android will ask again on the next press. */
  denied: 'Microphone permission is required to record.',
  /** "Don't ask again", or "Only this time" lapsed: only the system Settings can undo
   *  it, so the sentence is the instruction and nothing else. */
  blocked: 'Allow the microphone in Settings → Apps to record.',
} as const;

/** iOS: the camera was refused, and only Settings can undo that. */
export const CAMERA_BLOCKED_TOAST = 'Allow the camera in Settings → Apps → Tesseract.';

/** iOS: a memo cannot play while one is being recorded (`components/ui/memo-player.ts`). */
export const PLAY_WHILE_RECORDING_TOAST = 'Finish the recording to play this memo.';

/** A native recording the mic button didn't know about (`lib/recorder-recovery.ts`). */
export const ORPHAN_TOASTS = {
  /** It was stopped and kept as a memo. */
  saved: "An earlier recording was still running. It's saved.",
  /** audio-studio would not stop it. Swiping the app away is the one thing that does
   *  (its service stops the recording in `onTaskRemoved`). */
  stuck: 'A recording is stuck. Swipe Tesseract away, then reopen it.',
} as const;

/** v0.31.13: the Attach button (`lib/attach-files.ts` builds the counted ones). */
export const ATTACH_TOASTS = {
  /** No activity, no picker app, or the native call failed. */
  noPicker: "Couldn't open the file picker.",
  /** The one picked file has no Object Type (a .docx, a .zip). */
  unsupported: 'Only photos, PDFs, videos and audio can be attached.',
  /** The one picked file could not be copied. */
  unreadable: "Couldn't read that file.",
} as const;

/** Every fixed toast sentence, for the length test. Add a new one here. */
export const FIXED_TOASTS: readonly string[] = [
  MIC_TOASTS.denied,
  MIC_TOASTS.blocked,
  CAMERA_BLOCKED_TOAST,
  PLAY_WHILE_RECORDING_TOAST,
  ORPHAN_TOASTS.saved,
  ORPHAN_TOASTS.stuck,
  INTERRUPTED_FIRST_TOAST,
  INTERRUPTED_BUSY_TOAST,
  ATTACH_TOASTS.noPicker,
  ATTACH_TOASTS.unsupported,
  ATTACH_TOASTS.unreadable,
];
