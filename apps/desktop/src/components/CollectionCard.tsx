import { RefreshCw, User as UserIcon } from "lucide-react";
import type { CollectionSummary } from "@tesseract/shared";
import { objectTypeCount } from "../lib/objectTypeLabel";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

/** How many types a card names before the rest become "N more". */
const MAX_TYPES = 2;

/** Who made the folder. Sync's mark is its own glyph, not sparkles: `createdBy` says the
 *  Sync process made it, not that a model did. Words match the Folder header. */
const ORIGIN = {
  user: { Icon: UserIcon, label: "Created by you" },
  sync: { Icon: RefreshCw, label: "Created by Sync" },
} as const;

/** Furthest the folder leans toward the pointer, in degrees. */
const LEAN_DEG = 6;

/** Writes the lean straight onto the element's CSS variables: a pointer move must not
 *  re-render the card, and the drag handlers on it read no React state from this. */
function lean(e: React.PointerEvent<HTMLElement>) {
  if (e.pointerType !== "mouse") return;
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width - 0.5;
  const y = (e.clientY - r.top) / r.height - 0.5;
  el.style.setProperty("--lean-y", `${(x * 2 * LEAN_DEG).toFixed(2)}deg`);
  el.style.setProperty("--lean-x", `${(-y * 2 * LEAN_DEG).toFixed(2)}deg`);
}

function unlean(e: React.PointerEvent<HTMLElement>) {
  e.currentTarget.style.removeProperty("--lean-x");
  e.currentTarget.style.removeProperty("--lean-y");
}

export type CollectionCardActions = {
  toggleQuickOpen: () => void;
  rename: () => void;
  merge: () => void;
  retag: () => void;
  toggleSuggestTags: () => void;
  del: () => void;
};

/**
 * v0.20: a Collection as a card, for the Folder view's root state — the Quick Open
 * shelf. The full list of Collections is the sidebar tree's job, so this deliberately
 * has no second, unordered grid to serve.
 *
 * Unlike `ContentRow`, a **single click opens** it. The single-click-inspects rule
 * (apps/desktop/CLAUDE.md) is about Objects, which have an Inspector; a Collection
 * has nothing to inspect, so a card here is purely a navigation target.
 *
 * It is also a drop target for Objects, reusing the Folder screen's existing
 * `DND_MIME` → `move()` → `useMoveToCollection` path. There is no second write path
 * for filing.
 */
export default function CollectionCard({
  collection,
  isQuickOpen,
  dragOver,
  draggable = false,
  isDragging = false,
  onOpen,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragStart,
  onDragEnd,
  actions,
}: {
  collection: CollectionSummary;
  isQuickOpen: boolean;
  dragOver: boolean;
  /** Only the Quick Open shelf's cards are draggable — that's where order means something. */
  draggable?: boolean;
  isDragging?: boolean;
  onOpen: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: () => void;
  actions: CollectionCardActions;
}) {
  const shown = collection.typeCounts.slice(0, MAX_TYPES);
  const rest = collection.typeCounts.length - shown.length;
  const summary = [
    ...shown.map((t) => objectTypeCount(t.type, t.count)),
    ...(rest > 0 ? [`${rest} more`] : []),
  ].join(" · ");

  // Same face as the phone's tile (`apps/mobile/src/components/ui/collection-tile.tsx`):
  // the name's initial, and who made the folder in the corner.
  const initial = Array.from(collection.name.trim())[0]?.toUpperCase() ?? "";
  const origin = collection.createdBy === "user" ? ORIGIN.user : ORIGIN.sync;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className={
            "collection-card" +
            (dragOver ? " drag-over" : "") +
            (isDragging ? " dragging" : "")
          }
          role="button"
          tabIndex={0}
          draggable={draggable}
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
          onClick={onOpen}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onOpen();
            }
          }}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
          onPointerMove={lean}
          onPointerLeave={unlean}
          aria-label={`${collection.name}, ${origin.label}, ${collection.memberCount} object${
            collection.memberCount === 1 ? "" : "s"
          }`}
          title={
            draggable
              ? "Click to open · drag to reorder · drop an item here to file it"
              : "Click to open · drop an item here to file it"
          }
        >
          {/* The drawn folder: tab and back panel, two sheets inside, and a frosted front
              that the sheets show through. Hover (and an Object dragged over it) tips the
              front open; the whole folder leans a little toward the pointer. */}
          <span className="collection-card-art" aria-hidden>
            <span className="collection-card-tab" />
            <span className="collection-card-back" />
            <span className="collection-card-sheet" />
            <span className="collection-card-sheet" />
            <span className="collection-card-body">
              <span className="collection-card-initial">{initial}</span>
              <span className="collection-card-origin" title={origin.label}>
                <origin.Icon size={13} />
              </span>
            </span>
          </span>

          <div className="collection-card-name" title={collection.name}>
            {collection.name}
          </div>

          {/* In words: a row of bare type glyphs and counts took a tooltip to decode. */}
          <div
            className="collection-card-chips"
            title={`${collection.memberCount} object${collection.memberCount === 1 ? "" : "s"}`}
          >
            {summary || "Empty"}
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={actions.toggleQuickOpen}>
          {isQuickOpen ? "Remove from Quick Open" : "Add to Quick Open"}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={actions.rename}>Rename</ContextMenuItem>
        <ContextMenuItem onSelect={actions.merge}>Merge into…</ContextMenuItem>
        <ContextMenuItem onSelect={actions.retag}>Re-tag with AI</ContextMenuItem>
        {/* v0.19.4 (ADR-0024): per-Collection override of the Vault-wide setting. */}
        <ContextMenuItem onSelect={actions.toggleSuggestTags}>
          {collection.suggestTags === false ? "Resume tag suggestions" : "Stop suggesting tags here"}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={actions.del}>
          Delete
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
