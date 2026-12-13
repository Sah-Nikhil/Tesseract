// The Timeline's date filter, as a sheet (v0.24.10).
//
// WHY A SHEET AND NOT A ROUTE. A filter is a modifier on the list you are looking
// at, so the list should still be there while you choose — a pushed screen hides
// the thing the choice is about, and undoing a wrong pick costs a back-navigation.
// The app already has the primitive (`ui/sheet.tsx`, gorhom's `BottomSheetModal`
// portalled from the app root), so this adds no route, no header and no back
// handling. The trailing header button is the same `IconButton` in the same
// `ScreenHeader` `right` slot the Stream's Settings gear uses.
//
// WHY THE CALENDAR IS DRAWN HERE rather than `@react-native-community/
// datetimepicker`: that package has no range mode — it returns one date per
// invocation, so a range would be two OS dialogs stacked over this sheet — it is
// drawn by Android and so ignores the palette entirely (ADR-0036's whole point),
// and it ships native code, which would mean the next APK is the first thing that
// could reveal a linking problem — on a build that is already carrying v0.24.8's
// Browse grid unseen, so a launch failure would have two candidate causes.
//
// EVERY DATE CALCULATION IS IN `lib/timeline-filter.ts`, which imports nothing and
// is unit-tested. This file only decides what colour a cell is. Same split as
// `moldParse.ts`, `searchQuery.ts` and `collectionCounts.ts`, and for the same
// reason: this file imports gorhom and reanimated and jest cannot reach it.
//
// PRESETS APPLY AND CLOSE ON ONE TAP; a range needs Apply. That is not an
// inconsistency — the sheet closes exactly when the choice is complete, and a
// preset is complete the moment it is tapped. Making a preset wait for Apply would
// put a second tap on the common case to make the rare case look symmetrical.

import { useState } from 'react';

import { View } from '@/tw';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/primitives';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { Sheet } from '@/components/ui/sheet';
import { RADIUS } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import {
  ALL_FILTER,
  PRESETS,
  WEEKDAY_INITIALS,
  completedSpan,
  dayState,
  formatSpan,
  isFiltered,
  monthGrid,
  pickDay,
  shiftMonth,
  startOfDay,
  type DayState,
  type DraftSpan,
  type TimelineFilter,
} from '@/lib/timeline-filter';

const CELL_H = 40;
const DISC = 34;

/**
 * Mounted only while open — the `RenameTitleDialog` / `SyncDetailSheet` pattern.
 *
 * It is what lets the state below be seeded by a lazy `useState` initialiser
 * instead of an effect: the React Compiler's lint rejects a synchronous
 * `setState` inside an effect outright, and this component needs to read both the
 * current filter and the clock at the moment it opens.
 */
export function TimelineFilterSheet({
  open,
  filter,
  onApply,
  onClose,
}: {
  open: boolean;
  filter: TimelineFilter;
  onApply: (next: TimelineFilter) => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return <FilterSheetBody filter={filter} onApply={onApply} onClose={onClose} />;
}

function FilterSheetBody({
  filter,
  onApply,
  onClose,
}: {
  filter: TimelineFilter;
  onApply: (next: TimelineFilter) => void;
  onClose: () => void;
}) {
  // Read at open, in a lazy initialiser — `Date.now()` in render is an impure
  // call the React Compiler rejects (see `SyncStatusDot`'s `useNow`). A sheet
  // does not outlive a day, so this never needs to tick.
  const [now] = useState(() => Date.now());
  const [today] = useState(() => startOfDay(Date.now()));

  // Seeded from the filter that is actually in force, so reopening the sheet
  // shows you what you picked rather than a blank calendar.
  const [draft, setDraft] = useState<DraftSpan | null>(() =>
    filter.kind === 'span' ? { startDay: filter.span.startDay, endDay: filter.span.endDay } : null,
  );
  const [cursor, setCursor] = useState(() => {
    const anchor = filter.kind === 'span' ? filter.span.startDay : now;
    const d = new Date(anchor);
    return { year: d.getFullYear(), month: d.getMonth() };
  });

  const grid = monthGrid(cursor.year, cursor.month);
  const ready = completedSpan(draft);

  const applyPreset = (preset: (typeof PRESETS)[number]['id']) => {
    onApply({ kind: 'preset', preset });
    onClose();
  };

  const applyRange = () => {
    if (ready === null) return;
    onApply({ kind: 'span', span: ready });
    onClose();
  };

  return (
    <Sheet open onClose={onClose} title="Filter by date">
      <View className="flex-row flex-wrap gap-2">
        {PRESETS.map((preset) => {
          const selected = filter.kind === 'preset' && filter.preset === preset.id;
          return (
            <Button
              key={preset.id}
              label={preset.label}
              size="sm"
              // `primary` is the app's framed pill (warm dark fill, cream text, lit
              // top edge). An unselected chip is `ghost` — which has no frame at
              // all — plus a raised fill, so it still reads as a target. The two
              // states differ in fill AND text weight, not in colour alone.
              variant={selected ? 'primary' : 'ghost'}
              className={selected ? undefined : 'bg-surface-raised'}
              onPress={() => {
                applyPreset(preset.id);
              }}
            />
          );
        })}
      </View>

      <View className="mt-5 mb-3 h-px bg-hairline-bottom" />

      <View className="mb-2 flex-row items-center justify-between">
        <Text variant="overline">Custom range</Text>
        <View className="flex-row items-center gap-1">
          <IconButton
            icon="chevron-back"
            size={18}
            accessibilityLabel="Previous month"
            onPress={() => {
              setCursor(shiftMonth(cursor.year, cursor.month, -1));
            }}
          />
          <IconButton
            icon="chevron-forward"
            size={18}
            accessibilityLabel="Next month"
            onPress={() => {
              setCursor(shiftMonth(cursor.year, cursor.month, 1));
            }}
          />
        </View>
      </View>

      <Text variant="bodyStrong" className="mb-2">
        {grid.label}
      </Text>

      <View className="flex-row">
        {WEEKDAY_INITIALS.map((initial, i) => (
          <View key={i} className="flex-1 items-center pb-1">
            <Text variant="caption">{initial}</Text>
          </View>
        ))}
      </View>

      {grid.weeks.map((week, wi) => (
        <View key={wi} className="flex-row">
          {week.map((cell, ci) => (
            <DayCell
              key={ci}
              day={cell}
              state={cell === null ? 'none' : dayState(draft, cell)}
              isToday={cell !== null && cell === today}
              future={cell !== null && cell > today}
              onPress={() => {
                if (cell !== null) setDraft(pickDay(draft, cell));
              }}
            />
          ))}
        </View>
      ))}

      {/* The footer always says something. Half-picked is a real state the user
          can sit in, and a disabled Apply with no explanation beside it is the
          shape of bug this repo has shipped before — a UI whose only exit is
          something the user cannot see. */}
      <Text variant="caption" className="mt-3">
        {ready !== null
          ? formatSpan(ready, now)
          : draft !== null
            ? 'Now pick the other end of the range.'
            : 'Tap a day, then tap another to close the range.'}
      </Text>

      <View className="mt-4 flex-row justify-end gap-2">
        {isFiltered(filter) ? (
          <Button
            label="Clear"
            variant="ghost"
            onPress={() => {
              onApply(ALL_FILTER);
              onClose();
            }}
          />
        ) : null}
        <Button label="Apply" icon="checkmark" disabled={ready === null} onPress={applyRange} />
      </View>
    </Sheet>
  );
}

function DayCell({
  day,
  state,
  isToday,
  future,
  onPress,
}: {
  day: number | null;
  state: DayState;
  isToday: boolean;
  /** Dimmed and inert. Nothing can be captured later than now, so a future range
   *  can only ever be empty — and an empty result the user chose by accident is
   *  indistinguishable from a sync failure. */
  future: boolean;
  onPress: () => void;
}) {
  const tokens = useTokens();

  if (day === null) return <View className="flex-1" style={{ height: CELL_H }} />;

  const endpoint = state === 'start' || state === 'end' || state === 'single';
  // The band is on the FULL-WIDTH cell and the disc is inside it, which is what
  // makes the highlight continuous across a week instead of a row of separate
  // pills with gaps between them. Only the outer ends are rounded.
  const banded = state === 'between' || state === 'start' || state === 'end';
  const label = new Date(day).getDate();

  return (
    <PressableSurface
      onPress={onPress}
      disabled={future}
      scaleTo={0.88}
      accessibilityLabel={new Date(day).toLocaleDateString(undefined, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })}
      className="flex-1"
      style={{ height: CELL_H }}
    >
      <View
        style={{
          flex: 1,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: banded ? tokens['accent-subtle'] : 'transparent',
          borderTopLeftRadius: state === 'start' ? RADIUS.pill : 0,
          borderBottomLeftRadius: state === 'start' ? RADIUS.pill : 0,
          borderTopRightRadius: state === 'end' ? RADIUS.pill : 0,
          borderBottomRightRadius: state === 'end' ? RADIUS.pill : 0,
        }}
      >
        <View
          style={{
            width: DISC,
            height: DISC,
            borderRadius: DISC / 2,
            alignItems: 'center',
            justifyContent: 'center',
            // Cream fill, on a 34px target — inside the size guard in
            // `button.tsx`'s header, where cream reads as a light rather than a
            // slab.
            backgroundColor: endpoint ? tokens.primary : 'transparent',
            // Today is a hairline ring, not a second fill: two filled states in
            // one grid and neither reads as the selection.
            borderWidth: isToday && !endpoint ? 1 : 0,
            borderColor: tokens.border,
          }}
        >
          <Text
            variant="label"
            style={{
              color: endpoint
                ? tokens['primary-foreground']
                : future
                  ? tokens['muted-foreground']
                  : tokens.foreground,
              opacity: future ? 0.5 : 1,
            }}
          >
            {label}
          </Text>
        </View>
      </View>
    </PressableSurface>
  );
}
