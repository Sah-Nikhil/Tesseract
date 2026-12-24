import { memo, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import * as api from "../../lib/api";
import { useCanvasPreviews, useObject } from "../../lib/queries";
import { summarize } from "../../lib/tiptap";
import type { GraphObject } from "../../lib/graphIndex";
import { objectKey } from "../../lib/graphIndex";
import { cn } from "../../lib/utils";
import { DrawingThumb } from "../ObjectCard";
import TypeIcon from "../TypeIcon";

/** True from the first time the element comes near the visible part of its scroller. A list can
 *  hold every member of a large Collection; only rows a person reaches should read the Vault. */
function useSeen() {
  const ref = useRef<HTMLSpanElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const watcher = new IntersectionObserver(
      (hits) => {
        if (hits.some((h) => h.isIntersecting)) setSeen(true);
      },
      { rootMargin: "160px" },
    );
    watcher.observe(el);
    return () => watcher.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

const PICTURED = new Set(["image", "bookmark", "website"]);
const WRITTEN = new Set(["note", "canvas_drawing"]);

function Picture({ object, large }: { object: GraphObject; large: boolean }) {
  // The key `useAttachments` uses, without its 15 s poll: a panel can show dozens of these.
  const attachmentsQ = useQuery({
    queryKey: ["attachments", object.id],
    queryFn: () => api.listAttachments(object.id),
    enabled: PICTURED.has(object.type),
  });
  const bodyQ = useObject(WRITTEN.has(object.type) ? object.id : null);
  const canvasQ = useCanvasPreviews(object.hostedCanvasId ? [object.id] : []);
  const [broken, setBroken] = useState<string | null>(null);

  const canvas = canvasQ.data?.[0];
  const path = object.hostedCanvasId
    ? canvas?.coverAttachmentPath
    : attachmentsQ.data?.find((a) => a.mimeType?.startsWith("image/"))?.filePath;
  if (path && path !== broken) {
    return (
      <img
        src={convertFileSrc(path)}
        alt=""
        draggable={false}
        onError={() => setBroken(path)}
        className={cn("size-full", large && object.type === "image" ? "object-contain" : "object-cover")}
      />
    );
  }
  if (object.type === "canvas_drawing" && bodyQ.data) {
    return (
      <span className="grid size-full place-items-center p-1.5 [&_img]:max-h-full [&_img]:max-w-full">
        <DrawingThumb content={bodyQ.data.content} drawingId={object.id} />
      </span>
    );
  }
  const lines = object.hostedCanvasId
    ? canvas?.sampleTitles
    : object.type === "note" && bodyQ.data
      ? [summarize(bodyQ.data.content, bodyQ.data.contentFormat).snippet || object.label]
      : undefined;
  const text = lines?.filter(Boolean) ?? [];
  if (text.length > 0) {
    return (
      <span
        className={cn(
          "flex size-full flex-col text-left text-muted-foreground",
          large ? "gap-1 p-3.5 text-sm" : "gap-0.5 p-1.5 leading-[10px]",
        )}
        // A page in miniature, to be recognised rather than read: half the size around it.
        style={large ? undefined : { fontSize: "0.5em" }}
      >
        {text.map((line, i) => (
          <span key={i} className={cn("wrap-anywhere", text.length > 1 ? "truncate" : large ? "line-clamp-6" : "line-clamp-4")}>
            {line}
          </span>
        ))}
      </span>
    );
  }
  return (
    <span className="grid size-full place-items-center">
      <TypeIcon type={object.type} size={large ? 26 : 16} />
    </span>
  );
}

/** What an Object looks like, or its type icon when it has no picture. Missing media never
 *  leaves a hole and never blocks the button around it. */
export function ObjectPreview({ object, large = false }: { object: GraphObject; large?: boolean }) {
  const [ref, seen] = useSeen();
  return (
    <span
      ref={ref}
      aria-hidden
      className={cn(
        "block w-full overflow-hidden rounded-md border border-border bg-muted",
        large ? "aspect-[16/9]" : "aspect-[16/10]",
      )}
    >
      {seen && <Picture key={object.id} object={object} large={large} />}
    </span>
  );
}

/** One member in the panel: a picture with its name under it, whole in the tooltip. */
export const ObjectTile = memo(function ObjectTile({
  object,
  hovered,
  onSelect,
  onHover,
}: {
  object: GraphObject;
  hovered: boolean;
  onSelect: (key: string) => void;
  onHover: (key: string | null) => void;
}) {
  const key = objectKey(object.id);
  return (
    <button
      type="button"
      data-graph-key={key}
      title={object.label}
      onClick={() => onSelect(key)}
      onPointerEnter={() => onHover(key)}
      onPointerLeave={() => onHover(null)}
      onFocus={() => onHover(key)}
      onBlur={() => onHover(null)}
      className={cn(
        "-m-1 flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-lg p-1 text-left transition-colors duration-100",
        hovered ? "bg-accent" : "hover:bg-accent",
      )}
    >
      <ObjectPreview object={object} />
      {/* The icon runs in the text, so the lines after the first get the tile's whole width. */}
      <span className="line-clamp-3 text-sm wrap-break-word">
        <span className="mr-1 inline-block translate-y-[1.5px]">
          <TypeIcon type={object.type} size={11} />
        </span>
        {object.label}
      </span>
    </button>
  );
});
