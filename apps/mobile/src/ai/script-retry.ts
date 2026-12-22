import { settleScript, type ScriptCheck } from '@tesseract/shared';

// v0.37.1 (the user's decision of 2026-12-16): the phone's half of the script rule
// (`language-scripts.ts`), for any language, not only Hindi. The file keeps its first name.
//
// A transcript in a script none of the memo's languages use is decoded once more in the memo's
// language (only when the engine takes a language at all); one still wrong throws
// `WrongScriptError` ("Couldn't transcribe this memo in Hindi."), which fails the step at once
// with that message and stores nothing. The recording is kept for "Transcribe again".
// v0.37.2: `onCheck` hears how each wrong-script memo ended, for the count in Diagnostics.
export async function retryInMemoScript<
  T extends { transcript: string; detectedLanguage?: string; languageIgnored?: boolean; loadMs: number; computeMs: number },
>(
  languages: readonly string[],
  language: string,
  first: T,
  takesLanguage: (language: string) => boolean,
  run: (language: string) => Promise<T>,
  onCheck?: (check: ScriptCheck) => void,
): Promise<{ result: T; redecodedIn: string | null; languageIgnored: boolean; loadMs: number; computeMs: number }> {
  const settled = await settleScript(languages, language, first, takesLanguage, run, onCheck);
  const result = settled.transcript === settled.result.transcript ? settled.result : { ...settled.result, transcript: settled.transcript };
  return {
    result,
    redecodedIn: settled.redecodedIn,
    // Either pass rejecting its hint, for the timing log.
    languageIgnored: settled.runs.some((r) => r.languageIgnored === true),
    loadMs: settled.runs.reduce((n, r) => n + r.loadMs, 0),
    computeMs: settled.runs.reduce((n, r) => n + r.computeMs, 0),
  };
}
