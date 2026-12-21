// v0.37 — what the queue does with a memo whose languages no installed model transcribes.
//
// A memo's languages are fixed at capture (ADR-0060). The resolver only hands it to a model that
// covers every one of them (`speechIdsCovering`); this decides what happens when none does:
//
// - nothing installed at all → wait, as before (the bubble offers setup);
// - a covering model is queued or downloading → wait for it;
// - captured in Phone mode → wait, with a visible reason (the phone's transcript would be final,
//   so only a covering phone model may write it);
// - captured in Both mode (or a row from before the mode column) → hand it to the desktop, which
//   finalises Both-mode memos anyway: `transcript_by = 'desktop_pending'`, exactly a memo
//   captured in Desktop mode (ADR-0050). Waiting would leave it untranscribed on the phone for
//   good when this build has no model for the language.
//
// Pure, so jest reaches it; `ai/pipeline.ts` acts on it and the Stream bubble shows its reason.

import { speechLanguageName, type TranscriptionMode } from '@tesseract/shared';

export type MemoSpeechAction =
  | { kind: 'run' }
  | { kind: 'wait'; reason: string }
  | { kind: 'desktop'; reason: string };

function names(languages: readonly string[]): string {
  const n = languages.map(speechLanguageName);
  return n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1] ?? ''}`;
}

/** The line a memo shows while it waits because no model on the phone covers its languages. */
export function uncoveredMemoReason(languages: readonly string[]): string {
  return `No model on this phone transcribes ${names(languages)}.`;
}

export function memoSpeechAction(input: {
  /** The memo's capture languages. */
  languages: readonly string[];
  /** A resolvable installed model covers every one of them. */
  covered: boolean;
  /** Any resolvable installed speech model at all. */
  anyInstalled: boolean;
  /** A queued or downloading speech model covers every one of them. */
  coveringQueued: boolean;
  modeAtCapture: TranscriptionMode;
}): MemoSpeechAction {
  if (input.covered) return { kind: 'run' };
  if (!input.anyInstalled) return { kind: 'wait', reason: 'No transcription model on this phone yet.' };
  const reason = uncoveredMemoReason(input.languages);
  if (input.coveringQueued) return { kind: 'wait', reason: `${reason} One is downloading.` };
  if (input.modeAtCapture === 'phone') return { kind: 'wait', reason };
  return { kind: 'desktop', reason: `${reason} The desktop transcribes it.` };
}

/** Whether one of the resolvable models (their language lists, in resolution order) covers a
 *  memo's languages: the bubble's per-memo readiness. */
export function coverageIncludes(coverage: readonly (readonly string[])[], languages: readonly string[]): boolean {
  return coverage.some((langs) => languages.every((lang) => langs.includes(lang)));
}
