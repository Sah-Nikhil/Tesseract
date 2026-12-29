import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useRef, useState, useSyncExternalStore } from 'react';
import { FlatList } from 'react-native';

import { View } from '@/tw';
import { CapturedDays } from '@/components/home/captured-days';
import { DayStrip } from '@/components/home/day-strip';
import { MonthCard } from '@/components/home/month-card';
import { BottomFade } from '@/components/shell/frame';
import { ListLabel } from '@/components/shell/list-label';
import { useSectionTop } from '@/components/shell/section-bar';
import { GUTTER, VIEWS_BUTTON_CLEARANCE } from '@/components/shell/vault-views';
import { ObjectRow } from '@/components/ui/object-row';
import { RenameTitleDialog, renameTargetFor, type RenameTarget } from '@/components/ui/rename-title-dialog';
import { Text } from '@/components/ui/text';
import { getDb } from '@/db';
import { listTimeline } from '@/db/queries';
import { useToday } from '@/hooks/use-today';
import { homeTurn, subscribeHomeTurn } from '@/lib/home-day';
import { isRenamable, openRouteFor } from '@/lib/object-display';
import { addDays } from '@/lib/timeline-filter';

/** More than anyone captures in a day; an import can bring more, and the Timeline shows those. */
const DAY_LIMIT = 200;

// v0.45.1: the day the app opens on, and what was captured on it. Reminders go above the captures once
// the phone has them (v0.45, step 4).
export default function HomeScreen() {
  const router = useRouter();
  const top = useSectionTop();
  const today = useToday();
  // Null is "today", so an app left open over midnight moves on with it.
  const turn = useSyncExternalStore(subscribeHomeTurn, homeTurn, homeTurn);
  const [picked, setPicked] = useState<{ day: number; turn: number } | null>(null);
  const day = picked?.turn === turn ? picked.day : today;
  // Open for this turn only: a capture shows today, and the month closes with the day it was open on.
  const [monthTurn, setMonthTurn] = useState<number | null>(null);
  const monthOpen = monthTurn === turn;
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null);

  const { data: captured } = useQuery({
    queryKey: ['day', day],
    queryFn: async () => listTimeline(await getDb(), null, DAY_LIMIT, { from: day, to: addDays(day, 1) }),
  });
  const list = useRef<FlatList>(null);
  const pick = (next: number) => setPicked(next === today ? null : { day: next, turn });

  return (
    <View className="flex-1 bg-background">
      <FlatList
        ref={list}
        data={captured ?? []}
        keyExtractor={(o) => o.id}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: top, paddingHorizontal: GUTTER, paddingBottom: VIEWS_BUTTON_CLEARANCE }}
        ListHeaderComponent={
          <>
            <DayStrip
              day={day}
              today={today}
              monthOpen={monthOpen}
              onDay={pick}
              onToggleMonth={() => setMonthTurn(monthOpen ? null : turn)}
            />
            {monthOpen ? (
              <MonthCard
                day={day}
                today={today}
                onDay={(next) => {
                  pick(next);
                  setMonthTurn(null);
                }}
              />
            ) : null}
            {captured && captured.length > 0 ? <ListLabel first>Captured</ListLabel> : null}
          </>
        }
        ListFooterComponent={
          <CapturedDays
            day={day}
            today={today}
            onDay={(next) => {
              pick(next);
              setMonthTurn(null);
              list.current?.scrollToOffset({ offset: 0, animated: true });
            }}
          />
        }
        renderItem={({ item }) => (
          <ObjectRow
            object={item}
            onPress={() => router.push(openRouteFor(item.type, item.id))}
            onLongPress={() => isRenamable(item.type) && setRenameTarget(renameTargetFor(item))}
          />
        )}
        ListEmptyComponent={
          // Nothing until the day has been read, or every change of day would flash this.
          captured ? (
            <Text variant="body" className="py-2 text-muted-foreground">
              {day === today ? 'Nothing captured yet today.' : 'Nothing on this day.'}
            </Text>
          ) : null
        }
      />
      <BottomFade />
      <RenameTitleDialog target={renameTarget} onClose={() => setRenameTarget(null)} />
    </View>
  );
}
