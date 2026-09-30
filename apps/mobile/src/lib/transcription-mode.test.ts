import type { TranscriptionMode } from '@tesseract/shared';

import {
  afterSend,
  captureTranscription,
  chooseMode,
  createTranscriptionModeStore,
  desktopKeptItsTranscript,
  INITIAL_MODE_STATE,
  parseStoredModeState,
  parseTranscriptionMode,
  pushedTranscriptBy,
  READY_TIMEOUT_MS,
  reconcile,
  serialiseModeState,
  shouldDiscardWav,
  TRANSCRIPTION_MODE_OPTIONS,
  transcriptByAfterPhone,
  transcriptionModeHint,
  type ModeState,
  type ModeStorage,
} from './transcription-mode';

const MODES: TranscriptionMode[] = ['both', 'phone', 'desktop'];
/** `audioCtx` values from `ai/whisperWindow.ts`: a shortened window, and the full one. */
const SHORT_WINDOW = 512;
const FULL_WINDOW = 0;

describe('v0_31_11 the mode as stored and as read', () => {
  test('v0_31_11 the default is both, and an unknown value reads as both', () => {
    expect(INITIAL_MODE_STATE).toEqual({ mode: 'both', pending: false });
    for (const mode of MODES) expect(parseTranscriptionMode(mode)).toBe(mode);
    for (const bad of ['laptop', 'Desktop', '', 1, null, undefined, {}]) {
      expect(parseTranscriptionMode(bad)).toBe('both');
    }
  });

  test('v0_31_11 a stored state survives a round trip, pending change included', () => {
    for (const mode of MODES) {
      for (const pending of [true, false]) {
        expect(parseStoredModeState(serialiseModeState({ mode, pending }))).toEqual({ mode, pending });
      }
    }
  });

  test('v0_31_11 nothing stored, or something unreadable, is the default and never throws', () => {
    for (const raw of [null, '', '{', 'null', '"desktop"', '[]', '{"mode":"laptop","pending":"yes"}']) {
      expect(parseStoredModeState(raw)).toEqual({ mode: 'both', pending: false });
    }
  });
});

describe('v0_31_11 reconcile', () => {
  test('v0_31_11 with nothing pending the phone adopts the desktop mode', () => {
    expect(reconcile({ mode: 'both', pending: false }, 'desktop')).toEqual({
      state: { mode: 'desktop', pending: false },
      send: null,
    });
  });

  test('v0_31_11 a pending change wins over the desktop and is to be sent', () => {
    const local: ModeState = { mode: 'phone', pending: true };
    expect(reconcile(local, 'desktop')).toEqual({ state: local, send: 'phone' });
    // Even when the desktop already agrees: it has not confirmed the phone's change.
    expect(reconcile(local, 'phone')).toEqual({ state: local, send: 'phone' });
  });

  test('v0_31_11 an older desktop that sends no mode changes nothing', () => {
    const local: ModeState = { mode: 'desktop', pending: false };
    expect(reconcile(local, undefined)).toEqual({ state: local, send: null });
    expect(reconcile(local, null)).toEqual({ state: local, send: null });
  });

  test('v0_31_11 a mode this phone does not know is adopted as both', () => {
    expect(reconcile({ mode: 'desktop', pending: false }, 'cloud').state).toEqual({ mode: 'both', pending: false });
  });

  test('v0_31_11 the same mode again keeps the same state object', () => {
    const local: ModeState = { mode: 'phone', pending: false };
    expect(reconcile(local, 'phone').state).toBe(local);
  });

  test('v0_31_11 choosing a mode makes it pending, and choosing the current one does not', () => {
    const local: ModeState = { mode: 'both', pending: false };
    expect(chooseMode(local, 'desktop')).toEqual({ mode: 'desktop', pending: true });
    expect(chooseMode(local, 'both')).toBe(local);
  });

  test('v0_31_11 a change stays pending until the desktop took that very mode', () => {
    const local: ModeState = { mode: 'desktop', pending: true };
    expect(afterSend(local, 'desktop', true)).toEqual({ mode: 'desktop', pending: false });
    expect(afterSend(local, 'desktop', false)).toBe(local);
    // Sent `phone`, but the user has moved on to `desktop` since: still to be sent.
    expect(afterSend(local, 'phone', true)).toBe(local);
  });
});

describe('v0_31_11 what a mode makes the phone do at capture', () => {
  test('v0_31_11 both: the phone pipeline, as in v0.31.10', () => {
    expect(captureTranscription('both', 'recorded')).toEqual({
      pendingPipeline: 'transcribe',
      transcriptBy: null,
      keepWav: true,
    });
    expect(captureTranscription('both', 'shared')).toEqual({
      pendingPipeline: 'decode',
      transcriptBy: null,
      keepWav: true,
    });
    expect(transcriptByAfterPhone('both', SHORT_WINDOW)).toBe('mobile_draft');
    expect(transcriptByAfterPhone('both', FULL_WINDOW)).toBeNull();
  });

  test('v0_31_11 phone: the same pipeline, and its transcript is final even on a short window', () => {
    expect(captureTranscription('phone', 'recorded')).toEqual(captureTranscription('both', 'recorded'));
    expect(captureTranscription('phone', 'shared')).toEqual(captureTranscription('both', 'shared'));
    expect(transcriptByAfterPhone('phone', SHORT_WINDOW)).toBeNull();
    expect(transcriptByAfterPhone('phone', FULL_WINDOW)).toBeNull();
  });

  test('v0_31_11 desktop: no stage at all, marked for the desktop, WAV not kept', () => {
    const expected = { pendingPipeline: null, transcriptBy: 'desktop_pending', keepWav: false };
    expect(captureTranscription('desktop', 'recorded')).toEqual(expected);
    expect(captureTranscription('desktop', 'shared')).toEqual(expected);
  });

  test('v0_31_11 a memo queued before a switch to desktop is still a draft on a short window', () => {
    expect(transcriptByAfterPhone('desktop', SHORT_WINDOW)).toBe('mobile_draft');
    expect(transcriptByAfterPhone('desktop', FULL_WINDOW)).toBeNull();
  });

  test('v0_31_11 only desktop mode discards the WAV, and never when it is the only audio', () => {
    const wav = 'file:///memos/a.wav';
    const m4a = 'file:///memos/a.m4a';
    expect(shouldDiscardWav(captureTranscription('desktop', 'recorded'), wav, m4a)).toBe(true);
    expect(shouldDiscardWav(captureTranscription('both', 'recorded'), wav, m4a)).toBe(false);
    expect(shouldDiscardWav(captureTranscription('phone', 'recorded'), wav, m4a)).toBe(false);
    // No compressed copy was made: the recorder hands the WAV back as the memo's audio.
    expect(shouldDiscardWav(captureTranscription('desktop', 'recorded'), wav, wav)).toBe(false);
    expect(shouldDiscardWav(captureTranscription('desktop', 'recorded'), '', m4a)).toBe(false);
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
    expect(pushedTranscriptBy('voice_memo', 'user')).toEqual({});
    expect(pushedTranscriptBy('note', 'desktop_pending')).toEqual({});
  });

  test('v0_31_11 the desktop answering a marked push with its own transcript is taken', () => {
    expect(desktopKeptItsTranscript('desktop_pending', 'desktop')).toBe(true);
    expect(desktopKeptItsTranscript('mobile_draft', 'desktop')).toBe(true);
    expect(desktopKeptItsTranscript('mobile_draft', 'user')).toBe(true);
    // The desktop stored what was sent, sent nothing back, or nothing was marked.
    expect(desktopKeptItsTranscript('desktop_pending', 'desktop_pending')).toBe(false);
    expect(desktopKeptItsTranscript('mobile_draft', undefined)).toBe(false);
    expect(desktopKeptItsTranscript(undefined, 'desktop')).toBe(false);
  });
});

describe('v0_31_11 the Settings control', () => {
  test('v0_31_11 offers Phone, Both, Desktop in that order, each with its own hint', () => {
    expect(TRANSCRIPTION_MODE_OPTIONS.map((o) => o.label)).toEqual(['Phone', 'Both', 'Desktop']);
    expect(TRANSCRIPTION_MODE_OPTIONS.map((o) => o.value)).toEqual(['phone', 'both', 'desktop']);
    const hints = MODES.map(transcriptionModeHint);
    expect(new Set(hints).size).toBe(3);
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

describe('v0_31_11 the mode store', () => {
  test('v0_31_11 starts as both and reads the stored mode before a capture asks', async () => {
    const store = createTranscriptionModeStore(fakeStorage(serialiseModeState({ mode: 'desktop', pending: false })));
    expect(store.get()).toEqual({ mode: 'both', pending: false });
    await store.ready();
    expect(store.get()).toEqual({ mode: 'desktop', pending: false });
  });

  test('v0_31_11 a choice applies at once, is kept, and tells its listeners', async () => {
    const storage = fakeStorage();
    const store = createTranscriptionModeStore(storage);
    await store.ready();
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls += 1;
    });
    store.choose('phone');
    expect(store.get()).toEqual({ mode: 'phone', pending: true });
    expect(calls).toBe(1);
    expect(parseStoredModeState(storage.value)).toEqual({ mode: 'phone', pending: true });
    // The mode already in force is not a change.
    store.choose('phone');
    expect(calls).toBe(1);
    unsubscribe();
    store.choose('both');
    expect(calls).toBe(1);
  });

  test('v0_31_11 a change made offline survives a restart and is sent at the next contact', async () => {
    const storage = fakeStorage();
    const first = createTranscriptionModeStore(storage);
    await first.ready();
    first.choose('desktop');

    const second = createTranscriptionModeStore(storage);
    // The desktop still says `both`: the pending change wins and is the thing to send.
    expect(await second.learn('both', second.epoch())).toBe('desktop');
    expect(second.get()).toEqual({ mode: 'desktop', pending: true });
    second.sent('desktop', true);
    expect(second.get()).toEqual({ mode: 'desktop', pending: false });
    expect(parseStoredModeState(storage.value)).toEqual({ mode: 'desktop', pending: false });
  });

  test('v0_31_11 a failed send leaves the change pending', async () => {
    const store = createTranscriptionModeStore(fakeStorage());
    await store.ready();
    store.choose('phone');
    store.sent('phone', false);
    expect(store.get()).toEqual({ mode: 'phone', pending: true });
    expect(await store.learn('both', store.epoch())).toBe('phone');
  });

  test('v0_31_11 with nothing pending the desktop mode is adopted and kept', async () => {
    const storage = fakeStorage();
    const store = createTranscriptionModeStore(storage);
    expect(await store.learn('phone', store.epoch())).toBeNull();
    expect(store.get()).toEqual({ mode: 'phone', pending: false });
    expect(parseStoredModeState(storage.value)).toEqual({ mode: 'phone', pending: false });
  });

  test('v0_31_11 a health answer asked for before the change was confirmed does not undo it', async () => {
    const store = createTranscriptionModeStore(fakeStorage());
    await store.ready();
    store.choose('desktop');
    // A probe goes out now; the desktop answers `both`, its value before the PUT lands.
    const askedAt = store.epoch();
    store.sent('desktop', true);
    expect(await store.learn('both', askedAt)).toBeNull();
    expect(store.get()).toEqual({ mode: 'desktop', pending: false });
    // A probe asked after the confirmation is believed.
    expect(await store.learn('both', store.epoch())).toBeNull();
    expect(store.get()).toEqual({ mode: 'both', pending: false });
  });

  test('v0_31_11 a storage write that fails still applies the mode', async () => {
    const store = createTranscriptionModeStore({
      read: () => Promise.resolve(null),
      write: () => Promise.reject(new Error('disk full')),
    });
    await store.ready();
    store.choose('desktop');
    expect(store.get()).toEqual({ mode: 'desktop', pending: true });
  });

  test('v0_31_11 a storage read that fails is the default, not a rejection', async () => {
    const store = createTranscriptionModeStore({
      read: () => Promise.reject(new Error('unreadable')),
      write: () => Promise.resolve(),
    });
    await expect(store.ready()).resolves.toBeUndefined();
    expect(store.get()).toEqual({ mode: 'both', pending: false });
  });

  describe('v0_31_11 a storage read that never settles', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    test('v0_31_11 a capture waits at most a second for the stored mode', async () => {
      const store = createTranscriptionModeStore({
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
      expect(store.get()).toEqual({ mode: 'both', pending: false });
    });

    test('v0_31_11 a stored mode that arrives late does not undo a choice made meanwhile', async () => {
      let deliver: (raw: string | null) => void = () => {};
      const store = createTranscriptionModeStore({
        read: () =>
          new Promise<string | null>((resolve) => {
            deliver = resolve;
          }),
        write: () => Promise.resolve(),
      });
      const waiting = store.ready();
      await jest.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
      await waiting;
      store.choose('phone');
      deliver(serialiseModeState({ mode: 'desktop', pending: false }));
      await jest.advanceTimersByTimeAsync(0);
      expect(store.get()).toEqual({ mode: 'phone', pending: true });
    });

    test('v0_31_11 a stored pending change that arrives late still wins over an adopted desktop mode', async () => {
      let deliver: (raw: string | null) => void = () => {};
      const store = createTranscriptionModeStore({
        read: () =>
          new Promise<string | null>((resolve) => {
            deliver = resolve;
          }),
        write: () => Promise.resolve(),
      });
      const learning = store.learn('phone', store.epoch());
      await jest.advanceTimersByTimeAsync(READY_TIMEOUT_MS);
      await learning;
      expect(store.get()).toEqual({ mode: 'phone', pending: false });
      deliver(serialiseModeState({ mode: 'desktop', pending: true }));
      await jest.advanceTimersByTimeAsync(0);
      expect(store.get()).toEqual({ mode: 'desktop', pending: true });
    });
  });
});
