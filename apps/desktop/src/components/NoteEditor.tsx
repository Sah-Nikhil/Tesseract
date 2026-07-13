import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import type { TesseractObject } from "@tesseract/shared";
import { reconcileWikilinks, saveAttachment } from "../lib/api";
import { useObjects, useUpdateObject } from "../lib/queries";
import { deriveTitle, parseContent, wikilinkTargets } from "../lib/tiptap";
import { Wikilink } from "../editor/wikilink";
import Toolbar from "./Toolbar";
import "../editor.css";

// Store the attachment id alongside src so a future re-pathing pass can rewrite
// stale asset URLs from the DB (v0.2, §5.5 robustness note).
const NoteImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      "data-attachment-id": { default: null },
    };
  },
});

type SaveState = "idle" | "saving" | "saved" | "error";

export default function NoteEditor({
  note,
  onNavigateToObject,
}: {
  note: TesseractObject;
  onNavigateToObject?: (object: TesseractObject) => void;
}) {
  const updateObject = useUpdateObject();
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveErr, setSaveErr] = useState<string | null>(null);

  // v0.6: wikilink search is over all Object types (D1/§5.2), kept live via a ref
  // so the `[[` suggestion always reads current data without recreating the editor.
  const { data: allObjects } = useObjects();
  const objectsRef = useRef<TesseractObject[]>([]);
  useEffect(() => {
    objectsRef.current = allObjects ?? [];
  }, [allObjects]);

  // Debounced autosave (600ms) + explicit flush (D3). Refs so the editor config
  // closure stays stable across renders.
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<(() => void) | null>(null);
  // The `editorProps` closures are captured once at editor creation (when `editor`
  // is still null), so image insertion reads the live editor via a ref.
  const editorRef = useRef<Editor | null>(null);

  const save = useCallback(
    (editor: Editor) => {
      const json = editor.getJSON();
      setSaveState("saving");
      updateObject.mutate(
        {
          id: note.id,
          patch: { content: JSON.stringify(json), title: deriveTitle(json) },
        },
        {
          onSuccess: () => {
            setSaveState("saved");
            setSaveErr(null);
            // D2: reconcile wikilink edges alongside the existing autosave, no new
            // save path. Best-effort — a failure here shouldn't flip save state to
            // "error" for what is, from the user's view, a successful content save.
            void reconcileWikilinks(note.id, wikilinkTargets(json)).catch(() => {});
          },
          onError: (e) => {
            setSaveState("error");
            setSaveErr(String(e));
          },
        },
      );
    },
    [note.id, updateObject],
  );

  const flush = useCallback(() => {
    if (pending.current) {
      window.clearTimeout(timer.current);
      pending.current();
      pending.current = null;
    }
  }, []);

  const editor = useEditor(
    {
      immediatelyRender: false, // required under React StrictMode (dev) so the view attaches
      extensions: [
        StarterKit,
        TaskList,
        TaskItem.configure({ nested: true }),
        Table.configure({ resizable: false }),
        TableRow,
        TableHeader,
        TableCell,
        NoteImage,
        Placeholder.configure({ placeholder: "New note…" }),
        Wikilink.configure({
          getObjects: () => objectsRef.current,
          excludeId: note.id,
          onNavigate: (object) => onNavigateToObject?.(object),
        }),
      ],
      content: parseContent(note.content),
      onUpdate: ({ editor }) => {
        window.clearTimeout(timer.current);
        pending.current = () => save(editor);
        timer.current = window.setTimeout(() => {
          pending.current?.();
          pending.current = null;
        }, 600);
      },
      editorProps: {
        handlePaste: (_view, event) => {
          const items = event.clipboardData?.items;
          if (!items) return false;
          for (const it of items) {
            if (it.type.startsWith("image/")) {
              const file = it.getAsFile();
              if (file) {
                void insertImage(file);
                return true;
              }
            }
          }
          return false;
        },
        handleDrop: (_view, event) => {
          const files = event.dataTransfer?.files;
          if (!files || files.length === 0) return false;
          const images = [...files].filter((f) => f.type.startsWith("image/"));
          if (images.length === 0) return false;
          event.preventDefault();
          images.forEach((f) => void insertImage(f));
          return true;
        },
      },
    },
    [note.id],
  );

  const insertImage = useCallback(
    async (file: File) => {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      const att = await saveAttachment(note.id, bytes, file.type);
      editorRef.current
        ?.chain()
        .focus()
        .setImage({
          src: convertFileSrc(att.filePath),
          "data-attachment-id": att.id,
        } as { src: string })
        .run();
    },
    [note.id],
  );

  useEffect(() => {
    editorRef.current = editor;
  }, [editor]);

  // Flush pending save on note switch (unmount), window blur, and app quit (D3).
  useEffect(() => {
    const onBlur = () => flush();
    const onBeforeUnload = () => flush();
    window.addEventListener("blur", onBlur);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("beforeunload", onBeforeUnload);
      flush();
    };
  }, [flush]);

  return (
    <div>
      {editor && <Toolbar editor={editor} />}
      <div
        style={{
          fontSize: 11,
          height: 14,
          marginBottom: 4,
          color: saveState === "error" ? "var(--destructive)" : "var(--muted-foreground)",
        }}
      >
        {saveState === "saving" && "Saving…"}
        {saveState === "saved" && "Saved ✓"}
        {saveState === "error" && `Save failed: ${saveErr}`}
      </div>
      <EditorContent editor={editor} />
    </div>
  );
}
