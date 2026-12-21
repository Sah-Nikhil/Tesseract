import { Directory, File, Paths } from 'expo-file-system';
import { speechCandidate, type ModelArtifact, type SpeechCandidate } from '@tesseract/shared';

import { shareLog } from '@modules/share-intent';

import {
  LEGACY_SPEECH_ID,
  PHONE_ARTIFACTS,
  PHONE_SPEECH_CANDIDATES,
  phoneArtifact,
  phoneSpeechCandidate,
  QWEN3_TITLES,
  speechIdsCovering,
} from './artifacts';
import { modelsGeneration, notifyModelsChanged, onModelsChanged } from './readiness';
import {
  adoptLegacySpeech,
  installedSpeechIdsIn,
  isTrusted,
  recoverInterruptedTrial,
  resolvableSpeechIds,
  resolveSpeech,
  speechLoadFailed,
  speechLoadSucceeded,
  speechTranscribed,
  speechTrialSettled,
  speechTrialStarted,
  type SetupState,
} from './setupState';
import { setupStore } from './setupStore';

// One-tap AI setup: the single resolver for "which model file?" (plan, step 3: "Route model
// readiness checks and inference through the same selected model ID"). The pipeline's
// readiness check, the transcribe step, the title step and every status line call these — never
// a file path of their own.

/** Where installed models live: unchanged from before setup, so existing downloads are found. */
export const MODELS_DIR = new Directory(Paths.document, 'models');
/** Partial downloads, one per artifact, named by id so a re-queued job resumes its own file. */
export const STAGING_DIR = new Directory(MODELS_DIR, '.staging');

export function artifactFile(a: ModelArtifact): File {
  return new File(MODELS_DIR, a.filename);
}

export function stagingFile(a: ModelArtifact): File {
  return new File(STAGING_DIR, `${a.id}.part`);
}

export interface FileStat {
  size: number;
  mtime: number | null;
}

export function statFile(f: File): FileStat | null {
  try {
    if (!f.exists) return null;
    return { size: f.size ?? 0, mtime: f.modificationTime ?? null };
  } catch {
    return null;
  }
}

/** A file is complete only at its exact size. (Before setup the check was "within 5%".) */
export function isComplete(a: ModelArtifact): boolean {
  return statFile(artifactFile(a))?.size === a.bytes;
}

/**
 * Installed = complete *and* matching its SHA-256 record (same size and modification time as
 * when it was hashed). A pre-setup download is complete but has no record until the installer
 * hashes it (`verifyInstalledFiles`, once per file, at launch); until then nothing loads it.
 */
export function isInstalled(a: ModelArtifact): boolean {
  const stat = statFile(artifactFile(a));
  return stat !== null && stat.size === a.bytes && isTrusted(setupStore.get(), a.id, stat);
}

/** Complete files without a matching hash record: what `verifyInstalledFiles` must hash. */
export function unverifiedCompleteArtifacts(): ModelArtifact[] {
  return PHONE_ARTIFACTS.filter((a) => isComplete(a) && !isInstalled(a));
}

/** Speech candidates installed and verified, on a runtime this build ships. A former model
 *  whose deletion is recorded (`speech.retiring`, v0.37) no longer counts: nothing may load it,
 *  and Settings stops listing it, even if a restart left its file on disk for a moment. */
export function installedSpeechIds(): string[] {
  return installedSpeechIdsIn(setupStore.get(), SPEECH_IDS, speechInstalled, { forSetup: false });
}

/** v0.37 (review of 2026-12-10, S3): what setup's ranking and Apply count as installed. Also a
 *  model whose deletion is pending while its verified file is still there, so choosing it again
 *  reuses the file and calls the deletion off (`applySelection`). Never for inference. */
export function setupInstalledSpeechIds(): string[] {
  return installedSpeechIdsIn(setupStore.get(), SPEECH_IDS, speechInstalled, { forSetup: true });
}

const SPEECH_IDS = PHONE_SPEECH_CANDIDATES.map((c) => c.id);

function speechInstalled(id: string): boolean {
  const a = phoneSpeechCandidate(id)?.artifact;
  return a !== undefined && isInstalled(a);
}

/** Bring a pre-setup install under setup's record. Idempotent; call after `ready()`. */
export function adoptLegacy(): void {
  const legacy = speechCandidate(LEGACY_SPEECH_ID);
  if (!legacy) return;
  setupStore.update((s) => adoptLegacySpeech(s, isComplete(legacy.artifact)));
}

/** This app process. A trial marker from any other value was left by a process that died
 *  during the trial (`recoverInterruptedTrial`). */
const SESSION = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** v0.37: `languages` are a memo's capture languages; only a model covering every one of them
 *  is considered, in every slot (trial, active, previous), so the trial fallback can never hand
 *  a memo to a model that lacks its language. Omitted: any installed model (Settings' "which
 *  model is in use"). */
function resolutionFor(state: SetupState, languages?: readonly string[]) {
  const installed = installedSpeechIds();
  return resolveSpeech(state, languages ? speechIdsCovering(installed, languages) : installed, SESSION);
}

export interface ResolvedSpeech {
  /** Which runtime and network load it (`candidate.runtime`, `candidate.kind`): the transcribe
   *  step routes on these (`speechEngineFor`), never on the file name. */
  candidate: SpeechCandidate;
  path: string;
  trial: boolean;
}

/** The speech model the next transcription of a memo in `languages` will load, or null when no
 *  installed model covers them (no languages: any installed model). */
export function resolveSpeechModel(languages?: readonly string[]): ResolvedSpeech | null {
  const r = resolutionFor(setupStore.get(), languages);
  const candidate = r ? phoneSpeechCandidate(r.id) : null;
  if (!r || !candidate) return null;
  return { candidate, path: artifactFile(candidate.artifact).uri, trial: r.trial };
}

/**
 * v0.37 (the user's decision of 2026-12-08): an installed model on another runtime than
 * `failed`'s that covers `languages`, for the same-job fallback after an engine was called
 * wrongly (transcribe.cpp `ARGS`, `EngineCallError`). Slot order first (active, previous), then
 * any other installed covering model. No slot changes: the failing model is not at fault.
 */
export function resolveSpeechOnOtherRuntime(
  languages: readonly string[],
  failed: Pick<SpeechCandidate, 'id' | 'runtime'>,
): ResolvedSpeech | null {
  const state = setupStore.get();
  const covering = speechIdsCovering(installedSpeechIds(), languages);
  const preferred = [state.speech.activeId, state.speech.previousId].filter((x): x is string => typeof x === 'string');
  const order = [...preferred.filter((id) => covering.includes(id)), ...covering.filter((id) => !preferred.includes(id))];
  for (const id of order) {
    const c = phoneSpeechCandidate(id);
    if (c && c.id !== failed.id && c.runtime !== failed.runtime) return { candidate: c, path: artifactFile(c.artifact).uri, trial: false };
  }
  return null;
}

/** Whether a memo in `languages` can be transcribed now. Same answer the transcribe step will act
 *  on. Without languages: whether any speech model is usable at all. */
export function isSpeechReady(languages?: readonly string[]): boolean {
  return resolveSpeechModel(languages) !== null;
}

/** Whether a speech download queued now covers `languages` (the memo then waits for it rather
 *  than going to the desktop; `memoCoverage.ts`). */
export function isCoveringSpeechQueued(languages: readonly string[]): boolean {
  const queued = setupStore.get().jobs.filter((j) => j.role === 'speech').map((j) => j.artifactId);
  return speechIdsCovering(queued, languages).length > 0;
}

/** The title model, when installed. */
export function resolveTitleModelPath(): string | null {
  return isInstalled(QWEN3_TITLES) ? artifactFile(QWEN3_TITLES).uri : null;
}

export function isTitlesReady(): boolean {
  return resolveTitleModelPath() !== null;
}

/** A trial load starts now: record it, and wait for the record to reach storage, so a load
 *  that kills the process is recognised at the next launch instead of retried on every memo. */
export async function reportSpeechTrialStarting(id: string): Promise<void> {
  setupStore.update((s) => speechTrialStarted(s, id, SESSION));
  await setupStore.flush();
}

/** A trial's run ended without a verdict on the model (its transcription threw, its load did
 *  not): forget the marker, keep the trial. */
export function reportSpeechTrialSettled(id: string): void {
  setupStore.update((s) => speechTrialSettled(s, id));
}

/** A trial left unfinished by an earlier process counts as a failed load (ADR-0058: the
 *  previous model stays usable). Called before resolving a model for a transcription. */
export function recoverInterruptedSpeechTrial(): void {
  const before = setupStore.get();
  const after = setupStore.update((s) => recoverInterruptedTrial(s, SESSION));
  if (after === before) return;
  shareLog(`ai-setup: trial of ${before.speech.candidateId ?? '?'} did not finish in an earlier run; falling back`);
  notifyModelsChanged();
}

/** A speech model loaded. A trial becomes the active model (ADR-0058). */
export function reportSpeechLoaded(id: string): void {
  const before = setupStore.get();
  const after = setupStore.update((s) => speechLoadSucceeded(s, id));
  if (after !== before) shareLog(`ai-setup: ${id} loaded, now active`);
}

/** v0.37: a memo's transcript from `id` was saved. The first one from a newly active model
 *  proves it, which lets the previous model's file go (`installer.settlePreviousSpeechModel`). */
export function reportSpeechTranscribed(id: string): void {
  const before = setupStore.get();
  const after = setupStore.update((s) => speechTranscribed(s, id));
  if (after !== before) shareLog(`ai-setup: ${id} transcribed its first memo as the active model`);
}

/** A speech model failed to load. A trial is dropped and the previous model takes over at once;
 *  returns the model to fall back to in the same job — only one covering the memo's `languages`
 *  (v0.37) — or null. */
export function reportSpeechLoadFailed(id: string, reason: string, languages?: readonly string[]): ResolvedSpeech | null {
  const before = setupStore.get();
  const after = setupStore.update((s) => speechLoadFailed(s, id));
  if (after === before) return null;
  shareLog(`ai-setup: trial of ${id} failed to load (${reason}); falling back`);
  notifyModelsChanged();
  const next = resolveSpeechModel(languages);
  return next && next.candidate.id !== id ? next : null;
}

export function artifactLabel(id: string): string {
  return speechCandidate(id)?.label ?? (id === QWEN3_TITLES.id ? 'Qwen3 1.7B' : (phoneArtifact(id)?.filename ?? id));
}

// --- Readiness for React ----------------------------------------------------------------------

export interface ModelReadiness {
  /** The speech model the next transcription would use, or null. */
  speechId: string | null;
  /** v0.37: the languages of every model the resolver could use now, in its order. A memo is
   *  ready only when one of them covers its languages (`coverageIncludes`). */
  speechCoverage: readonly (readonly string[])[];
  speechTrial: boolean;
  titles: boolean;
  /** Complete files on disk, for Settings' rows. */
  installed: readonly string[];
}

let readinessCache: { state: SetupState; gen: number; value: ModelReadiness } | null = null;

/** Stable between changes, for `useSyncExternalStore`. Recomputed (a few file stats) only when
 *  setup's state or the model generation changed. */
export function readinessSnapshot(): ModelReadiness {
  const state = setupStore.get();
  const gen = modelsGeneration();
  if (readinessCache && readinessCache.state === state && readinessCache.gen === gen) return readinessCache.value;
  const speech = resolveSpeechModel();
  const value: ModelReadiness = {
    speechId: speech?.candidate.id ?? null,
    speechCoverage: resolvableSpeechIds(state, installedSpeechIds(), SESSION).map(
      (id) => phoneSpeechCandidate(id)?.languages ?? [],
    ),
    speechTrial: speech?.trial ?? false,
    titles: isTitlesReady(),
    installed: [...installedSpeechIds(), ...(isTitlesReady() ? [QWEN3_TITLES.id] : [])],
  };
  readinessCache = { state, gen, value };
  return value;
}

export function subscribeReadiness(listener: () => void): () => void {
  const a = setupStore.subscribe(listener);
  const b = onModelsChanged(listener);
  return () => {
    a();
    b();
  };
}

/**
 * Delete an installed model the phone is not using (Settings). The active model, a model on
 * trial, and the fallback are refused: deleting them would strand queued memos or the
 * fallback ADR-0058 promises.
 */
export function removeInstalledModel(id: string): boolean {
  const a = phoneArtifact(id);
  if (!a) return false;
  const s = setupStore.get().speech;
  const resolved = resolveSpeechModel();
  if (id === s.activeId || id === s.candidateId || id === s.previousId || id === resolved?.candidate.id) return false;
  try {
    const f = artifactFile(a);
    if (f.exists) f.delete();
  } catch {
    return false;
  }
  setupStore.update((st) => {
    if (!(id in st.verified)) return st;
    const verified = { ...st.verified };
    delete verified[id];
    return { ...st, verified };
  });
  notifyModelsChanged();
  return true;
}
