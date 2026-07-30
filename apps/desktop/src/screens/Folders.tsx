import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Folder as FolderIcon,
  Inbox as InboxIcon,
  Pencil,
  Pin,
  Tag as TagIcon,
  User as UserIcon,
  X,
} from "lucide-react";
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
  useRetagCollection,
  useTagMembers,
  useTagsWithCounts,
} from "../lib/queries";
import { summarize } from "../lib/tiptap";
import { AnimatedInspector } from "../components/Inspector";
import TypeIcon from "../components/TypeIcon";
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

// v0.8 D2: rows carry their object id via this custom MIME so a folder/Unfiled row
// can accept the drop; native file drags never carry it, so nothing else matches.
const DND_MIME = "application/x-tesseract-object-id";

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function titleFor(o: TesseractObject): string {
  if (o.type === "note") return summarize(o.content).title || "New note";
  if (o.type === "bookmark") return o.title || o.content || "Bookmark";
  return o.title || o.aiTitle || o.type.replace("_", " ");
}
function snippetFor(o: TesseractObject): string {
  if (o.type === "note") return summarize(o.content).snippet;
  return o.aiSummary ?? "";
}

type Selection =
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
  object: ObjectWithTags;
  overview: { collections: CollectionSummary[]; unfiledCount: number } | undefined;
  onInspect: () => void;
  onOpen: () => void;
  onMove: (collectionId: string | null) => void;
}) {
  const snippet = snippetFor(object);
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
          <span className="content-row-glyph">
            <TypeIcon type={object.type} />
          </span>
          <div className="content-row-body">
            <div className="content-row-title" style={{ display: "flex", alignItems: "center", gap: 5 }}>
              {object.pinned && <Pin size={12} style={{ flexShrink: 0, color: "var(--accent-text)" }} />}
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {titleFor(object)}
              </span>
            </div>
            <div className="content-row-meta">
              <span>{fmtDate(object.modifiedAt)}</span>
              {snippet && <span>· {snippet}</span>}
              {object.tags.map((t) => (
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
  actions: {
    rename: () => void;
    merge: () => void;
    retag: () => void;
    toggleSuggestTags: () => void;
    del: () => void;
  };
}) {
  const membersQ = useCollectionMembers(c.id, null, isExpanded);
  const members = membersQ.data ?? [];
  return (
    <div>
      <ContextMenu>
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
                isExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />
              ) : null}
            </button>
            <span className="folder-glyph" title={c.createdBy === "user" ? "User-created" : "Sync-created"}>
              {c.createdBy === "user" ? (
                <UserIcon size={14} strokeWidth={1.75} />
              ) : (
                <Bot size={14} strokeWidth={1.75} />
              )}
            </span>
            <span className="folder-name">{c.name}</span>
            <span className="folder-count">{c.memberCount}</span>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent>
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
export default function Folders({
  onOpenNote,
  onOpenCanvas,
  onOpenDrawing,
  onOpenMemo,
}: {
  onOpenNote: (id: string) => void;
  /** v0.17: open a Custom Canvas found here (ADR-0020). */
  onOpenCanvas: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  /** v0.18: open a Voice Memo's transcript + player. */
  onOpenMemo: (id: string) => void;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"folders" | "tags">("folders");
  const [selection, setSelection] = useState<Selection>({ kind: "unfiled" });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null); // null-id sentinel = "unfiled"
  const [dragOverUnfiled, setDragOverUnfiled] = useState(false);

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

  const moveTo = useMoveToCollection();
  const mergeColl = useMergeCollections();
  const deleteColl = useDeleteCollection();
  const retagColl = useRetagCollection(); // v0.14 D10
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
          if (selection.kind === "collection" && selection.id === deleteCollDialog.collection.id)
            setSelection({ kind: "unfiled" });
          showToast("Deleted");
          setDeleteCollDialog(null);
        },
      },
    );
  };

  // v0.14 D10: strips this Collection's AI-applied tags, sweeps orphaned tags,
  // then re-suggests grounded in the Collection's own (surviving) vocabulary.
  const startRetag = (c: CollectionSummary) => setRetagCollDialog({ collection: c });
  const confirmRetag = () => {
    if (!retagCollDialog) return;
    const collectionId = retagCollDialog.collection.id;
    retagColl.mutate(collectionId, {
      onSuccess: (result) => {
        toast.success(
          `Re-tagged ${result.tagged} item${result.tagged === 1 ? "" : "s"} (${result.tagsRemoved} AI tag${
            result.tagsRemoved === 1 ? "" : "s"
          } removed)`,
        );
        setRetagCollDialog(null);
      },
      onError: (err) => {
        toast.error(String(err));
      },
    });
  };

  // --- Tag view actions ---
  const sortedTags = useMemo(() => {
    const t = [...allTags];
    t.sort((a, b) => (tagSort === "name" ? a.name.localeCompare(b.name) : b.count - a.count));
    return t;
  }, [allTags, tagSort]);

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
    if (selection.kind === "tag" && selection.tagId === t.id) setSelection({ kind: "unfiled" });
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
    <div className="folders-screen">
      <aside className="folders-sidebar">
        <Tabs value={tab} onValueChange={(v) => setTab(v as "folders" | "tags")} className="px-2 pt-2">
          <TabsList className="w-full">
            <TabsTrigger value="folders">
              <FolderIcon size={14} /> Folders
            </TabsTrigger>
            <TabsTrigger value="tags">
              <TagIcon size={14} /> Tags
            </TabsTrigger>
          </TabsList>
        </Tabs>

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
                <InboxIcon size={14} strokeWidth={1.75} />
              </span>
              <span className="folder-name">Unfiled</span>
              <span className="folder-count">{overview?.unfiledCount ?? 0}</span>
            </div>

            {(overview?.collections ?? []).map((c) => (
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
                actions={{
                  rename: () => void renameCollection(c),
                  merge: () => startMerge(c),
                  retag: () => startRetag(c),
                  toggleSuggestTags: () => void toggleSuggestTags(c),
                  del: () => startDelete(c),
                }}
              />
            ))}
          </div>
        ) : (
          <>
            <div style={{ display: "flex", gap: 6, alignItems: "center", padding: "6px 10px", fontSize: 12 }}>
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
              <div style={{ padding: "0 10px 6px" }}>
                <button onClick={openTagMerge}>Merge ({tagSelected.size})…</button>
              </div>
            )}
            <div className="tag-list">
              {sortedTags.map((t) => (
                <div
                  key={t.id}
                  className={"tag-row" + (selection.kind === "tag" && selection.tagId === t.id ? " selected" : "")}
                  onClick={() =>
                    tagSelectMode ? toggleTagSelected(t.id) : setSelection({ kind: "tag", tagId: t.id })
                  }
                >
                  {tagSelectMode && (
                    <input type="checkbox" checked={tagSelected.has(t.id)} onChange={() => toggleTagSelected(t.id)} />
                  )}
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    #{t.name}
                  </span>
                  <span style={{ fontSize: 11, color: "var(--muted-foreground)" }}>{t.count}</span>
                  {!tagSelectMode && (
                    <span style={{ display: "flex", gap: 2 }}>
                      <button
                        title="Rename"
                        onClick={(e) => {
                          e.stopPropagation();
                          void renameTag(t);
                        }}
                        style={{ fontSize: 10, display: "inline-flex", alignItems: "center" }}
                      >
                        <Pencil size={11} />
                      </button>
                      <button
                        title="Delete"
                        onClick={(e) => {
                          e.stopPropagation();
                          deleteTag(t);
                        }}
                        style={{ fontSize: 10, display: "inline-flex", alignItems: "center" }}
                      >
                        <X size={11} />
                      </button>
                    </span>
                  )}
                </div>
              ))}
              {sortedTags.length === 0 && (
                <div style={{ padding: 10, color: "var(--muted-foreground)", fontSize: 12 }}>No tags yet.</div>
              )}
            </div>
          </>
        )}
      </aside>

      <div className="folders-content">
        <div className="folders-content-header">
          <strong style={{ fontSize: 14 }}>{header.title}</strong>
          <span style={{ fontSize: 12, color: "var(--muted-foreground)" }}>{header.count} object(s)</span>
          {header.badge && <span className="section-label">{header.badge}</span>}
        </div>
        <div className="folders-content-list">
          {content.length === 0 && (
            <div style={{ padding: 16, color: "var(--muted-foreground)", fontSize: 13 }}>Nothing here.</div>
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
      </div>

      <AnimatedInspector open={inspectorId !== null} objectId={inspectorId} onClose={() => setInspectorId(null)} onNavigate={(peer) => setInspectorId(peer.id)} />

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
          <label style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 12 }}>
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
              Removes AI-applied tags from this folder's items and suggests new ones grounded in the folder. Tags
              you or an import added are kept.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRetagCollDialog(null)} disabled={retagColl.isPending}>
              Cancel
            </Button>
            <Button onClick={confirmRetag} disabled={retagColl.isPending}>
              {retagColl.isPending ? "Re-tagging…" : "Confirm"}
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
                <label key={id} style={{ display: "block", fontSize: 13, marginBottom: 4 }}>
                  <input
                    type="radio"
                    checked={tagMergeSurvivor === id}
                    onChange={() => setTagMergeSurvivor(id)}
                  />{" "}
                  {t?.name ?? id}{" "}
                  <span style={{ color: "var(--muted-foreground)", fontSize: 11 }}>({t?.count ?? 0} uses)</span>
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
  );
}
