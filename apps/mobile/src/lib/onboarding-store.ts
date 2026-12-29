import { useSyncExternalStore } from 'react';

import type { SpeechPreference } from '@tesseract/shared';

import { FIRST_PLACE, type OnboardingPlace } from './onboarding';

// v0.46: where the first run is. A module store and not the screen's own state, because two screens
// move it: `/welcome` by its buttons, and `/pairing`, which sets the next step before it goes back.
let place: OnboardingPlace = FIRST_PLACE;
const listeners = new Set<() => void>();

export function goToPlace(next: OnboardingPlace): void {
  place = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOnboardingPlace(): OnboardingPlace {
  return useSyncExternalStore(subscribe, () => place, () => place);
}

// --- Whether the first run is on screen or under it ------------------------------------------------
//
// Something shared from another app opens on top of whatever is there and then goes to the sections. In
// the middle of the first run it has to come back here instead: the sections aren't up yet.
let open = false;

export function setOnboardingOpen(is: boolean): void {
  open = is;
}

export function isOnboardingOpen(): boolean {
  return open;
}

// --- What was answered on "How do you talk?" ---------------------------------------------------
//
// Kept here and not read back from the AI setup record: applying a choice first checks the phone, which
// takes seconds, and until then the record still holds the previous one. Going back and on again in that
// time showed the older choice and applied it last.
export interface TalkAnswer {
  level?: SpeechPreference;
  languages?: string[];
  /** The choice being set up or already set up. From then on "Not now" would not be true any more. */
  setUp?: string;
}
let answer: TalkAnswer = {};

export function answerTalk(change: TalkAnswer): void {
  answer = { ...answer, ...change };
  for (const l of listeners) l();
}

export function useTalkAnswer(): TalkAnswer {
  return useSyncExternalStore(subscribe, () => answer, () => answer);
}

/**
 * Claims a choice for setting up. `null` when it is the one already being set up, so that going back and
 * on again doesn't do it twice. Otherwise call what it returns if the setup didn't happen: the choice
 * before it counts again, and the same one can be tried once more.
 */
export function claimTalkSetup(level: SpeechPreference, languages: readonly string[]): (() => void) | null {
  const choice = [level, ...languages].join(' ');
  const before = answer.setUp;
  if (choice === before) return null;
  answerTalk({ setUp: choice });
  return () => {
    // A newer choice is not this one's to take back.
    if (answer.setUp === choice) answerTalk({ setUp: before });
  };
}

// --- The launch screen has gone ---------------------------------------------------------------
//
// Welcome's logo starts from the very frame the splash leaves behind, so it has to know when that is.
// Nothing waits on it: Continue works from the first frame.
let launched = false;

export function markLaunched(): void {
  if (launched) return;
  launched = true;
  for (const l of listeners) l();
}

export function useLaunched(): boolean {
  return useSyncExternalStore(subscribe, () => launched, () => launched);
}
