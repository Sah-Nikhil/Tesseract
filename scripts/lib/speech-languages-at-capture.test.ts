import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LANGUAGE_SCRIPT_CODES, scriptTableName } from "../../packages/shared/src/language-scripts";
import { SPEECH_LANGUAGES } from "../../packages/shared/src/speech-setup";

// v0.37 (ADR-0060) — a voice memo's speech languages are fixed when it is captured, the phone
// transcribes in them, and the desktop finalises in them.
//
// The same shape as `mode-at-capture.test.ts` (v0.31.20), with one difference: these ARE
// pushed. Read from the live setting, a language change while memos sat in the queue would
// transcribe them in the new languages; and a desktop that never heard of them would finalise
// a Hindi memo in forced English, i.e. replace the Hindi words with an English translation.
//
// `ai/pipeline.ts`, `ai/transcription.ts` and `db/queries.ts` import native modules, so jest
// cannot reach them; the pure half is tested in `apps/mobile/src/db/speechLanguages.test.ts`
// and the Rust half in `ai::transcribe`. This reads the wiring between them.
//
// Assertions go through `has(...)`: a failing `toContain` would print the whole file.

const ROOT = join(import.meta.dir, "../..");
const MOBILE = join(ROOT, "apps/mobile/src");
const RUST = join(ROOT, "apps/desktop/src-tauri/src");

const read = (path: string) => readFileSync(path, "utf8");
const pipeline = read(join(MOBILE, "ai/pipeline.ts"));
const transcription = read(join(MOBILE, "ai/transcription.ts"));
const queries = read(join(MOBILE, "db/queries.ts"));
const sync = read(join(MOBILE, "api/sync.ts"));
const transcribeRs = read(join(RUST, "ai/transcribe.rs"));
const jobsRs = read(join(RUST, "jobs/mod.rs"));
const timingsRs = read(join(RUST, "memo_timings.rs"));
const objectsRs = read(join(RUST, "commands/objects.rs"));
const scriptsRs = read(join(RUST, "ai/scripts.rs"));
const scriptsTs = read(join(ROOT, "packages/shared/src/language-scripts.ts"));
const scriptRetry = read(join(MOBILE, "ai/script-retry.ts"));
const speechErrors = read(join(MOBILE, "ai/speechErrors.ts"));

const has = (source: string, snippet: string) => source.includes(snippet);

describe("v0_37 a memo's speech languages are fixed when it is captured", () => {
  test("v0_37 the capture writes them", () => {
    expect(has(queries, "transcript_by, transcription_mode_at_capture, speech_languages)")).toBe(true);
    expect(
      has(queries, "speechLanguagesColumn(input.speechLanguages ?? (await currentSpeechLanguages()))"),
    ).toBe(true);
  });

  test("v0_37 the queue read carries them to the pipeline, NULL as English", () => {
    expect(has(queries, "transcription_mode_at_capture, speech_languages FROM objects WHERE pending_pipeline IS NOT NULL")).toBe(true);
    expect(has(queries, "speechLanguages: memoSpeechLanguages(row.speech_languages)")).toBe(true);
  });

  test("v0_37 the transcribe step decodes in the memo's languages, not the setting", () => {
    expect(has(pipeline, "languages: row.speechLanguages,")).toBe(true);
    // v0.37: the memo's languages are cleaned once and used for resolution and decode alike.
    expect(has(transcription, "const languages = parseSpeechLanguages(opts.languages)")).toBe(true);
    expect(has(transcription, "const language = speechDecodeLanguage(languages)")).toBe(true);
    // The live setting must not reach the decode again.
    expect(has(transcription, "setupStore.get().languages")).toBe(false);
  });

  test("v0_37 they are pushed to the desktop", () => {
    // `api/sync.ts`'s `IncomingObject` literal IS the push allowlist (v0.12 D3).
    expect(has(sync, "...pushedSpeechLanguages(obj.type, obj.speechLanguagesColumn),")).toBe(true);
    // v0.37 (review N-a): `transcript_edited_at` follows it in the same read.
    expect(has(queries, ", speech_languages, transcript_edited_at FROM objects WHERE needs_push = 1")).toBe(true);
  });
});

describe("v0_37 the desktop finalises a memo in its speech languages", () => {
  test("v0_37 the push is stored, and an omitted field never clears it", () => {
    expect(has(objectsRs, "speech_languages = COALESCE(excluded.speech_languages, objects.speech_languages)")).toBe(true);
  });

  test("v0_37 the transcript and the timing pass both send the memo's language", () => {
    // v0.37.1 (F2): the memo's known languages, from which `Transcriber::memo_language` picks.
    expect(has(jobsRs, "memo_languages(conn, obj_id)?")).toBe(true);
    expect(has(transcribeRs, "= match self.transcribe_by(pcm, &language).await {")).toBe(true);
    expect(has(timingsRs, "t.transcribe_timed(&pcm, &language).await?")).toBe(true);
    expect(has(transcribeRs, 'fields.push(("language", language.to_string()));')).toBe(true);
  });

  test("v0_37 the desktop knows exactly the languages the phone offers", () => {
    // whisper-server does not check a request's `language`, so the desktop sends only codes
    // it knows. A language added on the phone and not here would silently decode in English.
    const m = transcribeRs.match(/pub const SPEECH_LANGUAGE_CODES: \[&str; \d+\] = \[([^\]]*)\];/);
    expect(m).not.toBeNull();
    const rust = [...(m?.[1] ?? "").matchAll(/"([a-z]+)"/g)].map((x) => x[1]);
    expect(rust).toEqual(SPEECH_LANGUAGES.map((l) => l.code));
  });
});

// v0.37.1 (device run F2, 2026-12-16): a plain Hindi memo with English + Hindi chosen came out as
// Urdu in Arabic script on the desktop. Neither device may leave a memo in a language it was not
// captured in.
describe("v0_37_1 a memo with several languages is decoded in one of them", () => {
  test("v0_37_1 the desktop and the phone read one script table", () => {
    // One JSON file holds each language's scripts, the script ranges and the detection stand-ins;
    // neither side keeps a copy of its own.
    expect(has(scriptsRs, 'include_str!("../../../../../packages/shared/speech/language-scripts.json")')).toBe(true);
    expect(has(scriptsTs, "import table from '../speech/language-scripts.json';")).toBe(true);
    expect(has(transcribeRs, "SPEECH_LANGUAGE_STAND_INS")).toBe(false);
    // The table knows exactly the languages setup offers, by the same names (the failure message).
    expect(LANGUAGE_SCRIPT_CODES).toEqual(SPEECH_LANGUAGES.map((l) => l.code));
    for (const l of SPEECH_LANGUAGES) expect(scriptTableName(l.code)).toBe(l.name);
  });

  test("v0_37_1 the desktop's transcript and timing pass detect among the memo's languages", () => {
    expect(has(jobsRs, "t.transcribe_memo(&pcm, &languages).await")).toBe(true);
    // v0.37.2: the wrong-script count is recorded before the result is used.
    expect(has(jobsRs, 'record_check(app, "script", SCRIPT_CHECKS_FILE, &script_check_line(obj_id, &languages, check, now_ms()));')).toBe(true);
    // v0.37.2 (2026-12-22): unsure English is checked against the memo's other language, and the
    // check is recorded, or a Hindi memo heard as English is silently an English paraphrase again.
    expect(has(transcribeRs, "settle_language(&body, allowed, picked, |language| self.infer(pcm, heard_fields(language))).await")).toBe(true);
    expect(has(jobsRs, 'record_check(app, "language", LANGUAGE_CHECKS_FILE, &language_check_line(obj_id, &languages, check, now_ms()));')).toBe(true);
    expect(has(jobsRs, "let (transcript, language) = decode.settled?;")).toBe(true);
    expect(has(timingsRs, "t.timing_language(&pcm, &languages,")).toBe(true);
    // Neither sends the memo's bare decode rule ('auto' for several) any more.
    expect(has(jobsRs, "t.transcribe(&pcm, &language)")).toBe(false);
    expect(has(timingsRs, "memo_decode_language")).toBe(false);
  });

  test("v0_37_1 the phone checks every decode's script before keeping it", () => {
    expect(has(transcription, "detectedLanguage: result.language")).toBe(true);
    expect(has(transcription, "const retry = await retryInMemoScript(")).toBe(true);
    expect(has(transcription, "(target) => takesLanguage(resolved.candidate, target),")).toBe(true);
    // v0.37.2: each wrong-script memo is counted for Diagnostics.
    expect(has(transcription, "recordScriptCheck({ ...check, memoId, at: Date.now(), languages: [...languages] })")).toBe(true);
    expect(has(transcription, "runSpeech(resolved.candidate, resolved.path, wavPath, target, abort)")).toBe(true);
    expect(has(transcription, "run = retry.result")).toBe(true);
    expect(has(scriptRetry, "await settleScript(languages, language, first, takesLanguage, run, onCheck)")).toBe(true);
    // A transcript still in the wrong script ends the step at once, with its message stored.
    expect(has(speechErrors, "e instanceof WrongScriptError")).toBe(true);
  });

  test("v0_37_1 the desktop checks the transcript's script and fails a wrong one at once", () => {
    expect(
      has(transcribeRs, "crate::ai::scripts::settle_script_checked(&judged, &language, transcript, None, |again| self.transcribe(pcm, again)).await"),
    ).toBe(true);
    // v0.40: `judged` is the memo's own languages, plus English only when the Hindi engine wrote it.
    expect(has(transcribeRs, "let judged = scripts_judged(allowed, lines.is_some());")).toBe(true);
    expect(has(transcribeRs, 'if by_hindi_engine && !judged.contains(&"en") {')).toBe(true);
    expect(has(jobsRs, "crate::ai::scripts::is_wrong_script_message(e)")).toBe(true);
  });
});
