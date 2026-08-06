import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { copyImageToClipboard } from "../lib/api";
import "../ctx-menu.css";

/**
 * The full-screen image preview, opened by double-clicking an image card on either
 * Canvas. Extracted from `Board.tsx`/`CustomCanvas.tsx` (which held two identical
 * copies of the markup) when it grew a right-click menu — the two screens must not
 * drift on what preview mode offers.
 *
 * **Why it needs a menu of its own:** `lib/native-menu.ts` cancels every
 * `contextmenu` in the app, so the WebView's "Copy image" went with the rest of its
 * menu in v0.20 — right-clicking the preview did nothing at all. Same shape as
 * `TextContextMenu`, and hand-rolled for the same reason: it opens at pointer
 * coordinates, not against a trigger element.
 *
 * **Copy is deliberately preview-only.** An image *card* has `CardContextMenu`,
 * whose items are all about the Object (file it, rename it, trash it); the pixels are
 * what you asked for by opening the preview.
 */
export type ImagePreview = {
  /** `convertFileSrc(...)` — what the `<img>` renders. */
  src: string;
  /** The absolute path on disk — what Rust decodes for the clipboard. */
  path: string;
};

export default function ImageLightbox({
  preview,
  onClose,
}: {
  preview: ImagePreview;
  // Arrow-property, not method shorthand — see CanvasSurfaceProps for why.
  onClose: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // The menu is the inner layer: Escape dismisses it before the preview itself.
      if (menu) closeMenu();
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu, closeMenu, onClose]);

  const copy = () => {
    closeMenu();
    void copyImageToClipboard(preview.path).then(
      () => toast.success("Image copied"),
      (e) => toast.error(`Couldn't copy image: ${e}`),
    );
  };

  return (
    <div
      className="board-lightbox"
      onClick={() => (menu ? closeMenu() : onClose())}
      // preventDefault as well as opening our menu: per apps/desktop/CLAUDE.md, a
      // `contextmenu` handler must not rely on `native-menu.ts` being reached.
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
    >
      <img src={preview.src} alt="" />
      {menu && (
        <div
          className="ctx-menu"
          style={{ left: menu.x, top: menu.y }}
          // Without this the backdrop's onClick sees the same click and closes the
          // whole preview out from under the item being pressed.
          onClick={(e) => e.stopPropagation()}
        >
          <button onClick={copy}>Copy image</button>
        </div>
      )}
    </div>
  );
}
