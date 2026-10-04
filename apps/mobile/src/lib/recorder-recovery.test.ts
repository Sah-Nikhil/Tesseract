import {
  afterOrphan,
  hasOrphan,
  isAlreadyRecordingError,
  MIN_ORPHAN_KEEP_MS,
  nativeSessionOpen,
  orphanDisposition,
  shouldRecoverAfterStartError,
  type OrphanOutcome,
} from './recorder-recovery';
import { ORPHAN_TOASTS } from './toast-messages';

/** An Expo module rejection as JS sees it: an Error carrying the native code. */
function coded(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

const WAV = 'file:/data/user/0/app/files/rec.wav';
const AAC = 'file:/data/user/0/app/files/rec.aac';
const onDisk = (...uris: string[]) => (uri: string) => uris.includes(uri);

describe('v0_31_12 recognising an orphaned native recording', () => {
  test('v0_31_12 ALREADY_RECORDING is recognised by its code', () => {
    expect(isAlreadyRecordingError(coded('ALREADY_RECORDING', 'something else'))).toBe(true);
  });

  test('v0_31_12 the message alone is a fallback for a wrapper that dropped the code', () => {
    expect(isAlreadyRecordingError(new Error('Recording is already in progress'))).toBe(true);
  });

  test('v0_31_12 other start failures are not an orphan', () => {
    expect(isAlreadyRecordingError(coded('AUDIO_FOCUS_ERROR', 'Failed to obtain audio focus'))).toBe(false);
    expect(isAlreadyRecordingError(coded('NOT_RECORDING', 'Recording is not active'))).toBe(false);
    expect(isAlreadyRecordingError(new Error('Failed to start recording'))).toBe(false);
    expect(isAlreadyRecordingError('ALREADY_RECORDING')).toBe(false);
    expect(isAlreadyRecordingError(null)).toBe(false);
  });

  test('v0_31_12 a paused native recording is open too', () => {
    expect(nativeSessionOpen({ isRecording: true, isPaused: false })).toBe(true);
    expect(nativeSessionOpen({ isRecording: false, isPaused: true })).toBe(true);
    expect(nativeSessionOpen({ isRecording: false, isPaused: false })).toBe(false);
    expect(nativeSessionOpen(null)).toBe(false);
    // Only a real `true` counts: an unreadable status must not stop anything.
    expect(nativeSessionOpen({ isRecording: 'true', isPaused: 1 })).toBe(false);
  });

  test('v0_31_12 an open recording is an orphan only when the hook has none of its own', () => {
    expect(hasOrphan({ isRecording: true }, false)).toBe(true);
    expect(hasOrphan({ isPaused: true }, false)).toBe(true);
    expect(hasOrphan({ isRecording: true }, true)).toBe(false);
    expect(hasOrphan({ isRecording: false, isPaused: false }, false)).toBe(false);
  });

  test('v0_31_12 a tap recovers from ALREADY_RECORDING at most once', () => {
    const e = coded('ALREADY_RECORDING', 'Recording is already in progress');
    expect(shouldRecoverAfterStartError(e, false)).toBe(true);
    expect(shouldRecoverAfterStartError(e, true)).toBe(false);
    expect(shouldRecoverAfterStartError(coded('START_FAILED', 'x'), false)).toBe(false);
  });
});

describe('v0_31_12 what a stopped orphan becomes', () => {
  test('v0_31_12 an orphan with both files is kept, with the stop result duration', () => {
    const rec = { fileUri: WAV, durationMs: 42_000, compression: { compressedFileUri: AAC } };
    expect(orphanDisposition(rec, onDisk(WAV, AAC))).toEqual({
      keep: true,
      wavUri: WAV,
      compressedUri: AAC,
      durationMs: 42_000,
    });
  });

  test('v0_31_12 a missing compressed copy still keeps the memo, on its WAV', () => {
    const rec = { fileUri: WAV, durationMs: 5_000, compression: { compressedFileUri: AAC } };
    expect(orphanDisposition(rec, onDisk(WAV))).toEqual({
      keep: true,
      wavUri: WAV,
      compressedUri: null,
      durationMs: 5_000,
    });
  });

  test('v0_31_12 an orphan shorter than the minimum is discarded, its files listed', () => {
    const rec = { fileUri: WAV, durationMs: MIN_ORPHAN_KEEP_MS - 1, compression: { compressedFileUri: AAC } };
    expect(orphanDisposition(rec, onDisk(WAV, AAC))).toEqual({ keep: false, leftovers: [WAV, AAC] });
    expect(orphanDisposition({ ...rec, durationMs: MIN_ORPHAN_KEEP_MS }, onDisk(WAV, AAC)).keep).toBe(true);
  });

  test('v0_31_12 an orphan whose WAV is gone is not a memo', () => {
    const rec = { fileUri: WAV, durationMs: 60_000, compression: { compressedFileUri: AAC } };
    expect(orphanDisposition(rec, onDisk(AAC))).toEqual({ keep: false, leftovers: [AAC] });
    expect(orphanDisposition({ fileUri: '', durationMs: 60_000 }, onDisk(WAV))).toEqual({
      keep: false,
      leftovers: [],
    });
  });

  test('v0_31_12 no stop result, or no duration, keeps nothing', () => {
    expect(orphanDisposition(null, onDisk(WAV))).toEqual({ keep: false, leftovers: [] });
    expect(orphanDisposition({ fileUri: WAV, durationMs: null }, onDisk(WAV))).toEqual({
      keep: false,
      leftovers: [WAV],
    });
    expect(orphanDisposition({ fileUri: WAV, durationMs: Number.NaN }, onDisk(WAV)).keep).toBe(false);
  });
});

describe('v0_31_12 what follows a recovery', () => {
  test('v0_31_12 after a tap the new recording starts, and a saved orphan is announced', () => {
    expect(afterOrphan('tap', 'saved')).toEqual({ startNew: true, toast: ORPHAN_TOASTS.saved });
    expect(afterOrphan('tap', 'discarded')).toEqual({ startNew: true, toast: null });
  });

  test('v0_31_12 finding the orphan on mount records nothing new', () => {
    expect(afterOrphan('mount', 'saved')).toEqual({ startNew: false, toast: ORPHAN_TOASTS.saved });
    expect(afterOrphan('mount', 'discarded')).toEqual({ startNew: false, toast: null });
  });

  test('v0_31_12 a failed save or a recorder that will not stop starts nothing', () => {
    const outcomes: OrphanOutcome[] = ['failed', 'still-open'];
    for (const trigger of ['tap', 'mount'] as const) {
      for (const outcome of outcomes) {
        expect({ trigger, outcome, startNew: afterOrphan(trigger, outcome).startNew }).toEqual({
          trigger,
          outcome,
          startNew: false,
        });
      }
      expect(afterOrphan(trigger, 'still-open').toast).toBe(ORPHAN_TOASTS.stuck);
      expect(afterOrphan(trigger, 'failed').toast).toBeNull();
    }
  });
});
