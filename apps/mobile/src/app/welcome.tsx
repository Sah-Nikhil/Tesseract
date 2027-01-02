import { useCallback, useEffect } from 'react';
import { BackHandler } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';

import { ConnectPage } from '@/components/onboarding/connect-page';
import { SetPage } from '@/components/onboarding/set-page';
import { TalkPage } from '@/components/onboarding/talk-page';
import { TourPage } from '@/components/onboarding/tour';
import { WelcomePage } from '@/components/onboarding/welcome-page';
import { nextPlace, previousPlace, TOUR_PARTS } from '@/lib/onboarding';
import { goToPlace, setOnboardingOpen, useOnboardingPlace } from '@/lib/onboarding-store';

/**
 * v0.46: the phone's first run (`docs/plans/v0.46-mobile-onboarding.md`). `PairingGate` sends a phone
 * here that has never been paired; one that was paired before goes straight to the scanner.
 *
 * One route for five steps, so Back is a step back and not a screen back. The scanner is `/pairing`,
 * opened on top of the connect step; a successful pairing there sets the next step and comes back.
 */
export default function WelcomeScreen() {
  const router = useRouter();
  const place = useOnboardingPlace();

  useEffect(() => {
    setOnboardingOpen(true);
    return () => setOnboardingOpen(false);
  }, []);

  const back = previousPlace(place);
  const goBack = () => {
    if (back) goToPlace(back);
  };
  const goNext = () => {
    const next = nextPlace(place);
    if (next) goToPlace(next);
  };

  // Android's Back is the page's own Back. At either beginning it leaves the app, as it would anywhere.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        const to = previousPlace(place);
        if (!to) return false;
        goToPlace(to);
        return true;
      });
      return () => sub.remove();
    }, [place]),
  );

  switch (place.step) {
    case 'welcome':
      return <WelcomePage onNext={goNext} />;
    case 'tour': {
      const part = TOUR_PARTS[place.part] ?? TOUR_PARTS[0]!;
      return <TourPage key={part} part={part} place={place} onBack={goBack} onNext={goNext} onSkip={() => goToPlace({ step: 'connect', part: 0 })} />;
    }
    case 'connect':
      return <ConnectPage place={place} onBack={goBack} onScan={() => router.push('/pairing?onboarding=1')} />;
    case 'talk':
      return <TalkPage place={place} onNext={goNext} />;
    case 'set':
      return <SetPage place={place} onBack={back ? goBack : undefined} />;
  }
}
