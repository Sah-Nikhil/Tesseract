// One-tap AI setup: the persisted state and every transition on it, as pure functions.
//
// The installer (`installer.ts`) and the model resolver (`resolver.ts`) bind this to disk,
// AsyncStorage and the network. Everything that decides — what is queued, in what order, what a
// failure does, which speech model inference uses and what happens when it fails to load — is
// here, so jest can drive it.
//
// The speech selection has three slots (ADR-0058: "takes effect at an inference job boundary
// after the replacement loads successfully"):
//   - `activeId`: the model inference uses, proven by a successful load (or the pre-setup
//     install, which ran before this file existed);
//   - `candidateId`: a newly verified model on trial: the next ordinary job loads it, and only
//     a successful load makes it active;
//   - `previousId`: what was active before the last switch, kept as a fallback on disk only
//     until the new active model has proven itself (v0.37, the user's decision of 2026-12-10):
//     it passed its trial load *and* transcribed one memo whose transcript was saved
//     (`activeProven`). Then its file is deleted (`previousRetireDecision`), unless a queued memo
//     still needs a language only it covers. The deletion is recorded first (`retiring`), so a
//     process killed half-way finishes or drops it at the next launch (`retireAction`).

import {
  DEFAULT_SPEECH_LANGUAGES,
  DEFAULT_SPEECH_PREFERENCE,
  parseSpeechLanguages,
  parseSpeechPreference,
  speechCandidate,
  normalizeTranscriptionMode,
  type SpeechPreference,
  type TranscriptionMode,
} from '@tesseract/shared';

import {
  artifactRole,
  LEGACY_SPEECH_ID,
  PHONE_ARTIFACTS,
  phoneArtifact,
  selectionArtifacts,
  speechIdsCovering,
  type ArtifactRole,
  type CapabilityNeeds,
} from './artifacts';

// Still 1 after `speedOfferDeclined`, `speedCalibration` and `modelOffersDeclined` were added: each is optional and read defensively, so
// an older record reads as "nothing declined", and an older build reading a newer record drops
// only that field. A bump would make an older build discard the whole record (its queue, its
// active model and the onboarding answer), because `parseSetupState` refuses other versions.
export const SETUP_STATE_VERSION = 1;

/** Persisted states only. Waiting for Wi-Fi, the desktop or memory is derived at run time. */
export type JobStatus = 'queued' | 'failed';

export interface InstallJob {
  artifactId: string;
  role: ArtifactRole;
  status: JobStatus;
  /** Consecutive failed attempts since the job was (re)queued. */
  attempts: number;
  error: string | null;
  /** Epoch ms before which an automatic retry waits; null = go now. */
  retryAt: number | null;
}

/** A file whose hash was checked: the size and modification time it had then. A file that
 *  still matches both is trusted without hashing again. */
export interface VerifiedFile {
  size: number;
  mtime: number | null;
  verifiedAt: number;
}

export interface SpeechSlots {
  activeId: string | null;
  candidateId: string | null;
  previousId: string | null;
  /** Models that failed to load on this phone; never resolved or re-selected automatically. */
  failedIds: string[];
  /** The app session that started loading `candidateId` and has not yet seen it load. Written
   *  (and flushed) before a trial load and cleared by its outcome, so a trial whose load or first
   *  transcription killed the process — no JS error, nothing reported — is found still set by
   *  the next session and treated as a failed load (`recoverInterruptedTrial`). Without it the
   *  phone would load the same model, and be killed, on every memo. */
  trialSession: string | null;
  /** v0.37: the active model has transcribed a memo (transcript saved) since it became active.
   *  Cleared by a promotion; the previous model's file is deleted only once this is true. An
   *  older record reads as false, so a fallback kept by an older build goes only after the next
   *  memo the active model transcribes. */
  activeProven: boolean;
  /** v0.37: a former model whose file is being deleted. Written (and flushed) before the delete
   *  and cleared after it, so a restart in between finishes the job, or drops it when the model
   *  is wanted again (`retireAction`). The resolver never uses it while set. */
  retiring: string | null;
}

export type OnboardingState = 'pending' | 'done' | 'skipped';

/** A switch the phone's own memos suggested and the user turned down (plan step 6,
 *  `speedTuning.ts`). Kept so the same suggestion is not shown again on every visit. */
export interface SpeedOfferDecline {
  /** The model that was offered. */
  candidateId: string;
  /** The speed correction the offer was based on (observed ÷ estimated wait). */
  factor: number;
  /** `finishedAt` of the newest memo the offer counted; later memos are "new". */
  newestMemoAt: number;
  /** `selection.appliedAt` when declined: applying setup again forgets the decline. */
  appliedAt: number | null;
  declinedAt: number;
}

/** v0.40: a better model the user was offered and turned down (`modelOffer.ts`). */
export interface ModelOfferDecline {
  candidateId: string;
  /** `selection.appliedAt` when declined: applying setup again forgets the decline. */
  appliedAt: number | null;
  declinedAt: number;
}

/** One model's speed as this phone's memos measured it (median load and compute per audio
 *  second, as `speedTuning.observedSpeed` gives it), and how many memos that was. */
export interface MemoSpeedRecord {
  candidateId: string;
  coldLoadMs: number;
  computeRtfFull: number;
  memos: number;
}

/**
 * The memo speeds a memo-tuned setup was applied with (plan step 6). The timing log is a
 * 60-record diagnostics ring, so the memos that justified a switch are gone after ~20 more memos;
 * without this, a later Apply ranked on lab figures alone and moved back. Fresh memos of a model
 * still in the log always win over its stored figure.
 */
export interface SpeedCalibration {
  observations: MemoSpeedRecord[];
  /** The selection it belongs to (`selection.speechId` / `appliedAt`) and the languages it was
   *  measured under. Outside that scope it is ignored (`speedTuning.usableCalibration`). Every
   *  Apply rewrites it (`applyPlan.commitApply`), so it always describes the current selection. */
  speechId: string;
  appliedAt: number;
  languages: string[];
}

export interface SetupState {
  version: typeof SETUP_STATE_VERSION;
  preference: SpeechPreference;
  /** The languages the user speaks (ADR-0060), in `SPEECH_LANGUAGES` order; never empty. A
   *  record from before languages existed reads as English, today's behaviour. Setup ranks on
   *  them and transcription decodes in them (`speechDecodeLanguage`). */
  languages: string[];
  onboarding: OnboardingState;
  /** What the last applied setup chose. Kept across app upgrades until the user applies again.
   *  `mode` is the transcription mode the queue was last built for (`followMode`). */
  selection: { speechId: string | null; titles: boolean; appliedAt: number; mode: TranscriptionMode | null } | null;
  /** Downloads the user cancelled since the last applied setup. Never re-queued automatically,
   *  not by a relaunch and not by a mode change; applying setup again clears it. */
  optOut: string[];
  speech: SpeechSlots;
  /** Keyed by artifact id. */
  verified: Record<string, VerifiedFile>;
  jobs: InstallJob[];
  /** The last suggestion from the phone's own speed the user declined, or null. A record from
   *  before this field reads as null. */
  speedOfferDeclined: SpeedOfferDecline | null;
  /** v0.40: every better model the user turned down since setup was applied. Absent in older records. */
  modelOffersDeclined: ModelOfferDecline[];
  /** The memo speeds the last memo-tuned setup used, or null. Absent in older records. */
  speedCalibration: SpeedCalibration | null;
  /** v0.37: why no speech model fits the stored languages and slider, from the last ranking
   *  (an Apply, or the launch check of an existing setup), or null when one fits. Persisted so
   *  onboarding, Settings and a relaunch all say it; it describes only the languages and slider
   *  it was worked out for (`speechUnavailableNow`). Absent in older records (null). */
  speechUnavailable: SpeechUnavailable | null;
}

export interface SpeechUnavailable {
  reasons: string[];
  languages: string[];
  preference: SpeechPreference;
  checkedAt: number;
}

export const INITIAL_SETUP_STATE: SetupState = {
  version: SETUP_STATE_VERSION,
  preference: DEFAULT_SPEECH_PREFERENCE,
  languages: [...DEFAULT_SPEECH_LANGUAGES],
  onboarding: 'pending',
  selection: null,
  optOut: [],
  speech: {
    activeId: null,
    candidateId: null,
    previousId: null,
    failedIds: [],
    trialSession: null,
    activeProven: false,
    retiring: null,
  },
  verified: {},
  jobs: [],
  speedOfferDeclined: null,
  modelOffersDeclined: [],
  speedCalibration: null,
  speechUnavailable: null,
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const speechIdOrNull = (v: unknown): string | null =>
  typeof v === 'string' && speechCandidate(v) ? v : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Put `id` in the trial slot (or empty it). A different candidate starts with no trial marker:
 *  the marker belongs to the model whose load it guards. */
function withCandidate(speech: SpeechSlots, id: string | null): SpeechSlots {
  if (speech.candidateId === id) return speech;
  return { ...speech, candidateId: id, trialSession: null };
}

/**
 * The stored form, read defensively. Anything unreadable falls back field by field, and a
 * corrupt blob is the initial state: a broken setup record must never stop capture, and the
 * worst it can cost is re-checking a hash.
 */
export function parseSetupState(raw: string | null): SetupState {
  if (!raw) return INITIAL_SETUP_STATE;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return INITIAL_SETUP_STATE;
  }
  if (!isObj(data) || data.version !== SETUP_STATE_VERSION) return INITIAL_SETUP_STATE;

  const onboarding: OnboardingState =
    data.onboarding === 'done' || data.onboarding === 'skipped' ? data.onboarding : 'pending';

  let selection: SetupState['selection'] = null;
  if (isObj(data.selection)) {
    selection = {
      speechId: speechIdOrNull(data.selection.speechId),
      titles: data.selection.titles === true,
      appliedAt: num(data.selection.appliedAt) ?? 0,
      // v0.37.2 (ADR-0061): a setup applied under the retired `both` reads as `phone` (the same
      // needs), so the migration is not mistaken for a mode change that re-plans the setup.
      mode: normalizeTranscriptionMode((data.selection as Record<string, unknown>).mode),
    };
  }
  const optOut = Array.isArray(data.optOut)
    ? data.optOut.filter((id, i, all): id is string => typeof id === 'string' && artifactRole(id) !== null && all.indexOf(id) === i)
    : [];

  const s = isObj(data.speech) ? data.speech : {};
  const speech: SpeechSlots = {
    activeId: speechIdOrNull(s.activeId),
    candidateId: speechIdOrNull(s.candidateId),
    previousId: speechIdOrNull(s.previousId),
    failedIds: Array.isArray(s.failedIds) ? s.failedIds.filter((id): id is string => speechIdOrNull(id) !== null) : [],
    trialSession: null,
    activeProven: s.activeProven === true,
    retiring: speechIdOrNull(s.retiring),
  };
  // A trial marker means nothing without the candidate it belongs to.
  if (speech.candidateId !== null && typeof s.trialSession === 'string') speech.trialSession = s.trialSession;

  const verified: Record<string, VerifiedFile> = {};
  if (isObj(data.verified)) {
    for (const [id, v] of Object.entries(data.verified)) {
      if (!phoneArtifact(id) || !isObj(v)) continue;
      const size = num(v.size);
      if (size === null) continue;
      verified[id] = { size, mtime: num(v.mtime), verifiedAt: num(v.verifiedAt) ?? 0 };
    }
  }

  const jobs: InstallJob[] = [];
  if (Array.isArray(data.jobs)) {
    for (const j of data.jobs) {
      if (!isObj(j) || typeof j.artifactId !== 'string') continue;
      const role = artifactRole(j.artifactId);
      if (!role || jobs.some((x) => x.artifactId === j.artifactId)) continue;
      jobs.push({
        artifactId: j.artifactId,
        role,
        status: j.status === 'failed' ? 'failed' : 'queued',
        attempts: Math.max(0, num(j.attempts) ?? 0),
        error: typeof j.error === 'string' ? j.error : null,
        retryAt: num(j.retryAt),
      });
    }
  }

  let speedOfferDeclined: SpeedOfferDecline | null = null;
  if (isObj(data.speedOfferDeclined)) {
    const d = data.speedOfferDeclined;
    const candidateId = speechIdOrNull(d.candidateId);
    const factor = num(d.factor);
    const newestMemoAt = num(d.newestMemoAt);
    if (candidateId !== null && factor !== null && factor > 0 && newestMemoAt !== null) {
      speedOfferDeclined = { candidateId, factor, newestMemoAt, appliedAt: num(d.appliedAt), declinedAt: num(d.declinedAt) ?? 0 };
    }
  }

  const modelOffersDeclined = (Array.isArray(data.modelOffersDeclined) ? data.modelOffersDeclined : []).flatMap((d): ModelOfferDecline[] => {
    const candidateId = isObj(d) ? speechIdOrNull(d.candidateId) : null;
    return isObj(d) && candidateId !== null ? [{ candidateId, appliedAt: num(d.appliedAt), declinedAt: num(d.declinedAt) ?? 0 }] : [];
  });

  let speedCalibration: SpeedCalibration | null = null;
  if (isObj(data.speedCalibration)) {
    const c = data.speedCalibration;
    const speechId = speechIdOrNull(c.speechId);
    const observations: MemoSpeedRecord[] = [];
    for (const o of Array.isArray(c.observations) ? c.observations : []) {
      if (!isObj(o)) continue;
      const candidateId = speechIdOrNull(o.candidateId);
      const coldLoadMs = num(o.coldLoadMs);
      const computeRtfFull = num(o.computeRtfFull);
      if (candidateId === null || coldLoadMs === null || coldLoadMs < 0 || computeRtfFull === null || computeRtfFull <= 0) continue;
      if (observations.some((x) => x.candidateId === candidateId)) continue;
      observations.push({ candidateId, coldLoadMs, computeRtfFull, memos: Math.max(0, num(o.memos) ?? 0) });
    }
    if (speechId !== null && observations.length > 0) {
      speedCalibration = { observations, speechId, appliedAt: num(c.appliedAt) ?? 0, languages: parseSpeechLanguages(c.languages) };
    }
  }

  let speechUnavailable: SpeechUnavailable | null = null;
  if (isObj(data.speechUnavailable)) {
    const u = data.speechUnavailable;
    const reasons = Array.isArray(u.reasons) ? u.reasons.filter((r): r is string => typeof r === 'string' && r !== '') : [];
    if (reasons.length > 0) {
      speechUnavailable = {
        reasons,
        languages: parseSpeechLanguages(u.languages),
        preference: parseSpeechPreference(u.preference),
        checkedAt: num(u.checkedAt) ?? 0,
      };
    }
  }

  return {
    version: SETUP_STATE_VERSION,
    preference: parseSpeechPreference(data.preference),
    languages: parseSpeechLanguages(data.languages),
    onboarding,
    selection,
    optOut,
    speech,
    verified,
    jobs,
    speedOfferDeclined,
    modelOffersDeclined,
    speedCalibration,
    speechUnavailable,
  };
}

export function serialiseSetupState(state: SetupState): string {
  return JSON.stringify(state);
}

// --- Legacy installs -----------------------------------------------------------------------

/**
 * A phone that downloaded Whisper before setup existed has the file and no record. It keeps
 * working exactly as before: the file becomes the active model (its hash is checked when
 * setup next runs). Called once the resolver knows whether the file is complete.
 */
export function adoptLegacySpeech(state: SetupState, legacyComplete: boolean): SetupState {
  if (!legacyComplete || state.speech.activeId || state.speech.candidateId) return state;
  if (state.speech.failedIds.includes(LEGACY_SPEECH_ID)) return state;
  return { ...state, speech: { ...state.speech, activeId: LEGACY_SPEECH_ID, activeProven: false } };
}

// --- The install queue ---------------------------------------------------------------------

/**
 * Apply a new setup: queue exactly `artifactIds`, in order, speech before titles.
 *
 * Deduplicated by artifact: a job already queued for the same file keeps its place and its
 * partial download; a failed one is re-queued with a clean slate. Jobs for files the new
 * setup no longer wants are dropped: a transfer in flight for one is stopped and its partial
 * kept (`transferAfterChange`), since a later setup or mode change may want it again; the
 * active model's file is never touched. Already-installed artifacts are not queued.
 */
export function applySelection(
  state: SetupState,
  input: {
    preference: SpeechPreference;
    /** The languages the selection was ranked for. Omitted keeps the stored ones. */
    languages?: readonly string[];
    speechId: string | null;
    titles: boolean;
    artifactIds: readonly string[];
    installedIds: readonly string[];
    now: number;
    /** The transcription mode the queue is built for. */
    mode?: TranscriptionMode | null;
  },
): SetupState {
  const wanted = unique(input.artifactIds).filter((id) => artifactRole(id) && !input.installedIds.includes(id));
  wanted.sort((a, b) => roleRank(artifactRole(a)) - roleRank(artifactRole(b)));
  const jobs: InstallJob[] = wanted.map((id) => {
    const prior = state.jobs.find((j) => j.artifactId === id);
    if (prior && prior.status === 'queued') return prior;
    return { artifactId: id, role: artifactRole(id) as ArtifactRole, status: 'queued', attempts: 0, error: null, retryAt: null };
  });
  // A model the user explicitly chose again gets another chance to load.
  const failedIds = input.speechId ? state.speech.failedIds.filter((id) => id !== input.speechId) : state.speech.failedIds;
  let speech: SpeechSlots = { ...state.speech, failedIds };
  // Choosing an installed model that is not active puts it on trial at the next job.
  if (input.speechId && input.installedIds.includes(input.speechId) && input.speechId !== speech.activeId) {
    speech = withCandidate(speech, input.speechId);
  }
  // v0.37 (review of 2026-12-10, S3): choosing again a former model whose deletion is pending,
  // while its verified file is still on disk, keeps it: the intent goes in this same update (the
  // deletion re-reads the state right before it unlinks), and the file goes on trial above.
  if (input.speechId && input.speechId === speech.retiring && input.installedIds.includes(input.speechId)) {
    speech = { ...speech, retiring: null };
  }
  // Choosing the active model again withdraws any trial.
  if (input.speechId && input.speechId === speech.activeId) speech = withCandidate(speech, null);
  // Choosing a model that still has to download withdraws a trial of a different one: the user
  // moved away from it, so the next memo must not promote it while the new choice downloads.
  if (input.speechId && !input.installedIds.includes(input.speechId) && speech.candidateId !== input.speechId) {
    speech = withCandidate(speech, null);
  }
  return {
    ...state,
    preference: input.preference,
    languages: input.languages ? parseSpeechLanguages(input.languages) : state.languages,
    selection: { speechId: input.speechId, titles: input.titles, appliedAt: input.now, mode: input.mode ?? null },
    optOut: [],
    speech,
    jobs,
  };
}

/**
 * The transcription mode changed since the queue was built. Rebuild the queue from the stored
 * selection for what the new mode needs — Desktop mode drops downloads no memo will use, a
 * switch back re-queues them — leaving out anything the user cancelled. Nothing else changes:
 * the selection and speech slots stay (an upgrade or a mode change never re-ranks).
 *
 * Only an actual change of mode does anything: a relaunch or the first `/health` answer of a
 * session with the same mode returns `state` itself, so a cancelled download stays cancelled.
 */
export function followMode(
  state: SetupState,
  input: { mode: TranscriptionMode; needs: CapabilityNeeds; installedIds: readonly string[] },
): SetupState {
  const sel = state.selection;
  if (!sel || sel.mode === input.mode) return state;
  const wanted = selectionArtifacts(sel, input.needs).filter(
    (id) => !input.installedIds.includes(id) && !state.optOut.includes(id),
  );
  const jobs: InstallJob[] = wanted.map(
    (id) =>
      state.jobs.find((j) => j.artifactId === id) ?? {
        artifactId: id,
        role: artifactRole(id) as ArtifactRole,
        status: 'queued',
        attempts: 0,
        error: null,
        retryAt: null,
      },
  );
  return { ...state, selection: { ...sel, mode: input.mode }, jobs };
}

function unique<T>(xs: readonly T[]): T[] {
  return xs.filter((x, i) => xs.indexOf(x) === i);
}

function roleRank(role: ArtifactRole | null): number {
  return role === 'speech' ? 0 : 1;
}

/** The job the installer should work next, or null. A job inside its retry wait is skipped. */
export function nextJob(state: SetupState, now: number): InstallJob | null {
  return state.jobs.find((j) => j.status === 'queued' && (j.retryAt === null || j.retryAt <= now)) ?? null;
}

/** When the earliest waiting retry is due, for the installer's timer. */
export function nextRetryAt(state: SetupState): number | null {
  const times = state.jobs.filter((j) => j.status === 'queued' && j.retryAt !== null).map((j) => j.retryAt as number);
  return times.length > 0 ? Math.min(...times) : null;
}

/** Automatic retries: 30 s, 2 min, 10 min, then the job waits for the user. */
export const RETRY_DELAYS_MS = [30_000, 120_000, 600_000] as const;

/** How often a low-memory phone is looked at again. */
export const MEMORY_RECHECK_MS = 60_000;

/**
 * When the installer should try hashing pre-setup files again after a pass that could not
 * finish, or null to stop trying until something else kicks it (a relaunch, Retry, a download).
 *
 * The re-check must not depend on a queued job: a phone upgrading with only a legacy model has
 * none, and without this timer that model stayed unusable for the whole session after one
 * low-memory launch. Low memory clears on its own, so it is re-checked every minute; a hash
 * that threw backs off like a failed download (30 s, 2 min, 10 min) and then stops, because a
 * build without the native hasher fails the same way every time.
 */
export function verifyRecheckDelayMs(outcome: 'done' | 'low-memory' | 'hash-error', hashErrors: number): number | null {
  if (outcome === 'done') return null;
  if (outcome === 'low-memory') return MEMORY_RECHECK_MS;
  return RETRY_DELAYS_MS[hashErrors - 1] ?? null;
}

export function jobFailed(state: SetupState, artifactId: string, error: string, now: number): SetupState {
  return {
    ...state,
    jobs: state.jobs.map((j) => {
      if (j.artifactId !== artifactId) return j;
      const attempts = j.attempts + 1;
      const delay = RETRY_DELAYS_MS[attempts - 1];
      return delay === undefined
        ? { ...j, attempts, status: 'failed', error, retryAt: null }
        : { ...j, attempts, status: 'queued', error, retryAt: now + delay };
    }),
  };
}

/** A verification failure (hash mismatch) is not a transport hiccup: one automatic retry from
 *  scratch, then it waits for the user. */
export function jobCorrupt(state: SetupState, artifactId: string, error: string, now: number): SetupState {
  return {
    ...state,
    jobs: state.jobs.map((j) => {
      if (j.artifactId !== artifactId) return j;
      return j.attempts >= 1
        ? { ...j, attempts: j.attempts + 1, status: 'failed', error, retryAt: null }
        : { ...j, attempts: j.attempts + 1, status: 'queued', error, retryAt: now + RETRY_DELAYS_MS[0] };
    }),
  };
}

/** The user tapped Retry: every failed or waiting job goes again now. */
export function retryJobs(state: SetupState): SetupState {
  return {
    ...state,
    jobs: state.jobs.map((j) => ({ ...j, status: 'queued', attempts: 0, retryAt: null })),
  };
}

/** The user cancelled one download. The active model is unaffected, and the cancel is
 *  remembered until setup is applied again (`optOut`). */
export function cancelJob(state: SetupState, artifactId: string): SetupState {
  const optOut = state.optOut.includes(artifactId) ? state.optOut : [...state.optOut, artifactId];
  return { ...state, optOut, jobs: state.jobs.filter((j) => j.artifactId !== artifactId) };
}

export type TransferAction =
  /** The job is still queued: let the transfer run. */
  | 'continue'
  /** A new setup or a mode change dropped the job. Stop the transfer and keep the partial:
   *  `followMode` re-queues it when the mode switches back, and the plan retains partials, so
   *  the next attempt resumes instead of starting again from 0 (on metered data, perhaps). */
  | 'stop-keep-partial'
  /** The user cancelled this download (`cancelJob`): stop and delete the partial. */
  | 'stop-delete-partial';

/**
 * What the installer does with the transfer in flight for `artifactId` after the state changed.
 * Without this a dropped job downloaded to the end and its verified file was then deleted.
 */
export function transferAfterChange(state: SetupState, artifactId: string, cancelledByUser: boolean): TransferAction {
  if (cancelledByUser) return 'stop-delete-partial';
  return state.jobs.some((j) => j.artifactId === artifactId) ? 'continue' : 'stop-keep-partial';
}

/**
 * A staged file verified and was promoted to its final name. The job leaves the queue, the
 * hash record is written, and a speech model goes on trial — or straight to active when the
 * phone had no usable model at all (there is nothing to fall back to, and the first load still
 * reports through `speechLoadFailed`).
 */
export function artifactInstalled(
  state: SetupState,
  artifactId: string,
  file: { size: number; mtime: number | null },
  now: number,
): SetupState {
  const verified = { ...state.verified, [artifactId]: { size: file.size, mtime: file.mtime, verifiedAt: now } };
  const jobs = state.jobs.filter((j) => j.artifactId !== artifactId);
  let speech = state.speech;
  if (artifactRole(artifactId) === 'speech' && state.selection?.speechId === artifactId) {
    speech =
      speech.activeId === artifactId
        ? withCandidate(speech, null)
        : speech.activeId === null
          ? { ...withCandidate(speech, null), activeId: artifactId, activeProven: false }
          : withCandidate(speech, artifactId);
  }
  return { ...state, verified, jobs, speech };
}

/** A file's hash was checked in place (a legacy or re-verified install). */
export function fileVerified(state: SetupState, artifactId: string, file: { size: number; mtime: number | null }, now: number): SetupState {
  return { ...state, verified: { ...state.verified, [artifactId]: { size: file.size, mtime: file.mtime, verifiedAt: now } } };
}

/** A file failed its hash check: forget its record. */
export function fileUnverified(state: SetupState, artifactId: string): SetupState {
  if (!(artifactId in state.verified)) return state;
  const verified = { ...state.verified };
  delete verified[artifactId];
  return { ...state, verified };
}

/** Whether a file on disk still matches its hash record. */
export function isTrusted(state: SetupState, artifactId: string, file: { size: number; mtime: number | null }): boolean {
  const v = state.verified[artifactId];
  const artifact = phoneArtifact(artifactId);
  if (!v || !artifact || file.size !== artifact.bytes || v.size !== file.size) return false;
  return v.mtime === null || file.mtime === null || v.mtime === file.mtime;
}

// --- Which speech model inference uses -------------------------------------------------------

export interface SpeechResolution {
  id: string;
  /** True when this load decides whether the model becomes active. */
  trial: boolean;
}

/**
 * The one answer to "which speech model?", shared by the pipeline's readiness check, the
 * transcribe step and the status shown in the app. `installed` lists models whose file is
 * complete on disk.
 */
/**
 * v0.37: every speech model the resolver could use right now, in its order (trial candidate,
 * active, previous), installed and not failed. With `installed` narrowed to a memo's languages
 * (`speechIdsCovering`) the first one is what that memo loads; the Stream bubble asks whether
 * any of them covers a memo.
 */
export function resolvableSpeechIds(
  state: SetupState,
  installed: readonly string[],
  session: string | null = null,
): string[] {
  const { activeId, candidateId, previousId, failedIds, trialSession } = state.speech;
  const usable = (id: string | null): id is string => id !== null && installed.includes(id) && !failedIds.includes(id);
  const interrupted = trialSession !== null && session !== null && trialSession !== session;
  const out: string[] = [];
  for (const id of [interrupted ? null : candidateId, activeId, previousId]) if (usable(id) && !out.includes(id)) out.push(id);
  return out;
}

/** v0.37: the ranking's verdict, kept in the record (`speechUnavailable`): set when no model
 *  fits, cleared when one does. Same object back when nothing changes. */
export function recordSpeechAvailability(
  state: SetupState,
  pick: { kind: 'selected' } | { kind: 'unavailable'; reasons: string[] },
  scope: { languages: readonly string[]; preference: SpeechPreference },
  now: number,
): SetupState {
  if (pick.kind === 'selected') return state.speechUnavailable === null ? state : { ...state, speechUnavailable: null };
  const languages = parseSpeechLanguages(scope.languages);
  const prev = state.speechUnavailable;
  if (
    prev &&
    prev.preference === scope.preference &&
    prev.languages.join(',') === languages.join(',') &&
    prev.reasons.join('\n') === pick.reasons.join('\n')
  ) {
    return state;
  }
  return { ...state, speechUnavailable: { reasons: [...pick.reasons], languages, preference: scope.preference, checkedAt: now } };
}

/** The stored verdict, only while it describes the stored languages and slider. */
export function speechUnavailableNow(state: SetupState): SpeechUnavailable | null {
  const u = state.speechUnavailable;
  if (!u) return null;
  if (u.preference !== state.preference || u.languages.join(',') !== state.languages.join(',')) return null;
  return u;
}

export function resolveSpeech(
  state: SetupState,
  installed: readonly string[],
  /** This app session (`recoverInterruptedTrial`). A candidate whose trial began in another
   *  session never finished loading there, so it is skipped even before that is recorded. */
  session: string | null = null,
): SpeechResolution | null {
  const { activeId, candidateId, previousId, failedIds, trialSession } = state.speech;
  const usable = (id: string | null): id is string => id !== null && installed.includes(id) && !failedIds.includes(id);
  const interrupted = trialSession !== null && session !== null && trialSession !== session;
  if (usable(candidateId) && !interrupted) return { id: candidateId, trial: true };
  if (usable(activeId)) return { id: activeId, trial: false };
  if (usable(previousId)) return { id: previousId, trial: false };
  return null;
}

/** A trial load is about to start in `session`. Persisted (and flushed) before the load, so a
 *  process killed by the load is recognised by the next session. */
export function speechTrialStarted(state: SetupState, id: string, session: string): SetupState {
  const s = state.speech;
  if (s.candidateId !== id || s.trialSession === session) return state;
  return { ...state, speech: { ...s, trialSession: session } };
}

/** A trial's run ended in this session without deciding anything about the model (the load
 *  worked, the transcription threw). The marker goes; the model stays on trial. */
export function speechTrialSettled(state: SetupState, id: string): SetupState {
  const s = state.speech;
  if (s.candidateId !== id || s.trialSession === null) return state;
  return { ...state, speech: { ...s, trialSession: null } };
}

/**
 * A trial that began in an earlier session and never reported an outcome: the process died
 * during the load or the first transcription (Android's low-memory killer, a native abort).
 * Treated exactly like a failed load, so the previous model stays in use (ADR-0058).
 */
export function recoverInterruptedTrial(state: SetupState, session: string): SetupState {
  const s = state.speech;
  if (s.candidateId === null || s.trialSession === null || s.trialSession === session) return state;
  return speechLoadFailed(state, s.candidateId);
}

/** A model loaded. A trial becomes active; the old active becomes the fallback. */
export function speechLoadSucceeded(state: SetupState, id: string): SetupState {
  const s = state.speech;
  if (s.candidateId === id) {
    return {
      ...state,
      speech: { ...withCandidate(s, null), activeId: id, previousId: s.activeId ?? s.previousId, activeProven: false },
    };
  }
  return state;
}

/**
 * A model on trial failed to load. It is marked failed and leaves the trial slot, so the same
 * job falls back to the active model at once and the trial is never retried automatically.
 *
 * A failure of the *active* model changes nothing here: it was proven on this phone, so its
 * failure is treated like any failed step (the queue's own retries, `pipeline_error`), exactly
 * as before setup existed. Demoting it on one bad load (low memory, say) would strand every
 * queued memo.
 */
export function speechLoadFailed(state: SetupState, id: string): SetupState {
  const s = state.speech;
  if (s.candidateId !== id) return state;
  const failedIds = s.failedIds.includes(id) ? s.failedIds : [...s.failedIds, id];
  return { ...state, speech: { ...withCandidate(s, null), failedIds } };
}

// --- Deleting the previous model once the new one has proven itself (v0.37) ----------------
//
// The user's decision of 2026-12-10: after a switch (slider or language change, or an accepted
// suggestion), the previous model's file (500–750 MB) stays as the fallback only until the new
// active model has (1) passed its trial load — `speechLoadSucceeded` — and (2) transcribed one
// memo whose transcript was saved — `speechTranscribed`. Then the file is deleted. A trial that
// fails never promotes, so the old model stays active and nothing is deleted.

/**
 * A memo's transcript from `id` was saved (the pipeline's success: complete text applied, not an
 * incomplete decode). When `id` is the active model it has now proven itself.
 */
export function speechTranscribed(state: SetupState, id: string): SetupState {
  const s = state.speech;
  if (s.activeId !== id || s.activeProven) return state;
  return { ...state, speech: { ...s, activeProven: true } };
}

/** The model file each id names, so two ids that share one file are never told apart. */
function fileOf(id: string): string {
  return phoneArtifact(id)?.filename ?? id;
}

/**
 * Whether the file of `id` is still wanted by anything but the previous slot: the active model,
 * a model on trial, the selection, a queued download (its staged partial would be deleted under
 * a transfer), or the title model. Compared by file name, not id, so another id or role sharing
 * the file keeps it.
 */
function fileStillWanted(state: SetupState, id: string): boolean {
  const s = state.speech;
  const wanted: (string | null | undefined)[] = [
    s.activeId,
    s.candidateId,
    state.selection?.speechId,
    ...state.jobs.map((j) => j.artifactId),
    ...PHONE_ARTIFACTS.filter((a) => artifactRole(a.id) !== 'speech').map((a) => a.id),
  ];
  const file = fileOf(id);
  return wanted.some((other) => typeof other === 'string' && fileOf(other) === file);
}

/** Whether the model `id` lists every language in `languages` (the resolver's own test). */
function modelCovers(id: string, languages: readonly string[]): boolean {
  return speechIdsCovering([id], languages).length > 0;
}

export type PreviousRetireDecision =
  /** Nothing to do: no previous model, the active one has not proven itself yet, or the file is
   *  still wanted elsewhere (`fileStillWanted`). */
  | { kind: 'keep' }
  /** The previous model would be deleted, but `memos` queued memos need a language only it of
   *  the two covers; asked again after the next transcription and at the next drain. */
  | { kind: 'defer'; memos: number }
  /** Record the intent (`retirePreviousStarted`), then delete. */
  | { kind: 'retire'; id: string };

/**
 * Whether the previous model's file can go now.
 *
 * `queuedMemoLanguages` holds the capture languages of every memo the queue would actually run
 * now — the change gate's own rule (`countsTowardSpeechQueue`: a speech step, retries included,
 * not `…:failed`, not desktop-transcribed, and covered by a resolvable model). The deletion is
 * deferred while any of them needs a language the active model does not list but the previous
 * model does: once the file is gone that memo could not be transcribed on the phone. Memos the
 * active model covers, or that neither model covers, do not hold it.
 */
export function previousRetireDecision(
  state: SetupState,
  queuedMemoLanguages: readonly (readonly string[])[],
): PreviousRetireDecision {
  const s = state.speech;
  const prev = s.previousId;
  if (prev === null || s.retiring !== null || s.activeId === null || !s.activeProven) return { kind: 'keep' };
  if (prev === s.activeId || fileStillWanted(state, prev)) return { kind: 'keep' };
  const active = s.activeId;
  const memos = queuedMemoLanguages.filter((langs) => !modelCovers(active, langs) && modelCovers(prev, langs)).length;
  return memos > 0 ? { kind: 'defer', memos } : { kind: 'retire', id: prev };
}

/**
 * The deletion of `id` is about to start: leave the previous slot (so no memo resolves it) and
 * record the intent. The caller flushes this to storage before touching the file.
 */
export function retirePreviousStarted(state: SetupState, id: string): SetupState {
  const s = state.speech;
  if (s.retiring === id && s.previousId !== id) return state;
  return { ...state, speech: { ...s, previousId: s.previousId === id ? null : s.previousId, retiring: id } };
}

export type RetireAction =
  | { kind: 'none' }
  /** Delete the file, its staged partial and its hash record, then `previousRetired`. */
  | { kind: 'delete'; id: string }
  /** The model is wanted again (chosen, on trial, active, queued, or a slot shares its file):
   *  forget the intent and keep the file (`retireCancelled`). */
  | { kind: 'cancel'; id: string };

/**
 * What to do with a recorded intent, in this session or after a restart: the same guards as the
 * decision, checked again at the moment of deletion, because the user may have chosen that model
 * again in between.
 */
export function retireAction(state: SetupState): RetireAction {
  const id = state.speech.retiring;
  if (id === null) return { kind: 'none' };
  if (id === state.speech.previousId || fileStillWanted(state, id)) return { kind: 'cancel', id };
  return { kind: 'delete', id };
}

/** The file of `id` is gone: forget its hash record and the intent. */
export function previousRetired(state: SetupState, id: string): SetupState {
  if (state.speech.retiring !== id) return state;
  const verified = { ...state.verified };
  delete verified[id];
  return { ...state, verified, speech: { ...state.speech, retiring: null } };
}

/**
 * v0.37 (review of 2026-12-10, B2/B3): the deletion of `id` is called off with its file still on
 * disk — its intent never reached storage, or a memo that would run needs a language only it
 * covers. The model goes back to the previous slot (when that slot is still empty), so it is the
 * fallback again and the next decision starts from scratch.
 */
export function retireAborted(state: SetupState, id: string): SetupState {
  const s = state.speech;
  if (s.retiring !== id) return state;
  return { ...state, speech: { ...s, retiring: null, previousId: s.previousId ?? id } };
}

/**
 * The installed speech models among `ids`, given which have a verified file on disk. Inference
 * (`forSetup: false`) skips a model whose deletion is pending (`retiring`): nothing may load it.
 * Setup's ranking and Apply (`forSetup: true`, review of 2026-12-10, S3) count it while its file
 * is there, so choosing it again reuses the file (and `applySelection` calls the deletion off)
 * instead of ranking it as a fresh download.
 */
export function installedSpeechIdsIn(
  state: SetupState,
  ids: readonly string[],
  verifiedOnDisk: (id: string) => boolean,
  opts: { forSetup: boolean },
): string[] {
  const retiring = state.speech.retiring;
  return ids.filter((id) => (opts.forSetup || id !== retiring) && verifiedOnDisk(id));
}

/** The intent for `id` is dropped without deleting anything. */
export function retireCancelled(state: SetupState, id: string): SetupState {
  if (state.speech.retiring !== id) return state;
  return { ...state, speech: { ...state.speech, retiring: null } };
}

// --- Suggestions from the phone's own speed --------------------------------------------------

/** The user turned down a suggested switch (`speedTuning.ts`). Nothing else changes. */
export function declineSpeedOffer(state: SetupState, decline: SpeedOfferDecline): SetupState {
  return { ...state, speedOfferDeclined: decline };
}

/** v0.40: the user turned down a better model (`modelOffer.ts`). Nothing else changes. Answers from
 *  before setup was last applied no longer count and are dropped. */
export function declineModelOffer(state: SetupState, decline: ModelOfferDecline): SetupState {
  const kept = state.modelOffersDeclined.filter((d) => d.appliedAt === decline.appliedAt && d.candidateId !== decline.candidateId);
  return { ...state, modelOffersDeclined: [...kept, decline] };
}

/** A memo-tuned setup was applied: keep the memo speeds it used beyond the timing log. */
export function speedCalibrated(state: SetupState, calibration: SpeedCalibration): SetupState {
  return { ...state, speedCalibration: calibration };
}

// --- Status ---------------------------------------------------------------------------------

/** Bytes still to download across the queue, given what is already staged per artifact. */
export function remainingQueueBytes(state: SetupState, staged: Readonly<Record<string, number>>): number {
  return state.jobs.reduce((sum, j) => {
    const a = phoneArtifact(j.artifactId);
    if (!a) return sum;
    return sum + Math.max(0, a.bytes - Math.min(a.bytes, staged[j.artifactId] ?? 0));
  }, 0);
}

/** A manual download from Settings (the title model, which setup only queues with evidence it
 *  fits). Deduplicated: a queued job is left alone, a failed one is re-queued. */
export function queueArtifact(state: SetupState, artifactId: string): SetupState {
  const role = artifactRole(artifactId);
  if (!role) return state;
  const prior = state.jobs.find((j) => j.artifactId === artifactId);
  if (prior?.status === 'queued') return state;
  const job: InstallJob = { artifactId, role, status: 'queued', attempts: 0, error: null, retryAt: null };
  const jobs = prior ? state.jobs.map((j) => (j.artifactId === artifactId ? job : j)) : [...state.jobs, job];
  return { ...state, jobs };
}
