// v0.37 (ADR-0058, 2026-12-07 amendment): transcribe.cpp on the phone, the runtime for
// models whisper.rn cannot run (Nemotron 3.5 for English + Hindi, SraVaani for Hindi).
//
// The engine seam calls this file; the logic and its tests live in `transcribeCppCore.ts`.
// The native module is optional: in a build without it (or under jest) `transcribeCpp.available`
// is false and every call rejects with ERR_TRANSCRIBE_CPP_UNAVAILABLE instead of crashing.
//
//   await transcribeCpp.load(modelPath, { threads: 4 })
//   const r = await transcribeCpp.transcribe(wavPath, { language: 'hi', signal })
//   await transcribeCpp.release()
//
// or `transcribeCppOnce(modelPath, wavPath, opts)`, which releases on every path. An abort
// rejects with `TranscribeCppAbortError` (name 'AbortError') once native code stopped.

import { File } from 'expo-file-system';
import { GGUF_LANGUAGES_HEAD_BYTES, ggufLanguages } from '@tesseract/shared';

import { TranscribeCppNative } from '../../modules/transcribe-cpp';
import { createTranscribeCpp } from './transcribeCppCore';

export * from './transcribeCppCore';

export const transcribeCpp = createTranscribeCpp(TranscribeCppNative);

export const loadTranscribeCpp = transcribeCpp.load;
export const transcribeWithTranscribeCpp = transcribeCpp.transcribe;
export const releaseTranscribeCpp = transcribeCpp.release;
export const transcribeCppOnce = transcribeCpp.transcribeOnce;

/**
 * The model's own language list, GGUF `general.languages`, read from the first
 * `GGUF_LANGUAGES_HEAD_BYTES` of the file (never the whole file). The native module does not
 * report it, and transcribe.cpp accepts a hint only in exactly this spelling
 * (`speech-language-hint.ts`). Null on any failure: the hint then goes as the plain code.
 */
export function readGgufLanguages(modelPath: string): string[] | null {
  try {
    const file = new File(modelPath.startsWith('/') ? `file://${modelPath}` : modelPath);
    const size = file.size ?? 0;
    if (size <= 0) return null;
    const handle = file.open();
    try {
      return ggufLanguages(handle.readBytes(Math.min(GGUF_LANGUAGES_HEAD_BYTES, size)));
    } finally {
      handle.close();
    }
  } catch {
    return null;
  }
}
