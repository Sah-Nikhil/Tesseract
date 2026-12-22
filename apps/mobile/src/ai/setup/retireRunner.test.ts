import { WHISPER_TURBO } from '@tesseract/shared';

import { createSerialLock } from '../../db/speechQueueLock';
import { createModelGate } from '../stepAbort';
import { speechIdsCovering } from './artifacts';
import type { SpeechQueueRow } from './changeGate';
import { createRetireRunner, memosNeedingRetiring, type RetireDeps } from './retireRunner';
import {
  applySelection,
  INITIAL_SETUP_STATE,
  installedSpeechIdsIn,
  parseSetupState,
  resolvableSpeechIds,
  retirePreviousStarted,
  serialiseSetupState,
  speechLoadSucceeded,
  speechTranscribed,
  type SetupState,
} from './setupState';
import { createSetupStore, type SetupStorage } from './setupStore';

// v0.37 (review of 2026-12-10): the failure windows of deleting the previous speech model, driven
// through the real store, the real model gate and the real speech-queue lock, with the files and
// the memo queue faked. B2: no delete without an acknowledged intent. B3: a memo that would run and
// needs the old model's language keeps it, even when it arrived during the write or before a
// restart. S1: the intent's write never holds the model gate. S2: the intent stays until the file
// and its partial are both gone. S3: choosing the old model again while its file is there keeps it.

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(() => Promise.resolve(null)), setItem: jest.fn(() => Promise.resolve()) },
}));

const TURBO = WHISPER_TURBO.id; // en, hi, …
const PARAKEET = 'wrn-parakeet-tdt-0.6b-v3-q8_0'; // no Hindi
const IDS = [TURBO, PARAKEET];
const fileOf = { size: 1, mtime: 1, verifiedAt: 1 };

/** Parakeet promoted over Turbo and proven by a saved transcript: Turbo's file may go. */
function proven(): SetupState {
  const trial: SetupState = {
    ...INITIAL_SETUP_STATE,
    onboarding: 'done',
    selection: { speechId: PARAKEET, titles: false, appliedAt: 1, mode: 'phone' },
    verified: { [TURBO]: fileOf, [PARAKEET]: fileOf },
    speech: { ...INITIAL_SETUP_STATE.speech, activeId: TURBO, candidateId: PARAKEET, activeProven: true },
  };
  return speechTranscribed(speechLoadSucceeded(trial, PARAKEET), PARAKEET);
}

const row = (stage: string | null, languages: string[] = ['en']): SpeechQueueRow => ({
  stage,
  transcriptBy: null,
  speechLanguages: languages,
  modeAtCapture: 'phone',
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (e: Error) => void;
}
function deferred<T>(): Deferred<T> {
  let resolve: (v: T) => void = () => {};
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Storage whose writes are decided by the test: `'ok'`, `'fail'`, or a pending promise. */
function storage(initial: SetupState | null) {
  let disk: string | null = initial ? serialiseSetupState(initial) : null;
  let mode: 'ok' | 'fail' | 'hang' = 'ok';
  const hung: Deferred<void>[] = [];
  const s: SetupStorage & { setMode: (m: typeof mode) => void; disk: () => SetupState; hung: Deferred<void>[] } = {
    read: () => Promise.resolve(disk),
    write: (value: string) => {
      if (mode === 'fail') return Promise.reject(new Error('disk full'));
      if (mode === 'hang') {
        const d = deferred<void>();
        hung.push(d);
        return d.promise.then(() => {
          disk = value;
        });
      }
      disk = value;
      return Promise.resolve();
    },
    setMode: (m) => {
      mode = m;
    },
    disk: () => parseSetupState(disk),
    hung,
  };
  return s;
}

/** The files of each model: its final file and its staged partial. */
function files() {
  const on = new Map<string, { final: boolean; staged: boolean }>(IDS.map((id) => [id, { final: true, staged: false }]));
  const f = {
    on,
    failStaged: false,
    /** The partial's delete reports nothing and leaves the file (a no-op delete). */
    silentStaged: false,
    removed: [] as string[],
    remove(id: string) {
      const x = on.get(id);
      if (!x) return;
      x.final = false;
      if (x.staged) {
        if (f.failStaged) throw new Error('EBUSY');
        if (!f.silentStaged) x.staged = false;
      }
      f.removed.push(id);
    },
    present: (id: string) => {
      const x = on.get(id);
      return x !== undefined && (x.final || x.staged);
    },
  };
  return f;
}

function setup(opts: { disk?: SetupState | null; rows?: SpeechQueueRow[]; timeoutMs?: number } = {}) {
  const st = storage(opts.disk === undefined ? proven() : opts.disk);
  const store = createSetupStore(st, 5);
  const fs = files();
  /** `block` holds the `blockAt`-th queue read (1-based) until resolved. */
  const queue = { rows: opts.rows ?? [row('transcribe', ['en'])], reads: 0, blockAt: 0, block: null as Deferred<void> | null };
  const lock = createSerialLock();
  const gate = createModelGate();
  const traces: string[] = [];
  const installed = (s: SetupState, forSetup: boolean) =>
    installedSpeechIdsIn(s, IDS, (id) => fs.on.get(id)?.final === true && id in s.verified, { forSetup });
  const deps: RetireDeps = {
    store,
    readQueue: async () => {
      queue.reads += 1;
      if (queue.block && queue.reads === queue.blockAt) await queue.block.promise;
      return [...queue.rows];
    },
    coverage: () => {
      const s = store.get();
      const usable = resolvableSpeechIds(s, installed(s, false));
      return {
        covered: (langs) => speechIdsCovering(usable, langs).length > 0,
        anyInstalled: usable.length > 0,
        coveringQueued: () => false,
      };
    },
    inQueueLock: (work) => lock.run(work),
    busy: () => false,
    removeFiles: (id) => fs.remove(id),
    filesPresent: (id) => fs.present(id),
    stagedCleared: () => {},
    modelsChanged: () => {},
    label: (id) => id,
    trace: (m) => traces.push(m),
    commitTimeoutMs: opts.timeoutMs ?? 1000,
  };
  const runner = createRetireRunner(deps);
  return { st, store, fs, queue, lock, gate, traces, runner, installed };
}

describe('v0_37 deleting the previous speech model: failure windows (review of 2026-12-10)', () => {
  test('v0_37 the ordinary case: intent acknowledged, then the file goes and the record with it', async () => {
    const t = setup();
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([TURBO]);
    expect(t.store.get().speech).toMatchObject({ previousId: null, retiring: null });
    expect(t.store.get().verified[TURBO]).toBeUndefined();
  });

  test('v0_37 B2 a rejected intent write deletes nothing and gives the slot back', async () => {
    const t = setup();
    await t.store.hydrated();
    t.st.setMode('fail');
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([]);
    expect(t.store.get().speech).toMatchObject({ previousId: TURBO, retiring: null });
    // Another settle in the same process, storage still failing: still nothing deleted.
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([]);
    // Storage recovers: the next settle records the intent, is acknowledged, deletes.
    t.st.setMode('ok');
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([TURBO]);
  });

  test('v0_37 B2 an intent only in memory never drives a delete', async () => {
    const t = setup();
    await t.store.hydrated();
    t.st.setMode('fail');
    // Recorded by some earlier path whose write failed: memory says retiring, disk does not.
    t.store.update((s) => retirePreviousStarted(s, TURBO));
    await tick();
    expect(t.store.durable()?.speech.retiring).toBeNull();
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([]);
    expect(t.store.get().speech).toMatchObject({ previousId: TURBO, retiring: null });
  });

  test('v0_37 B2 a restart from the last good write keeps the model; an intent read from disk is carried out', async () => {
    // The intent's write failed, then the process died: the disk holds the record before it.
    const a = setup();
    await a.store.hydrated();
    a.st.setMode('fail');
    await a.runner.settle(a.gate);
    expect(a.st.disk().speech).toMatchObject({ previousId: TURBO, retiring: null });
    // An intent that did reach the disk needs no new write to be carried out after a restart.
    const b = setup({ disk: retirePreviousStarted(proven(), TURBO) });
    b.st.setMode('fail');
    await b.runner.settle(b.gate);
    expect(b.fs.removed).toEqual([TURBO]);
  });

  test('v0_37 B3 a memo retried while the intent is being written keeps the model', async () => {
    const t = setup();
    await t.store.hydrated();
    t.st.setMode('hang');
    const settling = t.runner.settle(t.gate);
    await tick();
    expect(t.st.hung.length).toBeGreaterThan(0);
    // The user retries a Hindi memo that had failed: only Turbo covers it.
    t.queue.rows.push(row('transcribe', ['hi']));
    for (const w of t.st.hung) w.resolve();
    await settling;
    expect(t.fs.removed).toEqual([]);
    expect(t.store.get().speech).toMatchObject({ previousId: TURBO, retiring: null });
    expect(t.traces.some((m) => m.includes('1 queued memo(s) need a language only it covers'))).toBe(true);
  });

  test('v0_37 B3 a retry waits for the speech-queue lock, so it lands after the delete, never in between', async () => {
    const t = setup();
    await t.store.hydrated();
    // Read 1 is the decision; read 2 is the last check inside the lock.
    t.queue.blockAt = 2;
    t.queue.block = deferred<void>();
    const settling = t.runner.settle(t.gate);
    await tick();
    expect(t.queue.reads).toBe(2);
    // The final read is in flight inside the lock; the retry queues behind it.
    let retried = false;
    const retry = t.lock.run(() => {
      t.queue.rows.push(row('transcribe', ['hi']));
      retried = true;
      return Promise.resolve();
    });
    await tick();
    expect(retried).toBe(false);
    t.queue.block.resolve();
    await settling;
    await retry;
    expect(t.fs.removed).toEqual([TURBO]);
    expect(retried).toBe(true);
  });

  test('v0_37 B3 after a restart, an intent on disk is called off when a retried memo already needs the model', async () => {
    const t = setup({ disk: retirePreviousStarted(proven(), TURBO), rows: [row('transcribe:1', ['hi'])] });
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([]);
    expect(t.store.get().speech).toMatchObject({ previousId: TURBO, retiring: null });
    // A failed memo does not hold it (it is not in the queue); once it is done, the model goes.
    t.queue.rows = [row('transcribe:failed', ['hi'])];
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([TURBO]);
  });

  test('v0_37 S1 a storage write that never answers leaves the model gate free for inference', async () => {
    const t = setup({ timeoutMs: 60_000 });
    await t.store.hydrated();
    t.st.setMode('hang');
    const settling = t.runner.settle(t.gate);
    await tick();
    expect(t.st.hung.length).toBeGreaterThan(0);
    await expect(t.gate.run(() => Promise.resolve('transcribed'))).resolves.toBe('transcribed');
    expect(t.fs.removed).toEqual([]);
    for (const w of t.st.hung) w.resolve();
    await settling;
    expect(t.fs.removed).toEqual([TURBO]);
  });

  test('v0_37 S1 an intent write past its time limit is called off, not left hanging', async () => {
    const t = setup({ timeoutMs: 10 });
    await t.store.hydrated();
    t.st.setMode('hang');
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([]);
    expect(t.store.get().speech).toMatchObject({ previousId: TURBO, retiring: null });
  });

  test('v0_37 S2 a partial that will not delete keeps the intent and the hash record; the next call finishes', async () => {
    const t = setup();
    const turbo = t.fs.on.get(TURBO);
    if (turbo) turbo.staged = true;
    t.fs.failStaged = true;
    await t.runner.settle(t.gate);
    expect(t.fs.on.get(TURBO)).toEqual({ final: false, staged: true });
    expect(t.store.get().speech.retiring).toBe(TURBO);
    expect(t.store.get().verified[TURBO]).toBeDefined();
    t.fs.failStaged = false;
    await t.runner.settle(t.gate);
    expect(t.fs.on.get(TURBO)).toEqual({ final: false, staged: false });
    expect(t.store.get().speech.retiring).toBeNull();
    expect(t.store.get().verified[TURBO]).toBeUndefined();
  });

  test('v0_37 S2 a delete that reports success but leaves the partial keeps the intent', async () => {
    const t = setup();
    const turbo = t.fs.on.get(TURBO);
    if (turbo) turbo.staged = true;
    t.fs.silentStaged = true;
    await t.runner.settle(t.gate);
    expect(t.store.get().speech.retiring).toBe(TURBO);
    expect(t.store.get().verified[TURBO]).toBeDefined();
    expect(t.traces.some((m) => m.includes('still on disk after the delete'))).toBe(true);
  });

  test('v0_37 S3 choosing the retiring model again while its file is there reuses it and calls the deletion off', async () => {
    const t = setup();
    await t.store.hydrated();
    // The intent is recorded; the final step has not run yet (a transfer of the same id, say).
    t.store.update((s) => retirePreviousStarted(s, TURBO));
    await t.store.commit();
    const s = t.store.get();
    // Production's inputs: inference no longer sees the model, setup does (its file is verified).
    expect(t.installed(s, false)).toEqual([PARAKEET]);
    expect(t.installed(s, true)).toEqual([TURBO, PARAKEET]);
    t.store.update((st) =>
      applySelection(st, {
        preference: 'accurate',
        speechId: TURBO,
        titles: false,
        artifactIds: [TURBO],
        installedIds: t.installed(st, true),
        now: 2,
      }),
    );
    expect(t.store.get().speech).toMatchObject({ candidateId: TURBO, retiring: null });
    expect(t.store.get().jobs).toEqual([]);
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([]);
    expect(t.installed(t.store.get(), false)).toEqual([TURBO, PARAKEET]);
  });

  test('v0_37 S5 a deferral cleared by the desktop is decided again at the next settle', async () => {
    const t = setup({ rows: [row('transcribe', ['hi'])] });
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([]);
    expect(t.traces.some((m) => m.includes('queued memo(s) need a language only it covers'))).toBe(true);
    // The desktop transcribed the Hindi memo during the drain; the drain's end settles again.
    t.queue.rows = [{ ...row('transcribe', ['hi']), transcriptBy: 'desktop' }];
    await t.runner.settle(t.gate);
    expect(t.fs.removed).toEqual([TURBO]);
  });

  test('v0_37 memosNeedingRetiring counts only memos that would run and only the old model covers', () => {
    const s = retirePreviousStarted(proven(), TURBO);
    const rows = [
      row('transcribe', ['hi']),
      row('decode', ['en', 'hi']),
      row('transcribe:2', ['hi']),
      row('transcribe:failed', ['hi']),
      row('mold', ['hi']),
      row('transcribe', ['en']),
      row('transcribe', ['xx']),
      { ...row('transcribe', ['hi']), transcriptBy: 'desktop' },
    ];
    expect(memosNeedingRetiring(s, TURBO, rows)).toBe(3);
  });
});
