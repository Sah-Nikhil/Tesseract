import { needsWhisper, parseStage } from '../pipelineStage';
import { speechIdsCovering } from './artifacts';
import { countsTowardSpeechQueue, type SpeechCoverageNow, type SpeechQueueRow } from './changeGate';
import {
  previousRetired,
  previousRetireDecision,
  retireAborted,
  retireAction,
  retireCancelled,
  retirePreviousStarted,
  type SetupState,
} from './setupState';
import type { SetupStore } from './setupStore';

// v0.37 (the user's decision of 2026-12-10; review of the same day): deleting the previous speech
// model once the new active model has proven itself — the order of the steps and the checks
// between them. The rules are the pure `previousRetireDecision` / `retireAction` in
// `setupState.ts`; the files, the database and the two locks are injected (`installer.ts` binds
// them), so jest drives every failure window: a write that fails or never answers, a retry that
// lands during the write, a restart with the intent on disk.
//
// 1. A recorded intent from before is finished first (or called off).
// 2. The decision, on the queue the change gate counts (`countsTowardSpeechQueue`).
// 3. The intent is recorded and must be acknowledged by storage (`store.commit`), outside the
//    model gate: a storage write that never answers must not hold up inference. An intent that is
//    only in memory never leads to a delete; the model goes back to the previous slot instead.
// 4. Inside the model gate (no model loads meanwhile) and the speech-queue lock (no retry lands
//    meanwhile): the queue is read again, with the old model counted as still there. A memo that
//    would run and needs a language only the old model covers calls the deletion off (back to
//    the previous slot). Then, synchronously from the last check: the file and its staged partial
//    are deleted, and only once both are gone are the intent and the hash record dropped.

/** How long the intent's write may take before the deletion is called off for now. */
export const RETIRE_COMMIT_TIMEOUT_MS = 5000;

export interface RetireDeps {
  store: Pick<SetupStore, 'get' | 'update' | 'hydrated' | 'commit' | 'durable'>;
  /** Every memo with a pipeline step (`listSpeechQueueRows`). Throws when unreadable. */
  readQueue(): Promise<SpeechQueueRow[]>;
  /** The resolver's live coverage, for the decision (the change gate's own rule). */
  coverage(): SpeechCoverageNow;
  /** The speech-queue lock (`db/speechQueueLock.ts`), taken by every retry too. */
  inQueueLock<T>(work: () => Promise<T>): Promise<T>;
  /** A transfer or hash check of this artifact is running now. */
  busy(id: string): boolean;
  /** Delete the model's final file and its staged partial. Throws when a delete fails. */
  removeFiles(id: string): void;
  /** Whether the final file or the staged partial is still on disk. */
  filesPresent(id: string): boolean;
  /** Both files are gone: forget the partial's byte count shown in the status line. */
  stagedCleared(id: string): void;
  /** A model became usable again (`notifyModelsChanged`). */
  modelsChanged(): void;
  label(id: string): string;
  trace(message: string): void;
  commitTimeoutMs?: number;
}

/** A gate to run the final, destructive step in (the pipeline's `modelGate`). */
export interface RetireGate {
  run<T>(work: () => Promise<T>): Promise<T>;
}

/**
 * The memos that would run and need the retiring model `id`: a speech step (`decode` /
 * `transcribe`, retries included, not `…:failed`), not transcribed by the desktop, and in a
 * language set the active model does not list but `id` does. Unlike the decision, coverage is not
 * the resolver's: the retiring model is out of the resolver's view, yet its file is still here.
 */
export function memosNeedingRetiring(state: SetupState, id: string, rows: readonly SpeechQueueRow[]): number {
  const active = state.speech.activeId;
  let n = 0;
  for (const row of rows) {
    if (row.stage === null || row.transcriptBy === 'desktop') continue;
    const stage = parseStage(row.stage);
    if (!needsWhisper(stage.step) || stage.failed) continue;
    const activeCovers = active !== null && speechIdsCovering([active], row.speechLanguages).length > 0;
    if (!activeCovers && speechIdsCovering([id], row.speechLanguages).length > 0) n += 1;
  }
  return n;
}

export interface RetireRunner {
  /** Never throws. Calls made while one runs are folded into one more pass after it. */
  settle(gate: RetireGate): Promise<void>;
}

export function createRetireRunner(deps: RetireDeps): RetireRunner {
  const { store, trace } = deps;
  const timeoutMs = deps.commitTimeoutMs ?? RETIRE_COMMIT_TIMEOUT_MS;
  let inFlight: Promise<void> | null = null;
  let again = false;

  const durablyNames = (id: string): boolean => store.durable()?.speech.retiring === id;

  /** The intent for `id` is on disk: already, or after one acknowledged write now. */
  const recorded = async (id: string): Promise<boolean> => {
    if (durablyNames(id)) return true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    const ok = await Promise.race([store.commit().catch(() => false), timedOut]);
    if (timer !== null) clearTimeout(timer);
    return ok && durablyNames(id);
  };

  const callOff = (id: string, why: string): void => {
    const before = store.get();
    if (store.update((s) => retireAborted(s, id)) !== before) {
      trace(`previous model ${id} kept: ${why}`);
      deps.modelsChanged();
    }
  };

  const cancel = (id: string): void => {
    trace(`previous model ${id} wanted again; kept`);
    store.update((s) => retireCancelled(s, id));
    // Usable again (the resolver skipped it while the intent stood).
    deps.modelsChanged();
  };

  /** Carry out a recorded intent. Leaves it set when the files could not be removed (retried).
   *  `'none'` when there was no intent; otherwise the intent was acted on, one way or another. */
  const finish = async (gate: RetireGate): Promise<'none' | 'acted'> => {
    const action = retireAction(store.get());
    if (action.kind === 'none') return 'none';
    if (action.kind === 'cancel') {
      cancel(action.id);
      return 'acted';
    }
    const id = action.id;
    if (!(await recorded(id))) {
      callOff(id, 'its deletion could not be recorded');
      return 'acted';
    }
    await gate.run(() =>
      deps.inQueueLock(async () => {
        let rows: SpeechQueueRow[];
        try {
          rows = await deps.readQueue();
        } catch (e) {
          trace(`previous model ${id}: queue unreadable (${e instanceof Error ? e.message : String(e)}); will retry`);
          return;
        }
        // Synchronous from here to the delete: nothing can choose the model or queue a memo between.
        const now = retireAction(store.get());
        if (now.kind === 'cancel' && now.id === id) {
          cancel(id);
          return;
        }
        if (now.kind !== 'delete' || now.id !== id || !durablyNames(id)) return;
        if (deps.busy(id)) return;
        const needing = memosNeedingRetiring(store.get(), id, rows);
        if (needing > 0) {
          callOff(id, `${needing} queued memo(s) need a language only it covers`);
          return;
        }
        try {
          deps.removeFiles(id);
        } catch (e) {
          trace(`previous model ${id}: delete failed (${e instanceof Error ? e.message : String(e)}); will retry`);
          return;
        }
        if (deps.filesPresent(id)) {
          trace(`previous model ${id}: still on disk after the delete; will retry`);
          return;
        }
        deps.stagedCleared(id);
        store.update((s) => previousRetired(s, id));
        // No `modelsChanged`: that wakes rows waiting for a model, and a deletion makes none usable.
        trace(`previous model ${id} (${deps.label(id)}) deleted`);
      }),
    );
    return 'acted';
  };

  const once = async (gate: RetireGate): Promise<void> => {
    await store.hydrated();
    // An intent from before (a restart, a delete to retry) is this call's whole work: carried
    // out, retried later, or called off — a fresh decision waits for the next call.
    if ((await finish(gate)) !== 'none') return;
    let rows: SpeechQueueRow[];
    try {
      rows = await deps.readQueue();
    } catch (e) {
      // An unreadable queue might hide a memo that needs the old model: keep it this time.
      trace(`previous model kept: queue unreadable (${e instanceof Error ? e.message : String(e)})`);
      return;
    }
    const coverage = deps.coverage();
    const languages = rows.filter((row) => countsTowardSpeechQueue(row, coverage)).map((row) => row.speechLanguages);
    const decision = previousRetireDecision(store.get(), languages);
    if (decision.kind === 'defer') {
      trace(`previous model kept: ${decision.memos} queued memo(s) need a language only it covers`);
      return;
    }
    if (decision.kind !== 'retire') return;
    store.update((s) => retirePreviousStarted(s, decision.id));
    await finish(gate);
  };

  return {
    settle(gate) {
      if (inFlight) {
        again = true;
        return inFlight;
      }
      const run = async (): Promise<void> => {
        try {
          do {
            again = false;
            try {
              await once(gate);
            } catch (e) {
              trace(`previous model: ${e instanceof Error ? e.message : String(e)}`);
            }
          } while (again);
        } finally {
          inFlight = null;
        }
      };
      inFlight = run();
      return inFlight;
    },
  };
}
