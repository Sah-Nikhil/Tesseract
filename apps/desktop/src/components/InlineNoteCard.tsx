import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import type { CanvasObject } from "@tesseract/shared";
import * as api from "../lib/api";
import { summarize, parseContent } from "../lib/tiptap";
import { inlineNoteExtensions } from "../editor/extensions";
import "./canvas-card.css";

/**
 * v0.17 D6: a "text card" on a Custom Canvas IS a `note` Object, rendered with an
 * inline editor. Not a new entity — it gets FTS, tags, wikilinks, backlinks and
 * embeddings for free, exactly like a note created anywhere else (ADR-0001: it was
 * placed on a Canvas, so it is an Object). Inline editing is a *rendering* choice.
 * Double-click still opens the full Notes editor.
 *
 * Perf (the plan's own risk row): the ProseMirror instance is mounted ONLY while
 * this card is focused. Unfocused cards render a static snippet through the same
 * `summarize()` path the board card already uses, so a canvas with 40 text cards
 * has one editor alive, not 40.
 */
export default function InlineNoteCard({
  object,
  onDirty,
}: {
  object: CanvasObject;
  /** Fired after a successful save, so the screen can refresh derived views. */
  onDirty?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const summary = summarize(object.content, object.contentFormat);

  if (!editing) {
    return (
      <div
        className="inline-note"
        // Pointer-down (not click) so the very first press starts editing rather
        // than being swallowed by the surface's drag/pan handler.
        onPointerDown={(e) => {
          e.stopPropagation();
          setEditing(true);
        }}
      >
        {summary.title || summary.snippet ? (
          <>
            <div style={{ fontWeight: "var(--font-weight-medium)" }}>{summary.title}</div>
            {summary.snippet && (
              <div style={{ color: "var(--muted-foreground)", marginTop: 4 }}>
                {summary.snippet}
              </div>
            )}
          </>
        ) : (
          <span className="inline-note-placeholder">Empty note — click to write</span>
        )}
      </div>
    );
  }

  return <MountedEditor object={object} onDone={() => setEditing(false)} onDirty={onDirty} />;
}

/**
 * Split out so the editor is genuinely created on mount and destroyed on unmount —
 * `useEditor` can't be called conditionally, and mounting it in the parent would
 * defeat the whole point of the focus gate above.
 */
function MountedEditor({
  object,
  onDone,
  onDirty,
}: {
  object: CanvasObject;
  onDone: () => void;
  onDirty?: () => void;
}) {
  // Debounced autosave, same 600ms cadence as NoteEditor and DrawingEditor.
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef<string | null>(null);

  const flush = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = undefined;
    const content = latest.current;
    latest.current = null;
    if (content == null) return;
    void api.updateObject(object.id, { content }).then(() => onDirty?.());
  };

  const editor = useEditor({
    extensions: inlineNoteExtensions("Write…"),
    content: parseContent(object.content),
    autofocus: "end",
    // Same reason as NoteEditor: Tiptap's view can fail to attach on first mount
    // under React StrictMode in dev.
    immediatelyRender: false,
    onUpdate: ({ editor }) => {
      latest.current = JSON.stringify(editor.getJSON());
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(flush, 600);
    },
    onBlur: () => {
      flush();
      onDone();
    },
  });

  // Flush on unmount too — navigating away mid-edit must not lose the last keystrokes.
  useEffect(() => {
    return () => flush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      className="inline-note"
      // The surface owns pointer-down for dragging; inside a live editor it has to
      // reach ProseMirror instead, or you cannot place the caret or select text.
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Escape commits and hands focus back to the canvas.
        if (e.key === "Escape") {
          e.stopPropagation();
          editor?.commands.blur();
        }
      }}
    >
      <EditorContent editor={editor} />
    </div>
  );
}
