import { WHISPER_SMALL_Q5_1, WHISPER_TURBO } from '@tesseract/shared';

import { applySelection, cancelJob, INITIAL_SETUP_STATE, parseSetupState, serialiseSetupState, speechLoadFailed, type SetupState } from './setupState';
import { createSetupStore } from './setupStore';

// The module's own instance binds AsyncStorage at import; these tests drive their own stores.
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(() => Promise.resolve(null)), setItem: jest.fn(() => Promise.resolve()) },
}));

const TURBO = WHISPER_TURBO.id;
const SMALL = WHISPER_SMALL_Q5_1.id;

/** A stored record with everything a late read used to wipe out. */
function storedRecord(): SetupState {
  let s = applySelection(INITIAL_SETUP_STATE, {
    preference: 'accurate',
    speechId: SMALL,
    titles: false,
    artifactIds: [SMALL],
    installedIds: [],
    now: 1,
    mode: 'phone',
  });
  s = { ...s, onboarding: 'done', speech: { ...s.speech, activeId: TURBO, candidateId: SMALL } };
  return speechLoadFailed(s, SMALL);
}

function slowStorage(): { read: () => Promise<string | null>; write: jest.Mock; land: (raw: string | null) => void } {
  let land: (raw: string | null) => void = () => {};
  const pending = new Promise<string | null>((resolve) => {
    land = resolve;
  });
  return { read: () => pending, write: jest.fn(() => Promise.resolve()), land: (raw) => land(raw) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('v0_37 a slow read of the setup record is merged, never overwritten', () => {
  it('v0_37 a change made before the read lands is replayed over the stored record', async () => {
    const storage = slowStorage();
    const store = createSetupStore(storage, 5);
    await store.ready(); // times out: the read has not landed
    // An early change, as the installer used to make after the timeout.
    store.update((s) => cancelJob(s, 'whisper-base-q5_1'));
    expect(storage.write).not.toHaveBeenCalled();

    const stored = storedRecord();
    storage.land(serialiseSetupState(stored));
    await store.hydrated();

    const s = store.get();
    expect(s.onboarding).toBe('done');
    expect(s.preference).toBe('accurate');
    expect(s.jobs.map((j) => j.artifactId)).toEqual([SMALL]);
    expect(s.speech).toMatchObject({ activeId: TURBO, failedIds: [SMALL] });
    expect(s.optOut).toEqual(['whisper-base-q5_1']);
    // Persisted once, as the merged record.
    expect(storage.write).toHaveBeenCalledTimes(1);
    expect(parseSetupState(storage.write.mock.calls[0][0] as string)).toEqual(s);
  });

  it('v0_37 writers wait for the real read, not the timeout', async () => {
    const storage = slowStorage();
    const store = createSetupStore(storage, 5);
    let done = false;
    void store.hydrated().then(() => {
      done = true;
    });
    await store.ready();
    await tick();
    expect(done).toBe(false);
    storage.land(null);
    await store.hydrated();
    expect(done).toBe(true);
  });

  it('v0_37 after the read, changes persist at once', async () => {
    const storage = slowStorage();
    const store = createSetupStore(storage, 5);
    storage.land(serialiseSetupState(storedRecord()));
    await store.hydrated();
    store.update((s) => cancelJob(s, SMALL));
    expect(storage.write).toHaveBeenCalledTimes(1);
    expect(store.get().jobs).toEqual([]);
    expect(store.get().onboarding).toBe('done');
  });
});

describe('v0_37 an acknowledged write (review of 2026-12-10, B2)', () => {
  it('v0_37 commit reports a rejected write, and durable() keeps what is really on disk', async () => {
    const stored = storedRecord();
    let fail = false;
    const write = jest.fn((_value: string) => (fail ? Promise.reject(new Error('disk full')) : Promise.resolve()));
    const store = createSetupStore({ read: () => Promise.resolve(serialiseSetupState(stored)), write }, 5);
    await store.hydrated();
    // The record read at launch is on disk.
    expect(store.durable()?.speech.activeId).toBe(TURBO);
    fail = true;
    store.update((s) => ({ ...s, onboarding: 'skipped' }));
    await expect(store.commit()).resolves.toBe(false);
    // `flush` still resolves (best effort for everything else), and nothing moved on disk.
    await expect(store.flush()).resolves.toBeUndefined();
    expect(store.durable()?.onboarding).toBe('done');
    fail = false;
    await expect(store.commit()).resolves.toBe(true);
    expect(store.durable()?.onboarding).toBe('skipped');
  });

  it('v0_37 an older write landing after a newer one never moves durable() back', async () => {
    const landings: (() => void)[] = [];
    const store = createSetupStore(
      {
        read: () => Promise.resolve(null),
        write: () =>
          new Promise<void>((resolve) => {
            landings.push(resolve);
          }),
      },
      5,
    );
    await store.hydrated();
    store.update((s) => ({ ...s, onboarding: 'skipped' }));
    store.update((s) => ({ ...s, onboarding: 'done' }));
    expect(landings).toHaveLength(2);
    landings[1]?.();
    await tick();
    expect(store.durable()?.onboarding).toBe('done');
    landings[0]?.();
    await tick();
    expect(store.durable()?.onboarding).toBe('done');
  });
});
