// One-tap AI setup: the phone's artifacts beyond speech, and which capabilities a phone needs.
//
// Pure, no native imports, so jest reaches it (apps/mobile/CLAUDE.md, "Only pure logic is tested").

import {
  candidateCovers,
  isTranscribeCppCpuVariant,
  isTranscribeCppProductionBuild,
  SPEECH_CANDIDATES,
  SPEECH_MEASUREMENTS,
  transcribeCppProductionBuild,
  WHISPER_RN_BUILD,
  WHISPER_TURBO,
  type ModelArtifact,
  type SpeechCandidate,
  type SpeechMeasurement,
  type SpeechRuntime,
  type SpeechRuntimeBuild,
  type TranscribeCppCpuVariant,
  type TranscriptionMode,
} from '@tesseract/shared';

/**
 * The speech runtimes this phone build contains (ADR-0058, 2026-12-07 amendment: setup ranks
 * (runtime, model) pairs): whisper.rn, and since plan step 4 the production transcribe.cpp module
 * (`modules/transcribe-cpp`, called through `ai/transcribeCpp.ts`). The lab-only `TranscribeLab`
 * module is never one of them.
 */
export const PHONE_SPEECH_RUNTIME_KINDS: readonly SpeechRuntime[] = ['whisper.rn', 'transcribe.cpp'];

/**
 * The exact runtime builds this phone runs, as the device check declares them in
 * `profile.runtimes`: a lab row counts only on the same build. whisper.rn's build is fixed;
 * transcribe.cpp's depends on the CPU variant the module loads on this phone
 * (`transcribeCppProductionBuild`), or is absent (null) when the module is not in the APK or
 * cannot load here.
 */
export function phoneSpeechRuntimes(transcribeCppVariant: TranscribeCppCpuVariant | null): SpeechRuntimeBuild[] {
  const builds: SpeechRuntimeBuild[] = [{ runtime: 'whisper.rn', build: WHISPER_RN_BUILD }];
  if (transcribeCppVariant) builds.push({ runtime: 'transcribe.cpp', build: transcribeCppProductionBuild(transcribeCppVariant) });
  return builds;
}

/**
 * The transcribe.cpp CPU variant this phone declares, from the module's `info()` (v0.37):
 * - the variant already loaded in this process (it is what runs, including the armv8 fallback
 *   after a dotprod library failed to load);
 * - else null when the last load attempt failed (`loadError`): a build that cannot load must not
 *   be declared;
 * - else the auto choice the first load will make.
 * Not persisted across processes: a fresh process that has not loaded yet declares the auto
 * choice again even if an earlier one fell back (each run's own row names the build it loaded).
 */
export function declaredTranscribeCppVariant(
  info: { loadedVariant: unknown; autoVariant: unknown; loadError: string | null } | null,
): TranscribeCppCpuVariant | null {
  if (!info) return null;
  if (isTranscribeCppCpuVariant(info.loadedVariant)) return info.loadedVariant;
  if (info.loadError) return null;
  return isTranscribeCppCpuVariant(info.autoVariant) ? info.autoVariant : null;
}

/**
 * The candidates a phone build may install, resolve, load and list (v0.37): those on a runtime it
 * contains, and for transcribe.cpp only those with a recorded row on a production build of the
 * module (any CPU variant; the ranker then counts only the row for the phone's own variant).
 * A transcribe.cpp candidate with no such row cannot be queued, verified, resolved or loaded,
 * and the ranker says the build is unmeasured. (Nemotron has had production rows for all three
 * CPU variants since the lab-10 runs of 2026-12-09.)
 */
export function phoneSpeechCandidatesFor(
  candidates: readonly SpeechCandidate[],
  measurements: readonly SpeechMeasurement[],
): SpeechCandidate[] {
  return candidates.filter((c) => {
    if (!PHONE_SPEECH_RUNTIME_KINDS.includes(c.runtime)) return false;
    if (c.runtime !== 'transcribe.cpp') return true;
    return measurements.some(
      (m) => m.candidateId === c.id && m.runtime === 'transcribe.cpp' && isTranscribeCppProductionBuild(m.runtimeBuild),
    );
  });
}

/** The speech candidates this build can run (`phoneSpeechCandidatesFor` on the recorded rows). */
export const PHONE_SPEECH_CANDIDATES: readonly SpeechCandidate[] = phoneSpeechCandidatesFor(
  SPEECH_CANDIDATES,
  SPEECH_MEASUREMENTS,
);

/** A candidate this build can run, by id; null for unknown ids, other runtimes and gated
 *  transcribe.cpp candidates. */
export function phoneSpeechCandidate(id: string | null | undefined): SpeechCandidate | null {
  return PHONE_SPEECH_CANDIDATES.find((c) => c.id === id) ?? null;
}

/**
 * The ids, of those given, whose model transcribes every one of a memo's languages (v0.37). The
 * resolver only ever chooses among these for a memo, its trial fallback included, so a model is
 * never handed a memo in a language it lacks: Parakeet (no Hindi) never writes a Hindi memo,
 * whichever slot it holds. Order is kept.
 */
export function speechIdsCovering(ids: readonly string[], languages: readonly string[]): string[] {
  return ids.filter((id) => {
    const c = phoneSpeechCandidate(id);
    return c !== null && candidateCovers(c, languages);
  });
}

/** English, the decode language before the user chose any (ADR-0060). The pipeline now
 *  decodes in the stored choice (`speechDecodeLanguage(setupStore.get().languages)`), which
 *  is exactly this for a phone that never chose; the lab benchmark keeps measuring in it. */
export const PHONE_SPEECH_LANGUAGE = 'en';

/** Qwen3 1.7B Q8_0, the phone's title and summary model — unchanged from before setup, now
 *  pinned to one revision of Qwen's official repo with its LFS size and hash (2026-12-05). */
export const QWEN3_TITLES: ModelArtifact = {
  id: 'qwen3-1.7b-q8_0',
  filename: 'Qwen3-1.7B-Q8_0.gguf',
  url: 'https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/90862c4b9d2787eaed51d12237eafdfe7c5f6077/Qwen3-1.7B-Q8_0.gguf',
  bytes: 1_834_426_016,
  sha256: '061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a',
};

/** A recorded run of the title model on one hardware class (same rules as speech runs). */
export interface TitleMeasurement {
  artifactId: string;
  chip: string;
  ramGb: number;
  peakRssBytes: number;
  record: string;
}

/** Empty until a lab run is recorded. Until then setup never queues the 1.8 GB title model by
 *  itself on any phone; it stays a manual download in Settings, as before. */
export const TITLE_MEASUREMENTS: readonly TitleMeasurement[] = [];

export type ArtifactRole = 'speech' | 'titles';

export function artifactRole(id: string): ArtifactRole | null {
  if (id === QWEN3_TITLES.id) return 'titles';
  return phoneSpeechCandidate(id) ? 'speech' : null;
}

/** Every artifact the phone knows how to install, speech candidates first (only
 *  `PHONE_SPEECH_CANDIDATES`). */
export const PHONE_ARTIFACTS: readonly ModelArtifact[] = [...PHONE_SPEECH_CANDIDATES.map((c) => c.artifact), QWEN3_TITLES];

export function phoneArtifact(id: string | null | undefined): ModelArtifact | null {
  return PHONE_ARTIFACTS.find((a) => a.id === id) ?? null;
}

/** The speech model a phone used before setup existed. Its file name is unchanged, so an
 *  existing download is found and reused (after its hash is checked). */
export const LEGACY_SPEECH_ID = WHISPER_TURBO.id;

export interface CapabilityNeeds {
  /** A speech model must be installed. */
  speech: boolean;
  /** Install speech before anything else: the current mode transcribes on this phone. */
  speechFirst: boolean;
  /** Titles are wanted (still subject to fit; see `titlesDecision`). */
  titles: boolean;
}

/**
 * What a phone needs, from its current transcription mode and the work already queued.
 *
 * Desktop mode captures nothing for the phone to transcribe or title, so it needs no model —
 * except for memos captured earlier in Phone or Both mode that are still queued here: their
 * mode at capture still owns them (ADR-0050), so they keep the models they need.
 */
export function capabilityNeeds(input: {
  mode: TranscriptionMode;
  pendingSpeechRows: number;
  pendingTitleRows: number;
}): CapabilityNeeds {
  const phoneTranscribes = input.mode !== 'desktop';
  const speech = phoneTranscribes || input.pendingSpeechRows > 0;
  return {
    speech,
    speechFirst: phoneTranscribes,
    titles: phoneTranscribes || input.pendingTitleRows > 0 || input.pendingSpeechRows > 0,
  };
}

export type TitlesDecision =
  | { include: true; reason: 'installed' | 'measured' }
  | { include: false; reason: 'not-needed' | 'unmeasured' | 'no-fit' | 'no-space' };

/** Whether setup queues the title model. Only with evidence it fits (a recorded run), or when
 *  it is already installed. */
export function titlesDecision(input: {
  wanted: boolean;
  installed: boolean;
  chip: string | null;
  ramGb: number | null;
  totalRamBytes: number | null;
  freeBytesAfterSpeech: number | null;
  headroomBytes: number;
  reserveBytes: number;
  measurements?: readonly TitleMeasurement[];
}): TitlesDecision {
  if (!input.wanted) return { include: false, reason: 'not-needed' };
  if (input.installed) return { include: true, reason: 'installed' };
  const runs = (input.measurements ?? TITLE_MEASUREMENTS).filter((m) => m.artifactId === QWEN3_TITLES.id);
  const here = runs.find((m) => m.chip === input.chip && m.ramGb === input.ramGb);
  const peak = here ? here.peakRssBytes : runs.length > 0 ? Math.max(...runs.map((m) => m.peakRssBytes)) : null;
  if (peak === null) return { include: false, reason: 'unmeasured' };
  if (input.totalRamBytes === null || peak + input.headroomBytes > input.totalRamBytes) {
    return { include: false, reason: 'no-fit' };
  }
  if (input.freeBytesAfterSpeech !== null && input.freeBytesAfterSpeech < QWEN3_TITLES.bytes + input.reserveBytes) {
    return { include: false, reason: 'no-space' };
  }
  return { include: true, reason: 'measured' };
}

/**
 * The artifacts a setup queues: the selected speech model when speech is needed, then the
 * title model when it is wanted and was included. Used when setup is applied and again when
 * the transcription mode changes (a switch to Desktop drops downloads no memo will use; a
 * switch back re-queues the same selection).
 */
export function selectionArtifacts(
  selection: { speechId: string | null; titles: boolean } | null,
  needs: CapabilityNeeds,
): string[] {
  if (!selection) return [];
  const ids: string[] = [];
  if (needs.speech && selection.speechId) ids.push(selection.speechId);
  if (needs.titles && selection.titles) ids.push(QWEN3_TITLES.id);
  return ids;
}
