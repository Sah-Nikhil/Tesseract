import { isSpeech } from './speech';

// The same cases as `v0_31_1_annotation_only_transcripts_are_not_speech` in
// `apps/desktop/src-tauri/src/ai/transcribe.rs`: the two devices must agree.
describe('v0_31_1 isSpeech', () => {
  it('sound annotations alone are not speech', () => {
    for (const none of ['', '   ', '*phone rings*', '[BLANK_AUDIO]', '(music)', '♪ ♪', '[Music] *applause*', '(inaudible).']) {
      expect(isSpeech(none)).toBe(false);
    }
  });

  it('speech with annotations is speech', () => {
    for (const some of [
      'Remember to buy oat milk.',
      '*phone rings* Hello?',
      'I said (quietly) hello',
      '5 * 3 = 15',
      '[Music] Welcome back',
      'नमस्ते',
    ]) {
      expect(isSpeech(some)).toBe(true);
    }
  });
});
