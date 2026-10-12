// NOTE: no array destructuring and no spread anywhere in this file. bun's
// flattened node_modules layout doesn't hoist `@babel/runtime` into
// apps/mobile, so either construct makes babel emit a helper import that fails
// the whole suite at load (see apps/mobile/CLAUDE.md § Testing).

import { withAlpha, scaleAlpha, glow, castShadow } from './color';

describe('v0_24 withAlpha', () => {
  it('appends alpha to a 6-digit token', () => {
    expect(withAlpha('#ffe0c2', 1)).toBe('#ffe0c2ff');
    expect(withAlpha('#ffe0c2', 0)).toBe('#ffe0c200');
  });

  it('REPLACES the alpha a token already carries rather than appending to it', () => {
    // The bug this exists to prevent: `'#ffe0c21a' + '80'` is a 10-character
    // string, which RN renders as fully transparent with no error at all.
    expect(withAlpha('#ffe0c21a', 0.5)).toBe('#ffe0c280');
    expect(withAlpha('#ffe0c21a', 0.5)).toHaveLength(9);
  });

  it('clamps out-of-range alpha instead of emitting a wrong byte', () => {
    expect(withAlpha('#111111', 2)).toBe('#111111ff');
    expect(withAlpha('#111111', -1)).toBe('#11111100');
  });

  it('tolerates surrounding whitespace and mixed case', () => {
    expect(withAlpha('  #FFE0C2  ', 1)).toBe('#FFE0C2ff');
  });

  it('throws on anything that is not a hex color', () => {
    expect(() => withAlpha('rgb(1,2,3)', 0.5)).toThrow(/not a 6- or 8-digit hex/);
    expect(() => withAlpha('#fff', 0.5)).toThrow();
    expect(() => withAlpha('', 0.5)).toThrow();
  });
});

describe('v0_24 scaleAlpha', () => {
  it('treats a 6-digit token as fully opaque', () => {
    expect(scaleAlpha('#ffe0c2', 0.5)).toBe('#ffe0c280');
  });

  it('multiplies an existing alpha rather than overwriting it', () => {
    // --hairline-top is cream at 10% in dark. Half of it is 5%, not 50% — which
    // is the entire reason this function exists next to withAlpha.
    const half = scaleAlpha('#ffe0c21a', 0.5);
    expect(half).toBe('#ffe0c20d');

    const asIfOverwritten = withAlpha('#ffe0c21a', 0.5);
    expect(half).not.toBe(asIfOverwritten);
  });

  it('is idempotent at factor 1', () => {
    expect(scaleAlpha('#ffe0c21a', 1)).toBe('#ffe0c21a');
  });

  it('clamps rather than wrapping when a factor would overflow', () => {
    expect(scaleAlpha('#ffe0c2', 5)).toBe('#ffe0c2ff');
  });

  it('throws on anything that is not a hex color', () => {
    expect(() => scaleAlpha('transparent', 0.5)).toThrow(/not a 6- or 8-digit hex/);
  });
});

describe('v0_30_10 glow', () => {
  it('is a centred boxShadow of the token at the given alpha', () => {
    // No offset, no spread, the blur in px, then an 8-digit hex: the one form RN's
    // boxShadow parser and the `withAlpha` rule both accept.
    expect(glow('#ffe0c2', 0.4, 20)).toBe('0 0 20px #ffe0c266');
  });

  it('replaces the alpha a token already carries', () => {
    expect(glow('#ffe0c21a', 0.5, 12)).toBe('0 0 12px #ffe0c280');
  });

  it('throws on anything that is not a hex color', () => {
    expect(() => glow('oklch(0.92 0.05 66)', 0.4, 20)).toThrow(/not a 6- or 8-digit hex/);
  });
});

describe('v0_31_32 castShadow', () => {
  it('is a boxShadow offset down, in the token at the given alpha', () => {
    expect(castShadow('#ffe0c2', 0.5, 32, 6)).toBe('0 6px 32px #ffe0c280');
  });

  it('scales the alpha a token already carries instead of replacing it', () => {
    // hairline-bottom in dark is black at 40%; 0.6 of that is 24% (0x3d), not 60%.
    expect(castShadow('#00000066', 0.6, 12, 2)).toBe('0 2px 12px #0000003d');
  });

  it('throws on anything that is not a hex color', () => {
    expect(() => castShadow('oklch(0 0 0 / 0.4)', 0.6, 12, 2)).toThrow(/not a 6- or 8-digit hex/);
  });
});
