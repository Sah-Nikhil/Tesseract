// v0.16: chrome shared by Settings.tsx's sections and by the sections that have
// grown big enough to live in their own file (KeyboardSection). Extracted here
// rather than exported from Settings.tsx so a section can import it without a
// circular import back through the screen that renders it.

import type { ReactNode } from "react";

import { cn } from "../lib/utils";

/**
 * Shared card chrome (t3-style rounded surface, hairline border).
 *
 * A class string, not a `CSSProperties` object: callers compose it with `cn()`
 * (`cn(settingsCard, "mt-4")`) so `tailwind-merge` resolves an override instead
 * of an object spread. Was `cardStyle`; renamed because it is no longer a style.
 * `Insights.tsx` kept its own 14px-radius/12px-padding copy until this landed —
 * there is one card in the app now, and this is it.
 */
export const settingsCard = "rounded-xl border border-border bg-card px-4 py-3.5";

/**
 * Each settings area is its own page. This is the page heading — title +
 * one-line explanation — sitting above that page's controls.
 */
export function PageHeader({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <header className="mb-6">
      <h1 className="m-0 text-xl font-semibold">{title}</h1>
      {description && (
        <p className="mt-1.5 mb-0 max-w-[620px] text-[13px] leading-[1.55] text-muted-foreground">
          {description}
        </p>
      )}
    </header>
  );
}

/**
 * The heading *inside* a card — one step below `PageHeader`'s h1. Was written out
 * five times across `Settings.tsx` as a 13px/600 `h3` (and once, in ImportSection,
 * as a `div` doing the same job), each with its own bottom margin. It is always a
 * flex row because half the uses put a lucide icon before the text; `gap-1.5` is
 * inert when there is only one child. The margin stays a caller decision — pass
 * `mb-1.5` / `mb-2` — because the four spellings differed by a couple of px and
 * unifying them would be a visual change.
 */
export function SectionHeading({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <h3 className={cn("m-0 mb-1 flex items-center gap-1.5 text-[13px] font-semibold", className)}>
      {children}
    </h3>
  );
}

/**
 * v0.16: one key of a shortcut combo. The `border-b-2` is the whole illusion —
 * a key is a 1px box with a thicker bottom edge; lose it and this reads as a
 * flat chip. `leading-[1.5]` is likewise load-bearing: it came from the `font:`
 * shorthand this used to set, and an arbitrary `text-[11.5px]` carries no
 * line-height of its own.
 */
export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-block min-w-5 rounded-md border border-b-2 border-border bg-secondary px-1.5 py-0.5 text-center font-mono text-[11.5px] leading-[1.5] font-medium whitespace-nowrap text-foreground">
      {children}
    </kbd>
  );
}
