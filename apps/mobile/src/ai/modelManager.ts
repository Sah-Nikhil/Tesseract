import { Directory, File, Paths } from 'expo-file-system'
import { downloadFailureMessage } from './downloadError'
import type { ModelDescriptor, ModelDownloadProgress, ModelKey } from './types'

type ProgressListener = (p: ModelDownloadProgress) => void

/**
 * Model registry. Descriptors are config, not code — swap a model by editing its
 * URL/fileName here. Models are downloaded on first use and cached permanently;
 * they are never bundled in the APK (~2 GB total).
 */
export const MODELS: Record<Exclude<ModelKey, 'embeddingGemma'>, ModelDescriptor> = {
  whisperTurbo: {
    key: 'whisperTurbo',
    // Whisper large-v3-turbo (q5_0, ~574 MB): large-tier accuracy + strong
    // multilingual (Hinglish) with a fast "turbo" decoder. Replaces small-q5_1,
    // which hallucinated/looped on real recordings.
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
    // Lighter alternatives — uncomment one (and update fileName/approxBytes) to switch:
    //   full small   (~488 MB): .../resolve/main/ggml-small.bin
    //   medium q5_0  (~539 MB): .../resolve/main/ggml-medium-q5_0.bin
    //   small q5_1   (~181 MB): .../resolve/main/ggml-small-q5_1.bin  (weakest)
    fileName: 'ggml-large-v3-turbo-q5_0.bin',
    approxBytes: 574_041_195,
    runtime: 'whisper',
    gated: false,
  },
  qwen3: {
    key: 'qwen3',
    // Qwen's OFFICIAL repo only ships Q8_0 (~1.83 GB) — highest-quality quant.
    url: 'https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q8_0.gguf',
    // Smaller unsloth Q4_K_M (~1.1 GB, faster + less RAM) — uncomment to switch:
    // url: 'https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_K_M.gguf',
    fileName: 'Qwen3-1.7B-Q8_0.gguf',
    approxBytes: 1_830_000_000,
    runtime: 'llama',
    gated: false,
  },
  // embeddingGemma: added in M5 (gated — needs HF token via Convex proxy).
}

const MODELS_DIR = new Directory(Paths.document, 'models')

// A file is treated as fully downloaded only if it's within 5% of the expected
// size — guards against a previous download that was interrupted partway.
const COMPLETE_THRESHOLD = 0.95

export function modelFile(descriptor: ModelDescriptor): File {
  return new File(MODELS_DIR, descriptor.fileName)
}

export function isModelDownloaded(descriptor: ModelDescriptor): boolean {
  const file = modelFile(descriptor)
  return file.exists && file.size >= descriptor.approxBytes * COMPLETE_THRESHOLD
}

/** On-disk size of a model file in bytes (0 if absent) — for status display. */
export function modelFileSize(descriptor: ModelDescriptor): number {
  const file = modelFile(descriptor)
  return file.exists ? file.size : 0
}

// In-flight downloads, keyed by model. Dedupes concurrent ensureModel calls (e.g.
// a manual install from Settings while the capture pipeline lazily downloads the
// same file) onto a single download task, and fans progress out to every caller.
// The AbortController drives cancellation — its signal is handed to the native
// download task, so aborting it stops the transfer and rejects downloadAsync().
const downloads = new Map<
  ModelKey,
  { promise: Promise<string>; listeners: Set<ProgressListener>; controller: AbortController }
>()

/** Whether a download is currently running for this model. */
export function isModelDownloading(key: ModelKey): boolean {
  return downloads.has(key)
}

/** True if an error is an AbortError from a user-triggered cancel. */
export function isAbortError(e: unknown): boolean {
  return e instanceof Error && e.name === 'AbortError'
}

/**
 * Abort an in-flight download. The native task stops and its promise rejects with
 * an AbortError; downloadModel's catch discards the partial file. No-op if nothing
 * is downloading for this model.
 */
export function abortDownload(key: ModelKey): void {
  downloads.get(key)?.controller.abort()
}

/**
 * Ensure a model is present locally, downloading it (with progress) if missing or
 * partial. Returns the local file:// URI. Safe to call repeatedly — a complete
 * cached file short-circuits immediately, and concurrent calls share one download.
 */
export async function ensureModel(
  descriptor: ModelDescriptor,
  onProgress?: ProgressListener,
): Promise<string> {
  if (isModelDownloaded(descriptor)) {
    return modelFile(descriptor).uri
  }

  // Join an in-flight download rather than starting a competing one (which would
  // delete the partial file out from under the other task).
  const existing = downloads.get(descriptor.key)
  if (existing) {
    if (onProgress) existing.listeners.add(onProgress)
    return existing.promise
  }

  const listeners = new Set<ProgressListener>()
  if (onProgress) listeners.add(onProgress)
  const controller = new AbortController()
  const promise = downloadModel(descriptor, controller.signal, (p) => {
    for (const l of listeners) l(p)
  }).finally(() => downloads.delete(descriptor.key))
  downloads.set(descriptor.key, { promise, listeners, controller })
  return promise
}

/** The actual one-shot download. Always preceded by the ensureModel dedupe guard. */
async function downloadModel(
  descriptor: ModelDescriptor,
  signal: AbortSignal,
  onProgress: ProgressListener,
): Promise<string> {
  MODELS_DIR.create({ idempotent: true, intermediates: true })

  const dest = modelFile(descriptor)
  // Clear any partial/corrupt remnant before re-downloading.
  if (dest.exists) {
    dest.delete()
  }

  const task = File.createDownloadTask(descriptor.url, dest, {
    signal,
    onProgress: ({ bytesWritten, totalBytes }) => {
      const total = totalBytes && totalBytes > 0 ? totalBytes : descriptor.approxBytes
      onProgress({
        key: descriptor.key,
        receivedBytes: bytesWritten,
        totalBytes: total,
        fraction: total > 0 ? Math.min(1, bytesWritten / total) : 0,
      })
    },
  })

  let file: File | null
  try {
    file = await task.downloadAsync()
  } catch (e) {
    // On abort (or any transport failure) the native task may leave a partial file
    // behind — discard it so a later retry starts clean, then rethrow so callers
    // can distinguish an AbortError from a real failure.
    if (dest.exists) dest.delete()
    if (isAbortError(e)) throw e
    // v0.31.1: a sentence for Settings, not Expo's native rejection text.
    throw new Error(downloadFailureMessage(e instanceof Error ? e.message : String(e)))
  }
  if (!file || !file.exists || file.size === 0) {
    throw new Error(`Download produced no file for ${descriptor.fileName}`)
  }
  // Reject a truncated download — handing a partial GGUF to llama.cpp / whisper
  // surfaces only as a cryptic native std::exception at load time.
  if (file.size < descriptor.approxBytes * COMPLETE_THRESHOLD) {
    const gotMB = (file.size / 1e6).toFixed(0)
    const wantMB = (descriptor.approxBytes / 1e6).toFixed(0)
    file.delete()
    throw new Error(
      `Incomplete download for ${descriptor.fileName}: got ${gotMB}MB of ~${wantMB}MB. Re-run to retry.`,
    )
  }
  return file.uri
}

/** Delete a cached model (e.g. to free space or force a re-download). */
export function deleteModel(descriptor: ModelDescriptor): void {
  const file = modelFile(descriptor)
  if (file.exists) file.delete()
}
