import AsyncStorage from '@react-native-async-storage/async-storage';
import type { SpeechPick } from '@tesseract/shared';

import type { TitlesDecision } from './artifacts';
import type { SetupOffer } from './modelOffer';
import { INITIAL_SETUP_STATE, parseSetupState, serialiseSetupState, type SetupState } from './setupState';

// One-tap AI setup: the module-level store behind `setupState.ts`'s pure transitions. A module,
// not a React context, for the reason `transcription-mode-store.ts` gives: the pipeline, the
// installer and the share drain read it with no component mounted.
//
// Two halves:
//   - `SetupState`, persisted in AsyncStorage after every change (written behind, best effort;
//     the worst a lost write costs is re-checking a hash or re-queuing a download). The one step
//     that must not run on an unwritten record — deleting the previous speech model — asks for
//     an acknowledged write (`commit`) and checks what is on disk (`durable`);
//   - `SetupRuntime`, what is happening right now (progress, why the queue waits, the last
//     device check), never persisted — it is re-derived on each launch.

const STORAGE_KEY = 'tesseract-ai-setup';
const READY_TIMEOUT_MS = 1500;

// No wait for the desktop: a phone whose stored mode is Phone or Both downloads under these
// gates alone, and a later Desktop answer drops the job and stops its transfer (`followMode`,
// `transferAfterChange`).
export type QueueWait =
  /** Wi-Fi-only downloads are on and the connection is not Wi-Fi. */
  | 'wifi'
  /** Android reports the phone low on memory. */
  | 'memory'
  /** Offline. */
  | 'offline';

export interface DeviceCheckSummary {
  checkedAt: number;
  chip: string | null;
  ramGb: number | null;
  totalRamBytes: number | null;
  freeBytes: number | null;
  lowMemory: boolean;
  thermalStatus: number;
  model: string | null;
}

export interface SetupRuntime {
  /** `checking` while the device check and ranking run, after Continue. */
  phase: 'idle' | 'checking' | 'ready';
  check: DeviceCheckSummary | null;
  speechPick: SpeechPick | null;
  titles: TitlesDecision | null;
  /** The artifact downloading or verifying now. */
  activeArtifactId: string | null;
  activity: 'downloading' | 'verifying' | null;
  /** Bytes on disk for each artifact's staged file (resumable partials). */
  staged: Record<string, number>;
  /** Why the queue is not moving, when it has work. */
  waiting: QueueWait | null;
  /** A one-off problem worth showing (setup could not start, etc.). */
  notice: string | null;
  /** A suggested switch, from this phone's own memos (plan step 6) or to a better model (v0.40),
   *  until taken or declined. Re-derived when a setup screen opens (`refreshSpeedOffer`). */
  speedOffer: SetupOffer | null;
}

const INITIAL_RUNTIME: SetupRuntime = {
  phase: 'idle',
  check: null,
  speechPick: null,
  titles: null,
  activeArtifactId: null,
  activity: null,
  staged: {},
  waiting: null,
  notice: null,
  speedOffer: null,
};

export interface SetupStorage {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
}

export interface SetupStore {
  get(): SetupState;
  runtime(): SetupRuntime;
  subscribe(listener: () => void): () => void;
  /** For readers on the capture path (the pipeline's readiness check, a screen's first frame):
   *  resolves once the stored state is read, or after a short timeout. Never rejects, never
   *  hangs — a memo must not wait on storage. */
  ready(): Promise<void>;
  /** For anything that decides and writes (the installer, Continue/Skip, following the mode,
   *  the pairing step's "offer setup?"): resolves only once the stored state has actually been
   *  read (or the read failed). No timeout, on purpose — see `createSetupStore`. */
  hydrated(): Promise<void>;
  /** Apply a pure transition and persist the result. Identity-stable when nothing changed. */
  update(fn: (s: SetupState) => SetupState): SetupState;
  /** Resolves when the latest write has landed (or failed). For a marker that must survive the
   *  process being killed right after it is set (a trial load). */
  flush(): Promise<void>;
  /** v0.37 (review of 2026-12-10, B2): write the current state now and resolve whether that write
   *  landed. Unlike `flush`, a failed write is reported, not swallowed: for a step that may only
   *  run once its record is on disk (deleting the previous speech model). */
  commit(): Promise<boolean>;
  /** v0.37: the newest state known to be on disk — the record read at launch, or the state of the
   *  newest write that succeeded. Null until either happened. */
  durable(): SetupState | null;
  patchRuntime(patch: Partial<SetupRuntime>): void;
}

/**
 * The store over an injected storage, so jest can drive a slow read.
 *
 * A read that lands after something already changed the state is merged, never dropped and
 * never overwritten: every transition applied before the read is recorded and replayed over
 * the stored state (they are pure functions of the state, so they re-decide against the real
 * record), and nothing is written until then. Before this, a read slower than the 1.5 s
 * `ready()` timeout let the first write start from the initial state and discard the stored
 * queue, the user's cancels, failed models, the active model and the onboarding answer.
 *
 * Writers also wait for the real read (`hydrated()`, no timeout) rather than `ready()`. Replay
 * keeps the record intact, but a writer's side effects — deleting a partial, starting a
 * download, showing onboarding — follow from what it saw, and must be decided on the stored
 * record, not on the defaults. Waiting costs nothing in practice (the read takes milliseconds);
 * if storage never answered at all, setup and downloads would wait while capture carries on,
 * which is the right way round.
 */
export function createSetupStore(storage: SetupStorage, readyTimeoutMs: number = READY_TIMEOUT_MS): SetupStore {
  let state: SetupState = INITIAL_SETUP_STATE;
  let runtime: SetupRuntime = INITIAL_RUNTIME;
  let hydrated = false;
  /** Transitions applied before the stored state was read, replayed over it on arrival. */
  let early: ((s: SetupState) => SetupState)[] = [];
  let hydration: Promise<void> | null = null;
  let lastWrite: Promise<void> = Promise.resolve();
  /** v0.37: what is known to be on disk, and the issue order of the write that put it there, so a
   *  write that lands after a newer one never moves it back. */
  let durableState: SetupState | null = null;
  let durableSeq = 0;
  let writeSeq = 0;
  const listeners = new Set<() => void>();

  const emit = (): void => {
    listeners.forEach((listener) => {
      listener();
    });
  };

  const persist = (next: SetupState): Promise<boolean> => {
    writeSeq += 1;
    const seq = writeSeq;
    let write: Promise<void>;
    try {
      write = storage.write(serialiseSetupState(next));
    } catch (e) {
      write = Promise.reject(e instanceof Error ? e : new Error(String(e)));
    }
    const landed = write.then(
      () => {
        if (seq > durableSeq) {
          durableSeq = seq;
          durableState = next;
        }
        return true;
      },
      () => false,
    );
    lastWrite = landed.then(() => undefined);
    return landed;
  };

  const settle = (stored: SetupState | null): void => {
    hydrated = true;
    const replay = early;
    early = [];
    if (stored !== null && durableSeq === 0) durableState = stored;
    if (stored === null) {
      // The read failed: the in-memory state (initial plus early changes) stands, and is
      // written with the next change. Not now: the record may exist and be readable next launch.
      return;
    }
    const merged = replay.reduce((s, fn) => fn(s), stored);
    if (replay.length > 0) void persist(merged);
    if (merged !== state) {
      state = merged;
      emit();
    }
  };

  const hydrate = (): Promise<void> => {
    hydration ??= storage.read().then(
      (raw) => settle(parseSetupState(raw)),
      () => settle(null),
    );
    return hydration;
  };

  return {
    get: () => state,
    runtime: () => runtime,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ready() {
      return new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, readyTimeoutMs);
        void hydrate().then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
    hydrated: () => hydrate(),
    update(fn) {
      if (!hydrated) void hydrate();
      const next = fn(state);
      if (next === state) return state;
      state = next;
      // Before the read lands, a change applies in memory at once (callers see it) and is
      // replayed over the stored state later; writing now would replace the stored record
      // with one built on the defaults.
      if (hydrated) void persist(next);
      else early.push(fn);
      emit();
      return next;
    },
    flush: () => lastWrite,
    async commit() {
      await hydrate();
      return persist(state);
    },
    durable: () => durableState,
    patchRuntime(patch) {
      const next = { ...runtime, ...patch };
      const changed = (Object.keys(patch) as (keyof SetupRuntime)[]).some((k) => runtime[k] !== next[k]);
      if (!changed) return;
      runtime = next;
      emit();
    },
  };
}

export const setupStore = createSetupStore({
  read: () => AsyncStorage.getItem(STORAGE_KEY),
  write: (value) => AsyncStorage.setItem(STORAGE_KEY, value),
});

/** A snapshot object for `useSyncExternalStore`: stable until either half changes. */
let snapshot: { state: SetupState; runtime: SetupRuntime } = { state: setupStore.get(), runtime: setupStore.runtime() };
export function setupSnapshot(): { state: SetupState; runtime: SetupRuntime } {
  const state = setupStore.get();
  const runtime = setupStore.runtime();
  if (snapshot.state !== state || snapshot.runtime !== runtime) snapshot = { state, runtime };
  return snapshot;
}
