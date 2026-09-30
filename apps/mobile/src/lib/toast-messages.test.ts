import { FIXED_TOASTS, MIC_TOASTS, ORPHAN_TOASTS, TOAST_MAX_CHARS } from './toast-messages';

describe('v0_31_12 toast sentences fit the two lines Android shows', () => {
  test('v0_31_12 no fixed toast is longer than the limit', () => {
    expect(FIXED_TOASTS.length).toBeGreaterThan(0);
    for (const message of FIXED_TOASTS) {
      // The message is in the assertion so a failure names the sentence.
      expect({ message, fits: message.length <= TOAST_MAX_CHARS }).toEqual({ message, fits: true });
    }
  });

  test('v0_31_12 the blocked-microphone toast still says where to allow it', () => {
    expect(MIC_TOASTS.blocked).toContain('Settings');
    expect(MIC_TOASTS.blocked).toContain('microphone');
    expect(FIXED_TOASTS).toContain(MIC_TOASTS.blocked);
    expect(FIXED_TOASTS).toContain(MIC_TOASTS.denied);
  });

  test('v0_31_12 the orphaned-recording toasts are length-checked too', () => {
    expect(FIXED_TOASTS).toContain(ORPHAN_TOASTS.saved);
    expect(FIXED_TOASTS).toContain(ORPHAN_TOASTS.stuck);
  });
});
