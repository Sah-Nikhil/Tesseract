import { parseSpeechLanguages, SPEECH_POLICY, type SpeechPreference } from '@tesseract/shared';

import { Platform } from 'react-native';

import { getDb } from '@/db';
import { listPipelineQueue, listSpeechQueueRows } from '@/db/queries';
import { modeForPlatform } from '@/lib/transcription-mode';
import { currentTranscriptionMode, transcriptionModeStore } from '@/lib/transcription-mode-store';
import { shareLog } from '@modules/share-intent';

import { needsWhisper, parseStage } from '../pipelineStage';
import { getTimings, hydrateTimings } from '../timingLog';
import { QWEN3_TITLES, titlesDecision } from './artifacts';
import { checkDevice } from './deviceCheck';
import { kickInstaller, startInstaller } from './installer';
import { speechQueueCount } from './changeGate';
import { adoptLegacy, isCoveringSpeechQueued, isInstalled, isSpeechReady, setupInstalledSpeechIds } from './resolver';
import {
  availabilityAfterCheck,
  runApply,
  runFollowMode,
  type ApplyDeps,
  type ApplyOutcome,
  type ApplyRequest,
  type PendingRows,
} from './applyPlan';
import { setupStore } from './setupStore';
import type { SpeedOfferTarget } from './speedTuning';

// One-tap AI setup: Continue / Skip, the device check and ranking, and keeping the queue in
// step with the transcription mode. The decisions are pure (`applyPlan.ts`, `setupState.ts`,
// `rankSpeechModels` in `@tesseract/shared`); this file only gathers inputs and sequences them.

function trace(message: string): void {
  shareLog(`ai-setup: ${message}`);
}

// Setup never waits for the desktop to confirm the mode (user decision, 2026-12-05). The queue
// is built for the stored (last known) mode: Phone or Both → this phone's speech model
// downloads under the usual Wi-Fi, memory and storage gates, reachable desktop or not; Desktop
// → nothing new is queued, as before. If the desktop later reports a different mode,
// `followModeChange` rebuilds the queue, and a dropped transfer stops with its partial kept.
// Waiting instead held every download for a whole session away from the desktop, for a phone
// that has to transcribe for itself.

/** The memo queue's counts. An unreadable queue counts as empty: the mode alone still decides. */
async function pendingRows(): Promise<PendingRows> {
  const rows: PendingRows = { speech: 0, titles: 0 };
  try {
    for (const row of await listPipelineQueue(await getDb())) {
      if (needsWhisper(parseStage(row.stage).step)) rows.speech += 1;
      else rows.titles += 1;
    }
  } catch {
    // counted as empty
  }
  return rows;
}

/**
 * v0.37 (ADR-0058, 2026-12-10): how many memos hold the model configuration fixed — waiting for
 * or in the transcribe step, retries included, with a model on the phone that runs them now
 * (`changeGate.ts` has every state and why each counted memo leaves in finite time). Read live
 * by the setup screen (`useSpeechChangeGate`) and again by `runApply` before any change.
 * Callers treat an unreadable queue as empty, like `pendingRows`: a lock nothing could ever open
 * is worse than a swap, which is safe anyway (the new model takes over only after the memo in
 * progress, behind `modelGate`).
 */
export async function currentSpeechQueueCount(): Promise<number> {
  await setupStore.hydrated();
  const rows = await listSpeechQueueRows(await getDb());
  return speechQueueCount(rows, {
    covered: (languages) => isSpeechReady(languages),
    anyInstalled: isSpeechReady(),
    coveringQueued: (languages) => isCoveringSpeechQueued(languages),
  });
}

function installedIds(): string[] {
  return [...setupInstalledSpeechIds(), ...(isInstalled(QWEN3_TITLES) ? [QWEN3_TITLES.id] : [])];
}

/** The real effects behind `runApply` / `runFollowMode` (`applyPlan.ts`). */
const deps: ApplyDeps = {
  store: setupStore,
  checkDevice,
  hydrateTimings,
  timings: getTimings,
  modeReady: async () => {
    await currentTranscriptionMode();
  },
  modeNow: () => modeForPlatform(transcriptionModeStore.get().mode, Platform.OS),
  pendingRows,
  speechQueueCount: () => currentSpeechQueueCount().catch(() => 0),
  installedIds,
  titlesFor: (summary, needs) => (pick) =>
    titlesDecision({
      wanted: needs.titles,
      installed: isInstalled(QWEN3_TITLES),
      chip: summary.chip,
      ramGb: summary.ramGb,
      totalRamBytes: summary.totalRamBytes,
      freeBytesAfterSpeech:
        summary.freeBytes === null ? null : summary.freeBytes - (pick.kind === 'selected' ? pick.downloadBytes : 0),
      headroomBytes: SPEECH_POLICY.memoryHeadroomBytes,
      reserveBytes: SPEECH_POLICY.storageReserveBytes,
    }),
  adoptLegacy,
  kickInstaller,
  now: () => Date.now(),
  trace,
};

let applying: Promise<void> | null = null;
/** True between Continue and the selection being recorded. Memory only: a relaunch in that gap
 *  re-runs setup from the stored preference (`startAiSetup`). */
let pendingApply = false;

export type { ApplyOutcome };

/**
 * Continue / Apply, or a tapped speed suggestion (`accept`, plan step 6).
 *
 * Serialized behind any Apply queued before it, then `runApply` (`applyPlan.ts`): every read
 * that waits comes first (device check, timing log, stored mode, memo queue); then one
 * synchronous mode snapshot and the pure `commitApply` decide on the state as it is at that
 * moment, and the store takes settings, selection, queue and memo-speed calibration in one
 * update. A first setup records its settings early so a relaunch can finish it. A language
 * change is applied exactly like a slider change. `languages` omitted keeps the stored choice.
 *
 * An acceptance writes nothing before its commit. There its target (the card the user tapped)
 * must still match the current slider, languages, model in use and selection, and a fresh
 * evaluation must still name the same model; then exactly that model is applied. Otherwise
 * nothing changes, the card shows the fresh suggestion (or none), and the outcome is
 * `offer-changed`, so the screen asks for a fresh tap.
 */
export function applySetup(
  preference: SpeechPreference,
  languages?: readonly string[],
  opts: { accept?: SpeedOfferTarget } = {},
): Promise<ApplyOutcome> {
  pendingApply = true;
  const run = async (): Promise<ApplyOutcome> => {
    await setupStore.hydrated();
    const req: ApplyRequest = opts.accept
      ? { kind: 'accept', target: opts.accept }
      : { kind: 'setup', preference, languages: languages ? parseSpeechLanguages(languages) : setupStore.get().languages };
    try {
      return await runApply(req, deps);
    } finally {
      pendingApply = false;
    }
  };
  const result = (applying ?? Promise.resolve()).then(run, run);
  applying = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/** Skip: setup stays available in Settings. */
export async function skipSetup(): Promise<void> {
  await setupStore.hydrated();
  setupStore.update((s) => (s.onboarding === 'pending' ? { ...s, onboarding: 'skipped' } : s));
}

/** Whether pairing should show the setup step: never chosen before on this phone. */
export async function shouldOfferSetupAfterPairing(): Promise<boolean> {
  // An iPhone has no speech model to offer; the desktop transcribes its memos.
  if (Platform.OS === 'ios') return false;
  // The real record: the timeout's defaults would offer onboarding again to a phone that
  // already answered it.
  await setupStore.hydrated();
  return setupStore.get().onboarding === 'pending';
}

/**
 * The transcription mode changed. The pure `followMode` rebuilds the queue from the stored
 * selection only when the mode differs from the one the queue was built for, and never
 * re-queues a cancelled download — so a relaunch or the session's first `/health` answer
 * changes nothing. Runs on the stored mode too, not only on a desktop answer: a mode stored in
 * an earlier session that the queue never followed is caught up at launch. It never re-ranks: "an upgrade keeps the existing selection until the user
 * applies a new setup" (plan, step 3).
 */
async function followModeChange(): Promise<void> {
  await runFollowMode(deps);
}

/**
 * v0.37: work out again whether a model fits the stored slider and languages, so an existing
 * setup with no fitting model (Hindi in a build without transcribe.cpp) says so in Settings
 * after a relaunch. Only the verdict changes (`availabilityAfterCheck`); the device check is a
 * probe and a pure ranking, after the splash. A failure leaves the stored verdict as it was.
 */
async function refreshSpeechAvailability(): Promise<void> {
  try {
    const { profile } = await checkDevice();
    const before = setupStore.get();
    const after = setupStore.update((s) => availabilityAfterCheck(s, { profile, now: Date.now() }));
    if (after !== before && after.speechUnavailable) {
      trace(`no speech model fits ${after.languages.join(',')}: ${after.speechUnavailable.reasons[0] ?? ''}`);
    }
  } catch (e) {
    trace(`availability check failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

let followArmed = false;
let lastMode: string | null = null;

/** After the splash: resume the installer, finish a setup interrupted before it was recorded,
 *  and follow mode changes. */
export function startAiSetup(): void {
  startInstaller();
  // Plan step 6: load the timing history now (records made meanwhile are merged, never lost;
  // `timingStore.ts`), so setup's readers find it in place.
  void hydrateTimings();
  void setupStore.hydrated().then(() => {
    const s = setupStore.get();
    if (s.onboarding === 'done' && !s.selection && !pendingApply) void applySetup(s.preference);
    else void refreshSpeechAvailability();
  });
  // Catch the queue up with the stored mode at launch (the store only notifies on a change).
  void followModeChange();
  if (followArmed) return;
  followArmed = true;
  transcriptionModeStore.subscribe(() => {
    const { mode } = transcriptionModeStore.get();
    if (mode === lastMode) return;
    lastMode = mode;
    void followModeChange();
  });
}
