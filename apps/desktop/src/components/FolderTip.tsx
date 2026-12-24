import type { ReactNode } from "react";
import { Orbit, User as UserIcon } from "lucide-react";
import type { CollectionSummary } from "@tesseract/shared";
import { objectTypeCount } from "../lib/objectTypeLabel";
import TypeIcon from "./TypeIcon";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

/** Who made a folder. Sync's mark is its own glyph, not sparkles: `createdBy` says the
 *  Sync process made it, not that a model did. Words match the Folder header. */
export const ORIGIN = {
  user: { Icon: UserIcon, label: "Created by you" },
  sync: { Icon: Orbit, label: "Created by Sync" },
} as const;

/**
 * v0.40.4: what a folder holds, on hover: its name, then a line with an icon for each kind of item.
 * The user picked this over a plain list. `title=` can hold only words, so this is the one tooltip that
 * goes through `ui/tooltip.tsx`; the element inside must have no `title` of its own.
 */
export default function FolderTip({
  collection: c,
  side,
  children,
}: {
  collection: CollectionSummary;
  side: "right" | "bottom";
  /** One element that takes a ref and props, such as `ContextMenuTrigger asChild`. */
  children: ReactNode;
}) {
  const origin = ORIGIN[c.createdBy === "user" ? "user" : "sync"];
  const line = "flex items-center gap-2 leading-6 text-popover-foreground/85";
  return (
    <Tooltip>
      {/* Mouse only, like every tooltip here (ADR-0047). Radix opens on focus too, and a closing
          context menu gives focus back to the folder. */}
      <TooltipTrigger asChild onFocus={(e) => e.preventDefault()}>
        {children}
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={8} collisionPadding={8} className="max-w-[260px] px-3.5 py-3">
        <div className="mb-1.5 text-base font-medium break-words">{c.name}</div>
        {c.typeCounts.length === 0 && <div className={line}>Empty</div>}
        {c.typeCounts.map((t) => (
          <div key={t.type} className={line}>
            <TypeIcon type={t.type} size={15} /> {objectTypeCount(t.type, t.count)}
          </div>
        ))}
        <div className="mt-2 flex items-center gap-2 border-t border-border pt-2 text-muted-foreground">
          <origin.Icon size={15} strokeWidth={1.75} className="shrink-0" /> {origin.label}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
