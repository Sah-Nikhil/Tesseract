// Buttons (ADR-0036).
//
// THE ACCENT-DISCIPLINE RULE LIVES HERE, and it is the load-bearing decision of
// this whole visual system:
//
//   `--primary` in the dark theme is warm cream (#ffe0c2). It is a LIGHT, not a
//   brand fill. A full-width cream rectangle on a #111111 ground is a flashlight
//   in the face — it out-weighs every piece of content on the screen and makes
//   the app look like a landing page. So cream fills only ever appear on SMALL
//   targets (a send button, a 10px dot, an indicator), where the surface area is
//   small enough that the brightness reads as a light rather than a slab.
//
//   Wide CTAs take `secondary` (quiet) with `accent-text` and an `accent-border`
//   hairline. It still reads as an action, because a lit edge and warm text is
//   emphasis — it just doesn't shout.
//
//   v0.35: a screen's ONE main action is `lead`, on `accent-soft`. One per screen:
//   when every button is warm, warmth stops meaning anything.
//
// This is why the `accent` variant carries a size guard in its own doc comment
// rather than being the default: the app the references came from is a finance
// app with one action per screen, and this is a capture tool with ten.
//
// The pattern replaced: ~12 hand-rolled `bg-primary rounded-full px-3 py-1.5`
// pills across Settings, Notes, Browse, the pairing screen and both dialogs.

import type { ReactNode } from 'react';
import { Ionicons } from '@expo/vector-icons';

import { View } from '@/tw';
import { cn } from '@/lib/cn';
import { useTokens } from '@/hooks/use-tokens';
import type { IoniconName } from './primitives';
import { PressableSurface } from './pressable-surface';
import { RADIUS } from './surface';
import { Text } from './text';

export type ButtonVariant = 'primary' | 'lead' | 'accent' | 'ghost' | 'destructive';
export type ButtonSize = 'sm' | 'md' | 'lg';

const SIZES: Record<ButtonSize, { frame: string; icon: number; text: 'label' | 'bodyStrong' }> = {
  sm: { frame: 'px-3 py-1.5 gap-1.5', icon: 14, text: 'label' },
  md: { frame: 'px-4 py-2.5 gap-2', icon: 16, text: 'label' },
  lg: { frame: 'px-5 py-3.5 gap-2', icon: 18, text: 'bodyStrong' },
};

const VARIANTS: Record<ButtonVariant, { frame: string; text: string; icon: 'fg' | 'accent' | 'inverse' | 'danger' }> = {
  // The wide-CTA default. Warm dark fill + cream text + a lit top edge.
  primary: {
    frame: 'bg-secondary border border-accent-border',
    text: 'text-accent-text',
    icon: 'accent',
  },
  // The screen's one main action.
  lead: {
    frame: 'bg-accent-soft border border-hairline-top',
    text: 'text-accent-text',
    icon: 'accent',
  },
  // Cream fill. SMALL TARGETS ONLY — see the header. Anything wider than about a
  // 44px square belongs on `primary`.
  accent: { frame: 'bg-primary', text: 'text-primary-foreground', icon: 'inverse' },
  ghost: { frame: '', text: 'text-muted-foreground', icon: 'fg' },
  destructive: {
    frame: 'bg-danger-subtle border border-hairline-top',
    text: 'text-danger-text',
    icon: 'danger',
  },
};

export interface ButtonProps {
  label?: string;
  icon?: IoniconName;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  /** Fills the available width. Note this is exactly the case `accent` must not
   *  be used for — a full-width cream bar is the thing the header warns about. */
  block?: boolean;
  accessibilityLabel?: string;
  className?: string;
  children?: ReactNode;
}

export function Button({
  label,
  icon,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled = false,
  block = false,
  accessibilityLabel,
  className,
  children,
}: ButtonProps) {
  const tokens = useTokens();
  const v = VARIANTS[variant];
  const s = SIZES[size];

  const iconColor =
    v.icon === 'inverse'
      ? tokens['primary-foreground']
      : v.icon === 'danger'
        ? tokens['danger-text']
        : v.icon === 'accent'
          ? tokens['accent-text']
          : tokens.foreground;

  return (
    <PressableSurface
      onPress={onPress}
      disabled={disabled}
      accessibilityLabel={accessibilityLabel ?? label}
      // Small targets need less travel: 0.97 on a 32px control is a jitter, not
      // a press.
      scaleTo={size === 'sm' ? 0.94 : 0.97}
      // v0.30.4: a `sm` pill draws ~28dp tall, well under Android's 48dp target.
      // Padded vertically only — buttons sit side by side `gap-2` apart, and hit
      // areas that overlap sideways would send a tap near the edge to the neighbour.
      hitSlop={size === 'sm' ? { top: 8, bottom: 8 } : size === 'md' ? { top: 4, bottom: 4 } : undefined}
      className={cn('flex-row items-center justify-center', s.frame, v.frame, block ? 'w-full' : 'self-start', className)}
      style={{ borderRadius: RADIUS.pill, opacity: disabled ? 0.45 : 1 }}
    >
      {icon ? <Ionicons name={icon} size={s.icon} color={iconColor} /> : null}
      {label ? (
        <Text variant={s.text} className={v.text}>
          {label}
        </Text>
      ) : null}
      {children ? <View>{children}</View> : null}
    </PressableSurface>
  );
}
