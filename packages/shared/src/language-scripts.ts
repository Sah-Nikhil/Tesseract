/**
 * v0.37.1 — a memo's transcript must be written in the script of one of the languages it was
 * captured in. Whisper picks among about a hundred languages when it detects, and wrote a plain
 * Hindi memo as Urdu in Arabic script (device run F2, 2026-12-16), which nothing downstream can
 * read: the romanizer, the loanword matcher and the learned spellings all start from Devanagari.
 *
 * The data — each language's scripts, each script's letters, and the languages Whisper detects in
 * place of a chosen one — is `packages/shared/speech/language-scripts.json`, read here and by the
 * desktop (`ai::scripts`). `packages/shared/speech/script-cases.json` holds the cases both run,
 * so the two devices decide alike.
 *
 * The rule, after every decode on either device:
 * 1. The transcript's dominant script (`dominantScript`) is one of the memo's languages' scripts
 *    (`scriptFits`): keep it.
 * 2. Otherwise decode once more, forced to `redecodeLanguage`.
 * 3. Still wrong: `convertScript` gets one chance (none exists yet; see the v0.37.1 plan).
 * 4. Still wrong: nothing is stored, and the memo says `wrongScriptMessage(failureLanguage(…))`
 *    with "Transcribe again". The recording is kept.
 */
import table from '../speech/language-scripts.json';

/** ISO 15924 for a letter in none of the table's scripts. */
export const UNKNOWN_SCRIPT = 'Zzzz';

interface LanguageEntry {
  code: string;
  name: string;
  scripts: string[];
}

const LANGUAGES: readonly LanguageEntry[] = table.languages;
const STAND_INS = table.detectionStandIns as Record<string, string>;

/** Each script's letters as inclusive code-point ranges, in the table's order. */
const SCRIPT_RANGES: readonly (readonly [string, readonly (readonly [number, number])[]])[] = table.scripts.map(
  ({ script, ranges }) => [
    script,
    ranges.map((r) => {
      const [from, to] = r.split('-');
      return [parseInt(from ?? '', 16), parseInt(to ?? '', 16)] as const;
    }),
  ],
);

const entry = (code: string): LanguageEntry | undefined => LANGUAGES.find((l) => l.code === code);

/** The codes the table knows, in its order (the same as `SPEECH_LANGUAGES`; a test keeps them equal). */
export const LANGUAGE_SCRIPT_CODES: readonly string[] = LANGUAGES.map((l) => l.code);

/** The table's name for a language, for the failure message. */
export function scriptTableName(code: string): string {
  return entry(code)?.name ?? code;
}

/** The scripts a language is written in; an unknown code has none. */
export function languageScripts(code: string): readonly string[] {
  return entry(code)?.scripts ?? [];
}

/** Languages Whisper detects in place of a chosen one (`ur` → `hi`), as [detected, chosen] pairs. */
export const SPEECH_LANGUAGE_STAND_INS: readonly (readonly [string, string])[] = Object.entries(STAND_INS);

const LETTER = /\p{Alphabetic}/u;

/** The script a letter belongs to, or `UNKNOWN_SCRIPT`. */
function scriptOf(codePoint: number): string {
  for (const [script, ranges] of SCRIPT_RANGES) {
    if (ranges.some(([from, to]) => codePoint >= from && codePoint <= to)) return script;
  }
  return UNKNOWN_SCRIPT;
}

/**
 * The script most of the text's letters are in (`UNKNOWN_SCRIPT` when those letters are in no
 * listed script), or null when it has no letters. A tie goes to the script listed first.
 */
export function dominantScript(text: string): string | null {
  const counts = new Map<string, number>();
  for (const ch of text) {
    if (!LETTER.test(ch)) continue;
    const script = scriptOf(ch.codePointAt(0) ?? 0);
    counts.set(script, (counts.get(script) ?? 0) + 1);
  }
  let best: string | null = null;
  let bestCount = 0;
  for (const script of [...SCRIPT_RANGES.map(([s]) => s), UNKNOWN_SCRIPT]) {
    const n = counts.get(script) ?? 0;
    if (n > bestCount) {
      best = script;
      bestCount = n;
    }
  }
  return best;
}

/** The known capture languages, in table order; none (a memo from before languages existed) is English. */
function memoLanguages(languages: readonly string[]): string[] {
  const known = LANGUAGE_SCRIPT_CODES.filter((c) => languages.includes(c));
  return known.length > 0 ? known : ['en'];
}

/** Every script the memo's languages are written in. */
export function allowedScripts(languages: readonly string[]): string[] {
  return [...new Set(memoLanguages(languages).flatMap((c) => languageScripts(c)))];
}

/** Whether a transcript is in one of the memo's scripts. Text with no letters fits (there is
 *  nothing in a wrong script; `isSpeech` judges whether it is speech at all). */
export function scriptFits(transcript: string, languages: readonly string[]): boolean {
  const script = dominantScript(transcript);
  return script === null || allowedScripts(languages).includes(script);
}

/** `code` when the memo was captured in it, else the chosen language it stands in for, else null. */
export function allowedOrStandIn(code: string, languages: readonly string[]): string | null {
  const chosen = memoLanguages(languages);
  if (chosen.includes(code)) return code;
  const standIn = STAND_INS[code];
  return standIn !== undefined && chosen.includes(standIn) ? standIn : null;
}

/**
 * The language to decode a wrong-script transcript again in, or null (it fits, or there is
 * nothing new to try). `used` is the language the first decode ran in (`'auto'` when detected);
 * `detected` what the engine says it heard, when it says.
 *
 * In order: the best-ranked of the memo's non-English languages written in a script English is
 * not (Hindi → Devanagari); else the detected language, when it is one of the memo's own or
 * stands in for one. Never the language the first decode was already forced to.
 */
export function redecodeLanguage(
  languages: readonly string[],
  used: string,
  detected: string | null | undefined,
  transcript: string,
): string | null {
  if (scriptFits(transcript, languages)) return null;
  const chosen = memoLanguages(languages);
  const english = languageScripts('en');
  const otherScript = chosen.find((c) => c !== 'en' && languageScripts(c).some((s) => !english.includes(s)));
  const heard = (detected ?? '').trim().toLowerCase();
  const fromDetection = heard !== '' && heard !== 'auto' ? allowedOrStandIn(heard, languages) : null;
  for (const target of [otherScript, fromDetection]) {
    if (target && target !== used) return target;
  }
  return null;
}

/** The language a wrong-script failure names: the re-decode's, else the forced one, else the
 *  memo's first non-English language, else English. */
export function failureLanguage(languages: readonly string[], used: string, redecodedIn: string | null): string {
  if (redecodedIn) return redecodedIn;
  if (used !== 'auto' && used !== '') return used;
  return memoLanguages(languages).find((c) => c !== 'en') ?? 'en';
}

const WRONG_SCRIPT_PREFIX = "Couldn't transcribe this memo in ";

/** What a memo shows when its transcript stayed in the wrong script. The desktop builds the same
 *  words (`ai::scripts::wrong_script_message`). */
export function wrongScriptMessage(code: string): string {
  return `${WRONG_SCRIPT_PREFIX}${scriptTableName(code)}.`;
}

/** Whether a stored failure reason is `wrongScriptMessage`'s. */
export function isWrongScriptMessage(reason: string | null | undefined): boolean {
  return typeof reason === 'string' && reason.startsWith(WRONG_SCRIPT_PREFIX);
}

/** The desktop's half of step 4: among a memo's failed jobs (`failed_jobs_for_object`), the
 *  message of a transcription that stayed in the wrong script, or null. */
export function wrongScriptJobMessage(jobs: readonly { jobType: string; lastError: string | null }[] | undefined): string | null {
  const job = (jobs ?? []).find((j) => j.jobType === 'transcribe' && isWrongScriptMessage(j.lastError));
  return job?.lastError ?? null;
}

/**
 * Step 3's hook: the transcript rewritten from `fromScript` into `toLanguage`'s script, or null.
 * No converter exists yet, so every pair is null; the plan (`docs/plans/v0.37.1-hindi-latin-script.md`)
 * records what one must do. Converted text is used as the transcript, so it then goes through the
 * romanizer, the loanword matcher and the learned spellings like any native one.
 */
export function convertScript(_text: string, _fromScript: string, _toLanguage: string): string | null {
  return null;
}

/** One decode's result, as `settleScript` reads it. */
export interface ScriptDecode {
  transcript: string;
  detectedLanguage?: string;
  /** The engine ignored the language it was given (transcribe.cpp's rejected hint); diagnostics
   *  only: the script decides. */
  languageIgnored?: boolean;
}

/** The memo's transcript is still in the wrong script: nothing is stored, the message is shown. */
export class WrongScriptError extends Error {
  constructor(readonly language: string) {
    super(wrongScriptMessage(language));
    this.name = 'WrongScriptError';
  }
}

/**
 * How a memo whose first decode came out in the wrong script ended (the user's decision of
 * 2026-12-21: count each one, to decide whether the script converter is worth building):
 * `redecoded` — the second decode, in the memo's language, fitted; `converted` — `convertScript`
 * rewrote it; `failed` — "Couldn't transcribe this memo in …", nothing stored.
 */
export type ScriptCheckOutcome = 'redecoded' | 'converted' | 'failed';

/** One wrong-script memo, as `settleScript` reports it. Never sent for a first decode that fits. */
export interface ScriptCheck {
  outcome: ScriptCheckOutcome;
  /** The first decode's dominant script (`Arab` for Hindi heard as Urdu); null with no letters. */
  firstScript: string | null;
  /** The language the memo ended in, or was reported as failing in. */
  language: string;
}

/**
 * The rule end to end for one memo: keep `first` when it fits; else decode again with `run` in
 * `redecodeLanguage` (only when `canRedecode(target)`: an engine that takes no language would run
 * the same decode again); else try `convertScript`; else throw `WrongScriptError`. Returns the
 * decode to keep, its (possibly converted) transcript, and the language it was re-decoded in.
 * `onCheck` hears how a wrong-script memo ended, before the return or the throw; a listener that
 * throws is ignored, since counting must never change a transcript.
 */
export async function settleScript<T extends ScriptDecode>(
  languages: readonly string[],
  used: string,
  first: T,
  canRedecode: (language: string) => boolean,
  run: (language: string) => Promise<T>,
  onCheck?: (check: ScriptCheck) => void,
): Promise<{ result: T; transcript: string; redecodedIn: string | null; runs: T[] }> {
  if (scriptFits(first.transcript, languages)) return { result: first, transcript: first.transcript, redecodedIn: null, runs: [first] };
  const firstScript = dominantScript(first.transcript);
  const report = (outcome: ScriptCheckOutcome, language: string) => {
    try {
      onCheck?.({ outcome, firstScript, language });
    } catch {
      // Counting is diagnostics only.
    }
  };
  const target = redecodeLanguage(languages, used, first.detectedLanguage, first.transcript);
  let last = first;
  const runs = [first];
  if (target && canRedecode(target)) {
    const retry = await run(target);
    runs.push(retry);
    // Kept on fit alone, like the first decode: an engine that rejected the hint (transcribe.cpp)
    // and still wrote the memo's script wrote what the rule asks for.
    if (scriptFits(retry.transcript, languages)) {
      report('redecoded', target);
      return { result: retry, transcript: retry.transcript, redecodedIn: target, runs };
    }
    last = retry;
  }
  const language = failureLanguage(languages, used, target && canRedecode(target) ? target : null);
  const from = dominantScript(last.transcript);
  const converted = from ? convertScript(last.transcript, from, language) : null;
  if (converted !== null && scriptFits(converted, languages)) {
    report('converted', language);
    return { result: last, transcript: converted, redecodedIn: last === first ? null : target, runs };
  }
  report('failed', language);
  throw new WrongScriptError(language);
}
