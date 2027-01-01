import {
  FIRST_PLACE,
  nextPlace,
  ONBOARDING_STEPS,
  placeAfterPairing,
  placeProgress,
  previousPlace,
  type OnboardingPlace,
} from './onboarding';

const walk = (from: OnboardingPlace, step: (p: OnboardingPlace) => OnboardingPlace | null) => {
  const seen = [from];
  for (let p = step(from); p; p = step(p)) seen.push(p);
  return seen.map((p) => (p.step === 'tour' ? `tour${p.part}` : p.step));
};

describe('v0_46 the way through the phone onboarding', () => {
  it('v0_46 Continue goes through every tour part and stops at connect, which only a pairing leaves', () => {
    expect(walk(FIRST_PLACE, (p) => nextPlace(p, 4))).toEqual(['welcome', 'tour0', 'tour1', 'tour2', 'tour3', 'connect']);
  });

  it('v0_46 after pairing it goes on to the last step, and Continue there opens the app instead', () => {
    expect(walk(placeAfterPairing(true), (p) => nextPlace(p, 4))).toEqual(['talk', 'set']);
    expect(placeAfterPairing(false).step).toBe('set');
    expect(previousPlace(placeAfterPairing(false))).toBeNull();
  });

  it('v0_46 Back retraces the way, and never crosses the pairing', () => {
    expect(walk({ step: 'connect', part: 0 }, (p) => previousPlace(p, 4))).toEqual(['connect', 'tour3', 'tour2', 'tour1', 'tour0', 'welcome']);
    expect(walk({ step: 'set', part: 0 }, (p) => previousPlace(p, 4))).toEqual(['set', 'talk']);
  });

  it('v0_46 a tour with no parts is passed over both ways', () => {
    expect(nextPlace(FIRST_PLACE, 0)).toEqual({ step: 'connect', part: 0 });
    expect(previousPlace({ step: 'connect', part: 0 }, 0)).toEqual(FIRST_PLACE);
  });

  it('v0_46 the dots fill the tour part by part', () => {
    expect(placeProgress({ step: 'tour', part: 0 }, 4)).toEqual({ index: 1, fill: 0.25 });
    expect(placeProgress({ step: 'tour', part: 3 }, 4)).toEqual({ index: 1, fill: 1 });
    expect(ONBOARDING_STEPS.map((step) => placeProgress({ step, part: 0 }, 4).index)).toEqual([0, 1, 2, 3, 4]);
  });
});
