// v0.31.11 (ADR-0050): who transcribes a memo recorded on the phone. The words for
// Settings → AI models, kept out of the component so they have a test.

/** `config.json`'s `transcriptionMode`, the same three strings `/health` serves. */
export type TranscriptionMode = "both" | "phone" | "desktop";

/** The Select's options, in the order the phone's own control lists them. */
export const TRANSCRIPTION_MODE_OPTIONS: { value: TranscriptionMode; label: string }[] = [
  { value: "phone", label: "Phone" },
  { value: "both", label: "Both" },
  { value: "desktop", label: "Desktop" },
];

const HINTS: Record<TranscriptionMode, string> = {
  both: "The phone shows a draft, then this desktop replaces it.",
  desktop: "No transcript until the phone reaches this desktop.",
  phone: "Fastest. This desktop never corrects it.",
};

/**
 * What Rust does when it reads the file: anything but the three values is `both`.
 * Used for the Select's value, so a config from a newer build can't leave the
 * control blank.
 */
export function asTranscriptionMode(value: unknown): TranscriptionMode {
  return value === "phone" || value === "desktop" ? value : "both";
}

/** The row's one line of hint. It changes with the value, so it stays one line. */
export function transcriptionModeHint(mode: TranscriptionMode): string {
  return HINTS[mode];
}
