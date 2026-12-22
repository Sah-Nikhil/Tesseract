import { PARAKEET_TDT_V3_Q8_0_WRN, WHISPER_TURBO } from '@tesseract/shared';

import { speechIdsCovering } from './artifacts';
import { coverageIncludes, memoSpeechAction, uncoveredMemoReason } from './memoCoverage';
import {
  INITIAL_SETUP_STATE,
  resolvableSpeechIds,
  resolveSpeech,
  speechLoadFailed,
  speechLoadSucceeded,
  type SetupState,
} from './setupState';

const PARAKEET = PARAKEET_TDT_V3_Q8_0_WRN.id;
const TURBO = WHISPER_TURBO.id;
const SESSION = 's1';

/** The phone's slots as setup leaves them. */
function slots(speech: Partial<SetupState['speech']>): SetupState {
  return { ...INITIAL_SETUP_STATE, speech: { ...INITIAL_SETUP_STATE.speech, ...speech } };
}

/** What a memo in `languages` loads: the resolver's own rule, narrowed to covering models. */
function loads(state: SetupState, installed: string[], languages: string[]) {
  return resolveSpeech(state, speechIdsCovering(installed, languages), SESSION);
}

describe('v0_37 a memo is only transcribed by a model covering its capture languages', () => {
  it('Parakeet on trial takes English memos; a queued Hindi memo goes to the active Whisper instead', () => {
    const state = slots({ activeId: TURBO, candidateId: PARAKEET });
    expect(loads(state, [TURBO, PARAKEET], ['en'])).toEqual({ id: PARAKEET, trial: true });
    expect(loads(state, [TURBO, PARAKEET], ['hi'])).toEqual({ id: TURBO, trial: false });
    expect(loads(state, [TURBO, PARAKEET], ['en', 'hi'])).toEqual({ id: TURBO, trial: false });
  });

  it('after Parakeet is promoted (English → Hindi switch with memos queued), Hindi memos use the previous Whisper', () => {
    const promoted = speechLoadSucceeded(slots({ activeId: TURBO, candidateId: PARAKEET }), PARAKEET);
    expect(promoted.speech.activeId).toBe(PARAKEET);
    expect(loads(promoted, [TURBO, PARAKEET], ['hi'])).toEqual({ id: TURBO, trial: false });
    // Whisper deleted: nothing covers Hindi, so nothing loads — never Parakeet.
    expect(loads(promoted, [PARAKEET], ['hi'])).toBeNull();
  });

  it('a failed trial falls back only to a model covering the memo', () => {
    const failed = speechLoadFailed(slots({ activeId: PARAKEET, candidateId: TURBO }), TURBO);
    // The trial (Whisper) failed; the active model is Parakeet, which lacks Hindi.
    expect(loads(failed, [TURBO, PARAKEET], ['hi'])).toBeNull();
    expect(loads(failed, [TURBO, PARAKEET], ['en'])).toEqual({ id: PARAKEET, trial: false });
  });

  it('the bubble’s coverage lists every resolvable model', () => {
    const state = slots({ activeId: PARAKEET, previousId: TURBO });
    const coverage = resolvableSpeechIds(state, [TURBO, PARAKEET], SESSION).map((id) =>
      id === PARAKEET ? PARAKEET_TDT_V3_Q8_0_WRN.languages : WHISPER_TURBO.languages,
    );
    expect(coverageIncludes(coverage, ['hi'])).toBe(true);
    expect(coverageIncludes(coverage.slice(0, 1), ['hi'])).toBe(false);
    expect(coverageIncludes([], ['en'])).toBe(false);
  });
});

describe('v0_37 a memo no installed model covers', () => {
  const base = { languages: ['hi'], covered: false, anyInstalled: true, coveringQueued: false } as const;

  it('runs when covered', () => {
    expect(memoSpeechAction({ ...base, covered: true, modeAtCapture: 'phone' })).toEqual({ kind: 'run' });
  });

  it('Phone mode waits, saying why; Both mode goes to the desktop', () => {
    const phone = memoSpeechAction({ ...base, modeAtCapture: 'phone' });
    expect(phone).toEqual({ kind: 'wait', reason: 'No model on this phone transcribes Hindi.' });
    const both = memoSpeechAction({ ...base, modeAtCapture: 'both' });
    expect(both.kind).toBe('desktop');
    expect(both.kind !== 'run' && both.reason).toContain('The desktop transcribes it.');
  });

  it('waits for a covering download, or for any model at all, whatever the mode', () => {
    expect(memoSpeechAction({ ...base, coveringQueued: true, modeAtCapture: 'both' }).kind).toBe('wait');
    expect(memoSpeechAction({ ...base, anyInstalled: false, modeAtCapture: 'both' }).kind).toBe('wait');
  });

  it('names every uncovered language', () => {
    expect(uncoveredMemoReason(['en', 'hi'])).toBe('No model on this phone transcribes English and Hindi.');
  });
});
