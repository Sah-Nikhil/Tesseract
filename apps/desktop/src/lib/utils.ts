import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * The Input look for `<textarea>`, the one form element shadcn does not vendor and the
 * only one still worth keeping native.
 *
 * Tailwind's preflight zeroes the border and background on every form element
 * (`* { border: 0 solid }`), so a bare `<textarea>` renders as unframed text on the
 * panel background — indistinguishable from a label. That is half of why the Inspector
 * read as flat. Anything that stays a native element must carry this. Sizeless on
 * purpose; the caller sets height and padding.
 *
 * There was a `nativeSelect` here too, and it was the wrong fix. A `<select>`'s *popup*
 * is drawn by the platform and cannot be styled at all — in a dark vault Chromium
 * renders a light-grey list with near-invisible text, no matter what the closed trigger
 * looks like. Every `<select>` in the app is now `components/ui/select.tsx` (Radix, a
 * real themed popover). Do not reintroduce a native one.
 */
/** The one segmented control: a raised thumb in a track, matching `TabsList`. Goes on a
 *  `ToggleGroup` and its items, with `spacing={0.5}` so the items keep their own corners. */
export const segmentedGroup = "h-8 rounded-lg bg-muted p-[3px]";
export const segmentedItem =
  "h-[26px] min-w-0 rounded-md px-2.5 text-[12.5px] text-muted-foreground hover:bg-transparent data-[state=on]:bg-background data-[state=on]:text-foreground data-[state=on]:shadow-sm data-[state=on]:ring-1 data-[state=on]:ring-border dark:data-[state=on]:bg-input dark:data-[state=on]:shadow-none dark:data-[state=on]:ring-0";

export const nativeControl =
  "rounded-md border border-input bg-background outline-none transition-[color,box-shadow] " +
  "focus-visible:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/25";
