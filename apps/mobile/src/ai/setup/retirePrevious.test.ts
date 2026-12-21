import { WHISPER_SMALL_Q5_1, WHISPER_TURBO } from '@tesseract/shared';

import {
  applySelection,
  INITIAL_SETUP_STATE,
  parseSetupState,
  previousRetired,
  previousRetireDecision,
  queueArtifact,
  resolveSpeech,
  retireAction,
  retireCancelled,
  retirePreviousStarted,
  serialiseSetupState,
  speechLoadFailed,
  speechLoadSucceeded,
  speechTranscribed,
  type SetupState,
} from './setupState';

// v0.37 (the user's decision of 2026-12-10): the previous speech model's file is deleted once the
// new active model passed its trial load and transcribed one memo whose transcript was saved;
// deferred while a queued memo needs a language only the previous model covers.

const TURBO = WHISPER_TURBO.id; // en, hi, …
const SMALL = WHISPER_SMALL_Q5_1.id; // en, hi, …
const PARAKEET = 'wrn-parakeet-tdt-0.6b-v3-q8_0'; // en, es, fr, de, pt, it — no Hindi

const fileOf = { size: 1, mtime: 1, verifiedAt: 1 };

/** TURBO active and proven; `next` installed and on trial. */
function onTrial(next: string, prevActive = TURBO): SetupState {
  return {
    ...INITIAL_SETUP_STATE,
    onboarding: 'done',
    selection: { speechId: next, titles: false, appliedAt: 1, mode: 'phone' },
    verified: { [prevActive]: fileOf, [next]: fileOf },
    speech: { ...INITIAL_SETUP_STATE.speech, activeId: prevActive, candidateId: next, activeProven: true },
  };
}

/** `next` promoted by a successful trial load; TURBO is the previous model. */
function promoted(next: string = SMALL): SetupState {
  return speechLoadSucceeded(onTrial(next), next);
}

const restart = (s: SetupState): SetupState => parseSetupState(serialiseSetupState(s));

describe('v0_37 deleting the previous speech model', () => {
  test('v0_37 a promotion keeps the previous model until the new one has transcribed a memo', () => {
    const s = promoted();
    expect(s.speech).toMatchObject({ activeId: SMALL, previousId: TURBO, activeProven: false });
    expect(previousRetireDecision(s, [])).toEqual({ kind: 'keep' });
  });

  test('v0_37 the first saved transcript of the new active model retires the previous one', () => {
    const s = speechTranscribed(promoted(), SMALL);
    expect(s.speech.activeProven).toBe(true);
    expect(previousRetireDecision(s, [['en']])).toEqual({ kind: 'retire', id: TURBO });
  });

  test('v0_37 a transcript by another model proves nothing', () => {
    const s = promoted();
    expect(speechTranscribed(s, TURBO)).toBe(s);
    expect(previousRetireDecision(speechTranscribed(s, TURBO), [])).toEqual({ kind: 'keep' });
  });

  test('v0_37 the intent leaves the previous slot, so no memo resolves the model being deleted', () => {
    const s = retirePreviousStarted(speechTranscribed(promoted(), SMALL), TURBO);
    expect(s.speech).toMatchObject({ previousId: null, retiring: TURBO });
    // SMALL gone too (say its file failed a hash): nothing falls back to TURBO any more.
    expect(resolveSpeech(s, [TURBO])).toBeNull();
    expect(retireAction(s)).toEqual({ kind: 'delete', id: TURBO });
    const done = previousRetired(s, TURBO);
    expect(done.speech.retiring).toBeNull();
    expect(done.verified[TURBO]).toBeUndefined();
    expect(done.verified[SMALL]).toBeDefined();
    expect(retireAction(done)).toEqual({ kind: 'none' });
    expect(previousRetireDecision(done, [])).toEqual({ kind: 'keep' });
  });

  test('v0_37 a crash between the intent and the delete finishes the delete after a restart', () => {
    const intent = retirePreviousStarted(speechTranscribed(promoted(), SMALL), TURBO);
    const relaunched = restart(intent);
    expect(relaunched.speech).toMatchObject({ retiring: TURBO, previousId: null, activeId: SMALL, activeProven: true });
    expect(retireAction(relaunched)).toEqual({ kind: 'delete', id: TURBO });
    // A crash after the file went but before the record was written: the same action again,
    // and deleting a missing file is a no-op, so it is idempotent.
    const again = restart(relaunched);
    expect(retireAction(again)).toEqual({ kind: 'delete', id: TURBO });
    const done = restart(previousRetired(again, TURBO));
    expect(retireAction(done)).toEqual({ kind: 'none' });
    expect(previousRetired(done, TURBO)).toBe(done);
  });

  test('v0_37 a recorded intent is dropped, not carried out, once the model is wanted again', () => {
    const intent = retirePreviousStarted(speechTranscribed(promoted(), SMALL), TURBO);
    // The user chose TURBO again before the delete ran: it is installed, so it goes on trial.
    const chosen = applySelection(intent, {
      preference: 'balanced',
      speechId: TURBO,
      titles: false,
      artifactIds: [TURBO],
      installedIds: [SMALL, TURBO],
      now: 2,
    });
    expect(chosen.speech.candidateId).toBe(TURBO);
    // v0.37 (review of 2026-12-10, S3): the choice itself calls the deletion off, in one update.
    expect(chosen.speech.retiring).toBeNull();
    expect(retireAction(chosen)).toEqual({ kind: 'none' });
    // Wanted by other means (an intent read back beside a selection naming it): cancelled.
    const named: SetupState = { ...intent, selection: { speechId: TURBO, titles: false, appliedAt: 2, mode: 'phone' } };
    expect(retireAction(named)).toEqual({ kind: 'cancel', id: TURBO });
    expect(retireCancelled(named, TURBO).speech.retiring).toBeNull();
    // A queued download of the same file (a partial would be deleted under its transfer).
    const queued = queueArtifact(intent, TURBO);
    expect(retireAction(queued)).toEqual({ kind: 'cancel', id: TURBO });
  });

  test('v0_37 never deletes the active, the candidate, or a file the selection or a download wants', () => {
    const proven = speechTranscribed(promoted(), SMALL);
    // The previous model is also the model on trial (chosen again).
    const asCandidate: SetupState = { ...proven, speech: { ...proven.speech, candidateId: TURBO } };
    expect(previousRetireDecision(asCandidate, [])).toEqual({ kind: 'keep' });
    // The previous model is the active one (a record that names it in both slots).
    const asActive: SetupState = { ...proven, speech: { ...proven.speech, previousId: SMALL } };
    expect(previousRetireDecision(asActive, [])).toEqual({ kind: 'keep' });
    // The current selection names it (its re-download is about to be promoted).
    const selected: SetupState = { ...proven, selection: { ...(proven.selection ?? { titles: false, appliedAt: 1, mode: null }), speechId: TURBO } };
    expect(previousRetireDecision(selected, [])).toEqual({ kind: 'keep' });
    // A job for the same artifact is queued.
    expect(previousRetireDecision(queueArtifact(proven, TURBO), [])).toEqual({ kind: 'keep' });
    // And the delete itself refuses the active model even if an intent names it.
    const bogus: SetupState = { ...proven, speech: { ...proven.speech, retiring: SMALL } };
    expect(retireAction(bogus)).toEqual({ kind: 'cancel', id: SMALL });
  });

  test('v0_37 a queued memo in a language only the previous model covers defers the delete', () => {
    const s = speechTranscribed(promoted(PARAKEET), PARAKEET);
    expect(s.speech).toMatchObject({ activeId: PARAKEET, previousId: TURBO, activeProven: true });
    // A Hindi memo: Parakeet has no Hindi, Whisper Turbo has.
    expect(previousRetireDecision(s, [['hi'], ['en']])).toEqual({ kind: 'defer', memos: 1 });
    expect(previousRetireDecision(s, [['en', 'hi'], ['hi']])).toEqual({ kind: 'defer', memos: 2 });
    // Memos Parakeet covers do not hold it, nor a language neither model lists.
    expect(previousRetireDecision(s, [['en'], ['es'], ['xx']])).toEqual({ kind: 'retire', id: TURBO });
    // Once the Hindi memo has left the queue the delete goes ahead.
    expect(previousRetireDecision(s, [])).toEqual({ kind: 'retire', id: TURBO });
  });

  test('v0_37 a failed trial keeps the old model active and deletes nothing', () => {
    const failed = speechLoadFailed(onTrial(SMALL), SMALL);
    expect(failed.speech).toMatchObject({ activeId: TURBO, candidateId: null, previousId: null, failedIds: [SMALL] });
    // The fallback (TURBO) transcribes the memo: nothing to retire, TURBO is never a target.
    const after = speechTranscribed(failed, TURBO);
    expect(previousRetireDecision(after, [])).toEqual({ kind: 'keep' });
    expect(retireAction(after)).toEqual({ kind: 'none' });
    // A failed trial with an older previous model still on disk: the active model has not
    // changed, so that fallback stays until the active model proves itself again.
    const withPrev: SetupState = {
      ...onTrial(SMALL),
      speech: { ...onTrial(SMALL).speech, previousId: PARAKEET, activeProven: false },
    };
    expect(previousRetireDecision(speechLoadFailed(withPrev, SMALL), [])).toEqual({ kind: 'keep' });
  });

  test('v0_37 no previous model is a no-op', () => {
    const s = speechTranscribed(
      { ...INITIAL_SETUP_STATE, speech: { ...INITIAL_SETUP_STATE.speech, activeId: TURBO } },
      TURBO,
    );
    expect(s.speech.activeProven).toBe(true);
    expect(previousRetireDecision(s, [['hi']])).toEqual({ kind: 'keep' });
    expect(retireAction(s)).toEqual({ kind: 'none' });
    expect(previousRetireDecision(INITIAL_SETUP_STATE, [])).toEqual({ kind: 'keep' });
  });

  test('v0_37 an older record reads as not proven and with no intent', () => {
    const raw = JSON.stringify({
      version: 1,
      speech: { activeId: SMALL, candidateId: null, previousId: TURBO, failedIds: [] },
    });
    const s = parseSetupState(raw);
    expect(s.speech).toMatchObject({ activeId: SMALL, previousId: TURBO, activeProven: false, retiring: null });
    expect(previousRetireDecision(s, [])).toEqual({ kind: 'keep' });
    expect(previousRetireDecision(speechTranscribed(s, SMALL), [])).toEqual({ kind: 'retire', id: TURBO });
  });
});
