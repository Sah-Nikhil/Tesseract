import {
  DOUBLE_TAP_SCALE,
  MAX_SCALE,
  MIN_SCALE,
  clampOffset,
  clampScale,
  fitContain,
  maxOffset,
} from './image-zoom';

describe('v0_20_7 clampScale', () => {
  it('holds the pinch inside [MIN_SCALE, MAX_SCALE]', () => {
    expect(clampScale(0.2)).toBe(MIN_SCALE);
    expect(clampScale(3)).toBe(3);
    expect(clampScale(99)).toBe(MAX_SCALE);
  });

  it('collapses a non-finite pinch factor to 1× rather than poisoning the offsets', () => {
    expect(clampScale(NaN)).toBe(MIN_SCALE);
    expect(clampScale(Infinity)).toBe(MIN_SCALE);
  });

  it('double-tap target is a legal scale', () => {
    expect(clampScale(DOUBLE_TAP_SCALE)).toBe(DOUBLE_TAP_SCALE);
  });
});

describe('v0_20_7 fitContain', () => {
  it('letterboxes a portrait photo in a landscape window', () => {
    // 1000x2000 into 400x800 → limited by height as well as width; ratio 0.4.
    expect(fitContain(1000, 2000, 400, 800)).toEqual({ width: 400, height: 800 });
  });

  it('pillarboxes a landscape photo in a portrait window', () => {
    // 2000x1000 into 400x800 → width-limited, ratio 0.2, so it does NOT fill height.
    expect(fitContain(2000, 1000, 400, 800)).toEqual({ width: 400, height: 200 });
  });

  it('never upscales beyond the box and stays zero until both sizes are known', () => {
    // onLayout and expo-image's onLoad land in either order; before both, no bounds.
    expect(fitContain(0, 0, 400, 800)).toEqual({ width: 0, height: 0 });
    expect(fitContain(1000, 2000, 0, 0)).toEqual({ width: 0, height: 0 });
  });
});

describe('v0_20_7 maxOffset', () => {
  it('is zero while the scaled content still fits — this is what disables panning at 1×', () => {
    expect(maxOffset(400, 400, 1)).toBe(0);
    expect(maxOffset(200, 400, 1)).toBe(0);
    // A pillarboxed photo at 1× has slack in the container but none of its own.
    expect(maxOffset(200, 400, 1.5)).toBe(0);
  });

  it('is half the overflow once the content is bigger than the container', () => {
    expect(maxOffset(400, 400, 2)).toBe(200); // 800 - 400, halved
    expect(maxOffset(200, 400, 4)).toBe(200); // 800 - 400, halved
  });
});

describe('v0_20_7 clampOffset', () => {
  it('pins a drag to the edge instead of letting the photo leave the screen', () => {
    expect(clampOffset(9999, 400, 400, 2)).toBe(200);
    expect(clampOffset(-9999, 400, 400, 2)).toBe(-200);
    expect(clampOffset(50, 400, 400, 2)).toBe(50);
  });

  it('snaps back to centre at 1×, so releasing a zoom re-centres for free', () => {
    expect(clampOffset(120, 400, 400, 1)).toBe(0);
    expect(clampOffset(-120, 400, 400, 1)).toBe(0);
  });

  it('treats a non-finite offset as centred', () => {
    expect(clampOffset(NaN, 400, 400, 2)).toBe(0);
  });
});
