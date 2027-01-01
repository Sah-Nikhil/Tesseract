import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { startOfDay } from '@/lib/timeline-filter';

/** Local midnight of today. Moves on by itself at midnight, and when the app comes back to the front. */
export function useToday(): number {
  const [today, setToday] = useState(() => startOfDay(Date.now()));
  useEffect(() => {
    const look = () => setToday(startOfDay(Date.now()));
    const timer = setInterval(look, 30_000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') look();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, []);
  return today;
}
