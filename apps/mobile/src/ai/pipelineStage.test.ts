import { MAX_AUTO_RETRIES, nextStageOnFailure, parseStage } from './pipelineStage';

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
