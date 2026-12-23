// One-tap AI setup: the seam between a speech candidate and the code that runs it. Setup ranks
// (runtime, model) pairs (ADR-0058, 2026-12-07 amendment), so the transcribe step loads the
// selected candidate with its own runtime and network — never guessing from a file name.
//
// An engine is registered under `<runtime>/<kind>` (`speechEngineKey`). `ai/transcription.ts`
// registers the production ones: whisper.rn's Whisper and Parakeet contexts, and since plan step 4
// Nemotron and SraVaani on the production transcribe.cpp module (`ai/transcribeCppSpeech.ts`). Which
// transcribe.cpp candidates may reach it is decided by `PHONE_SPEECH_CANDIDATES` (a recorded row
// on a production build) and the ranker (a row on this phone's exact build). Nothing else routes.
//
// Pure, no native imports, so jest pins the routing (apps/mobile/CLAUDE.md, "Only pure logic is
// tested").

import type {
  SpeechCandidate,
  SpeechModelKind,
  SpeechRuntime,
  TranscribeCppLanguageHint,
  TranscriptSegment,
} from '@tesseract/shared';

import type { StepAbort } from '../stepAbort';
import { PHONE_SPEECH_RUNTIME_KINDS } from './artifacts';

export type SpeechEngineKey = `${SpeechRuntime}/${SpeechModelKind}`;

export function speechEngineKey(c: Pick<SpeechCandidate, 'runtime' | 'kind'>): SpeechEngineKey {
  return `${c.runtime}/${c.kind}`;
}

/** What one engine run gives the transcribe step, whatever the engine. */
export interface SpeechEngineRun {
  transcript: string;
  /** Seconds of audio: the WAV's own length, else the engine's best figure; 0 = unknown. */
  durationSeconds: number;
  /** The encoder window used (0 = the full window). Recorded for timings and self-tuning; since
   *  v0.37.2 (ADR-0061) a shortened one no longer makes a draft. */
  audioCtx: number;
  droppedRepeats: number;
  loadMs: number;
  computeMs: number;
  /** Lines with start times (ADR-0054); a whole-memo line when the engine has no times. */
  segments: TranscriptSegment[];
  /** The engine stopped early (transcribe.cpp: length cap or repetition) and kept its text. The
   *  transcript is not complete; the pipeline saves it with the Incomplete mark (never a draft). */
  partial?: boolean;
  /** v0.40: how many pieces a long memo was decoded in, one after another on one loaded model
   *  (transcribe.cpp). Absent: one pass. */
  pieces?: number;
  /** transcribe.cpp rejected the language hint and ran again without it (two passes timed). */
  languageIgnored?: boolean;
  /** v0.37.1: the language the engine says it heard (whisper.rn's `result.language`); absent
   *  when it reports none. Read by the script check (`retryInMemoScript`) after a decode. */
  detectedLanguage?: string;
  /** transcribe.cpp only: the hint mode the run used and the exact hint string sent (null: none). */
  languageHint?: TranscribeCppLanguageHint;
  hintSent?: string | null;
}

export interface SpeechEngineRequest {
  modelPath: string;
  wavPath: string;
  /** `speechDecodeLanguage(memo languages)`: one code forced, several 'auto'. An engine that
   *  detects the language itself may ignore it. */
  language: string;
  /** transcribe.cpp only: how `language` reaches the model (`transcribeCppLanguageHintFor` of
   *  the candidate in production, the lab's `hint=` in the lab). Absent: no hint. Other engines
   *  ignore it. */
  languageHint?: TranscribeCppLanguageHint;
  /** The step's deadline: stop the native job, discard a late result, release the context. */
  abort: StepAbort;
}

export interface SpeechEngineRunner {
  run(req: SpeechEngineRequest): Promise<SpeechEngineRun>;
}

export type SpeechEngineRegistry = Partial<Record<SpeechEngineKey, SpeechEngineRunner>>;

/**
 * The runner for a candidate, or null when this build cannot run it: its runtime is not one of
 * `runtimes` (the builds this app ships), or no runner is registered for its (runtime, kind).
 */
export function speechEngineFor<R>(
  candidate: Pick<SpeechCandidate, 'runtime' | 'kind'>,
  engines: Partial<Record<SpeechEngineKey, R>>,
  runtimes: readonly { runtime: SpeechRuntime }[] = PHONE_SPEECH_RUNTIME_KINDS.map((runtime) => ({ runtime })),
): R | null {
  if (!runtimes.some((r) => r.runtime === candidate.runtime)) return null;
  return engines[speechEngineKey(candidate)] ?? null;
}

/** The (runtime, kind) pairs the production registry covers, for the test that every shipped
 *  candidate has an engine. Kept beside the registry's keys in `ai/transcription.ts`. */
export const PRODUCTION_SPEECH_ENGINE_KEYS: readonly SpeechEngineKey[] = [
  'whisper.rn/whisper',
  'whisper.rn/parakeet-tdt',
  'transcribe.cpp/nemotron-asr',
  'transcribe.cpp/parakeet-tdt',
];
