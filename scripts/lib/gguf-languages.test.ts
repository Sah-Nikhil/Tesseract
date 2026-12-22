// v0.37 (2026-12-10) — the language hint for transcribe.cpp, on real GGUF headers.
//
// `scripts/lib/fixtures/gguf-heads/*.head` are the first 2,048 bytes (header metadata only, no
// weights) of the GGUFs the phone downloads, cut from the lab's pinned copies:
//   nemotron-3.5-asr-streaming-0.6b-Q8_0.gguf  sha256 b94545b3… (NEMOTRON_35_STREAMING_Q8_0_TC)
//   sravaani-1.0-Q8_0.gguf                     sha256 4d5a80ac… (SRAVAANI_10_Q8_0_TC)
//   whisper-large-v3-turbo-Q8_0.gguf           (T3 Code's catalog; a bare-code list for contrast)
// A test that builds its own bytes cannot show the real files spell their codes this way; these
// can. 2 KiB is also less than `GGUF_LANGUAGES_HEAD_BYTES`, so the phone's read covers them.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  GGUF_LANGUAGES_HEAD_BYTES,
  ggufLanguages,
  transcribeCppHintLanguage,
} from "../../packages/shared/src/speech-language-hint";
import {
  NEMOTRON_35_STREAMING_Q8_0_TC,
  SPEECH_LANGUAGES,
  SRAVAANI_10_Q8_0_TC,
} from "../../packages/shared/src/speech-setup";

const head = (name: string) => new Uint8Array(readFileSync(join(import.meta.dir, "fixtures/gguf-heads", name)));
const NEMOTRON = ggufLanguages(head("nemotron-3.5-asr-streaming-0.6b-Q8_0.head"));
const SRAVAANI = ggufLanguages(head("sravaani-1.0-Q8_0.head"));
const TURBO = ggufLanguages(head("whisper-large-v3-turbo-Q8_0.head"));

describe("v0_37 general.languages of the shipped transcribe.cpp GGUFs", () => {
  test("v0_37 Nemotron 3.5 spells regional tags, so the bare ISO hint never matched (lab-10 languageIgnored)", () => {
    expect(NEMOTRON).toHaveLength(32);
    expect(NEMOTRON?.slice(0, 2)).toEqual(["en-US", "en-GB"]);
    expect(NEMOTRON).toContain("hi-IN");
    expect(NEMOTRON).not.toContain("en");
    expect(NEMOTRON).not.toContain("hi");
  });

  test("v0_37 SraVaani and Whisper spell bare codes", () => {
    expect(SRAVAANI).toEqual(["as", "bn", "gu", "hi", "kn", "ml", "mr", "ne", "or", "pa", "sa", "sd", "ta", "te", "en"]);
    expect(TURBO).toContain("en");
    expect(TURBO).toContain("hi");
    expect(TURBO).toHaveLength(100);
  });

  test("v0_37 'native' sends Nemotron its own spelling of every language setup offers that it lists", () => {
    const hint = (code: string) => transcribeCppHintLanguage(code, "native", NEMOTRON);
    expect(hint("en")).toBe("en-US");
    expect(hint("hi")).toBe("hi-IN");
    // Every language setup offers that the candidate covers (all eight today).
    expect(NEMOTRON_35_STREAMING_Q8_0_TC.languages).toEqual(SPEECH_LANGUAGES.map((l) => l.code));
    for (const code of NEMOTRON_35_STREAMING_Q8_0_TC.languages) {
      // Byte-for-byte one of the GGUF's entries: what transcribe.cpp accepts.
      expect(NEMOTRON).toContain(hint(code) as string);
    }
  });

  test("v0_37 'native' leaves SraVaani's codes as they are (what its lab-10 rows ran)", () => {
    for (const code of SRAVAANI_10_Q8_0_TC.languages) {
      expect(transcribeCppHintLanguage(code, "native", SRAVAANI)).toBe(code);
    }
    expect(SRAVAANI_10_Q8_0_TC.languageHint).toEqual({ default: "native" });
  });

  test("v0_37 the phone's read covers the key with room to spare", () => {
    expect(GGUF_LANGUAGES_HEAD_BYTES).toBeGreaterThanOrEqual(2048);
    // The fixtures are 2 KiB and still hold the whole key: the key ends well inside the read.
    for (const name of ["nemotron-3.5-asr-streaming-0.6b-Q8_0.head", "sravaani-1.0-Q8_0.head"]) {
      expect(head(name).length).toBe(2048);
    }
  });
});
