import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge class strings so the LAST conflicting utility wins.
 *
 * This matters more here than it does on the web, and it is not cosmetic. The UI
 * primitives added in v0.24 (ADR-0036) compose a variant's classes with a caller's
 * `className` — `<Text variant="caption" className="text-[10px]">`, say. Both emit
 * a font-size utility, and CSS resolves that conflict by **source order in the
 * generated stylesheet**, not by the order the classes appear in the attribute. So
 * without a merge the winner is whichever utility Tailwind happened to emit later,
 * which is stable but arbitrary, and a caller's explicit override can silently lose
 * to the variant it was trying to override.
 *
 * `clsx` handles the conditional/array/undefined forms; `twMerge` does the actual
 * conflict resolution. Both were already declared dependencies of this app and
 * imported nowhere — this is what they were presumably added for.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
