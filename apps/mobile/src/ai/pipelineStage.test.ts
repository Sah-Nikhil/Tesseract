import {
  MAX_AUTO_RETRIES,
  missingModelLabel,
  needsWhisper,
  nextRetryDelayMs,
  nextStageOnFailure,
  parseStage,
  queueNotificationText,
  stageLabel,
} from './pipelineStage';

describe('v0_31 decode', () => {
  it('v0_31 is a transcription step everywhere the user can see it', () => {
    // A shared voice note decodes before Whisper runs. Showing "Drafting" or "Tap to
    // download the drafting model" for it would be the v0.30.3 mislabel again.
    expect(needsWhisper('decode')).toBe(true);
    expect(stageLabel('decode')).toBe('Transcription');
    expect(missingModelLabel('decode')).toBe('Tap to set up transcription');
    expect(queueNotificationText('decode', 1)).toBe('Transcribing a voice memo');
    expect(needsWhisper('mold')).toBe(false);
  });

  it('v0_31 fails and retries like any other step', () => {
    expect(parseStage('decode:1')).toEqual({ step: 'decode', attempts: 1, failed: false });
    expect(nextStageOnFailure('decode')).toBe('decode:1');
    expect(nextStageOnFailure(`decode:${MAX_AUTO_RETRIES - 1}`)).toBe('decode:failed');
  });
});

describe('v0_12 parseStage', () => {
  it('parses a bare step with zero attempts', () => {
    expect(parseStage('transcribe')).toEqual({ step: 'transcribe', attempts: 0, failed: false });
  });

  it('parses an attempt-suffixed step', () => {
    expect(parseStage('mold:2')).toEqual({ step: 'mold', attempts: 2, failed: false });
  });

  it('parses the terminal :failed marker as exhausted', () => {
    expect(parseStage('transcribe:failed')).toEqual({
      step: 'transcribe',
      attempts: MAX_AUTO_RETRIES,
      failed: true,
    });
  });
});

describe('v0_12 nextStageOnFailure', () => {
  it('bumps the attempt counter on the first failure', () => {
    expect(nextStageOnFailure('transcribe')).toBe('transcribe:1');
  });

  it('keeps bumping under the cap', () => {
    expect(nextStageOnFailure('transcribe:1')).toBe('transcribe:2');
  });

  it('flips to :failed once the cap is reached', () => {
    expect(nextStageOnFailure('transcribe:2')).toBe('transcribe:failed');
  });

  it('preserves the step name through the whole sequence', () => {
    expect(nextStageOnFailure('mold')).toBe('mold:1');
    expect(nextStageOnFailure('mold:1')).toBe('mold:2');
    expect(nextStageOnFailure('mold:2')).toBe('mold:failed');
  });
});

describe('v0_26 nextRetryDelayMs', () => {
  it('v0_26 spends more than a second on the three auto-attempts', () => {
    // The actual claim of exit criterion 4, stated as arithmetic: whatever the
    // schedule is, the two waits it inserts have to add up to something a person
    // would notice, or the retry budget is gone before they can look at the phone.
    const total = nextRetryDelayMs(1) + nextRetryDelayMs(2);
    expect(total).toBeGreaterThan(60_000);
  });

  it('v0_26 backs off 30s then 2min, keyed on the attempt the failure produced', () => {
    expect(nextRetryDelayMs(1)).toBe(30_000);
    expect(nextRetryDelayMs(2)).toBe(120_000);
  });

  it('v0_26 returns 0 once the attempt count is terminal — there is nothing to wait for', () => {
    // `nextStageOnFailure` writes ':failed' at MAX_AUTO_RETRIES, and a failed row
    // leaves the automatic queue entirely. A non-zero delay here would park a
    // `pipeline_next_at` in the future on a row nothing will ever re-read.
    expect(nextRetryDelayMs(MAX_AUTO_RETRIES)).toBe(0);
    expect(nextRetryDelayMs(MAX_AUTO_RETRIES + 5)).toBe(0);
  });

  it('v0_26 returns 0 for a non-failure, so a success path can call it blindly', () => {
    expect(nextRetryDelayMs(0)).toBe(0);
    expect(nextRetryDelayMs(-1)).toBe(0);
  });

  it('v0_26 never decreases across the attempts it schedules', () => {
    expect(nextRetryDelayMs(2)).toBeGreaterThan(nextRetryDelayMs(1));
  });
});

describe('v0_26 stageLabel', () => {
  it('v0_26 names both steps the way the queue screen and the bubble both say them', () => {
    expect(stageLabel('transcribe')).toBe('Transcription');
    expect(stageLabel('mold')).toBe('Drafting');
  });
});

describe('v0_30_3 missingModelLabel', () => {
  test('v0_30_3 a memo waiting on the drafting model says it is already transcribed', () => {
    const label = missingModelLabel('mold');
    expect(label).toMatch(/^Transcribed/);
    expect(label).toMatch(/Drafting model missing/);
    expect(label).not.toMatch(/set up transcription/);
  });

  test('v0_30_3 a memo waiting on Whisper still asks to set up transcription', () => {
    expect(missingModelLabel('transcribe')).toBe('Tap to set up transcription');
  });
});
