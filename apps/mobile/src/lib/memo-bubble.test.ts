import {
  DESKTOP_FAILED_LABEL,
  DESKTOP_RETRY_FAILED_HINT,
  DESKTOP_RETRY_HINT,
  desktopFailureFor,
  desktopFailureText,
  desktopRetryHint,
  INCOMPLETE_TRANSCRIPT_REASON,
  isDraftTranscript,
  isIncompleteTranscriptMark,
  isWrongScriptMark,
  isWaitingForDesktop,
  memoBubbleView,
  missingTranscriptLabel,
  readableDesktopReason,
  PREVIEW_CHARS,
  PREVIEW_LINES,
  streamPreview,
  WAITING_FOR_DESKTOP_LABEL,
  type MemoBubbleInput,
} from './memo-bubble';

const base: MemoBubbleInput = {
  stage: null,
  aiEnrichedBy: null,
  whisperReady: true,
  qwenReady: true,
  hasTranscript: false,
  draftTags: null,
  syncedTags: [],
  transcriptBy: null,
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

describe('v0_31_10 the Draft label', () => {
  test('v0_31_10 a phone draft transcript is labelled, in the bubble and on the memo screen', () => {
    const v = memoBubbleView({ ...base, stage: 'mold', hasTranscript: true, transcriptBy: 'mobile_draft' });
    expect(v.body).toBe('transcript');
    expect(v.draftTranscript).toBe(true);
    expect(isDraftTranscript('mobile_draft', true)).toBe(true);
  });

  test('v0_31_10 the label goes when the desktop transcript arrives', () => {
    expect(memoBubbleView({ ...base, hasTranscript: true, transcriptBy: 'desktop' }).draftTranscript).toBe(false);
    expect(isDraftTranscript('desktop', true)).toBe(false);
  });

  test('v0_31_10 a final or user transcript, or none at all, is not labelled', () => {
    expect(memoBubbleView({ ...base, hasTranscript: true, transcriptBy: null }).draftTranscript).toBe(false);
    expect(memoBubbleView({ ...base, hasTranscript: true, transcriptBy: 'user' }).draftTranscript).toBe(false);
    expect(memoBubbleView({ ...base, hasTranscript: false, transcriptBy: 'mobile_draft' }).draftTranscript).toBe(false);
    expect(isDraftTranscript('mobile_draft', false)).toBe(false);
    expect(isDraftTranscript(undefined, true)).toBe(false);
  });
});

describe('v0_31_11 a memo left for the desktop', () => {
  const waiting: MemoBubbleInput = { ...base, transcriptBy: 'desktop_pending' };

  test('v0_31_11 says it is waiting for the desktop, not "No transcript"', () => {
    const v = memoBubbleView(waiting);
    expect(v.body).toBe('waitingForDesktop');
    expect(WAITING_FOR_DESKTOP_LABEL).toBe('Waiting for the desktop to transcribe');
    expect(isWaitingForDesktop('desktop_pending', false)).toBe(true);
  });

  test('v0_31_11 has no status line, so no retry and no Whisper download to offer', () => {
    // Even with neither model on the phone: desktop mode needs none.
    const v = memoBubbleView({ ...waiting, whisperReady: false, qwenReady: false });
    expect(v.status).toBeNull();
    expect(v.draftTranscript).toBe(false);
  });

  test('v0_31_11 shows the transcript once the desktop has written it', () => {
    const v = memoBubbleView({ ...base, hasTranscript: true, transcriptBy: 'desktop' });
    expect(v.body).toBe('transcript');
    expect(isWaitingForDesktop('desktop', false)).toBe(false);
    // A transcript on a row still marked pending (a pull mid-way) is shown as it is.
    expect(memoBubbleView({ ...waiting, hasTranscript: true }).body).toBe('transcript');
    expect(isWaitingForDesktop('desktop_pending', true)).toBe(false);
  });

  test('v0_31_11 a memo nobody is going to transcribe still says "No transcript"', () => {
    expect(memoBubbleView(base).body).toBe('noTranscript');
    expect(memoBubbleView({ ...base, transcriptBy: 'mobile_draft' }).body).toBe('noTranscript');
  });

  test('v0_31_11 the memo screen says the same thing in place of its own empty line', () => {
    expect(missingTranscriptLabel('desktop_pending', 'No transcript yet')).toBe(WAITING_FOR_DESKTOP_LABEL);
    expect(missingTranscriptLabel(null, 'No transcript yet')).toBe('No transcript yet');
    expect(missingTranscriptLabel(undefined, 'No transcript yet')).toBe('No transcript yet');
    expect(missingTranscriptLabel('mobile_draft', 'No transcript yet')).toBe('No transcript yet');
  });

  test('v0_31_11 if this phone is transcribing it after all, the transcribing line wins', () => {
    const v = memoBubbleView({ ...waiting, stage: 'decode' });
    expect(v.status).toEqual({ kind: 'working', step: 'decode' });
    expect(v.body).toBe('hidden');
  });
});

describe('v0_37 a Phone-mode transcript the engine cut short', () => {
  const incomplete = {
    ...base,
    stage: 'transcribe:failed',
    hasTranscript: true,
    transcriptBy: 'mobile_partial' as const,
    pipelineError: INCOMPLETE_TRANSCRIPT_REASON,
  };

  test('v0_37 shows the text with an "Incomplete" mark and a re-run line, not a failure', () => {
    const v = memoBubbleView(incomplete);
    expect(v.body).toBe('transcript');
    expect(v.incompleteTranscript).toBe(true);
    expect(v.status).toEqual({ kind: 'incomplete', step: 'transcribe' });
    expect(isIncompleteTranscriptMark('transcribe:failed', INCOMPLETE_TRANSCRIPT_REASON)).toBe(true);
  });

  test('v0_37 a re-run that failed for another reason shows its failure under the still-Incomplete text', () => {
    const v = memoBubbleView({ ...incomplete, pipelineError: 'timed out' });
    expect(v.status).toEqual({ kind: 'failed', step: 'transcribe' });
    expect(v.incompleteTranscript).toBe(true);
    expect(v.body).toBe('transcript');
  });

  test('v0_37 any other failure, or the same reason on another step, stays a failure', () => {
    expect(memoBubbleView({ ...incomplete, transcriptBy: null, pipelineError: 'model crashed' }).status).toEqual({ kind: 'failed', step: 'transcribe' });
    expect(memoBubbleView({ ...incomplete, transcriptBy: null }).incompleteTranscript).toBe(false);
    expect(memoBubbleView({ ...incomplete, hasTranscript: false }).status).toEqual({ kind: 'failed', step: 'transcribe' });
    expect(isIncompleteTranscriptMark('mold:failed', INCOMPLETE_TRANSCRIPT_REASON)).toBe(false);
    expect(isIncompleteTranscriptMark('transcribe', INCOMPLETE_TRANSCRIPT_REASON)).toBe(false);
  });

  test('v0_37 while the re-run is queued the text keeps its mark and the step reads as working', () => {
    const v = memoBubbleView({ ...incomplete, stage: 'transcribe' });
    expect(v.incompleteTranscript).toBe(true);
    expect(v.status).toEqual({ kind: 'working', step: 'transcribe' });
    // A complete run writes a final transcript: no mark.
    expect(memoBubbleView({ ...incomplete, stage: 'mold', transcriptBy: null }).incompleteTranscript).toBe(false);
  });
});

describe('v0_37 an Incomplete memo offers Transcribe again and Keep this text', () => {
  const partial = {
    ...base,
    stage: 'transcribe:failed',
    hasTranscript: true,
    transcriptBy: 'mobile_partial' as const,
    pipelineError: INCOMPLETE_TRANSCRIPT_REASON,
  };
  test('v0_37 on the first stop and after a failed re-run, never while a run is going or once it is final', () => {
    expect(memoBubbleView(partial).incompleteActions).toBe(true);
    expect(memoBubbleView({ ...partial, pipelineError: 'timed out' }).incompleteActions).toBe(true);
    expect(memoBubbleView({ ...partial, stage: 'transcribe' }).incompleteActions).toBe(false);
    expect(memoBubbleView({ ...partial, stage: 'mold', transcriptBy: null }).incompleteActions).toBe(false);
    expect(memoBubbleView({ ...partial, transcriptBy: null, pipelineError: 'boom' }).incompleteActions).toBe(false);
  });
});

// v0.37.1 (the user's decision of 2026-12-16): a memo whose transcript stayed in a script none of
// its languages use keeps no text and shows a plain line with "Transcribe again", not a red failure.
describe('v0_37_1 a memo that could not be transcribed in its language', () => {
  const reason = "Couldn't transcribe this memo in Hindi.";

  test('v0_37_1 shows the plain line, not a failure, and hides the empty transcript', () => {
    const v = memoBubbleView({ ...base, stage: 'transcribe:failed', pipelineError: reason });
    expect(v.status).toEqual({ kind: 'wrongScript', step: 'transcribe' });
    expect(v.body).toBe('hidden');
    expect(isWrongScriptMark('transcribe:failed', reason)).toBe(true);
  });

  test('v0_37_1 any other failure stays a failure', () => {
    expect(memoBubbleView({ ...base, stage: 'transcribe:failed', pipelineError: 'model crashed' }).status).toEqual({
      kind: 'failed',
      step: 'transcribe',
    });
    expect(isWrongScriptMark('transcribe:1', reason)).toBe(false);
    expect(isWrongScriptMark('mold:failed', reason)).toBe(false);
    expect(isWrongScriptMark(null, reason)).toBe(false);
  });

  test('v0_37_1 an incomplete transcript re-run that hit it keeps its two actions', () => {
    const v = memoBubbleView({
      ...base,
      stage: 'transcribe:failed',
      pipelineError: reason,
      hasTranscript: true,
      transcriptBy: 'mobile_partial',
    });
    expect(v.incompleteActions).toBe(true);
  });
});

// v0.37.2 (device run 2026-12-21, "Server failure"): the desktop gave up on a memo this phone
// left to it, and the phone said "Waiting for the desktop to transcribe" for ever.
describe('v0_37_2 a memo the desktop could not transcribe', () => {
  const waiting: MemoBubbleInput = { ...base, transcriptBy: 'desktop_pending' };
  const WRONG = "Couldn't transcribe this memo in Hindi.";

  test('v0_37_2 the failure replaces the waiting line, with no status line or retry here', () => {
    const v = memoBubbleView({ ...waiting, desktopTranscribeError: 'no speech found in the recording' });
    expect(v.body).toBe('desktopFailed');
    expect(v.status).toBeNull();
    expect(memoBubbleView({ ...waiting, desktopTranscribeError: null }).body).toBe('waitingForDesktop');
    expect(memoBubbleView(waiting).body).toBe('waitingForDesktop');
  });

  test('v0_37_2 a wrong-script failure shows the desktop\'s exact message and its Memo View retry', () => {
    expect(desktopFailureText(WRONG)).toBe(WRONG);
    expect(desktopRetryHint(WRONG)).toBe(DESKTOP_RETRY_HINT);
    expect(missingTranscriptLabel('desktop_pending', 'No transcript yet', WRONG)).toBe(`${WRONG} ${DESKTOP_RETRY_HINT}`);
  });

  test('v0_37_2 any other failure points to the bulk retry, the desktop\'s only one for it (review S6)', () => {
    expect(DESKTOP_RETRY_FAILED_HINT).toBe('Retry it on the desktop: Insights → Background work → Retry failed jobs.');
    expect(desktopRetryHint('invalid audio')).toBe(DESKTOP_RETRY_FAILED_HINT);
  });

  test('v0_37_2 any other failure is a plain line, with the reason only when it reads as a sentence', () => {
    expect(DESKTOP_FAILED_LABEL).toBe("The desktop couldn't transcribe this memo.");
    expect(desktopFailureText('no speech found in the recording')).toBe(
      "The desktop couldn't transcribe this memo. No speech found in the recording.",
    );
    expect(desktopFailureText('invalid audio.')).toBe("The desktop couldn't transcribe this memo. Invalid audio.");
    for (const raw of [
      'whisper-server /inference failed: {"error":"bad"}',
      'line one\nline two',
      'x'.repeat(101),
      'see https://example.com',
      '   ',
    ]) {
      expect(readableDesktopReason(raw)).toBeNull();
      expect(desktopFailureText(raw)).toBe(DESKTOP_FAILED_LABEL);
    }
    expect(DESKTOP_RETRY_HINT).toBe('Transcribe it again on the desktop.');
  });

  test('v0_37_2 the memo screen says the same in place of its empty line', () => {
    expect(missingTranscriptLabel('desktop_pending', 'No transcript yet', 'no speech found in the recording')).toBe(
      "The desktop couldn't transcribe this memo. No speech found in the recording. " +
        'Retry it on the desktop: Insights → Background work → Retry failed jobs.',
    );
    expect(missingTranscriptLabel('desktop_pending', 'No transcript yet', null)).toBe(WAITING_FOR_DESKTOP_LABEL);
    expect(missingTranscriptLabel('desktop_pending', 'No transcript yet')).toBe(WAITING_FOR_DESKTOP_LABEL);
  });

  test('v0_37_2 a transcript, or this phone transcribing it, wins over the desktop\'s failure', () => {
    expect(memoBubbleView({ ...waiting, hasTranscript: true, desktopTranscribeError: WRONG }).body).toBe('transcript');
    expect(memoBubbleView({ ...waiting, stage: 'transcribe', desktopTranscribeError: WRONG }).body).toBe('hidden');
  });

  // Review round 2 (S8): one rule for both surfaces (`desktopFailureFor`), and only for a memo the
  // phone left to the desktop.
  const memo = (over: Partial<Parameters<typeof desktopFailureFor>[0]>) => ({
    transcriptBy: 'desktop_pending' as const,
    hasTranscript: false,
    stage: null,
    desktopTranscribeError: 'invalid audio',
    ...over,
  });

  test('v0_37_2 only a memo left to the desktop shows the desktop\'s reason', () => {
    expect(desktopFailureFor(memo({}))).toBe('invalid audio');
    for (const by of [null, 'mobile_draft', 'mobile_partial', 'desktop', 'user'] as const) {
      expect(desktopFailureFor(memo({ transcriptBy: by }))).toBeNull();
      expect(memoBubbleView({ ...base, transcriptBy: by, desktopTranscribeError: 'invalid audio' }).body).not.toBe(
        'desktopFailed',
      );
    }
    expect(memoBubbleView({ ...base, desktopTranscribeError: 'invalid audio' }).body).toBe('noTranscript');
  });

  test('v0_37_2 the phone\'s own wrong-script failure on the memo wins, on both surfaces', () => {
    const local = {
      ...waiting,
      stage: 'transcribe:failed',
      pipelineError: WRONG,
      desktopTranscribeError: 'invalid audio',
    };
    const v = memoBubbleView(local);
    expect(v.status?.kind).toBe('wrongScript');
    expect(v.body).toBe('hidden');
    expect(desktopFailureFor(memo({ stage: 'transcribe:failed' }))).toBeNull();
    expect(missingTranscriptLabel('desktop_pending', 'No transcript yet', desktopFailureFor(memo({ stage: 'transcribe' })))).toBe(
      WAITING_FOR_DESKTOP_LABEL,
    );
  });

  test('v0_37_2 an Incomplete transcript keeps its text and label, never the desktop\'s line', () => {
    const v = memoBubbleView({
      ...base,
      hasTranscript: true,
      transcriptBy: 'mobile_partial',
      desktopTranscribeError: 'invalid audio',
    });
    expect(v.body).toBe('transcript');
    expect(v.incompleteTranscript).toBe(true);
    expect(desktopFailureFor(memo({ transcriptBy: 'mobile_partial', hasTranscript: true }))).toBeNull();
  });
});

describe('v0_40 the Stream shows the first lines of a transcript', () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

  test('v0_40 a short transcript is whole, with nothing to read more of', () => {
    expect(streamPreview('')).toEqual({ text: '', cut: false });
    const text = words(30);
    expect(text.length).toBeGreaterThan(PREVIEW_CHARS);
    expect(streamPreview(text)).toEqual({ text, cut: false });
  });

  test('v0_40 a long one is cut after a whole word', () => {
    const text = words(2000);
    const p = streamPreview(text);
    expect(p.cut).toBe(true);
    expect(p.text.endsWith('…')).toBe(true);
    const kept = p.text.slice(0, -1);
    expect(kept.length).toBeLessThanOrEqual(PREVIEW_CHARS);
    expect(kept.length).toBeGreaterThan(PREVIEW_CHARS - 10);
    expect(text.startsWith(`${kept} `)).toBe(true);
  });

  test('v0_40 a word that ends exactly at the limit is kept', () => {
    const first = 'a'.repeat(PREVIEW_CHARS);
    expect(streamPreview(`${first} ${words(50)}`).text).toBe(`${first}…`);
  });

  test('v0_40 a full stop at the cut is not followed by dots', () => {
    const first = `${'a'.repeat(PREVIEW_CHARS - 1)}.`;
    expect(streamPreview(`${first} ${words(50)}`).text).toBe(`${'a'.repeat(PREVIEW_CHARS - 1)}…`);
  });

  test('v0_40 a space far from the end is no place to cut', () => {
    expect(streamPreview(`今日は ${'日'.repeat(1000)}`).text).toHaveLength(PREVIEW_CHARS + 1);
    expect(streamPreview(`See https://example.com/${'a'.repeat(500)}`).text.length).toBeGreaterThan(100);
  });

  test('v0_40 a note of many short lines is cut after four', () => {
    const list = ['milk', 'eggs', 'bread', 'tea', 'salt', 'rice'];
    expect(streamPreview(list.join('\n'))).toEqual({ text: 'milk\neggs\nbread\ntea…', cut: true });
    expect(streamPreview(list.join('\n\n')).text.split('\n')).toHaveLength(PREVIEW_LINES);
    const four = list.slice(0, 4).join('\n');
    expect(streamPreview(four)).toEqual({ text: four, cut: false });
  });

  test('v0_40 text with no spaces is cut too, never inside a character', () => {
    expect(streamPreview('日'.repeat(1000)).text).toBe(`${'日'.repeat(PREVIEW_CHARS)}…`);
    // Each of these is two code units, so the limit falls inside one.
    const p = streamPreview(`a${'𠮷'.repeat(500)}`).text;
    expect(p).toBe(`a${'𠮷'.repeat(PREVIEW_CHARS / 2 - 1)}…`);
  });
});
