import { convertFileSrc } from "@tauri-apps/api/core";
import type { CanvasObject } from "@tesseract/shared";

/**
 * v0.17.2 (ADR-0022): a Bookmark card with its fetched title and locally cached
 * thumbnail — the "bookmark previews" flagged as future work all the way back in
 * v0.3's plan §7.
 *
 * Everything it renders is already local by the time this runs: the thumbnail is a
 * real `attachments` row (so `attachmentPath` resolves it exactly like an image
 * card's), and the title is `ai_title`. **Nothing here touches the network** — that
 * is the whole point of ADR-0022's "static preview, not an embed". The card renders
 * identically with the machine offline.
 *
 * Degrades in one direction only: no thumbnail yet ⇒ title + host; no title yet ⇒
 * the URL, which is exactly what a bookmark card showed before this phase.
 */

/** `https://www.example.com/a/b?c` → `example.com`. Display-only. */
export function hostOf(url: string | null): string {
  if (!url) return "";
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export default function BookmarkCard({ object: o }: { object: CanvasObject }) {
  const url = o.content;
  const host = hostOf(url);
  // `title` (a user rename) wins over `ai_title` (the fetched og:title), which wins
  // over the raw URL — the same user-owned-beats-machine-owned chain v0.16.1 fixed
  // for voice memos. The preview job deliberately only ever writes `ai_title`.
  const title = o.title ?? o.aiTitle ?? url ?? "Bookmark";
  const hasPreview = !!o.aiTitle || !!o.attachmentPath;
  // v0.18.2: the user's own remark, a real field (`object_ext_bookmark.comment`) —
  // NOT the title. It renders alongside the link rather than replacing anything,
  // which is the whole reason it stopped being squeezed into `title`.
  const comment = o.extBookmark?.comment ?? null;

  return (
    <div className="flex flex-col">
      {o.attachmentPath && (
        // Same treatment as an image card's `.card-image`, but shorter: the thumbnail
        // is supporting detail here, not the content itself.
        <img
          className="block h-[120px] w-full bg-secondary object-cover"
          src={convertFileSrc(o.attachmentPath)}
          draggable={false}
          alt=""
        />
      )}
      <div className="px-3 pt-3 pb-1.5">
        {/* `wrap-anywhere`: a long un-spaced URL is this card's pre-preview state and
            must not push the fixed-width card open. */}
        <div className="line-clamp-2 text-base leading-[18px] font-medium tracking-[-0.003em] wrap-anywhere">
          {title}
        </div>
        {/* Don't repeat the URL as a subtitle when it's already the title. */}
        {host && hasPreview && (
          <div className="mt-1 truncate text-sm leading-[17px] text-muted-foreground">{host}</div>
        )}
        {/* v0.18.2: the user's own remark. Deliberately styled unlike the host line —
            a left rule and normal foreground colour, so it reads as *your* words on
            the card rather than more metadata about the site. */}
        {comment && (
          <div className="mt-2 line-clamp-3 border-l-2 border-input pl-2 text-sm leading-[17px] text-foreground wrap-anywhere">
            {comment}
          </div>
        )}
      </div>
    </div>
  );
}
