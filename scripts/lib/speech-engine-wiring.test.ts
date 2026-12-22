// v0.37 — the transcribe step's wiring, which jest cannot reach (`ai/pipeline.ts` and
// `ai/transcription.ts` import native modules). The pure halves are tested in
// `apps/mobile/src/ai/stepAbort.test.ts`, `ai/setup/memoCoverage.test.ts` and
// `ai/setup/speechEngine.test.ts`; this reads the lines that connect them.
//
// Assertions go through `has(...)`: a failing `toContain` would print the whole file.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MOBILE = join(import.meta.dir, "../../apps/mobile/src");
// CRLF on a Windows checkout (core.autocrlf): compare on LF.
const read = (p: string) => readFileSync(join(MOBILE, p), "utf8").replace(/\r\n/g, "\n");
const pipeline = read("ai/pipeline.ts");
const transcription = read("ai/transcription.ts");
const engine = read("ai/setup/speechEngine.ts");
const has = (text: string, needle: string) => text.includes(needle);

describe("v0_37 speech engine wiring", () => {
  test("v0_37 the production registry's keys are the ones the routing tests use", () => {
    const block = /const PRODUCTION_SPEECH_ENGINES: SpeechEngineRegistry = \{([\s\S]*?)\n\}/.exec(transcription)?.[1] ?? "";
    const registered = [...block.matchAll(/'([a-z.]+\/[a-z-]+)':/g)].map((m) => m[1]).sort();
    const listed = /PRODUCTION_SPEECH_ENGINE_KEYS: readonly SpeechEngineKey\[\] = \[([^\]]*)\]/.exec(engine)?.[1] ?? "";
    const keys = [...listed.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
    expect(registered.length).toBeGreaterThan(0);
    expect(registered).toEqual(keys);
    // The lab-only transcribe.cpp module never enters production.
    expect(has(transcription, "TranscribeLab")).toBe(false);
  });

  test("v0_37 a memo is only resolved, readied and fallen back for its own languages", () => {
    expect(has(transcription, "resolveSpeechModel(languages)")).toBe(true);
    expect(has(transcription, "reportSpeechLoadFailed(model.candidate.id, e.message, languages)")).toBe(true);
    expect(has(pipeline, "covered: isSpeechReady(row.speechLanguages)")).toBe(true);
    // v0.37.2 (ADR-0061): an uncovered memo waits; nothing hands it to the desktop any more.
    expect(has(pipeline, "handMemoToDesktop")).toBe(false);
    expect(has(pipeline, "transcriptByAfterPhone")).toBe(false);
  });

  test("v0_37 the deadline aborts the step, and nothing is written after it", () => {
    expect(has(pipeline, "stepTimeoutReason(step, deadlineMs), () => abort.abort())")).toBe(true);
    // Every write after a model call is guarded.
    for (const write of ["await applyTranscript(", "await applyDecodedAudio(", "await applyMoldResult("]) {
      const at = pipeline.indexOf(write);
      expect(at).toBeGreaterThan(0);
      expect(pipeline.slice(Math.max(0, at - 120), at).includes("abort.throwIfAborted()")).toBe(true);
    }
    const wavDelete = pipeline.indexOf("await releaseWav(db, row.id, wavPath)", pipeline.indexOf("await applyTranscript("));
    expect(wavDelete).toBeGreaterThan(0);
    expect(pipeline.slice(pipeline.indexOf("await applyTranscript("), wavDelete).includes("abort.throwIfAborted()")).toBe(true);
    // In transcribeAudio: no promotion or timing after the deadline.
    const promote = transcription.indexOf("if (model.trial) reportSpeechLoaded(model.candidate.id)");
    expect(transcription.slice(Math.max(0, promote - 200), promote).includes("abort.throwIfAborted()")).toBe(true);
    // Both model steps queue behind the one-model gate.
    expect(has(pipeline, "modelGate.run(() =>\n            transcribeAudio(")).toBe(true);
    expect(has(pipeline, "modelGate.run(() => {")).toBe(true);
  });

  test("v0_37 transcribe.cpp runs through the production module in the pipeline and in the lab", () => {
    // Production: the registry entry calls the shared runner with the real module.
    // Nemotron and SraVaani (kind parakeet-tdt) share the one runner on the real module.
    expect(has(transcription, "'transcribe.cpp/nemotron-asr': TRANSCRIBE_CPP_ENGINE,")).toBe(true);
    expect(has(transcription, "'transcribe.cpp/parakeet-tdt': TRANSCRIBE_CPP_ENGINE,")).toBe(true);
    expect(has(transcription, "runTranscribeCpp(r, {\n      engine: transcribeCpp,")).toBe(true);
    // The lab measures the same runner on the same module, never the lab-only TranscribeLab.
    const lab = read("ai/setup/labEngines.ts");
    expect(has(lab, "await runTranscribeCpp(")).toBe(true);
    expect(has(lab, "engine: transcribeCpp,")).toBe(true);
    expect(has(lab, "requireOptionalNativeModule")).toBe(false);
    // The device check declares transcribe.cpp from info() (loads nothing), never version().
    const device = read("ai/setup/deviceCheck.ts");
    expect(has(device, "transcribeCpp.info()")).toBe(true);
    expect(has(device, "transcribeCpp.version(")).toBe(false);
  });

  test("v0_37 a Phone-mode transcript cut short is saved with its mark, the WAV kept, before the normal apply", () => {
    const branch = pipeline.indexOf("if (incomplete && keepsWavForRerun(row.modeAtCapture, true)) {");
    const markWrite = pipeline.indexOf(
      // v0.37.1: the shown words, lines and original (`recognizerTranscript`).
      "await applyIncompleteTranscript(\n              db,\n              row.id,\n              wrapPlainText(shown.text),\n              shown.segments,\n              INCOMPLETE_TRANSCRIPT_REASON,\n              shown.original,",
    );
    const normalApply = pipeline.indexOf("await applyTranscript(");
    // The normal path's release; the mark branch releases only when the WAV is no longer needed.
    // Both through `releaseWav`, never a bare delete (review of 2026-12-09, B1).
    const wavDelete = pipeline.indexOf("await releaseWav(db, row.id, wavPath)", normalApply);
    const markBranch = pipeline.slice(markWrite, normalApply);
    expect(markBranch.includes("if (!wavStillNeeded) await releaseWav(db, row.id, wavPath)")).toBe(true);
    expect(branch).toBeGreaterThan(0);
    expect(markWrite).toBeGreaterThan(branch);
    // Guarded like every write after a model call, and it returns before the apply and the delete.
    expect(pipeline.slice(branch, markWrite).includes("abort.throwIfAborted()")).toBe(true);
    const afterMark = pipeline.slice(markWrite, normalApply);
    expect(afterMark.includes("return")).toBe(true);
    expect(markWrite).toBeLessThan(normalApply);
    expect(normalApply).toBeLessThan(wavDelete);
  });

  test("v0_37 an engine called wrongly falls back to another runtime in the same job, logged; bad audio fails at once", () => {
    const branch = transcription.indexOf("if (e instanceof EngineCallError) {");
    expect(branch).toBeGreaterThan(0);
    const body = transcription.slice(branch, transcription.indexOf("} else {", branch));
    expect(body.includes("resolveSpeechOnOtherRuntime(languages, model.candidate)")).toBe(true);
    expect(body.includes("engineFallback = { from: model.candidate.id, error: e.message }")).toBe(true);
    expect(body.includes("run = await runSpeech(model.candidate, model.path, wavPath, language, abort)")).toBe(true);
    // No slot verdict for the model that failed: it is not at fault.
    expect(body.includes("reportSpeechLoadFailed")).toBe(false);
    expect(transcription.includes("...(engineFallback ? { fellBackFrom: engineFallback.from, engineError: engineFallback.error } : {})")).toBe(true);
    // The deadline still wins over the fallback: the abort check comes first in the catch.
    const catchAt = transcription.lastIndexOf("} catch (e) {", branch);
    expect(transcription.slice(catchAt, branch).includes("if (isStepAborted(e) || abort.aborted) throw e")).toBe(true);
    expect(pipeline.includes("const { stage, delayMs } = stageAfterFailure(row.stage, isTerminalStepError(e))")).toBe(true);
  });
});
