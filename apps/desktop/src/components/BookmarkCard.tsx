import { convertFileSrc } from "@tauri-apps/api/core";
import type { CanvasObject } from "@tesseract/shared";
import "./bookmark-card.css";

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
    <div className="bookmark-card">
      {o.attachmentPath && (
        <img
          className="bookmark-card-thumb"
          src={convertFileSrc(o.attachmentPath)}
          draggable={false}
          alt=""
        />
      )}
      <div className="bookmark-card-body">
        <div className="bookmark-card-title">{title}</div>
        {/* Don't repeat the URL as a subtitle when it's already the title. */}
        {host && hasPreview && <div className="bookmark-card-host">{host}</div>}
        {comment && <div className="bookmark-card-comment">{comment}</div>}
      </div>
    </div>
  );
}
