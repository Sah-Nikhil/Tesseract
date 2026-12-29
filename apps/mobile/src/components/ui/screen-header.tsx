// The app's only header (ADR-0036).
//
// It replaces five things that were all the same header written five times:
// `TabHeader` (Stream, Notes, Timeline) and four hand-rolled `paddingTop:
// insets.top + 12` rows in Browse's drill-in, Settings, and the note / memo /
// image detail screens. They disagreed about title size, back-affordance (a
// `chevron-back` plus the word "Back" in one place, a bare `arrow-back` in three
// others) and whether there was a bottom border at all.
//
// The border is gone on purpose. A hard `border-b` across the top of a screen cuts
// the bloom in half and puts a hairline exactly where the light is brightest —
// the header now sits *in* the light rather than on top of a panel. Content
// scrolling under it is separated by the light falling off, not by a rule.
//
// The root Stack sets `headerShown: false` app-wide and that stays true: every
// screen owns its own top inset. This is the component that makes that one
// decision instead of five.

import type { ReactNode } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { cn } from '@/lib/cn';
import { useTokens } from '@/hooks/use-tokens';
import { PressableSurface, hitSlopFor } from './pressable-surface';
import { Text } from './text';

export interface ScreenHeaderProps {
  title: string;
  /** Small tracked label above the title. Names the region a `hero` title can't
   *  afford to spell out. */
  eyebrow?: string;
  /** Sits immediately after the title — a status glyph belonging to the screen's
   *  name rather than to its actions. This is the seam the Stream's sync dot
   *  slots into, and it is why `SyncStatusDot` needs no screen of its own. */
  accessory?: ReactNode;
  /** Trailing actions. */
  right?: ReactNode;
  /** Renders a back affordance. Pass `router.back` — the header deliberately
   *  doesn't import the router, so it stays renderable in isolation. */
  onBack?: () => void;
  /** `hero` is display-scale, for the screen a tab is *about*. At most one
   *  screen in a stack should use it; if two do, neither reads as the subject. */
  variant?: 'default' | 'hero';
  /** Lines the title may wrap to. A tab's name is one word and stays on one line;
   *  a detail screen's title is the Object's own, often a sentence, and cutting it
   *  to one line put "…re-transcriptio…" on the one screen meant to show all of
   *  it while the Timeline row above it wrapped to two. */
  titleLines?: number;
  /** Where a one-line title is cut. Folder and tag names often share a long prefix
   *  ("Research - 2025 Q1", "Research - 2025 Q2"), so their screens cut the middle and
   *  keep the end that tells them apart. Android honours `middle` only on one line. */
  titleEllipsize?: 'tail' | 'middle';
  className?: string;
  /** Where the header starts, when something other than the status bar is above it: a
   *  folder opened inside the Vault sits under the floating section bar. */
  top?: number;
}

export function ScreenHeader({
  title,
  eyebrow,
  accessory,
  right,
  onBack,
  variant = 'default',
  titleLines = 1,
  titleEllipsize = 'tail',
  className,
  top,
}: ScreenHeaderProps) {
  const insets = useSafeAreaInsets();
  const tokens = useTokens();

  return (
    <View
      className={cn('px-4 pb-3', className)}
      style={{ paddingTop: top ?? insets.top + 12 }}
    >
      {onBack ? (
        <PressableSurface
          onPress={onBack}
          accessibilityLabel="Go back"
          scaleTo={0.9}
          // A round target rather than a bare glyph: on a dark ground an
          // unbacked 22px arrow in the top corner has no apparent hit area, and
          // this is the most-tapped control in the app. Px, not `h-9`: see
          // `hitSlopFor` for why `h-9` was 31.5dp here.
          hitSlop={hitSlopFor(36)}
          className="mb-3 h-[36px] w-[36px] items-center justify-center rounded-full bg-secondary"
        >
          <Ionicons name="chevron-back" size={20} color={tokens.foreground} />
        </PressableSurface>
      ) : null}

      {/* The eyebrow sits above the WHOLE row, not just above the title (v0.24.2).
          It used to be inside the left column, which forced the row to align its
          two sides by their bottom edges (`items-end`) plus a hand-tuned `pb-1` on
          the actions — and that is not a centring rule, it is a fudge. Bottom-
          aligning a 36px round button to a 38px `display` line box, then lifting it
          4px, left the Stream's Settings button and Notes' "New" button visibly
          high against their titles, and by *different* amounts because the two
          titles are different sizes.

          With the eyebrow lifted out, the title and the actions are the only two
          things in the row, so they can simply share a centre line. No screen
          currently passes `eyebrow` and `right` together; if one ever does, this is
          still the right relationship. */}
      {eyebrow ? (
        <Text variant="overline" className="mb-1">
          {eyebrow}
        </Text>
      ) : null}

      {/* v0.30.4: skipped when there is nothing to put in it. The note screen passes
          `title=""` (its title is an editable field below), and an empty `title`
          Text still takes a full title line box — the gap between "NOTE" and the
          note's name that the memo screen, with a real title, didn't have. */}
      {title || accessory || right ? (
        <View className="flex-row items-center justify-between">
          <View className="flex-1 flex-row items-center gap-2">
            <Text
              variant={variant === 'hero' ? 'display' : 'title'}
              numberOfLines={titleLines}
              ellipsizeMode={titleLines === 1 ? titleEllipsize : 'tail'}
              className="flex-shrink"
            >
              {title}
            </Text>
            {accessory}
          </View>

          {right ? (
            // Optical, not geometric: a hero title is one capital and then lowercase, so its
            // ink sits lower than its cap height's centre, and an action centred on the line
            // box read as high. 3dp is the gap between the two centres, measured on Notes.
            <View
              className="ml-2 flex-row items-center gap-1"
              style={variant === 'hero' ? { transform: [{ translateY: 3 }] } : undefined}
            >
              {right}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
