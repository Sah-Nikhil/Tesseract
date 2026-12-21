// v0.37 (ADR-0058 amendment of 2026-12-10, the user's decision): the speech model configuration
// — the Fast / Balanced / Accurate slot and the chosen languages, both of which re-pick the
// model — and the acceptance of a self-tuning "Switch" offer may change only while the memo
// transcription queue is empty. Pure, so jest reaches every state; `setup.ts` reads the rows and
// the resolver, `hooks/useSpeechChangeGate.ts` shows the result.
//
// **What counts.** A memo counts while it waits for, or is in, the speech step (`decode` /
// `transcribe`) *and* a model on the phone can run it now:
//   - included: a bare step (`transcribe`, `decode`), one running now, one inside its retry
//     backoff (`transcribe:1`, `transcribe:2`, `pipeline_next_at` in the future);
//   - excluded: a step that ended for good (`…:failed`: retries exhausted, a terminal error,
//     a missing WAV, or an Incomplete `'mobile_partial'` memo awaiting the user's choice);
//     the drafting step (`mold`, no speech model involved); a memo the desktop already
//     transcribed (`transcript_by = 'desktop'`, ended on the next pass); and a memo no
//     installed model covers (`memoSpeechAction` is not `run`: it waits for a model — the very
//     change this gate would block — or is handed to the desktop on the next pass).
//
// **Why every counted memo leaves in finite time** (the gate can never lock for good):
// a counted memo is workable by the drain (`ai/pipeline.ts`), which takes rows in order and runs
// each step under a deadline (`stepDeadlineMs`, at most `STEP_DEADLINE_CAP_MS`). Every attempt
// ends in success (the step moves on to `mold` or clears — out of the count) or a failure that
// bumps the attempt count (`stageAfterFailure`; a timeout too); the third failure writes
// `…:failed` (`MAX_AUTO_RETRIES`), and the backoffs between are 30 s and 2 min
// (`nextRetryDelayMs`). So each counted memo leaves within at most three deadlines plus
// 2.5 minutes of running queue. A timeout ends the drain, and the drain restarts itself after the
// memo's retry wait (`resumeAfterTimeoutMs`), so the queue keeps running without a trigger. The
// excluded states are exactly those with no such bound.

import { needsWhisper, parseStage } from '../pipelineStage';
import { coverageIncludes, memoSpeechAction } from './memoCoverage';
import { speechLanguageName, type TranscriptionMode } from '@tesseract/shared';

/** One queue row as the count needs it (`listSpeechQueueRows`). */
export interface SpeechQueueRow {
  /** `pending_pipeline`; null when the memo has no step. */
  stage: string | null;
  transcriptBy: string | null;
  speechLanguages: readonly string[];
  modeAtCapture: TranscriptionMode;
}

/** The resolver's answers, injected (`resolver.ts` reads files). */
export interface SpeechCoverageNow {
  /** A resolvable installed model covers these languages. */
  covered(languages: readonly string[]): boolean;
  /** Any resolvable installed speech model at all. */
  anyInstalled: boolean;
  /** A queued or downloading speech model covers these languages. */
  coveringQueued(languages: readonly string[]): boolean;
}

/** Whether one memo holds the gate shut. See the file comment for every state. */
export function countsTowardSpeechQueue(row: SpeechQueueRow, coverage: SpeechCoverageNow): boolean {
  if (row.stage === null) return false;
  const stage = parseStage(row.stage);
  if (!needsWhisper(stage.step)) return false;
  if (stage.failed) return false;
  if (row.transcriptBy === 'desktop') return false;
  const action = memoSpeechAction({
    languages: row.speechLanguages,
    covered: coverage.covered(row.speechLanguages),
    anyInstalled: coverage.anyInstalled,
    coveringQueued: coverage.coveringQueued(row.speechLanguages),
    modeAtCapture: row.modeAtCapture,
  });
  return action.kind === 'run';
}

/** How many memos hold the gate shut. */
export function speechQueueCount(rows: readonly SpeechQueueRow[], coverage: SpeechCoverageNow): number {
  let n = 0;
  for (const row of rows) if (countsTowardSpeechQueue(row, coverage)) n += 1;
  return n;
}

export interface SpeechChangeGate {
  /** The slot control, the language picker, Apply and a suggestion's Switch are disabled. */
  locked: boolean;
  /** The live line shown while locked; null when open. */
  message: string | null;
}

/** The gate for a count. Only a phone with a setup already applied is gated: a first setup is
 *  not a change of configuration (it has no model of its own to replace). */
export function speechChangeGate(count: number, hasSelection = true): SpeechChangeGate {
  if (!hasSelection || count <= 0) return { locked: false, message: null };
  return {
    locked: true,
    message:
      count === 1
        ? '1 memo still transcribing — you can change this when it’s done'
        : `${count} memos still transcribing — you can change this when they’re done`,
  };
}

/** Shown while a replacement speech model downloads and the model in use covers the chosen
 *  languages: memos recorded now are transcribed by it. */
export const MODEL_CHANGE_DOWNLOAD_NOTE = 'New model downloading — memos recorded now use the current one';

/** Shown while a replacement speech model downloads and no installed model covers the chosen
 *  languages (a language was added that the model in use lacks): memos recorded now carry the new
 *  languages and wait for the download, since a model is never handed a language it lacks. */
export const MODEL_CHANGE_WAIT_NOTE = 'New model downloading — memos recorded now wait for it';

function languageNames(languages: readonly string[]): string {
  const n = languages.map(speechLanguageName);
  return n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} or ${n[n.length - 1] ?? ''}`;
}

/**
 * The download-period note, true for the memos recorded now (review of 2026-12-10, S1). New
 * memos are stamped with the setup's chosen `languages` (they change at the start of an Apply),
 * and the queue routes them exactly as `memoSpeechAction` does:
 *
 * - no speech download replacing the model in use, or no model in use at all (a first download
 *   has no "current one") → no note;
 * - a resolvable installed model covers the chosen languages → it transcribes them:
 *   `MODEL_CHANGE_DOWNLOAD_NOTE`;
 * - none does, and the download covers them → they wait for it: `MODEL_CHANGE_WAIT_NOTE`, naming
 *   what the current model lacks;
 * - none does and the download does not either → no note (they are handed on or wait for a
 *   reason the memo itself shows; this download changes nothing for them).
 *
 * Once the new file is verified it is a trial and the screen's trial line takes over ("used from
 * the next memo").
 */
export function modelChangeNote(input: {
  jobs: readonly { artifactId: string; role: string }[];
  /** The model the next memo would use now, any languages (`readiness.speechId`), or null. */
  inUseSpeechId: string | null;
  /** The languages of every resolvable installed model, in resolver order, the first being the
   *  one in use (`readiness.speechCoverage`). */
  speechCoverage: readonly (readonly string[])[];
  /** The setup's chosen languages: what memos recorded now are stamped with. */
  languages: readonly string[];
  /** A catalog model's languages (`phoneSpeechCandidate(id)?.languages`), or null. */
  languagesOf: (artifactId: string) => readonly string[] | null;
}): string | null {
  if (input.inUseSpeechId === null) return null;
  const replacing = input.jobs.filter((j) => j.role === 'speech' && j.artifactId !== input.inUseSpeechId);
  if (replacing.length === 0) return null;
  if (coverageIncludes(input.speechCoverage, input.languages)) return MODEL_CHANGE_DOWNLOAD_NOTE;
  const covers = (id: string) => coverageIncludes([input.languagesOf(id) ?? []], input.languages);
  if (!replacing.some((j) => covers(j.artifactId))) return null;
  const inUse = input.speechCoverage[0] ?? [];
  const missing = input.languages.filter((lang) => !inUse.includes(lang));
  return missing.length > 0
    ? `${MODEL_CHANGE_WAIT_NOTE} (the current model has no ${languageNames(missing)})`
    : MODEL_CHANGE_WAIT_NOTE;
}
