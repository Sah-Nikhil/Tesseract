/**
 * v0.40: `ai/pipeline.ts` and `ai/transcription.ts` have native imports jest cannot load, so what connects the
 * phone's clean-up is checked by reading them: the phone's AI level and the engine's own property decide
 * (never a model's name), the memo's languages and an early stop are passed on, and the clean version is stored with the original.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (path: string) =>
  readFileSync(join(import.meta.dir, '../../apps/mobile/src', path), 'utf8').replace(/\s+/g, ' ');

describe('v0_40 the phone cleans up what an engine without punctuation wrote', () => {
  test('v0_40 the stored level and what the candidate says of itself decide, never its name', () => {
    expect(read('ai/transcription.ts')).toContain('...(model.candidate.writesPunctuation === false ? { unpunctuated: true } : {})');
    const pipeline = read('ai/pipeline.ts');
    expect(pipeline).toContain(
      'const clean = phoneCleanVersion(transcript, segments, { languages: row.speechLanguages, complete: !incomplete, level: setupStore.get().preference, unpunctuated: unpunctuated === true, })',
    );
    expect(pipeline).not.toMatch(/sravaani/i);
  });

  test('v0_40 the clean version is stored through the original, for a whole and a cut-short transcript', () => {
    const pipeline = read('ai/pipeline.ts');
    expect(pipeline).toContain('recognizerTranscript(transcript, segments, await currentHindiScript(), await loadOverrides(db), clean)');
    expect(pipeline.match(/shown\.original/g)?.length).toBe(2);
  });

  test('v0_40 the memo screen offers "As heard" only for an original that is still the words’ own', () => {
    expect(read('app/memo/[id].tsx')).toContain('heardTranscript(memo?.transcriptOriginalStale ? null : memo?.transcriptOriginal,');
  });
});
