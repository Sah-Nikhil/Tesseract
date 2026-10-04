// NOTE: no array destructuring and no spread in this file (apps/mobile/CLAUDE.md
// § Testing).

import { HEX } from '@tesseract/shared';

import { SELECTION_HIGHLIGHT_ALPHA, textSelectionColors } from './text-selection';

function channels(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
}

/** `top` (#rrggbbaa) drawn over the opaque `under`. */
function over(top: string, under: string): number[] {
  const alpha = top.length === 9 ? parseInt(top.slice(7, 9), 16) / 255 : 1;
  const t = channels(top);
  const u = channels(under);
  return t.map((c, i) => c * alpha + u[i] * (1 - alpha));
}

function luminance(rgb: number[]): number {
  const lin = rgb.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

function contrast(a: number[], b: number[]): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

describe('v0_31_17 textSelectionColors', () => {
  it('keeps the caret and the handles the full primary (checked on the phone 2026-10-02)', () => {
    const colors = textSelectionColors(HEX.dark.primary);
    expect(colors.cursorColor).toBe(HEX.dark.primary);
    expect(colors.selectionHandleColor).toBe(HEX.dark.primary);
  });

  it('draws the highlight in primary at the highlight alpha, never opaque', () => {
    const colors = textSelectionColors(HEX.dark.primary);
    expect(colors.selectionColor.slice(0, 7)).toBe(HEX.dark.primary.slice(0, 7));
    expect(colors.selectionColor).toHaveLength(9);
    const alpha = parseInt(colors.selectionColor.slice(7, 9), 16) / 255;
    expect(alpha).toBeCloseTo(SELECTION_HIGHLIGHT_ALPHA, 2);
  });

  it.each(['dark', 'light'] as const)(
    'keeps selected text readable in the %s theme (foreground on the highlight, 4.5:1 or more)',
    (theme) => {
      const p = HEX[theme];
      const highlight = over(textSelectionColors(p.primary).selectionColor, p['surface-raised']);
      expect(contrast(channels(p.foreground), highlight)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['dark', 'light'] as const)('keeps the highlight visible on the field in the %s theme', (theme) => {
    const p = HEX[theme];
    const highlight = over(textSelectionColors(p.primary).selectionColor, p['surface-raised']);
    expect(contrast(highlight, channels(p['surface-raised']))).toBeGreaterThanOrEqual(1.3);
  });
});
