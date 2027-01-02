import { useState } from 'react';
import { useRouter } from 'expo-router';

import { TourPage } from '@/components/onboarding/tour';
import { TOUR_PARTS } from '@/lib/onboarding';

/** v0.46: the tour alone, from Settings → About. Nothing in it reads or writes the phone's Vault. */
export default function TourScreen() {
  const router = useRouter();
  const [at, setAt] = useState(0);
  const last = at + 1 >= TOUR_PARTS.length;
  const part = TOUR_PARTS[at] ?? TOUR_PARTS[0]!;
  return (
    <TourPage
      key={part}
      part={part}
      nextLabel={last ? 'Done' : 'Continue'}
      onBack={() => (at > 0 ? setAt(at - 1) : router.back())}
      onNext={() => (last ? router.back() : setAt(at + 1))}
    />
  );
}
