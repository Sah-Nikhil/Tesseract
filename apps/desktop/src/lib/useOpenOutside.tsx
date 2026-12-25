import { useCallback, useState, type ReactNode } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { toast } from "sonner";
import type { TesseractObject } from "@tesseract/shared";
import ImageLightbox, { type ImagePreview } from "../components/ImageLightbox";
import { openAttachment } from "./api";
import { titleFor } from "./objectTitle";

const FILES = new Set<string>(["pdf", "video"]);
const LINKS = new Set<string>(["bookmark", "website"]);

/** Whether `openOutside` has a way to open this Object Type. */
export const opensOutside = (type: string) => type === "image" || FILES.has(type) || LINKS.has(type);

/** Says why an Object didn't open. A file that silently doesn't open looks like a dead card. */
export const openFailed = (o: TesseractObject, e: unknown) =>
  toast.error(`Couldn't open “${titleFor(o)}”: ${e instanceof Error ? e.message : String(e)}`);

/** Resolves once the picture can be drawn, so a missing file never opens an empty preview. */
const loadable = (src: string) =>
  new Promise<void>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("its file is missing or damaged"));
    img.src = src;
  });

/**
 * v0.40.4: opening an Object that has no screen of its own, for the lists (Folders, Timeline): a
 * picture in the preview, a link in the browser, a PDF or a video in the computer's own program
 * for it. One that can't be opened says why in a toast. The screen draws `lightbox`.
 *
 * `thumbnailPath` is the image attachment's absolute path (`attach_thumbnails`), the same file the
 * Inbox previews. Rust finds the other files, and opens only documents and media inside the Vault.
 */
export function useOpenOutside(): { openOutside: (o: TesseractObject) => void; lightbox: ReactNode } {
  const [preview, setPreview] = useState<ImagePreview | null>(null);

  const openOutside = useCallback((o: TesseractObject) => {
    const open = async () => {
      if (LINKS.has(o.type)) {
        if (!o.content) throw new Error("it has no address");
        return openUrl(o.content);
      }
      if (o.type !== "image") return openAttachment(o.id);
      const path = o.thumbnailPath;
      // The phone sends the Object first and its file after.
      if (!path) throw new Error("its file isn't on this computer");
      const src = convertFileSrc(path);
      await loadable(src);
      setPreview({ src, path });
    };
    open().catch((e) => openFailed(o, e));
  }, []);

  return {
    openOutside,
    lightbox: preview && <ImageLightbox preview={preview} onClose={() => setPreview(null)} />,
  };
}
