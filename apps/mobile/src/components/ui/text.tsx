// The app's type scale (ADR-0036).
//
// Before this existed, every text style in the app was an ad-hoc Tailwind string
// written at the call site — ~120 of them across 21 files, spanning nine sizes
// (`text-[10px]`, `text-[11px]`, `text-xs`, `text-sm`, `text-[15px]`, `text-base`,
// `text-lg`, `text-xl`, `text-2xl`) with no rule about which meant what. Two rows
// showing the same kind of thing on two screens disagreed by a pixel and nobody
// could tell whether that was deliberate.
//
// A variant here is a *role*, not a size: pick the one that matches what the text
// IS, and the size follows. If a new screen wants a size that isn't here, the
// question to answer first is which existing role it's playing — adding a tenth
// ad-hoc size is how the previous situation happened.

import type { ComponentProps } from 'react';

import { Text as TWText } from '@/tw';
import { cn } from '@/lib/cn';

export type TextVariant =
  | 'display'
  | 'headline'
  | 'title'
  | 'heading'
  | 'body'
  | 'bodyStrong'
  | 'label'
  | 'detail'
  | 'caption'
  | 'overline'
  | 'mono';

/** One screen gets ONE `display`. It is the thesis of the screen, not a header —
 *  if two things on a screen are `display`, neither is.
 *
 *  `overline` is the counterweight that makes `display` work: small, tracked,
 *  muted, and used to name a region. The pairing (very large + very small, with
 *  nothing in between competing) is what carries the hierarchy, so weakening
 *  either one weakens both. */
const VARIANTS: Record<TextVariant, string> = {
  // -0.5px tracking at 34px: large type set at default tracking reads loose and
  // web-ish. Tightening is what makes a big number or a screen title look set
  // rather than scaled up.
  display: 'text-[34px] leading-[38px] tracking-[-0.5px] font-bold text-foreground',
  // v0.46: what an onboarding page asks or shows ("How do you talk?"). It has no big number or hero
  // to compete with, and `display` would wrap most of these on a narrow phone.
  headline: 'text-[27px] leading-[32px] tracking-[-0.4px] font-bold text-foreground',
  title: 'text-[22px] leading-[27px] tracking-[-0.3px] font-semibold text-foreground',
  heading: 'text-[17px] leading-[22px] font-semibold text-foreground',
  body: 'text-[15px] leading-[21px] text-foreground',
  bodyStrong: 'text-[15px] leading-[21px] font-semibold text-foreground',
  label: 'text-[13px] leading-[18px] font-medium text-foreground',
  // The second line of a card (v0.45.1). `caption` is for what sits outside one.
  detail: 'text-[13px] leading-[18px] text-muted-foreground',
  caption: 'text-[11.5px] leading-[16px] text-muted-foreground',
  // +1.2px tracking is doing real work: uppercase at 11px without tracking is a
  // dense grey smear. This is the one place letterspacing is opened, not closed.
  overline: 'text-[11px] leading-[14px] font-semibold uppercase tracking-[1.2px] text-muted-foreground',
  mono: 'font-mono text-[13px] leading-[18px] text-muted-foreground',
};

export type TextProps = ComponentProps<typeof TWText> & {
  variant?: TextVariant;
};

/** Every string in the app goes through here. A bare `<Text>` from `@/tw` with a
 *  hand-written size class is the thing this replaces — reach for a variant, or
 *  add one, rather than reopening the ad-hoc set. */
export function Text({ variant = 'body', className, ...rest }: TextProps) {
  // `cn`, not template interpolation: a caller's `className` must beat the
  // variant's own utilities, and CSS resolves that by stylesheet source order
  // rather than by attribute order — so `text-[10px]` after `text-[11.5px]` is
  // NOT reliably the winner without an explicit merge. See lib/cn.ts.
  return <TWText className={cn(VARIANTS[variant], className)} {...rest} />;
}

/** The raw class string for a variant, for the two places that can't render a
 *  component: `TextInput` (which is not a `Text`) and tentap's injected CSS. */
export function textVariantClass(variant: TextVariant): string {
  return VARIANTS[variant];
}
