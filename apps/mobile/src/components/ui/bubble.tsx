import type React from 'react';

import { Pressable, View } from '@/tw';

// RN port of shadcn/ui's chat Bubble (docs/components/base/bubble) — the web
// components are React DOM only, so this vendors the same anatomy + variant API
// onto the shared token palette (ADR-0017), the way primitives.tsx already
// vendors shadcn-ish patterns. Skipped on purpose: BubbleReactions (no reactions
// in Tesseract's domain) and the `render` polymorphism (BubbleContent takes
// `onPress` instead — the RN idiom for "content that is a button").

export type BubbleVariant = 'default' | 'secondary' | 'muted' | 'tinted' | 'outline' | 'ghost' | 'destructive';
export type BubbleAlign = 'start' | 'end';

const VARIANT_CLASSES: Record<BubbleVariant, string> = {
  default: 'bg-primary',
  secondary: 'bg-secondary',
  muted: 'bg-muted',
  tinted: 'bg-accent/50',
  outline: 'border border-border bg-transparent',
  ghost: '',
  destructive: 'bg-destructive/10',
};

/** The sharp "tail" corner sits on the aligned side's top, per the existing
 * stream styling (user end / reply start) — kept from the pre-port bubbles. */
const ALIGN_CLASSES: Record<BubbleAlign, string> = {
  start: 'self-start rounded-2xl rounded-tl-sm',
  end: 'self-end rounded-2xl rounded-tr-sm',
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
  // shadcn sizing spec: bubbles size to content, capped at 80% of the
  // container; the ghost variant is unframed and spans the full width.
  const frame = variant === 'ghost' ? 'w-full' : `px-3 py-2 max-w-[80%] ${VARIANT_CLASSES[variant]}`;
  return <View className={`${ALIGN_CLASSES[align]} ${frame} ${className ?? ''}`}>{children}</View>;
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
  return <View className={`gap-0.5 mb-2 ${className ?? ''}`}>{children}</View>;
}
