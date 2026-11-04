// v0.16: chrome shared by Settings.tsx's sections and by the sections that have
// grown big enough to live in their own file (KeyboardSection). Extracted here
// rather than exported from Settings.tsx so a section can import it without a
// circular import back through the screen that renders it.

import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { Button } from "./ui/button";

/**
 * v0.31.1: the Apply beside a field that saves on click (port, device limit, snapshots,
 * import tag keys). Hidden until the field holds a change (`draftChanged` in
 * `lib/settingsDraft.ts`): a disabled Apply at half opacity beside every untouched field
 * read as a greyed-out, broken setting. It keeps its space while hidden so the field
 * doesn't jump when it appears.
 *
 * v0.31.17: it goes **before** the field, so a field with nothing to apply sits flush
 * with the row's right edge like every other control, instead of beside an empty gap
 * the user saw as the field being out of line.
 */
export function ApplyButton({ changed, busy, onApply }: { changed: boolean; busy?: boolean; onApply: () => void }) {
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={onApply}
      disabled={!changed || busy}
      aria-hidden={!changed || undefined}
      className={cn(!changed && "invisible")}
    >
      Apply
    </Button>
  );
}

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
 * Each settings area is its own page. This is the page heading, sitting above that
 * page's controls. Every pane renders one (About used to use a card heading instead,
 * so its title sat 7px higher and 7px smaller than every other pane's). The
 * description is optional and most panes now go without one.
 */
export function PageHeader({ title, description }: { title: string; description?: ReactNode }) {
  return (
    <header className="mb-5">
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
    <h3 className={cn("m-0 mb-1 flex items-center gap-1.5 text-[13px] font-medium", className)}>
      {children}
    </h3>
  );
}

/**
 * A titled card of `SettingRow`s, divided by hairlines. Every control on a Settings
 * page lives in one of these, so nothing floats loose between cards.
 *
 * The title is foreground-weight text, not an uppercase micro-label — the rule the
 * Inspector's `Section` settled (apps/desktop/CLAUDE.md). `aside` is the slot beside
 * it for a count pill.
 */
export function SettingsGroup({
  title,
  aside,
  className,
  children,
}: {
  title?: ReactNode;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("mb-5", className)}>
      {title && (
        <h2 className="m-0 mb-1.5 flex items-center gap-2 text-[13px] font-medium text-foreground/80">
          {title}
          {aside}
        </h2>
      )}
      <div className="divide-y divide-border rounded-xl border border-border bg-card">{children}</div>
    </section>
  );
}

/**
 * One setting: label and at most one line of hint on the left, the control on the
 * right. Settings had four different switch layouts before this (label beside the
 * switch, paragraph-as-label, heading + paragraph + a second label, indented hint);
 * this is the one that replaced all of them.
 *
 * `htmlFor` ties the label to a Switch/Input by id, so a click on the text toggles the
 * control the way the old wrapping `<label>`s did. `indent` marks a row that only
 * means something while the row above it is on.
 */
export function SettingRow({
  label,
  hint,
  htmlFor,
  control,
  indent,
  disabled,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  control?: ReactNode;
  indent?: boolean;
  disabled?: boolean;
  className?: string;
  /** Anything that belongs to this row but sits under it (a progress bar, a QR). */
  children?: ReactNode;
}) {
  return (
    <div className={cn("px-4 py-2.5", indent && "pl-8", className)}>
      <div className="flex min-h-7 items-center gap-4">
        <div className={cn("min-w-0 flex-1", disabled && "opacity-60")}>
          <label htmlFor={htmlFor} className="block text-[13.5px] leading-[19px]">
            {label}
          </label>
          {hint && <div className="mt-px text-[12.5px] leading-[18px] text-muted-foreground">{hint}</div>}
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children}
    </div>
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
    <kbd className="inline-block min-w-5 rounded-md border border-b-2 border-border bg-muted px-1.5 py-0.5 text-center font-mono text-[11.5px] leading-[1.5] font-medium whitespace-nowrap text-foreground">
      {children}
    </kbd>
  );
}
