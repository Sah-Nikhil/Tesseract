import { useEffect, useMemo, useRef, useState } from "react";
import { THREE_COLUMNS_MIN, useNarrow } from "../lib/useNarrow";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Bot,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Folder as FolderIcon,
  Inbox as InboxIcon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Plus,
  Search as SearchIcon,
  Star,
  Tag as TagIcon,
  User as UserIcon,
  X,
} from "lucide-react";
import { SMALL_TAG_MAX, splitTags } from "../lib/tagGroups";
import type {
  CollectionSummary,
  ObjectWithTags,
  TagCount,
  TesseractObject,
} from "@tesseract/shared";
import * as api from "../lib/api";
import {
  invalidateObjectViews,
  useDeleteCollection,
  useDeleteTag,
  useFolderOverview,
  useCollectionMembers,
  useMergeCollections,
  useMergeTagsManual,
  useMoveToCollection,
  useRenameTag,
  useReorderQuickOpen,
  useStartRetag,
  useSetQuickOpen,
  useTagMembers,
  useTagsWithCounts,
  useTimeline,
} from "../lib/queries";
import { summarize } from "../lib/tiptap";
import { titleFor } from "../lib/objectTitle";
import FolderTip from "../components/FolderTip";
import { TooltipProvider } from "@/components/ui/tooltip";
import { startFailedMessage, startedMessage } from "../lib/retagRun";
import { AnimatedInspector } from "../components/Inspector";
import ImageLightbox, { type ImagePreview } from "../components/ImageLightbox";
import TypeIcon from "../components/TypeIcon";
import CollectionCard, { type CollectionCardActions } from "../components/CollectionCard";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import TextPromptDialog from "../components/TextPromptDialog";
import "../ctx-menu.css"; // reuse .ctx-menu styling scope (Board still uses it)
import "../folders.css";
import { shortDate } from "../lib/shortDate";

// v0.8 D2: rows carry their object id via this custom MIME so a folder/Unfiled row
// can accept the drop; native file drags never carry it, so nothing else matches.
const DND_MIME = "application/x-tesseract-object-id";

// v0.20: a SECOND mime, for dragging a Collection card to reorder the Quick Open
// shelf. Deliberately distinct from DND_MIME so a Collection drag can never be read
// as an Object drag — every filing drop target reads DND_MIME and finds it empty.
const COLLECTION_DND_MIME = "application/x-tesseract-collection-id";

/** How many Objects the root view's Recent list shows. */
const RECENT_LIMIT = 8;

function snippetFor(o: TesseractObject): string {
  if (o.type === "note") return summarize(o.content, o.contentFormat).snippet;
  return o.aiSummary ?? "";
}

export type Selection =
  // v0.20: "nothing is open" — the screen's default. Before this, Folders opened on
  // `unfiled`, so the first thing you ever saw was a list of what you had NOT
  // organised, and there was no view answering "what Collections do I have?".
  | { kind: "root" }
  | { kind: "unfiled" }
  | { kind: "collection"; id: string }
  | { kind: "tagInCollection"; collectionId: string; tagId: string }
  | { kind: "tag"; tagId: string };

type MergeCollDialog = { loser: CollectionSummary } | null;
type DeleteCollDialog = { collection: CollectionSummary } | null;
type TagMergeDialog = { tagIds: string[] } | null;
type RetagCollDialog = { collection: CollectionSummary } | null; // v0.14 D10

function ContentRow({
  object,
  overview,
  onInspect,
  onOpen,
  onMove,
}: {
  // v0.20: the root view's Recent list reuses this row, and `list_timeline` returns
  // plain `TesseractObject`s (no tag join). The union keeps one row renderer rather
  // than forking a near-identical one just for the missing chips.
  object: ObjectWithTags | TesseractObject;
  overview: { collections: CollectionSummary[]; unfiledCount: number } | undefined;
  onInspect: () => void;
  onOpen: () => void;
  onMove: (collectionId: string | null) => void;
}) {
  const snippet = snippetFor(object);
  const tags = ("tags" in object ? object.tags : undefined) ?? [];
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          className="content-row"
          draggable
          onDragStart={(e) => e.dataTransfer.setData(DND_MIME, object.id)}
          // Single click inspects, double click opens — the same split every canvas
          // card uses (`CanvasSurface`'s `onCardDoubleClick`) and Search's result
          // cards. Until now this row called `openObject` on the *first* click, so
          // clicking a Note, Drawing, Voice Memo or Custom Canvas navigated straight
          // out of the Folder view while clicking any other type opened the Inspector
          // in place — the same gesture did two different things depending on type.
          onClick={onInspect}
          onDoubleClick={onOpen}
          title="Click to inspect · double-click to open · drag to a folder, or right-click to move"
        >
          {/* v0.20.2: an image shows itself. The glyph is a fallback, not a default —
              `thumbnailPath` is absent for every non-image type and for an image whose
              attachment hasn't landed yet, and both must still render a row. */}
          <span className="content-row-glyph">
            {object.thumbnailPath ? (
              <img
                className="content-row-thumb"
                src={convertFileSrc(object.thumbnailPath)}
                draggable={false}
                alt=""
              />
            ) : (
              <TypeIcon type={object.type} />
            )}
          </span>
          <div className="content-row-body">
            <div className="content-row-title" style={{ display: "flex", alignItems: "center", gap: "0.375rem" }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {titleFor(object)}
              </span>
              {object.pinned && <Pin size={14} style={{ flexShrink: 0, color: "var(--accent-text)" }} />}
            </div>
            <div className="content-row-meta">
              <span>{shortDate(object.modifiedAt)}</span>
              {snippet && <span className="content-row-snippet">· {snippet}</span>}
              {tags.map((t) => (
                <span key={t.id} className="tag-chip">
                  {t.name}
                </span>
              ))}
            </div>
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent style={{ maxHeight: 280, overflowY: "auto" }}>
        <ContextMenuItem onSelect={() => onMove(null)}>
          <InboxIcon size={14} /> Unfiled
        </ContextMenuItem>
        <ContextMenuSeparator />
        {(overview?.collections ?? []).map((c) => (
          <ContextMenuItem key={c.id} onSelect={() => onMove(c.id)}>
            {c.createdBy === "user" ? <UserIcon size={14} /> : <Bot size={14} />} {c.name}
          </ContextMenuItem>
        ))}
      </ContextMenuContent>
    </ContextMenu>
  );
}

// One container in the Folder tree. Owns its own members query (kept its own
// component so the hook isn't called inside a .map — Rules of Hooks). Expanding
// drops the container's member objects in as nested rows, VS Code file-tree style
// — NOT the tags in it (tags live on the Tags tab).
function FolderTreeItem({
  collection: c,
  selected,
  isExpanded,
  dragOver,
  onSelect,
  onToggle,
  onDragOver,
  onDragLeave,
  onDrop,
  onInspect,
  onOpen,
  onDragStartMember,
  actions,
}: {
  collection: CollectionSummary;
  selected: boolean;
  isExpanded: boolean;
  dragOver: boolean;
  onSelect: () => void;
  onToggle: () => void;
  onDragOver: (e: React.DragEvent) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent) => void;
  onInspect: (o: TesseractObject) => void;
  onOpen: (o: TesseractObject) => void;
  onDragStartMember: (e: React.DragEvent, id: string) => void;
  /** Shared with `CollectionCard` so the two context menus can't drift apart. */
  actions: CollectionCardActions;
}) {
  const membersQ = useCollectionMembers(c.id, null, isExpanded);
  const members = membersQ.data ?? [];
  return (
    <div>
      <ContextMenu>
        <FolderTip collection={c} side="right">
          <ContextMenuTrigger asChild>
            <div
              className={"folder-row" + (selected ? " selected" : "") + (dragOver ? " drag-over" : "")}
              onClick={onSelect}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
            >
              <button
                className="folder-chevron"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle();
                }}
              >
                {c.memberCount > 0 ? (
                  isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />
                ) : null}
              </button>
              <span className="folder-glyph">
                <FolderIcon size={16} />
              </span>
              <span className="folder-name">{c.name}</span>
              {/* v0.20: a shelf member is marked in the tree too, so the two views
                  agree about what's on Quick Open without opening the root. */}
              {c.quickOpenRank != null && <Star size={12} className="folder-star" />}
              <span className="folder-count">{c.memberCount}</span>
            </div>
          </ContextMenuTrigger>
        </FolderTip>
        <ContextMenuContent>
          <ContextMenuItem onSelect={actions.toggleQuickOpen}>
            {c.quickOpenRank != null ? "Remove from Quick Open" : "Add to Quick Open"}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={actions.rename}>Rename</ContextMenuItem>
          <ContextMenuItem onSelect={actions.merge}>Merge into…</ContextMenuItem>
          <ContextMenuItem onSelect={actions.retag}>Re-tag with AI</ContextMenuItem>
          {/* v0.19.4 (ADR-0024): per-Collection override of the Vault-wide setting.
              `suggestTags` is optional on the type, so an older row reads as on —
              which matches the column's DEFAULT 1. */}
          <ContextMenuItem onSelect={actions.toggleSuggestTags}>
            {c.suggestTags === false ? "Resume tag suggestions" : "Stop suggesting tags here"}
          </ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem variant="destructive" onSelect={actions.del}>
            Delete
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {isExpanded &&
        members.map((o) => (
          <div
            key={o.id}
            className="folder-row subfolder"
            draggable
            onDragStart={(e) => onDragStartMember(e, o.id)}
            // Same click split as ContentRow — a nested member row is the third place
            // this screen renders an Object, and it had the same first-click-navigates
            // behaviour.
            onClick={() => onInspect(o)}
            onDoubleClick={() => onOpen(o)}
            title="Click to inspect · double-click to open · drag to another folder"
          >
            <span className="folder-glyph">
              <TypeIcon type={o.type} />
            </span>
            <span className="folder-name">{titleFor(o)}</span>
          </div>
        ))}
    </div>
  );
}

// The Folder tree + Tag browser (v0.8): a second rendering of the same Collections
// (CONTEXT.md). D7: purely a live query over `collections`/`objects`/`tags` — no
// folder-state tables, so it structurally cannot disagree with the Canvas.
/** v0.31.24: what this screen shows, kept on its navigation-stack entry so Back returns to it. */
export type FoldersView = { tab: "folders" | "tags"; selection: Selection };

export default function Folders({
  onOpenNote,
  onOpenCanvas,
  onOpenDrawing,
  onOpenMemo,
  initialView,
  onViewChange,
}: {
  onOpenNote: (id: string) => void;
  /** v0.17: open a Custom Canvas found here (ADR-0020). */
  onOpenCanvas: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  /** v0.18: open a Voice Memo's transcript + player. */
  onOpenMemo: (id: string) => void;
  /** v0.31.24: the view to open on. A rail click opens the root (no view); Back from
   *  something opened here brings the Collection or tag that was open. */
  initialView?: FoldersView;
  /** v0.31.24: told about every change of tab or selection, so `App.tsx` can keep it on
   *  this screen's stack entry. Opening a note remounts this screen on Back, and a view
   *  held only in `useState` went back to the root (2026-10-04 test desktop run). */
  onViewChange?: (view: FoldersView) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"folders" | "tags">(initialView?.tab ?? "folders");
  const [selection, setSelection] = useState<Selection>(initialView?.selection ?? { kind: "root" });
  useEffect(() => {
    onViewChange?.({ tab, selection });
  }, [tab, selection, onViewChange]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImagePreview | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null); // null-id sentinel = "unfiled"
  const [dragOverUnfiled, setDragOverUnfiled] = useState(false);

  // v0.20 sidebar chrome
  const [filter, setFilter] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // v0.40: the tree gives its room to an open Inspector when there isn't enough for both.
  const rootRef = useRef<HTMLDivElement>(null);
  const treeAside = useNarrow(rootRef, THREE_COLUMNS_MIN) && inspectorId !== null;
  const [newCollDialog, setNewCollDialog] = useState(false);

  // v0.20 Quick Open shelf reordering. `shelfDragId` is the card being dragged;
  // `shelfOrder` is the optimistic order during the drag, so hovering doesn't
  // round-trip to the DB — only the drop commits.
  const [shelfDragId, setShelfDragId] = useState<string | null>(null);
  const [shelfOrder, setShelfOrder] = useState<string[] | null>(null);

  const [mergeCollDialog, setMergeCollDialog] = useState<MergeCollDialog>(null);
  const [mergeSurvivorId, setMergeSurvivorId] = useState<string>("");
  const [deleteCollDialog, setDeleteCollDialog] = useState<DeleteCollDialog>(null);
  const [unpinOnDelete, setUnpinOnDelete] = useState(true);
  const [retagCollDialog, setRetagCollDialog] = useState<RetagCollDialog>(null); // v0.14 D10

  const [tagSort, setTagSort] = useState<"name" | "count">("name");
  const [tagSelectMode, setTagSelectMode] = useState(false);
  const [tagSelected, setTagSelected] = useState<Set<string>>(new Set());
  const [tagMergeDialog, setTagMergeDialog] = useState<TagMergeDialog>(null);
  const [tagMergeSurvivor, setTagMergeSurvivor] = useState<string>("");

  const [renameCollDialog, setRenameCollDialog] = useState<CollectionSummary | null>(null);
  const [renameTagDialog, setRenameTagDialog] = useState<TagCount | null>(null);
  const [deleteTagDialog, setDeleteTagDialog] = useState<TagCount | null>(null);

  const overviewQ = useFolderOverview();
  const tagsQ = useTagsWithCounts();
  const overview = overviewQ.data;
  // useMemo for a stable reference while loading — see Board.tsx's identical
  // comment; this feeds the sortedTags useMemo below and was re-running every
  // render otherwise.
  const allTags = useMemo(() => tagsQ.data ?? [], [tagsQ.data]);

  // v0.20: the root view's three sections. `collections` keeps the backend's order
  // (user-created first, then alphabetical); the shelf is a separate ordering over
  // the same objects.
  const collections = useMemo(() => overview?.collections ?? [], [overview?.collections]);
  const quickOpen = useMemo(() => {
    const onShelf = collections.filter((c) => c.quickOpenRank != null);
    onShelf.sort((a, b) => (a.quickOpenRank ?? 0) - (b.quickOpenRank ?? 0));
    if (!shelfOrder) return onShelf;
    // During a drag, render the optimistic order — but only over cards that are
    // genuinely still on the shelf, so a concurrent removal can't resurrect one.
    const byId = new Map(onShelf.map((c) => [c.id, c]));
    return shelfOrder.map((id) => byId.get(id)).filter((c) => c != null);
  }, [collections, shelfOrder]);

  const q = filter.trim().toLowerCase();
  const visibleCollections = useMemo(
    () => (q ? collections.filter((c) => c.name.toLowerCase().includes(q)) : collections),
    [collections, q],
  );

  // Reuses the Timeline query rather than adding a "recent objects" endpoint —
  // an empty FilterSpec is already "everything, newest first".
  const recentQ = useTimeline({}, null, RECENT_LIMIT);
  const recent = useMemo(() => recentQ.data ?? [], [recentQ.data]);

  const collSel =
    selection.kind === "unfiled"
      ? { collectionId: null as string | null, tagId: null as string | null }
      : selection.kind === "collection"
        ? { collectionId: selection.id, tagId: null }
        : selection.kind === "tagInCollection"
          ? { collectionId: selection.collectionId, tagId: selection.tagId }
          : null;
  const collMembersQ = useCollectionMembers(
    collSel?.collectionId ?? null,
    collSel?.tagId ?? null,
    collSel != null,
  );
  const tagMembersQ = useTagMembers(selection.kind === "tag" ? selection.tagId : null);
  const contentQ = selection.kind === "tag" ? tagMembersQ : collMembersQ;
  const content = contentQ.data ?? [];
  // v0.31.1: a failed load says so. The Tags tab's query failed on every tag for
  // releases and the pane read "Nothing here." under "15 object(s)" — no error anywhere.
  const contentError = contentQ.error ? String(contentQ.error) : null;
  useEffect(() => {
    if (contentError) toast.error(`Couldn't load this list: ${contentError}`);
  }, [contentError]);

  const moveTo = useMoveToCollection();
  const mergeColl = useMergeCollections();
  const deleteColl = useDeleteCollection();
  const retagColl = useStartRetag(); // v0.14 D10; v0.31.23: background jobs
  const setQuickOpen = useSetQuickOpen(); // v0.20
  const reorderQuickOpenM = useReorderQuickOpen(); // v0.20
  const renameTagM = useRenameTag();
  const mergeTagsM = useMergeTagsManual();
  const deleteTagM = useDeleteTag();

  const showToast = (msg: string) => toast(msg);

  const toggleExpand = (id: string) =>
    setExpanded((prev) => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });

  const openObject = (o: TesseractObject) => {
    if (o.type === "custom_canvas") onOpenCanvas(o.id);
    else if (o.type === "note") onOpenNote(o.id);
    else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
    else if (o.type === "voice_memo") onOpenMemo(o.id); // v0.18
    // Bookmarks and images open the way they do on the Inbox (`Board.tsx`'s
    // `openObject`): the link in the default browser, the picture in the preview.
    // `thumbnailPath` is the image attachment's absolute path (`attach_thumbnails`),
    // the same file the Inbox previews — this screen's rows carry no `attachmentPath`.
    else if (o.type === "bookmark" && o.content)
      openUrl(o.content).catch((e) => toast.error(`Couldn't open link: ${String(e)}`));
    else if (o.type === "image" && o.thumbnailPath)
      setPreview({ src: convertFileSrc(o.thumbnailPath), path: o.thumbnailPath });
    else setInspectorId(o.id);
  };

  const move = (objectId: string, collectionId: string | null) =>
    moveTo.mutate(
      { objectId, collectionId },
      // v0.19.4 (ADR-0024): "Moved to Unfiled" no longer strands the Object — it goes
      // back to being Sync-managed, which is the opposite of what "pinned" said.
      {
        onSuccess: () =>
          showToast(collectionId ? "Moved · filed here" : "Moved to Unfiled · Sync manages it again"),
      },
    );

  // --- Folder tree drag/drop targets ---
  const dropOnCollection = (e: React.DragEvent, collectionId: string | null) => {
    e.preventDefault();
    setDragOverId(null);
    setDragOverUnfiled(false);
    const objectId = e.dataTransfer.getData(DND_MIME);
    if (objectId) move(objectId, collectionId);
  };

  const contentHeaderLabel = (): { title: string; count: number; badge: string | null } => {
    // v0.20: the root state counts Collections, not Objects — it is the shelf, so
    // the object count would be the wrong number. The sidebar is the full list of
    // Collections; this pane is only the ones you put on Quick Open.
    if (selection.kind === "root") return { title: "Quick Open", count: quickOpen.length, badge: null };
    if (selection.kind === "unfiled") return { title: "Unfiled", count: overview?.unfiledCount ?? 0, badge: null };
    if (selection.kind === "collection") {
      const c = overview?.collections.find((c) => c.id === selection.id);
      return { title: c?.name ?? "…", count: c?.memberCount ?? 0, badge: c ? (c.createdBy === "user" ? "user" : "sync") : null };
    }
    if (selection.kind === "tagInCollection") {
      const c = overview?.collections.find((c) => c.id === selection.collectionId);
      const t = c?.tags.find((t) => t.id === selection.tagId);
      return { title: `${c?.name ?? "…"} / ${t?.name ?? "…"}`, count: t?.count ?? 0, badge: null };
    }
    const t = allTags.find((t) => t.id === selection.tagId);
    return { title: `#${t?.name ?? "…"}`, count: t?.count ?? 0, badge: null };
  };
  const header = contentHeaderLabel();

  // v0.19.4 (ADR-0024): silence (or resume) Sync's tag proposals for this Collection
  // alone. `suggestTags` is optional on the type and undefined reads as on, matching
  // the column's DEFAULT 1.
  const toggleSuggestTags = async (c: CollectionSummary) => {
    const next = c.suggestTags === false;
    await api.setCollectionSuggestTags(c.id, next);
    await qc.invalidateQueries({ queryKey: ["folders"] });
    showToast(next ? "Tag suggestions resumed here" : "Tag suggestions stopped here");
  };

  // v0.20: matches Board.tsx's BOX_W/BOX_H so a folder made here and a box drawn on
  // the Canvas are the same size. Origin-anchored: this screen has no viewport to
  // derive a world position from, and Sync's layout moves it anyway.
  const NEW_BOX_W = 480;
  const NEW_BOX_H = 360;
  const createFolder = async (name: string) => {
    if (!name.trim()) return;
    const c = await api.createCollection(name.trim(), 0, 0, NEW_BOX_W, NEW_BOX_H);
    await qc.invalidateQueries({ queryKey: ["collections"] });
    setSelection({ kind: "collection", id: c.id });
    showToast("Folder created");
  };

  const renameCollection = (c: CollectionSummary) => setRenameCollDialog(c);
  const confirmRenameCollection = async (name: string) => {
    if (!renameCollDialog || name === renameCollDialog.name) return;
    await api.renameCollection(renameCollDialog.id, name);
    invalidateObjectViews(qc);
    showToast("Renamed");
  };

  const startMerge = (c: CollectionSummary) => {
    setMergeCollDialog({ loser: c });
    const other = (overview?.collections ?? []).find((o) => o.id !== c.id);
    setMergeSurvivorId(other?.id ?? "");
  };
  const confirmMerge = () => {
    if (!mergeCollDialog || !mergeSurvivorId) return;
    mergeColl.mutate(
      { loserId: mergeCollDialog.loser.id, survivorId: mergeSurvivorId },
      {
        onSuccess: () => {
          if (selection.kind === "collection" && selection.id === mergeCollDialog.loser.id)
            setSelection({ kind: "collection", id: mergeSurvivorId });
          showToast("Merged");
          setMergeCollDialog(null);
        },
      },
    );
  };

  const startDelete = (c: CollectionSummary) => {
    setDeleteCollDialog({ collection: c });
    setUnpinOnDelete(true);
  };
  const confirmDelete = () => {
    if (!deleteCollDialog) return;
    deleteColl.mutate(
      { id: deleteCollDialog.collection.id, unpinMembers: unpinOnDelete },
      {
        onSuccess: () => {
          // v0.20: after deleting what you were looking at, the overview is the
          // honest landing place — Unfiled is a different folder, not "back".
          if (selection.kind === "collection" && selection.id === deleteCollDialog.collection.id)
            setSelection({ kind: "root" });
          showToast("Deleted");
          setDeleteCollDialog(null);
        },
      },
    );
  };

  // v0.14 D10: redo this Collection's AI-applied tags, grounded in the Collection's
  // own vocabulary. v0.31.23: as one background job per member, like Rebuild AI tags
  // (its bar is in Settings and Insights → Background work); tags you or an import
  // added are kept.
  const startRetag = (c: CollectionSummary) => setRetagCollDialog({ collection: c });
  const confirmRetag = async () => {
    if (!retagCollDialog) return;
    try {
      const q = await retagColl.mutateAsync({ kind: "collection", collectionId: retagCollDialog.collection.id });
      toast(startedMessage(q));
      setRetagCollDialog(null);
    } catch (err) {
      toast.error(startFailedMessage(err));
    }
  };

  // --- v0.20: Quick Open ---

  const toggleQuickOpen = (c: CollectionSummary) => {
    const on = c.quickOpenRank == null;
    setQuickOpen.mutate(
      { id: c.id, on },
      { onSuccess: () => showToast(on ? "Added to Quick Open" : "Removed from Quick Open") },
    );
  };

  // Reorder-by-drag over the shelf. The dragged card is spliced into the hovered
  // card's slot as you move; only `onDrop` writes. `shelfOrder` is cleared on drop
  // and on drag-end so the server's order takes over again once the query settles.
  const shelfDragOver = (e: React.DragEvent, overId: string) => {
    if (!shelfDragId || shelfDragId === overId) return;
    e.preventDefault();
    const current = shelfOrder ?? quickOpen.map((c) => c.id);
    const from = current.indexOf(shelfDragId);
    const to = current.indexOf(overId);
    if (from === -1 || to === -1 || from === to) return;
    const next = [...current];
    next.splice(to, 0, ...next.splice(from, 1));
    setShelfOrder(next);
  };

  const commitShelfOrder = () => {
    const next = shelfOrder;
    setShelfDragId(null);
    setShelfOrder(null);
    if (next && next.length > 0) reorderQuickOpenM.mutate(next);
  };

  // One set of Collection actions, shared by the tree rows and the cards — the
  // context menus must not drift apart.
  const cardActions = (c: CollectionSummary): CollectionCardActions => ({
    toggleQuickOpen: () => toggleQuickOpen(c),
    rename: () => void renameCollection(c),
    merge: () => startMerge(c),
    retag: () => startRetag(c),
    toggleSuggestTags: () => void toggleSuggestTags(c),
    del: () => startDelete(c),
  });

  // --- Tag view actions ---
  const sortedTags = useMemo(() => {
    const t = q ? allTags.filter((t) => t.name.toLowerCase().includes(q)) : [...allTags];
    t.sort((a, b) => (tagSort === "name" ? a.name.localeCompare(b.name) : b.count - a.count));
    return t;
  }, [allTags, tagSort, q]);
  // v0.31.1: tags used by 3 Objects or fewer fold into a "Less used" section below the
  // rest (lib/tagGroups.ts). Open or shut is a per-machine convenience, so localStorage.
  const { shown: bigTags, tucked: smallTags } = useMemo(() => splitTags(sortedTags, { searching: !!q }), [sortedTags, q]);
  const [smallTagsOpen, setSmallTagsOpen] = useState(() => {
    try {
      return localStorage.getItem("tesseract-tags-small-open") === "1";
    } catch {
      return false;
    }
  });
  const toggleSmallTags = () => {
    const next = !smallTagsOpen;
    setSmallTagsOpen(next);
    try {
      localStorage.setItem("tesseract-tags-small-open", next ? "1" : "0");
    } catch {
      // storage can be unavailable; the toggle still works for this session
    }
  };
  const tagRow = (t: TagCount) => (
    <div
      key={t.id}
      className={"tag-row" + (selection.kind === "tag" && selection.tagId === t.id ? " selected" : "")}
      onClick={() => (tagSelectMode ? toggleTagSelected(t.id) : setSelection({ kind: "tag", tagId: t.id }))}
    >
      {tagSelectMode && (
        <input type="checkbox" checked={tagSelected.has(t.id)} onChange={() => toggleTagSelected(t.id)} />
      )}
      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>#{t.name}</span>
      <span style={{ fontSize: "var(--text-xs)", color: "var(--muted-foreground)" }}>{t.count}</span>
      {!tagSelectMode && (
        <span style={{ display: "flex", gap: "0.25rem" }}>
          <button
            title="Rename"
            onClick={(e) => {
              e.stopPropagation();
              void renameTag(t);
            }}
            style={{ display: "inline-flex", alignItems: "center" }}
          >
            <Pencil size={14} />
          </button>
          <button
            title="Delete"
            onClick={(e) => {
              e.stopPropagation();
              deleteTag(t);
            }}
            style={{ display: "inline-flex", alignItems: "center" }}
          >
            <X size={14} />
          </button>
        </span>
      )}
    </div>
  );

  const toggleTagSelected = (id: string) =>
    setTagSelected((prev) => {
      const s = new Set(prev);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      return s;
    });

  const renameTag = (t: TagCount) => setRenameTagDialog(t);
  const confirmRenameTag = async (name: string) => {
    if (!renameTagDialog || name === renameTagDialog.name) return;
    const result = await renameTagM.mutateAsync({ id: renameTagDialog.id, name });
    showToast(result.id === renameTagDialog.id ? "Tag renamed" : `Merged into existing tag "${result.name}"`);
  };

  const deleteTag = (t: TagCount) => setDeleteTagDialog(t);
  const confirmDeleteTag = () => {
    if (!deleteTagDialog) return;
    const t = deleteTagDialog;
    deleteTagM.mutate(t.id, { onSuccess: () => showToast("Tag deleted") });
    if (selection.kind === "tag" && selection.tagId === t.id) setSelection({ kind: "root" });
    setDeleteTagDialog(null);
  };

  const openTagMerge = () => {
    const ids = [...tagSelected];
    if (ids.length < 2) return;
    setTagMergeDialog({ tagIds: ids });
    setTagMergeSurvivor(ids[0]);
  };
  const confirmTagMerge = async () => {
    if (!tagMergeDialog) return;
    const losers = tagMergeDialog.tagIds.filter((id) => id !== tagMergeSurvivor);
    for (const loserId of losers) {
      await mergeTagsM.mutateAsync({ loserId, survivorId: tagMergeSurvivor });
    }
    showToast(`Merged ${losers.length + 1} tags`);
    setTagMergeDialog(null);
    setTagSelected(new Set());
    setTagSelectMode(false);
  };

  return (
    // The same waits as `TooltipLayer`, for the folders' own tooltips.
    <TooltipProvider delayDuration={500} skipDelayDuration={300} disableHoverableContent>
    <div ref={rootRef} className="folders-screen">
      <aside className={"folders-sidebar" + (sidebarOpen ? "" : " collapsed") + (treeAside ? " aside" : "")}>
        <div className="folders-sidebar-header">
          <span className="folders-sidebar-heading">Vault</span>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            title="New folder"
            onClick={() => setNewCollDialog(true)}
          >
            <Plus size={14} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            title="Collapse sidebar"
            onClick={() => setSidebarOpen(false)}
          >
            <PanelLeftClose size={14} />
          </Button>
        </div>

        {/* v0.20: the Folders tab IS the way back to the Quick Open root — there is no
            root row in the tree. `onValueChange` alone isn't enough: Radix doesn't fire
            it when you click the tab that's already active, which is exactly the click
            that means "take me back to the shelf". Hence the `onClick` as well. */}
        <Tabs
          value={tab}
          onValueChange={(v) => {
            setTab(v as "folders" | "tags");
            if (v === "folders") setSelection({ kind: "root" });
          }}
          className="px-2"
        >
          <TabsList className="w-full">
            <TabsTrigger value="folders" onClick={() => setSelection({ kind: "root" })}>
              <FolderIcon size={14} /> Folders
            </TabsTrigger>
            <TabsTrigger value="tags">
              <TagIcon size={14} /> Tags
            </TabsTrigger>
          </TabsList>
        </Tabs>

        {/* Client-side filter over data already in hand — no query, no round trip. */}
        <div className="folders-search">
          <SearchIcon size={16} className="folders-search-icon" />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={tab === "folders" ? "Search folders…" : "Search tags…"}
            className="h-8 pl-8.5"
          />
        </div>

        {tab === "folders" ? (
          <div className="folders-tree">
            <div
              className={
                "folder-row" +
                (selection.kind === "unfiled" ? " selected" : "") +
                (dragOverUnfiled ? " drag-over" : "")
              }
              onClick={() => setSelection({ kind: "unfiled" })}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverUnfiled(true);
              }}
              onDragLeave={() => setDragOverUnfiled(false)}
              onDrop={(e) => dropOnCollection(e, null)}
            >
              <span className="folder-chevron" />
              <span className="folder-glyph">
                <InboxIcon size={16} strokeWidth={1.75} />
              </span>
              <span className="folder-name">Unfiled</span>
              <span className="folder-count">{overview?.unfiledCount ?? 0}</span>
            </div>

            {visibleCollections.map((c) => (
              <FolderTreeItem
                key={c.id}
                collection={c}
                selected={selection.kind === "collection" && selection.id === c.id}
                isExpanded={expanded.has(c.id)}
                dragOver={dragOverId === c.id}
                onSelect={() => setSelection({ kind: "collection", id: c.id })}
                onToggle={() => toggleExpand(c.id)}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverId(c.id);
                }}
                onDragLeave={() => setDragOverId((id) => (id === c.id ? null : id))}
                onDrop={(e) => dropOnCollection(e, c.id)}
                onInspect={(o) => setInspectorId(o.id)}
                onOpen={openObject}
                onDragStartMember={(e, id) => e.dataTransfer.setData(DND_MIME, id)}
                actions={cardActions(c)}
              />
            ))}
            {q && visibleCollections.length === 0 && (
              <div className="folders-empty-hint">No folder matches "{filter}".</div>
            )}
          </div>
        ) : (
          <>
            <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", padding: "0.375rem 1rem 0.5rem", fontSize: "var(--text-sm)" }}>
              <span style={{ color: "var(--muted-foreground)" }}>Sort:</span>
              <button onClick={() => setTagSort("name")} style={{ fontWeight: tagSort === "name" ? 700 : 400 }}>
                Name
              </button>
              <button onClick={() => setTagSort("count")} style={{ fontWeight: tagSort === "count" ? 700 : 400 }}>
                Count
              </button>
              <span style={{ flex: 1 }} />
              <button
                onClick={() => {
                  setTagSelectMode((m) => !m);
                  setTagSelected(new Set());
                }}
              >
                {tagSelectMode ? "Done" : "Select"}
              </button>
            </div>
            {tagSelectMode && tagSelected.size >= 2 && (
              <div style={{ padding: "0 1rem 0.5rem" }}>
                <button onClick={openTagMerge}>Merge ({tagSelected.size})…</button>
              </div>
            )}
            <div className="tag-list">
              {bigTags.map(tagRow)}
              {smallTags.length > 0 && (
                <button
                  className="tag-section-toggle"
                  onClick={toggleSmallTags}
                  aria-expanded={smallTagsOpen}
                  title={`Tags on ${SMALL_TAG_MAX} items or fewer`}
                >
                  <span>Less used</span>
                  {smallTagsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span className="tag-section-count">{smallTags.length}</span>
                </button>
              )}
              {smallTagsOpen && smallTags.map(tagRow)}
              {sortedTags.length === 0 && (
                <div style={{ padding: "0.625rem", color: "var(--muted-foreground)", fontSize: "var(--text-base)" }}>No tags yet.</div>
              )}
            </div>
          </>
        )}
      </aside>

      <div className="folders-content">
        <div className="folders-content-header">
          {!sidebarOpen && !treeAside && (
            <Button
              variant="ghost"
              size="icon"
              className="size-7"
              title="Show sidebar"
              onClick={() => setSidebarOpen(true)}
            >
              <PanelLeftOpen size={14} />
            </Button>
          )}
          {selection.kind !== "root" && (
            <Button variant="ghost" size="icon" className="-ml-2 size-7" title="Back" onClick={() => setSelection({ kind: "root" })}>
              <ChevronLeft size={16} />
            </Button>
          )}
          <strong style={{ fontSize: "var(--text-lg)", fontWeight: "var(--font-weight-semibold)", letterSpacing: "-0.005em" }}>{header.title}</strong>
          <span style={{ fontSize: "var(--text-sm)", color: "var(--muted-foreground)" }}>
            {selection.kind === "root"
              ? `${header.count} collection${header.count === 1 ? "" : "s"}`
              : `${header.count} object${header.count === 1 ? "" : "s"}`}
            {header.badge && ` · ${header.badge === "sync" ? "Created by Sync" : "Created by you"}`}
          </span>
        </div>

        {selection.kind === "root" ? (
          // v0.20: the root view is the Quick Open shelf and nothing else. The full
          // list of Collections is the sidebar's job — repeating it as a second grid
          // here made the shelf the smaller half of a screen that says the same thing
          // twice. Shelf, then what you touched last.
          <div className="folders-content-list">
            {quickOpen.length === 0 ? (
              <div className="folders-empty-hint">
                {collections.length === 0
                  ? "No folders yet. Run Sync from the Board, or make one with ＋."
                  : "Nothing on Quick Open yet — right-click a folder in the sidebar to put it here."}
              </div>
            ) : (
              <>
                {/* No heading above the shelf at all — the content header already says
                    "Quick Open", and this pane has nothing else to distinguish it from.
                    Drag-to-reorder is discoverable from the cards themselves (they carry
                    it in their `title`), so it doesn't need standing instructions. */}
                <div className="collection-grid">
                  {quickOpen.map((c) => (
                    <CollectionCard
                      key={c.id}
                      collection={c}
                      isQuickOpen
                      draggable
                      isDragging={shelfDragId === c.id}
                      dragOver={dragOverId === c.id}
                      onOpen={() => setSelection({ kind: "collection", id: c.id })}
                      onDragStart={(e) => {
                        e.dataTransfer.setData(COLLECTION_DND_MIME, c.id);
                        e.dataTransfer.effectAllowed = "move";
                        setShelfDragId(c.id);
                        setShelfOrder(quickOpen.map((x) => x.id));
                      }}
                      onDragEnd={commitShelfOrder}
                      onDragOver={(e) => {
                        // Two different drags land here: reordering the shelf, and
                        // filing an Object into this Collection.
                        if (shelfDragId) {
                          shelfDragOver(e, c.id);
                          return;
                        }
                        e.preventDefault();
                        setDragOverId(c.id);
                      }}
                      onDragLeave={() => setDragOverId((id) => (id === c.id ? null : id))}
                      onDrop={(e) => {
                        if (shelfDragId) {
                          e.preventDefault();
                          commitShelfOrder();
                          return;
                        }
                        dropOnCollection(e, c.id);
                      }}
                      actions={cardActions(c)}
                    />
                  ))}
                </div>
              </>
            )}

            {recent.length > 0 && (
              <>
                <div className="folders-section-heading">
                  <span className="section-label">Recent</span>
                </div>
                {recent.map((o) => (
                  <ContentRow
                    key={o.id}
                    object={o}
                    overview={overview}
                    onInspect={() => setInspectorId(o.id)}
                    onOpen={() => openObject(o)}
                    onMove={(collectionId) => move(o.id, collectionId)}
                  />
                ))}
              </>
            )}
          </div>
        ) : (
          <div className="folders-content-list">
            {contentError ? (
              <div role="alert" style={{ padding: "1rem", fontSize: "var(--text-base)" }}>
                <div style={{ color: "var(--destructive)" }}>Couldn't load this list.</div>
                <div style={{ color: "var(--muted-foreground)", marginTop: "0.25rem" }}>{contentError}</div>
                <Button variant="outline" size="sm" className="mt-2" onClick={() => void contentQ.refetch()}>
                  Try again
                </Button>
              </div>
            ) : (
              content.length === 0 &&
              !contentQ.isLoading && (
                <div style={{ padding: "1rem", color: "var(--muted-foreground)", fontSize: "var(--text-base)" }}>Nothing here.</div>
              )
            )}
            {content.map((o) => (
              <ContentRow
                key={o.id}
                object={o}
                overview={overview}
                onInspect={() => setInspectorId(o.id)}
                onOpen={() => openObject(o)}
                onMove={(collectionId) => move(o.id, collectionId)}
              />
            ))}
          </div>
        )}
      </div>

      <AnimatedInspector open={inspectorId !== null} objectId={inspectorId} onClose={() => setInspectorId(null)} onNavigate={(peer) => setInspectorId(peer.id)} />

      {preview && <ImageLightbox preview={preview} onClose={() => setPreview(null)} />}

      {/* Merge Collection dialog */}
      <Dialog open={!!mergeCollDialog} onOpenChange={(o) => !o && setMergeCollDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Merge "{mergeCollDialog?.loser.name}" into…</DialogTitle>
            <DialogDescription>
              Members move to the survivor; "{mergeCollDialog?.loser.name}" is deleted. Pins are untouched.
            </DialogDescription>
          </DialogHeader>
          {/* Default (h-9) trigger, not the dense sm one, to line up with the dialog's
              default-size Buttons. */}
          <Select value={mergeSurvivorId} onValueChange={setMergeSurvivorId}>
            <SelectTrigger aria-label="Survivor Collection" className="w-full">
              <SelectValue placeholder="Choose a Collection…" />
            </SelectTrigger>
            <SelectContent>
              {(overview?.collections ?? [])
                .filter((c) => c.id !== mergeCollDialog?.loser.id)
                .map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <DialogFooter>
            <Button variant="outline" onClick={() => setMergeCollDialog(null)}>
              Cancel
            </Button>
            <Button onClick={confirmMerge} disabled={!mergeSurvivorId}>
              Merge
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Collection dialog */}
      <Dialog open={!!deleteCollDialog} onOpenChange={(o) => !o && setDeleteCollDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete "{deleteCollDialog?.collection.name}"?</DialogTitle>
            <DialogDescription>
              {deleteCollDialog?.collection.memberCount} object(s) become Unfiled. The folder/box itself is removed.
            </DialogDescription>
          </DialogHeader>
          <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", fontSize: "var(--text-sm)" }}>
            <input type="checkbox" checked={unpinOnDelete} onChange={(e) => setUnpinOnDelete(e.target.checked)} />
            Let Sync re-file the members
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteCollDialog(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDelete}>
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Re-tag with AI confirm (v0.14 D10) */}
      <Dialog open={!!retagCollDialog} onOpenChange={(o) => !o && !retagColl.isPending && setRetagCollDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Re-tag with AI</DialogTitle>
            <DialogDescription>
              Redoes the AI-applied tags of this folder's items, grounded in the folder, in the background. Tags
              you or an import added are kept.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRetagCollDialog(null)} disabled={retagColl.isPending}>
              Cancel
            </Button>
            <Button onClick={() => void confirmRetag()} disabled={retagColl.isPending}>
              {retagColl.isPending ? "Starting…" : "Re-tag"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Tag merge survivor picker */}
      <Dialog open={!!tagMergeDialog} onOpenChange={(o) => !o && setTagMergeDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Keep which tag name?</DialogTitle>
          </DialogHeader>
          <div>
            {(tagMergeDialog?.tagIds ?? []).map((id) => {
              const t = allTags.find((t) => t.id === id);
              return (
                <label key={id} style={{ display: "block", fontSize: "var(--text-base)", marginBottom: "0.5rem" }}>
                  <input
                    type="radio"
                    checked={tagMergeSurvivor === id}
                    onChange={() => setTagMergeSurvivor(id)}
                  />{" "}
                  {t?.name ?? id}{" "}
                  <span style={{ color: "var(--muted-foreground)", fontSize: "var(--text-sm)" }}>({t?.count ?? 0} uses)</span>
                </label>
              );
            })}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTagMergeDialog(null)}>
              Cancel
            </Button>
            <Button onClick={() => void confirmTagMerge()}>Merge</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* v0.20: ＋ in the sidebar header. Same `create_collection` the Board's box
          tool calls, at the same default box size — a Collection made here is a real
          Canvas box the moment you open the Inbox (CONTEXT.md: a Folder and a box
          are two renderings of one Collection). */}
      <TextPromptDialog
        open={newCollDialog}
        onOpenChange={setNewCollDialog}
        title="New folder"
        initialValue=""
        confirmLabel="Create"
        onConfirm={(name) => void createFolder(name)}
      />
      <TextPromptDialog
        open={!!renameCollDialog}
        onOpenChange={(o) => !o && setRenameCollDialog(null)}
        title="Rename folder"
        initialValue={renameCollDialog?.name ?? ""}
        confirmLabel="Rename"
        onConfirm={(name) => void confirmRenameCollection(name)}
      />
      <TextPromptDialog
        open={!!renameTagDialog}
        onOpenChange={(o) => !o && setRenameTagDialog(null)}
        title="Rename tag"
        initialValue={renameTagDialog?.name ?? ""}
        confirmLabel="Rename"
        onConfirm={(name) => void confirmRenameTag(name)}
      />

      <AlertDialog open={!!deleteTagDialog} onOpenChange={(o) => !o && setDeleteTagDialog(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete tag "{deleteTagDialog?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              Removes it from {deleteTagDialog?.count} object(s). This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40"
              onClick={confirmDeleteTag}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
    </TooltipProvider>
  );
}
