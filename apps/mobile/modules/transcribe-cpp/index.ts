// v0.37 (ADR-0058): the raw native face of the TranscribeCpp module (transcribe.cpp on the
// phone's CPU). Call it through `src/ai/transcribeCpp.ts`, which owns the one-model rule,
// AbortSignal wiring and result checking; nothing else should import this file.
//
// `requireOptionalNativeModule`: the module is Android-only, and jest has no native
// modules at all, so a missing module is `null`, never a throw at import time.

import { requireOptionalNativeModule } from 'expo';

/** The CPU builds in the APK (`android/CMakeLists.txt`). There is no i8mm build (2026-12-10). */
export type TranscribeCppVariant = 'armv8' | 'dotprod';

export interface NativeTranscribeCppInfo {
  supportedVariants: TranscribeCppVariant[];
  autoVariant: TranscribeCppVariant;
  loadedVariant: TranscribeCppVariant | null;
  loadError: string | null;
  cpuFeatures: string[];
  modelPath: string | null;
}

/** What `load` resolves with (tcpp_core.h `load`). */
export interface NativeLoadResult {
  arch: string;
  modelVariant: string;
  backend: string;
  maxTimestampKind: string;
  loadMs: number;
  threads: number;
  libraryVariant: TranscribeCppVariant;
  modelPath: string;
}

export interface NativeTranscribeCppModule {
  info(): NativeTranscribeCppInfo;
  version(): string;
  load(modelPath: string, options: { threads?: number; variant?: TranscribeCppVariant | 'auto' }): Promise<NativeLoadResult>;
  /** Resolves with the run's JSON object (tcpp_core.h `run`), or `{ aborted: true, ... }`. */
  transcribe(
    wavPath: string,
    options: { token: string; language?: string; threads?: number },
  ): Promise<Record<string, unknown>>;
  abort(token: string): boolean;
  release(): Promise<boolean>;
}

export const TranscribeCppNative = requireOptionalNativeModule<NativeTranscribeCppModule>('TranscribeCpp');
