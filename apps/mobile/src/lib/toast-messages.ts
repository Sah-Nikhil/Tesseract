// v0.31.12 — the fixed sentences the app shows as a toast (`lib/toast.ts`).
//
// Android's toast shows two lines and cuts the rest. The mic-permission message read
// "Tesseract needs the microphone to record. Allow it in the phone's Set…" on the phone
// (2026-09-30), so the one instruction in it lost its end. A sentence here has to fit;
// the test pins the limit. Pure, no native imports, so jest can reach it.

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

/** Every fixed toast sentence, for the length test. Add a new one here. */
export const FIXED_TOASTS: readonly string[] = [MIC_TOASTS.denied, MIC_TOASTS.blocked];
