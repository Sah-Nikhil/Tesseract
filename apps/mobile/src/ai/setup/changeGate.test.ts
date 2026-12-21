import { NEMOTRON_35_STREAMING_Q8_0_TC, PARAKEET_TDT_V3_Q8_0_WRN, SPEECH_CANDIDATES } from '@tesseract/shared';

import { MAX_AUTO_RETRIES, stageAfterFailure } from '../pipelineStage';
import { createModelGate } from '../stepAbort';
import {
  countsTowardSpeechQueue,
  MODEL_CHANGE_DOWNLOAD_NOTE,
  MODEL_CHANGE_WAIT_NOTE,
  modelChangeNote,
  speechChangeGate,
  speechQueueCount,
  type SpeechCoverageNow,
  type SpeechQueueRow,
} from './changeGate';
import { coverageIncludes, memoSpeechAction } from './memoCoverage';
import { INITIAL_SETUP_STATE, resolveSpeech, type SetupState } from './setupState';

/** English is covered by an installed model; Hindi is not, and nothing covering it is queued. */
const COVERAGE: SpeechCoverageNow = {
  covered: (langs) => langs.every((l) => l === 'en'),
  anyInstalled: true,
  coveringQueued: () => false,
};

function row(over: Partial<SpeechQueueRow> = {}): SpeechQueueRow {
  return { stage: 'transcribe', transcriptBy: null, speechLanguages: ['en'], modeAtCapture: 'phone', ...over };
}

describe('v0_37 model-change gate: what counts as the transcription queue', () => {
  it.each<[string, Partial<SpeechQueueRow>]>([
    ['waiting for the transcribe step', { stage: 'transcribe' }],
    ['a shared memo waiting to decode', { stage: 'decode' }],
    ['waiting to auto-retry after one failure', { stage: 'transcribe:1' }],
    ['waiting to auto-retry after two failures', { stage: 'transcribe:2' }],
    ['a Both-mode memo the phone model covers', { modeAtCapture: 'both' }],
    ['a draft transcript still queued (mobile_draft)', { transcriptBy: 'mobile_draft' }],
    ['an Incomplete memo the user chose to transcribe again', { stage: 'transcribe', transcriptBy: 'mobile_partial' }],
  ])('counted: %s', (_label, over) => {
    expect(countsTowardSpeechQueue(row(over), COVERAGE)).toBe(true);
  });

  it.each<[string, Partial<SpeechQueueRow>]>([
    ['no step', { stage: null }],
    ['the drafting step (mold)', { stage: 'mold' }],
    ['a drafting step waiting to retry', { stage: 'mold:1' }],
    ['Incomplete, awaiting the user (mobile_partial, transcribe:failed)', { stage: 'transcribe:failed', transcriptBy: 'mobile_partial' }],
    ['failed for good: retries exhausted or a permanent error', { stage: 'transcribe:failed' }],
    ['a decode that failed for good', { stage: 'decode:failed' }],
    ['already transcribed by the desktop (ended on the next pass)', { transcriptBy: 'desktop' }],
    ['no installed model covers its languages (Phone mode: waits for a model)', { speechLanguages: ['hi'] }],
    ['no installed model covers its languages (Both mode: handed to the desktop)', { speechLanguages: ['hi'], modeAtCapture: 'both' }],
  ])('not counted: %s', (_label, over) => {
    expect(countsTowardSpeechQueue(row(over), COVERAGE)).toBe(false);
  });

  it('not counted: any memo while no speech model is installed (a first setup is never blocked)', () => {
    const none: SpeechCoverageNow = { covered: () => false, anyInstalled: false, coveringQueued: () => false };
    expect(countsTowardSpeechQueue(row(), none)).toBe(false);
  });

  it('not counted: an uncovered memo waiting for a covering download', () => {
    const queued: SpeechCoverageNow = { ...COVERAGE, coveringQueued: (langs) => langs.includes('hi') };
    expect(countsTowardSpeechQueue(row({ speechLanguages: ['hi'] }), queued)).toBe(false);
  });

  it('counts only the counted rows', () => {
    const rows = [row(), row({ stage: 'transcribe:2' }), row({ stage: 'transcribe:failed' }), row({ stage: 'mold' })];
    expect(speechQueueCount(rows, COVERAGE)).toBe(2);
    expect(speechQueueCount([], COVERAGE)).toBe(0);
  });

  it('bounded: every counted stage leaves the count within MAX_AUTO_RETRIES failed attempts', () => {
    for (const start of ['decode', 'transcribe', 'transcribe:1', 'transcribe:2']) {
      let stage = start;
      let failures = 0;
      while (countsTowardSpeechQueue(row({ stage }), COVERAGE)) {
        stage = stageAfterFailure(stage, false).stage;
        failures += 1;
        expect(failures).toBeLessThanOrEqual(MAX_AUTO_RETRIES);
      }
      // A terminal error leaves at once.
      expect(countsTowardSpeechQueue(row({ stage: stageAfterFailure(start, true).stage }), COVERAGE)).toBe(false);
    }
  });
});

describe('v0_37 model-change gate: locked while memos transcribe', () => {
  it('open with an empty queue', () => {
    expect(speechChangeGate(0)).toEqual({ locked: false, message: null });
  });

  it('locked with one memo, singular text', () => {
    expect(speechChangeGate(1)).toEqual({
      locked: true,
      message: '1 memo still transcribing — you can change this when it’s done',
    });
  });

  it('locked with several memos, plural text with the live count', () => {
    expect(speechChangeGate(3).message).toBe('3 memos still transcribing — you can change this when they’re done');
    expect(speechChangeGate(2).locked).toBe(true);
  });

  it('a first setup (no selection yet) is never gated', () => {
    expect(speechChangeGate(4, false)).toEqual({ locked: false, message: null });
  });
});

describe('v0_37 model-change gate: the download-period note', () => {
  // Real catalog entries (review 2026-12-10, S1): Parakeet TDT v3 is English Fast's pick and
  // covers no Hindi; Nemotron 3.5 is the English + Hindi pick.
  const PARAKEET = PARAKEET_TDT_V3_Q8_0_WRN;
  const NEMOTRON = NEMOTRON_35_STREAMING_Q8_0_TC;
  const languagesOf = (id: string) => SPEECH_CANDIDATES.find((c) => c.id === id)?.languages ?? null;
  const parakeetInUse = { inUseSpeechId: PARAKEET.id, speechCoverage: [PARAKEET.languages], languagesOf };
  const downloadingNemotron = [{ artifactId: NEMOTRON.artifact.id, role: 'speech' }];

  it('"use the current one" when the model in use covers the chosen languages', () => {
    expect(PARAKEET.languages).toContain('en');
    expect(
      modelChangeNote({ ...parakeetInUse, jobs: downloadingNemotron, languages: ['en'] }),
    ).toBe(MODEL_CHANGE_DOWNLOAD_NOTE);
    expect(MODEL_CHANGE_DOWNLOAD_NOTE).toBe('New model downloading — memos recorded now use the current one');
  });

  it('"wait for it" when a language was added that the model in use lacks, naming it', () => {
    expect(PARAKEET.languages).not.toContain('hi');
    expect(NEMOTRON.languages).toEqual(expect.arrayContaining(['en', 'hi']));
    const note = modelChangeNote({ ...parakeetInUse, jobs: downloadingNemotron, languages: ['en', 'hi'] });
    expect(note).toBe('New model downloading — memos recorded now wait for it (the current model has no Hindi)');
    expect(note?.startsWith(MODEL_CHANGE_WAIT_NOTE)).toBe(true);
    // The queue agrees: a memo recorded now waits in both modes (the coverage rule is unchanged).
    for (const modeAtCapture of ['phone', 'both'] as const) {
      expect(
        memoSpeechAction({
          languages: ['en', 'hi'],
          covered: coverageIncludes(parakeetInUse.speechCoverage, ['en', 'hi']),
          anyInstalled: true,
          coveringQueued: true,
          modeAtCapture,
        }).kind,
      ).toBe('wait');
    }
  });

  it('"use the current one" when another installed model (the previous one) covers them', () => {
    expect(
      modelChangeNote({
        ...parakeetInUse,
        speechCoverage: [PARAKEET.languages, NEMOTRON.languages],
        jobs: [{ artifactId: 'tc-sravaani-1.0-q8_0', role: 'speech' }],
        languages: ['en', 'hi'],
      }),
    ).toBe(MODEL_CHANGE_DOWNLOAD_NOTE);
  });

  it('hidden with no download, a titles-only download, no model in use, or a download that does not cover', () => {
    const base = { ...parakeetInUse, languages: ['en'] };
    expect(modelChangeNote({ ...base, jobs: [] })).toBeNull();
    expect(modelChangeNote({ ...base, jobs: [{ artifactId: 'qwen', role: 'titles' }] })).toBeNull();
    expect(modelChangeNote({ ...base, jobs: downloadingNemotron, inUseSpeechId: null, speechCoverage: [] })).toBeNull();
    expect(modelChangeNote({ ...base, jobs: [{ artifactId: PARAKEET.id, role: 'speech' }] })).toBeNull();
    expect(
      modelChangeNote({ ...parakeetInUse, jobs: [{ artifactId: 'unknown', role: 'speech' }], languages: ['en', 'hi'] }),
    ).toBeNull();
  });
});

describe('v0_37 model-change gate: the new model takes over after the memo in progress', () => {
  it('a model verified mid-memo is resolved only by the next memo, after the gate releases', async () => {
    let state: SetupState = { ...INITIAL_SETUP_STATE, speech: { ...INITIAL_SETUP_STATE.speech, activeId: 'old' } };
    let installed = ['old'];
    const gate = createModelGate();
    const order: string[] = [];
    let finishFirst: () => void = () => {};
    const firstHolds = new Promise<void>((r) => {
      finishFirst = r;
    });

    // The pipeline resolves the model inside `modelGate.run` (`transcribeAudio`).
    const first = gate.run(async () => {
      const used = resolveSpeech(state, installed)?.id;
      order.push(`first loads ${used}`);
      await firstHolds;
      order.push('first released');
      return used;
    });
    await Promise.resolve();

    // The download and its verification land while the first memo runs: a trial candidate.
    installed = ['old', 'new'];
    state = { ...state, speech: { ...state.speech, candidateId: 'new' } };
    const second = gate.run(() => {
      const used = resolveSpeech(state, installed)?.id;
      order.push(`second loads ${used}`);
      return Promise.resolve(used);
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['first loads old']); // nothing unloaded or loaded beside it

    finishFirst();
    expect(await first).toBe('old');
    expect(await second).toBe('new');
    expect(order).toEqual(['first loads old', 'first released', 'second loads new']);
  });
});
