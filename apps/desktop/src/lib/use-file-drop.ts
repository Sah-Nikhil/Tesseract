import { useEffect, useRef } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { toast } from "sonner";
import type { CanvasObject } from "@tesseract/shared";
import * as api from "./api";
import { canvasTakesOsDrop } from "./drawingDrop";

/**
 * v0.17 Commit A: the OS file-drop listener, lifted out of `screens/Board.tsx`
 * so both Canvas surfaces get it without a second hand-rolled copy of the
 * event-target and DPR gotchas below.
 *
 * Must listen on the WebviewWindow, not the Webview: config-created windows emit
 * drag-drop events targeted at kind 'WebviewWindow', and Webview.listen filters
 * on kind 'Webview' — the kinds don't match, so a Webview listener never fires
 * (this was the v0.3/v0.4 "drop does nothing" bug). Note also that a drop into an
 * *elevated* process is blocked by Windows UIPI before Tauri ever sees it — run
 * dev from a non-admin terminal (KNOWN_ISSUES § v0.3).
 */
export function useFileDrop({
  canvasId,
  clientToWorld,
  onImported,
}: {
  /** Target Canvas. The listener is inert until this resolves. */
  canvasId: string | undefined;
  /** Maps window-relative CSS px into this surface's world coordinates. */
  clientToWorld: (cx: number, cy: number) => { x: number; y: number };
  /** Called once with every Object the import produced, at their landed positions. */
  onImported: (created: CanvasObject[], dropPoint: { x: number; y: number }) => void | Promise<void>;
}) {
  // Read through refs so the listener registers exactly once — re-registering on
  // every render would drop events in the gap between unlisten and re-listen.
  const cfg = useRef({ canvasId, clientToWorld, onImported });
  cfg.current = { canvasId, clientToWorld, onImported };

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    getCurrentWebviewWindow()
      .onDragDropEvent((event) => {
        // `DragDropEvent` is a discriminated union on `type` (@tauri-apps/api/webview),
        // so narrowing on 'drop' is what makes `paths` and `position` exist at all.
        // This used to be `event.payload as any` with `?.` guards standing in for the
        // narrowing — which meant a typo'd field, or Tauri moving one, would have read
        // `undefined` and imported nothing rather than failing to compile.
        const p = event.payload;
        console.warn("[tesseract] drag-drop event:", p.type, "paths" in p ? p.paths : "");
        if (p.type !== "drop") return;
        const { canvasId: target, clientToWorld: toWorld, onImported: done } = cfg.current;
        const paths = p.paths;
        // v0.39 fix round 5: never while a Drawing editor is open — that drop is the editor's
        // (`lib/drawingDrop.ts`), and the Canvas would import the same files behind it.
        if (!canvasTakesOsDrop(target, paths) || !target) return;
        // position is PhysicalPosition (physical px, window-relative); ÷ dpr gives
        // CSS px == client coords, which clientToWorld maps into board space.
        const dpr = window.devicePixelRatio || 1;
        const w = toWorld(p.position.x / dpr, p.position.y / dpr);
        void api
          .importFilesToVault(paths, target, w.x, w.y)
          .then((created) => done(created, w))
          .catch((e) => {
            const msg = `Import failed: ${String(e)}`;
            console.error("[tesseract]", msg, paths);
            // Sticky + copyable, unlike a plain toast: an import failure carries the OS
            // error string that says *why* the copy failed, and a 4s auto-dismissing
            // toast threw it away before it could be read or reported.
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
  }, []);
}
