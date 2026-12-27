import { Ionicons } from '@expo/vector-icons';

import { Button } from '@/components/ui/button';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { useTokens } from '@/hooks/use-tokens';
import type { OnboardingPlace, TourPart } from '@/lib/onboarding';
import { OnboardingFrame } from './frame';
import { SHARE_BEATS, SHARE_STILL, ShareDemo } from './share-demo';
import { useDemo } from './use-demo';

function PlayAgain({ shown, onPress }: { shown: boolean; onPress: () => void }) {
  const tokens = useTokens();
  if (!shown) return null;
  return (
    <PressableSurface onPress={onPress} accessibilityLabel="Play again" scaleTo={0.9} className="h-[44px] w-[44px] items-center justify-center">
      <Ionicons name="refresh" size={20} color={tokens['muted-foreground']} />
    </PressableSurface>
  );
}

export interface TourPageProps {
  part: TourPart;
  /** The place in the first run, or nothing on a replay from Settings. */
  place?: OnboardingPlace;
  onBack: () => void;
  onNext: () => void;
  onSkip?: () => void;
  nextLabel?: string;
}

/** v0.46: one demo of the tour. The same page in the first run and from Settings → About. Give it a
 *  `key` per part, so that each demo starts from its own beginning. */
export function TourPage({ part: _part, place, onBack, onNext, onSkip, nextLabel = 'Continue' }: TourPageProps) {
  const demo = useDemo(SHARE_BEATS, SHARE_STILL);
  return (
    <OnboardingFrame
      place={place}
      onBack={onBack}
      aside={onSkip ? { label: 'Skip tour', onPress: onSkip } : undefined}
      title="Save from any app"
      titleRight={<PlayAgain shown={demo.canPlay && !demo.playing} onPress={demo.play} />}
      footer={<Button label={nextLabel} variant="lead" size="lg" block onPress={onNext} />}
    >
      <ShareDemo demo={demo} />
    </OnboardingFrame>
  );
}
