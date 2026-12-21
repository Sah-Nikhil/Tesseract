// v0.37 — what the queue does with a memo whose languages no installed model transcribes.
//
// A memo's languages are fixed at capture (ADR-0060). The resolver only hands it to a model that
// covers every one of them (`speechIdsCovering`); this decides what happens when none does:
//
// - nothing installed at all → wait, as before (the bubble offers setup);
// - a covering model is queued or downloading → wait for it;
// - otherwise → wait, with a visible reason (the phone's transcript is final, so only a covering
//   phone model may write it).
//
// v0.37.2 (ADR-0061): until then a memo captured in Both mode was handed to the desktop instead
// (`transcript_by = 'desktop_pending'`). Both is retired and its queued memos are Phone-mode
// memos now (phone migration 23), so no memo is handed over (plan D3, pending the user).
//
// A waiting memo is not a dead end (fix round, review S2): its bubble says why and offers one
// tap into AI setup with the missing language already picked (`uncoveredMemoPrompt`); once a
// covering model is installed, the queue's next pass runs it as usual (`modelsGeneration()`).
// If D3 changes to a hand-off, only `memoSpeechAction` needs to return a hand-off again; the
// prompt then stays for the memos that wait (a covering download, no model at all).
//
// Pure, so jest reaches it; `ai/pipeline.ts` acts on it and the Stream bubble shows its reason.

import { SPEECH_LANGUAGES, speechLanguageName } from '@tesseract/shared';

export type MemoSpeechAction = { kind: 'run' } | { kind: 'wait'; reason: string };

function names(languages: readonly string[]): string {
  const n = languages.map(speechLanguageName);
  return n.length <= 1 ? n.join('') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1] ?? ''}`;
}

/** The line a memo shows while it waits because no model on the phone covers its languages. */
export function uncoveredMemoReason(languages: readonly string[]): string {
  return `No model for ${names(languages)} on this phone.`;
}

/** v0.37.2 fix round (review S2): what an uncovered memo's bubble says and offers. */
export interface UncoveredMemoPrompt {
  /** Why it waits ("No model for Hindi on this phone."). */
  reason: string;
  /** The one-tap action ("Add Hindi in AI setup", or "Open AI setup" when every language is
   *  already chosen there and setup has no model for it yet). */
  actionLabel: string;
  /** The memo's languages AI setup does not have chosen yet, to pre-select there (setup's
   *  display order); empty when nothing is missing. */
  addLanguages: string[];
}

/** The bubble's prompt for a memo no installed model covers, given the languages chosen in AI
 *  setup (`setupState.languages`). */
export function uncoveredMemoPrompt(
  memoLanguages: readonly string[],
  chosenLanguages: readonly string[],
): UncoveredMemoPrompt {
  const addLanguages = SPEECH_LANGUAGES.map((l) => l.code).filter(
    (code) => memoLanguages.includes(code) && !chosenLanguages.includes(code),
  );
  return {
    reason: uncoveredMemoReason(memoLanguages),
    actionLabel: addLanguages.length > 0 ? `Add ${names(addLanguages)} in AI setup` : 'Open AI setup',
    addLanguages,
  };
}

/** The route parameter that carries `addLanguages` to the AI setup screen (comma-separated). */
export const ADD_LANGUAGES_PARAM = 'addLanguages';

/** What the AI setup screen reads from that parameter: known language codes only, in setup's
 *  display order, each once. Anything else (a stale link, a typo) is ignored. */
export function parseAddLanguagesParam(raw: string | string[] | undefined): string[] {
  const given = (Array.isArray(raw) ? raw.join(',') : (raw ?? '')).split(',').map((c) => c.trim());
  return SPEECH_LANGUAGES.map((l) => l.code).filter((code) => given.includes(code));
}

/** The languages the setup screen shows picked: the chosen ones plus those the bubble asked to
 *  add, in display order. Nothing is stored until the user applies the setup. */
export function withLanguagesAdded(chosen: readonly string[], add: readonly string[]): string[] {
  return SPEECH_LANGUAGES.map((l) => l.code).filter((code) => chosen.includes(code) || add.includes(code));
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
}): MemoSpeechAction {
  if (input.covered) return { kind: 'run' };
  if (!input.anyInstalled) return { kind: 'wait', reason: 'No transcription model on this phone yet.' };
  const reason = uncoveredMemoReason(input.languages);
  if (input.coveringQueued) return { kind: 'wait', reason: `${reason} One is downloading.` };
  return { kind: 'wait', reason };
}

/** Whether one of the resolvable models (their language lists, in resolution order) covers a
 *  memo's languages: the bubble's per-memo readiness. */
export function coverageIncludes(coverage: readonly (readonly string[])[], languages: readonly string[]): boolean {
  return coverage.some((langs) => languages.every((lang) => langs.includes(lang)));
}
