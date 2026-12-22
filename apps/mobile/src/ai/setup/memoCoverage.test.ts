import { PARAKEET_TDT_V3_Q8_0_WRN, WHISPER_TURBO } from '@tesseract/shared';

import { speechIdsCovering } from './artifacts';
import {
  coverageIncludes,
  memoSpeechAction,
  parseAddLanguagesParam,
  uncoveredMemoPrompt,
  uncoveredMemoReason,
  withLanguagesAdded,
} from './memoCoverage';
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
    expect(memoSpeechAction({ ...base, covered: true })).toEqual({ kind: 'run' });
  });

  it('v0_37_2 waits, saying why, and is never handed to the desktop (Both is retired)', () => {
    expect(memoSpeechAction(base)).toEqual({ kind: 'wait', reason: 'No model for Hindi on this phone.' });
  });

  it('waits for a covering download, or for any model at all', () => {
    expect(memoSpeechAction({ ...base, coveringQueued: true })).toEqual({
      kind: 'wait',
      reason: 'No model for Hindi on this phone. One is downloading.',
    });
    expect(memoSpeechAction({ ...base, anyInstalled: false })).toEqual({ kind: 'wait', reason: 'No transcription model on this phone yet.' });
  });

  it('names every uncovered language', () => {
    expect(uncoveredMemoReason(['en', 'hi'])).toBe('No model for English and Hindi on this phone.');
  });
});

describe('v0_37_2 an uncovered memo is not a dead end (fix round, review S2)', () => {
  it('v0_37_2 says why and offers to add the missing language in AI setup', () => {
    expect(uncoveredMemoPrompt(['hi'], ['en'])).toEqual({
      reason: 'No model for Hindi on this phone.',
      actionLabel: 'Add Hindi in AI setup',
      addLanguages: ['hi'],
    });
    // Only the languages setup lacks are added, in setup's order.
    expect(uncoveredMemoPrompt(['en', 'hi'], ['en']).addLanguages).toEqual(['hi']);
    expect(uncoveredMemoPrompt(['en', 'hi'], ['en']).reason).toBe('No model for English and Hindi on this phone.');
  });

  it('v0_37_2 already chosen in setup (no model fits yet): opens setup without adding anything', () => {
    expect(uncoveredMemoPrompt(['hi'], ['en', 'hi'])).toEqual({
      reason: 'No model for Hindi on this phone.',
      actionLabel: 'Open AI setup',
      addLanguages: [],
    });
  });

  it('v0_37_2 the setup screen reads the parameter strictly and pre-selects without dropping a choice', () => {
    expect(parseAddLanguagesParam('hi')).toEqual(['hi']);
    expect(parseAddLanguagesParam('hi,en')).toEqual(['en', 'hi']);
    expect(parseAddLanguagesParam(['hi', 'en,hi'])).toEqual(['en', 'hi']);
    for (const bad of [undefined, '', 'xx', 'HI', 'hi;en']) expect(parseAddLanguagesParam(bad)).toEqual([]);
    expect(withLanguagesAdded(['en'], ['hi'])).toEqual(['en', 'hi']);
    expect(withLanguagesAdded(['hi'], ['hi'])).toEqual(['hi']);
    expect(withLanguagesAdded(['en'], [])).toEqual(['en']);
  });

  it('v0_37_2 once a model covering the added language is installed, the memo runs as usual', () => {
    const memo = ['hi'];
    const prompt = uncoveredMemoPrompt(memo, ['en']);
    const setupLanguages = withLanguagesAdded(['en'], prompt.addLanguages);
    expect(setupLanguages).toEqual(['en', 'hi']);
    // Setup then installs a model covering ['en', 'hi'] (its resolver languages list).
    const installed: string[][] = [['en'], ['en', 'hi']];
    expect(coverageIncludes(installed, memo)).toBe(true);
    expect(memoSpeechAction({ languages: memo, covered: coverageIncludes(installed, memo), anyInstalled: true, coveringQueued: false })).toEqual({ kind: 'run' });
  });
});
