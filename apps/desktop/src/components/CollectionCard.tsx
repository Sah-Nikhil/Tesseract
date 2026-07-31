import { Bot, Inbox as InboxIcon, User as UserIcon } from "lucide-react";
import type { CollectionSummary } from "@tesseract/shared";
import TypeIcon from "./TypeIcon";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

/** How many type glyphs fit on a card before it reads as noise. */
const MAX_GLYPHS = 3;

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
  const glyphs = collection.typeCounts.slice(0, MAX_GLYPHS);
  const rest = collection.typeCounts.length - glyphs.length;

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
          title={
            draggable
              ? "Click to open · drag to reorder · drop an item here to file it"
              : "Click to open · drop an item here to file it"
          }
        >
          {/* The folder itself is drawn, not an icon: a back tab plus a front body,
              two spans so `folders.css` owns the shape. It is the card's whole upper
              half, which is what makes the grid read as folders at a glance rather
              than as a wall of labelled rectangles.
              No star here: every card in this grid is on the shelf, so a badge on all
              of them says nothing. The sidebar tree stars its members, where the
              distinction is real. */}
          <div className="collection-card-art">
            <span className="collection-card-tab" />
            <span className="collection-card-body">
              <span
                className="collection-card-origin"
                title={collection.createdBy === "user" ? "User-created" : "Sync-created"}
              >
                {collection.createdBy === "user" ? <UserIcon size={12} /> : <Bot size={12} />}
              </span>
            </span>
          </div>

          <div className="collection-card-name" title={collection.name}>
            {collection.name}
          </div>

          {/* Where the reference puts "5 Files". No total-count line anywhere: the
              chips carry a count each and sum to `memberCount` by construction (the
              histogram and the count share one `deleted_at IS NULL` guard), so the
              sum only survives as this row's tooltip. */}
          <div
            className="collection-card-chips"
            title={`${collection.memberCount} object${collection.memberCount === 1 ? "" : "s"}`}
          >
            {glyphs.map((t) => (
              <span key={t.type} className="collection-card-chip" title={`${t.count} × ${t.type}`}>
                <TypeIcon type={t.type} size={11} />
                {t.count}
              </span>
            ))}
            {rest > 0 && <span className="collection-card-chip">+{rest}</span>}
            {collection.typeCounts.length === 0 && (
              <span className="collection-card-chip collection-card-chip-empty">
                <InboxIcon size={11} /> empty
              </span>
            )}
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
