import { convertFileSrc } from "@tauri-apps/api/core";
import type { CanvasObject, CanvasPreview } from "@tesseract/shared";
import { Pin } from "lucide-react";
import TypeIcon from "./TypeIcon";
import "./canvas-card.css";

/**
 * v0.17 D5: a Custom Canvas card's body on the Inbox — a LIVE preview of what's
 * inside, derived at query time and never stored.
 *
 * Mirrors `DrawingThumb`'s posture (ObjectCard.tsx): re-derived every render, so
 * it structurally cannot go stale. A cached raster would need invalidating on
 * every edit to every child.
 *
 * Cover image if any child is an `image` with an attachment; otherwise a compact
 * icon grid plus up to three child titles. Always an `n items` footer, so an empty
 * canvas reads as deliberate rather than broken.
 */
export default function CanvasCardBody({
  object,
  preview,
}: {
  object: CanvasObject;
  /** Undefined while the batched `canvas_previews` call is still in flight. */
  preview: CanvasPreview | undefined;
}) {
  const name = object.title ?? object.aiTitle ?? "Canvas";
  const count = preview?.childCount ?? 0;

  return (
    <div className="canvas-card">
      <div className="canvas-card-title">
        <TypeIcon type="custom_canvas" size={14} color="var(--accent-text)" />
        <span>{name}</span>
      </div>

      {preview === undefined ? (
        // Not "empty" — we don't know yet. Saying "0 items" here would flash a lie.
        <div className="canvas-card-empty">Loading…</div>
      ) : preview.coverAttachmentPath ? (
        <img
          className="canvas-card-cover"
          src={convertFileSrc(preview.coverAttachmentPath)}
          draggable={false}
          alt=""
        />
      ) : count === 0 ? (
        <div className="canvas-card-empty">Empty canvas</div>
      ) : (
        <>
          <div className="canvas-card-icons">
            {preview.typeCounts.map((t) => (
              <span key={t.type} className="canvas-card-chip" title={`${t.count} × ${t.type}`}>
                <TypeIcon type={t.type} size={12} />
                {t.count}
              </span>
            ))}
          </div>
          {preview.sampleTitles.length > 0 && (
            <ul className="canvas-card-titles">
              {preview.sampleTitles.map((t, i) => (
                <li key={i}>{t}</li>
              ))}
            </ul>
          )}
        </>
      )}

      {/* The card's only footer, in the shape of a voice memo's ("Voice memo · 3:34"):
          `ObjectCard` draws no type row under a canvas body. */}
      <div className="card-kind">
        {(object.primaryCollectionId ? object.boxPlaced : object.pinned) && <Pin size={11} style={{ flexShrink: 0, color: "var(--accent-text)" }} />}
        <TypeIcon type="custom_canvas" size={13} /> Canvas · {count} item{count === 1 ? "" : "s"}
      </div>
    </div>
  );
}
