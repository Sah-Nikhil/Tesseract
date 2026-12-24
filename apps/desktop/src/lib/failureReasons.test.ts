import { describe, expect, test } from "bun:test";

import type { FailedJob } from "./api";
import { failureReason, groupFailures, REASON_NOT_RECORDED } from "./failureReasons";

const label = (text: string | null) => failureReason(text).label;

let n = 0;
const job = (lastError: string | null, jobType = "transcribe"): FailedJob => ({
  id: `job-${++n}`,
  jobType,
  objectId: `obj-${n}`,
  objectTitle: `Item ${n}`,
  attempts: 5,
  lastError,
  lastFailedAt: 1_000_000 - n,
});

const UNREADABLE = "unrecognised audio container: unsupported feature: core (probe): no suitable format reader found";

describe("v0_40_4 a failure's reason in plain words", () => {
  // Each text is one the Rust core writes; the format strings are in jobs/, ai/,
  // models_host/ and link_preview.rs.
  const KNOWN: [string, string][] = [
    [UNREADABLE, "The recording can't be read"],
    ["unsupported audio codec (CODEC_TYPE_NULL): core (codec): unsupported codec", "The recording can't be read"],
    ["could not read the recording: Access is denied. (os error 5)", "The recording can't be read"],
    ['no speech found in the recording (2.9s of audio decoded; Whisper heard only "-")', "No speech in the recording"],
    ["no speech found in the recording (0.4s of audio decoded)", "No speech in the recording"],
    ["could not read the recording: The system cannot find the file specified. (os error 2)", "The file is missing"],
    ["the image file is missing from the Vault: attachments/a.png", "The file is missing"],
    ["no extractable text in the attachment", "No text found in the file"],
    ["this memo has no audio on the desktop — nothing can transcribe it", "The file hasn't reached the desktop"],
    ["the transcription engine is not installed — download it in Settings → AI models", "An AI model isn't installed"],
    ["the transcription model is not downloaded — get it in Settings → AI models", "An AI model isn't installed"],
    ["the captioning model is not loaded", "The AI model wasn't loaded"],
    ["whisper-server /inference failed: error sending request for url (http://127.0.0.1:7421/inference)", "The AI model failed"],
    ["llama-server /v1/embeddings returned 500 Internal Server Error: oops", "The AI model failed"],
    [
      "llama-server /v1/embeddings returned 500 Internal Server Error: input (3983 tokens) is too large to process.",
      "The text is too long for the AI model",
    ],
    ["fetching the page failed: could not look up example.com: no such host is known", "The website couldn't be reached"],
    ["fetching the page failed: https://example.com/a returned 404 Not Found", "The web page couldn't be opened"],
    ["fetching the page failed: refusing to preview 127.0.0.1", "The link isn't allowed to be previewed"],
    ["storing the caption failed: database is locked", "The Vault couldn't be read or saved"],
    ["storing the embedding failed: database is locked", "The Vault couldn't be read or saved"],
    ["embedding failed: the server sent nothing", "The AI model failed"],
    [
      "the generative model failed: error sending request for url (http://127.0.0.1:7422/v1/chat/completions)",
      "The AI model failed",
    ],
    ["error sending request for url (http://127.0.0.1:7422/v1/chat/completions)", "The AI model failed"],
    ["the generative model failed: error decoding response body", "The AI model failed"],
    ["fetching the page failed: http://localhost:8080/a returned 404 Not Found", "The web page couldn't be opened"],
    ["fetching the page failed: error sending request for url (https://example.com/)", "The website couldn't be reached"],
  ];
  for (const [raw, plain] of KNOWN) {
    test(`v0_40_4 ${raw.slice(0, 70)}`, () => expect(label(raw)).toBe(plain));
  }

  test("v0_40_4 an engine that can't start is not a missing file, whatever it quotes", () => {
    expect(label("failed to spawn whisper-server (audio): The system cannot find the file specified. (os error 2)")).toBe(
      "The AI model couldn't start",
    );
  });

  test("v0_40_4 words Whisper heard or a page's title can't pick the reason", () => {
    expect(label('no speech found in the recording (3.0s of audio decoded; Whisper heard only "model not installed")')).toBe(
      "No speech in the recording",
    );
    expect(label('fetching the page failed: https://example.com answered with an error page ("Model not installed")')).toBe(
      "The web page couldn't be opened",
    );
  });

  test("v0_40_4 an unknown reason is its own first line, shortened", () => {
    expect(label("the flux capacitor drifted\nline two")).toBe("the flux capacitor drifted");
    expect(label(`x${"y".repeat(400)}`)).toHaveLength(120);
  });

  test("v0_40_4 no reason recorded says so", () => {
    expect(label(null)).toBe(REASON_NOT_RECORDED);
    expect(label("  ")).toBe(REASON_NOT_RECORDED);
  });
});

describe("v0_40_4 failures grouped by reason", () => {
  test("v0_40_4 seven failures become four lines, the most common first, and none is lost", () => {
    const failed = [
      job("no extractable text in the attachment", "extract_text"),
      job(UNREADABLE),
      job('no speech found in the recording (2.9s of audio decoded; Whisper heard only "-")'),
      job(UNREADABLE),
      job(UNREADABLE),
      job("could not read the recording: The system cannot find the file specified. (os error 2)"),
      job(UNREADABLE),
    ];
    const groups = groupFailures(failed);
    expect(groups.map((g) => [g.label, g.jobs.length])).toEqual([
      ["The recording can't be read", 4],
      ["No text found in the file", 1],
      ["No speech in the recording", 1],
      ["The file is missing", 1],
    ]);
    expect(groups.flatMap((g) => g.jobs.map((j) => j.id)).sort()).toEqual(failed.map((j) => j.id).sort());
  });

  test("v0_40_4 different numbers and quotes are one reason", () => {
    const groups = groupFailures([
      job('no speech found in the recording (2.9s of audio decoded; Whisper heard only "-")'),
      job('no speech found in the recording (61.0s of audio decoded; Whisper heard only "*music*")'),
      job("no speech found in the recording (0.4s of audio decoded)"),
    ]);
    expect(groups).toHaveLength(1);
  });

  test("v0_40_4 unknown reasons group only when the whole text is the same", () => {
    const groups = groupFailures([job("odd thing\nat 1"), job("odd thing\nat 2"), job("odd thing\nat 1")]);
    expect(groups.map((g) => g.jobs.length)).toEqual([2, 1]);
  });
});
