// v0.46: the voice memo behind the AI level slider, as path strings for worklets. The strands are
// tangled at Fast and drawn into one clean line at Accurate, as on the desktop (`LevelSlider.tsx`).

export interface Strand {
  size: number;
  slow: number;
  fast: number;
  shiftA: number;
  shiftB: number;
  drift: number;
  lane: number;
}

const COUNT = 10;
export const STRANDS: readonly Strand[] = Array.from({ length: COUNT }, (_, i) => {
  // The same strands every time, from a fixed scatter rather than Math.random.
  const r = (n: number) => {
    const v = Math.sin(i * 127.1 + n * 311.7) * 43758.5453;
    return v - Math.floor(v);
  };
  return {
    size: 0.55 + r(1) * 0.45,
    slow: 3.2 + r(2) * 5.2,
    fast: 8 + r(3) * 9,
    shiftA: r(4) * 6.28,
    shiftB: r(5) * 6.28,
    drift: (r(6) - 0.5) * 0.9,
    lane: (i - (COUNT - 1) / 2) / ((COUNT - 1) / 2),
  };
});

/** How far a strand strays from the middle line, in dp. */
export const STRAY = 27;
/** Points across the whole width. Fewer than the desktop's: a frame here is also a phone's battery. */
const POINTS = 44;

/**
 * The strands between `from` and `to` of a slider `width` dp wide, at `seconds` of drift. The slider
 * draws the part before the bubble and the part after it in two colours, so nothing needs a clip.
 */
export function strandsPath(strands: readonly Strand[], width: number, mid: number, seconds: number, from: number, to: number): string {
  'worklet';
  let d = 'M0 0';
  if (width <= 0 || to - from < 1) return d;
  const steps = Math.max(2, Math.ceil((POINTS * (to - from)) / width));
  for (const s of strands) {
    for (let n = 0; n <= steps; n += 1) {
      const x = from + ((to - from) * n) / steps;
      // Never past 1, by however little: the power below would be NaN.
      const k = Math.min(1, x / width);
      const loose = STRAY * (1 - k) ** 1.35 * Math.min(1, k * 7 + 0.25);
      const wave = 0.62 * Math.sin(s.slow * k * 3 + s.shiftA + seconds * s.drift) + 0.38 * Math.sin(s.fast * k * 3 + s.shiftB - seconds * s.drift * 1.4);
      d += `${n === 0 ? 'M' : 'L'}${x.toFixed(1)} ${(mid + loose * s.size * wave + s.lane * 1.1 * (1 - k)).toFixed(1)}`;
    }
  }
  return d;
}
