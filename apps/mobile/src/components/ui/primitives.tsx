import { Ionicons } from '@expo/vector-icons'
import type React from 'react'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTokens } from '@/hooks/use-tokens'
import { Pressable, Text, View } from '@/tw'

// Shared UI primitives for the people surfaces (Home / People / Search).
// These capture the patterns those screens were each re-implementing: monogram
// avatars, screen + section headers, list rows, empty states, header buttons.
// Behaviour-preserving — styling matches what the screens had before extraction.

export type IoniconName = React.ComponentProps<typeof Ionicons>['name']

/** Common Ionicons tints. Icons take a raw color string, so these come from the
 *  shared palette's hex export rather than a CSS class — same tokens desktop uses,
 *  see `useTokens`. Hooks, not constants, because they follow the theme. */
export function useIconMuted(): string {
  return useTokens()['muted-foreground']
}

/** First letter of a name, uppercased — the monogram fallback used everywhere. */
export function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?'
}

/** Earthy monogram backgrounds — sage, olive, clay, dust, mauve, teal-gray.
 *  Mid-dark tones so a near-white monogram reads in both themes. */
export const AVATAR_TINTS = ['#7c9082', '#8a9a5b', '#b08968', '#6b7f8c', '#9a8c98', '#5f7470']

/** Stable per-name tint, so a person keeps the same color across the app. */
export function tintFor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0
  return AVATAR_TINTS[h % AVATAR_TINTS.length]
}

/** Monogram avatar. `size` is the diameter in px; shape controls the corner.
 *  `tint` derives a stable earthy background from the name (vs the flat accent).
 *  `textClassName` overrides the auto-scaled monogram size (e.g. "text-lg"). */
export function Avatar({
  name,
  size = 40,
  shape = 'circle',
  tint = false,
  className,
  textClassName,
}: {
  name: string
  size?: number
  shape?: 'circle' | 'rounded' | 'square'
  tint?: boolean
  className?: string
  textClassName?: string
}) {
  const borderRadius = shape === 'circle' ? size / 2 : shape === 'rounded' ? 12 : 0
  return (
    <View
      className={`items-center justify-center ${tint ? '' : 'bg-accent'} ${className ?? ''}`}
      style={{
        height: size,
        width: size,
        borderRadius,
        ...(tint ? { backgroundColor: tintFor(name) } : null),
      }}
    >
      <Text
        className={`font-semibold ${tint ? '' : 'text-accent-foreground'} ${textClassName ?? ''}`}
        style={{
          ...(textClassName ? null : { fontSize: Math.round(size * 0.4) }),
          ...(tint ? { color: '#f5f5f5' } : null),
        }}
      >
        {initial(name)}
      </Text>
    </View>
  )
}

/** Tab-screen top bar. Pads the status bar / notch via the top safe-area inset so
 *  the header never clips under the phone's status bar (headerShown is false on the
 *  tab navigator, so each screen owns its own top padding). `right` holds actions. */
export function TabHeader({
  title,
  accessory,
  right,
  className,
}: {
  title: string
  /** Sits immediately after the title — for a status glyph that belongs to the
   *  screen's name rather than to its actions (v0.19.3: the Stream's sync dot). */
  accessory?: React.ReactNode
  right?: React.ReactNode
  className?: string
}) {
  const insets = useSafeAreaInsets()
  return (
    <View
      className={`flex-row items-center justify-between px-4 pb-3 border-b border-border ${className ?? ''}`}
      style={{ paddingTop: insets.top + 12 }}
    >
      <View className="flex-row items-center gap-2">
        <Text className="text-foreground text-lg font-semibold">{title}</Text>
        {accessory}
      </View>
      {right ? <View className="flex-row items-center gap-1">{right}</View> : null}
    </View>
  )
}

/** Screen title row: large title on the left, optional actions on the right. */
export function ScreenHeader({
  title,
  children,
  className,
}: {
  title: string
  children?: React.ReactNode
  className?: string
}) {
  return (
    <View className={`flex-row items-center justify-between ${className ?? ''}`}>
      <Text className="text-foreground text-2xl font-semibold">{title}</Text>
      {children ? <View className="flex-row items-center">{children}</View> : null}
    </View>
  )
}

/** Header icon button (bell / gear). `children` overlays a badge if needed. */
export function IconButton({
  icon,
  onPress,
  accessibilityLabel,
  size = 24,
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
  const iconColor = color ?? tokens.foreground
  return (
    <Pressable onPress={onPress} hitSlop={10} className="p-2" accessibilityLabel={accessibilityLabel}>
      <Ionicons name={icon} size={size} color={iconColor} />
      {children}
    </Pressable>
  )
}

/** Bold section header with an optional "See all" affordance. */
export function SectionHeader({ label, onSeeAll }: { label: string; onSeeAll?: () => void }) {
  return (
    <View className="flex-row items-center justify-between px-6 mb-3">
      <Text className="text-foreground text-xl font-bold">{label}</Text>
      {onSeeAll && (
        <Pressable onPress={onSeeAll} hitSlop={8}>
          <Text className="text-muted-foreground text-xs font-semibold">See all</Text>
        </Pressable>
      )}
    </View>
  )
}

/** Small uppercase overline label, e.g. result group headers in Search. */
export function OverlineLabel({ label, className }: { label: string; className?: string }) {
  return (
    <Text className={`text-muted-foreground text-xs uppercase tracking-wide ${className ?? ''}`}>
      {label}
    </Text>
  )
}

/** Avatar + name + subtitle + trailing slot. Defaults the trailing to a chevron.
 *  `divider` toggles the bottom hairline used in list contexts. */
export function PersonRow({
  name,
  subtitle,
  onPress,
  trailing,
  divider,
  tint,
  className,
}: {
  name: string
  subtitle?: string
  onPress?: () => void
  trailing?: React.ReactNode
  divider?: boolean
  tint?: boolean
  className?: string
}) {
  const iconMuted = useIconMuted()
  return (
    <Pressable
      onPress={onPress}
      className={`flex-row items-center gap-3 py-3 ${divider ? 'border-b border-muted/30' : ''} ${className ?? ''}`}
    >
      <Avatar name={name} size={40} tint={tint} />
      <View className="flex-1">
        <Text className="text-foreground text-base" numberOfLines={1}>
          {name}
        </Text>
        {subtitle ? <Text className="text-muted-foreground text-xs">{subtitle}</Text> : null}
      </View>
      {trailing === undefined ? (
        <Ionicons name="chevron-forward" size={18} color={iconMuted} />
      ) : (
        trailing
      )}
    </Pressable>
  )
}

/** Renders `text` with every (case-insensitive) occurrence of `query` emphasized.
 *  Falls back to plain text when there's no query. */
export function Highlight({
  text,
  query,
  className,
  highlightClassName = 'text-foreground font-semibold',
  numberOfLines,
}: {
  text: string
  query: string
  className?: string
  highlightClassName?: string
  numberOfLines?: number
}) {
  const q = query.trim()
  if (!q) {
    return (
      <Text className={className} numberOfLines={numberOfLines}>
        {text}
      </Text>
    )
  }
  // Split on the query, case-insensitively, preserving the original casing.
  const lower = text.toLowerCase()
  const needle = q.toLowerCase()
  const parts: { text: string; match: boolean }[] = []
  let i = 0
  while (i < text.length) {
    const found = lower.indexOf(needle, i)
    if (found === -1) {
      parts.push({ text: text.slice(i), match: false })
      break
    }
    if (found > i) parts.push({ text: text.slice(i, found), match: false })
    parts.push({ text: text.slice(found, found + needle.length), match: true })
    i = found + needle.length
  }
  return (
    <Text className={className} numberOfLines={numberOfLines}>
      {parts.map((p, idx) =>
        p.match ? (
          <Text key={idx} className={highlightClassName}>
            {p.text}
          </Text>
        ) : (
          p.text
        ),
      )}
    </Text>
  )
}

/** Centered icon + message, for loading / empty / idle states. */
export function EmptyState({
  icon,
  message,
  iconSize = 40,
  iconColor,
  className,
}: {
  icon: IoniconName
  message: string
  iconSize?: number
  iconColor?: string
  className?: string
}) {
  // Default lives here, not in the destructuring above — the fallback is a hook
  // call now (it follows the theme), and a default parameter can't be one.
  const iconMuted = useIconMuted()
  return (
    <View className={`items-center ${className ?? ''}`}>
      <Ionicons name={icon} size={iconSize} color={iconColor ?? iconMuted} />
      <Text className="text-muted-foreground text-sm mt-3 text-center">{message}</Text>
    </View>
  )
}
