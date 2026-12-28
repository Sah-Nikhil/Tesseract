import { useFocusEffect } from 'expo-router';
import { useCallback, useRef } from 'react';
import type { NativeScrollEvent, NativeSyntheticEvent } from 'react-native';

import { setBarSmall } from '@/lib/bar-small';

/** How far a list is scrolled before the section pill shrinks. */
const AFTER = 28;

/**
 * v0.45.1: shrinks the pill in the top bar to the open section's name while this list is scrolled down.
 * Spread it on the list. Only the list on screen decides: the others stay mounted under it. A list that
 * is taken away and drawn again (a folder opened and closed) must sit in a component of its own, or this
 * keeps the old place.
 */
export function useShrinkOnScroll() {
  const scrolled = useRef(false);
  useFocusEffect(
    useCallback(() => {
      setBarSmall(scrolled.current);
      return () => setBarSmall(false);
    }, []),
  );
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrolled.current = e.nativeEvent.contentOffset.y > AFTER;
    setBarSmall(scrolled.current);
  }, []);
  return { onScroll, scrollEventThrottle: 32 };
}
