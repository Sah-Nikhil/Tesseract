import { memoBubbleView, type MemoBubbleInput } from './memo-bubble';

const base: MemoBubbleInput = {
  stage: null,
  aiEnrichedBy: null,
  whisperReady: true,
  qwenReady: true,
  hasTranscript: false,
  draftTags: null,
  syncedTags: [],
};

describe('v0_31 memoBubbleView, a shared voice note', () => {
  test('v0_31 reads as transcribing while it decodes, with no "No transcript" line', () => {
    const v = memoBubbleView({ ...base, stage: 'decode' });
    expect(v.status).toEqual({ kind: 'working', step: 'decode' });
    expect(v.body).toBe('hidden');
  });

  test('v0_31 waits on Whisper, not the drafting model', () => {
    expect(memoBubbleView({ ...base, stage: 'decode', whisperReady: false }).status).toEqual({
      kind: 'needsModel',
      step: 'decode',
    });
    expect(memoBubbleView({ ...base, stage: 'decode', qwenReady: false }).status).toEqual({
      kind: 'working',
      step: 'decode',
    });
  });
});

describe('v0_30_6 memoBubbleView', () => {
  test('v0_30_6 the transcript shows while the phone is still drafting its title', () => {
    const v = memoBubbleView({ ...base, stage: 'mold', hasTranscript: true });
    expect(v.body).toBe('transcript');
    expect(v.status).toEqual({ kind: 'working', step: 'mold' });
  });

  test('v0_30_6 a memo the desktop has already titled is done, not drafting', () => {
    const v = memoBubbleView({
      ...base,
      stage: 'mold',
      aiEnrichedBy: 'desktop',
      hasTranscript: true,
      syncedTags: ['voice-memo'],
    });
    expect(v.status).toBeNull();
    expect(v.body).toBe('transcript');
  });

  test('v0_30_6 a failed or model-less drafting step is moot once the desktop has titled it', () => {
    for (const stage of ['mold:failed', 'mold:1']) {
      const v = memoBubbleView({ ...base, stage, aiEnrichedBy: 'desktop', hasTranscript: true, qwenReady: false });
      expect(v.status).toBeNull();
    }
  });

  test('v0_30_6 a desktop title does not end a transcription the phone still owes', () => {
    const v = memoBubbleView({ ...base, stage: 'transcribe', aiEnrichedBy: 'desktop' });
    expect(v.status).toEqual({ kind: 'working', step: 'transcribe' });
  });

  test('v0_30_6 while transcribing there is no transcript line at all, not "No transcript"', () => {
    expect(memoBubbleView({ ...base, stage: 'transcribe' }).body).toBe('hidden');
    expect(memoBubbleView({ ...base, stage: 'transcribe:failed' }).body).toBe('hidden');
  });

  test('v0_30_6 a memo with no stage and no transcript still says so', () => {
    expect(memoBubbleView(base).body).toBe('noTranscript');
  });

  test('v0_30_6 failures and missing models keep their states when the desktop has not titled it', () => {
    expect(memoBubbleView({ ...base, stage: 'mold:failed', hasTranscript: true }).status).toEqual({
      kind: 'failed',
      step: 'mold',
    });
    expect(memoBubbleView({ ...base, stage: 'mold', qwenReady: false, hasTranscript: true }).status).toEqual({
      kind: 'needsModel',
      step: 'mold',
    });
    expect(memoBubbleView({ ...base, stage: 'transcribe', whisperReady: false }).status).toEqual({
      kind: 'needsModel',
      step: 'transcribe',
    });
  });

  test("v0_30_6 once the desktop has enriched it, the tags are the Vault's, not the phone's draft", () => {
    const v = memoBubbleView({
      ...base,
      aiEnrichedBy: 'desktop',
      hasTranscript: true,
      draftTags: ['test', 'memo'],
      syncedTags: ['custom-canvas-notes', 'voice-memo'],
    });
    expect(v.tags).toEqual(['custom-canvas-notes', 'voice-memo']);
    expect(v.draftTags).toBe(false);
  });

  test('v0_30_6 a phone draft shows its own tags, marked as a draft', () => {
    const v = memoBubbleView({
      ...base,
      aiEnrichedBy: 'mobile_draft',
      hasTranscript: true,
      draftTags: ['test', 'memo'],
      syncedTags: ['test'],
    });
    expect(v.tags).toEqual(['test', 'memo']);
    expect(v.draftTags).toBe(true);
  });

  test('v0_30_6 a memo nothing has enriched shows no tags, as before', () => {
    expect(memoBubbleView({ ...base, hasTranscript: true, syncedTags: ['hackerhut'] }).tags).toEqual([]);
  });
});
