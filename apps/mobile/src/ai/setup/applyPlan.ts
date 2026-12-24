// One-tap AI setup: what Continue / Apply and a tapped speed suggestion write, as pure functions
// of the stored state, so the whole transaction is driven by jest. `setup.ts` only gathers the
// inputs (device check, timing log, mode, queue) and hands the result to the store in one update.
//
// Two rules hold here (second review of plan step 6, 2026-12-07):
//   - A tapped suggestion writes nothing until its commit, and at the commit it is checked
//     against the state as it is *then* (after every await, behind any Apply queued before it).
//     Only an ordinary Apply records its slider and languages up front.
//   - Selection, queue and memo-speed calibration change in one transition, so storage never
//     holds a new selection without the evidence that keeps it.

import {
  parseSpeechLanguages,
  rankSpeechModels,
  type SpeechCandidate,
  type SpeechDeviceProfile,
  type SpeechMeasurement,
  type SpeechPick,
  type SpeechPolicy,
  type SpeechPreference,
  type TranscriptionMode,
} from '@tesseract/shared';

import type { PipelineTiming } from '../pipelineTimings';
import { capabilityNeeds, selectionArtifacts, type CapabilityNeeds, type TitlesDecision } from './artifacts';
import { evaluateOffer, setupPick, type SetupOffer } from './modelOffer';
import { applySelection, followMode, recordSpeechAvailability, type SetupState, type SpeedCalibration } from './setupState';
import type { DeviceCheckSummary, SetupStore } from './setupStore';
import { confirmSpeedOffer, memoObservations, sameLanguages, type MemoTunedPick, type SpeedOfferTarget } from './speedTuning';

export type ApplyRequest =
  /** Continue / Apply from the setup screen. */
  | { kind: 'setup'; preference: SpeechPreference; languages: readonly string[] }
  /** "Switch to X", bound to the offer the tapped card was rendered from. */
  | { kind: 'accept'; target: SpeedOfferTarget };

/**
 * Written before the device check, only for a phone's *first* setup (no selection yet): its
 * slider, languages and onboarding answer, so a relaunch in the middle finishes the job
 * (`startAiSetup` re-applies when onboarding is done and no selection exists). When a selection
 * already exists nothing is written early: the new settings land in the same write as the new
 * selection, queue and calibration (`commitApply`), so a failed final write or a failed device
 * check can never leave new settings paired with the old selection. An acceptance writes
 * nothing here either — its card may be stale, and writing its settings first would overwrite
 * the very state it must be checked against.
 */
export function recordRequest(state: SetupState, req: ApplyRequest): SetupState {
  if (req.kind !== 'setup' || state.selection !== null) return state;
  const languages = parseSpeechLanguages(req.languages);
  if (state.preference === req.preference && state.onboarding === 'done' && sameLanguages(state.languages, languages)) {
    return state;
  }
  return { ...state, preference: req.preference, languages, onboarding: 'done' };
}

export interface CommitInput {
  req: ApplyRequest;
  profile: SpeechDeviceProfile;
  timings: readonly PipelineTiming[];
  mode: TranscriptionMode;
  needs: CapabilityNeeds;
  /** Speech and title artifact ids installed and verified now. */
  installedIds: readonly string[];
  /** The title-model decision for a speech pick (it depends on the space the pick leaves). */
  titlesFor: (pick: SpeechPick) => TitlesDecision;
  now: number;
  candidates?: readonly SpeechCandidate[];
  measurements?: readonly SpeechMeasurement[];
  policy?: SpeechPolicy;
}

export type CommitResult =
  | { kind: 'commit'; state: SetupState; pick: SpeechPick; titles: TitlesDecision; memoTuned: boolean }
  /** The tapped suggestion is no longer the current one. `state` is untouched; show `offer`. */
  | { kind: 'offer-changed'; offer: SetupOffer | null };

/**
 * The single transition at the commit boundary, run on the state as it is when every await is
 * done.
 *
 * - **Acceptance.** The target must match the current state exactly — slider, languages, the
 *   model in use and the selection the card was shown for — and a fresh evaluation must name the
 *   same suggestion (`confirmSpeedOffer`). Then exactly that model is applied with the stored
 *   slider and languages. Otherwise nothing changes and the fresh suggestion (or none) is
 *   returned for the card.
 * - **Ordinary Apply.** The memo-corrected pick when the rules trust it, else the lab ranking.
 * - **Calibration**, in the same returned state: the memo speeds the decision saw (fresh memos
 *   of a model replace its stored figure; stored figures count only while scoped to the
 *   current selection and languages), re-scoped to the new selection. Rewritten on every
 *   commit, lab pick or not, so a figure fresh memos superseded never comes back after the log
 *   forgets them.
 */
export function commitApply(state: SetupState, input: CommitInput): CommitResult {
  const { req, profile, timings } = input;
  const ctx = { profile, candidates: input.candidates, measurements: input.measurements, policy: input.policy };

  let preference: SpeechPreference;
  let languages: string[];
  let tuned: MemoTunedPick | null = null;
  let pick: SpeechPick;
  if (req.kind === 'accept') {
    const t = req.target;
    const fresh = evaluateOffer({ ...ctx, state, timings });
    const stillSame =
      t.preference === state.preference &&
      sameLanguages(t.languages, state.languages) &&
      t.activeId === state.speech.activeId &&
      t.appliedAt === (state.selection?.appliedAt ?? null);
    if (!stillSame) return { kind: 'offer-changed', offer: fresh.kind === 'offer' ? fresh.offer : null };
    const confirmed = confirmSpeedOffer(t, fresh);
    if (confirmed.kind === 'changed') return { kind: 'offer-changed', offer: confirmed.offer };
    preference = state.preference;
    languages = [...state.languages];
    pick = confirmed.pick;
    // The figures below are kept either way; only a speed suggestion is worked out from the memos.
    if (fresh.kind === 'offer' && fresh.offer.kind === 'speed') tuned = { pick, observations: memoObservations(timings, state) };
  } else {
    preference = req.preference;
    languages = parseSpeechLanguages(req.languages);
    ({ pick, tuned } = setupPick({ ...ctx, state, timings, preference, languages }));
  }

  const speechId = pick.kind === 'selected' ? pick.candidateId : null;
  const titles = input.titlesFor(pick);
  const applied = applySelection(state, {
    preference,
    languages,
    speechId,
    titles: titles.include,
    artifactIds: selectionArtifacts({ speechId, titles: titles.include }, input.needs),
    installedIds: input.installedIds,
    now: input.now,
    mode: input.mode,
  });
  // An ordinary Apply resets opt-outs (the user chose a setup again; `applySelection`). Taking a
  // speech suggestion is about speech only: every other Cancel stands — including one made
  // after the tap, since this runs on the state at the commit — and only the accepted model
  // itself leaves the opt-out list, because tapping Switch is consent to download it.
  let selected: SetupState = applied;
  if (req.kind === 'accept') {
    const optOut = state.optOut.filter((id) => id !== speechId);
    selected = { ...applied, optOut, jobs: applied.jobs.filter((j) => !optOut.includes(j.artifactId)) };
  } else {
    selected = { ...applied, onboarding: 'done' };
  }

  // Stored figures are read against the *old* selection's scope; the result is re-scoped to the
  // new one. Languages that changed retire them (`memoObservations` scopes by language).
  const observations = tuned?.observations ?? memoObservations(timings, { ...state, languages });
  const speedCalibration: SpeedCalibration | null =
    speechId !== null && observations.length > 0 ? { observations, speechId, appliedAt: input.now, languages } : null;

  // v0.37: the verdict is kept with the selection, so onboarding, Settings and a relaunch can say
  // why no model fits (a Hindi setup in a build without transcribe.cpp).
  const recorded = recordSpeechAvailability({ ...selected, speedCalibration }, pick, { languages, preference }, input.now);
  return { kind: 'commit', state: recorded, pick, titles, memoTuned: tuned !== null };
}

/**
 * v0.37: the launch check of an existing setup. A phone set up before the verdict was kept (or
 * whose build, and so whose runtimes, changed since) has no stored reason; this ranks the
 * stored slider and languages on the device check and keeps only the verdict. It never changes
 * the selection or the queue ("an upgrade keeps the existing selection until the user applies a
 * new setup", plan step 3). Same object back when nothing changes, and nothing for a phone that
 * has not finished setup.
 */
export function availabilityAfterCheck(
  state: SetupState,
  ctx: {
    profile: SpeechDeviceProfile;
    now: number;
    candidates?: readonly SpeechCandidate[];
    measurements?: readonly SpeechMeasurement[];
    policy?: SpeechPolicy;
  },
): SetupState {
  if (state.onboarding !== 'done' || !state.selection) return state;
  const pick = rankSpeechModels({
    preference: state.preference,
    languages: state.languages,
    profile: ctx.profile,
    candidates: ctx.candidates,
    measurements: ctx.measurements,
    policy: ctx.policy,
  });
  return recordSpeechAvailability(state, pick, { languages: state.languages, preference: state.preference }, ctx.now);
}

// --- The sequence, with its effects injected ------------------------------------------------

/** `queue-busy` (v0.37, ADR-0058 2026-12-10): a setup already exists and memos still wait for or
 *  are in the transcribe step (`changeGate.ts`); nothing was read or written. */
export type ApplyOutcome = 'applied' | 'offer-changed' | 'failed' | 'queue-busy';

/** Memo queue counts that change what the phone needs (`capabilityNeeds`). */
export interface PendingRows {
  speech: number;
  titles: number;
}

/** Everything `runApply` touches outside the state, so jest can drive the interleavings. */
export interface ApplyDeps {
  store: Pick<SetupStore, 'hydrated' | 'get' | 'update' | 'runtime' | 'patchRuntime'>;
  checkDevice(): Promise<{ profile: SpeechDeviceProfile; summary: DeviceCheckSummary }>;
  hydrateTimings(): Promise<void>;
  timings(): readonly PipelineTiming[];
  /** Resolves once the stored transcription mode has been read. */
  modeReady(): Promise<void>;
  /** The transcription mode right now, synchronously. Read once, at the commit. */
  modeNow(): TranscriptionMode;
  /** The memo queue's counts (a SQLite read). */
  pendingRows(): Promise<PendingRows>;
  /** v0.37: memos holding the model configuration fixed (`speechQueueCount`, `changeGate.ts`). */
  speechQueueCount(): Promise<number>;
  installedIds(): string[];
  titlesFor(summary: DeviceCheckSummary, needs: CapabilityNeeds): (pick: SpeechPick) => TitlesDecision;
  adoptLegacy(): void;
  kickInstaller(): void;
  now(): number;
  trace(message: string): void;
  /** Ranking inputs; production leaves them to the shared catalog. */
  candidates?: readonly SpeechCandidate[];
  measurements?: readonly SpeechMeasurement[];
}

/**
 * One Apply (or acceptance), start to finish. Every read that waits — the stored record, the
 * device check, the timing log, the stored mode, the memo queue — happens first. Then, with
 * nothing awaited in between, one synchronous snapshot of the mode is taken and the persisted
 * mode, the capability needs and the whole decision are derived from it inside a single store
 * update. A mode that changed while the queue was being read is therefore the one committed: a
 * switch to Desktop during an Apply leaves no phone download behind. The installer is kicked
 * only when the committed queue has work.
 */
export async function runApply(req: ApplyRequest, deps: ApplyDeps): Promise<ApplyOutcome> {
  const { store } = deps;
  await store.hydrated();
  // v0.37 (ADR-0058, 2026-12-10): a change of an existing setup — slider, languages, Apply, or a
  // tapped suggestion — waits for an empty transcription queue. The screen disables the controls
  // with the count; this is the same rule where it is enforced. A first setup is not a change.
  // A memo recorded after this check is one "recorded during the download": the current model
  // takes it, and the new one takes over after the memo in progress (`modelGate`).
  if (store.get().selection !== null) {
    const busy = await deps.speechQueueCount();
    if (busy > 0) {
      deps.trace(`${req.kind === 'accept' ? 'switch' : 'apply'} refused: ${busy} memo(s) still transcribing`);
      return 'queue-busy';
    }
  }
  store.update((s) => recordRequest(s, req));
  deps.adoptLegacy();
  const phaseBefore = store.runtime().phase;
  store.patchRuntime({ phase: 'checking', notice: null });
  try {
    const { profile, summary } = await deps.checkDevice();
    await deps.hydrateTimings();
    await deps.modeReady();
    const rows = await deps.pendingRows();

    // The commit boundary: nothing is awaited from here to the end of the update.
    let result: CommitResult | null = null;
    let committedMode: TranscriptionMode | null = null;
    store.update((s) => {
      const mode = deps.modeNow();
      committedMode = mode;
      const needs = capabilityNeeds({ mode, pendingSpeechRows: rows.speech, pendingTitleRows: rows.titles });
      result = commitApply(s, {
        req,
        profile,
        timings: deps.timings(),
        mode,
        needs,
        installedIds: deps.installedIds(),
        now: deps.now(),
        titlesFor: deps.titlesFor(summary, needs),
        candidates: deps.candidates,
        measurements: deps.measurements,
      });
      return result.kind === 'commit' ? result.state : s;
    });
    const outcome = result as CommitResult | null;
    if (!outcome) throw new Error('setup state did not update');
    if (outcome.kind === 'offer-changed') {
      store.patchRuntime({ phase: phaseBefore === 'checking' ? 'ready' : phaseBefore, speedOffer: outcome.offer });
      deps.trace(`suggestion ${req.kind === 'accept' ? req.target.candidateId : '?'} changed before apply -> ${outcome.offer?.candidateId ?? 'none'}`);
      return 'offer-changed';
    }
    const { pick, titles, memoTuned } = outcome;
    const s = store.get();
    deps.trace(
      `check: chip ${summary.chip ?? '?'}, ${summary.ramGb ?? '?'} GB, free ${summary.freeBytes ?? '?'}; ` +
        `${s.preference} [${s.languages.join(',')}] mode ${committedMode ?? '?'} -> ` +
        `${pick.kind === 'selected' ? `${pick.candidateId} (${pick.basis}${memoTuned ? ', memo-tuned' : ''})` : 'none'}`,
    );
    store.patchRuntime({ phase: 'ready', check: summary, speechPick: pick, titles, speedOffer: null });
    deps.trace(`queued: ${s.jobs.map((j) => j.artifactId).join(', ') || 'nothing'}`);
    if (s.jobs.length > 0) deps.kickInstaller();
    return 'applied';
  } catch (e) {
    store.patchRuntime({
      phase: 'idle',
      notice: `Setup could not finish: ${e instanceof Error ? e.message : String(e)}. Try again from Settings.`,
    });
    return 'failed';
  }
}

/**
 * The transcription mode changed (or launch caught up with a stored one): rebuild the queue
 * from the stored selection (`followMode`). Same rule as `runApply`: the queue is read first,
 * then one synchronous mode snapshot decides both the mode recorded and the needs.
 */
export async function runFollowMode(
  deps: Pick<ApplyDeps, 'store' | 'modeReady' | 'modeNow' | 'pendingRows' | 'installedIds' | 'kickInstaller' | 'trace'>,
): Promise<void> {
  const { store } = deps;
  await store.hydrated();
  if (!store.get().selection) return;
  await deps.modeReady();
  const rows = await deps.pendingRows();
  const before = store.get();
  let mode: TranscriptionMode | null = null;
  const after = store.update((s) => {
    mode = deps.modeNow();
    const needs = capabilityNeeds({ mode, pendingSpeechRows: rows.speech, pendingTitleRows: rows.titles });
    return followMode(s, { mode, needs, installedIds: deps.installedIds() });
  });
  if (after === before) return;
  deps.trace(
    `mode ${mode ?? '?'}: queue ${before.jobs.map((j) => j.artifactId).join(', ') || 'nothing'} -> ${after.jobs.map((j) => j.artifactId).join(', ') || 'nothing'}`,
  );
  if (after.jobs.length > 0) deps.kickInstaller();
}
