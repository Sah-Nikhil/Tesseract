import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.31.20 (ADR-0050) — the transcribe step decides from the memo, not from the setting.
//
// The mode used to be read twice: at capture (for `desktop`) and again when the transcribe
// step wrote its mark (for `both` vs `phone`; `both` is retired since v0.37.2, ADR-0061). So a switch to `phone` while memos sat in
// the queue turned every one of them into final phone text with no desktop correction,
// which ADR-0050's "a mode change never rewrites memos already captured" forbids.
//
// `ai/pipeline.ts` imports native modules, so jest cannot reach it and the pure tests in
// `lib/transcription-mode.test.ts` cannot see which argument the pipeline passes. This
// reads the source instead. Without it the rule lives only in a comment, and a comment
// gets broken — breaking it is a one-word edit that nothing else fails on.
//
// Assertions go through `has(...)`: a failing `toContain` would print the whole file.

const MOBILE = join(import.meta.dir, "../../apps/mobile/src");

const pipeline = readFileSync(join(MOBILE, "ai/pipeline.ts"), "utf8");
const queries = readFileSync(join(MOBILE, "db/queries.ts"), "utf8");
const sync = readFileSync(join(MOBILE, "api/sync.ts"), "utf8");

const has = (source: string, snippet: string) => source.includes(snippet);

describe("v0_31_20 a memo's transcription mode is fixed when it is captured", () => {
  test("v0_31_20 the transcribe step reads the memo's mode, not the current setting", () => {
    // v0.37: the Incomplete mark is kept only in the memo's own mode.
    expect(has(pipeline, "keepsWavForRerun(row.modeAtCapture, true)")).toBe(true);
    // The live setting must not reach that decision again.
    expect(has(pipeline, "keepsWavForRerun(await currentTranscriptionMode()")).toBe(false);
  });

  test("v0_37_2 every phone transcript is written final: no draft mark comes from the mode any more", () => {
    // ADR-0061: Both is retired, so the apply names no owner (NULL) whatever the window.
    expect(has(pipeline, "applyTranscript(db, row.id, wrapPlainText(shown.text), null, shown.segments, shown.original)")).toBe(true);
    expect(has(pipeline, "const transcriptBy =")).toBe(false);
  });

  test("v0_31_20 the queue read carries the captured mode to the pipeline", () => {
    // v0.37: `speech_languages` (fixed at capture too) now follows it in the same SELECT.
    expect(has(queries, "transcription_mode_at_capture, speech_languages FROM objects WHERE pending_pipeline IS NOT NULL")).toBe(true);
    // NULL (a row from before the column) has to read as a mode, and
    // `parseTranscriptionMode` is the one place that turns anything unknown (and, since
    // v0.37.2, the retired `both`) into a mode — `phone`.
    expect(has(queries, "modeAtCapture: parseTranscriptionMode(row.transcription_mode_at_capture)")).toBe(true);
  });

  test("v0_31_20 the capture writes it", () => {
    // v0.37: `speech_languages` now follows it in the same INSERT.
    expect(has(queries, "transcript_by, transcription_mode_at_capture, speech_languages)")).toBe(true);
    expect(has(queries, "input.transcriptionModeAtCapture ?? null")).toBe(true);
  });

  test("v0_31_20 it is never pushed to the desktop", () => {
    // `api/sync.ts`'s `IncomingObject` literal IS the push allowlist (v0.12 D3): a
    // mobile-local column stays out of it by simply never being added. The desktop has no
    // such column and no use for one — it acts on each memo's `transcript_by`.
    expect(has(sync, "transcriptionModeAtCapture")).toBe(false);
    expect(has(sync, "transcription_mode_at_capture")).toBe(false);
  });
});
