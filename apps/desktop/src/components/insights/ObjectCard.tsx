import { convertFileSrc } from "@tauri-apps/api/core";
import type { ReactNode } from "react";
import type { TesseractObject } from "@tesseract/shared";
import { objectTypeLabel } from "../../lib/objectTypeLabel";
import { titleFor } from "../../lib/objectTitle";
import { useAttachments, useObject } from "../../lib/queries";
import { shortDate } from "../../lib/shortDate";
import { cn } from "../../lib/utils";
import { cardText } from "./words";

/** The soft card, without a height. */
export const card = "min-w-0 rounded-xl bg-muted dark:bg-card";

/** A card while one of the two is being picked: the ring marks the one that stays. */
export const choiceCard = (checked: boolean) =>
  cn(
    card,
    "cursor-pointer text-left outline-none transition-[opacity,box-shadow] duration-150 motion-reduce:transition-none focus-visible:ring-2 focus-visible:ring-ring",
    checked ? "ring-1 ring-accent-border" : "opacity-75 hover:opacity-100 focus-visible:opacity-100",
  );

/** An image Object's picture. The Object's own row has no path, so its attachment is asked for. */
function Picture({ object }: { object: TesseractObject }) {
  const attachments = useAttachments(object.thumbnailPath ? null : object.id);
  const path =
    object.thumbnailPath ?? attachments.data?.find((a) => a.mimeType?.startsWith("image/"))?.filePath;
  if (!path) return <span className="flex-1" />;
  return (
    <span className="mt-2 mb-2 block min-h-0 flex-1">
      <img
        src={convertFileSrc(path)}
        alt=""
        draggable={false}
        className="h-full max-w-full rounded-md object-contain object-left"
        onError={(e) => {
          e.currentTarget.hidden = true;
        }}
      />
    </span>
  );
}

const day = (ts: number) =>
  new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/**
 * One of the two Objects in a pair: its title, a few lines of what it says, what it is and when
 * it was made. `onOpen` makes the title a button; without it the card is only read, inside a
 * choice (`note` then says what picking it means).
 */
export function ObjectCard({ id, onOpen, note }: { id: string; onOpen?: () => void; note?: ReactNode }) {
  const q = useObject(id);
  const o = q.data;
  const title = o ? titleFor(o) : q.isPending ? "…" : "Missing item";
  const text = o ? cardText(o) : null;
  return (
    <span className="flex h-40 w-full min-w-0 flex-col px-4 pt-3.5 pb-3">
      {o && onOpen ? (
        <button
          type="button"
          onClick={onOpen}
          title={title}
          data-tip-cut
          className="max-w-full shrink-0 cursor-pointer self-start truncate rounded-sm text-left text-base font-semibold underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          {title}
        </button>
      ) : (
        <span className="block shrink-0 truncate text-base font-semibold">{title}</span>
      )}
      {o?.type === "image" ? (
        <Picture object={o} />
      ) : (
        <span className="mt-1.5 min-h-0 flex-1">
          {text && <span className="line-clamp-4 text-sm break-words text-muted-foreground">{text}</span>}
        </span>
      )}
      <span className="flex shrink-0 justify-between gap-2 text-xs text-muted-foreground/85">
        {o && (
          <span className="truncate" title={`Created ${day(o.createdAt)} · Modified ${day(o.modifiedAt)}`}>
            {objectTypeLabel(o.type)} · {shortDate(o.createdAt)}
          </span>
        )}
        {note}
      </span>
    </span>
  );
}
