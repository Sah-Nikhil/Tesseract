// NOTE: no array destructuring and no spread in this file (apps/mobile/CLAUDE.md
// § Testing: babel's helper import fails the suite at load). The real-file check,
// against a committed m4a, is `scripts/lib/memo-duration-m4a.test.ts`.

import { memoDurationMs, mp4DurationMs, type ByteReader } from './memo-duration';

function u32be(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

function ascii(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i));
  return out;
}

/** One box: 32-bit size, type, body. */
function box(type: string, body: number[]): number[] {
  return u32be(8 + body.length).concat(ascii(type), body);
}

/** A box with the 64-bit "largesize" header (size field 1). */
function largeBox(type: string, body: number[]): number[] {
  return u32be(1).concat(ascii(type), u32be(0), u32be(16 + body.length), body);
}

function zeros(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(0);
  return out;
}

function mvhdV0(timescale: number, duration: number): number[] {
  // version 0, flags, creation, modification, timescale, duration, then the rest.
  return box('mvhd', [0, 0, 0, 0].concat(u32be(0), u32be(0), u32be(timescale), u32be(duration), zeros(80)));
}

function mvhdV1(timescale: number, durationHi: number, durationLo: number): number[] {
  return box(
    'mvhd',
    [1, 0, 0, 0].concat(zeros(8), zeros(8), u32be(timescale), u32be(durationHi), u32be(durationLo), zeros(80)),
  );
}

function readerOf(bytes: number[]): ByteReader {
  const data = Uint8Array.from(bytes);
  return (offset, length) => data.slice(offset, offset + length);
}

function durationOf(bytes: number[]): number | null {
  return mp4DurationMs(readerOf(bytes), bytes.length);
}

const FTYP = box('ftyp', ascii('M4A ').concat(u32be(0), ascii('isomM4A ')));

describe('v0_31_17 mp4DurationMs', () => {
  it('reads mvhd from a moov after the audio, the layout MediaRecorder writes', () => {
    // 6.40 s at the 2026-10-02 run's figure, in a 1000-unit timescale.
    const file = FTYP.concat(box('mdat', zeros(500)), box('moov', mvhdV0(1000, 6400).concat(box('trak', zeros(20)))));
    expect(durationOf(file)).toBe(6400);
  });

  it('reads a moov placed before the audio', () => {
    const file = FTYP.concat(box('moov', mvhdV0(16000, 32000)), box('mdat', zeros(64)));
    expect(durationOf(file)).toBe(2000);
  });

  it('finds mvhd when it is not moov`s first child', () => {
    const file = FTYP.concat(box('moov', box('udta', zeros(12)).concat(mvhdV0(44100, 44100 * 3))));
    expect(durationOf(file)).toBe(3000);
  });

  it('steps over a 64-bit mdat', () => {
    const file = FTYP.concat(largeBox('mdat', zeros(40)), box('moov', mvhdV0(1000, 4460)));
    expect(durationOf(file)).toBe(4460);
  });

  it('reads a version-1 mvhd (64-bit duration)', () => {
    const file = FTYP.concat(box('moov', mvhdV1(1000, 0, 125000)));
    expect(durationOf(file)).toBe(125000);
  });

  it('is null for a file with no moov, one cut short, or a zero timescale', () => {
    expect(durationOf(FTYP.concat(box('mdat', zeros(32))))).toBeNull();
    const whole = FTYP.concat(box('mdat', zeros(32)), box('moov', mvhdV0(1000, 6400)));
    expect(durationOf(whole.slice(0, whole.length - 30))).toBeNull();
    expect(durationOf(FTYP.concat(box('moov', mvhdV0(0, 6400))))).toBeNull();
    expect(mp4DurationMs(readerOf([]), 0)).toBeNull();
  });

  it('is null when the mvhd says the length is unknown', () => {
    expect(durationOf(FTYP.concat(box('moov', mvhdV0(1000, 0xffffffff))))).toBeNull();
  });

  it('is null for a WAV', () => {
    const wav = ascii('RIFF').concat(u32be(36), ascii('WAVEfmt '), zeros(40));
    expect(durationOf(wav)).toBeNull();
  });
});

describe('v0_31_17 memoDurationMs', () => {
  it('saves the file`s own length over the recorder`s when they differ', () => {
    // The 2026-10-02 memo: recorder 4460, m4a 6.40 s.
    expect(memoDurationMs(6400, 4460)).toBe(6400);
  });

  it('falls back to the recorder when the file could not be read', () => {
    expect(memoDurationMs(null, 4460)).toBe(4460);
    expect(memoDurationMs(0, 4460)).toBe(4460);
    expect(memoDurationMs(Number.NaN, 4460.4)).toBe(4460);
  });

  it('is 0 when neither is usable', () => {
    expect(memoDurationMs(null, undefined)).toBe(0);
    expect(memoDurationMs(null, null)).toBe(0);
    expect(memoDurationMs(null, Number.POSITIVE_INFINITY)).toBe(0);
  });
});
