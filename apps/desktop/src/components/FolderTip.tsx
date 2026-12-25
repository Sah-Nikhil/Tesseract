import type { ReactNode } from "react";
import { Orbit, User as UserIcon } from "lucide-react";
import type { CollectionSummary } from "@tesseract/shared";
import ContentsCard from "./ContentsCard";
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
  return (
    <Tooltip>
      {/* Mouse only, like every tooltip here (ADR-0047). Radix opens on focus too, and a closing
          context menu gives focus back to the folder. */}
      <TooltipTrigger asChild onFocus={(e) => e.preventDefault()}>
        {children}
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={8} collisionPadding={8} className="p-0">
        <ContentsCard title={c.name} types={c.typeCounts}>
          <origin.Icon size={15} strokeWidth={1.75} className="shrink-0" /> {origin.label}
        </ContentsCard>
      </TooltipContent>
    </Tooltip>
  );
}
