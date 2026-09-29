/**
 * v0.31.1: what Settings' "Download recommended" is about to fetch, and how big that is.
 *
 * The button summed the models alone, so with the transcription engine missing it read
 * "(574 MB)" and then pulled the engine first, up to ~670 MB more. The engines' sizes
 * come from their release assets, not from the registry, so they are constants here:
 * llama.cpp's Vulkan x64 zip was 31.5 MB (b11247, 2026-09-29); whisper.cpp's is 8 MB for
 * the CPU build and ~674 MB for the cuBLAS one, and which one a machine gets depends on
 * its GPU, so that engine is a range.
 */
export const LLAMA_ENGINE_MB = 32;
export const WHISPER_ENGINE_MB = { min: 8, max: 674 } as const;

export interface BulkDownloadSize {
  minMb: number;
  maxMb: number;
}

export function bulkDownloadSize(opts: { modelsMb: number; llamaMissing: boolean; whisperMissing: boolean }): BulkDownloadSize {
  const llama = opts.llamaMissing ? LLAMA_ENGINE_MB : 0;
  return {
    minMb: opts.modelsMb + llama + (opts.whisperMissing ? WHISPER_ENGINE_MB.min : 0),
    maxMb: opts.modelsMb + llama + (opts.whisperMissing ? WHISPER_ENGINE_MB.max : 0),
  };
}

/** `mb` can arrive fractional (the backup list divides bytes by 1 MiB), so it is
 * rounded here; printing it raw rendered "398.640625 MB". */
export function fmtMb(mb: number): string {
  return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
}

/** "Download recommended (606 MB)", or "(up to 1.3 GB)" when the total depends on the
 * GPU. No number when nothing sized is missing. */
export function bulkDownloadLabel(size: BulkDownloadSize): string {
  if (size.maxMb <= 0) return "Download recommended";
  const amount = size.minMb === size.maxMb ? fmtMb(size.maxMb) : `up to ${fmtMb(size.maxMb)}`;
  return `Download recommended (${amount})`;
}

/** Whether a `model-download-progress` entry is a download still running. A stopped or
 * failed one ends with `done: false` and an `error`, so `!done` alone kept the row on
 * "Stop" and every Download button disabled after a Stop, until the page was left.
 * Read from the event, not from who started it, so a row shows its own progress and
 * Stop while "Download recommended" is the one fetching it. */
export function isActiveDownload(p: { done: boolean; error?: string | null } | null | undefined): boolean {
  return !!p && !p.done && !p.error;
}

/** A download the user stopped rejects with "download of <file> aborted" (`ai/download.rs`). */
export function isAbortedDownload(err: unknown): boolean {
  return /\baborted\b/i.test(String(err));
}
