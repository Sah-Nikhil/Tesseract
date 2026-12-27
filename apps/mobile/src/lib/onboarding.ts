// v0.46: where someone is in the phone's first run, as pure functions so jest can reach them.
//
// Five steps, one of them (the tour) in parts. The scanner is not a step of its own: it is the
// pairing screen, opened from `connect`, and only a successful pairing moves on to `talk`.

export type OnboardingStep = 'welcome' | 'tour' | 'connect' | 'talk' | 'set';
export const ONBOARDING_STEPS: readonly OnboardingStep[] = ['welcome', 'tour', 'connect', 'talk', 'set'];

/** The tour's demos, in order. The other three (a Thought, a voice memo, Search) show the
 *  three-section layout, so they join once that is in (`docs/plans/v0.46-mobile-onboarding.md`). */
export type TourPart = 'share';
export const TOUR_PARTS: readonly TourPart[] = ['share'];

export interface OnboardingPlace {
  step: OnboardingStep;
  /** Which part of the tour. 0 everywhere else. */
  part: number;
  /** `set` straight after the pairing, with `talk` left out: there is nothing to go back to. */
  direct?: boolean;
}

export const FIRST_PLACE: OnboardingPlace = { step: 'welcome', part: 0 };

const at = (step: OnboardingStep, part = 0): OnboardingPlace => ({ step, part });

/** Where Continue goes. `null` where Continue doesn't move within the flow: `connect` waits for a
 *  pairing, and `set` opens the app. */
export function nextPlace(p: OnboardingPlace, parts: number = TOUR_PARTS.length): OnboardingPlace | null {
  switch (p.step) {
    case 'welcome':
      return parts > 0 ? at('tour') : at('connect');
    case 'tour':
      return p.part + 1 < parts ? at('tour', p.part + 1) : at('connect');
    case 'talk':
      return at('set');
    case 'connect':
    case 'set':
      return null;
  }
}

/** Where Back goes. `null` at both beginnings: Welcome, and `talk`, because the phone is paired by
 *  then and the pages before it are done with. */
export function previousPlace(p: OnboardingPlace, parts: number = TOUR_PARTS.length): OnboardingPlace | null {
  switch (p.step) {
    case 'tour':
      return p.part > 0 ? at('tour', p.part - 1) : at('welcome');
    case 'connect':
      return parts > 0 ? at('tour', parts - 1) : at('welcome');
    case 'set':
      return p.direct ? null : at('talk');
    case 'welcome':
    case 'talk':
      return null;
  }
}

/** The dots: which one is current, and how much of it is filled (the tour fills part by part). */
export function placeProgress(p: OnboardingPlace, parts: number = TOUR_PARTS.length): { index: number; fill: number } {
  return {
    index: ONBOARDING_STEPS.indexOf(p.step),
    fill: p.step === 'tour' && parts > 0 ? (p.part + 1) / parts : 1,
  };
}

/** After a pairing made from the flow: the languages and AI level if this phone never answered them. */
export function placeAfterPairing(setupPending: boolean): OnboardingPlace {
  return setupPending ? at('talk') : { ...at('set'), direct: true };
}
