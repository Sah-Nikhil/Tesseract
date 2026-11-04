import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import type { ObjectPatch, TesseractObject } from "@tesseract/shared";
import { reconcileWikilinks, saveAttachment } from "../lib/api";
import { useAttachments, useObjects, useUpdateObject } from "../lib/queries";
import { deriveTitle, parseContent, wikilinkTargets, EMPTY_DOC } from "../lib/tiptap";
import { docToMarkdown, markdownToDoc } from "../lib/markdown";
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
  const isMarkdown = note.contentFormat === "markdown";

  // v0.6: wikilink search is over all Object types (D1/§5.2), kept live via a ref
  // so the `[[` suggestion always reads current data without recreating the editor.
  const { data: allObjects } = useObjects();
  const objectsRef = useRef<TesseractObject[]>([]);
  useEffect(() => {
    objectsRef.current = allObjects ?? [];
  }, [allObjects]);

  // v0.13 D12/§5: markdown notes' load path needs this note's attachments (for
  // the `[[tsr-att://id]]` -> displayable src resolver) before the raw markdown
  // can be turned into a doc — only fetched for markdown notes.
  const attachmentsQ = useAttachments(isMarkdown ? note.id : null);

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
      // v0.13: the persisted string differs by format; the in-memory doc used for
      // wikilink reconciliation (and, unless this is an import, title deriving)
      // is identical either way — both formats are edited as Tiptap JSON.
      const content = note.contentFormat === "markdown" ? docToMarkdown(json) : JSON.stringify(json);
      const patch: ObjectPatch = { content };
      // D11: an imported note's title is the filename stem — don't let the first
      // edit clobber it with the body's first line.
      if (note.source !== "import") {
        patch.title = deriveTitle(json);
      }
      updateObject.mutate(
        { id: note.id, patch },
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
    [note.id, note.contentFormat, note.source, updateObject],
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
      // Markdown notes start empty and are filled in by the load effect below
      // once their attachments have loaded (the resolver needs them to turn
      // `tsr-att://id` references into displayable src's) — setting the raw
      // markdown string here would hit the v0.1 plain-text shim and flash the
      // literal syntax on screen.
      content: isMarkdown ? EMPTY_DOC : parseContent(note.content),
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

  // v0.13 §5: markdown-format load — waits for this note's attachments, then
  // swaps the editor's placeholder-empty content for the real parsed doc. Gated
  // by `loadedNoteId` so a background attachments refetch (window refocus etc.)
  // never re-runs setContent and stomps an in-progress edit/undo history.
  const loadedNoteId = useRef<string | null>(null);
  useEffect(() => {
    if (!isMarkdown || !editor) return;
    if (loadedNoteId.current === note.id) return;
    if (attachmentsQ.isLoading) return;
    const attachments = attachmentsQ.data ?? [];
    const resolveAttachment = (attachmentId: string): string | null => {
      const att = attachments.find((a) => a.id === attachmentId);
      return att ? convertFileSrc(att.filePath) : null;
    };
    // emitUpdate:false — this is a load, not a user edit; without it `onUpdate`
    // fires and schedules a spurious autosave (which would also run `deriveTitle`
    // on a non-import note and clobber its title 600ms after simply opening it).
    editor.commands.setContent(markdownToDoc(note.content ?? "", resolveAttachment), { emitUpdate: false });
    loadedNoteId.current = note.id;
  }, [isMarkdown, editor, attachmentsQ.isLoading, attachmentsQ.data, note.id, note.content]);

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
    <div className="note-editor">
      {editor && <Toolbar editor={editor} />}
      <div
        style={{
          fontSize: 11.5,
          height: 15,
          marginBottom: 2,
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
