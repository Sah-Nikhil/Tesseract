import type React from 'react';

import { Pressable, View } from '@/tw';
import { cn } from '@/lib/cn';

// RN port of shadcn/ui's chat Bubble (docs/components/base/bubble) — the web
// components are React DOM only, so this vendors the same anatomy + variant API
// onto the shared token palette (ADR-0017), the way primitives.tsx already
// vendors shadcn-ish patterns. Skipped on purpose: BubbleReactions (no reactions
// in Tesseract's domain) and the `render` polymorphism (BubbleContent takes
// `onPress` instead — the RN idiom for "content that is a button").

export type BubbleVariant = 'default' | 'secondary' | 'muted' | 'tinted' | 'outline' | 'ghost' | 'destructive';
export type BubbleAlign = 'start' | 'end';

// v0.24 (ADR-0036): every filled variant gains the lit top edge that every other
// raised surface in the app carries. A bubble is the most-repeated object on the
// most-used screen — leaving it as a flat fill is what made the Stream read as a
// list of coloured rectangles rather than a column of physical cards.
//
// `default` deliberately does NOT become a cream fill despite `--primary` being
// cream: a column of full-brightness cream bubbles is the "flashlight in the face"
// case the accent rule in `button.tsx` exists to prevent. Own captures are the
// `secondary` variant, which is what CaptureBubble passes, drawn in `accent-subtle`
// since v0.35: a faint warm tint, so content stays warm while controls stay quiet.
const VARIANT_CLASSES: Record<BubbleVariant, string> = {
  default: 'bg-accent-subtle border-t border-hairline-top',
  // What YOU captured: warm, the colour of the light in this room.
  secondary: 'bg-accent-subtle border-t border-hairline-top',
  muted: 'bg-surface-raised border-t border-hairline-top',
  // What the DESKTOP said back. v0.24.1: this was `bg-accent-subtle`, and in the
  // dark theme `--accent-subtle` and `--secondary` are the SAME value (#393028) —
  // so an AI reply and your own capture rendered as identical fills and the two
  // voices in the Stream were indistinguishable. That collision is real in the
  // shared palette (ADR-0017) and is not mobile's to change, so the reply gets a
  // *neutral* surface instead of a second warm one: the machine speaking is cool
  // and quiet, you are warm. Hue does the work, not just lightness.
  tinted: 'bg-surface-raised border-l-2 border-l-accent-text border-t border-t-hairline-top',
  outline: 'border border-hairline-top bg-transparent',
  ghost: '',
  destructive: 'bg-danger-subtle border-t border-hairline-top',
};

/** The sharp "tail" corner sits on the aligned side's *bottom* — the corner
 *  nearest where the message came from. v0.24 moved it from the top: a tail on
 *  the top corner points back up the scrollback, away from the composer the
 *  message was just typed into, which is backwards on every chat surface people
 *  already know. Radius is 20 to match the app's card language (`RADIUS.lg`),
 *  up from `rounded-2xl`'s 16. */
const ALIGN_CLASSES: Record<BubbleAlign, string> = {
  start: 'self-start rounded-[20px] rounded-bl-md',
  end: 'self-end rounded-[20px] rounded-br-md',
};

export function Bubble({
  variant = 'default',
  align = 'start',
  className,
  children,
}: {
  variant?: BubbleVariant;
  align?: BubbleAlign;
  className?: string;
  children: React.ReactNode;
}) {
  // Bubbles size to content, capped at 90% of the container (v0.35; 80% left a fifth of
  // the screen unused and made transcripts tall); the ghost variant is unframed and spans the full width.
  // v0.24: padding opened from px-3 py-2 to px-3.5 py-2.5 — the larger corner
  // radius eats into the visual padding at the corners, so the old values left
  // text looking crowded against a 20px curve.
  const frame = variant === 'ghost' ? 'w-full' : `px-3.5 py-2.5 max-w-[90%] ${VARIANT_CLASSES[variant]}`;
  return <View className={cn(ALIGN_CLASSES[align], frame, className)}>{children}</View>;
}

export function BubbleContent({
  onPress,
  accessibilityLabel,
  className,
  children,
}: {
  onPress?: () => void;
  accessibilityLabel?: string;
  className?: string;
  children: React.ReactNode;
}) {
  if (onPress) {
    return (
      <Pressable onPress={onPress} accessibilityLabel={accessibilityLabel} className={className}>
        {children}
      </Pressable>
    );
  }
  return <View className={className}>{children}</View>;
}

/** Consecutive same-sender bubbles, tightened vertical rhythm — the group owns
 * the bottom margin its members would otherwise each carry. */
export function BubbleGroup({ className, children }: { className?: string; children: React.ReactNode }) {
  return <View className={cn('gap-0.5 mb-3', className)}>{children}</View>;
}
