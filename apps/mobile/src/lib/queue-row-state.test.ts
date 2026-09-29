import { rowState, waitLabel } from './queue-row-state';

const REASON = 'no speech found in the recording';
const row = (stage: string, over: Partial<{ error: string | null; nextAt: number | null; startedAt: number | null }> = {}) => ({
  stage,
  error: REASON,
  nextAt: null,
  startedAt: null,
  ...over,
});

describe('v0_31_1 queue row', () => {
  it('v0_31_1 keeps the failure reason while a retry is running', () => {
    // The 2026-09-29 phone run: after Retry now, each ~50 s attempt showed
    // "Transcription…" and no reason, and the reason came back once it failed again.
    const s = rowState(row('transcribe:1', { startedAt: 1 }), true, true, 0);
    expect(s.reason).toBe(REASON);
    expect(s.status).toBe('Transcription… · attempt 2');
    expect(s.failed).toBe(false);
  });

  it('v0_31_1 a first attempt says no attempt number and has no reason to show', () => {
    const s = rowState(row('transcribe', { error: null }), true, true, 0);
    expect(s).toEqual({ status: 'Transcription…', failed: false, reason: null });
  });

  it('v0_26 waiting, failed and interrupted rows are unchanged by the move', () => {
    expect(rowState(row('transcribe:1', { nextAt: 20_000 }), false, true, 2_000).status).toBe('Retrying in 18s');
    expect(rowState(row('mold:failed'), false, false, 0)).toEqual({ status: 'Drafting failed', failed: true, reason: REASON });
    expect(rowState(row('transcribe', { startedAt: 5 }), false, false, 0).status).toBe('Transcription was interrupted — will resume');
    expect(waitLabel(200_000, 0)).toBe('Retrying in 4 min');
  });
});
