import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Table, TableRow, TableCell, TableHeader } from "@tiptap/extension-table";
import Image from "@tiptap/extension-image";
import Placeholder from "@tiptap/extension-placeholder";
import type { Attachment, ObjectPatch, TesseractObject } from "@tesseract/shared";
import { useQueryClient } from "@tanstack/react-query";
import { Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  checkpointNoteVersion,
  getObject,
  isNoteChangedElsewhere,
  reconcilePendingLinks,
  saveAttachment,
} from "../lib/api";
import { changedRange, showPhoneGlow } from "../lib/phoneGlow";
import { keepAsDraftOrClipboard, keepTypingOnLeave } from "../lib/keepTyping";
import { holdUnsaved } from "../lib/unsaved";
import { registerCloseFlush, type CloseMode } from "../lib/closeFlush";
import { rememberKeptOnHide } from "../lib/keptOnHide";
import { EditorLock } from "../lib/editorLock";
import { registerOpenEditor } from "../lib/noteEditors";
import { noteWritesInFlight, settleNoteWritesFully, trackNoteWrite } from "../lib/noteWrites";
import { useAttachments, useObjects, useUpdateObject } from "../lib/queries";
import { noteVersionsKey } from "../lib/noteHistory";
import { PhoneEditWatch, contentHash, resolvePhoneConflict } from "../lib/phoneEdits";
import { holdNoteWhile, restoreBusyNoteId, subscribeRestoreBusy } from "../lib/restoreBusy";
import { confirmAction } from "../lib/confirm";
import { deriveTitle, parseContent, wikilinkTargets, EMPTY_DOC } from "../lib/tiptap";
import { docToMarkdown, markdownToDoc } from "../lib/markdown";
import { Wikilink } from "../editor/wikilink";
import { LivePreview } from "../editor/livePreview";
import Toolbar from "./Toolbar";
import { SaveTracker, type NoteEditorControl } from "../lib/noteSave";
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

/** Lock owners (`EditorLock`): a close in progress, and the screen's `setLocked`. A restore
 *  brings its own token. */
const CLOSE_LOCK = Symbol("close");
const SCREEN_LOCK = Symbol("screen");
/** Fix round 11: "Load phone's version", from its confirmation until the text is in. */
const LOAD_LOCK = Symbol("load-phone");

/** Turns a markdown note's `tsr-att://id` references into displayable src's. */
function attachmentResolver(attachments: Attachment[] | undefined) {
  return (attachmentId: string): string | null => {
    const att = (attachments ?? []).find((a) => a.id === attachmentId);
    return att ? convertFileSrc(att.filePath) : null;
  };
}

/** The element that scrolls the note (the Notes screen's editor pane). */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY;
    if (o === "auto" || o === "scroll") return p;
  }
  return null;
}

export default function NoteEditor({
  note,
  onNavigateToObject,
  controlRef,
  onShowHistory,
}: {
  note: TesseractObject;
  onNavigateToObject?: (object: TesseractObject) => void;
  /** v0.36: the "Updated from your phone" toast's link opens that note's History panel
   *  (the note id: the user may have switched notes since, re-check 2 R7). */
  onShowHistory?: (noteId: string) => void;
  /** v0.35 review: lets the screen ask "is everything saved?" before a restore takes
   *  this editor away (`NoteEditorControl`). */
  controlRef?: MutableRefObject<NoteEditorControl | null>;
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
  // v0.35 review: which edits a successful save has covered, so `saveNow` can tell a
  // failed autosave (draft only on screen) from a saved note.
  const [tracker] = useState(() => new SaveTracker());
  // Fix round 7 (review r6, P1-2): read-only while anyone holds a lock — a close
  // (`closeFlush`), a restore (`noteRestore`) — each with its own token, so one ending
  // never gives the editor back while the other still needs it. Back to editable: re-arm
  // whatever is still unsaved. `false`: no update event (it would mark the editor dirty).
  const [lock] = useState(
    () =>
      new EditorLock((editable) => {
        const ed = editorRef.current;
        if (!ed || ed.isDestroyed) return;
        ed.setEditable(editable, false);
        if (editable && mountedRef.current && tracker.dirty && !pending.current) {
          pending.current = () => void saveRef.current(ed).catch(() => {});
        }
      }),
  );

  // v0.36: what this editor knows about its note's stored text, to tell a phone edit from
  // its own save echoing back (`lib/phoneEdits.ts`). Keyed by note id, like the editor.
  const watchRef = useRef<{ id: string; watch: PhoneEditWatch } | null>(null);
  if (watchRef.current?.id !== note.id) {
    watchRef.current = { id: note.id, watch: new PhoneEditWatch({ content: note.content, modifiedAt: note.modifiedAt }) };
  }
  const watch = watchRef.current.watch;
  // The phone's text the strip is offering. While it shows, autosave holds (`onUpdate`),
  // so nothing typed is saved over the phone's words before the user chooses.
  const [phoneBody, setPhoneBody] = useState<string | null>(null);
  const [answering, setAnswering] = useState(false);
  const conflictRef = useRef(false);
  // False from the unmount cleanup on (a refused flush can't raise a strip any more).
  const mountedRef = useRef(true);
  // For the leave path, which runs from a cleanup that must not re-subscribe per render.
  const noteIdRef = useRef(note.id);
  const isMarkdownRef = useRef(isMarkdown);
  // Fix round 13: the note's name, for labelling a rescued text on the clipboard.
  const noteLabelRef = useRef({ title: note.title, imported: note.source === "import" });
  useEffect(() => {
    noteIdRef.current = note.id;
    isMarkdownRef.current = isMarkdown;
    noteLabelRef.current = { title: note.title, imported: note.source === "import" };
  }, [note.id, isMarkdown, note.title, note.source]);
  const qc = useQueryClient();
  const qcRef = useRef(qc);
  useEffect(() => {
    qcRef.current = qc;
  }, [qc]);
  // Clears the "updated from your phone" glow early.
  const glowClear = useRef<(() => void) | null>(null);
  // Fix round 5 (review: a phone row ignored during a restore stayed ignored when the restore
  // failed before unmounting this editor): bumped when a restore starts or ends, so the
  // receive effect looks at the latest row again.
  const [restoreEpoch, setRestoreEpoch] = useState(0);
  useEffect(() => subscribeRestoreBusy(() => setRestoreEpoch((n) => n + 1)), []);

  // v0.36: the stored (phone's) text becomes a version in History — before either strip
  // button acts, when the strip appears, and after a clean reload.
  const checkpointPhone = useCallback(async () => {
    const recorded = await checkpointNoteVersion(note.id);
    if (recorded) void qc.invalidateQueries({ queryKey: noteVersionsKey(note.id) });
  }, [note.id, qc]);

  // v0.36: show "Changed on your phone" for the body the watch holds, hold autosave, and
  // keep the phone's words in History at once (leaving the note with the strip still up
  // saves the typing in the unmount flush; by then they must already be safe).
  const raiseStrip = useCallback(() => {
    conflictRef.current = true;
    window.clearTimeout(timer.current);
    setPhoneBody(watch.pendingPhoneBody);
    void checkpointPhone().catch((e) => console.warn("[tesseract] phone-text checkpoint failed", e));
  }, [watch, checkpointPhone]);

  // What a save writes for this editor's text: content in the note's format, and the title
  // derived from it unless the note is an import (D11). Shared by `save` and the leave path.
  const buildPatch = useCallback(
    (json: ReturnType<Editor["getJSON"]>): ObjectPatch => {
      const content = note.contentFormat === "markdown" ? docToMarkdown(json) : JSON.stringify(json);
      const patch: ObjectPatch = { content };
      if (note.source !== "import") patch.title = deriveTitle(json);
      return patch;
    },
    [note.contentFormat, note.source],
  );
  const buildPatchRef = useRef(buildPatch);
  useEffect(() => {
    buildPatchRef.current = buildPatch;
  }, [buildPatch]);
  // Fix round 19 (review r18, P2): not a yes/no "typing kept" flag but coverage — the newest edit
  // revision (`tracker.revision`) a keep has been sent for (still running, or done). Typing after
  // that revision is not covered: a leave, close, quit or refusal keeps it again (after the
  // earlier keep, `keepTypingOnLeave` chains them) and quit reports it as unsaved. A keep that
  // fails gives its coverage back. Before, one in-flight keep made every later leave and quit
  // skip, and typing done after it was lost (re-check 2, R3 is still met: a refused save whose
  // text is older than a keep's is covered and writes nothing).
  const keptThrough = useRef(-1);
  /** Is everything typed up to `rev` already covered by a keep? */
  const keptAt = (rev: number) => keptThrough.current >= rev;
  /** Claim coverage up to `rev` for a keep being sent now; returns how to give it back. */
  const claimKeep = (rev: number) => {
    const before = keptThrough.current;
    keptThrough.current = rev;
    keepOwner.current += 1;
    return (ok: boolean) => {
      if (!ok && keptThrough.current === rev) keptThrough.current = before;
    };
  };
  // Fix round 18 (review r17, P2): which keep owns this editor's typing. Every keep (close, leave,
  // an unmounted refusal) takes a new number; an async close keep that resumes after an await and
  // finds a newer owner, a keep already done, or its editor gone, writes nothing.
  const keepOwner = useRef(0);
  // Fix round 20 (review r19, P2): what a keep from this editor may replace — the body the strip
  // shows (the phone's) and the editor's base. Rust refuses the keep if the stored body is
  // neither (another editor saved, a second phone edit): the typing then becomes a draft.
  const keepExpectsRef = useRef<() => string[]>(() => []);
  keepExpectsRef.current = () => {
    const phone = watch.pendingPhoneBody;
    return phone === null ? [contentHash(watch.base)] : [contentHash(watch.base), contentHash(phone)];
  };
  // Fix round 17 (review r16, P2): the newest snapshot any save captured — the whole text at the
  // last save call — kept apart from the editor, which may be gone when an older save is refused.
  const newestSnapshot = useRef<{ patch: ObjectPatch; readable: string; rev: number } | null>(null);

  const save = useCallback(
    (editor: Editor): Promise<void> => {
      // Read now, not when the save gets its turn: the editor can be gone by then (a
      // save fired from the unmount cleanup).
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
      newestSnapshot.current = { patch, readable: docToMarkdown(json), rev: tracker.revision };
      // v0.36: its echo (the saved row seeded into the caches) is not a phone edit.
      watch.wrote(content);
      // Fix round 5 (review P1: an older queued save overwrote the typing a leave or close
      // kept): a save queued before the editor's whole text was kept another way is stale.
      const generation = tracker.currentGeneration;
      // Fix round 12 (review r11, P2-2): this text is held for a quit until it is safe — saved,
      // kept another way, or still on screen in this editor.
      const held = holdUnsaved(note.id, docToMarkdown(json), patch.title ?? noteLabelRef.current.title ?? null);
      // Fix round 7 (review r6, P1-1): tracked from now — queued or sent — so a restore waits
      // for it, also when this editor is being unmounted.
      return trackNoteWrite(note.id, tracker.run(async () => {
        if (generation !== tracker.currentGeneration) {
          held.done(); // a newer copy was kept (and is held itself)
          watch.settled(content, null);
          throw new Error("superseded: a newer copy of this text was kept");
        }
        try {
          // v0.36 review (P2-1): name the stored body this text was typed on, read when the
          // save gets its turn (after any earlier save moved it). Rust refuses the save if
          // the phone changed the body since.
          const base = contentHash(watch.base);
          const saved = await updateObject.mutateAsync({ id: note.id, patch, base });
          watch.settled(content, saved ? { content: saved.content, modifiedAt: saved.modifiedAt } : null);
        } catch (e) {
          watch.settled(content, null);
          if (isNoteChangedElsewhere(e)) {
            // The phone's text is stored and nothing of ours was written: offer the strip.
            // (The strip, or the leave-time keep below — itself held — has the text now.)
            held.done();
            setSaveState("idle");
            if (!mountedRef.current) {
              // The editor is gone (the note was left, the unmount flush): there is no strip
              // to ask with. ADR-0055 Amendment 5a: the typing wins — the phone's text is
              // checkpointed, then the typing is saved over it (and if that fails, a draft
              // version or the clipboard). Unless the leave path already kept a newer copy
              // (R3). Decided before any read: a failed read must not lose it (fix round 5).
              // Fix round 17 (review r16, P2): keep the NEWEST snapshot (a save queued behind this
              // one holds newer text), and drop the queued saves first, so none of them runs on
              // the old base or the kept body afterwards.
              // Fix round 19: unless a keep already covers that snapshot's revision.
              const newest = newestSnapshot.current ?? { patch, readable: docToMarkdown(json), rev: tracker.revision };
              if (!keptAt(newest.rev)) {
                const giveBack = claimKeep(newest.rev);
                tracker.invalidateQueued();
                // Fix round 21 (review r20, P2-1; ADR-0055 Amendment 7): the keep may replace only a
                // body this editor showed or authorised — its base, the phone body its strip offered,
                // an earlier keep it follows — never one read now that the user never saw. The body
                // that refused this save is such an unseen one unless it is among those, so the keep
                // is normally refused and the typing kept as unsaved typing in History.
                void keepTypingOnLeave(qc, note.id, newest.patch, newest.readable, {
                  expected: keepExpectsRef.current(),
                }).then((r) => giveBack(r.ok));
              }
              throw e;
            }
            try {
              const stored = await getObject(note.id);
              watch.refused({ content: stored.content, modifiedAt: stored.modifiedAt });
              raiseStrip();
            } catch (readErr) {
              setSaveState("error");
              setSaveErr(String(readErr));
              // The typing is still unsaved: keep a save held for the next leave or close.
              pending.current = () => void saveRef.current(editor).catch(() => {});
            }
            throw e;
          }
          setSaveState("error");
          setSaveErr(String(e));
          // Fix round 10 (review r9, in scope: a failing disk write): the editor is gone (left,
          // or taken away by a restore), so nothing on screen holds this text any more. Keep it
          // as unsaved typing in History, else on the clipboard.
          // Fix round 11: tracked, so a quit (and a restore) waits for the draft to be stored.
          // Fix round 12/13: unless History takes it, the text stays held (failed), and the
          // clipboard gets it together with every other such text.
          if (!mountedRef.current) {
            void trackNoteWrite(note.id, keepAsDraftOrClipboard(held, note.id, content, String(e)));
          } else held.done(); // still on screen, unsaved: the editor's own `unsavedText`
          throw e;
        }
        held.done();
        setSaveState("saved");
        setSaveErr(null);
        // D2: reconcile wikilink edges alongside the existing autosave, no new
        // save path. Best-effort — a failure here shouldn't flip save state to
        // "error" for what is, from the user's view, a successful content save.
        // R5-5: against the body just saved; "stale" (a newer write landed) changes nothing,
        // and that newer write's own save or restore reconciles its links.
        void reconcilePendingLinks(note.id, wikilinkTargets(json), content, note.contentFormat ?? "tiptap")
          .then((result) => {
            // Other open inspectors can show the note as a backlink too.
            if (result === "applied") void qc.invalidateQueries({ queryKey: ["relationships"] });
          })
          .catch(() => {});
      }));
    },
    [note.id, note.contentFormat, note.source, updateObject, tracker, watch, raiseStrip, qc],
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
        // v0.34: Obsidian-style markers on the active line, heading levels from the
        // keyboard, `a. ` lists, `| a | b |` tables, select-before-delete for images.
        LivePreview,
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
        tracker.edited();
        window.clearTimeout(timer.current);
        // The failure is shown by `save` and kept as "unsaved" by the tracker.
        pending.current = () => void save(editor).catch(() => {});
        // v0.36: held while "Changed on your phone" asks; the answer releases it.
        if (conflictRef.current) return;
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
    // A lock taken before the editor existed (a restore that began as it mounted).
    if (editor && !editor.isDestroyed && lock.locked) editor.setEditable(false, false);
  }, [editor, lock]);

  // v0.35 review: the screen's handle. `saveNow` runs the pending autosave at once and
  // resolves only when every edit is saved — retrying a failed one — and rejects with
  // the editor (and its draft) still here.
  //
  // One handle per mounted editor (v0.35 re-check R2): the screen holds on to the handle
  // it started a restore with and compares it later, so it must not be replaced on every
  // render. `save` changes identity each render (it closes over the mutation), so the
  // handle reads it through a ref.
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  }, [save]);
  useEffect(() => {
    if (!controlRef) return;
    const handle: NoteEditorControl = {
      noteId: note.id,
      saveNow: async () => {
        window.clearTimeout(timer.current);
        pending.current = null;
        const ed = editorRef.current;
        if (!ed) return;
        await tracker.confirm(() => saveRef.current(ed));
      },
      // `false`: no update event. Tiptap emits one by default, and the update handler
      // would mark an untouched editor dirty, so `saveNow` saved its (possibly older)
      // text over a phone edit that had no version yet (v0.35 re-check R1).
      setLocked: (locked) => (locked ? lock.acquire(SCREEN_LOCK) : lock.release(SCREEN_LOCK)),
    };
    controlRef.current = handle;
    return () => {
      // Only our own: never clear the handle of an editor mounted after this one.
      if (controlRef.current === handle) controlRef.current = null;
    };
  }, [controlRef, tracker, note.id, lock]);

  // Fix round 7 (review r6, P1-1): a restore of this note — from History or the hide toast —
  // locks, saves and takes away every open editor of it (`lib/noteRestore.ts`).
  useEffect(
    () =>
      registerOpenEditor({
        noteId: note.id,
        lock,
        saveNow: async () => {
          window.clearTimeout(timer.current);
          pending.current = null;
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return;
          await tracker.confirm(() => saveRef.current(ed));
        },
      }),
    [note.id, lock, tracker],
  );

  // v0.13 §5: markdown-format load — waits for this note's attachments, then
  // swaps the editor's placeholder-empty content for the real parsed doc. Gated
  // by `loadedNoteId` so a background attachments refetch (window refocus etc.)
  // never re-runs setContent and stomps an in-progress edit/undo history.
  const loadedNoteId = useRef<string | null>(null);
  useEffect(() => {
    if (!isMarkdown || !editor) return;
    if (loadedNoteId.current === note.id) return;
    if (attachmentsQ.isLoading) return;
    // emitUpdate:false — this is a load, not a user edit; without it `onUpdate`
    // fires and schedules a spurious autosave (which would also run `deriveTitle`
    // on a non-import note and clobber its title 600ms after simply opening it).
    editor.commands.setContent(markdownToDoc(note.content ?? "", attachmentResolver(attachmentsQ.data)), {
      emitUpdate: false,
    });
    // v0.36: what was loaded is this editor's own text, not news from the phone.
    watch.loaded({ content: note.content, modifiedAt: note.modifiedAt });
    loadedNoteId.current = note.id;
  }, [isMarkdown, editor, attachmentsQ.isLoading, attachmentsQ.data, note.id, note.content, note.modifiedAt, watch]);

  // v0.36: put stored text into the editor in place: no update event (so no save), the
  // scroll position kept, and the cursor kept where that spot still exists.
  const attachmentsData = attachmentsQ.data;
  const loadInPlace = useCallback(
    (ed: Editor, body: string) => {
      const doc = isMarkdown ? markdownToDoc(body, attachmentResolver(attachmentsData)) : parseContent(body);
      const scroller = scrollParent(ed.view.dom);
      const top = scroller?.scrollTop ?? 0;
      const { from, to } = ed.state.selection;
      // v0.36 review (P2-2): not an undo step. Otherwise Ctrl+Z after a reload put the
      // pre-phone document back and autosaved it over the phone's text.
      ed.chain()
        .command(({ tr }) => {
          tr.setMeta("addToHistory", false);
          return true;
        })
        .setContent(doc, { emitUpdate: false })
        .run();
      const size = ed.state.doc.content.size;
      try {
        ed.commands.setTextSelection({ from: Math.min(from, size), to: Math.min(to, size) });
      } catch {
        // A position inside a node that no longer exists; the default selection stays.
      }
      if (scroller) scroller.scrollTop = top;
    },
    [isMarkdown, attachmentsData],
  );

  // v0.36: the note's stored text changed underneath the editor (`objects-changed` made
  // the Notes list refetch). Own save echoes are ignored; someone else's text reloads in
  // place when nothing here is unsaved, and otherwise raises the strip. Nothing happens
  // while a version restore runs: it remounts this editor itself.
  useEffect(() => {
    if (!editor) return;
    if (isMarkdown && loadedNoteId.current !== note.id) return; // the first load is above
    const json = editor.getJSON();
    const current = isMarkdown ? docToMarkdown(json) : JSON.stringify(json);
    const decision = watch.receive(
      { content: note.content, modifiedAt: note.modifiedAt },
      { dirty: tracker.dirty, restoreBusy: restoreBusyNoteId() !== null, current },
    );
    if (decision === "reload") {
      const before = editor.state.doc;
      loadInPlace(editor, note.content ?? "");
      // v0.36 review (P2-2): the phone's text is in History on this path too.
      void checkpointPhone().catch((e) => console.warn("[tesseract] phone-text checkpoint failed", e));
      // Plan decision 2026-11-19: say so, briefly, and let the changed text glow.
      const range = changedRange(before, editor.state.doc);
      glowClear.current?.();
      const clearGlow = range
        ? showPhoneGlow(editor.view, range, window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false)
        : null;
      if (clearGlow) {
        // Re-check 2 (R8): any change to the text — a key, a Toolbar button — ends it too.
        // Round 23 device run: a Toolbar mark button with only a caret (Bold) changes the
        // stored marks, not the text, so `update` never fired and the glow stayed; a
        // transaction that sets stored marks ends it as well.
        const onChange = ({ transaction }: { transaction: { docChanged: boolean; storedMarksSet: boolean } }) => {
          if (transaction.docChanged || transaction.storedMarksSet) glowClear.current?.();
        };
        editor.on("transaction", onChange);
        glowClear.current = () => {
          editor.off("transaction", onChange);
          clearGlow();
          glowClear.current = null;
        };
      } else {
        glowClear.current = null;
      }
      toast("Updated from your phone", {
        id: `phone-update-${note.id}`,
        duration: 8000,
        action: onShowHistory ? { label: "Show history", onClick: () => onShowHistory(note.id) } : undefined,
      });
    } else if (decision === "conflict") {
      raiseStrip();
    } else if (decision === "clear") {
      // v0.36 re-check (N2): the phone's body is back to this text's base: nothing to choose.
      conflictRef.current = false;
      setPhoneBody(null);
      // Re-check 2 (R2): the held save may have been spent on the refused autosave; with
      // unsaved typing, arm a fresh one either way.
      if (tracker.dirty && !pending.current) pending.current = () => void saveRef.current(editor).catch(() => {});
      if (pending.current) {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          pending.current?.();
          pending.current = null;
        }, 600);
      }
    }
    // `restoreEpoch`: re-look when a restore ends (see its declaration).
  }, [editor, isMarkdown, note.id, note.content, note.modifiedAt, watch, tracker, loadInPlace, checkpointPhone, raiseStrip, onShowHistory, restoreEpoch]);

  const answerPhone = useCallback(
    async (choice: "load" | "keep") => {
      const ed = editorRef.current;
      if (!ed || answering) return;
      setAnswering(true);
      const release = () => {
        conflictRef.current = false;
        setPhoneBody(null);
      };
      const storedRow = async () => {
        const row = await getObject(note.id);
        return { content: row.content, modifiedAt: row.modifiedAt };
      };
      try {
        // Fix round 5 (review P1: Keep mine overwrote an unseen second phone edit): read the
        // stored row before anything else. If it isn't the text the strip offered, the phone
        // wrote again: offer that instead, write nothing. Otherwise it is this save's base,
        // so a phone edit landing after this read refuses the save and reopens the strip.
        let offered: { content: string | null; modifiedAt: number } | null = null;
        if (choice === "keep") {
          offered = await storedRow();
          if ((offered.content ?? "") !== (watch.pendingPhoneBody ?? "")) {
            watch.refused(offered);
            raiseStrip();
            return;
          }
        }
        await resolvePhoneConflict(choice, {
          // Fix round 11 (review r10, P2-2): from the confirmation until the phone's text is
          // in, the editor is read-only (its own lock token), so nothing typed while the
          // checkpoint or an earlier save is slow can be replaced and marked clean unseen.
          confirmLoad: async () => {
            const ok = await confirmAction({
              title: "Replace your unsaved text with the phone's version?",
              description: "What you typed here since the last save is discarded.",
              okLabel: "Load phone's version",
              danger: true,
            });
            if (ok) lock.acquire(LOAD_LOCK);
            return ok;
          },
          checkpoint: checkpointPhone,
          loadPhone: async () => {
            const body = watch.pendingPhoneBody ?? "";
            window.clearTimeout(timer.current);
            pending.current = null;
            await tracker.settle();
            loadInPlace(ed, body);
            tracker.markClean();
            const stored = await storedRow();
            watch.loadedPhone(stored.content === body ? stored : null);
            release();
            // v0.36 review (P1-2 knock-on): read what is stored now rather than trusting
            // timestamps. If it isn't the phone's text (a desktop save already in flight
            // landed after it), write the phone's text again; a newer phone body refuses
            // this save and raises the strip again.
            if ((stored.content ?? "") !== body) await save(ed).catch(() => {});
          },
          keepMine: async () => {
            // "Your next save wins": the phone's body becomes this text's base (it stays
            // in History), and the held autosave runs now.
            watch.keptMine(offered ?? (await storedRow()));
            release();
            window.clearTimeout(timer.current);
            pending.current = null;
            if (tracker.dirty) void save(ed).catch(() => {});
          },
        });
      } catch (e) {
        toast.error(`Couldn't keep the phone's text in the note's history: ${String(e)}. Nothing changed.`);
      } finally {
        lock.release(LOAD_LOCK); // a cancel never took it; an error or the end gives it back
        setAnswering(false);
      }
    },
    [answering, watch, checkpointPhone, tracker, loadInPlace, save, note.id, raiseStrip, lock],
  );

  // v0.36 fix round 4 (device run, bugs 2 and 3): Rust holds every close — ✕, ✕ to the
  // tray, tray Quit — until this has run (`lib/closeFlush.ts`, `close.rs`). It saves what is
  // unsaved and waits for Rust's answer; with the strip up it keeps the typing over the
  // phone's change (ADR-0055 Amendment 5a; for a hide, Amendment 6), also when the save it
  // tries is refused. Fix round 5: the editor is read-only while the close is held (typing
  // during it was lost), and editable again after a hide; a keep that fails changes nothing
  // on screen (the strip stays, the typing stays unsaved); only the kept snapshot is marked
  // saved; a second run while one is kept does nothing.
  const keepForClose = useCallback(
    (ed: Editor, mode: CloseMode): Promise<boolean> => {
      if (keptAt(tracker.revision)) return Promise.resolve(true);
      const noteId = noteIdRef.current;
      // Fix round 18 (review r17, P2): this keep's ownership, checked after every await.
      const owner = ++keepOwner.current;
      // Still ours to write: no newer keep took over, and the editor whose text we'd read is still
      // here (a destroyed Tiptap editor still answers `getJSON()`). Fix round 19: coverage is
      // checked separately, against the revision we'd keep.
      const stillOwner = () => keepOwner.current === owner && mountedRef.current && !ed.isDestroyed;
      const run = async (): Promise<boolean> => {
        // Queued saves carry older text; drop them, and let the one already sent land first.
        tracker.invalidateQueued();
        await tracker.settle();
        // A hide that gave up waiting (its flush outlived the budget) resumes here much later:
        // the window may have been shown, the note left (that leave kept the newer typing) and
        // reopened. Writing this old editor's text now would replace newer text.
        if (!stillOwner()) return true;
        // The editor is locked while a close runs: this revision is what we read now.
        const rev = tracker.revision;
        if (keptAt(rev)) return true; // a keep covering this text was sent meanwhile
        const giveBack = claimKeep(rev);
        const json = ed.getJSON();
        const result = await keepTypingOnLeave(qcRef.current, noteId, buildPatchRef.current(json), docToMarkdown(json), {
          quiet: mode === "hide",
          expected: keepExpectsRef.current(),
        });
        giveBack(result.ok);
        // Review r6 (P2-4): the typing replaced the phone's text whether or not this editor is
        // still here (Open, then another note, before the keep returned): the toast is owed.
        // Fix round 6 (review r5, P2-5): the version Rust recorded for the text it replaced,
        // not the body the strip showed (a second phone edit may have landed since).
        if (result.ok && mode === "hide" && result.phoneVersionId) {
          rememberKeptOnHide({ noteId, versionId: result.phoneVersionId });
        }
        if (!mountedRef.current) return result.ok;
        if (!result.ok) return false;
        watch.keptMine({ content: result.row.content, modifiedAt: result.row.modifiedAt });
        conflictRef.current = false;
        setPhoneBody(null);
        tracker.markSavedThrough(rev);
        return true;
      };
      // Fix round 18: the whole keep — its wait included — is a tracked write, so a restore and a
      // quit wait for it, not only for the command it sends.
      return trackNoteWrite(noteId, run());
    },
    [tracker, watch],
  );
  const keepForCloseRef = useRef(keepForClose);
  useEffect(() => {
    keepForCloseRef.current = keepForClose;
  }, [keepForClose]);

  useEffect(
    () =>
      registerCloseFlush(
        async (mode) => {
          const ed = editorRef.current;
          if (!ed || ed.isDestroyed) return;
          window.clearTimeout(timer.current);
          pending.current = null;
          // Fix round 11 (review r10, P2-1): this rejects whenever the text isn't stored as the
          // note, so a quit waits, or asks, instead of exiting over it. (A hide ignores it.)
          const kept = async () => {
            if (!(await keepForCloseRef.current(ed, mode))) throw new Error("couldn't save your typing over the phone's change");
          };
          if (conflictRef.current && tracker.dirty) return await kept();
          if (!tracker.dirty) return await tracker.settle();
          try {
            await tracker.confirm(() => saveRef.current(ed));
          } catch (e) {
            // Refused because the phone changed the note (the strip is up now): keep the typing.
            if (conflictRef.current && tracker.dirty) return await kept();
            throw e;
          }
        },
        {
          // Fix round 6 (review r5, P2-2): `closeFlush` decides when the close lock comes off —
          // after a hide (even if this flush hangs or fails), a few seconds after a close/quit
          // that didn't happen, or at once after a failed restart. Fix round 7: its own token,
          // so it never releases a restore's lock (review r6, P1-2).
          lock: () => lock.acquire(CLOSE_LOCK),
          unlock: () => lock.release(CLOSE_LOCK),
          // "Copy text and quit": what isn't stored yet, as readable text.
          unsavedText: () => {
            const ed = editorRef.current;
            // Fix round 19: typing after the last keep's revision is unsaved, even while it runs.
            if (!ed || ed.isDestroyed || !tracker.dirty || keptAt(tracker.revision)) return null;
            const json = ed.getJSON();
            const { title, imported } = noteLabelRef.current;
            return { noteId: noteIdRef.current, title: imported ? title : deriveTitle(json) || title, text: docToMarkdown(json) };
          },
        },
      ),
    [tracker, lock],
  );

  // Flush pending save on note switch (unmount), window blur, and app quit (D3).
  useEffect(() => {
    // v0.36: not while the strip asks — switching apps is not an answer to it.
    const onBlur = () => {
      if (!conflictRef.current) flush();
    };
    // Leaving the note: another note, Back, an unmount, or the page unloading.
    // - The strip is up with unsaved typing (re-check N1; ADR-0055 Amendment 5a): the typing
    //   wins. One synchronous IPC (`keep_desktop_typing`) checkpoints the phone's text and
    //   writes the typing over it; a held save would only be refused.
    // - Unsaved typing but no held save (it was spent on an autosave that failed, re-check 2
    //   R2): save it now. Its hash is synchronous, so the IPC still leaves in this task.
    // - Otherwise the held save, if any (`flush`), as before v0.36.
    const leave = () => {
      const ed = editorRef.current;
      // A close just kept this text (review r4, P3-1): no second keep, no second version. Fix
      // round 19: only if that keep covers everything typed — typing after it is kept again.
      if (keptAt(tracker.revision)) return;
      if (ed && tracker.dirty && conflictRef.current) {
        window.clearTimeout(timer.current);
        pending.current = null;
        // Queued saves carry older text than this; they must not land after it (fix round 5).
        tracker.invalidateQueued();
        // Fix round 18: a close keep still waiting is no longer the owner (`claimKeep`).
        const giveBack = claimKeep(tracker.revision);
        const json = ed.getJSON();
        void keepTypingOnLeave(qcRef.current, noteIdRef.current, buildPatchRef.current(json), docToMarkdown(json), {
          expected: keepExpectsRef.current(),
        }).then((r) => giveBack(r.ok));
        holdWhileWriting();
        return;
      }
      if (ed && tracker.dirty && !pending.current) {
        void saveRef.current(ed).catch(() => {});
        holdWhileWriting();
        return;
      }
      flush();
      holdWhileWriting();
    };
    // Fix round 20 (review r19, P2): the note stays closed ("Still saving this note…") while
    // anything this editor sent is still running — a save, a keep — so no editor opens on a body
    // one of them is about to replace. Only when the editor is really going away.
    const holdWhileWriting = () => {
      if (mountedRef.current) return;
      const id = noteIdRef.current;
      if (noteWritesInFlight(id) > 0) holdNoteWhile(id, settleNoteWritesFully(id));
    };
    const onBeforeUnload = () => leave();
    window.addEventListener("blur", onBlur);
    window.addEventListener("beforeunload", onBeforeUnload);
    mountedRef.current = true;
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("beforeunload", onBeforeUnload);
      mountedRef.current = false;
      glowClear.current?.();
      leave();
    };
  }, [flush, tracker]);

  return (
    <div className="note-editor">
      {editor && <Toolbar editor={editor} />}
      {phoneBody !== null && (
        <div
          role="status"
          aria-label="Changed on your phone"
          className="mt-2 flex flex-wrap items-center gap-2 rounded-md border bg-card px-3 py-1.5 text-base"
        >
          <Smartphone size={14} className="shrink-0 text-muted-foreground" />
          <span className="mr-auto">Changed on your phone</span>
          <Button variant="outline" size="sm" disabled={answering} onClick={() => void answerPhone("load")}>
            Load phone's version
          </Button>
          <Button variant="ghost" size="sm" disabled={answering} onClick={() => void answerPhone("keep")}>
            Keep mine
          </Button>
        </div>
      )}
      <div
        style={{
          fontSize: "var(--text-sm)",
          lineHeight: "var(--text-sm--line-height)",
          height: 18,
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
