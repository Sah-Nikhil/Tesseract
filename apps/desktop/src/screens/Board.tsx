import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { exportToSvg } from "@excalidraw/excalidraw";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Pin, Plus, RefreshCw, Square } from "lucide-react";
import { formatDuration } from "@tesseract/shared";
import type { CanvasObject } from "@tesseract/shared";
import * as api from "../lib/api";
import {
  invalidateObjectViews,
  useCanvasObjects,
  useCollections,
  useInbox,
} from "../lib/queries";
import { summarize, EMPTY_DOC } from "../lib/tiptap";
import { pasteToInbox } from "../lib/inbox-paste";
import { registerBoardActions, type BoardActions } from "../lib/board-actions";
import { pushUndo } from "../lib/undo";
import { AnimatedInspector } from "../components/Inspector";
import TypeIcon from "../components/TypeIcon";
import TextPromptDialog from "../components/TextPromptDialog";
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

const CARD_W = 240;
const BOX_W = 480;
const BOX_H = 360;


function fileName(p: string | null): string {
  return p ? (p.split(/[\\/]/).pop() ?? "") : "";
}
function titleFor(o: CanvasObject): string {
  if (o.type === "note") return summarize(o.content, o.contentFormat).title || "New note";
  if (o.type === "bookmark") return o.title || o.content || "Bookmark";
  return o.title || o.aiTitle || fileName(o.attachmentPath) || o.type.replace("_", " ");
}
function snippetFor(o: CanvasObject): string {
  return o.type === "note" ? summarize(o.content, o.contentFormat).snippet : "";
}

/* eslint-disable @typescript-eslint/no-explicit-any */

// A drawing card preview, rendered from the Object's stored Excalidraw scene via
// Excalidraw's own `exportToSvg` (ADR-0010 refinement — the one place we reuse it here).
function DrawingThumb({ content }: { content: string | null }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      let els: any[] = [];
      try {
        els = content ? JSON.parse(content) : [];
      } catch {
        els = [];
      }
      if (!Array.isArray(els) || els.length === 0) {
        setSrc(null);
        return;
      }
      try {
        const svg = await exportToSvg({
          elements: els,
          // exportBackground:false ⇒ transparent SVG; viewBackgroundColor is inert here
          appState: { exportBackground: false, viewBackgroundColor: "#ffffff" } as any,
          files: {},
        });
        const str = new XMLSerializer().serializeToString(svg);
        if (alive) setSrc("data:image/svg+xml;utf8," + encodeURIComponent(str));
      } catch {
        if (alive) setSrc(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [content]);
  return src ? <img src={src} alt="" /> : <span style={{ fontSize: 28 }}>✏️</span>;
}

type Pos = { x: number; y: number };
type Box = { x: number; y: number; w: number; h: number };
type Menu = { x: number; y: number; object: CanvasObject };
type Drag =
  | { kind: "pan"; sx: number; sy: number; vx: number; vy: number }
  | {
      kind: "card" | "box";
      id: string;
      el: HTMLElement | null;
      sx: number;
      sy: number;
      startX: number;
      startY: number;
      lastX: number;
      lastY: number;
      moved: boolean;
    }
  | null;

export default function Board({
  onOpenNote,
  onOpenDrawing,
  onOpenInsights,
  onNavigateToInsights,
}: {
  onOpenNote: (id: string) => void;
  onOpenDrawing: (id: string) => void;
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

  const containerRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef({ x: 0, y: 0, zoom: 1 });
  const dragRef = useRef<Drag>(null);

  const [positions, setPositions] = useState<Map<string, Pos>>(new Map());
  const [boxPos, setBoxPos] = useState<Map<string, Box>>(new Map());
  const [member, setMember] = useState<Map<string, string | null>>(new Map());
  const [panning, setPanning] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [inspectorId, setInspectorId] = useState<string | null>(null);
  const [bookmarkDialogOpen, setBookmarkDialogOpen] = useState(false);
  const [newBoxDialogOpen, setNewBoxDialogOpen] = useState(false);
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

  const boxPosRef = useRef(boxPos);
  boxPosRef.current = boxPos;
  const memberRef = useRef(member);
  memberRef.current = member;

  const showToast = useCallback((msg: string) => {
    toast(msg);
  }, []);

  // v0.15.3: shared by the drag pointer-up handler AND every creation path (paste,
  // new note/drawing/bookmark, file drop) — a point inside a box's rect files the
  // object there, same as dropping a dragged card in. Point-based (not card-center
  // — a create/paste has no card yet), matches `boxPosRef`'s always-current bounds.
  const hitTestBox = useCallback((x: number, y: number): string | null => {
    const found = [...boxPosRef.current.entries()].find(
      ([, b]) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h,
    );
    return found ? found[0] : null;
  }, []);

  // Seed local positions/membership from the DB (merge new ids, never clobber).
  useEffect(() => {
    setPositions((prev) => {
      const m = new Map(prev);
      for (const o of objects)
        if (!m.has(o.id)) m.set(o.id, { x: o.canvasX ?? 100, y: o.canvasY ?? 100 });
      return m;
    });
    setMember((prev) => {
      const m = new Map(prev);
      for (const o of objects) if (!m.has(o.id)) m.set(o.id, o.primaryCollectionId);
      return m;
    });
  }, [objects]);

  // v0.15.3: unlike positions/membership above, box bounds MUST re-sync on every
  // refetch (not just seed once) — auto-grow (server-side) changes w/h out from
  // under the client, and a seed-once map would keep showing the stale, un-grown
  // size until the box happened to be dragged. Skip only the one box currently
  // being dragged, so an in-flight drag doesn't jump under the user's pointer.
  useEffect(() => {
    setBoxPos((prev) => {
      const m = new Map(prev);
      for (const c of collections) {
        if (!c.canvasBox) continue;
        const d = dragRef.current;
        if (d && d.kind === "box" && d.id === c.id) continue;
        m.set(c.id, { x: c.canvasBox.x, y: c.canvasBox.y, w: c.canvasBox.w, h: c.canvasBox.h });
      }
      return m;
    });
  }, [collections]);

  const applyTransform = () => {
    const v = viewRef.current;
    if (worldRef.current)
      worldRef.current.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.zoom})`;
  };
  useEffect(applyTransform, []);

  const clientToWorld = (cx: number, cy: number): Pos => {
    const r = containerRef.current?.getBoundingClientRect();
    const v = viewRef.current;
    return {
      x: (cx - (r?.left ?? 0) - v.x) / v.zoom,
      y: (cy - (r?.top ?? 0) - v.y) / v.zoom,
    };
  };
  const worldCenter = (): Pos => {
    const r = containerRef.current?.getBoundingClientRect();
    return clientToWorld(
      (r?.left ?? 0) + (r?.width ?? 800) / 2,
      (r?.top ?? 0) + (r?.height ?? 600) / 2,
    );
  };

  const refresh = () => invalidateObjectViews(qc);

  // Native wheel listener (passive:false) for zoom-to-cursor.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const cx = e.clientX - r.left;
      const cy = e.clientY - r.top;
      const v = viewRef.current;
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      const nz = Math.min(3, Math.max(0.2, v.zoom * factor));
      const wx = (cx - v.x) / v.zoom;
      const wy = (cy - v.y) / v.zoom;
      viewRef.current = { x: cx - wx * nz, y: cy - wy * nz, zoom: nz };
      applyTransform();
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const openObject = useCallback(
    async (o: CanvasObject) => {
      if (o.type === "note") onOpenNote(o.id);
      else if (o.type === "canvas_drawing") onOpenDrawing(o.id);
      else if (o.type === "bookmark" && o.content) await openUrl(o.content);
      else if (o.type === "image" && o.attachmentPath)
        setPreview(convertFileSrc(o.attachmentPath));
      else if (o.attachmentPath) await openPath(o.attachmentPath);
    },
    [onOpenNote, onOpenDrawing],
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

  // Global drag move/up handling (pan + card/box drag).
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (d.kind === "pan") {
        viewRef.current = {
          ...viewRef.current,
          x: d.vx + (e.clientX - d.sx),
          y: d.vy + (e.clientY - d.sy),
        };
        applyTransform();
        return;
      }
      const zoom = viewRef.current.zoom;
      d.lastX = d.startX + (e.clientX - d.sx) / zoom;
      d.lastY = d.startY + (e.clientY - d.sy) / zoom;
      if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
      if (d.el) {
        d.el.style.left = d.lastX + "px";
        d.el.style.top = d.lastY + "px";
      }
    };
    const onUp = async () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      if (d.kind === "pan") {
        setPanning(false);
        return;
      }
      if (!d.moved) return;
      const { id, lastX: x, lastY: y } = d;
      if (d.kind === "card") {
        // v0.16: captured before the writes — the inverse of this drag.
        const from = { x: d.startX, y: d.startY };
        const fromColl = memberRef.current.get(id) ?? null;

        setPositions((prev) => new Map(prev).set(id, { x, y }));
        await api.updateObjectPosition(id, x, y);
        const w = d.el?.offsetWidth ?? CARD_W;
        const h = d.el?.offsetHeight ?? 120;
        const cx = x + w / 2;
        const cy = y + h / 2;
        const newColl = hitTestBox(cx, cy);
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
            setPositions((prev) => new Map(prev).set(id, from));
            if (collChanged) {
              await api.assignToCollection(id, fromColl);
              setMember((prev) => new Map(prev).set(id, fromColl));
            }
            invalidateObjectViews(qc);
          },
        });
      } else {
        const b = boxPosRef.current.get(id);
        if (b) {
          const from = { ...b };
          const nb = { ...b, x, y };
          setBoxPos((prev) => new Map(prev).set(id, nb));
          await api.updateCollectionBounds(id, x, y, b.w, b.h);
          pushUndo({
            route: "board",
            label: "Move box",
            objectId: id,
            undo: async () => {
              await api.updateCollectionBounds(id, from.x, from.y, from.w, from.h);
              setBoxPos((prev) => new Map(prev).set(id, from));
              invalidateObjectViews(qc);
            },
          });
        }
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [showToast, hitTestBox, qc]);

  const startPan = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    dragRef.current = {
      kind: "pan",
      sx: e.clientX,
      sy: e.clientY,
      vx: viewRef.current.x,
      vy: viewRef.current.y,
    };
    setPanning(true);
  };

  const startCardDrag = (e: React.PointerEvent, o: CanvasObject) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const start = positions.get(o.id) ?? { x: o.canvasX ?? 100, y: o.canvasY ?? 100 };
    dragRef.current = {
      kind: "card",
      id: o.id,
      el: e.currentTarget as HTMLElement,
      sx: e.clientX,
      sy: e.clientY,
      startX: start.x,
      startY: start.y,
      lastX: start.x,
      lastY: start.y,
      moved: false,
    };
  };

  const startBoxDrag = (e: React.PointerEvent, id: string) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const b = boxPos.get(id);
    if (!b) return;
    dragRef.current = {
      kind: "box",
      id,
      el: e.currentTarget as HTMLElement,
      sx: e.clientX,
      sy: e.clientY,
      startX: b.x,
      startY: b.y,
      lastX: b.x,
      lastY: b.y,
      moved: false,
    };
  };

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
    const c = worldCenter();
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
    const c = worldCenter();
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
    const c = worldCenter();
    await api.importFilesToVault([selected], inboxId, c.x, c.y);
    refresh();
  };
  const addBookmark = () => setBookmarkDialogOpen(true);
  const confirmAddBookmark = async (url: string) => {
    const c = worldCenter();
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
      const c = worldCenter();
      const r = await pasteToInbox(data, { canvasId: inboxId, x: c.x, y: c.y });
      if (r) await fileIfInsideBox(r.id, c.x, c.y);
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
  // Must listen on the WebviewWindow, not the Webview: config-created windows emit
  // drag-drop events targeted at kind 'WebviewWindow', and Webview.listen filters on
  // kind 'Webview' — the kinds don't match, so a Webview listener never fires (this
  // was the v0.3/v0.4 "drop does nothing" bug).
  const inboxIdRef = useRef<string | undefined>(undefined);
  inboxIdRef.current = inboxId;
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWebviewWindow()
      .onDragDropEvent((event) => {
        const p = event.payload as any;
        console.warn("[tesseract] drag-drop event:", p?.type, p?.paths ?? "");
        if (p.type !== "drop") return;
        const inbox = inboxIdRef.current;
        const paths: string[] = p.paths ?? [];
        if (paths.length === 0 || !inbox) return;
        // position is PhysicalPosition (physical px, window-relative); ÷ dpr gives
        // CSS px == client coords, which clientToWorld maps into board space.
        const dpr = window.devicePixelRatio || 1;
        const w = clientToWorld((p.position?.x ?? 0) / dpr, (p.position?.y ?? 0) / dpr);
        void api
          .importFilesToVault(paths, inbox, w.x, w.y)
          .then(async (created) => {
            // v0.15.3: each dropped file cascades from (w.x, w.y) (see
            // `import_files_core`'s `base_x/y + i*28`) — hit-test each one's own
            // landed position, not just the drop point, so a multi-file drop only
            // files the files that actually land inside the box.
            for (const co of created) {
              const ox = co.canvasX ?? w.x;
              const oy = co.canvasY ?? w.y;
              await fileIfInsideBox(co.id, ox, oy);
            }
            refresh();
          })
          .catch((e) => {
            const msg = `Import failed: ${String(e)}`;
            console.error("[tesseract]", msg, paths);
            // Sticky + copyable, unlike showToast: an import failure carries the OS error
            // string that says *why* the copy failed, and a 4s auto-dismissing toast threw
            // it away before it could be read or reported.
            toast.error(msg, {
              duration: Infinity,
              action: {
                label: "Copy",
                onClick: () => void navigator.clipboard.writeText(msg),
              },
            });
          });
      })
      .then((f) => {
        if (disposed) f();
        else {
          unlisten = f;
          console.warn("[tesseract] drag-drop listener registered");
        }
      })
      .catch((e) => console.error("[tesseract] drag-drop listener registration failed:", e));
    return () => {
      disposed = true;
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    <div
      ref={containerRef}
      className={"board" + (panning ? " panning" : "")}
      style={{ flex: 1, minWidth: 0 }}
      onPointerDown={startPan}
    >
      <div className="board-toolbar" onPointerDown={(e) => e.stopPropagation()}>
        <button onClick={newNote}><Plus size={13} /> Note</button>
        <button onClick={() => addFilePicker("image")}><Plus size={13} /> Image</button>
        <button onClick={() => addFilePicker("pdf")}><Plus size={13} /> PDF</button>
        <button onClick={addBookmark}><Plus size={13} /> Bookmark</button>
        <button onClick={newDrawing}><Plus size={13} /> Drawing</button>
        <button onClick={newBox}><Square size={13} /> Box</button>
        <span className="tb-sep" />
        <button onClick={() => void doSync()} disabled={syncing}>
          <RefreshCw size={13} className={syncing ? "animate-spin" : undefined} />
          {syncing ? "Syncing…" : "Sync"}
        </button>
      </div>


      <div ref={worldRef} className="board-world">
        {/* Boxes (behind cards) */}
        {collections.map((c) => {
          const b = boxPos.get(c.id) ??
            (c.canvasBox
              ? { x: c.canvasBox.x, y: c.canvasBox.y, w: c.canvasBox.w, h: c.canvasBox.h }
              : null);
          if (!b) return null;
          return (
            <div
              key={c.id}
              className="board-box"
              style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
              onPointerDown={(e) => startBoxDrag(e, c.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setRenameBoxDialog({ id: c.id, name: c.name });
              }}
            >
              <span className="box-label">{c.name}</span>
            </div>
          );
        })}

        {/* Object cards */}
        {objects.map((o) => {
          const p = positions.get(o.id) ?? { x: o.canvasX ?? 100, y: o.canvasY ?? 100 };
          return (
            <div
              key={o.id}
              className="board-card"
              style={{ left: p.x, top: p.y }}
              onPointerDown={(e) => startCardDrag(e, o)}
              onDoubleClick={(e) => {
                e.stopPropagation();
                void openObject(o);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ x: e.clientX, y: e.clientY, object: o });
              }}
            >
              {o.type === "image" && o.attachmentPath ? (
                <img
                  className="card-image"
                  src={convertFileSrc(o.attachmentPath)}
                  draggable={false}
                  alt=""
                />
              ) : o.type === "canvas_drawing" ? (
                <div className="card-drawing">
                  <DrawingThumb content={o.content} />
                </div>
              ) : (
                <div className="card-body">
                  <div className="card-title">{titleFor(o)}</div>
                  {snippetFor(o) && <div className="card-snippet">{snippetFor(o)}</div>}
                </div>
              )}
              <div className="card-kind">
                {o.pinned && <Pin size={11} style={{ flexShrink: 0, color: "var(--accent-text)" }} />}
                <TypeIcon type={o.type} size={12} /> {o.type.replace("_", " ")}
                {/* v0.16.1: voice memos only — formatDuration is null for every
                    other type, so the meta row is unchanged elsewhere. */}
                {formatDuration(o.durationMs) && <span>· {formatDuration(o.durationMs)}</span>}
              </div>
            </div>
          );
        })}
      </div>

      {menu && (
        <div
          className="ctx-menu"
          style={{ left: menu.x, top: menu.y }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              void openObject(menu.object);
              setMenu(null);
            }}
          >
            {menu.object.type === "note"
              ? "Open in editor"
              : menu.object.type === "canvas_drawing"
                ? "Open drawing"
                : menu.object.type === "image"
                  ? "Preview"
                  : "Open"}
          </button>
          <button
            onClick={() => {
              void togglePin(menu.object);
              setMenu(null);
            }}
          >
            {menu.object.pinned ? "Un-pin (let Sync manage)" : "Pin (keep here)"}
          </button>
          {/* Notes derive their card title from the document's first heading
              (titleFor), so a stored `title` wouldn't show — every other type,
              voice memos included, renders `title || aiTitle`. */}
          {menu.object.type !== "note" && (
            <button
              onClick={() => {
                setRenameObjectDialog({
                  id: menu.object.id,
                  // Seed with what the card actually shows, so renaming an
                  // AI-titled memo means editing that title, not retyping it.
                  title: menu.object.title ?? menu.object.aiTitle ?? "",
                });
                setMenu(null);
              }}
            >
              Rename
            </button>
          )}
          <button
            onClick={() => {
              setInspectorId(menu.object.id);
              setMenu(null);
            }}
          >
            Inspector
          </button>
          <button
            className="danger"
            onClick={() => {
              void deleteObject(menu.object);
              setMenu(null);
            }}
          >
            Move to Trash
          </button>
        </div>
      )}

      {preview && (
        <div className="board-lightbox" onClick={() => setPreview(null)}>
          <img src={preview} alt="" />
        </div>
      )}
    </div>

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
        void api.updateObject(renameObjectDialog.id, { title: title.trim() || null }).then(refresh);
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
/* eslint-enable @typescript-eslint/no-explicit-any */
