import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ToolbarButton from "../components/ToolbarButton";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Bookmark, FileText, FileType2, Image, LayoutDashboard, Lock, Orbit, PenLine, Square } from "lucide-react";
import type { CanvasObject, Collection } from "@tesseract/shared";
import { bookmarkUrl, boxName } from "@tesseract/shared";
import * as api from "../lib/api";
import {
  invalidateObjectViews,
  useCanvasObjects,
  useCanvasOpenZoom,
  useCanvasPreviews,
  useCollections,
  useInbox,
} from "../lib/queries";
import { EMPTY_DOC } from "../lib/tiptap";
import { BackgroundWorkPill } from "../components/BackgroundWorkPill";
import { DeviceSyncPill } from "../components/DeviceSyncPill";
import { FilePill } from "../components/FilePill";
import BoxChoices from "../components/BoxChoices";
import CheckMark from "../components/CheckMark";
import GroupCard from "../components/GroupCard";
import { boxesOf, lineOf, splitTicks, stillMoving, type Moved, type Question } from "../lib/groupCards";
import { useBoxChoices } from "../lib/useBoxChoices";
import { FILE_FILTERS, addFilesTo, cascadeFrom } from "../lib/addToInbox";
import { pasteToInbox } from "../lib/inbox-paste";
import { BOX_H, BOX_W, CARD_H, CARD_W, freeBoxSpot, useSpawnPoint } from "../lib/spawn";
import { registerBoardActions, type BoardActions } from "../lib/board-actions";
import { pushUndo } from "../lib/undo";
import { openFailed } from "../lib/useOpenOutside";
import { useFileDrop } from "../lib/use-file-drop";
import { boxNesting, hitTestBoxByOverlap as hitTestByOverlap, INBOX_ZOOM_RANGE } from "../lib/canvasView";
import { AnimatedInspector } from "../components/Inspector";
import CanvasSurface, {
  type CanvasSurfaceHandle,
  type SurfaceBox,
  type SurfaceLit,
} from "../components/CanvasSurface";
import CardContextMenu, { type CardMenuState } from "../components/CardContextMenu";
import { useRetagObjects } from "../components/RetagProgress";
import BoxContextMenu, { type BoxMenuState } from "../components/BoxContextMenu";
import ObjectCard, { snippetFor, titleFor } from "../components/ObjectCard";
import CanvasCardBody from "../components/CanvasCardBody";
import ImageLightbox, { type ImagePreview } from "../components/ImageLightbox";
import BookmarkCard from "../components/BookmarkCard";
import TextPromptDialog from "../components/TextPromptDialog";
import TrashCanvasDialog from "../components/TrashCanvasDialog";
import { confirmAction } from "../lib/confirm";
import TieLayer, { PANEL_W } from "../components/TieLayer";
import TieLegend from "../components/TieLegend";
import BoardMenu from "../components/BoardMenu";
import { useBoardTies } from "../lib/useBoardTies";
import { chain, foundIn, pendingIn, type Picked } from "../lib/ties";
import { nameFits } from "../lib/boxNames";
import "../board.css";

const nameOn = (c: Collection | undefined) => (c ? boxName(c) : "");

export default function Board({
  onOpenNote,
  onOpenDrawing,
  onOpenCanvas,
  onOpenMemo,
  onOpenInsights,
  onOpenBackgroundWork,
  onOpenPhoneSettings,
  syncing,
  onSync,
}: {
  onOpenNote: (id: string) => void;
  onOpenDrawing: (id: string) => void;
  onOpenCanvas: (id: string) => void;
  /** v0.18: open a Voice Memo's transcript + player. */
  onOpenMemo: (id: string) => void;
  onOpenInsights?: (id: string) => void;
  /** Insights, with Background work open. */
  onOpenBackgroundWork?: () => void;
  /** v0.27: where the phone-sync pill's "Open phone sync settings" goes. */
  onOpenPhoneSettings?: () => void;
  /** Sync, held by `App.tsx` (`lib/useVaultSync.ts`). */
  syncing: boolean;
  onSync: () => Promise<void>;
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
  // v0.30.7: Settings → General → how a canvas frames itself on opening.
  const openZoom = useCanvasOpenZoom();

  const boxes = useMemo<SurfaceBox[]>(
    () =>
      collections
        .filter((c) => c.canvasBox)
        .map((c) => ({ id: c.id, ...c.canvasBox! }))
        // A box inside another is drawn after it, so it can be seen and clicked.
        .sort((a, b) => b.w * b.h - a.w * a.h),
    [collections],
  );
  const cards = useMemo(() => {
    const drawn = new Set(boxes.map((b) => b.id));
    return objects.map((o) => ({
      id: o.id,
      x: o.canvasX ?? 100,
      y: o.canvasY ?? 100,
      boxed: !!o.primaryCollectionId && drawn.has(o.primaryCollectionId),
    }));
  }, [objects, boxes]);
  // Everything lying in a box, the boxes inside it included: its size, shown when zoomed out.
  const countIn = useMemo(
    () =>
      new Map(
        boxes.map((b) => [
          b.id,
          cards.filter((c) => c.boxed && c.x >= b.x && c.y >= b.y && c.x < b.x + b.w && c.y < b.y + b.h).length,
        ]),
      ),
    [boxes, cards],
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

  // Cards moved to another box on this screen, until the database says so too.
  const [moves, setMoves] = useState<Moved>(new Map());
  const [menu, setMenu] = useState<CardMenuState | null>(null);
  const [boxMenu, setBoxMenu] = useState<BoxMenuState | null>(null);
  const [preview, setPreview] = useState<ImagePreview | null>(null);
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
  // v0.6: Inspector peer navigation — a note opens in the Notes editor; anything
  // else just re-targets the Inspector (it doesn't need a card on this canvas).
  const navigateFromInspector = useCallback(
    (peer: { id: string; type: string }) => {
      if (peer.type === "note") onOpenNote(peer.id);
      else setInspectorId(peer.id);
    },
    [onOpenNote],
  );

  const showToast = useCallback((msg: string) => {
    toast(msg);
  }, []);

  // v0.15.3: shared by the drag pointer-up handler AND every creation path (paste,
  // new note/drawing/bookmark, file drop) — a card overlapping a box's rect files the
  // object there. Reads the surface's live bounds, so a box that has just been dragged
  // or server-side auto-grown hit-tests correctly.
  //
  // v0.19: an OVERLAP test (an eighth of the card is enough), not the centre-point one
  // this was until now. A card three-quarters inside a box that refuses to file reads
  // as the box being broken — the drop target is what you can see overlapping, not one
  // invisible pixel in the card's middle. `canvasView`'s point-based `hitTestBox` is
  // still the right tool elsewhere; the Board no longer has a point to test.
  const hitTestCard = useCallback(
    (x: number, y: number, w: number, h: number): string | null =>
      hitTestByOverlap(surfaceRef.current?.getBoxes() ?? [], { x, y, w, h }),
    [],
  );

  const objectByIdRef = useRef(objectById);
  objectByIdRef.current = objectById;
  const movedTo = useCallback(
    (id: string, box: string | null) => setMoves((prev) => new Map(prev).set(id, { box, was: objectByIdRef.current.get(id)?.primaryCollectionId ?? null })),
    [],
  );
  // v0.44: what is tied to the card or box that was clicked.
  const boxOf = useMemo(() => boxesOf(objects, moves), [objects, moves]);
  const boxOfRef = useRef(boxOf);
  boxOfRef.current = boxOf;
  // v0.48 (ADR-0067): the loose notes the organiser wasn't sure about, and v0.49 the groups to check.
  const showAskedRef = useRef<(q: Question | null, clicked: string | null) => void>(() => {});
  const asking = useBoxChoices({
    collections: collectionById,
    boxOf,
    moved: movedTo,
    forget: (ids) => setMoves((prev) => new Map([...prev].filter(([id]) => !ids.includes(id)))),
    positionOf: (id) => {
      const o = objectById.get(id);
      return o && o.canvasX != null && o.canvasY != null ? { x: o.canvasX, y: o.canvasY } : null;
    },
    putBack: (id, at) => surfaceRef.current?.setCardPosition(id, at.x, at.y),
    makeBox: (name, near) => createBoxNear(name, near ?? worldCenter()),
    show: (q, clicked) => showAskedRef.current(q, clicked),
  });
  const { boxesFor, stop: stopAsking, card: groupCard } = asking;
  const tied = useBoardTies(collectionById, boxOf, useCallback((id: string) => boxesFor(id).length > 0, [boxesFor]));
  const [grabbed, setGrabbed] = useState(false);
  const [panelSide, setPanelSide] = useState<"left" | "right">("left");
  const [boardMenu, setBoardMenu] = useState<{ x: number; y: number } | null>(null);
  const { pick: pickTies, picked, place } = tied;
  /** The panel opens on the side away from what was clicked, and stays there until it closes. */
  const panelAwayFrom = useCallback(
    (p: Picked) => {
      const s = surfaceRef.current;
      const at = (p.kind === "card" ? place.cards : place.boxes).get(p.id);
      if (!s || !at) return;
      const v = s.getView();
      const half = s.worldCenter().x * v.zoom + v.x;
      setPanelSide((at.x + at.w / 2) * v.zoom + v.x < half ? "right" : "left");
    },
    [place],
  );
  const pick = useCallback(
    (p: Picked | null, anyway?: boolean) => {
      // Closing the panel, or clicking something else, ends going through the loose notes.
      stopAsking();
      if (p && !picked) panelAwayFrom(p);
      pickTies(p, anyway);
    },
    [pickTies, panelAwayFrom, picked, stopAsking],
  );
  const pickAnyway = useCallback((p: Picked | null) => pick(p, true), [pick]);
  const panelInset = (side: "left" | "right") => (side === "left" ? { left: PANEL_W, right: 0 } : { left: 0, right: PANEL_W });
  const showCards = (ids: readonly string[], side: "left" | "right") => {
    const rects = ids.flatMap((id) => place.cards.get(id) ?? []);
    if (rects.length > 0) surfaceRef.current?.showRects(rects, { maxZoom: 1, inset: panelInset(side) });
  };
  showAskedRef.current = (q, clicked) => {
    pickTies(q?.kind === "note" ? { kind: "card", id: q.id } : null, true);
    if (!q) return;
    // The board stays where it is under a click, or the second click of a double click would miss the card.
    if (clicked) return panelAwayFrom({ kind: "card", id: clicked });
    setPanelSide("right");
    showCards(q.kind === "note" ? [q.id] : q.group.notes.map((n) => n.objectId), "right");
  };
  // v0.49: the ticked notes of the open group card stay bright, and the one last looked at has the ring.
  const groupLit = useMemo<SurfaceLit | null>(
    () =>
      groupCard && {
        cards: new Set(splitTicks(groupCard.group, groupCard.off).noteIds),
        boxes: new Set(chain(place, groupCard.group.boxId)),
        picked: { kind: "card", id: groupCard.looked ?? "" },
      },
    [groupCard, place],
  );
  /** A click on what the open group card is about, or on the empty canvas, must not lose its ticks. */
  const pickOnBoard = (p: Picked | null) => {
    if (groupCard) {
      if (!p || p.id === groupCard.group.boxId) return;
      if (groupCard.group.notes.some((n) => n.objectId === p.id)) return asking.look(p.id);
    }
    // A loose card that waits in a group opens the group.
    const group = p?.kind === "card" ? asking.groupOf(p.id) : undefined;
    if (p && group) asking.check(group, p.id);
    else pick(p);
  };
  const askedAbout = picked?.kind === "card" ? boxesFor(picked.id) : [];
  const titleOf = useCallback((id: string) => { const o = objectById.get(id); return o ? titleFor(o) : ""; }, [objectById]);
  const lineAt = useCallback((id: string) => { const o = objectById.get(id); return o ? lineOf(o) : ""; }, [objectById]);
  const textOf = useCallback((id: string) => { const o = objectById.get(id); return o ? snippetFor(o) : ""; }, [objectById]);
  const alsoText = (id: string) => {
    const a = tied.also.get(id);
    const name = a && collectionById.get(a.box)?.name;
    return name ? `also ${name}${a.sure ? "" : "?"}` : undefined;
  };
  useEffect(() => {
    if (!picked && !groupCard) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[role=dialog], [role=alertdialog], .ctx-menu")) pick(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picked, groupCard, pick]);
  const removeWaiting = async () => {
    const these = pendingIn(tied.ties);
    const n = these.length;
    if (await confirmAction({ title: n === 1 ? "Remove 1 unapproved tie?" : `Remove all ${n} unapproved ties?`, description: "They won’t be suggested again. Ties you approved or made yourself stay.", okLabel: "Remove" }))
      tied.remove(these);
  };
  const removeFound = async () => {
    const these = foundIn(tied.ties);
    const n = these.length;
    if (await confirmAction({ title: n === 1 ? "Remove 1 AI tie?" : `Remove all ${n} AI ties?`, description: "Also the ones you approved. They won’t be suggested again. Ties you made yourself stay.", okLabel: "Remove" }))
      tied.remove(these);
  };
  // v0.44: how large each box's name may be when zoomed out; boxes of one kind share a size.
  const names = useMemo(() => {
    const all = boxes.map((b) => ({ ...b, name: nameOn(collectionById.get(b.id)) }));
    const nest = boxNesting(all);
    return new Map([...nameFits(all.filter((b) => !nest.get(b.id)!.inside), true), ...nameFits(all.filter((b) => nest.get(b.id)!.inside), false)]);
  }, [boxes, collectionById]);
  const boxStyle = useCallback(
    (id: string) => {
      const n = names.get(id);
      return (n ? { "--step": n.step, "--em": n.em.toFixed(3), "--name-w": `${n.w}px`, "--name-h": `${n.h}px` } : {}) as React.CSSProperties;
    },
    [names],
  );

  useEffect(() => setMoves((prev) => stillMoving(objects, prev)), [objects]);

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
  // v0.31.24: and outside every box, or the new card is filed into it (`fileIfInsideBox`).
  const spawnPoint = useSpawnPoint(cards, worldCenter, boxes);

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
        setPreview({ src: convertFileSrc(o.attachmentPath), path: o.attachmentPath });
      // Also without a path: the phone sends the Object before its file, and opening it then says so.
      else if (o.attachmentPath || o.type === "pdf" || o.type === "video")
        await api.openAttachment(o.id).catch((e) => openFailed(o, e));
    },
    [onOpenCanvas, onOpenNote, onOpenDrawing, onOpenMemo],
  );

  const retagObjects = useRetagObjects(); // v0.31.23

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
        toast.error(`Couldn't fetch preview: ${String(e)}`);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const deleteObject = useCallback(
    async (o: CanvasObject) => {
      // v0.8.5: recoverable for 15 days (ADR-0014) — Trash, not gone.
      if (!(await confirmAction({ title: `Move “${titleFor(o)}” to Trash?`, okLabel: "Move to Trash" }))) return;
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

  // A card drag finished: persist the position, then re-file by how much of the card
  // OVERLAPS a box (v0.19 — an eighth is enough). The surface hands back the measured
  // w/h precisely so this can be an area test rather than the centre-point one it was
  // from the extraction until v0.18.4.
  const onCardMoved = useCallback(
    async (id: string, x: number, y: number, w: number, h: number) => {
      // v0.16: captured before the writes — the inverse of this drag.
      const before = objectById.get(id);
      const from = { x: before?.canvasX ?? x, y: before?.canvasY ?? y };
      const fromColl = boxOfRef.current.get(id) ?? null;

      await api.updateObjectPosition(id, x, y);
      const newColl = hitTestCard(x, y, w, h);
      const collChanged = fromColl !== newColl;
      if (collChanged) {
        await api.assignToCollection(id, newColl);
        movedTo(id, newColl);
        // v0.19.4 (ADR-0024): the old copy said "still pinned" on the way out, which
        // was both true and the bug — the card was stranded. Leaving a box now hands
        // it back to Sync, and the toast says so, because that is a real change in
        // what happens to the card next.
        showToast(newColl ? "Moved · filed here" : "Removed from box · Sync manages it again");
        // v0.18.4: the box the card left has just been re-packed server-side, and the
        // Collections query has no poll of its own — without this the board keeps
        // drawing the old bounds (and the old member positions) indefinitely. Only on
        // a membership change: a plain move inside a box changes nothing here, and
        // refetching on every drag would fight the surface's optimistic positions.
        invalidateObjectViews(qc);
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
            movedTo(id, fromColl);
          }
          invalidateObjectViews(qc);
        },
      });
    },
    [objectById, hitTestCard, showToast, movedTo, qc],
  );

  const onBoxMoved = useCallback(
    async (id: string, x: number, y: number) => {
      const b = (surfaceRef.current?.getBoxes() ?? []).find((v) => v.id === id);
      const prev = collectionById.get(id)?.canvasBox;
      if (!b || !prev) return;
      const from = { ...prev };
      await api.updateCollectionBounds(id, x, y, b.w, b.h);
      // v0.46: a part went back to its place in its box; any other box took its parts along.
      if (collectionById.get(id)?.partOf) {
        surfaceRef.current?.setBoxBounds(id, from);
        invalidateObjectViews(qc);
        return;
      }
      if ([...collectionById.values()].some((c) => c.partOf === id)) invalidateObjectViews(qc);
      pushUndo({
        route: "board",
        label: "Move box",
        objectId: id,
        undo: async () => {
          await api.updateCollectionBounds(id, from.x, from.y, from.w, from.h);
          surfaceRef.current?.setBoxBounds(id, from);
          invalidateObjectViews(qc);
        },
      });
    },
    [collectionById, qc],
  );

  // v0.15.3: auto-file-on-create — a new object spawned over a box files into it
  // (v0.19.4: `filed_by_user`, not pinned — ADR-0024), mirroring the drag-drop flow's
  // own assign call + toast.
  //
  // v0.19: measured as an overlap, like a dragged card, using the card size the
  // spawn grid assumes — the object has no rendered card yet, so its future footprint
  // is the only thing there is to test. Using the same rule as a drag is what stops
  // "create over a box" and "drag onto a box" from disagreeing about the same spot.
  const fileIfInsideBox = useCallback(
    async (objectId: string, x: number, y: number) => {
      const coll = hitTestCard(x, y, CARD_W, CARD_H);
      if (coll) {
        await api.assignToCollection(objectId, coll);
        showToast("Moved · filed here");
      }
    },
    [hitTestCard, showToast],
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
    const selected = await openDialog({ multiple: false, filters: FILE_FILTERS[kind] });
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
  const createBoxNear = (name: string, c: { x: number; y: number }) => {
    // v0.31.1: clear of every box and card, not the raw view centre (which is often
    // inside another box's frame).
    const spot = freeBoxSpot({ x: c.x - BOX_W / 2, y: c.y - BOX_H / 2 }, BOX_W, BOX_H, [
      ...boxes.map((b) => ({ x: b.x, y: b.y, w: b.w, h: b.h })),
      ...cards.map((p) => ({ x: p.x, y: p.y, w: CARD_W, h: CARD_H })),
    ]);
    return api.createCollection(name, spot.x, spot.y, BOX_W, BOX_H);
  };
  const confirmNewBox = async (name: string) => {
    const coll = await createBoxNear(name, worldCenter());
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
    offers: () => ({ place: "the Inbox", canvas: true, box: true }),
    addFiles: async (paths) => {
      if (!inboxId) throw new Error("the Inbox hasn't loaded yet");
      const spotFor = cascadeFrom(spawnPoint());
      const added = await addFilesTo(inboxId, paths, spotFor);
      refresh();
      return added;
    },
    addBookmark: confirmAddBookmark,
    addCanvas: confirmNewCanvas,
    addBox: confirmNewBox,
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
        offers: () => boardApiRef.current!.offers(),
        addFiles: (paths) => boardApiRef.current!.addFiles(paths),
        addBookmark: (url) => boardApiRef.current!.addBookmark(url),
        addCanvas: (name) => boardApiRef.current!.addCanvas(name),
        addBox: (name) => boardApiRef.current!.addBox(name),
        pasteAt: (data) => boardApiRef.current!.pasteAt(data),
      }),
    [],
  );

  // v0.19.1: for a card in a box, "pinned" as far as the user is concerned means
  // `boxPlaced` — the box is holding its position.
  //
  // v0.19.4 (ADR-0024): `pinned` and `boxPlaced` now always agree, because
  // `set_pinned` is the only writer of either. The branch is kept because it is still
  // the clearer statement of intent — inside a box the question is "is the box
  // holding it?", outside one it is "is Sync excluded?" — and because reading
  // `boxPlaced` for a filed card is what the menu label below keys off too.
  const togglePin = async (o: CanvasObject) => {
    const held = o.primaryCollectionId ? !!o.boxPlaced : o.pinned;
    await api.setPinned(o.id, !held);
    refresh();
  };

  // v0.24.9: the box menu's two actions.
  //
  // Both toast, for the same reason the Sync button does: a re-layout on a box that
  // was already tidy changes nothing visible, and a lock changes nothing visible by
  // definition — without a word back, both read as a menu item that did nothing.
  const relayoutBox = async (c: Collection) => {
    await api.relayoutCollection(c.id);
    refresh();
    showToast(c.layoutLocked ? `Tidied "${c.name}" · still locked` : `Tidied "${c.name}"`);
  };

  const toggleBoxLock = async (c: Collection) => {
    const next = c.layoutLocked !== true;
    await api.setCollectionLayoutLocked(c.id, next);
    refresh();
    showToast(
      next
        ? `"${c.name}" keeps its arrangement · Sync and filing won't rearrange it`
        : `"${c.name}" arranges itself again`,
    );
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
    if (!menu && !boardMenu) return;
    const close = () => {
      setMenu(null);
      setBoardMenu(null);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu, boardMenu]);

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <CanvasSurface
        ref={surfaceRef}
        cards={cards}
        boxes={boxes}
        zoomRange={INBOX_ZOOM_RANGE}
        autoFit={openZoom.ready}
        fitMinZoom={openZoom.minZoom}
        renderCard={(id) => {
          const o = objectById.get(id);
          if (!o) return null;
          if (o.type === "custom_canvas")
            return (
              <ObjectCard
                object={o}
                also={alsoText(o.id)}
                body={<CanvasCardBody object={o} preview={previewById.get(o.id)} />}
              />
            );
          // v0.17.2: renders the cached preview when there is one, the URL when
          // there isn't — no branch on "has it been fetched yet" needed here.
          if (o.type === "bookmark")
            return <ObjectCard object={o} also={alsoText(o.id)} body={<BookmarkCard object={o} />} />;
          return <ObjectCard object={o} also={alsoText(o.id)} />;
        }}
        renderBox={(id) => {
          const c = collectionById.get(id);
          const unchecked = asking.groups.find((g) => g.boxId === id);
          return (
            <>
              <span className="box-label">
                {/* v0.24.9: a locked box arranges itself never again, which is by
                    definition a change you cannot see. Without a mark, "why isn't this
                    one tidying?" has no answer anywhere on screen. */}
                {c?.layoutLocked && <Lock size={10} className="box-label-lock" />}
                <span className="box-name">{nameOn(c)}</span>
                <span className={"box-count" + (tied.why.has(id) ? " why" : "")}>{tied.why.get(id) ?? countIn.get(id) ?? 0}</span>
              </span>
              {unchecked && <CheckMark name={nameOn(c)} onOpen={() => asking.check(unchecked)} />}
            </>
          );
        }}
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
        onBoxContextMenu={(id, e) => {
          // v0.24.9: this used to open the Rename dialog outright — a box was the one
          // thing on the canvas whose right-click was a single action rather than a
          // menu. Rename is still the first entry, so the old gesture still leads
          // there.
          const c = collectionById.get(id);
          if (c) setBoxMenu({ x: e.clientX, y: e.clientY, collection: c });
        }}
        onPick={pickOnBoard}
        onGrab={setGrabbed}
        onLayout={tied.onLayout}
        lit={groupLit ?? tied.lit}
        focusInset={groupCard || picked ? panelInset(panelSide) : undefined}
        boxStyle={boxStyle}
        pillEnd={<TieLegend />}
        // "3 groups, 12 to file" is that much longer than "12 to file".
        pillWordsMin={asking.groups.length > 0 ? 844 : undefined}
        onSurfaceContextMenu={(e) => {
          // The empty canvas only: menus, panels and the toolbar lie over it.
          const el = e.target as HTMLElement;
          if (!el.classList.contains("board") && !el.classList.contains("board-world")) return;
          e.preventDefault();
          setBoardMenu({ x: e.clientX, y: e.clientY });
        }}
        toolbar={
          <>
            <span className="tb-label">Add</span>
            <ToolbarButton icon={<FileText size={16} />} label="Note" onClick={newNote} />
            <ToolbarButton icon={<Image size={16} />} label="Image" onClick={() => addFilePicker("image")} />
            <ToolbarButton icon={<FileType2 size={16} />} label="PDF" onClick={() => addFilePicker("pdf")} />
            <ToolbarButton icon={<Bookmark size={16} />} label="Bookmark" onClick={addBookmark} />
            <ToolbarButton icon={<PenLine size={16} />} label="Drawing" onClick={newDrawing} />
            <ToolbarButton icon={<LayoutDashboard size={16} />} label="Canvas" onClick={newCanvas} />
            <ToolbarButton icon={<Square size={16} />} label="Box" onClick={newBox} />
            <span className="tb-sep" />
            <ToolbarButton
              icon={<Orbit size={16} className={syncing ? "animate-spin" : undefined} />}
              label={syncing ? "Syncing…" : "Sync"}
              disabled={syncing}
              onClick={() => void onSync()}
            />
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
                // v0.31.23: one card, the same background job, no dialog.
                onRetag={(o) => void retagObjects([o.id], { confirm: false })}
                onInspect={(o) => setInspectorId(o.id)}
                // A canvas takes its children to Trash with it, so it gets a dialog
                // that states the count rather than the plain confirm (§14 risk).
                onTrash={(o) =>
                  o.type === "custom_canvas" ? setTrashCanvasTarget(o) : void deleteObject(o)
                }
              />
            )}

            {boxMenu && (
              <BoxContextMenu
                menu={boxMenu}
                onClose={() => setBoxMenu(null)}
                onRename={(c) => setRenameBoxDialog({ id: c.id, name: c.name })}
                onRelayout={(c) => void relayoutBox(c)}
                onToggleLock={(c) => void toggleBoxLock(c)}
              />
            )}

            {boardMenu && (
              <BoardMenu
                at={boardMenu}
                waiting={pendingIn(tied.ties).length}
                found={foundIn(tied.ties).length}
                onClose={() => setBoardMenu(null)}
                onRemoveWaiting={() => void removeWaiting()}
                onRemoveFound={() => void removeFound()}
              />
            )}

            {picked && (
              <TieLayer
                surface={surfaceRef}
                place={place}
                picked={picked}
                touches={tied.touches}
                why={tied.why}
                names={names}
                side={panelSide}
                hidden={grabbed}
                titleOf={titleOf}
                textOf={textOf}
                ask={
                  askedAbout.length > 0 && (
                    <BoxChoices
                      boxes={askedAbout}
                      all={collectionById}
                      countIn={countIn}
                      left={asking.running ? asking.waiting.length : undefined}
                      busy={asking.busy}
                      onFile={(box, name) => void asking.file(picked.id, box, name)}
                      onNew={(name) => void asking.fileInNew(picked.id, name)}
                      onLeave={() => void asking.leave(picked.id)}
                    />
                  )
                }
                takeFocus={asking.running}
                onPick={pickAnyway}
                onApprove={tied.approve}
                onRemove={tied.remove}
              />
            )}

            {groupCard && (
              <GroupCard
                key={groupCard.group.id}
                group={groupCard.group}
                side={panelSide}
                touched={groupCard.touched}
                onTouch={asking.touch}
                off={groupCard.off}
                looked={groupCard.looked}
                left={asking.running ? asking.groupsLeft : undefined}
                busy={asking.busy}
                all={collectionById}
                titleOf={titleOf}
                lineOf={lineAt}
                onTick={asking.tick}
                onLook={(id) => {
                  asking.look(id);
                  showCards([id], panelSide);
                }}
                onYes={asking.belong}
                onNo={asking.refuse}
                onSkip={asking.skip}
                onClose={() => pick(null)}
              />
            )}

            {preview && <ImageLightbox preview={preview} onClose={() => setPreview(null)} />}

            {/* v0.27 (ADR-0042): whether the phone is actually synced, without a trip
                to Settings. In `chrome` rather than `overlay` so it stays put while
                the canvas pans and zooms under it, and Inbox-only — a Custom Canvas
                has no Sync button either (v0.17 D14).

                v0.30 (ADR-0045, D6) puts the Background work pill in the same dock,
                to its left. Two nouns, one corner: what the phone is doing, and what
                this machine is doing. The work pill renders nothing while the queue
                is idle (D7), so on a healthy Vault this is the v0.27 layout. */}
            <div className="board-pill-dock">
              <FilePill groups={asking.groups.length} waiting={asking.waiting.length} onStart={asking.start} />
              <BackgroundWorkPill onOpenInsights={() => onOpenBackgroundWork?.()} />
              <DeviceSyncPill onOpenPhoneSettings={() => onOpenPhoneSettings?.()} />
            </div>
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
        validate={(url) => (bookmarkUrl(url) ? null : "That isn't a web address.")}
        onConfirm={(url) => void confirmAddBookmark(bookmarkUrl(url) ?? url)}
      />

    </div>
  );
}
