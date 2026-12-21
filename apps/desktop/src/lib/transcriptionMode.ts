// v0.31.11 (ADR-0050): who transcribes a memo recorded on the phone. The words for
// Settings → AI models, kept out of the component so they have a test.
//
// v0.37.2 (ADR-0061): two values. The third, "both" (the phone drafted, this desktop
// replaced the draft), is retired; Rust reads and stores it as "phone".

/** `config.json`'s `transcriptionMode`, the strings `/health` serves. */
export type TranscriptionMode = "phone" | "desktop";

/** The Select's options, in the order the phone's own control lists them. */
export const TRANSCRIPTION_MODE_OPTIONS: { value: TranscriptionMode; label: string }[] = [
  { value: "phone", label: "Phone" },
  { value: "desktop", label: "Desktop" },
];

const HINTS: Record<TranscriptionMode, string> = {
  phone: "The phone transcribes at once. Its transcript is final.",
  desktop: "This desktop transcribes once the phone reaches it.",
};

/**
 * What Rust does when it reads the file: anything but "desktop" — the retired "both"
 * included — is "phone". Used for the Select's value, so a config from another build
 * can't leave the control blank.
 */
export function asTranscriptionMode(value: unknown): TranscriptionMode {
  return value === "desktop" ? "desktop" : "phone";
}

/** The row's one line of hint. It changes with the value, so it stays one line. */
export function transcriptionModeHint(mode: TranscriptionMode): string {
  return HINTS[mode];
}
