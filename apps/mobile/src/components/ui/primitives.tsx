import { Ionicons } from '@expo/vector-icons'
import type React from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import { useTokens } from '@/hooks/use-tokens'
import { View } from '@/tw'
import { cn } from '@/lib/cn'
import { PressableSurface, hitSlopFor } from './pressable-surface'
import { Text } from './text'

// What's left of the primitives the Diktafone fork arrived with.
//
// v0.24 (ADR-0036) removed the dead half outright rather than restyling it:
// `Avatar` / `AVATAR_TINTS` / `tintFor` / `initial` / `PersonRow` were the fork's
// "people surfaces" (Home / People / Search) — Tesseract has no people surfaces
// and never called them, and `AVATAR_TINTS` was a THIRD hardcoded palette living
// alongside the real one (see KNOWN_ISSUES § "Dead Diktafone leftovers still hold
// a third palette"). `ScreenHeader`, `SectionHeader`, `OverlineLabel` and
// `Highlight` were likewise never referenced; the first three are now roles in
// `screen-header.tsx` / `text.tsx`.
//
// `TabHeader` is gone too, but that one WAS used — Stream, Notes and Timeline all
// called it. It is superseded by `screen-header.tsx`'s `ScreenHeader`, which also
// absorbs the four hand-rolled `insets.top + 12` headers it never covered. Its
// `accessory` prop survives by name there, deliberately: it is the seam the sync
// dot slots into.

export type IoniconName = React.ComponentProps<typeof Ionicons>['name']

/** Common Ionicons tints. Icons take a raw color string, so these come from the
 *  shared palette's hex export rather than a CSS class — same tokens desktop uses,
 *  see `useTokens`. Hooks, not constants, because they follow the theme. */
export function useIconMuted(): string {
  return useTokens()['muted-foreground']
}

/** Header icon button (gear / bell). `children` overlays a badge if needed. */
export function IconButton({
  icon,
  onPress,
  accessibilityLabel,
  size = 22,
  color,
  children,
}: {
  icon: IoniconName
  onPress: () => void
  accessibilityLabel?: string
  size?: number
  color?: string
  children?: React.ReactNode
}) {
  const tokens = useTokens()
  const iconColor = color ?? tokens['muted-foreground']
  return (
    <PressableSurface
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      scaleTo={0.9}
      // A backed circle rather than a bare glyph, matching the back affordance in
      // `ScreenHeader`: on a dark ground an unbacked icon in a corner reads as
      // decoration and gives no clue where its hit area is. 36dp drawn, 48dp hit.
      hitSlop={hitSlopFor(36)}
      className="h-[36px] w-[36px] items-center justify-center rounded-full bg-surface-raised"
    >
      <Ionicons name={icon} size={size} color={iconColor} />
      {children}
    </PressableSurface>
  )
}

/** Centered icon + message, for loading / empty / idle states.
 *
 *  v0.24: the icon sits in a soft raised disc instead of floating loose. An
 *  unbacked 40px glyph in the middle of a near-black screen reads as a rendering
 *  failure — the disc is what makes an empty state look deliberate. */
export function EmptyState({
  icon,
  message,
  hint,
  iconSize = 26,
  iconColor,
  className,
  style,
}: {
  icon: IoniconName
  message: string
  /** Second line, quieter — what to DO about the emptiness. An empty state that
   *  only names the void is a dead end. */
  hint?: string
  iconSize?: number
  iconColor?: string
  className?: string
  /** MUST be forwarded to the root, and is not optional plumbing: when this is
   *  an `inverted` FlatList's `ListEmptyComponent`, VirtualizedList clones it
   *  with the list's `scaleY: -1` counter-transform passed through **`style`**.
   *  Swallow it and the empty state renders upside down — which is exactly what
   *  happens if a future refactor drops this prop as unused. */
  style?: StyleProp<ViewStyle>
}) {
  // Default lives here, not in the destructuring above — the fallback is a hook
  // call now (it follows the theme), and a default parameter can't be one.
  const iconMuted = useIconMuted()
  return (
    <View className={cn('items-center px-8', className)} style={style}>
      <View className="mb-4 h-14 w-14 items-center justify-center rounded-full bg-surface-raised">
        <Ionicons name={icon} size={iconSize} color={iconColor ?? iconMuted} />
      </View>
      <Text variant="bodyStrong" className="text-center">
        {message}
      </Text>
      {hint ? (
        <Text variant="caption" className="mt-1.5 text-center">
          {hint}
        </Text>
      ) : null}
    </View>
  )
}
