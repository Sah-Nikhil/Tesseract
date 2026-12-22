import { DEFAULT_SPEECH_LANGUAGES, parseSpeechLanguages } from '@tesseract/shared';

// v0.37 (ADR-0060): a voice memo's speech languages, fixed when it is captured.
//
// Same reason as `transcription_mode_at_capture` (v0.31.20): a memo waiting in the queue must
// be transcribed in the languages chosen when it was recorded, not in whatever the setting
// says by the time the pipeline reaches it. Unlike that column this one is pushed, and must stay
// pushed: the desktop transcribes a Desktop-mode memo, re-runs one on "Transcribe again", times
// every memo's lines, and finalises drafts still in flight from before v0.37.2 — each must decode
// in the memo's languages, or a Hindi memo comes back as its English translation.
//
// The column holds a JSON array of language codes, `["en"]` or `["en","hi"]`. NULL (a row
// from before the column, or anything that is not a voice memo) reads as English, which is
// what every memo was transcribed in before languages could be chosen.
//
// Pure, so jest reaches it; `db/queries.ts` and `api/sync.ts` call these.

/** What `createCapture` writes: the choice, cleaned (known codes, no repeats, never empty). */
export function speechLanguagesColumn(languages: readonly string[]): string {
  return JSON.stringify(parseSpeechLanguages(languages));
}

/** A memo's languages as the transcribe step uses them. NULL, unreadable JSON or no known
 *  codes all read as English. */
export function memoSpeechLanguages(column: unknown): string[] {
  if (typeof column !== 'string' || column === '') return [...DEFAULT_SPEECH_LANGUAGES];
  try {
    return parseSpeechLanguages(JSON.parse(column));
  } catch {
    return [...DEFAULT_SPEECH_LANGUAGES];
  }
}

/** The push field: a voice memo with the column carries its languages; anything else, or a
 *  memo from before the column, sends nothing, which the desktop reads as English. */
export function pushedSpeechLanguages(type: string, column: unknown): { speechLanguages?: string[] } {
  if (type !== 'voice_memo' || typeof column !== 'string' || column === '') return {};
  return { speechLanguages: memoSpeechLanguages(column) };
}
