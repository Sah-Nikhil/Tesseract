// Grouped row stacks (ADR-0036).
//
// The pattern this replaces is full-bleed rows separated by `border-b
// border-border` running edge to edge — used by Browse, Search, Notes and
// Settings, four screens whose entire visual identity was "a list of hairlines".
// Edge-to-edge dividers make a screen read as one undifferentiated column: there
// is no way to see where a section starts, so every screen looks the same length
// and the same weight.
//
// A group is a card. Its rows are separated by dividers that stop short of the
// card's edge, so the card reads as one object containing parts, rather than the
// screen being sliced. This is the single change that does the most work across
// the most screens.

import type { ReactNode } from 'react';
import { Children, Fragment, isValidElement } from 'react';

import { View } from '@/tw';
import { cn } from '@/lib/cn';
import { Text } from './text';
import { RADIUS, Surface } from './surface';

export interface GroupProps {
  /** Rendered above the card as an overline. Naming a region is what lets the
   *  eye skip one — a card with no label has to be read to be dismissed. */
  label?: string;
  /** Rendered below the card, small and muted. For the sentence explaining a
   *  setting, which does not belong inside the row it explains. */
  footnote?: string;
  className?: string;
  children?: ReactNode;
}

export function Group({ label, footnote, className, children }: GroupProps) {
  // Filter first, then map: a `{cond && <Row/>}` that evaluates false must not
  // leave a divider behind, which is what indexing over raw children would do.
  const rows = Children.toArray(children).filter(isValidElement);

  return (
    <View className={className}>
      {label ? (
        <Text variant="overline" className="mb-2 ml-1">
          {label}
        </Text>
      ) : null}

      <Surface radius={RADIUS.lg}>
        {rows.map((row, i) => (
          <Fragment key={row.key ?? i}>
            {i > 0 ? <GroupDivider /> : null}
            {row}
          </Fragment>
        ))}
      </Surface>

      {footnote ? (
        <Text variant="caption" className="mt-2 ml-1 mr-1">
          {footnote}
        </Text>
      ) : null}
    </View>
  );
}

/** Inset from the left only. Flush-left dividers slice the card in two; inset on
 *  both sides reads as a floating rule. Indented from the left and running to the
 *  right edge is the one that reads as "these rows belong to each other" — it is
 *  the same logic as a table of contents' leader dots. */
function GroupDivider() {
  return <View className="ml-4 h-px bg-hairline-bottom" />;
}

export interface GroupRowProps {
  className?: string;
  children?: ReactNode;
}

/** Standard padding for a row inside a `Group`. A row that needs different
 *  padding (a full-bleed thumbnail, say) can skip this and lay itself out — the
 *  divider is drawn by the Group, not by the row, so nothing breaks. */
export function GroupRow({ className, children }: GroupRowProps) {
  return <View className={cn('px-4 py-3', className)}>{children}</View>;
}
