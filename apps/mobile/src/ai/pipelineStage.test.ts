import {
  MAX_AUTO_RETRIES,
  missingModelLabel,
  needsWhisper,
  nextRetryDelayMs,
  nextStageOnFailure,
  parseStage,
  queueNotificationText,
  resumeAfterTimeoutMs,
  stageAfterFailure,
  stageLabel,
  STEP_DEADLINE_CAP_MS,
  stepDeadlineMs,
  StepTimeoutError,
  TIMEOUT_RESUME_MIN_MS,
  withDeadline,
} from './pipelineStage';

describe('v0_31_1 a step that never finishes', () => {
  it('v0_31_1 a promise that never settles is given up on, as a StepTimeoutError', async () => {
    // The test phone's drain sat 80+ minutes on a Whisper promise that never settled.
    const never = new Promise<string>(() => {});
    await expect(withDeadline(never, 20, 'gave up')).rejects.toBeInstanceOf(StepTimeoutError);
  });

  it('v0_31_1 a step that finishes in time is untouched, and so is its own failure', async () => {
    await expect(withDeadline(Promise.resolve('transcript'), 1000, 'gave up')).resolves.toBe('transcript');
    const own = new Error('no speech found in the recording');
    await expect(withDeadline(Promise.reject(own), 1000, 'gave up')).rejects.toBe(own);
  });

  it('v0_31_1 deadlines are generous, scale with the audio, and stay under the 2-hour wake lock', () => {
    const min = 60_000;
    // The slowest draft seen on the test phone took 8 minutes.
    expect(stepDeadlineMs('mold', null)).toBeGreaterThan(8 * min);
    // Whisper at 4× a one-minute memo, plus room to load the model.
    expect(stepDeadlineMs('transcribe', min)).toBeGreaterThanOrEqual(4 * min + 5 * min);
    expect(stepDeadlineMs('transcribe', 10 * min)).toBeGreaterThan(stepDeadlineMs('transcribe', min));
    // A shared file before `decode` has no length yet.
    expect(stepDeadlineMs('decode', null)).toBeGreaterThanOrEqual(30 * min);
    const wakeLockCeiling = 2 * 60 * min;
    for (const audio of [null, 0, min, 60 * min, 600 * min]) {
      expect(stepDeadlineMs('transcribe', audio)).toBeLessThan(wakeLockCeiling);
      expect(stepDeadlineMs('transcribe', audio)).toBeLessThanOrEqual(STEP_DEADLINE_CAP_MS);
    }
  });
});

describe('v0_31 decode', () => {
  it('v0_31 is a transcription step everywhere the user can see it', () => {
    // A shared voice note decodes before Whisper runs. Showing "Drafting" or "Tap to
    // download the drafting model" for it would be the v0.30.3 mislabel again.
    expect(needsWhisper('decode')).toBe(true);
    expect(stageLabel('decode')).toBe('Transcription');
    expect(missingModelLabel('decode')).toBe('Transcription isn’t set up on this phone.');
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
    expect(label).toMatch(/writes titles/);
    expect(label).not.toMatch(/set up transcription/);
  });

  test('v0_30_3 a memo waiting on Whisper still asks to set up transcription', () => {
    expect(missingModelLabel('transcribe')).toBe('Transcription isn’t set up on this phone.');
  });
});

describe('v0_37 the step deadline aborts the model call', () => {
  test('v0_37 onTimeout runs when the deadline fires, before the rejection, and never on time', async () => {
    const events: string[] = [];
    const never = new Promise<string>(() => undefined);
    await expect(
      withDeadline(never, 20, 'gave up', () => events.push('aborted')).catch((e: unknown) => {
        events.push('rejected');
        throw e;
      }),
    ).rejects.toBeInstanceOf(StepTimeoutError);
    expect(events).toEqual(['aborted', 'rejected']);
    let fired = false;
    await withDeadline(Promise.resolve('ok'), 1000, 'gave up', () => {
      fired = true;
    });
    expect(fired).toBe(false);
  });
});

describe('v0_37 a recording the engine cannot use fails at once', () => {
  test('v0_37 terminal: the step ends on this attempt with no retry wait', () => {
    expect(stageAfterFailure('transcribe', true)).toEqual({ stage: 'transcribe:failed', delayMs: 0 });
    expect(stageAfterFailure('transcribe:1', true)).toEqual({ stage: 'transcribe:failed', delayMs: 0 });
  });

  test('v0_37 anything else keeps the ordinary attempts and backoff', () => {
    expect(stageAfterFailure('transcribe', false)).toEqual({ stage: nextStageOnFailure('transcribe'), delayMs: nextRetryDelayMs(1) });
    expect(stageAfterFailure('transcribe', false).delayMs).toBeGreaterThan(0);
  });
});

describe('v0_37 the queue resumes on its own after a step timeout (review 2026-12-10, N1)', () => {
  it('waits the memo’s own retry delay, never less than 30 s', () => {
    expect(TIMEOUT_RESUME_MIN_MS).toBe(30_000);
    // First timeout: transcribe -> transcribe:1, retry in 30 s.
    const first = stageAfterFailure('transcribe', false);
    expect(resumeAfterTimeoutMs(first.delayMs)).toBe(30_000);
    // Second: transcribe:1 -> transcribe:2, retry in 2 min.
    const second = stageAfterFailure('transcribe:1', false);
    expect(resumeAfterTimeoutMs(second.delayMs)).toBe(120_000);
    // Third: failed for good, no retry; the queue still resumes for the memos behind it.
    const third = stageAfterFailure('transcribe:2', false);
    expect(third.stage).toBe('transcribe:failed');
    expect(resumeAfterTimeoutMs(third.delayMs)).toBe(30_000);
    expect(resumeAfterTimeoutMs(Number.NaN)).toBe(30_000);
  });

  it('bounded: a memo can time out at most MAX_AUTO_RETRIES times, so it causes at most that many resumes', () => {
    let stage = 'transcribe';
    let resumes = 0;
    while (!stage.endsWith(':failed')) {
      stage = stageAfterFailure(stage, false).stage;
      resumes += 1;
    }
    expect(resumes).toBe(MAX_AUTO_RETRIES);
  });
});
