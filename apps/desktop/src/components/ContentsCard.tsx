import type { ReactNode } from "react";
import { objectTypeCount } from "../lib/objectTypeLabel";
import TypeIcon from "./TypeIcon";

/**
 * v0.40.4: the inside of a hover card that says what something holds: its name, a line with an icon
 * for each kind of item, and a quiet last line. A folder's card and a Timeline day's are the same.
 */
export default function ContentsCard({
  title,
  types,
  children,
}: {
  title: string;
  /** Most common first. */
  types: readonly { type: string; count: number }[];
  /** The last line. */
  children: ReactNode;
}) {
  const line = "flex items-center gap-2 leading-6 text-popover-foreground/85";
  return (
    <div className="max-w-65 px-3.5 py-3 text-sm">
      <div className="mb-1.5 text-base font-medium break-words">{title}</div>
      {types.length === 0 && <div className={line}>Empty</div>}
      {types.map((t) => (
        <div key={t.type} className={line}>
          <TypeIcon type={t.type} size={15} /> {objectTypeCount(t.type, t.count)}
        </div>
      ))}
      <div className="mt-2 flex items-center gap-2 border-t border-border pt-2 text-muted-foreground">{children}</div>
    </div>
  );
}
