import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { LayoutDashboard, Plus, RefreshCw, Square } from "lucide-react";
import type { CanvasObject } from "@tesseract/shared";
import * as api from "../lib/api";
import {
  invalidateObjectViews,
  useCanvasObjects,
  useCanvasPreviews,
  useCollections,
  useInbox,
} from "../lib/queries";
import { EMPTY_DOC } from "../lib/tiptap";
import { pasteToInbox } from "../lib/inbox-paste";
import { useSpawnPoint } from "../lib/spawn";
import { registerBoardActions, type BoardActions } from "../lib/board-actions";
import { pushUndo } from "../lib/undo";
import { useFileDrop } from "../lib/use-file-drop";
import { hitTestBox as hitTest } from "../lib/canvasView";
import { AnimatedInspector } from "../components/Inspector";
import CanvasSurface, {
  type CanvasSurfaceHandle,
  type SurfaceBox,
} from "../components/CanvasSurface";
import CardContextMenu, { type CardMenuState } from "../components/CardContextMenu";
import ObjectCard, { titleFor } from "../components/ObjectCard";
import CanvasCardBody from "../components/CanvasCardBody";
import BookmarkCard from "../components/BookmarkCard";
import TextPromptDialog from "../components/TextPromptDialog";
import TrashCanvasDialog from "../components/TrashCanvasDialog";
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
import "../board.css";

// v0.13 D9: `run_sync`'s typed rejection string for pending import-placement
// review — parsed here rather than adding a dedicated error type, since the
// Rust side deliberately keeps it a plain string (see docs/plans/v0.13's D9).
const UNREVIEWED_IMPORTS_RE = /^UNREVIEWED_IMPORTS:(\d+)$/;

const BOX_W = 480;
const BOX_H = 360;

export default function Board({
  onOpenNote,
  onOpenDrawing,
  onOpenCanvas,
  onOpenMemo,
  onOpenInsights,
  onNavigateToInsights,
}: {
  onOpenNote: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  onOpenCanvas: (id: string) => void;
  /** v0.18: open a Voice Memo's transcript + player. */
  onOpenMemo: (id: string) => void;
  onOpenInsights?: (id: string) => void;
  onNavigateToInsights?: () => void;
}) {
  const qc = useQueryClient();
  const inbox = useInbox();
  const inboxId = inbox.data?.id;
  const objectsQ = useCanvasObjects(inboxId);
  const collectionsQ = useCollections();
  // useMemo (not a bare `?? []`) so the fallback array is referentially stable
  // across renders while data is still loading — otherwise every render
  // creates a new [] and the useEffects below that depend on these re-fire
  // every render instead of only when the query data actually changes.
  const objects = useMemo(() => objectsQ.data ?? [], [objectsQ.data]);
  const collections = useMemo(() => collectionsQ.data ?? [], [collectionsQ.data]);

  // v0.17 Commit A: pan/zoom/drag now live in <CanvasSurface>; the Board keeps
  // every query, every create action, Sync, and all the Collection semantics.
  const surfaceRef = useRef<CanvasSurfaceHandle>(null);

  const cards = useMemo(
    () => objects.map((o) => ({ id: o.id, x: o.canvasX ?? 100, y: o.canvasY ?? 100 })),
    [objects],
  );
  const boxes = useMemo<SurfaceBox[]>(
    () =>
      collections
        .filter((c) => c.canvasBox)
        .map((c) => ({ id: c.id, ...c.canvasBox! })),
    [collections],
  );
  const objectById = useMemo(() => new Map(objects.map((o) => [o.id, o])), [objects]);
  const collectionById = useMemo(() => new Map(collections.map((c) => [c.id, c])), [collections]);

  // v0.17 D5: every Custom Canvas card's preview in ONE batched call, re-derived
  // live rather than cached (a stored raster would need invalidating on every edit
  // to every child).
  const canvasCardIds = useMemo(
    () => objects.filter((o) => o.type === "custom_canvas").map((o) => o.id),
    [objects],
  );
  const previewsQ = useCanvasPreviews(canvasCardIds);
  const previewById = useMemo(
    () => new Map((previewsQ.data ?? []).map((p) => [p.objectId, p])),
    [previewsQ.data],
  );

  const [member, setMember] = useState<Map<string, string | null>>(new Map());
  const [menu, setMenu] = useState<CardMenuState | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [bookmarkDialogOpen, setBookmarkDialogOpen] = useState(false);
  const [newBoxDialogOpen, setNewBoxDialogOpen] = useState(false);
  const [newCanvasDialogOpen, setNewCanvasDialogOpen] = useState(false);
  // v0.17: trashing a Custom Canvas takes its children with it, so it gets a
  // count-stating dialog instead of the plain window.confirm every other type uses.
  const [trashCanvasTarget, setTrashCanvasTarget] = useState<CanvasObject | null>(null);
  const [renameBoxDialog, setRenameBoxDialog] = useState<{ id: string; name: string } | null>(null);
  // v0.16.1: rename an Object's card. Writes the user-owned `title` (ObjectPatch),
  // which wins over the AI's `ai_title` in titleFor — so this is also how you
  // override an AI-generated voice-memo title. Empty input clears back to the AI one.
  const [renameObjectDialog, setRenameObjectDialog] = useState<{ id: string; title: string } | null>(null);
  // v0.13 D9: count parsed from run_sync's UNREVIEWED_IMPORTS:<n> rejection —
  // non-null while the gate dialog is open.
  const [unreviewedImports, setUnreviewedImports] = useState<number | null>(null);

  // v0.6: Inspector peer navigation — a note opens in the Notes editor; anything
  // else just re-targets the Inspector (it doesn't need a card on this canvas).
  const navigateFromInspector = useCallback(
    (peer: { id: string; type: string }) => {
      if (peer.type === "note") onOpenNote(peer.id);
      else setInspectorId(peer.id);
    },
    [onOpenNote],
  );

  const memberRef = useRef(member);
  memberRef.current = member;

  const showToast = useCallback((msg: string) => {
    toast(msg);
  }, []);

  // v0.15.3: shared by the drag pointer-up handler AND every creation path (paste,
  // new note/drawing/bookmark, file drop) — a point inside a box's rect files the
  // object there, same as dropping a dragged card in. Point-based (not card-center
  // — a create/paste has no card yet). Reads the surface's live bounds, so a box
  // that has just been dragged or server-side auto-grown hit-tests correctly.
  const hitTestBox = useCallback(
    (x: number, y: number): string | null => hitTest(surfaceRef.current?.getBoxes() ?? [], x, y),
    [],
  );

  // Seed local membership from the DB (merge new ids, never clobber).
  useEffect(() => {
    setMember((prev) => {
      const m = new Map(prev);
      for (const o of objects) if (!m.has(o.id)) m.set(o.id, o.primaryCollectionId);
      return m;
    });
  }, [objects]);

  const clientToWorld = useCallback(
    (cx: number, cy: number) => surfaceRef.current?.clientToWorld(cx, cy) ?? { x: 0, y: 0 },
    [],
  );
  const worldCenter = useCallback(
    () => surfaceRef.current?.worldCenter() ?? { x: 100, y: 100 },
    [],
  );
  // v0.18.3: the viewport centre, nudged to the nearest slot no card is already
  // occupying. Every create path on this screen spawns through this rather than
  // through `worldCenter()` directly — that's what stopped three new notes from
  // landing on the same pixel.
  const spawnPoint = useSpawnPoint(cards, worldCenter);

  const refresh = () => invalidateObjectViews(qc);

  const openObject = useCallback(
    async (o: CanvasObject) => {
      if (o.type === "custom_canvas") onOpenCanvas(o.id);
      else if (o.type === "note") onOpenNote(o.id);
      else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
      // v0.18: before this, a memo fell through to the `attachmentPath` arm below
      // and left the app for the OS default player.
      else if (o.type === "voice_memo") onOpenMemo(o.id);
      else if (o.type === "bookmark" && o.content) await openUrl(o.content);
      else if (o.type === "image" && o.attachmentPath)
        setPreview(convertFileSrc(o.attachmentPath));
      else if (o.attachmentPath) await openPath(o.attachmentPath);
    },
    [onOpenCanvas, onOpenNote, onOpenDrawing, onOpenMemo],
  );

  // v0.17.2 (ADR-0022): fetches over the network, so it reports both outcomes —
  // a silent no-op after a right-click would read as a broken menu item.
  const refreshPreview = useCallback(
    async (o: CanvasObject) => {
      const had = !!o.aiTitle || !!o.attachmentPath;
      try {
        await api.refreshLinkPreview(o.id);
        refresh();
        toast(had ? "Preview refreshed" : "Preview fetched");
      } catch (e) {
        toast.error(`Couldn't fetch preview: ${e}`);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const deleteObject = useCallback(
    async (o: CanvasObject) => {
      // v0.8.5: recoverable for 15 days (ADR-0014) — Trash, not gone.
      if (!window.confirm(`Move "${titleFor(o)}" to Trash?`)) return;
      await api.deleteObject(o.id);
      refresh();
      // v0.16 D5: `restore_object` is already the exact inverse (ADR-0014) — no
      // new command needed, and the object is recoverable from Trash regardless.
      pushUndo({
        route: "board",
        label: "Delete",
        objectId: o.id,
        undo: async () => {
          await api.restoreObject(o.id);
          invalidateObjectViews(qc);
        },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // A card drag finished: persist the position, then re-file by where its CENTRE
  // landed (the surface hands back the measured w/h precisely so this stays a
  // centre-based hit-test, exactly as it was pre-extraction).
  const onCardMoved = useCallback(
    async (id: string, x: number, y: number, w: number, h: number) => {
      // v0.16: captured before the writes — the inverse of this drag.
      const before = objectById.get(id);
      const from = { x: before?.canvasX ?? x, y: before?.canvasY ?? y };
      const fromColl = memberRef.current.get(id) ?? null;

      await api.updateObjectPosition(id, x, y);
      const newColl = hitTestBox(x + w / 2, y + h / 2);
      const collChanged = fromColl !== newColl;
      if (collChanged) {
        await api.assignToCollection(id, newColl);
        setMember((prev) => new Map(prev).set(id, newColl));
        showToast(newColl ? "Moved · pinned" : "Removed from box · still pinned");
      }
      pushUndo({
        route: "board",
        label: collChanged ? "Move + file" : "Move",
        objectId: id,
        undo: async () => {
          await api.updateObjectPosition(id, from.x, from.y);
          surfaceRef.current?.setCardPosition(id, from.x, from.y);
          if (collChanged) {
            await api.assignToCollection(id, fromColl);
            setMember((prev) => new Map(prev).set(id, fromColl));
          }
          invalidateObjectViews(qc);
        },
      });
    },
    [objectById, hitTestBox, showToast, qc],
  );

  const onBoxMoved = useCallback(
    async (id: string, x: number, y: number) => {
      const b = (surfaceRef.current?.getBoxes() ?? []).find((v) => v.id === id);
      const prev = collectionById.get(id)?.canvasBox;
      if (!b || !prev) return;
      const from = { ...prev };
      await api.updateCollectionBounds(id, x, y, b.w, b.h);
      pushUndo({
        route: "board",
        label: "Move box",
        objectId: id,
        undo: async () => {
          await api.updateCollectionBounds(id, from.x, from.y, from.w, from.h);
          invalidateObjectViews(qc);
        },
      });
    },
    [collectionById, qc],
  );

  // v0.15.3: auto-file-on-create — a spawn point landing inside a box files the new
  // object there (pinned, ADR-0002/D7), mirroring the drag-drop flow's own
  // assign call + toast exactly.
  const fileIfInsideBox = useCallback(
    async (objectId: string, x: number, y: number) => {
      const coll = hitTestBox(x, y);
      if (coll) {
        await api.assignToCollection(objectId, coll);
        showToast("Moved · pinned");
      }
    },
    [hitTestBox, showToast],
  );

  // v0.16: every Board creation path is undoable the same way — soft-delete the
  // Object it produced (D5). Called right after `refresh()` at each site.
  const pushCreateUndo = useCallback(
    (objectId: string, label: string) => {
      pushUndo({
        route: "board",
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

  // --- create actions ---
  const newNote = async () => {
    const c = spawnPoint();
    const o = await api.createObject({
      type: "note",
      title: null,
      content: JSON.stringify(EMPTY_DOC),
      source: "inbox",
      canvasId: inboxId,
      canvasX: c.x,
      canvasY: c.y,
    });
    await fileIfInsideBox(o.id, c.x, c.y);
    refresh();
    pushCreateUndo(o.id, "New note");
    onOpenNote(o.id);
  };
  const newDrawing = async () => {
    const c = spawnPoint();
    const o = await api.createObject({
      type: "canvas_drawing",
      title: "Drawing",
      content: "[]",
      source: "inbox",
      canvasId: inboxId,
      canvasX: c.x,
      canvasY: c.y,
    });
    await fileIfInsideBox(o.id, c.x, c.y);
    refresh();
    pushCreateUndo(o.id, "New drawing");
    onOpenDrawing(o.id);
  };
  // File picker → native path → Rust copies into the Vault (no IPC bytes).
  const addFilePicker = async (kind: "image" | "pdf") => {
    const selected = await openDialog({
      multiple: false,
      filters:
        kind === "image"
          ? [
              {
                name: "Images",
                extensions: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"],
              },
            ]
          : [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (!selected || typeof selected !== "string" || !inboxId) return;
    const c = spawnPoint();
    await api.importFilesToVault([selected], inboxId, c.x, c.y);
    refresh();
  };
  const addBookmark = () => setBookmarkDialogOpen(true);
  const confirmAddBookmark = async (url: string) => {
    const c = spawnPoint();
    const o = await api.createObject({
      type: "bookmark",
      title: null,
      content: url,
      source: "inbox",
      canvasId: inboxId,
      canvasX: c.x,
      canvasY: c.y,
    });
    await fileIfInsideBox(o.id, c.x, c.y);
    refresh();
    pushCreateUndo(o.id, "New bookmark");
  };
  // v0.17: a Custom Canvas card. Unlike every other create path this does NOT
  // auto-file into a box — a canvas is a container in its own right, and filing one
  // into a Collection would be two organising systems fighting over the same card.
  const newCanvas = () => setNewCanvasDialogOpen(true);
  const confirmNewCanvas = async (name: string) => {
    if (!inboxId) return;
    const c = spawnPoint();
    try {
      const o = await api.createCustomCanvas(name, inboxId, c.x, c.y);
      refresh();
      pushCreateUndo(o.id, "New canvas");
    } catch (e) {
      toast.error(`Could not create canvas: ${String(e)}`);
    }
  };

  const newBox = () => setNewBoxDialogOpen(true);
  const confirmNewBox = async (name: string) => {
    const c = worldCenter();
    const coll = await api.createCollection(name, c.x - BOX_W / 2, c.y - BOX_H / 2, BOX_W, BOX_H);
    refresh();
    // A Collection isn't an Object, so `delete_object` doesn't apply — the inverse
    // is `delete_collection`, with `unpinMembers: false` (a brand-new box is empty).
    pushUndo({
      route: "board",
      label: "New box",
      objectId: coll.id,
      undo: async () => {
        await api.deleteCollection(coll.id, false);
        invalidateObjectViews(qc);
      },
    });
  };

  // v0.16: expose the Board's viewport-aware actions to App.tsx's global shortcut
  // and paste handlers. Registered while this screen is mounted, which is exactly
  // when a "spawn at the viewport centre" action is meaningful.
  const boardApiRef = useRef<BoardActions | null>(null);
  boardApiRef.current = {
    newNote,
    newDrawing,
    newBox,
    newBookmark: addBookmark,
    pasteAt: async (data) => {
      if (!inboxId) return null;
      const c = spawnPoint();
      const r = await pasteToInbox(data, { canvasId: inboxId, x: c.x, y: c.y });
      // v0.18.3: a duplicate link created nothing — `r.id` is a card that is
      // already filed somewhere. Re-filing it by the spawn point would silently
      // move it into whatever box the viewport happens to be over; point at it
      // instead, which is the whole answer to "where did my paste go?".
      if (r?.duplicate) surfaceRef.current?.revealCard(r.id);
      else if (r) await fileIfInsideBox(r.id, c.x, c.y);
      return r;
    },
  };
  useEffect(
    () =>
      registerBoardActions({
        newNote: () => boardApiRef.current!.newNote(),
        newDrawing: () => boardApiRef.current!.newDrawing(),
        newBox: () => boardApiRef.current!.newBox(),
        newBookmark: () => boardApiRef.current!.newBookmark(),
        pasteAt: (data) => boardApiRef.current!.pasteAt(data),
      }),
    [],
  );

  const doSync = async (allowUnreviewedImports?: boolean) => {
    setSyncing(true);
    try {
      const s = await api.runSync(allowUnreviewedImports);
      const gen = s.generativeSkipped
        ? " · AI naming/tags skipped (model not installed)"
        : ` · ${s.named} named · ${s.tagged} tagged`;
      const cleaned = s.collectionsCleaned > 0 ? ` · ${s.collectionsCleaned} empty collection cleaned up` : "";
      showToast(
        `${s.embedded} embedded · ${s.filed} filed · ${s.newClusters} new · ${s.loose} loose · ${s.pinnedUntouched} pinned untouched${gen}${cleaned}`,
      );
      refresh();
    } catch (e) {
      // v0.13 D9: pending import-placement insights block Sync until reviewed or
      // explicitly overridden — every other error keeps the existing toast path.
      const match = UNREVIEWED_IMPORTS_RE.exec(String(e));
      if (match) {
        setUnreviewedImports(Number(match[1]));
      } else {
        showToast(`Sync failed: ${String(e)}`);
      }
    } finally {
      setSyncing(false);
    }
  };

  const togglePin = async (o: CanvasObject) => {
    await api.setPinned(o.id, !o.pinned);
    refresh();
  };

  // --- native drag-drop (Tauri intercepts OS file drops) ---
  useFileDrop({
    canvasId: inboxId,
    clientToWorld,
    onImported: async (created, drop) => {
      // v0.15.3: each dropped file cascades from the drop point (see
      // `import_files_core`'s `base_x/y + i*28`) — hit-test each one's own
      // landed position, not just the drop point, so a multi-file drop only
      // files the files that actually land inside the box.
      for (const co of created) {
        await fileIfInsideBox(co.id, co.canvasX ?? drop.x, co.canvasY ?? drop.y);
      }
      refresh();
    },
  });

  // v0.16: the `paste` listener moved to App.tsx so Ctrl+V works from every screen.
  // The Board still owns placement (viewport centre + auto-file into a box) via the
  // `pasteAt` action registered above — App just calls it when the Board is live.

  // Close menu on outside interaction.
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

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <CanvasSurface
        ref={surfaceRef}
        cards={cards}
        boxes={boxes}
        renderCard={(id) => {
          const o = objectById.get(id);
          if (!o) return null;
          if (o.type === "custom_canvas")
            return (
              <ObjectCard
                object={o}
                body={<CanvasCardBody object={o} preview={previewById.get(o.id)} />}
              />
            );
          // v0.17.2: renders the cached preview when there is one, the URL when
          // there isn't — no branch on "has it been fetched yet" needed here.
          if (o.type === "bookmark")
            return <ObjectCard object={o} body={<BookmarkCard object={o} />} />;
          return <ObjectCard object={o} />;
        }}
        renderBox={(id) => <span className="box-label">{collectionById.get(id)?.name}</span>}
        onCardMoved={(id, x, y, w, h) => void onCardMoved(id, x, y, w, h)}
        onBoxMoved={(id, x, y) => void onBoxMoved(id, x, y)}
        onCardDoubleClick={(id) => {
          const o = objectById.get(id);
          if (o) void openObject(o);
        }}
        onCardContextMenu={(id, e) => {
          const o = objectById.get(id);
          if (o) setMenu({ x: e.clientX, y: e.clientY, object: o });
        }}
        onBoxContextMenu={(id) => {
          const c = collectionById.get(id);
          if (c) setRenameBoxDialog({ id: c.id, name: c.name });
        }}
        toolbar={
          <>
            <button onClick={newNote}><Plus size={13} /> Note</button>
            <button onClick={() => addFilePicker("image")}><Plus size={13} /> Image</button>
            <button onClick={() => addFilePicker("pdf")}><Plus size={13} /> PDF</button>
            <button onClick={addBookmark}><Plus size={13} /> Bookmark</button>
            <button onClick={newDrawing}><Plus size={13} /> Drawing</button>
            <button onClick={newCanvas}><LayoutDashboard size={13} /> Canvas</button>
            <button onClick={newBox}><Square size={13} /> Box</button>
            <span className="tb-sep" />
            <button onClick={() => void doSync()} disabled={syncing}>
              <RefreshCw size={13} className={syncing ? "animate-spin" : undefined} />
              {syncing ? "Syncing…" : "Sync"}
            </button>
          </>
        }
        chrome={
          <>
            {menu && (
              <CardContextMenu
                menu={menu}
                onClose={() => setMenu(null)}
                onOpen={(o) => void openObject(o)}
                onTogglePin={(o) => void togglePin(o)}
                onRename={(o) =>
                  setRenameObjectDialog({
                    id: o.id,
                    // Seed with what the card actually shows, so renaming an
                    // AI-titled memo means editing that title, not retyping it.
                    title: o.title ?? o.aiTitle ?? "",
                  })
                }
                onRefreshPreview={(o) => void refreshPreview(o)}
                onInspect={(o) => setInspectorId(o.id)}
                // A canvas takes its children to Trash with it, so it gets a dialog
                // that states the count rather than the plain confirm (§14 risk).
                onTrash={(o) =>
                  o.type === "custom_canvas" ? setTrashCanvasTarget(o) : void deleteObject(o)
                }
              />
            )}

            {preview && (
              <div className="board-lightbox" onClick={() => setPreview(null)}>
                <img src={preview} alt="" />
              </div>
            )}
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
        open={newBoxDialogOpen}
        onOpenChange={setNewBoxDialogOpen}
        title="New box"
        description="Boxes group objects on the canvas — like a folder you can see."
        label="Box name"
        placeholder="e.g. Recipes"
        confirmLabel="Create"
        onConfirm={confirmNewBox}
      />
      <TextPromptDialog
        open={!!renameBoxDialog}
        onOpenChange={(o) => !o && setRenameBoxDialog(null)}
        title="Rename box"
        initialValue={renameBoxDialog?.name ?? ""}
        confirmLabel="Rename"
        onConfirm={(name) => {
          if (renameBoxDialog && name !== renameBoxDialog.name)
            void api.renameCollection(renameBoxDialog.id, name).then(refresh);
        }}
      />
      <TextPromptDialog
        open={!!renameObjectDialog}
        onOpenChange={(o) => !o && setRenameObjectDialog(null)}
        title="Rename"
        description="Leave it empty to fall back to the AI-generated title."
        label="Title"
        initialValue={renameObjectDialog?.title ?? ""}
        confirmLabel="Rename"
        allowEmpty
        onConfirm={(title) => {
          if (!renameObjectDialog || title === renameObjectDialog.title) return;
          const target = objectById.get(renameObjectDialog.id);
          // A canvas's `objects.title` and its `canvases.name` must not diverge, so
          // renaming one goes through the dedicated command, not a plain patch.
          const p =
            target?.type === "custom_canvas"
              ? api.renameCustomCanvas(renameObjectDialog.id, title.trim())
              : api.updateObject(renameObjectDialog.id, { title: title.trim() || null });
          void p.then(refresh);
        }}
      />
      <TextPromptDialog
        open={newCanvasDialogOpen}
        onOpenChange={setNewCanvasDialogOpen}
        title="New canvas"
        description="A freeform surface of its own. What you put on it stays searchable, taggable and in the graph."
        label="Canvas name"
        placeholder="e.g. Marathon Training"
        confirmLabel="Create"
        onConfirm={(name) => void confirmNewCanvas(name)}
      />
      <TrashCanvasDialog
        target={trashCanvasTarget}
        onCancel={() => setTrashCanvasTarget(null)}
        onConfirm={(o) => {
          setTrashCanvasTarget(null);
          void api.deleteObject(o.id).then(() => {
            refresh();
            pushUndo({
              route: "board",
              label: "Delete canvas",
              objectId: o.id,
              undo: async () => {
                await api.restoreObject(o.id);
                invalidateObjectViews(qc);
              },
            });
          });
        }}
      />
      <TextPromptDialog
        open={bookmarkDialogOpen}
        onOpenChange={setBookmarkDialogOpen}
        title="Add bookmark"
        label="URL"
        placeholder="https://…"
        confirmLabel="Add"
        onConfirm={(url) => void confirmAddBookmark(url)}
      />

      {/* v0.13 D9: Sync gate — pending import-placement insights block Sync until
          reviewed (in Insights) or explicitly overridden here. */}
      <AlertDialog open={unreviewedImports !== null} onOpenChange={(o) => !o && setUnreviewedImports(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Unreviewed import placements</AlertDialogTitle>
            <AlertDialogDescription>
              {unreviewedImports} imported folder{unreviewedImports === 1 ? "" : "s"} {unreviewedImports === 1 ? "is" : "are"}{" "}
              still unpinned and waiting for review in Insights. Sync may re-file them elsewhere before you get to look.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                setUnreviewedImports(null);
                onNavigateToInsights?.();
              }}
            >
              Review now
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setUnreviewedImports(null);
                void doSync(true);
              }}
            >
              Sync anyway
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
