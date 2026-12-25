import type { TranscriptionMode } from '@tesseract/shared';

import {
  afterSend,
  captureTranscription,
  chooseMode,
  createTranscriptionModeStore,
  desktopKeptItsTranscript,
  desktopTakesPartialMark,
  pushedTranscriptVersion,
  pushedTranscriptSegments,
  INITIAL_MODE_STATE,
  parseStoredModeState,
  parseTranscriptionMode,
  pushedTranscriptBy,
  READY_TIMEOUT_MS,
  reconcile,
  serialiseModeState,
  shouldDiscardWav,
  TRANSCRIPTION_MODE_OPTIONS,
  isLegacyStoredMode,
  keepsWavForRerun,
  transcriptionModeHint,
  type ModeState,
  type ModeStorage,
  modeForPlatform,
} from './transcription-mode';

const MODES: TranscriptionMode[] = ['phone', 'desktop'];

describe('v0_31_11 the mode as stored and as read', () => {
  test('v0_37_2 the default is phone, and the retired both or an unknown value reads as phone', () => {
    expect(INITIAL_MODE_STATE).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
    for (const mode of MODES) expect(parseTranscriptionMode(mode)).toBe(mode);
    expect(parseTranscriptionMode('both')).toBe('phone');
    for (const bad of ['laptop', 'Desktop', 'Both', '', 1, null, undefined, {}]) {
      expect(parseTranscriptionMode(bad)).toBe('phone');
    }
  });

  test('v0_37_2 a stored both reads as phone with its pending flag and its stamp kept', () => {
    // The stamp is kept on purpose: a re-stamped migration would beat a newer real choice made
    // on the desktop while this phone was away.
    for (const pending of [true, false]) {
      const raw = JSON.stringify({ mode: 'both', pending, changedAt: 1234 });
      expect(parseStoredModeState(raw)).toEqual({ mode: 'phone', pending, changedAt: 1234 });
      expect(isLegacyStoredMode(raw)).toBe(true);
    }
    for (const raw of [null, '', '{', 'null', '"both"', serialiseModeState({ mode: 'phone', pending: false, changedAt: 1 })]) {
      expect(isLegacyStoredMode(raw)).toBe(false);
    }
    expect(isLegacyStoredMode(serialiseModeState({ mode: 'desktop', pending: true, changedAt: 1 }))).toBe(false);
  });

  test('v0_31_11 a stored state survives a round trip, pending change included', () => {
    for (const mode of MODES) {
      for (const pending of [true, false]) {
        // v0.31.22: the stamp travels too — it is what decides a conflict with the desktop.
        for (const changedAt of [0, 1_700_000_000_000]) {
          expect(parseStoredModeState(serialiseModeState({ mode, pending, changedAt }))).toEqual({
            mode,
            pending,
            changedAt,
          });
        }
      }
    }
  });

  test('v0_31_11 nothing stored, or something unreadable, is the default and never throws', () => {
    for (const raw of [null, '', '{', 'null', '"desktop"', '[]', '{"mode":"laptop","pending":"yes"}']) {
      expect(parseStoredModeState(raw)).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
    }
  });
});

describe('v0_31_11 reconcile', () => {
  test('v0_31_11 with nothing pending the phone adopts the desktop mode', () => {
    expect(reconcile({ mode: 'phone', pending: false, changedAt: 0 }, 'desktop')).toEqual({
      state: { mode: 'desktop', pending: false, changedAt: 0 },
      send: null,
    });
  });

  test('v0_31_11 a pending change wins over the desktop and is to be sent', () => {
    const local: ModeState = { mode: 'phone', pending: true, changedAt: 2000 };
    // v0.31.22: and it is the newer of the two. An older desktop sends no time at all,
    // which reads as 0, so this is also the no-timestamp case.
    expect(reconcile(local, 'desktop', 1000)).toEqual({ state: local, send: 'phone' });
    expect(reconcile(local, 'desktop')).toEqual({ state: local, send: 'phone' });
    // Even when the desktop already agrees: it has not confirmed the phone's change.
    expect(reconcile(local, 'phone', 1000)).toEqual({ state: local, send: 'phone' });
  });

  test('v0_31_22 a pending change made before a newer desktop change loses', () => {
    // The case ADR-0050 got wrong: chosen on the phone at 1000 with the desktop
    // unreachable, chosen on the desktop at 2000, phone reconnects now.
    const local: ModeState = { mode: 'phone', pending: true, changedAt: 1000 };
    expect(reconcile(local, 'desktop', 2000)).toEqual({
      state: { mode: 'desktop', pending: false, changedAt: 2000 },
      send: null,
    });
  });

  test('v0_31_22 a tie goes to the phone, so its change is never stuck pending', () => {
    const local: ModeState = { mode: 'phone', pending: true, changedAt: 2000 };
    expect(reconcile(local, 'desktop', 2000)).toEqual({ state: local, send: 'phone' });
  });

  test('v0_31_22 adopting the desktop takes its time too, so the next conflict can be ordered', () => {
    const local: ModeState = { mode: 'desktop', pending: false, changedAt: 0 };
    expect(reconcile(local, 'phone', 5000).state).toEqual({ mode: 'phone', pending: false, changedAt: 5000 });
    // Same mode, but now the phone knows when it was chosen.
    const agreed: ModeState = { mode: 'phone', pending: false, changedAt: 0 };
    expect(reconcile(agreed, 'phone', 5000).state).toEqual({ mode: 'phone', pending: false, changedAt: 5000 });
  });

  test('v0_31_11 an older desktop that sends no mode changes nothing', () => {
    const local: ModeState = { mode: 'desktop', pending: false, changedAt: 0 };
    expect(reconcile(local, undefined)).toEqual({ state: local, send: null });
    expect(reconcile(local, null)).toEqual({ state: local, send: null });
    // v0.31.22: a pending change still has to go out to such a desktop.
    const waiting: ModeState = { mode: 'desktop', pending: true, changedAt: 7 };
    expect(reconcile(waiting, undefined)).toEqual({ state: waiting, send: 'desktop' });
  });

  test('v0_31_11 a mode this phone does not know is adopted as the default (phone since v0.37.2)', () => {
    expect(reconcile({ mode: 'desktop', pending: false, changedAt: 0 }, 'cloud').state).toEqual({
      mode: 'phone',
      pending: false,
      changedAt: 0,
    });
  });

  test('v0_31_11 the same mode again keeps the same state object', () => {
    const local: ModeState = { mode: 'phone', pending: false, changedAt: 3000 };
    expect(reconcile(local, 'phone').state).toBe(local);
    // v0.31.22: and with a time that says nothing new either.
    expect(reconcile(local, 'phone', 3000).state).toBe(local);
    expect(reconcile(local, 'phone', 1000).state).toBe(local);
  });

  test('v0_31_11 choosing a mode makes it pending, and choosing the current one does not', () => {
    const local: ModeState = { mode: 'phone', pending: false, changedAt: 0 };
    expect(chooseMode(local, 'desktop', 4242)).toEqual({ mode: 'desktop', pending: true, changedAt: 4242 });
    expect(chooseMode(local, 'phone', 4242)).toBe(local);
  });

  test('v0_31_11 a change stays pending until the desktop took that very mode', () => {
    const local: ModeState = { mode: 'desktop', pending: true, changedAt: 1000 };
    expect(afterSend(local, 'desktop', { ok: true })).toEqual({ mode: 'desktop', pending: false, changedAt: 1000 });
    expect(afterSend(local, 'desktop', { ok: false })).toBe(local);
    // Sent `phone`, but the user has moved on to `desktop` since: still to be sent.
    expect(afterSend(local, 'phone', { ok: true })).toBe(local);
  });

  test('v0_31_22 a change the desktop refused is replaced by the winner, not re-sent', () => {
    const local: ModeState = { mode: 'desktop', pending: true, changedAt: 1000 };
    // The desktop had a newer change of its own and answers with the value it kept.
    expect(afterSend(local, 'desktop', { ok: true, stored: { mode: 'phone', changedAt: 2000 } })).toEqual({
      mode: 'phone',
      pending: false,
      changedAt: 2000,
    });
    // It took ours: the stamp it reports is the one to keep.
    expect(afterSend(local, 'desktop', { ok: true, stored: { mode: 'desktop', changedAt: 1000 } })).toEqual({
      mode: 'desktop',
      pending: false,
      changedAt: 1000,
    });
  });
});

describe('v0_37_2 a desktop that has not been updated still serves both', () => {
  test('v0_37_2 a Phone phone sends nothing and changes nothing when the desktop says both', () => {
    const local: ModeState = { mode: 'phone', pending: false, changedAt: 100 };
    expect(reconcile(local, 'both', 50)).toEqual({ state: local, send: null });
    expect(reconcile(local, 'both', 500).state).toEqual({ mode: 'phone', pending: false, changedAt: 500 });
  });

  test('v0_37_2 a newer both chosen on that desktop is adopted as phone; an older one loses to a pending change', () => {
    expect(reconcile({ mode: 'desktop', pending: false, changedAt: 100 }, 'both', 200)).toEqual({
      state: { mode: 'phone', pending: false, changedAt: 200 },
      send: null,
    });
    const waiting: ModeState = { mode: 'desktop', pending: true, changedAt: 300 };
    expect(reconcile(waiting, 'both', 200)).toEqual({ state: waiting, send: 'desktop' });
  });

  test("v0_37_2 that desktop's answer to a PUT naming both reads as phone", () => {
    // `api/client.ts` reads the answer through `parseTranscriptionMode`.
    const sentPhone: ModeState = { mode: 'phone', pending: true, changedAt: 100 };
    const stored = { mode: parseTranscriptionMode('both'), changedAt: 100 };
    expect(afterSend(sentPhone, 'phone', { ok: true, stored })).toEqual({ mode: 'phone', pending: false, changedAt: 100 });
    const sentDesktop: ModeState = { mode: 'desktop', pending: true, changedAt: 100 };
    expect(afterSend(sentDesktop, 'desktop', { ok: true, stored: { mode: parseTranscriptionMode('both'), changedAt: 900 } })).toEqual({
      mode: 'phone',
      pending: false,
      changedAt: 900,
    });
  });
});

describe('v0_31_11 what a mode makes the phone do at capture', () => {
  test('v0_37 a transcript the engine cut short is saved with a mark and its WAV in Phone mode', () => {
    // Phone mode: nothing replaces it, so the pipeline keeps the WAV and marks it instead.
    // (v0.37.2: Both, where it was a draft the desktop replaced, is retired.)
    expect(keepsWavForRerun('phone', true)).toBe(true);
    expect(keepsWavForRerun('phone', false)).toBe(false);
    expect(keepsWavForRerun('desktop', true)).toBe(false);
  });

  test('v0_31_11 phone: the phone pipeline, nothing marked at capture, WAV kept for it', () => {
    // v0.31.20: the mode is written on the memo; it is what the transcribe step reads instead of
    // the setting. v0.37.2: its transcript is always final (`transcript_by` NULL).
    expect(captureTranscription('phone', 'recorded')).toEqual({
      pendingPipeline: 'transcribe',
      transcriptBy: null,
      keepWav: true,
      modeAtCapture: 'phone',
    });
    expect(captureTranscription('phone', 'shared')).toEqual({
      pendingPipeline: 'decode',
      transcriptBy: null,
      keepWav: true,
      modeAtCapture: 'phone',
    });
  });

  test('v0_37_2 a memo captured in Both mode, or from before the column, is a Phone-mode memo', () => {
    // Phone migration 23 rewrites a stored 'both'; anything it missed reads the same way.
    expect(parseTranscriptionMode('both')).toBe('phone');
    expect(parseTranscriptionMode(null)).toBe('phone');
    expect(keepsWavForRerun(parseTranscriptionMode('both'), true)).toBe(true);
  });

  test('v0_31_11 desktop: no stage at all, marked for the desktop, WAV not kept', () => {
    const expected = {
      pendingPipeline: null,
      transcriptBy: 'desktop_pending',
      keepWav: false,
      modeAtCapture: 'desktop',
    };
    expect(captureTranscription('desktop', 'recorded')).toEqual(expected);
    expect(captureTranscription('desktop', 'shared')).toEqual(expected);
  });

  test('v0_31_11 only desktop mode discards the WAV, and never when it is the only audio', () => {
    const wav = 'file:///memos/a.wav';
    const m4a = 'file:///memos/a.m4a';
    expect(shouldDiscardWav(captureTranscription('desktop', 'recorded'), wav, m4a)).toBe(true);
    expect(shouldDiscardWav(captureTranscription('phone', 'recorded'), wav, m4a)).toBe(false);
    // No compressed copy was made: the recorder hands the WAV back as the memo's audio.
    expect(shouldDiscardWav(captureTranscription('desktop', 'recorded'), wav, wav)).toBe(false);
    expect(shouldDiscardWav(captureTranscription('desktop', 'recorded'), '', m4a)).toBe(false);
  });
});

describe('v0_40 an iPhone leaves every memo to the desktop', () => {
  it('v0_40 whatever the Vault-wide setting says, and only on iOS', () => {
    expect(modeForPlatform('phone', 'ios')).toBe('desktop');
    expect(modeForPlatform('desktop', 'ios')).toBe('desktop');
    expect(modeForPlatform('phone', 'android')).toBe('phone');
    expect(captureTranscription(modeForPlatform('phone', 'ios'), 'recorded').pendingPipeline).toBeNull();
  });
});

describe('v0_31_11 the push', () => {
  test('v0_31_11 a memo waiting for the desktop sends its mark, like a draft', () => {
    expect(pushedTranscriptBy('voice_memo', 'desktop_pending')).toEqual({ transcriptBy: 'desktop_pending' });
    expect(pushedTranscriptBy('voice_memo', 'mobile_draft')).toEqual({ transcriptBy: 'mobile_draft' });
  });

  test('v0_31_11 a final, desktop or user transcript sends no mark, and neither does another type', () => {
    expect(pushedTranscriptBy('voice_memo', null)).toEqual({});
    expect(pushedTranscriptBy('voice_memo', undefined)).toEqual({});
    expect(pushedTranscriptBy('voice_memo', 'desktop')).toEqual({});
    // v0.31.31 (1a): an edit made on the phone is sent as the user's (see the v0_31_31 test).
    expect(pushedTranscriptBy('voice_memo', 'user')).toEqual({ transcriptBy: 'user' });
    expect(pushedTranscriptBy('note', 'desktop_pending')).toEqual({});
  });

  test('v0_31_11 the desktop answering a marked push with its own transcript is taken', () => {
    expect(desktopKeptItsTranscript('desktop_pending', 'desktop')).toBe(true);
    expect(desktopKeptItsTranscript('mobile_draft', 'desktop')).toBe(true);
    expect(desktopKeptItsTranscript('mobile_draft', 'user')).toBe(true);
    // The desktop stored what was sent, sent nothing back, or nothing was marked.
    expect(desktopKeptItsTranscript('desktop_pending', 'desktop_pending')).toBe(false);
    expect(desktopKeptItsTranscript('mobile_draft', undefined)).toBe(false);
    // v0.37 (review N1): an unmarked push answered with the desktop's own transcript takes it.
    expect(desktopKeptItsTranscript(undefined, 'desktop')).toBe(true);
  });

  test('v0_31_31 a user transcript the desktop kept is taken even after an unmarked push', () => {
    // A final phone transcript goes up unmarked; the desktop keeps the user's edit.
    expect(desktopKeptItsTranscript(undefined, 'user')).toBe(true);
    expect(desktopKeptItsTranscript(null, 'user')).toBe(true);
    expect(desktopKeptItsTranscript('desktop_pending', 'user')).toBe(true);
    // The phone never sends 'user' today; if it did, the desktop stored what was sent.
    expect(desktopKeptItsTranscript('user', 'user')).toBe(false);
  });
});

describe('v0_31_11 the Settings control', () => {
  test('v0_37_2 offers Phone and Desktop in that order, each with its own hint', () => {
    expect(TRANSCRIPTION_MODE_OPTIONS.map((o) => o.label)).toEqual(['Phone', 'Desktop']);
    expect(TRANSCRIPTION_MODE_OPTIONS.map((o) => o.value)).toEqual(['phone', 'desktop']);
    const hints = MODES.map(transcriptionModeHint);
    expect(new Set(hints).size).toBe(2);
    for (const hint of hints) expect(hint.length).toBeGreaterThan(0);
  });
});

/** A fake AsyncStorage: what was written last, and a read the test can hold back. */
function fakeStorage(initial: string | null = null): ModeStorage & { value: string | null; writes: number } {
  const storage = {
    value: initial,
    writes: 0,
    read: () => Promise.resolve(storage.value),
    write: (v: string) => {
      storage.value = v;
      storage.writes += 1;
      return Promise.resolve();
    },
  };
  return storage;
}

const FIXED_NOW = 1_700_000_000_000;

/** v0.31.22: the store stamps a local choice with its clock; fix it so the stamp is
 *  something a test can name. */
const makeStore = (storage: ModeStorage) => createTranscriptionModeStore(storage, () => FIXED_NOW);

describe('v0_31_11 the mode store', () => {
  test('v0_31_11 starts as the default and reads the stored mode before a capture asks', async () => {
    const store = makeStore(fakeStorage(serialiseModeState({ mode: 'desktop', pending: false, changedAt: 0 })));
    expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
    await store.ready();
    expect(store.get()).toEqual({ mode: 'desktop', pending: false, changedAt: 0 });
  });

  test('v0_31_11 a choice applies at once, is kept, and tells its listeners', async () => {
    const storage = fakeStorage();
    const store = makeStore(storage);
    await store.ready();
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls += 1;
    });
    store.choose('desktop');
    expect(store.get()).toEqual({ mode: 'desktop', pending: true, changedAt: FIXED_NOW });
    expect(calls).toBe(1);
    expect(parseStoredModeState(storage.value)).toEqual({ mode: 'desktop', pending: true, changedAt: FIXED_NOW });
    // The mode already in force is not a change.
    store.choose('desktop');
    expect(calls).toBe(1);
    unsubscribe();
    store.choose('phone');
    expect(calls).toBe(1);
  });

  test('v0_37_2 a stored both is rewritten once as phone, stamp and pending flag kept', async () => {
    const storage = fakeStorage(JSON.stringify({ mode: 'both', pending: false, changedAt: 1234 }));
    const store = makeStore(storage);
    await store.ready();
    expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: 1234 });
    expect(storage.writes).toBe(1);
    expect(JSON.parse(storage.value ?? '')).toEqual({ mode: 'phone', pending: false, changedAt: 1234 });
    // The next launch finds `phone` and writes nothing.
    const next = makeStore(storage);
    await next.ready();
    expect(next.get()).toEqual({ mode: 'phone', pending: false, changedAt: 1234 });
    expect(storage.writes).toBe(1);
  });

  test('v0_37_2 a stored phone keeps its stamp although it matches the default mode', async () => {
    const store = makeStore(fakeStorage(serialiseModeState({ mode: 'phone', pending: false, changedAt: 4321 })));
    await store.ready();
    expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: 4321 });
  });

  test('v0_37_2 a pending both is rewritten as a pending phone, which is sent unless the desktop is newer', async () => {
    const storage = fakeStorage(JSON.stringify({ mode: 'both', pending: true, changedAt: 1234 }));
    const store = makeStore(storage);
    expect(await store.learn('desktop', store.epoch(), 1000)).toBe('phone');
    expect(parseStoredModeState(storage.value)).toEqual({ mode: 'phone', pending: true, changedAt: 1234 });
    const later = makeStore(fakeStorage(JSON.stringify({ mode: 'both', pending: true, changedAt: 1234 })));
    expect(await later.learn('desktop', later.epoch(), 2000)).toBeNull();
    expect(later.get()).toEqual({ mode: 'desktop', pending: false, changedAt: 2000 });
  });

  test('v0_31_11 a change made offline survives a restart and is sent at the next contact', async () => {
    const storage = fakeStorage();
    const first = makeStore(storage);
    await first.ready();
    first.choose('desktop');

    const second = makeStore(storage);
    // The desktop still says `both`: the pending change wins and is the thing to send.
    expect(await second.learn('both', second.epoch())).toBe('desktop');
    expect(second.get()).toEqual({ mode: 'desktop', pending: true, changedAt: FIXED_NOW });
    second.sent('desktop', { ok: true });
    expect(second.get()).toEqual({ mode: 'desktop', pending: false, changedAt: FIXED_NOW });
    expect(parseStoredModeState(storage.value)).toEqual({
      mode: 'desktop',
      pending: false,
      changedAt: FIXED_NOW,
    });
  });

  test('v0_31_22 a pending change loses to a newer desktop value, and stops being sent', async () => {
    const storage = fakeStorage();
    const store = makeStore(storage);
    await store.ready();
    store.choose('desktop');
    // The desktop was changed after this phone's choice (FIXED_NOW + 1 s), so its value
    // wins and there is nothing left to send.
    expect(await store.learn('phone', store.epoch(), FIXED_NOW + 1000)).toBeNull();
    expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: FIXED_NOW + 1000 });
    // And the loss is persisted, so a restart does not revive the change.
    expect(parseStoredModeState(storage.value)).toEqual({
      mode: 'phone',
      pending: false,
      changedAt: FIXED_NOW + 1000,
    });
  });

  test('v0_31_22 a pending change made after the desktop one still wins', async () => {
    const store = makeStore(fakeStorage());
    await store.ready();
    store.choose('desktop');
    expect(await store.learn('phone', store.epoch(), FIXED_NOW - 1000)).toBe('desktop');
    expect(store.get()).toEqual({ mode: 'desktop', pending: true, changedAt: FIXED_NOW });
  });

  test('v0_31_11 a failed send leaves the change pending', async () => {
    const store = makeStore(fakeStorage());
    await store.ready();
    store.choose('desktop');
    store.sent('desktop', { ok: false });
    expect(store.get()).toEqual({ mode: 'desktop', pending: true, changedAt: FIXED_NOW });
    expect(await store.learn('both', store.epoch())).toBe('desktop');
  });

  test('v0_31_11 with nothing pending the desktop mode is adopted and kept', async () => {
    const storage = fakeStorage();
    const store = makeStore(storage);
    expect(await store.learn('phone', store.epoch())).toBeNull();
    expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
    expect(parseStoredModeState(storage.value)).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
  });

  test('v0_31_11 a health answer asked for before the change was confirmed does not undo it', async () => {
    const store = makeStore(fakeStorage());
    await store.ready();
    store.choose('desktop');
    // A probe goes out now; the desktop answers `both`, its value before the PUT lands.
    const askedAt = store.epoch();
    store.sent('desktop', { ok: true });
    expect(await store.learn('both', askedAt)).toBeNull();
    expect(store.get()).toEqual({ mode: 'desktop', pending: false, changedAt: FIXED_NOW });
    // A probe asked after the confirmation is believed.
    // v0.37.2: a desktop that has not been updated may still say `both`, read as `phone`.
    expect(await store.learn('both', store.epoch())).toBeNull();
    expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
  });

  test('v0_31_11 a storage write that fails still applies the mode', async () => {
    const store = makeStore({
      read: () => Promise.resolve(null),
      write: () => Promise.reject(new Error('disk full')),
    });
    await store.ready();
    store.choose('desktop');
    expect(store.get()).toEqual({ mode: 'desktop', pending: true, changedAt: FIXED_NOW });
  });

  test('v0_31_11 a storage read that fails is the default, not a rejection', async () => {
    const store = makeStore({
      read: () => Promise.reject(new Error('unreadable')),
      write: () => Promise.resolve(),
    });
    await expect(store.ready()).resolves.toBeUndefined();
    expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
  });

  describe('v0_31_11 a storage read that never settles', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    test('v0_31_11 a capture waits at most a second for the stored mode', async () => {
      const store = makeStore({
        read: () => new Promise<string | null>(() => {}),
        write: () => Promise.resolve(),
      });
      let ready = false;
      void store.ready().then(() => {
        ready = true;
      });
      await jest.advanceTimersByTimeAsync(READY_TIMEOUT_MS - 1);
      expect(ready).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(ready).toBe(true);
      expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
    });

    test('v0_31_11 a stored mode that arrives late does not undo a choice made meanwhile', async () => {
      let deliver: (raw: string | null) => void = () => {};
      const store = makeStore({
        read: () =>
          new Promise<string | null>((resolve) => {
            deliver = resolve;
          }),
        write: () => Promise.resolve(),
      });
      const waiting = store.ready();
      await jest.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
      await waiting;
      store.choose('desktop');
      deliver(serialiseModeState({ mode: 'phone', pending: false, changedAt: 0 }));
      await jest.advanceTimersByTimeAsync(0);
      expect(store.get()).toEqual({ mode: 'desktop', pending: true, changedAt: FIXED_NOW });
    });

    test('v0_31_11 a stored pending change that arrives late still wins over an adopted desktop mode', async () => {
      let deliver: (raw: string | null) => void = () => {};
      const store = makeStore({
        read: () =>
          new Promise<string | null>((resolve) => {
            deliver = resolve;
          }),
        write: () => Promise.resolve(),
      });
      const learning = store.learn('phone', store.epoch());
      await jest.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
      await learning;
      expect(store.get()).toEqual({ mode: 'phone', pending: false, changedAt: 0 });
      deliver(serialiseModeState({ mode: 'desktop', pending: true, changedAt: FIXED_NOW }));
      await jest.advanceTimersByTimeAsync(0);
      expect(store.get()).toEqual({ mode: 'desktop', pending: true, changedAt: FIXED_NOW });
    });
  });

  test("v0_31_31 a phone edit is pushed as the user's, and segments only when there are some", () => {
    expect(pushedTranscriptBy('voice_memo', 'user')).toEqual({ transcriptBy: 'user' });
    expect(pushedTranscriptBy('note', 'user')).toEqual({});
    const segs = [{ startMs: 0, endMs: 900, text: 'Water the fern.' }];
    expect(pushedTranscriptSegments('voice_memo', segs)).toEqual({ transcriptSegments: segs });
    // Never null: a phone that hasn't pulled the desktop's timings must not clear them.
    expect(pushedTranscriptSegments('voice_memo', null)).toEqual({});
    expect(pushedTranscriptSegments('voice_memo', [])).toEqual({});
    expect(pushedTranscriptSegments('note', segs)).toEqual({});
  });
});

describe('v0_37 the Incomplete mark reaches the desktop', () => {
  test('v0_37 a memo marked mobile_partial pushes it; a final transcript still pushes none', () => {
    expect(pushedTranscriptBy('voice_memo', 'mobile_partial', true)).toEqual({ transcriptBy: 'mobile_partial' });
    expect(pushedTranscriptBy('voice_memo', null, true)).toEqual({});
    expect(pushedTranscriptBy('note', 'mobile_partial', true)).toEqual({});
  });

  // Review of 2026-12-09, S4: a desktop older than the mark stores COALESCE(pushed, stored) and
  // could never clear it, so the mark goes only to a desktop whose /health serves the setting
  // that clears it.
  test('v0_37 the mark goes only to a desktop that knows it; an older one gets plain final text', () => {
    expect(pushedTranscriptBy('voice_memo', 'mobile_partial', false)).toEqual({});
    expect(pushedTranscriptBy('voice_memo', 'mobile_partial')).toEqual({});
    // Every other mark is unaffected by the desktop's age.
    expect(pushedTranscriptBy('voice_memo', 'mobile_draft', false)).toEqual({ transcriptBy: 'mobile_draft' });
    expect(pushedTranscriptBy('voice_memo', 'user', false)).toEqual({ transcriptBy: 'user' });
    expect(pushedTranscriptBy('voice_memo', 'desktop_pending', false)).toEqual({ transcriptBy: 'desktop_pending' });
  });

  test('v0_37 a desktop knows the mark when its /health serves partialAcceptAfter', () => {
    expect(desktopTakesPartialMark({ partialAcceptAfter: '24h' })).toBe(true);
    expect(desktopTakesPartialMark({ partialAcceptAfter: 'never' })).toBe(true);
    expect(desktopTakesPartialMark({})).toBe(false); // an older desktop
    expect(desktopTakesPartialMark(null)).toBe(false); // a body that did not parse
    expect(desktopTakesPartialMark({ partialAcceptAfter: 3 })).toBe(false);
  });
});

describe('v0_37 the desktop transcribed again while a re-run waited to push (review N1)', () => {
  test('v0_37 an unmarked push answered with a desktop transcript takes the desktop row', () => {
    expect(desktopKeptItsTranscript(undefined, 'desktop')).toBe(true);
    expect(desktopKeptItsTranscript(null, 'desktop')).toBe(true);
    // A stored final or Incomplete row is not the desktop's own text.
    expect(desktopKeptItsTranscript(undefined, null)).toBe(false);
    expect(desktopKeptItsTranscript(undefined, 'mobile_partial')).toBe(false);
  });
});

describe('v0_37 the version of the words travels with a user transcript (review N-a)', () => {
  test('v0_37 a user transcript sends the version of its words; nothing else does', () => {
    expect(pushedTranscriptVersion('voice_memo', 'user', 2000)).toEqual({ transcriptVersion: 2000 });
    expect(pushedTranscriptVersion('voice_memo', 'user', null)).toEqual({});
    expect(pushedTranscriptVersion('voice_memo', 'user', 0)).toEqual({});
    expect(pushedTranscriptVersion('voice_memo', null, 2000)).toEqual({});
    expect(pushedTranscriptVersion('voice_memo', 'mobile_partial', 2000)).toEqual({});
    expect(pushedTranscriptVersion('note', 'user', 2000)).toEqual({});
  });

  test('v0_37 a user push answered with other user words is taken; the same words are not', () => {
    expect(desktopKeptItsTranscript('user', 'user', '{older}', '{newer}')).toBe(true);
    expect(desktopKeptItsTranscript('user', 'user', '{same}', '{same}')).toBe(false);
    expect(desktopKeptItsTranscript('user', 'user')).toBe(false);
  });
});

test('storage read failure is retried on the next ready call', async () => {
  let reads = 0;
  const store = createTranscriptionModeStore({
    read: () => ++reads === 1 ? Promise.reject(new Error('temporary')) : Promise.resolve(JSON.stringify({ mode: 'desktop', pending: true, changedAt: 100 })),
    write: () => Promise.resolve(),
  });
  await store.ready();
  await store.ready();
  expect(reads).toBe(2);
  expect(store.get()).toMatchObject({ mode: 'desktop', pending: true });
});
