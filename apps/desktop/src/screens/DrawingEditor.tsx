import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { CaptureUpdateAction, Excalidraw, convertToExcalidrawElements, loadFromBlob } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ImagePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import * as api from "../lib/api";
import { titleFor } from "../lib/objectTitle";
import { registerCloseFlush } from "../lib/closeFlush";
import { EditorLock } from "../lib/editorLock";
import { loadDrawingFiles, referencedFileIds, type DrawingFilesMap } from "../lib/drawingFiles";
import { adoptDrawingSaver, drawingOwnersVersion, isDrawingHeld, settleDrawingOwners, subscribeDrawingOwners } from "../lib/drawingOwners";
import { onPicturePublished, renderPictureAfterLeave } from "../lib/drawingPicture";
import { sameReading, watchReading, type ReadingState } from "../lib/drawingReading";
import { DrawingSaver, drawingCloseFlusher } from "../lib/drawingSave";
import { hasEmbeddedScene, insertPhoto, isPhotoFile, photoDataUrl, preparePhoto, type PreparedPhoto } from "../lib/drawingPhotos";
import {
  DropDeduper,
  claimOsFileDrops,
  dropPointIn,
  dropPositionToClient,
  planDrop,
  sceneDropNeedsAsking,
  sceneDropStep,
  skippedMessage,
  splitDroppedPaths,
} from "../lib/drawingDrop";
import { chooseAction } from "../lib/confirm";
import { useResolvedTheme } from "../lib/theme";
import DrawingReading from "../components/DrawingReading";

// Same untyped Excalidraw boundary as `components/ObjectCard.tsx`'s DrawingThumb —
// see the note there. The scene is `JSON.parse`d out of `objects.content` and handed
// straight back to `<Excalidraw>`; this screen never inspects an element's shape, so
// there is nothing a type would protect here that `Array.isArray` does not.
/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment */

interface Loaded {
  elements: any[];
  files: DrawingFilesMap;
}

/** The close coordinator's hold on this editor (v0.36's `EditorLock`). */
const CLOSE_LOCK = Symbol("close");

/** Several photos dropped at once land this far apart (scene px). */
const PHOTO_STAGGER = 24;

/** After this long waiting for a left editor's save, the waiting screen says so (review R12). */
const SLOW_WAIT_MS = 5000;

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The reading fields of `get_object`, as the strip shows them. */
function readingOf(o: api.DrawingObject): ReadingState {
  return {
    reading: o.drawingReading ?? null,
    pending: o.drawingReadingPending === true,
    failed: o.drawingReadingFailed === true,
  };
}

// A Canvas Drawing Object opens the full Excalidraw editor. The scene (elements)
// is stored in the Object's `content` (ADR-0010 refinement); each photo dropped into it is its
// own file in the Vault (v0.39 Part 3).
//
// v0.39 fix round 1: `App.tsx` keys this screen by drawing id (review P1-3), so one editor only
// ever saves to one drawing. Back waits for the saves (P1-1); any other way out hands the saver
// to `lib/drawingOwners.ts`, which keeps it until Rust has everything, and opening a drawing
// waits for such a left editor first ("Still saving this drawing…").
export default function DrawingEditor({
  drawingId,
  onBack,
}: {
  drawingId: string;
  onBack: () => void;
}) {
  const qc = useQueryClient();
  const theme = useResolvedTheme();
  const [initial, setInitial] = useState<Loaded | null>(null);
  const [reading, setReading] = useState<ReadingState>({ reading: null, pending: false, failed: false });
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const [readingCheck, setReadingCheck] = useState(0);
  const [ready, setReady] = useState(false);
  const [waitError, setWaitError] = useState<string | null>(null);
  const [slowWait, setSlowWait] = useState(false);
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [locked, setLocked] = useState(false);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  /** The same API, kept after unmount for its files only (review r2 F3). */
  const filesApiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  /** The pointer's last position anywhere in the window (a pasted photo lands there, and a
   *  paste with the pointer off the canvas adds nothing). */
  const pointer = useRef<{ x: number; y: number } | null>(null);
  /** Fix round 2 (review R13): the view mode the user had when a close froze the editor. */
  const viewModeBeforeLock = useRef<boolean | null>(null);
  const restoreViewMode = useRef<boolean | null>(null);
  const lock = useMemo(
    () =>
      new EditorLock((editable) => {
        if (!editable) {
          viewModeBeforeLock.current = apiRef.current?.getAppState().viewModeEnabled ?? false;
        } else {
          restoreViewMode.current = viewModeBeforeLock.current;
          viewModeBeforeLock.current = null;
        }
        setLocked(!editable);
      }),
    [],
  );
  const saverRef = useRef<DrawingSaver | null>(null);
  const titleRef = useRef<string>("Drawing");
  /** Back saved everything and left: nothing to hand over on unmount. */
  const left = useRef(false);
  const leaving = useRef(false);
  /** Fix round 2 (review R3): this editor (this route) is still on screen. */
  const mounted = useRef(true);
  const toastId = `drawing-save-${drawingId}`;
  const qcRef = useRef(qc);
  qcRef.current = qc;
  useSyncExternalStore(subscribeDrawingOwners, drawingOwnersVersion);
  const held = isDrawingHeld(drawingId);

  // A left editor of this drawing still saving: wait for it (retrying it now), so this editor
  // never opens on a scene an older save is about to replace. Fix round 2 (review R12): Back stays
  // available the whole time, and a long wait says so; the left editor's save carries on.
  useEffect(() => {
    let alive = true;
    setWaitError(null);
    setSlowWait(false);
    const slow = setTimeout(() => alive && setSlowWait(true), SLOW_WAIT_MS);
    settleDrawingOwners(drawingId).then(
      () => alive && setReady(true),
      (e: unknown) => alive && setWaitError(why(e)),
    );
    return () => {
      alive = false;
      clearTimeout(slow);
    };
  }, [drawingId, retry]);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    // v0.39: the photos load after the scene. Their listing failing still opens the drawing
    // (its photos show Excalidraw's placeholder), and says so. Fix round 5 (review r4, the
    // stored-but-never-placed leak): only the photos the scene refers to, live or erased (Undo
    // can bring an erased one back), so a photo stored but never placed costs disk, not memory.
    const sceneOf = (o: api.DrawingObject): any[] => {
      try {
        const els: unknown = o.content ? JSON.parse(o.content) : [];
        return Array.isArray(els) ? els : [];
      } catch {
        return [];
      }
    };
    api
      .getDrawing(drawingId)
      .then(async (o) => {
        const els = sceneOf(o);
        const only = referencedFileIds(els);
        const f =
          only.length === 0
            ? {}
            : await loadDrawingFiles(drawingId, { only }).catch((e: unknown): DrawingFilesMap => {
                if (alive) toast.error(`Couldn't load this drawing's photos: ${String(e)}`);
                return {};
              });
        return [o, els, f] as const;
      })
      .then(([o, els, f]) => {
        if (!alive) return;
        titleRef.current = titleFor(o);
        // Photos already stored are never sent again; image elements that had no photo when the
        // drawing opened are old placeholders, not photos being added (review R1).
        saverRef.current = new DrawingSaver(
          {
            saveContent: (content) => api.updateObject(drawingId, { content }),
            saveFile: (fileId, mimeType, bytes) => api.saveDrawingFile(drawingId, fileId, mimeType, bytes),
            // refresh the board card thumbnail
            onSaved: () => void qcRef.current.invalidateQueries({ queryKey: ["canvasObjects"] }),
            onError: (what, e) => {
              if (!mounted.current) return;
              toast.error(
                what === "photo" ? `Couldn't save a photo in this drawing: ${why(e)}` : `Couldn't save this drawing: ${why(e)}`,
                { id: toastId },
              );
            },
            // Fix round 2 (review R1): a flush reads the live scene, so a photo Excalidraw is
            // still adding (its `fileId` set in place, later) is waited for and saved with it.
            // The scene only while this editor is mounted: Excalidraw empties its scene when it
            // unmounts, and a left editor's owner must save the scene it last had, never that
            // empty one. Its files even after (review r2 F3): an import Excalidraw finishes after
            // the editor went away puts its photo there.
            live: () => {
              const x = filesApiRef.current;
              if (!x) return null;
              const m = mounted.current ? apiRef.current : null;
              return { elements: m ? m.getSceneElementsIncludingDeleted() : null, files: x.getFiles() };
            },
          },
          Object.keys(f),
          els,
        );
        setReading(readingOf(o));
        setInitial({ elements: els, files: f });
      })
      // Was an unhandled rejection: a failed load left `initial` null forever, so
      // the screen sat on its loading state with nothing said. The JSON parse above
      // has always been guarded; the IPC call itself never was.
      .catch((e: unknown) => {
        if (alive) toast.error(`Couldn't open drawing: ${String(e)}`);
      });
    return () => {
      alive = false;
    };
  }, [drawingId, ready, toastId]);

  // Fix round 2 (review R6): a new picture of this drawing (saved by a leave render or the
  // startup pass while this editor is open) means a new reading is coming: ask again.
  useEffect(
    () =>
      onPicturePublished((id) => {
        if (id === drawingId) setReadingCheck((n) => n + 1);
      }),
    [drawingId],
  );

  // Fix round 3 (contract A, reviews r2 F9/F16): Rust says when this drawing's reading may have
  // changed (a caption done or failed, a failed one queued again, a late photo stored). A strip
  // that stopped at "Couldn't read this drawing" wakes up on it; nothing polls meanwhile.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    void listen<api.DrawingReadingChangedEvent>(api.DRAWING_READING_CHANGED, (e) => {
      if (e.payload.id === drawingId) setReadingCheck((n) => n + 1);
    }).then(
      (u) => {
        if (alive) unlisten = u;
        else u();
      },
      () => undefined,
    );
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [drawingId]);

  // Fix round 1 (review P3-1) / round 2 (R6, R15): while a reading is pending it is asked for
  // until it arrives or fails for good; only the strip changes, never the scene. A late answer
  // after this effect is cleaned up is ignored.
  const isLoaded = initial !== null;
  useEffect(() => {
    if (!isLoaded) return;
    let alive = true;
    let stop = () => {};
    const get = () => api.getDrawing(drawingId).then(readingOf);
    const show = (r: ReadingState) => {
      if (alive) setReading((prev) => (sameReading(prev, r) ? prev : r));
    };
    // After a re-check signal, ask at once and keep asking until one ask succeeds (review r2
    // F9: a single failed read right after a new picture no longer ends the watch).
    stop = watchReading(get, readingRef.current, show, undefined, { immediate: readingCheck > 0 });
    return () => {
      alive = false;
      stop();
    };
  }, [drawingId, isLoaded, readingCheck]);

  // Fix round 4 (the user's decision of 2026-12-08, ADR-0057): a photo is stored first, then
  // placed (`lib/drawingPhotos.ts`). Excalidraw's own image tool is off (`UIOptions`), so every
  // photo comes through here: dropped, pasted, or chosen with "Add photo".
  const toScene = (clientX: number, clientY: number) => {
    const st = apiRef.current!.getAppState();
    const zoom = st.zoom.value || 1;
    return { x: (clientX - st.offsetLeft) / zoom - st.scrollX, y: (clientY - st.offsetTop) / zoom - st.scrollY };
  };
  /** Not in view mode, during a close, or once Back has begun (review r4 N4a: between Back's
   *  flush and the unmount, a photo added here would land in a saver nobody holds). */
  const canAddPhotos = () => {
    const x = apiRef.current;
    return !!saverRef.current && !!x && !locked && !left.current && !leaving.current && !x.getAppState().viewModeEnabled;
  };
  /** Put a stored photo in the scene: through Excalidraw while the editor is open, else into the
   *  left editor's saver, which saves it with the rest. */
  const placePhoto = (saver: DrawingSaver, photo: PreparedPhoto, box: { x: number; y: number; width: number; height: number }) => {
    saver.markStored(photo.fileId);
    const [el] = convertToExcalidrawElements([{ type: "image", fileId: photo.fileId as any, status: "saved", ...box }]);
    const x = mounted.current ? apiRef.current : null;
    if (x) {
      x.addFiles([{ id: photo.fileId as any, dataURL: photoDataUrl(photo) as any, mimeType: photo.mimeType as any, created: Date.now() }]);
      x.updateScene({ elements: [...x.getSceneElementsIncludingDeleted(), el], captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      // Review r4 N4b: hand the new scene to the saver now, not on Excalidraw's next onChange: a
      // route switch before that would detach a saver whose scene lacks the photo. A later
      // onChange with the same scene is a no-op.
      saver.change(x.getSceneElementsIncludingDeleted(), null);
    } else {
      saver.place(el);
    }
  };
  /** Add photos around a point of the scene, each stored before it is placed. The point is
   *  worked out when the user acts, so an insert outlives the editor (the left editor's saver
   *  places it). */
  const addPhotos = (saver: DrawingSaver, files: File[], at: { x: number; y: number }) => {
    if (files.length === 0) return;
    files.forEach((file, i) => {
      void insertPhoto(
        file,
        { x: at.x + i * PHOTO_STAGGER, y: at.y + i * PHOTO_STAGGER },
        {
          prepare: preparePhoto,
          store: (p) => api.saveDrawingFile(drawingId, p.fileId, p.mimeType, Array.from(p.bytes)),
          place: (p, box) => placePhoto(saver, p, box),
          fail: (e) => toast.error("Couldn't add photo", { description: files.length > 1 ? `${file.name}: ${why(e)}` : why(e) }),
          track: (run) => saver.track(run),
        },
      );
    });
  };
  /**
   * Fix round 5 (review r4 N3): a PNG or SVG carrying an Excalidraw drawing is loaded here, not
   * handed back to Excalidraw, so the load is tracked by the saver (Back and a quit wait for it)
   * and, if the editor went away first, still lands in the left editor's saver. Like
   * Excalidraw's own load of such a file, it replaces the scene (Undo brings the old one back).
   */
  const loadScene = async (saver: DrawingSaver, file: File) => {
    const before = mounted.current ? apiRef.current : null;
    let data: Awaited<ReturnType<typeof loadFromBlob>>;
    try {
      data = await loadFromBlob(file, before?.getAppState() ?? null, before?.getSceneElementsIncludingDeleted() ?? null);
    } catch (e) {
      toast.error("Couldn't load this drawing image", { description: why(e) });
      return;
    }
    const files = (data.files ?? {}) as unknown as DrawingFilesMap;
    const x = mounted.current ? apiRef.current : null;
    if (x) {
      const list = Object.values(data.files ?? {});
      if (list.length > 0) x.addFiles(list);
      x.updateScene({ elements: data.elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
      saver.change(x.getSceneElementsIncludingDeleted(), x.getFiles());
    } else {
      saver.replaceScene(data.elements, files);
    }
  };
  /** Load the drawing image (before the photos are placed, so its scene can't replace them),
   *  then add the photos. */
  const applyDrop = async (saver: DrawingSaver, scene: File | null, photos: File[], at: { x: number; y: number }) => {
    if (scene) await loadScene(saver, scene);
    addPhotos(saver, photos, at);
  };
  /**
   * One drop's files (review r4 N2): every photo added, the first drawing image loaded, the rest
   * named in one toast. A drawing image dropped on a drawing that already has shapes is not
   * applied here: the drop's plan is returned, and `takeDropTracked` asks "Replace this
   * drawing?" first (the user's decision of 2026-12-09). An empty drawing is replaced at once.
   * If the editor has already gone (Back finished first), nobody can be asked, so the drawing
   * image is added as a photo rather than replacing shapes unasked.
   */
  const takeDrop = async (saver: DrawingSaver, files: File[], at: { x: number; y: number }, turnedAway: string[]) => {
    const plan = await planDrop(files, async (f) => hasEmbeddedScene(new Uint8Array(await f.arrayBuffer()), f.type), turnedAway);
    if (plan.skipped.length > 0) toast(skippedMessage(plan.skipped), { description: "Only photos, and one drawing image at a time, can be dropped here." });
    if (plan.scene) {
      const x = mounted.current ? apiRef.current : null;
      if (!x) {
        await applyDrop(saver, null, [plan.scene, ...plan.photos], at);
        return null;
      }
      if (sceneDropNeedsAsking(x.getSceneElements())) return plan;
    }
    await applyDrop(saver, plan.scene, plan.photos, at);
    return null;
  };
  /**
   * Track a drop with the saver (Back and a quit wait for it), and ask about a drawing image
   * only once that tracked part is done: the question waits on a person, and a quit must not
   * wait on it. After the answer the drop is applied (and tracked) only if the editor can still
   * take it; a close or Back that began meanwhile turns it away.
   */
  const takeDropTracked = (saver: DrawingSaver, run: Promise<Awaited<ReturnType<typeof takeDrop>>>, at: { x: number; y: number }) => {
    saver.track(run);
    void run
      .then(async (asking) => {
        if (!asking) return;
        const answer = await chooseAction({
          title: "Replace this drawing?",
          description: `${asking.scene?.name ?? "This image"} carries a drawing of its own. Replace what is drawn here with it, or add the image as a photo.`,
          okLabel: "Replace",
          altLabel: "Add as photo",
        });
        const step = sceneDropStep(asking, answer);
        if (!step) return;
        if (!canAddPhotos()) {
          toast("Not added: the drawing is closing");
          return;
        }
        saver.track(applyDrop(saver, step.scene, step.photos, at));
      })
      .catch((e: unknown) => console.error("[tesseract] drawing drop failed:", e));
  };
  /** One drop seen by both the HTML handler and Tauri's listener is taken once. */
  const dedupe = useRef(new DropDeduper()).current;
  /** Image files dropped on the editor as an HTML drop (the browser mock; a drag from a web
   *  page). A drop with no image in it is Excalidraw's (an .excalidraw file, a library, text). */
  const onDropFiles = (e: React.DragEvent<HTMLDivElement>) => {
    const all = Array.from(e.dataTransfer?.files ?? []);
    if (!all.some(isPhotoFile)) return;
    e.preventDefault();
    e.stopPropagation();
    const saver = saverRef.current;
    if (!saver || !canAddPhotos()) return;
    const point = { x: e.clientX, y: e.clientY };
    if (dedupe.seen(all.map((f) => f.name), point, Date.now())) return;
    const at = toScene(point.x, point.y);
    takeDropTracked(saver, takeDrop(saver, all, at, []), at);
  };
  /** Fix round 5: files dropped from the OS. With `dragDropEnabled` on, Windows gives them to
   *  Tauri as paths, never to the page; each image's bytes are read through Rust, then added
   *  like a dropped photo. */
  const onOsDrop = (paths: string[], position: { x: number; y: number }) => {
    const { images, others } = splitDroppedPaths(paths);
    if (images.length === 0) {
      if (others.length > 0) toast(skippedMessage(others), { description: "Only photos can be dropped on a drawing." });
      return;
    }
    const saver = saverRef.current;
    const box = wrapperRef.current?.getBoundingClientRect();
    if (!saver || !box || !canAddPhotos()) return;
    const client = dropPositionToClient(position, window.devicePixelRatio || 1);
    if (dedupe.seen([...images.map((i) => i.name), ...others], client, Date.now())) return;
    const point = dropPointIn(client, box);
    const at = toScene(point.x, point.y);
    const run = (async () => {
      const files: File[] = [];
      for (const img of images) {
        try {
          files.push(new File([await api.readDroppedPhoto(img.path)], img.name, { type: img.mimeType }));
        } catch (e) {
          toast.error("Couldn't add photo", { description: `${img.name}: ${why(e)}` });
        }
      }
      return takeDrop(saver, files, at, others);
    })();
    takeDropTracked(saver, run, at);
  };
  const onOsDropRef = useRef(onOsDrop);
  onOsDropRef.current = onOsDrop;
  // While this editor is mounted, OS file drops are its own: the Canvas listeners stand aside
  // (`canvasTakesOsDrop`). Listen on the WebviewWindow, not the Webview (see `use-file-drop.ts`).
  useEffect(() => {
    const release = claimOsFileDrops();
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWebviewWindow()
      .onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type !== "drop" || p.paths.length === 0) return;
        onOsDropRef.current(p.paths, p.position);
      })
      .then((f) => {
        if (disposed) f();
        else unlisten = f;
      })
      .catch((e: unknown) => console.error("[tesseract] drawing drop listener registration failed:", e));
    return () => {
      disposed = true;
      unlisten?.();
      release();
    };
  }, []);
  const onDropFilesRef = useRef(onDropFiles);
  onDropFilesRef.current = onDropFiles;
  const addPhotosRef = useRef({ addPhotos, canAddPhotos, toScene });
  addPhotosRef.current = { addPhotos, canAddPhotos, toScene };
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const photoInput = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    // Excalidraw listens for paste on the document, in the bubble phase; this runs first. Like
    // Excalidraw, a paste counts only with the pointer over the canvas and outside a text field
    // (review r3 G3): otherwise it is left alone.
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const at = pointer.current;
      if (!at) return;
      const under = document.elementFromPoint(at.x, at.y);
      if (!(under instanceof HTMLCanvasElement) || !wrapperRef.current?.contains(under)) return;
      let files = Array.from(e.clipboardData?.files ?? []).filter(isPhotoFile);
      if (files.length === 0) {
        const text = e.clipboardData?.getData("text/plain").trim() ?? "";
        if (text.startsWith("<svg") && text.endsWith("</svg>")) files = [new File([text], "pasted.svg", { type: "image/svg+xml" })];
      }
      if (files.length === 0) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const { addPhotos: add, canAddPhotos: can, toScene: scene } = addPhotosRef.current;
      if (can() && saverRef.current) add(saverRef.current, files, scene(at.x, at.y));
    };
    const onMove = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
    };
    document.addEventListener("paste", onPaste, true);
    document.addEventListener("pointermove", onMove, true);
    return () => {
      document.removeEventListener("paste", onPaste, true);
      document.removeEventListener("pointermove", onMove, true);
    };
  }, []);
  /** "Add photo": the chosen files land in the middle of the view. */
  const onPickPhotos = (list: FileList | null) => {
    const files = Array.from(list ?? []).filter(isPhotoFile);
    const box = wrapperRef.current?.getBoundingClientRect();
    if (files.length === 0 || !box || !canAddPhotos() || !saverRef.current) return;
    addPhotos(saverRef.current, files, toScene(box.left + box.width / 2, box.top + box.height / 2));
  };

  // v0.39 Part 4: ✕, tray Quit and the updater's restart wait for the last strokes and photos,
  // and a failed save puts up v0.36's quit question (the flusher rejects, naming the drawing).
  // Fix round 1 (review P1-2): the close's lock puts Excalidraw in view mode, so no key or
  // pointer can change the scene while the close drains it.
  useEffect(
    () =>
      registerCloseFlush(
        drawingCloseFlusher(
          () => saverRef.current,
          () => titleRef.current,
        ),
        { lock: () => lock.acquire(CLOSE_LOCK), unlock: () => lock.release(CLOSE_LOCK) },
      ),
    [lock],
  );

  // Fix round 2 (review R13): the view-mode prop is set only while a close holds the editor, so
  // Excalidraw's own view-mode toggle (Alt+R) works otherwise. Excalidraw turns view mode off
  // when the prop is taken away; the mode the user had before the close is put back here.
  useEffect(() => {
    if (locked || restoreViewMode.current === null) return;
    const before = restoreViewMode.current;
    restoreViewMode.current = null;
    apiRef.current?.updateScene({ appState: { viewModeEnabled: before } });
  }, [locked]);

  // Any way out but a successful Back (another drawing opened over this one, a route reset,
  // "Leave anyway"): hand the saver over instead of dropping it (review P1-1). The owner then
  // draws the picture once its saves land — the only render for this leave (review R3).
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      apiRef.current = null;
      toast.dismiss(toastId);
      const saver = saverRef.current;
      if (!saver || left.current) return;
      adoptDrawingSaver(
        drawingId,
        saver,
        () => titleRef.current,
        () => renderPictureAfterLeave(drawingId),
      );
    };
  }, [drawingId, toastId]);

  // Back waits until Rust has the scene and photos; a failure keeps the editor open (review P1-1).
  // Then, in the background, the picture is drawn if the shapes changed (Part 2). Fix round 2
  // (review R3): if this editor went away meanwhile (another drawing opened over it), the wait's
  // answer belongs to nobody: the owner that adopted the saver finishes the save and the render,
  // and nothing here navigates or speaks.
  const back = async () => {
    if (leaving.current) return;
    const saver = saverRef.current;
    if (!saver) {
      onBack();
      return;
    }
    leaving.current = true;
    setSaving(true);
    try {
      await saver.flush();
    } catch (e) {
      if (!mounted.current) return;
      leaving.current = false;
      setSaving(false);
      toast.error(`Couldn't save this drawing: ${why(e)}. It stays open until it saves.`, {
        id: toastId,
        // Leaving anyway hands the unsaved scene to `drawingOwners`, which keeps retrying it
        // and makes a quit ask.
        action: { label: "Leave anyway", onClick: () => mounted.current && onBack() },
      });
      return;
    }
    if (!mounted.current) return;
    left.current = true;
    saver.dispose();
    onBack();
    renderPictureAfterLeave(drawingId);
  };

  if (!initial) {
    if (waitError)
      return (
        <div className="flex flex-col items-start gap-2 p-4 text-base">
          <p>This drawing's last changes haven't saved yet: {waitError}</p>
          <div className="flex gap-2">
            <button onClick={() => setRetry((n) => n + 1)}>Try again</button>
            <button onClick={onBack}>Back</button>
          </div>
        </div>
      );
    if (held)
      return (
        <div className="flex flex-col items-start gap-2 p-4 text-base">
          <p role="status">
            {slowWait
              ? "Still saving this drawing. Its last save hasn't finished yet; you can go back and open it again later."
              : "Still saving this drawing…"}
          </p>
          <button onClick={onBack} className="inline-flex items-center gap-1.5">
            <ArrowLeft size={16} /> Back
          </button>
        </div>
      );
    return <div className="p-4">Loading drawing…</div>;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "0.625rem",
          height: "3rem",
          flexShrink: 0,
          padding: "0 1rem",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={() => void back()} disabled={saving}>
          {/* v0.31.1: "Back", not "Inbox": since v0.17 this pops the stack, so from a
              Custom Canvas it returns to that canvas. */}
          <ArrowLeft /> Back
        </Button>
        <strong style={{ fontSize: "var(--text-lg)", fontWeight: "var(--font-weight-medium)" }}>Drawing</strong>
        <span style={{ fontSize: "var(--text-sm)", color: "var(--muted-foreground)" }}>
          {saving ? "Saving…" : "Sketch here — saved automatically."}
        </span>
        {/* Fix round 4: in place of Excalidraw's image tool (stored first, then placed). */}
        <Button
          variant="ghost"
          size="sm"
          className="-mr-2 ml-auto"
          onClick={() => photoInput.current?.click()}
          disabled={saving || locked}
        >
          <ImagePlus /> Add photo
        </Button>
        <input
          ref={photoInput}
          type="file"
          accept="image/*"
          multiple
          hidden
          aria-label="Choose photos to add"
          onChange={(e) => {
            onPickPhotos(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      <DrawingReading reading={reading.reading} pending={reading.pending} failed={reading.failed === true} />
      {/* Fix round 4: dropped photos are taken here (capture phase), stored, then placed. */}
      <div
        ref={wrapperRef}
        style={{ flex: 1, minHeight: 0 }}
        onDropCapture={(e) => onDropFilesRef.current(e)}
      >
        <Excalidraw
          theme={theme}
          excalidrawAPI={(x) => {
            apiRef.current = x;
            filesApiRef.current = x;
          }}
          viewModeEnabled={locked ? true : undefined}
          UIOptions={{ tools: { image: false } }}
          initialData={{ elements: initial.elements as any, files: initial.files as any, scrollToContent: true }}
          onChange={(els, _appState, files) => saverRef.current?.change(els, files)}
        />
      </div>
    </div>
  );
}
/* eslint-enable @typescript-eslint/no-explicit-any */
