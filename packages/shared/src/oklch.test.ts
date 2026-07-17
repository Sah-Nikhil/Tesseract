import { describe, expect, it } from 'bun:test';

import { oklchToHex, toHex } from './oklch';

// Expected values were cross-checked one-for-one against colorjs.io (the same
// library react-native-css@3 uses internally to compile oklch) — all 12 samples
// below matched exactly. This suite is what stops a silent math error in the
// hand-rolled transform from shipping a wrong palette to mobile's JS-side colors.
describe('v0_14 oklchToHex', () => {
  it('maps the achromatic ends exactly', () => {
    expect(oklchToHex('oklch(1 0 0)')).toBe('#ffffff');
    expect(oklchToHex('oklch(0 0 0)')).toBe('#000000');
  });

  it('converts every palette anchor to the value colorjs.io resolves', () => {
    expect(oklchToHex('oklch(0.9821 0 0)')).toBe('#f9f9f9'); // light background
    expect(oklchToHex('oklch(0.2435 0 0)')).toBe('#202020'); // light foreground
    expect(oklchToHex('oklch(0.4341 0.0392 41.9938)')).toBe('#644a40'); // light primary
    expect(oklchToHex('oklch(0.9200 0.0651 74.3695)')).toBe('#ffdfb5'); // light secondary
    expect(oklchToHex('oklch(0.1776 0 0)')).toBe('#111111'); // dark background
    expect(oklchToHex('oklch(0.9247 0.0524 66.1732)')).toBe('#ffe0c2'); // dark primary
    expect(oklchToHex('oklch(0.3163 0.0190 63.6992)')).toBe('#393028'); // dark secondary
    expect(oklchToHex('oklch(0.6271 0.1936 33.3390)')).toBe('#e54d2e'); // destructive
  });

  it('keeps a neutral grey neutral (r == g == b for chroma 0)', () => {
    expect(oklchToHex('oklch(0.5032 0 0)')).toBe('#646464');
    expect(oklchToHex('oklch(0.8822 0 0)')).toBe('#d8d8d8');
  });

  it('emits 8-digit hex when alpha is present, 6-digit when it is 1', () => {
    expect(oklchToHex('oklch(0 0 0 / 0.35)')).toBe('#00000059');
    expect(oklchToHex('oklch(0 0 0 / 1)')).toBe('#000000');
  });

  it('clamps out-of-gamut coordinates instead of emitting garbage', () => {
    // Chroma far beyond sRGB — must still be a valid 6-digit hex.
    expect(oklchToHex('oklch(0.6 0.9 150)')).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('throws on a non-oklch string rather than guessing', () => {
    expect(() => oklchToHex('#ff0000')).toThrow();
    expect(() => oklchToHex('rgb(1,2,3)')).toThrow();
  });
});

describe('v0_14 toHex', () => {
  it('passes non-oklch notations through untouched', () => {
    expect(toHex('#f7f7f8')).toBe('#f7f7f8');
    expect(toHex('rgba(0, 0, 0, 0.35)')).toBe('rgba(0, 0, 0, 0.35)');
    expect(toHex('transparent')).toBe('transparent');
  });

  it('converts a bare oklch color', () => {
    expect(toHex('oklch(1 0 0)')).toBe('#ffffff');
  });

  it('converts oklch embedded in a shadow shorthand, keeping the rest verbatim', () => {
    expect(toHex('0 1px 3px 0px oklch(0 0 0 / 0.10), 0 1px 2px -1px oklch(0 0 0 / 0.10)')).toBe(
      '0 1px 3px 0px #0000001a, 0 1px 2px -1px #0000001a',
    );
  });

  it('leaves a value with no oklch in it completely alone', () => {
    expect(toHex('0 1px 3px rgba(0,0,0,0.4)')).toBe('0 1px 3px rgba(0,0,0,0.4)');
  });
});
