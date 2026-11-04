import type { TesseractObject } from "@tesseract/shared";
import { UNTITLED_LABEL } from "@tesseract/shared";
import { summarize } from "./tiptap";

/**
 * The name an Object is shown by, everywhere: cards, Search, Ctrl+K, Folders,
 * Timeline, Trash, the Inspector and every confirm dialog.
 *
 * v0.31.1: this was six private copies, and all six skipped `aiTitle` for a
 * Bookmark, so a bookmark whose page title had been fetched still showed its URL —
 * against the `title ?? aiTitle ?? content` rule in `apps/desktop/CLAUDE.md`. One
 * copy, so the screens can't drift apart again.
 */
type Titled = Pick<TesseractObject, "type" | "title" | "aiTitle" | "content" | "contentFormat"> & {
  attachmentPath?: string | null;
};

export function fileName(p: string | null | undefined): string {
  return p ? (p.split(/[\\/]/).pop() ?? "") : "";
}

export function titleFor(o: Titled): string {
  // The last resort on every arm is `UNTITLED_LABEL`, shared with the phone, so an
  // untitled Object reads the same on both devices ("New note", "PDF", …).
  const untitled = UNTITLED_LABEL[o.type] ?? o.type.replace(/_/g, " ");
  // A long cap: this is display text, and every row that shows it truncates to its own
  // width, so a cap at 80 stopped titles with half the row still empty.
  if (o.type === "note") return summarize(o.content, o.contentFormat, 240).title || untitled;
  // The fetched page title is `aiTitle` (never `title`, or it would hide a rename).
  if (o.type === "bookmark") return o.title || o.aiTitle || o.content || untitled;
  // v0.26 (ADR-0041): a voice memo never falls through to its filename.
  //
  // `put_with_id_core` stores an upload as `attachments/{the phone's uuidv7}.m4a`,
  // so for an untranscribed memo the filename arm printed the attachment's id on the
  // card — the "gibberish" in the report that prompted v0.26. It is not a name anyone
  // typed and it cannot become one: `enqueue_enrichment` gates on `has_content`, so
  // the desktop will not even queue a `title_summary` job for a memo whose
  // transcript never arrived. Matched to `screens/MemoView.tsx`'s
  // `memo.title ?? memo.aiTitle ?? "Voice memo"`.
  if (o.type === "voice_memo") return o.title || o.aiTitle || untitled;
  return o.title || o.aiTitle || fileName(o.attachmentPath) || untitled;
}
