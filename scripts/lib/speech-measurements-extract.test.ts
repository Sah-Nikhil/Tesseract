// v0.37 — every number in SPEECH_MEASUREMENTS comes from a recorded lab run.
//
// The raw runs are gitignored (`tmp/ai-setup-benchmark/`); their inputs are checked in as
// `docs/research/voice-transcription/phone-lab-2026-12-rows.json` (raw-run SHA-256, per-clip
// compute / audio / load, word edits, the scorer's hash). This recomputes each row from those
// per-clip inputs by the extract's own `rules` and compares it with the shipped row, so a row
// edited by hand, or a rule changed on one side only, fails here.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  isTranscribeCppProductionBuild,
  SPEECH_CANDIDATES,
  SPEECH_MEASUREMENTS,
  TRANSCRIBE_CPP_LAB_BUILD,
  transcribeCppProductionBuild,
  WHISPER_RN_BUILD,
  type SpeechMeasurement,
} from "../../packages/shared/src/speech-setup";

interface Clip {
  clip: string;
  group: string;
  kind: string;
  audioSeconds: number | null;
  loadMs: number | null;
  computeMs: number | null;
  peakRssBytes: number | null;
  skipped: string | null;
  error: string | null;
  wordEdits?: number;
  refWords?: number;
  /** Hindi speech clips: the same edits with both sides in Latin letters, as the app shows them. */
  latinWordEdits?: number;
  latinRefWords?: number;
  silenceWords?: number;
  /** Production-module rows only: the build that ran, and a decode that stopped early. */
  runtimeBuild?: string | null;
  partial?: boolean;
  /** transcribe.cpp clips: the engine ignored the language it was sent (lab-10 rows predate
   *  `hintSent`; there the language was always sent). */
  languageIgnored?: boolean;
  /** Lab-11 on: the hint mode the clip ran with, and the exact hint string sent (null = none). */
  languageHint?: string;
  hintSent?: string | null;
  /** 2026-12-23 on, transcribe.cpp: how many pieces the clip was cut into (1 = whole). */
  pieces?: number;
}
interface Run {
  file: string;
  sha256: string;
  clips: Clip[];
}
interface Row {
  candidateId: string;
  /** With `candidateId`, the row's key: one candidate can have a lab row and production rows. */
  runtimeBuild: string;
  /** Production transcribe.cpp rows: the language-hint mode, also part of the key (2026-12-10). */
  languageHint?: string;
  scored: Run & { meta: string; metaSha256: string; chip: string; ramGb: number; maxWholeSeconds?: number; maxPieceSeconds?: number };
  speedRuns: Run[];
  /** A larger clip set, for word error only (2026-12-23: Hindi and Indian-accented English). */
  accuracy?: Run & { metaSha256: string; chip: string; ramGb: number; modelSha256: string; fixtures: { split: string; sha256: string } };
  /** Five more languages: word error, and the full-window speed of each where it has enough long clips. */
  languages?: Run & { metaSha256: string; chip: string; ramGb: number };
}
interface Extract {
  rules: { fullWindowMinSeconds: number };
  scorer: { sha256: string };
  rows: Row[];
  /** Production rows from before the app cut memos into pieces: history, ranked by nothing. */
  supersededRows?: Row[];
  /** Measured models with no catalog candidate, recorded by the same rules and read by nothing
   *  that ranks. Empty since SraVaani 1.0 was hosted and catalogued (2026-12-09). */
  uncataloguedRows: (Row & { labModelId: string; derived: { werPctByLanguage: Record<string, number>; silenceWords: number } })[];
}

const ROOT = join(import.meta.dir, "../..");
const extract = JSON.parse(
  readFileSync(join(ROOT, "docs/research/voice-transcription/phone-lab-2026-12-rows.json"), "utf8"),
) as Extract;
const MIN_S = extract.rules.fullWindowMinSeconds;

/**
 * Rows of a build the app no longer ships. The extract is a record of what was measured, so they
 * stay in it, but nothing ranks them. The i8mm build was removed on 2026-12-10 (slower than
 * dotprod on this phone, same transcripts); its lab-10 rows are the only retired ones.
 */
const RETIRED_BUILD_SUFFIX = "+armv8.2-a.fp16.dotprod.i8mm";
const retired = (r: Row) => r.runtimeBuild.endsWith(RETIRED_BUILD_SUFFIX);
const shippedRows = extract.rows.filter((r) => !retired(r));

const ran = (c: Clip) => c.computeMs !== null && !c.skipped && !c.error;
/** Speed and load count only decodes that ran to the end (a stopped-early clip did less work). */
const timed = (c: Clip) => ran(c) && !c.partial;
/** (candidate, build, hint mode): hint-on and hint-off rows of one build are separate rows. */
const key = (x: { candidateId: string; runtimeBuild: string; languageHint?: string }) =>
  `${x.candidateId} @ ${x.runtimeBuild}${x.languageHint ? ` # hint=${x.languageHint}` : ""}`;
/**
 * The hint mode a clip actually ran with, from what it recorded (review of 2026-12-10, N2), or
 * null when the clip says nothing (it did not run). Lab-11 clips record the string sent
 * (`hintSent`, null = none) and their mode; lab-10 clips predate that and always sent the decode
 * language, so there `languageIgnored: true` (the engine dropped it) is `none` in effect and
 * `false` is `native`.
 */
function clipHintMode(c: Clip): "native" | "none" | "mismatch" | null {
  if (!ran(c)) return null;
  if (c.hintSent !== undefined) {
    const sent = c.hintSent === null ? "none" : c.languageIgnored === true ? "none" : "native";
    if (c.languageHint !== undefined && c.languageHint !== sent && !(c.languageHint === "native" && sent === "none")) {
      return "mismatch";
    }
    return sent;
  }
  if (c.languageIgnored === undefined) return null;
  return c.languageIgnored ? "none" : "native";
}
/** The builds a shipped row may name: whisper.rn's, the lab-only transcribe.cpp module's
 *  (provenance), or a production transcribe.cpp build (never `+override`). */
function buildAllowed(m: SpeechMeasurement): boolean {
  if (m.runtime === "whisper.rn") return m.runtimeBuild === WHISPER_RN_BUILD;
  return m.runtimeBuild === TRANSCRIBE_CPP_LAB_BUILD || isTranscribeCppProductionBuild(m.runtimeBuild);
}
/** Every run of a row. */
const runsOf = (r: Row): Run[] => [r.scored, ...r.speedRuns, ...(r.accuracy ? [r.accuracy] : []), ...(r.languages ? [r.languages] : [])];
/**
 * A row's word error for one `werPctByLanguage` key: from the accuracy or the languages run where
 * one of them holds the group, else from the scored run. Hindi is counted in Latin letters (the extract's
 * `rules.latinHindi`): a model that writes "television" where the reference has टेलीविज़न heard it.
 */
function wordError(r: Row, group: string): number | null {
  const scoredIn = (clips: Clip[]) => clips.filter((c) => c.group === group && c.wordEdits !== undefined);
  const large = scoredIn([...(r.accuracy?.clips ?? []), ...(r.languages?.clips ?? [])]);
  const clips = large.length > 0 ? large : scoredIn(r.scored.clips);
  const [edits, words] = group === "hi" ? (["latinWordEdits", "latinRefWords"] as const) : (["wordEdits", "refWords"] as const);
  if (clips.length === 0 || clips.some((c) => c[edits] === undefined || c[words] === undefined)) return null;
  const sum = (k: "wordEdits" | "refWords" | "latinWordEdits" | "latinRefWords") => clips.reduce((a, c) => a + (c[k] ?? 0), 0);
  return Math.round((1000 * sum(edits)) / sum(words)) / 10;
}
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};
/** compute ÷ audio over the speech clips of `groups` with at least MIN_S of audio. */
function rtf(clips: Clip[], groups: string[]): number | null {
  const sel = clips.filter((c) => timed(c) && c.kind !== "silence" && groups.includes(c.group) && (c.audioSeconds ?? 0) >= MIN_S);
  const audio = sel.reduce((a, c) => a + (c.audioSeconds ?? 0), 0);
  return audio > 0 ? sel.reduce((a, c) => a + (c.computeMs ?? 0), 0) / 1000 / audio : null;
}

describe("v0_37 SPEECH_MEASUREMENTS match the checked-in lab extract", () => {
  test("v0_37 one extract row per shipped row, hashes and device recorded", () => {
    expect(extract.scorer.sha256).toMatch(/^[0-9a-f]{64}$/);
    // Keyed by (candidate, build): a lab row and per-variant production rows coexist.
    expect(shippedRows.map(key).sort()).toEqual(SPEECH_MEASUREMENTS.map(key).sort());
    expect(new Set(extract.rows.map(key)).size).toBe(extract.rows.length);
    for (const r of extract.rows) {
      // Every clip of a production row is from that exact build.
      for (const run of runsOf(r)) {
        for (const c of run.clips) if (c.runtimeBuild) expect(c.runtimeBuild).toBe(r.runtimeBuild);
      }
      expect(r.scored.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(r.scored.metaSha256).toMatch(/^[0-9a-f]{64}$/);
      for (const s of r.speedRuns) expect(s.sha256).toMatch(/^[0-9a-f]{64}$/);
      if (retired(r)) continue;
      const m = SPEECH_MEASUREMENTS.find((x) => key(x) === key(r));
      expect(m?.hardware).toEqual({ chip: r.scored.chip, ramGb: r.scored.ramGb });
      expect(m?.source).toContain(r.scored.file);
    }
  });

  for (const m of SPEECH_MEASUREMENTS) {
    test(`v0_37 ${key(m)}: error, silence, peak, load and full-window speed recompute from the clips`, () => {
      const r = extract.rows.find((x) => key(x) === key(m));
      if (!r) throw new Error(`no extract row for ${m.candidateId}`);
      const clips = r.scored.clips;
      for (const [lang, wer] of Object.entries(m.werPctByLanguage)) {
        expect(wordError(r, lang)).toBe(wer);
      }
      const silence = clips.reduce((a, c) => a + (c.silenceWords ?? 0), 0);
      expect(m.inventsWordsOnSilence).toBe(silence > 0);
      expect(m.peakRssBytes).toBe(Math.max(...clips.filter((c) => ran(c) && c.peakRssBytes !== null).map((c) => c.peakRssBytes as number)));

      const runs = r.speedRuns.length > 0 ? r.speedRuns : [r.scored];
      const load = median(runs.map((run) => median(run.clips.filter(timed).map((c) => c.loadMs ?? 0))));
      expect(m.coldLoadMs).toBe(Math.round(load));
      const pooled = median(runs.map((run) => rtf(run.clips, ["en", "hi"])).filter((x): x is number => x !== null));
      expect(m.computeRtfFull).toBeCloseTo(pooled, 3);
      for (const [lang, value] of Object.entries(m.computeRtfFullByLanguage ?? {})) {
        const own = r.languages?.clips.some((c) => c.group === lang) ? [r.languages] : runs;
        const per = median(own.map((run) => rtf(run.clips, [lang])).filter((x): x is number => x !== null));
        expect(value).toBeCloseTo(per, 3);
      }
      expect(buildAllowed(m)).toBe(true);
      // A production transcribe.cpp row names its language-hint mode (it counts only for that
      // mode); whisper.rn and lab-module rows have none.
      if (m.runtime === "transcribe.cpp" && isTranscribeCppProductionBuild(m.runtimeBuild)) {
        expect(m.languageHint === "native" || m.languageHint === "none").toBe(true);
        expect(m.decode).toContain(`languageHint=${m.languageHint}`);
        // The label matches what every clip ran with, so a hint-on run cannot be filed as a
        // hint-off row (or the other way round) and count for the wrong mode.
        const modes = new Set(runsOf(r).flatMap((run) => run.clips.map(clipHintMode)).filter((x) => x !== null));
        expect([...modes] as string[]).toEqual([m.languageHint as string]);
      } else {
        expect(m.languageHint).toBeUndefined();
      }
    });
  }

  test("v0_37 the retired i8mm rows stay in the extract but are not shipped (2026-12-10)", () => {
    const old = extract.rows.filter(retired);
    expect(old.map((r) => r.candidateId).sort()).toEqual(["tc-nemotron-3.5-asr-streaming-0.6b-q8_0", "tc-sravaani-1.0-q8_0"]);
    for (const r of old) {
      expect(isTranscribeCppProductionBuild(r.runtimeBuild)).toBe(false);
      expect(SPEECH_MEASUREMENTS.some((m) => m.runtimeBuild === r.runtimeBuild)).toBe(false);
    }
  });

  test("v0_37 SraVaani's lab-10 rows are catalogued: one shipped row per production variant, none left uncatalogued", () => {
    // Moved out of `uncataloguedRows` when the GGUF was hosted (2026-12-09). The recompute loop
    // above checks every figure of these rows from their clips.
    expect(extract.uncataloguedRows).toEqual([]);
    const rows = shippedRows.filter((r) => r.candidateId === "tc-sravaani-1.0-q8_0");
    expect(rows).toHaveLength(2);
    expect(SPEECH_CANDIDATES.some((c) => c.id === "tc-sravaani-1.0-q8_0" && c.runtime === "transcribe.cpp")).toBe(true);
    for (const r of rows) {
      expect((r as Row & { labModelId?: string }).labModelId).toBe("tc:sravaani-1.0-q8_0");
      expect(isTranscribeCppProductionBuild(r.runtimeBuild)).toBe(true);
      expect(r.speedRuns).toHaveLength(3);
      for (const run of [r.scored, ...r.speedRuns]) {
        for (const c of run.clips) {
          expect(c.runtimeBuild).toBe(r.runtimeBuild);
          expect(timed(c)).toBe(true);
        }
      }
      expect(r.scored.clips.reduce((a, c) => a + (c.silenceWords ?? 0), 0)).toBe(0);
    }
    expect(new Set(rows.map((r) => r.runtimeBuild)).size).toBe(2);
  });

  // v0.40: the two models that compete for Hindi, on the same larger clip set.
  test("v0_40 Nemotron and SraVaani 1.5 have an accuracy run on the dotprod build, over the same clips", () => {
    const rows = shippedRows.filter((r) => r.accuracy);
    expect(rows.map((r) => r.candidateId).sort()).toEqual(["tc-nemotron-3.5-asr-streaming-0.6b-q8_0", "tc-sravaani-1.5-q8_0"]);
    expect(rows.every((r) => r.runtimeBuild === transcribeCppProductionBuild("dotprod"))).toBe(true);
    const names = (r: Row) => (r.accuracy?.clips ?? []).map((c) => c.clip).sort();
    for (const r of rows) {
      const a = r.accuracy;
      if (!a) throw new Error("no accuracy run");
      expect(names(r)).toEqual(names(rows[0] as Row));
      expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(a.metaSha256).toMatch(/^[0-9a-f]{64}$/);
      expect({ chip: a.chip, ramGb: a.ramGb }).toEqual({ chip: r.scored.chip, ramGb: r.scored.ramGb });
      // Every clip ran to its end on the build the row names, and only word error is read from it.
      expect(a.clips.every((c) => timed(c) && c.runtimeBuild === r.runtimeBuild)).toBe(true);
      expect(a.clips.filter((c) => c.group === "hi")).toHaveLength(105);
      expect(a.clips.filter((c) => c.group === "en-IN")).toHaveLength(100);
      expect(new Set(a.clips.map((c) => c.group)).size).toBe(2);
      const m = SPEECH_MEASUREMENTS.find((x) => key(x) === key(r));
      expect(m?.source).toContain(a.file.split("/").slice(-2).join("/").replace(".json", ""));
      expect(Object.keys(m?.werPctByLanguage ?? {})).toEqual(expect.arrayContaining(["en", "en-IN", "hi"]));
    }
  });

  test("v0_40 the SraVaani 1.5 row was measured on the pinned file", () => {
    const pinned = SPEECH_CANDIDATES.find((c) => c.id === "tc-sravaani-1.5-q8_0")?.artifact.sha256;
    const measured = shippedRows.filter((r) => r.candidateId === "tc-sravaani-1.5-q8_0").map((r) => r.accuracy?.modelSha256);
    expect(measured).toEqual([pinned]);
  });

  test("v0_40 the rows of 2026-12-24 were cut where the app cuts, and the Nemotron row they replace ranks nothing", () => {
    const app = readFileSync(join(ROOT, "apps/mobile/src/ai/memoPieces.ts"), "utf8");
    const constant = (name: string) => Number(new RegExp(`export const ${name} = (\\d+);`).exec(app)?.[1]);
    const [whole, piece] = [constant("MAX_WHOLE_SECS"), constant("MAX_PIECE_SECS")];
    // Other lengths are another path: measure again, then change the rows.
    const cut = shippedRows.filter((r) => r.accuracy);
    expect(cut).toHaveLength(2);
    for (const r of cut) {
      for (const run of runsOf(r)) {
        for (const c of run.clips) expect((c.pieces ?? 0) > 1).toBe((c.audioSeconds ?? 0) > whole);
      }
      expect([r.scored.maxWholeSeconds, r.scored.maxPieceSeconds]).toEqual([whole, piece]);
      expect(SPEECH_MEASUREMENTS.find((m) => key(m) === key(r))?.decode).toContain(`a clip over ${whole} s in pieces of at most ${piece} s`);
    }
    // The other production rows are lab-10's, on whole clips, and do not claim otherwise.
    const whole10 = shippedRows.filter((r) => isTranscribeCppProductionBuild(r.runtimeBuild) && !r.accuracy);
    expect(whole10).toHaveLength(3);
    for (const r of whole10) expect(SPEECH_MEASUREMENTS.find((m) => key(m) === key(r))?.decode).not.toContain("in pieces");
    const older = extract.supersededRows ?? [];
    expect(older.map(key)).toEqual([`tc-nemotron-3.5-asr-streaming-0.6b-q8_0 @ ${transcribeCppProductionBuild("dotprod")} # hint=none`]);
    for (const r of older) {
      expect(SPEECH_MEASUREMENTS.some((m) => m.source.includes(r.scored.file))).toBe(false);
      expect(r.scored.clips.some((c) => c.pieces !== undefined)).toBe(false);
    }
  });

  test("v0_37 the build rule: production transcribe.cpp builds are accepted, overrides and foreign builds are not", () => {
    const lab = SPEECH_MEASUREMENTS.find((m) => m.runtime === "transcribe.cpp");
    if (!lab) throw new Error("no transcribe.cpp row");
    const prod = "transcribe.cpp@0.5.2+af4ea6d+ggml.2ca32666+aborthook.1+wrapper.0d8fbe94c46c+armv8.2-a.fp16.dotprod";
    expect(buildAllowed({ ...lab, runtimeBuild: TRANSCRIBE_CPP_LAB_BUILD })).toBe(true);
    expect(buildAllowed({ ...lab, runtimeBuild: prod })).toBe(isTranscribeCppProductionBuild(prod));
    expect(buildAllowed({ ...lab, runtimeBuild: `${prod}+override` })).toBe(false);
    expect(buildAllowed({ ...lab, runtimeBuild: WHISPER_RN_BUILD })).toBe(false);
    // A stopped-early clip is kept in the extract but never timed.
    const clip: Clip = { clip: "c", group: "en", kind: "speech", audioSeconds: 20, loadMs: 1, computeMs: 2, peakRssBytes: 1, skipped: null, error: null, partial: true };
    expect(ran(clip)).toBe(true);
    expect(timed(clip)).toBe(false);
    expect(rtf([clip], ["en"])).toBeNull();
  });
});
