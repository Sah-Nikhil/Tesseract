/**
 * v0.40: the languages the user speaks and the speech models Tesseract picks from them, as first run
 * and Settings show it. The picking is Rust's (`ai/speech_models.rs`).
 */
import { SPEECH_LANGUAGES, memoCleanupHint, speechLanguageName, type MemoCleanup } from "@tesseract/shared";
import type { LanguageModelInfo } from "./api";

/** One language on or off, in display order. The last one stays, as on the phone
 *  (`apps/mobile/src/ai/setup/statusView.ts`). */
export function toggleLanguage(chosen: readonly string[], code: string): string[] {
  if (chosen.includes(code)) return chosen.length > 1 ? chosen.filter((c) => c !== code) : [...chosen];
  return SPEECH_LANGUAGES.map((l) => l.code).filter((c) => c === code || chosen.includes(c));
}

/** Which model writes what. An installed model is named even when its language is not chosen: a
 *  memo in that language still goes to it. */
export function speechModelsLine(models: readonly LanguageModelInfo[]): string {
  const named = models
    .filter((m) => m.needed || m.model.installed)
    .map((m) => `${speechLanguageName(m.language)}: ${m.name}${m.model.installed ? "" : ", once downloaded"}.`);
  return named.length > 0 ? `${named.join(" ")} Other languages: Whisper.` : "Every language: Whisper.";
}

/** A model's row: while its language is chosen, and also when it is not but the file still takes up
 *  space (so it can be deleted) or is still arriving (so it can be stopped). */
export function showsLanguageModel(m: LanguageModelInfo, downloading: boolean): boolean {
  return m.needed || m.model.installed || downloading;
}

export const AI_LEVEL_LABEL = "AI level";

/** The levels only change Hindi memos today, so the hint says so. */
export function aiLevelHint(level: MemoCleanup): string {
  return `${memoCleanupHint(level)} Hindi memos only.`;
}
