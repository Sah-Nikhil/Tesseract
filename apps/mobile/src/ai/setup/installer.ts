import { DownloadTask, File } from 'expo-file-system';
import * as Network from 'expo-network';
import type { ModelArtifact } from '@tesseract/shared';

import { getDb } from '@/db';
import { getWifiOnlyPref, listSpeechQueueRows } from '@/db/queries';
import { speechQueueLock } from '@/db/speechQueueLock';
import { readHardwareProfile, renameFileAtomic, sha256OfFile } from '@modules/pipeline-service';
import { shareLog } from '@modules/share-intent';

import { downloadFailureMessage } from '../downloadError';
import { phoneArtifact, QWEN3_TITLES } from './artifacts';
import { notifyModelsChanged } from './readiness';
import { createRetireRunner, type RetireGate } from './retireRunner';
import {
  adoptLegacy,
  artifactFile,
  artifactLabel,
  isCoveringSpeechQueued,
  isSpeechReady,
  MODELS_DIR,
  STAGING_DIR,
  stagingFile,
  statFile,
  unverifiedCompleteArtifacts,
} from './resolver';
import {
  artifactInstalled,
  cancelJob as cancelJobState,
  fileUnverified,
  fileVerified,
  isTrusted,
  jobCorrupt,
  jobFailed,
  MEMORY_RECHECK_MS,
  nextJob,
  nextRetryAt,
  queueArtifact,
  retryJobs as retryJobsState,
  transferAfterChange,
  verifyRecheckDelayMs,
  type InstallJob,
} from './setupState';
import { setupStore, type QueueWait } from './setupStore';

// One-tap AI setup: the install queue, for the app's lifetime (plan, implementation step 1).
//
// - **Outside any screen.** Started after the splash (`startInstaller`) and by setup itself;
//   navigation never stops it. One loop at a time (`running`); a trigger during a run asks for
//   one more pass (`rerun`) instead of being dropped.
// - **Persistent.** The queue is `SetupState.jobs`, written after every change. A partial
//   download stays in `models/.staging/<id>.part`; after a relaunch it resumes from its size
//   with an HTTP Range request (expo-file-system's Android resume data is that byte offset).
// - **Verified before use.** Every file is SHA-256-checked in native code before it takes its
//   final name, and a pre-setup file is hashed before setup counts it as installed. A failed
//   check deletes the staged file; the active model is never touched until a replacement
//   verifies (and even then it stays on disk as the fallback, `setupState.ts`).
// - **Waits instead of failing** for the things that change on their own: Wi-Fi (when
//   Wi-Fi-only is on), a connection, memory pressure. A download on Wi-Fi that loses it is
//   paused, not failed, and resumes when Wi-Fi returns. It does not wait for the desktop: the
//   queue was built for the stored mode, and if the desktop later says Desktop, `followMode`
//   drops the job and the transfer stops with its partial kept (`stopDroppedTransfer`).
// - Logs to logcat with `ai-setup:` lines (`adb logcat -s TesseractShare`).

function trace(message: string): void {
  shareLog(`ai-setup: ${message}`);
}

let running = false;
let rerun = false;
interface Transfer {
  artifactId: string;
  task: DownloadTask;
  controller: AbortController;
  pausedForWifi: boolean;
  /** Why the transfer was stopped: the user's Cancel (partial deleted) or the job being dropped
   *  by a new setup or a mode change (partial kept). Set before the abort. */
  stop: 'cancel' | 'dropped' | null;
}
let current: Transfer | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let memoryTimer: ReturnType<typeof setTimeout> | null = null;
/** Re-runs the hash of pre-setup files when a pass could not finish (`verifyRecheckDelayMs`). */
let verifyTimer: ReturnType<typeof setTimeout> | null = null;
/** Consecutive passes whose hash threw, for the back-off. */
let verifyHashErrors = 0;
let armed = false;
/** "Download anyway" on cellular, for this app session. */
let cellularAllowed = false;
/** Complete files whose hash failed this session: not hashed again until replaced. */
const corrupt = new Set<string>();

const PROGRESS_MS = 300;

export function isInstallerBusy(): boolean {
  return running;
}

/** Start or nudge the queue. Safe to call from anywhere, any number of times. */
export function kickInstaller(): void {
  if (running) {
    rerun = true;
    return;
  }
  void runQueue();
}

/** After the splash: arm the listeners, adopt a pre-setup install, resume any queued work. */
export function startInstaller(): void {
  armListeners();
  void setupStore.hydrated().then(() => {
    // A stored model that arrived after the pipeline's first readiness check (a slow read) must
    // still reach a drain that skipped its rows.
    notifyModelsChanged();
    // Remaining size in the status line counts what a relaunch can resume.
    const staged: Record<string, number> = {};
    for (const job of setupStore.get().jobs) {
      const a = phoneArtifact(job.artifactId);
      const size = a ? (statFile(stagingFile(a))?.size ?? 0) : 0;
      if (size > 0) staged[job.artifactId] = size;
    }
    setupStore.patchRuntime({ staged });
    kickInstaller();
  });
}

/** The user allowed cellular for this session (Settings' "Download anyway"). */
export function allowCellularForSession(): void {
  cellularAllowed = true;
  kickInstaller();
}

export function retryInstalls(): void {
  setupStore.update(retryJobsState);
  setupStore.patchRuntime({ notice: null });
  kickInstaller();
}

/** Cancel one download. Its partial file is deleted; an installed or active model is not. */
export function cancelInstall(artifactId: string): void {
  const transfer = current?.artifactId === artifactId ? current : null;
  // Marked before the state change, so the store listener below does not take it for a drop.
  if (transfer) transfer.stop = 'cancel';
  setupStore.update((s) => cancelJobState(s, artifactId));
  if (transfer && transferAfterChange(setupStore.get(), artifactId, true) === 'stop-delete-partial') {
    transfer.controller.abort();
  } else {
    discardStaged(artifactId);
  }
  trace(`cancel ${artifactId}`);
}

function discardStaged(artifactId: string): void {
  const a = phoneArtifact(artifactId);
  if (!a) return;
  try {
    const part = stagingFile(a);
    if (part.exists) part.delete();
  } catch {
    // best-effort: a leftover partial is reused or replaced by the next attempt
  }
  const staged = { ...setupStore.runtime().staged };
  delete staged[artifactId];
  setupStore.patchRuntime({ staged });
}

function armListeners(): void {
  if (armed) return;
  armed = true;
  Network.addNetworkStateListener((event) => {
    void onNetworkChange(event.type, event.isConnected ?? false);
  });
  setupStore.subscribe(stopDroppedTransfer);
}

/**
 * A new setup (`applySelection`) or a mode change (`followMode`) dropped the job that is
 * downloading: stop the transfer now and keep its partial, instead of downloading to the end
 * and deleting the verified file. Abort, not pause: abort works in any task state, and neither
 * deletes the file on Android (`FileSystemDownloadTask.kt`); `processJob` decides what stays.
 */
function stopDroppedTransfer(): void {
  const transfer = current;
  if (!transfer || transfer.stop !== null) return;
  if (transferAfterChange(setupStore.get(), transfer.artifactId, false) !== 'stop-keep-partial') return;
  trace(`stop ${transfer.artifactId}: no longer queued; partial kept`);
  transfer.stop = 'dropped';
  transfer.controller.abort();
}

async function onNetworkChange(type: Network.NetworkStateType | undefined, connected: boolean): Promise<void> {
  if (current && !current.pausedForWifi) {
    const wifiOnly = await readWifiOnly();
    if (wifiOnly && !cellularAllowed && type !== Network.NetworkStateType.WIFI) {
      trace(`pause ${current.artifactId}: left Wi-Fi`);
      current.pausedForWifi = true;
      current.task.pause();
      return;
    }
  }
  const waiting = setupStore.runtime().waiting;
  if ((waiting === 'wifi' || waiting === 'offline') && connected) kickInstaller();
}

async function readWifiOnly(): Promise<boolean> {
  try {
    return await getWifiOnlyPref(await getDb());
  } catch {
    return true;
  }
}

/** What the queue must wait for before its next job, or null to go. */
async function gate(): Promise<QueueWait | null> {
  let net: Network.NetworkState | null = null;
  try {
    net = await Network.getNetworkStateAsync();
  } catch {
    net = null;
  }
  if (net && net.isConnected === false) return 'offline';
  if (!cellularAllowed && (await readWifiOnly()) && net?.type !== Network.NetworkStateType.WIFI) return 'wifi';
  if (readHardwareProfile()?.lowMemory) return 'memory';
  return null;
}

function schedule(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const at = nextRetryAt(setupStore.get());
  if (at !== null) retryTimer = setTimeout(kickInstaller, Math.max(1000, at - Date.now()));
}

/**
 * Hash every complete model file that has no matching record — a pre-setup download, or a file
 * changed on disk — once, before anything loads it (the resolver counts only verified files).
 * Local work, so it waits only for memory, never for the desktop or Wi-Fi. A mismatch leaves
 * the file where it is and, when the phone relies on it, queues a fresh download under the
 * usual gates; a promotion replaces it atomically.
 */
async function verifyInstalledFiles(): Promise<'done' | 'low-memory' | 'hash-error'> {
  for (const a of unverifiedCompleteArtifacts()) {
    if (corrupt.has(a.id)) continue;
    if (readHardwareProfile()?.lowMemory) return 'low-memory';
    const stat = statFile(artifactFile(a));
    if (!stat) continue;
    setupStore.patchRuntime({ activeArtifactId: a.id, activity: 'verifying' });
    let hash: string;
    try {
      hash = await sha256(artifactFile(a));
    } catch (e) {
      trace(`verify ${a.id}: ${e instanceof Error ? e.message : String(e)}`);
      return 'hash-error';
    } finally {
      setupStore.patchRuntime({ activeArtifactId: null, activity: null });
    }
    if (hash === a.sha256) {
      trace(`verify ${a.id}: ok`);
      setupStore.update((s) => fileVerified(s, a.id, stat, Date.now()));
      notifyModelsChanged();
      continue;
    }
    trace(`verify ${a.id}: hash mismatch; not used until replaced`);
    corrupt.add(a.id);
    setupStore.update((s) => {
      const relied = s.speech.activeId === a.id || s.selection?.speechId === a.id || (s.selection?.titles && a.id === QWEN3_TITLES.id);
      const unverified = fileUnverified(s, a.id);
      return relied && !s.optOut.includes(a.id) ? queueArtifact(unverified, a.id) : unverified;
    });
    notifyModelsChanged();
  }
  return 'done';
}

/** Arm (or clear) the re-check of pre-setup files after a verification pass. */
function scheduleVerify(outcome: 'done' | 'low-memory' | 'hash-error'): void {
  verifyHashErrors = outcome === 'hash-error' ? verifyHashErrors + 1 : outcome === 'done' ? 0 : verifyHashErrors;
  if (verifyTimer) clearTimeout(verifyTimer);
  verifyTimer = null;
  const delay = verifyRecheckDelayMs(outcome, verifyHashErrors);
  if (delay === null) return;
  trace(`verify deferred (${outcome}); again in ${Math.round(delay / 1000)} s`);
  verifyTimer = setTimeout(kickInstaller, delay);
}

async function runQueue(): Promise<void> {
  running = true;
  try {
    armListeners();
    await setupStore.hydrated();
    adoptLegacy();
    scheduleVerify(await verifyInstalledFiles());
    for (;;) {
      rerun = false;
      const job = nextJob(setupStore.get(), Date.now());
      if (!job) {
        setupStore.patchRuntime({ waiting: null, activeArtifactId: null, activity: null });
        schedule();
        if (rerun) continue;
        break;
      }
      const wait = await gate();
      if (wait) {
        trace(`wait: ${wait}`);
        setupStore.patchRuntime({ waiting: wait, activeArtifactId: null, activity: null });
        if (wait === 'memory') {
          if (memoryTimer) clearTimeout(memoryTimer);
          memoryTimer = setTimeout(kickInstaller, MEMORY_RECHECK_MS);
        }
        if (rerun) continue;
        break;
      }
      setupStore.patchRuntime({ waiting: null });
      await processJob(job);
    }
  } catch (e) {
    trace(`queue stopped: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    running = false;
    current = null;
    setupStore.patchRuntime({ activeArtifactId: null, activity: null });
    if (rerun) kickInstaller();
  }
}

async function sha256(file: File): Promise<string> {
  const pending = sha256OfFile(file.uri);
  if (!pending) throw new Error('This build cannot verify model files. Update Tesseract and try again.');
  return (await pending).toLowerCase();
}

/** One job, start to finish or to a pause. Never throws: every outcome lands in the state. */
async function processJob(job: InstallJob): Promise<void> {
  const a = phoneArtifact(job.artifactId);
  if (!a) {
    setupStore.update((s) => cancelJobState(s, job.artifactId));
    return;
  }
  setupStore.patchRuntime({ activeArtifactId: a.id, activity: 'verifying' });
  try {
    MODELS_DIR.create({ idempotent: true, intermediates: true });
    STAGING_DIR.create({ idempotent: true, intermediates: true });

    // 1. A complete file already under the final name: a previous run, or a pre-setup download.
    const final = artifactFile(a);
    const finalStat = statFile(final);
    if (finalStat?.size === a.bytes && !corrupt.has(a.id)) {
      if (isTrusted(setupStore.get(), a.id, finalStat)) {
        installed(a, finalStat);
        return;
      }
      trace(`verify ${a.id}: existing file`);
      if ((await sha256(final)) === a.sha256) {
        setupStore.update((s) => fileVerified(s, a.id, finalStat, Date.now()));
        installed(a, finalStat);
        return;
      }
      // Corrupt. Left in place and replaced atomically by a verified download below.
      trace(`verify ${a.id}: existing file does not match its hash; downloading a fresh copy`);
      corrupt.add(a.id);
      setupStore.update((s) => fileUnverified(s, a.id));
      notifyModelsChanged();
    }
    if (!stillQueued(a.id)) return;

    // 2. Download into staging, resuming a partial.
    const part = stagingFile(a);
    let partSize = statFile(part)?.size ?? 0;
    if (partSize > a.bytes) {
      part.delete();
      partSize = 0;
    }
    if (partSize < a.bytes) {
      setupStore.patchRuntime({ activity: 'downloading', staged: { ...setupStore.runtime().staged, [a.id]: partSize } });
      const outcome = await download(a, part, partSize);
      if (outcome === 'paused') return;
      if (outcome === 'dropped') {
        // Kept for a later setup or mode change to resume (`transferAfterChange`).
        setupStore.patchRuntime({ staged: { ...setupStore.runtime().staged, [a.id]: statFile(part)?.size ?? 0 } });
        return;
      }
      if (outcome === 'cancelled') {
        discardStaged(a.id);
        return;
      }
    }

    // 3. Verify the staged file.
    setupStore.patchRuntime({ activity: 'verifying' });
    const staged = statFile(part);
    if (staged?.size !== a.bytes || (await sha256(part)) !== a.sha256) {
      trace(`verify ${a.id}: staged file failed (${staged?.size ?? 0} bytes)`);
      discardStaged(a.id);
      setupStore.update((s) =>
        jobCorrupt(s, a.id, 'The downloaded file did not match its checksum. It was deleted and will be downloaded again.', Date.now()),
      );
      return;
    }
    // Dropped while it was being checked: keep the verified file staged, so a re-queue only
    // checks and promotes it. (A user's Cancel already deleted it in `cancelInstall`.)
    if (!stillQueued(a.id)) return;

    // 4. Promote: one native rename(2) over the final name — atomic, and it never deletes the
    //    current file first (expo-file-system's overwriting move does, which would leave a
    //    window with no model and lose it if the move failed). A model loaded from the old file
    //    keeps its open handle on the old inode; the next load reads the new one.
    const renamed = renameFileAtomic(part.uri, final.uri);
    if (!renamed) throw new Error('This build cannot install model files safely. Update Tesseract and try again.');
    await renamed;
    corrupt.delete(a.id);
    const promoted = statFile(final);
    if (!promoted || promoted.size !== a.bytes) throw new Error('The model file could not be moved into place.');
    setupStore.update((s) => fileVerified(s, a.id, promoted, Date.now()));
    installed(a, promoted);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    trace(`fail ${a.id}: ${message}`);
    setupStore.update((s) => jobFailed(s, a.id, message, Date.now()));
  } finally {
    setupStore.patchRuntime({ activeArtifactId: null, activity: null });
  }
}

function stillQueued(id: string): boolean {
  return setupStore.get().jobs.some((j) => j.artifactId === id);
}

function installed(a: ModelArtifact, stat: { size: number; mtime: number | null }): void {
  setupStore.update((s) => artifactInstalled(s, a.id, stat, Date.now()));
  const staged = { ...setupStore.runtime().staged };
  delete staged[a.id];
  setupStore.patchRuntime({ staged });
  trace(`installed ${a.id} (${artifactLabel(a.id)})`);
  notifyModelsChanged();
}

async function download(a: ModelArtifact, part: File, offset: number): Promise<'done' | 'paused' | 'cancelled' | 'dropped'> {
  const controller = new AbortController();
  let lastEmit = 0;
  const options = {
    signal: controller.signal,
    onProgress: ({ bytesWritten }: { bytesWritten: number }) => {
      const now = Date.now();
      if (now - lastEmit < PROGRESS_MS) return;
      lastEmit = now;
      setupStore.patchRuntime({ staged: { ...setupStore.runtime().staged, [a.id]: bytesWritten } });
    },
  };
  let task: DownloadTask;
  if (offset > 0) {
    trace(`resume ${a.id} at ${offset} bytes`);
    task = DownloadTask.fromSavable({ url: a.url, fileUri: part.uri, isDirectory: false, resumeData: String(offset) }, options);
  } else {
    if (part.exists) part.delete();
    trace(`download ${a.id}`);
    task = File.createDownloadTask(a.url, part, options);
  }
  const transfer: Transfer = { artifactId: a.id, task, controller, pausedForWifi: false, stop: null };
  current = transfer;
  // Dropped between the queue picking this job and the transfer starting.
  stopDroppedTransfer();
  try {
    const file = offset > 0 ? await task.resumeAsync() : await task.downloadAsync();
    if (!file) {
      trace(`paused ${a.id}`);
      setupStore.patchRuntime({ staged: { ...setupStore.runtime().staged, [a.id]: statFile(part)?.size ?? 0 } });
      return 'paused';
    }
    return 'done';
  } catch (e) {
    if (controller.signal.aborted) return transfer.stop === 'dropped' ? 'dropped' : 'cancelled';
    // A transfer that died because Wi-Fi went away is a pause, not a failure.
    if (transfer.pausedForWifi) return 'paused';
    throw new Error(downloadFailureMessage(e instanceof Error ? e.message : String(e)));
  } finally {
    current = null;
  }
}

/** Settings' manual Download (the title model). */
export function queueManualDownload(artifactId: string): void {
  void setupStore.hydrated().then(() => {
    setupStore.update((s) => queueArtifact(s, artifactId));
    kickInstaller();
  });
}

// --- Deleting the previous speech model (v0.37) ------------------------------------------------

/**
 * Delete the previous speech model's file once the active model has proven itself (the user's
 * decision of 2026-12-10). The order of the steps and every check between them is
 * `retireRunner.ts` (pure, jest-tested); this binds it to the files, the database, the setup
 * store and the speech-queue lock. The pipeline calls it at the start and end of every drain and
 * after a step whose complete transcript was saved, passing its model gate: only the final,
 * synchronous delete runs inside the gate, so a slow storage write never holds up inference.
 * Never throws.
 */
const retireRunner = createRetireRunner({
  store: setupStore,
  readQueue: async () => listSpeechQueueRows(await getDb()),
  coverage: () => ({
    covered: (langs: readonly string[]) => isSpeechReady(langs),
    anyInstalled: isSpeechReady(),
    coveringQueued: (langs: readonly string[]) => isCoveringSpeechQueued(langs),
  }),
  inQueueLock: (work) => speechQueueLock.run(work),
  // A transfer or hash check of the same file would be writing or reading it.
  busy: (id) => current?.artifactId === id || setupStore.runtime().activeArtifactId === id,
  removeFiles(id) {
    const a = phoneArtifact(id);
    if (!a) return;
    // Strict, unlike `discardStaged`: a partial that would not delete keeps the intent (retried).
    for (const f of [artifactFile(a), stagingFile(a)]) if (f.exists) f.delete();
  },
  filesPresent(id) {
    const a = phoneArtifact(id);
    return a !== null && (statFile(artifactFile(a)) !== null || statFile(stagingFile(a)) !== null);
  },
  stagedCleared(id) {
    const staged = { ...setupStore.runtime().staged };
    delete staged[id];
    setupStore.patchRuntime({ staged });
  },
  modelsChanged: notifyModelsChanged,
  label: artifactLabel,
  trace,
});

export function settlePreviousSpeechModel(gate: RetireGate): Promise<void> {
  return retireRunner.settle(gate);
}
