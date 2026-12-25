import { File } from 'expo-file-system';
import type { TranscribeCppCpuVariant, TranscribeCppLanguageHint } from '@tesseract/shared';
import { initParakeet, initWhisper, initWhisperVad } from 'whisper.rn';

import { createStepAbort } from '../stepAbort';
import { readGgufLanguages, transcribeCpp } from '../transcribeCpp';
import { memoPieceFiles } from '../memoPieceFiles';
import { runTranscribeCpp } from '../transcribeCppSpeech';
import { runWhisper } from '../transcription';
import { WAV_HEAD_BYTES, wavDurationSeconds } from '../whisperWindow';
import { LAB_TOO_SLOW_FACTOR, LAB_VAD_MODEL, labFsPath, labLanguageHint, type LabEngine, type LabEntry } from './labCatalog';
import {
  chunkTranscript,
  joinSegmentTexts,
  planVadChunks,
  VAD_CHUNK_SAMPLE_RATE,
  VAD_DETECT_OPTIONS,
  wavPcmLayout,
  type ChunkLine,
} from './vadChunkPlan';

// One-tap AI setup, lab only: one interface over the speech engines the lab benchmark
// compares (see `labCatalog.ts`). Each `run` loads the model, transcribes one WAV, and frees the
// model before returning, so two models are never resident at once and every row's load time is
// a cold load, as the shipping pipeline sees it.

export interface LabSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface LabRun {
  transcript: string;
  /** Null when the engine returns no timed segments. */
  segments: LabSegment[] | null;
  loadMs: number;
  computeMs: number;
  /** The WAV's own length (header), else the last segment's end. */
  audioSeconds: number;
  /** What the engine computed on, as it reports it (`cpu` for whisper.rn on Android). */
  backend: string;
  /** Whisper's encoder window (`audioCtxFor`); null for the other engines. */
  audioCtx: number | null;
  /** Segments `runWhisper` dropped as repeats; null for the other engines. */
  droppedRepeats: number | null;
  /** transcribe.cpp only: the exact build the run loaded (`transcribeCppProductionBuild`). */
  runtimeBuild?: string;
  /** transcribe.cpp only: the CPU variant the module loaded. */
  libraryVariant?: TranscribeCppCpuVariant;
  /** transcribe.cpp only: where the lines came from (`words` for the Parakeet family). */
  lineSource?: string;
  /** transcribe.cpp only: the decode stopped early and kept its text. */
  partial?: boolean;
  /** transcribe.cpp only: the model rejected the clip's language hint and ran again without it
   *  (both passes are in the compute time). */
  languageIgnored?: boolean;
  /** transcribe.cpp only: the hint mode the clip ran with, and the exact hint string sent
   *  (`'hi-IN'`; null = no hint). */
  languageHint?: TranscribeCppLanguageHint;
  hintSent?: string | null;
  /** transcribe.cpp only: how many pieces the clip was cut into (`memoPieces.ts`), as in the app;
   *  1 when it ran whole. */
  pieces?: number;
  /** transcribe.cpp only: the module's own load and run times, beside the JS wall times. */
  nativeLoadMs?: number;
  nativeComputeMs?: number;
}

export interface LabRunOptions {
  /** transcribe.cpp: force this CPU build; absent = the module's auto choice. */
  variant?: TranscribeCppCpuVariant;
  /** transcribe.cpp: the language-hint mode (the deep link's `hint=`); absent = what production
   *  uses for the model (`labLanguageHint`). */
  hint?: TranscribeCppLanguageHint;
}

export interface LabEngineRunner {
  /** Null when the engine can run in this build, else the reason it can't. */
  unavailableReason(): string | null;
  /** The engine's own version string, for the meta file. */
  version(): string | null;
  /** `language` is the clip's (ISO 639-1); the harness only calls with one the entry lists. */
  run(
    entry: LabEntry,
    modelUri: string,
    wavUri: string,
    threads: number | null,
    language: string,
    options?: LabRunOptions,
  ): Promise<LabRun>;
}

/** The WAV's length from its header; null if it can't be read. */
function wavSeconds(wavUri: string): number | null {
  try {
    const file = new File(wavUri);
    const size = file.size ?? 0;
    if (size <= 0) return null;
    const handle = file.open();
    try {
      return wavDurationSeconds(handle.readBytes(Math.min(WAV_HEAD_BYTES, size)), size);
    } finally {
      handle.close();
    }
  } catch {
    return null;
  }
}

function joinedText(segments: readonly LabSegment[]): string {
  return segments
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join(' ');
}

/** Whisper through `runWhisper`, unchanged: the shipping load, window, decoder settings, repeat
 *  filter and thread default, decoding in the clip's language (forced, as setup does with one
 *  chosen language). It takes no thread count; whisper.rn picks the same number
 *  `whisperRnDefaultThreads` computes, which the other engines are given. */
const whisperEngine: LabEngineRunner = {
  unavailableReason: () => null,
  version: () => null,
  async run(entry, modelUri, wavUri, _threads, language) {
    const run = await runWhisper(modelUri, wavUri, language, { noTimestamps: entry.noTimestamps });
    return {
      transcript: run.transcript,
      segments: run.segments ?? null,
      loadMs: run.loadMs,
      computeMs: run.computeMs,
      audioSeconds: run.durationSeconds,
      // whisper.rn's Whisper context runs on the CPU on Android (its `useGpu` is iOS-only).
      backend: 'cpu',
      audioCtx: run.audioCtx,
      droppedRepeats: run.droppedRepeats,
    };
  },
};

/** Parakeet TDT through whisper.rn's own Parakeet context. The fixtures are 16-bit PCM mono
 *  16 kHz WAVs, the only input it reads. `audioCtx: 0` keeps the model's own encoder size:
 *  Whisper's window steps describe Whisper's 30-second encoder and mean nothing to Parakeet.
 *  `useGpu: false` keeps it on the CPU like the Whisper rows, so the comparison is fair.
 *  It takes no language: Parakeet TDT v3 detects it (and has no Hindi, so the harness never
 *  gives it a Hindi clip). */
const parakeetEngine: LabEngineRunner = {
  unavailableReason: () => (typeof initParakeet === 'function' ? null : 'whisper.rn has no initParakeet'),
  version: () => null,
  async run(_entry, modelUri, wavUri, threads) {
    const header = wavSeconds(wavUri);
    const loadStart = Date.now();
    const ctx = await initParakeet({ filePath: modelUri, useGpu: false });
    const loadMs = Date.now() - loadStart;
    try {
      const computeStart = Date.now();
      const { promise } = ctx.transcribe(wavUri, { audioCtx: 0, ...(threads ? { maxThreads: threads } : {}) });
      const result = await promise;
      const computeMs = Date.now() - computeStart;
      // whisper.rn stamps segments in centiseconds, as for Whisper.
      const segments: LabSegment[] = (result.segments ?? []).map((s) => ({
        startMs: Math.round(s.t0 * 10),
        endMs: Math.round(s.t1 * 10),
        text: s.text.trim(),
      }));
      const last = segments[segments.length - 1];
      return {
        transcript: (result.result ?? joinedText(segments)).trim(),
        segments: segments.length > 0 ? segments : null,
        loadMs,
        computeMs,
        audioSeconds: header ?? (last ? last.endMs / 1000 : 0),
        backend: ctx.gpu ? 'gpu' : 'cpu',
        audioCtx: null,
        droppedRepeats: null,
      };
    } finally {
      await ctx.release();
    }
  },
};

/** How long one transcribe.cpp clip may run in the lab before its step abort fires: the
 *  too-slow factor over the clip plus a minute for the load, at least two minutes. */
export function labTranscribeCppClipLimitMs(audioSeconds: number | null): number {
  const audio = audioSeconds && audioSeconds > 0 ? audioSeconds : 60;
  return Math.max(120_000, Math.round(LAB_TOO_SLOW_FACTOR * audio * 1000) + 60_000);
}

/**
 * transcribe.cpp through the **production** module and the transcribe step's own runner
 * (`runTranscribeCpp`, plan step 4), so a row describes the build that ships: the same load,
 * thread count (whisper.rn's default, passed by the harness), decode language, word-grouped lines
 * and release. The lab-only `TranscribeLab` module is no longer used.
 *
 * `hint` (the deep link's `hint=native|none`, `run-lab.ps1 -Hint`) sets the language-hint mode:
 * `native` sends the clip's language in the GGUF's own spelling (`hi` → `hi-IN` for Nemotron),
 * `none` sends no hint; absent, what production uses for the model (`labLanguageHint`). Each row
 * records the mode, the exact string sent and whether the model ignored it.
 *
 * `variant` forces a CPU build (`armv8` / `dotprod`, the deep link's `variant=`) for the
 * speed comparison; absent, the module's auto choice (dotprod where every core has it). The
 * variant is fixed per process, and `run-lab.ps1` restarts the app per model, so each model runs
 * on the variant asked for. Each row names the loaded variant and its exact build
 * (`transcribeCppProductionBuild`), which is what `SPEECH_MEASUREMENTS` must match.
 *
 * Each clip runs under a step abort (`labTranscribeCppClipLimitMs`). The production release waits
 * for native code to free the model (`releaseUntilIdle`), so an abort's row arrives only once the
 * run has really stopped; a run that never stops is ended by `run-lab.ps1`'s per-model
 * `-TimeoutMinutes` (it force-stops the app), not here.
 */
const transcribeCppEngine: LabEngineRunner = {
  unavailableReason: () => (transcribeCpp.available ? null : 'the TranscribeCpp native module is not in this build'),
  // Never `transcribeCpp.version()` before a run: it loads the auto variant, which is then fixed
  // for the process and a forced variant would fail with ERR_TRANSCRIBE_CPP_VARIANT. The harness
  // records the version after the runs.
  version: () => null,
  async run(entry, modelUri, wavUri, threads, language, options) {
    const header = wavSeconds(wavUri);
    const languageHint = labLanguageHint(entry, language, options?.hint);
    const abort = createStepAbort();
    const timer = setTimeout(() => abort.abort(), labTranscribeCppClipLimitMs(header));
    try {
      const run = await runTranscribeCpp(
        { modelPath: labFsPath(modelUri), wavPath: labFsPath(wavUri), language, abort, ...(languageHint ? { languageHint } : {}) },
        {
          engine: transcribeCpp,
          wavSeconds: () => header,
          pieces: memoPieceFiles,
          modelLanguages: readGgufLanguages,
          ...(threads ? { threads } : {}),
          ...(options?.variant ? { variant: options.variant } : {}),
        },
      );
      return {
        transcript: run.transcript,
        segments: run.segments.length > 0 ? run.segments : null,
        loadMs: run.loadMs,
        computeMs: run.computeMs,
        audioSeconds: run.durationSeconds,
        backend: 'cpu',
        audioCtx: null,
        droppedRepeats: null,
        runtimeBuild: run.runtimeBuild,
        libraryVariant: run.libraryVariant,
        lineSource: run.lineSource,
        partial: run.partial === true,
        languageIgnored: run.languageIgnored,
        languageHint: run.languageHint,
        hintSent: run.hintSent,
        pieces: run.pieces ?? 1,
        nativeLoadMs: run.native.loadMs,
        nativeComputeMs: run.native.computeMs,
      };
    } catch (e) {
      if (abort.aborted) {
        throw new Error(`stopped at the lab clip limit (${labTranscribeCppClipLimitMs(header)} ms)`);
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  },
};

/** The lab folder file next to a model's (both are pushed into `files/lab/`). */
function siblingUri(modelUri: string, filename: string): string {
  return `${modelUri.slice(0, modelUri.lastIndexOf('/') + 1)}${filename}`;
}

/**
 * Whisper on VAD pieces (`vadChunkPlan.ts`, a port of the PC reference `vad_lines.py`): Silero
 * VAD finds the speech, the planner cuts the clip at pauses (pieces of at most about 18 s, each
 * starting where the previous speech ended), and each piece is decoded on its own with
 * `transcribeData` on its 16-bit PCM slice. `transcribe` with `offset`/`duration` was not used:
 * whisper.cpp still encodes a full 30 s window from the offset, so the next piece's speech would
 * leak into this one. Decoding as on PC: the clip's language, translate=false, temperature 0
 * (greedy), maxContext 0 (no previous-text prompt; the pieces are independent), the full 30 s
 * encoder window (audioCtx 0; the short windows were measured only on stock Whisper), and no
 * timestamp tokens when the entry says so. Each piece is one line {startMs, endMs, text}; empty
 * pieces are dropped, and the transcript is the lines joined by single spaces (ADR-0054).
 * No repeat filter (the PC reference had none). loadMs = Whisper + VAD load; computeMs = VAD +
 * every piece. Lab only: the shipping pipeline never runs this.
 */
const whisperVadChunkEngine: LabEngineRunner = {
  unavailableReason: () =>
    typeof initWhisperVad === 'function' ? null : 'whisper.rn has no initWhisperVad',
  version: () => null,
  async run(entry, modelUri, wavUri, _threads, language) {
    const vadUri = siblingUri(modelUri, LAB_VAD_MODEL.filename);
    if (new File(vadUri).size !== LAB_VAD_MODEL.bytes) {
      throw new Error(`${LAB_VAD_MODEL.filename} is not in the lab folder at ${LAB_VAD_MODEL.bytes} bytes`);
    }
    const wavFile = new File(wavUri);
    const size = wavFile.size ?? 0;
    const handle = wavFile.open();
    try {
      const layout = wavPcmLayout(handle.readBytes(Math.min(WAV_HEAD_BYTES, size)), size);
      if (
        !layout ||
        layout.sampleRate !== VAD_CHUNK_SAMPLE_RATE ||
        layout.channels !== 1 ||
        layout.bitsPerSample !== 16
      ) {
        throw new Error('the VAD engine reads only 16 kHz mono 16-bit PCM WAVs');
      }
      const totalSamples = Math.floor(layout.dataBytes / 2);

      const loadStart = Date.now();
      const vad = await initWhisperVad({ filePath: vadUri, useGpu: false });
      let ctx: Awaited<ReturnType<typeof initWhisper>>;
      try {
        ctx = await initWhisper({ filePath: modelUri });
      } catch (e) {
        await vad.release();
        throw e;
      }
      const loadMs = Date.now() - loadStart;
      try {
        const computeStart = Date.now();
        const regions = await vad.detectSpeech(wavUri, { ...VAD_DETECT_OPTIONS });
        const plan = planVadChunks(regions, totalSamples);
        const raw: ChunkLine[] = [];
        for (const chunk of plan) {
          handle.offset = layout.dataOffset + chunk.startSample * 2;
          const bytes = handle.readBytes((chunk.endSample - chunk.startSample) * 2);
          // whisper.rn reads the whole ArrayBuffer, so hand it one holding exactly this slice.
          const pcm =
            bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer
              : bytes.slice().buffer;
          const { promise } = ctx.transcribeData(pcm, {
            language,
            translate: false,
            temperature: 0,
            maxContext: 0,
            audioCtx: 0,
            ...(entry.noTimestamps ? { noTimestamps: true } : {}),
          });
          const result = await promise;
          const segments = result.segments ?? [];
          const text = segments.length > 0 ? joinSegmentTexts(segments.map((s) => s.text)) : (result.result ?? '');
          raw.push({ startMs: chunk.startMs, endMs: chunk.endMs, text });
        }
        const computeMs = Date.now() - computeStart;
        const { lines, transcript } = chunkTranscript(raw);
        return {
          transcript,
          segments: lines.length > 0 ? lines : null,
          loadMs,
          computeMs,
          audioSeconds: totalSamples / VAD_CHUNK_SAMPLE_RATE,
          backend: 'cpu',
          audioCtx: 0,
          droppedRepeats: null,
        };
      } finally {
        await ctx.release();
        await vad.release();
      }
    } finally {
      handle.close();
    }
  },
};

export const LAB_ENGINE_RUNNERS: Record<LabEngine, LabEngineRunner> = {
  'whisper.rn/whisper': whisperEngine,
  'whisper.rn/parakeet': parakeetEngine,
  'transcribe.cpp': transcribeCppEngine,
  'whisper.rn/whisper-vadchunk': whisperVadChunkEngine,
};
