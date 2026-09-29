import { describe, expect, test } from "bun:test";

import { bulkDownloadLabel, bulkDownloadSize, isAbortedDownload, isActiveDownload, WHISPER_ENGINE_MB } from "./modelDownloads";

describe("Download recommended", () => {
  test("v0_31_1 a missing transcription engine counts, as the range its GPU decides", () => {
    // The 2026-09-29 run: engine missing, Whisper model missing; the button said 574 MB.
    const size = bulkDownloadSize({ modelsMb: 574, llamaMissing: false, whisperMissing: true });
    expect(size).toEqual({ minMb: 574 + WHISPER_ENGINE_MB.min, maxMb: 574 + WHISPER_ENGINE_MB.max });
    expect(bulkDownloadLabel(size)).toBe("Download recommended (up to 1.2 GB)");
  });

  test("v0_31_1 an exact total when nothing GPU-dependent is missing, none when nothing is sized", () => {
    expect(bulkDownloadLabel(bulkDownloadSize({ modelsMb: 574, llamaMissing: false, whisperMissing: false }))).toBe(
      "Download recommended (574 MB)",
    );
    expect(bulkDownloadLabel(bulkDownloadSize({ modelsMb: 0, llamaMissing: true, whisperMissing: false }))).toBe(
      "Download recommended (32 MB)",
    );
    expect(bulkDownloadLabel({ minMb: 0, maxMb: 0 })).toBe("Download recommended");
  });

  test("v0_31_1 a stopped or failed download is not still running", () => {
    expect(isActiveDownload({ done: false, error: null })).toBe(true);
    // What `ai/download.rs` emits when Stop lands: not done, with the reason.
    expect(isActiveDownload({ done: false, error: "whisper-server download aborted" })).toBe(false);
    expect(isActiveDownload({ done: true, error: null })).toBe(false);
    expect(isActiveDownload(null)).toBe(false);
  });

  test("v0_31_1 a user's Stop is told apart from a failure", () => {
    expect(isAbortedDownload("download of ggml-large-v3-turbo.bin aborted")).toBe(true);
    expect(isAbortedDownload(new Error("whisper-server download aborted"))).toBe(true);
    expect(isAbortedDownload("HTTP 404 for https://huggingface.co/x")).toBe(false);
  });
});
