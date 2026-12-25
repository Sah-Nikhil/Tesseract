import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ToolbarButton from "../components/ToolbarButton";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bookmark, ChevronLeft, ChevronRight, FileText, FileType2, Image, LayoutDashboard, ListTodo, PenLine } from "lucide-react";
import type { CanvasObject } from "@tesseract/shared";
import { bookmarkUrl } from "@tesseract/shared";
import * as api from "../lib/api";
import {
  invalidateObjectViews,
  useCanvasObjects,
  useCanvasOpenZoom,
  useCanvasPreviews,
  useCustomCanvas,
} from "../lib/queries";
import { EMPTY_DOC } from "../lib/tiptap";
import { FILE_FILTERS, addFilesTo, cascadeFrom } from "../lib/addToInbox";
import { pasteToInbox } from "../lib/inbox-paste";
import { useSpawnPoint } from "../lib/spawn";
import { registerBoardActions, type BoardActions } from "../lib/board-actions";
import { pushUndo } from "../lib/undo";
import { openFailed } from "../lib/useOpenOutside";
import { confirmAction } from "../lib/confirm";
import { useFileDrop } from "../lib/use-file-drop";
import { AnimatedInspector } from "../components/Inspector";
import CanvasSurface, { type CanvasSurfaceHandle } from "../components/CanvasSurface";
import CardContextMenu, { type CardMenuState } from "../components/CardContextMenu";
import { useRetagObjects } from "../components/RetagProgress";
import ObjectCard, { titleFor } from "../components/ObjectCard";
import CanvasCardBody from "../components/CanvasCardBody";
import ImageLightbox, { type ImagePreview } from "../components/ImageLightbox";
import BookmarkCard from "../components/BookmarkCard";
import InlineNoteCard from "../components/InlineNoteCard";
import TodoCard from "../components/TodoCard";
import TextPromptDialog from "../components/TextPromptDialog";
import TrashCanvasDialog from "../components/TrashCanvasDialog";
import "../board.css";
import "../components/canvas-card.css";

/**
 * v0.17 (ADR-0020): a named freeform surface that is itself an Object.
 *
 * Shares `<CanvasSurface>` with the Inbox, so pan/zoom/drag feel identical by
 * construction rather than by careful re-implementation. What it deliberately does
 * NOT have (D14):
 *   - **Collection boxes.** `collections` has no `canvas_id` column, so a box is
 *     structurally an Inbox concept. Offering one here would promise something the
 *     data model can't keep.
 *   - **A Sync button.** Sync is Inbox-only by definition (CONTEXT.md), and the
 *     Rust side is scoped so it can't reach these children even if invoked.
 *
 * Children are ordinary `objects` rows with `canvas_id` = this canvas, so they are
 * searchable, taggable, in the graph, and on the Timeline — exactly like Inbox
 * Objects. That is the whole point of the phase.
 */
const MAX_DEPTH = 2; // D13

export default function CustomCanvas({
  canvasObjectId,
  focusId,
  onOpenNote,
  onOpenDrawing,
  onOpenCanvas,
  onOpenMemo,
  onOpenInsights,
  onNavigateToCanvas,
  onNavigateToBoard,
  onBack,
}: {
  canvasObjectId: string;
  /** v0.31.1: a card to centre and flash on arrival (Ctrl+K opening a note that lives here). */
  focusId?: string;
  onOpenNote: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  onOpenCanvas: (id: string) => void;
  /** v0.18: open a Voice Memo's transcript + player. */
  onOpenMemo: (id: string) => void;
  onOpenInsights?: (id: string) => void;
  onNavigateToCanvas: (id: string) => void;
  onNavigateToBoard: () => void;
  /** Absent when Back would be the Inbox, which the path beside it leads to. */
  onBack?: () => void;
}) {
  const qc = useQueryClient();
  const viewQ = useCustomCanvas(canvasObjectId);
  const canvasId = viewQ.data?.canvas.id;
  const depth = viewQ.data?.depth ?? 1;
  const objectsQ = useCanvasObjects(canvasId);
  const objects = useMemo(() => objectsQ.data ?? [], [objectsQ.data]);

  const surfaceRef = useRef<CanvasSurfaceHandle>(null);
  // v0.30.7: Settings → General → how a canvas frames itself on opening.
  const openZoom = useCanvasOpenZoom();

  // v0.31.1: arriving for one card (Ctrl+K), centre and flash it once its card exists.
  // After the arrival fit, not before it: revealCard marks the view as adjusted, so a
  // reveal that ran first would stop the fit, and a fit that ran after would undo it.
  const revealedRef = useRef(false);
  const focusPresent = !!focusId && objects.some((o) => o.id === focusId);
  useEffect(() => {
    if (!focusId || !focusPresent || !openZoom.ready || revealedRef.current) return;
    const t = setTimeout(() => {
      revealedRef.current = true;
      surfaceRef.current?.revealCard(focusId);
    }, 250);
    return () => clearTimeout(t);
  }, [focusId, focusPresent, openZoom.ready]);

  const cards = useMemo(
    () => objects.map((o) => ({ id: o.id, x: o.canvasX ?? 100, y: o.canvasY ?? 100 })),
    [objects],
  );
  const objectById = useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects]);

  // Nested canvases get the same live preview treatment as on the Inbox.
  const nestedIds = useMemo(
    () => objects.filter((o) => o.type === "custom_canvas").map((o) => o.id),
    [objects],
  );
  const previewsQ = useCanvasPreviews(nestedIds);
  const previewById = useMemo(
    () => new Map((previewsQ.data ?? []).map((p) => [p.objectId, p])),
    [previewsQ.data],
  );

  const [menu, setMenu] = useState<CardMenuState | null>(null);
  const [preview, setPreview] = useState<ImagePreview | null>(null);
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [bookmarkDialogOpen, setBookmarkDialogOpen] = useState(false);
  const [newCanvasDialogOpen, setNewCanvasDialogOpen] = useState(false);
  const [todoDialogOpen, setTodoDialogOpen] = useState(false);
  const [renameDialog, setRenameDialog] = useState<{ id: string; title: string } | null>(null);
  const [renameCanvasOpen, setRenameCanvasOpen] = useState(false);
  const [trashTarget, setTrashTarget] = useState<CanvasObject | null>(null);

  const refresh = useCallback(() => invalidateObjectViews(qc), [qc]);

  // v0.17.2 (ADR-0022): same manual fetch the Inbox offers. A Custom Canvas child is
  // an ordinary Object, so it gets the same affordance — and unlike Sync, previews
  // are not an Inbox-only concept (a fetch reads one row; it doesn't file anything).
  const retagObjects = useRetagObjects(); // v0.31.23
  const refreshPreview = useCallback(
    async (o: CanvasObject) => {
      const had = !!o.aiTitle || !!o.attachmentPath;
      try {
        await api.refreshLinkPreview(o.id);
        refresh();
        toast(had ? "Preview refreshed" : "Preview fetched");
      } catch (e) {
        toast.error(`Couldn't fetch preview: ${String(e)}`);
      }
    },
    [refresh],
  );

  const worldCenter = useCallback(
    () => surfaceRef.current?.worldCenter() ?? { x: 100, y: 100 },
    [],
  );
  const clientToWorld = useCallback(
    (cx: number, cy: number) => surfaceRef.current?.clientToWorld(cx, cy) ?? { x: 0, y: 0 },
    [],
  );
  // v0.18.3: same free-slot spawn the Inbox uses — every create path here goes
  // through it instead of `worldCenter()`, so nothing lands on top of a card.
  const spawnPoint = useSpawnPoint(cards, worldCenter);

  const navigateFromInspector = useCallback(
    (peer: { id: string; type: string }) => {
      if (peer.type === "note") onOpenNote(peer.id);
      else setInspectorId(peer.id);
    },
    [onOpenNote],
  );

  const openObject = useCallback(
    async (o: CanvasObject) => {
      if (o.type === "custom_canvas") onOpenCanvas(o.id);
      else if (o.type === "note") onOpenNote(o.id);
      else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
      else if (o.type === "voice_memo") onOpenMemo(o.id); // v0.18
      else if (o.type === "bookmark" && o.content) await openUrl(o.content);
      else if (o.type === "image" && o.attachmentPath)
        setPreview({ src: convertFileSrc(o.attachmentPath), path: o.attachmentPath });
      // Also without a path: see `Board.tsx`.
      else if (o.attachmentPath || o.type === "pdf" || o.type === "video")
        await api.openAttachment(o.id).catch((e) => openFailed(o, e));
    },
    [onOpenCanvas, onOpenNote, onOpenDrawing, onOpenMemo],
  );

  // v0.16 D5: every create path is undoable by soft-deleting what it produced.
  const pushCreateUndo = useCallback(
    (objectId: string, label: string) => {
      pushUndo({
        route: "canvas",
        label,
        objectId,
        undo: async () => {
          await api.deleteObject(objectId);
          invalidateObjectViews(qc);
        },
      });
    },
    [qc],
  );

  // --- create actions (no auto-file-into-box — there are no boxes here, D14) ---

  const newNote = async () => {
    if (!canvasId) return;
    const c = spawnPoint();
    const o = await api.createObject({
      type: "note",
      title: null,
      content: JSON.stringify(EMPTY_DOC),
      source: "inbox",
      canvasId,
      canvasX: c.x,
      canvasY: c.y,
    });
    refresh();
    pushCreateUndo(o.id, "New note");
    // Unlike the Inbox, this does NOT jump to the Notes editor — the card is
    // editable in place (D6), which is the point of a text card.
  };

  const newTodo = async (title: string) => {
    if (!canvasId) return;
    const c = spawnPoint();
    const o = await api.createObject({
      type: "task",
      title,
      content: null,
      source: "inbox",
      canvasId,
      canvasX: c.x,
      canvasY: c.y,
    });
    await api.setTaskStatus(o.id, "todo");
    refresh();
    pushCreateUndo(o.id, "New todo");
  };

  const newDrawing = async () => {
    if (!canvasId) return;
    const c = spawnPoint();
    const o = await api.createObject({
      type: "canvas_drawing",
      title: "Drawing",
      content: "[]",
      source: "inbox",
      canvasId,
      canvasX: c.x,
      canvasY: c.y,
    });
    refresh();
    pushCreateUndo(o.id, "New drawing");
    onOpenDrawing(o.id);
  };

  const addFilePicker = async (kind: "image" | "pdf") => {
    if (!canvasId) return;
    const selected = await openDialog({ multiple: false, filters: FILE_FILTERS[kind] });
    if (!selected || typeof selected !== "string") return;
    const c = spawnPoint();
    await api.importFilesToVault([selected], canvasId, c.x, c.y);
    refresh();
  };

  const confirmAddBookmark = async (url: string) => {
    if (!canvasId) return;
    const c = spawnPoint();
    const o = await api.createObject({
      type: "bookmark",
      title: null,
      content: url,
      source: "inbox",
      canvasId,
      canvasX: c.x,
      canvasY: c.y,
    });
    refresh();
    pushCreateUndo(o.id, "New bookmark");
  };

  const confirmNewCanvas = async (name: string) => {
    if (!canvasId) return;
    const c = spawnPoint();
    try {
      const o = await api.createCustomCanvas(name, canvasId, c.x, c.y);
      refresh();
      pushCreateUndo(o.id, "New canvas");
    } catch (e) {
      // D13's typed rejection — the button is disabled at the cap, so this is the
      // belt to that braces (a stale render, or a canvas moved deeper elsewhere).
      toast.error(
        String(e).includes("CANVAS_DEPTH_LIMIT")
          ? "Canvases can only nest two deep"
          : `Could not create canvas: ${String(e)}`,
      );
    }
  };

  // --- surface callbacks ---

  const onCardMoved = useCallback(
    async (id: string, x: number, y: number) => {
      // No box hit-test here (D14) — there are no boxes, so position is the whole
      // of it. Contrast Board.tsx, which also has to re-file by the card's centre.
      const before = objectById.get(id);
      const from = { x: before?.canvasX ?? x, y: before?.canvasY ?? y };
      await api.updateObjectPosition(id, x, y);
      pushUndo({
        route: "canvas",
        label: "Move",
        objectId: id,
        undo: async () => {
          await api.updateObjectPosition(id, from.x, from.y);
          surfaceRef.current?.setCardPosition(id, from.x, from.y);
          invalidateObjectViews(qc);
        },
      });
    },
    [objectById, qc],
  );

  useFileDrop({
    canvasId,
    clientToWorld,
    onImported: () => refresh(),
  });

  // v0.16 D3: Ctrl+V is handled globally in App.tsx, which routes placement through
  // whichever surface registered itself. Registering here means a paste lands on
  // THIS canvas at its viewport centre, not on the Inbox.
  const actionsRef = useRef<BoardActions | null>(null);
  actionsRef.current = {
    newNote,
    newDrawing,
    newBox: () => toast("Boxes are an Inbox feature"),
    newBookmark: () => setBookmarkDialogOpen(true),
    // v0.42.1: no boxes here (D14), and no Canvas past the depth cap (D13).
    offers: () => ({ place: "this Canvas", canvas: depth < MAX_DEPTH, box: false }),
    addFiles: async (paths) => {
      if (!canvasId) throw new Error("this Canvas hasn't loaded yet");
      const added = await addFilesTo(canvasId, paths, cascadeFrom(spawnPoint()));
      refresh();
      return added;
    },
    addBookmark: confirmAddBookmark,
    addCanvas: confirmNewCanvas,
    addBox: () => Promise.reject(new Error("boxes are an Inbox feature")),
    pasteAt: async (data) => {
      if (!canvasId) return null;
      const c = spawnPoint();
      const r = await pasteToInbox(data, { canvasId, x: c.x, y: c.y });
      // v0.18.3: a link already on this canvas creates nothing — say where it is.
      if (r?.duplicate) surfaceRef.current?.revealCard(r.id);
      return r;
    },
  };
  useEffect(
    () =>
      registerBoardActions({
        newNote: () => actionsRef.current!.newNote(),
        newDrawing: () => actionsRef.current!.newDrawing(),
        newBox: () => actionsRef.current!.newBox(),
        newBookmark: () => actionsRef.current!.newBookmark(),
        offers: () => actionsRef.current!.offers(),
        addFiles: (paths) => actionsRef.current!.addFiles(paths),
        addBookmark: (url) => actionsRef.current!.addBookmark(url),
        addCanvas: (name) => actionsRef.current!.addCanvas(name),
        addBox: (name) => actionsRef.current!.addBox(name),
        pasteAt: (data) => actionsRef.current!.pasteAt(data),
      }),
    [],
  );

  // Close the context menu on any outside interaction.
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu]);

  const doTrash = async (o: CanvasObject) => {
    await api.deleteObject(o.id);
    refresh();
    pushUndo({
      route: "canvas",
      label: "Delete",
      objectId: o.id,
      undo: async () => {
        await api.restoreObject(o.id);
        invalidateObjectViews(qc);
      },
    });
  };

  // v0.30.8: v0.3 D8 says a card leaves a canvas only after a question. The Inbox
  // asks (`Board.tsx`'s deleteObject); this screen trashed at once until now. Not
  // inside `doTrash`, because TrashCanvasDialog has already asked for a canvas.
  const askThenTrash = async (o: CanvasObject) => {
    if (!(await confirmAction({ title: `Move “${titleFor(o)}” to Trash?`, okLabel: "Move to Trash" }))) return;
    await doTrash(o);
  };

  const crumbs = viewQ.data?.breadcrumb ?? [];
  const canvasName = viewQ.data?.hostObject.title ?? viewQ.data?.canvas.name ?? "Canvas";

  // v0.31.1: the breadcrumb (top-left) and the toolbar (top-centre) are both absolute.
  // In a narrow window, two levels deep with long names, the crumb covered ＋ Note and
  // ＋ Todo so they couldn't be clicked. When the two would touch, the toolbar drops a
  // row. Only their horizontal extents are compared, and those don't change when the
  // toolbar moves down, so this can't flip back and forth.
  const rootRef = useRef<HTMLDivElement>(null);
  const [toolbarStacked, setToolbarStacked] = useState(false);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const ro = new ResizeObserver(() => {
      const crumbsBox = root.querySelector(".canvas-crumbs")?.getBoundingClientRect();
      const toolbarBox = root.querySelector(".board-toolbar")?.getBoundingClientRect();
      if (crumbsBox && toolbarBox) setToolbarStacked(crumbsBox.right + 8 > toolbarBox.left);
    });
    ro.observe(root);
    // v0.40: the canvas and the toolbar too: an Inspector opening narrows the canvas without
    // changing this element, and the toolbar moved under the breadcrumb.
    for (const selector of [".canvas-crumbs", ".board", ".board-toolbar"]) {
      const el = root.querySelector(selector);
      if (el) ro.observe(el);
    }
    return () => ro.disconnect();
  }, [canvasName, crumbs.length, viewQ.isSuccess]);

  // `get_custom_canvas` rejects with "not a Custom Canvas" once the host Object is
  // gone — which happens for real: trash this canvas from another surface, or purge
  // it, while it is the open screen. Without this the screen just rendered an empty
  // board with a "Canvas" breadcrumb and no hint that anything was wrong.
  if (viewQ.isError) {
    return (
      <div
        style={{
          flex: 1,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: "0.75rem",
          color: "var(--muted-foreground)",
        }}
      >
        <LayoutDashboard size={28} strokeWidth={1.5} />
        <div style={{ fontSize: "var(--text-base)" }}>This canvas is no longer available.</div>
        <div style={{ fontSize: "var(--text-sm)" }}>It may have been moved to Trash.</div>
        <button className="board-toolbar-like" onClick={onNavigateToBoard} style={{ marginTop: "0.25rem" }}>
          Back to Inbox
        </button>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className={toolbarStacked ? "canvas-toolbar-stacked" : undefined}
      style={{ display: "flex", height: "100vh" }}
    >
      <CanvasSurface
        ref={surfaceRef}
        cards={cards}
        autoFit={openZoom.ready}
        fitMinZoom={openZoom.minZoom}
        renderCard={(id) => {
          const o = objectById.get(id);
          if (!o) return null;
          if (o.type === "note")
            return <ObjectCard object={o} body={<InlineNoteCard object={o} onDirty={refresh} />} />;
          if (o.type === "task")
            return <ObjectCard object={o} body={<TodoCard object={o} onChanged={refresh} />} />;
          if (o.type === "custom_canvas")
            return (
              <ObjectCard
                object={o}
                body={<CanvasCardBody object={o} preview={previewById.get(o.id)} />}
              />
            );
          if (o.type === "bookmark") // v0.17.2
            return <ObjectCard object={o} body={<BookmarkCard object={o} />} />;
          return <ObjectCard object={o} />;
        }}
        onCardMoved={(id, x, y) => void onCardMoved(id, x, y)}
        onCardDoubleClick={(id) => {
          const o = objectById.get(id);
          if (o) void openObject(o);
        }}
        onCardContextMenu={(id, e) => {
          const o = objectById.get(id);
          if (o) setMenu({ x: e.clientX, y: e.clientY, object: o });
        }}
        toolbar={
          <>
            <span className="tb-label">Add</span>
            <ToolbarButton icon={<FileText size={16} />} label="Note" onClick={() => void newNote()} />
            <ToolbarButton icon={<ListTodo size={16} />} label="Task" onClick={() => setTodoDialogOpen(true)} />
            <ToolbarButton icon={<Image size={16} />} label="Image" onClick={() => void addFilePicker("image")} />
            <ToolbarButton icon={<FileType2 size={16} />} label="PDF" onClick={() => void addFilePicker("pdf")} />
            <ToolbarButton icon={<Bookmark size={16} />} label="Bookmark" onClick={() => setBookmarkDialogOpen(true)} />
            <ToolbarButton icon={<PenLine size={16} />} label="Drawing" onClick={() => void newDrawing()} />
            <span className="tb-sep" />
            {/* D13: hard cap at 2. Disabled rather than hidden, so the limit is
                discoverable instead of the button mysteriously not existing. */}
            <ToolbarButton
              icon={<LayoutDashboard size={16} />}
              label="Canvas"
              onClick={() => setNewCanvasDialogOpen(true)}
              disabled={depth >= MAX_DEPTH}
              title={
                depth >= MAX_DEPTH
                  ? "Canvases can only nest two deep"
                  : "New canvas inside this one"
              }
            />
          </>
        }
        chrome={
          <>
            {/* Breadcrumb — from the server-computed chain, so a deep link from
                Search lands with a correct trail rather than a bare canvas. */}
            <div className="canvas-crumbs" onPointerDown={(e) => e.stopPropagation()}>
              {/* `breadcrumb` is the FULL chain including this canvas as its last
                  entry — so only the ancestors get a clickable crumb, and the tail
                  is rendered once, below, as the current position. Mapping the whole
                  array here printed the canvas's own name twice. */}
              {onBack && (
                <button onClick={onBack} title="Back" aria-label="Back">
                  <ChevronLeft size={14} />
                </button>
              )}
              {crumbs.slice(0, -1).map((c, i) => (
                <span key={`${c.objectId ?? "root"}-${i}`} style={{ display: "contents" }}>
                  <button
                    onClick={() => (c.objectId ? onNavigateToCanvas(c.objectId) : onNavigateToBoard())}
                    title={c.name}
                  >
                    {c.name}
                  </button>
                  <ChevronRight size={11} className="crumb-sep" />
                </span>
              ))}
              {/* Click the current crumb to rename — the canvas has no card of
                  its own on this screen, so there's nowhere else to put it. */}
              <button
                className="crumb-current"
                onClick={() => setRenameCanvasOpen(true)}
                title={`${canvasName} — click to rename`}
              >
                {canvasName}
              </button>
            </div>

            {menu && (
              <CardContextMenu
                menu={menu}
                onClose={() => setMenu(null)}
                onOpen={(o) => void openObject(o)}
                // No pin entry: pinning is a Sync-classification concept
                // (ADR-0002) and Sync never reaches this canvas.
                onRename={(o) =>
                  setRenameDialog({ id: o.id, title: o.title ?? o.aiTitle ?? "" })
                }
                onRefreshPreview={(o) => void refreshPreview(o)}
                // v0.31.23: one card, the same background job, no dialog.
                onRetag={(o) => void retagObjects([o.id], { confirm: false })}
                onInspect={(o) => setInspectorId(o.id)}
                onTrash={(o) =>
                  o.type === "custom_canvas" ? setTrashTarget(o) : void askThenTrash(o)
                }
              />
            )}

            {preview && <ImageLightbox preview={preview} onClose={() => setPreview(null)} />}
          </>
        }
      />

      <AnimatedInspector
        open={inspectorId !== null}
        objectId={inspectorId}
        onClose={() => setInspectorId(null)}
        onNavigate={navigateFromInspector}
        onOpenInsights={onOpenInsights}
      />

      <TextPromptDialog
        open={todoDialogOpen}
        onOpenChange={setTodoDialogOpen}
        title="New todo"
        description="A todo card is a real Object — unlike a checklist typed inside a text card."
        label="What needs doing?"
        confirmLabel="Add"
        onConfirm={(t) => void newTodo(t)}
      />
      <TextPromptDialog
        open={bookmarkDialogOpen}
        onOpenChange={setBookmarkDialogOpen}
        title="Add bookmark"
        label="URL"
        placeholder="https://…"
        confirmLabel="Add"
        validate={(url) => (bookmarkUrl(url) ? null : "That isn't a web address.")}
        onConfirm={(url) => void confirmAddBookmark(bookmarkUrl(url) ?? url)}
      />
      <TextPromptDialog
        open={newCanvasDialogOpen}
        onOpenChange={setNewCanvasDialogOpen}
        title="New canvas"
        description="A canvas inside this one. Its contents stay real, searchable Objects."
        label="Canvas name"
        placeholder="e.g. Week 4"
        confirmLabel="Create"
        onConfirm={(name) => void confirmNewCanvas(name)}
      />
      <TextPromptDialog
        open={!!renameDialog}
        onOpenChange={(o) => !o && setRenameDialog(null)}
        title="Rename"
        description="Leave it empty to fall back to the AI-generated title."
        label="Title"
        initialValue={renameDialog?.title ?? ""}
        confirmLabel="Rename"
        allowEmpty
        onConfirm={(title) => {
          if (!renameDialog) return;
          const target = objectById.get(renameDialog.id);
          // A canvas's title and its `canvases.name` must not diverge, so renaming
          // one goes through the dedicated command rather than a plain patch.
          const p =
            target?.type === "custom_canvas"
              ? api.renameCustomCanvas(renameDialog.id, title.trim())
              : api.updateObject(renameDialog.id, { title: title.trim() || null });
          void p.then(refresh);
        }}
      />
      <TextPromptDialog
        open={renameCanvasOpen}
        onOpenChange={setRenameCanvasOpen}
        title="Rename canvas"
        label="Name"
        initialValue={canvasName}
        confirmLabel="Rename"
        onConfirm={(name) => void api.renameCustomCanvas(canvasObjectId, name).then(refresh)}
      />

      <TrashCanvasDialog
        target={trashTarget}
        onCancel={() => setTrashTarget(null)}
        onConfirm={(o) => {
          setTrashTarget(null);
          void doTrash(o);
        }}
      />
    </div>
  );
}
