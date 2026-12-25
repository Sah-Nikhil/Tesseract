import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import type { CanvasObject } from "@tesseract/shared";
import { toast } from "sonner";
import * as api from "../lib/api";
import { contentHash } from "../lib/phoneEdits";
import { copyRescuesAgain, draftAgain, keepAsDraftOrClipboard, rescueToClipboard } from "../lib/keepTyping";
import { holdUnsaved, type UnsavedHold } from "../lib/unsaved";
import { registerCloseFlush } from "../lib/closeFlush";
import { EditorLock } from "../lib/editorLock";
import { registerOpenEditor } from "../lib/noteEditors";
import { noteWritesInFlight, settleNoteWritesFully, trackNoteWrite } from "../lib/noteWrites";
import { holdNoteWhile, isNoteHeld, restoreBusyNoteId } from "../lib/restoreBusy";
import { afterNoteWrite, failNoteWrite, isNewestNoteWrite, issueNoteWrite } from "../lib/noteHistory";
import { useQueryClient } from "@tanstack/react-query";
import { docToMarkdown } from "../lib/markdown";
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
          // v0.36 re-check 2 (R6): a markdown note's body isn't Tiptap JSON. Editing it
          // here read it as plain text and saved JSON back (and its refused-typing draft
          // was JSON labelled markdown), so it opens in the Notes editor instead (double-click).
          if (object.contentFormat === "markdown") return;
          e.stopPropagation();
          // Fix round 7 (review r6, P1-1): not while a version restore of this note runs —
          // the card would open on the text the restore is about to replace.
          if (restoreBusyNoteId() === object.id || isNoteHeld(object.id)) {
            toast.info("This note is being restored. Try again in a moment.");
            return;
          }
          setEditing(true);
        }}
      >
        {summary.title || summary.snippet ? (
          <>
            <div style={{ fontWeight: "var(--font-weight-medium)" }}>{summary.title}</div>
            {summary.snippet && (
              <div style={{ color: "var(--muted-foreground)", marginTop: "0.25rem" }}>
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

/** Lock owners (`EditorLock`): a close in progress, and a refused save (for good). */
const CLOSE_LOCK = Symbol("close");
const REFUSED_LOCK = Symbol("refused");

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
  const qc = useQueryClient();
  // Debounced autosave, same 600ms cadence as NoteEditor and DrawingEditor.
  const timer = useRef<number | undefined>(undefined);
  const latest = useRef<string | null>(null);
  // v0.36 review (P2-1, P3-3): the stored body this card's text was typed on. Each save
  // names it, so Rust refuses one written over a body the phone changed since.
  const base = useRef<string>(object.content ?? "");
  // Saves one after another, so each names the body the previous one stored.
  const queue = useRef<Promise<void>>(Promise.resolve());
  // Fix round 15: the newest queued snapshot's revision.
  const revision = useRef(0);
  // Fix round 16 (full pass B, P2-1): the newest queued snapshot itself — the card's whole text
  // at its last flush — kept apart from the editor, which may be gone when an older save is
  // refused.
  const newestQueued = useRef<string | null>(null);
  // v0.36 re-check (N6): set once a save was refused. The card closes at once and nothing
  // later (typing during the refusal, the unmount flush) saves or raises a second toast.
  const refused = useRef(false);
  const editorRef = useRef<Editor | null>(null);
  // Fix round 7: why the last save failed (not a refusal), so a restore that asks this card
  // to save first is refused instead of replacing typing that never reached the note.
  const saveFailed = useRef<string | null>(null);
  // Fix round 10: false once the card has closed (its last save may still fail after).
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);
  // Fix round 7 (review r6, P1-2): read-only while anyone holds a lock — a close, a restore,
  // or a refusal (never released) — each with its own token.
  const [lock] = useState(
    () =>
      new EditorLock((editable) => {
        const ed = editorRef.current;
        if (ed && !ed.isDestroyed) ed.setEditable(editable, false);
      }),
  );
  // For `useEditor`'s callbacks, which are captured once.
  const lockRef = useRef<EditorLock | null>(lock);

  const flush = () => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = undefined;
    const content = latest.current;
    latest.current = null;
    if (content == null) return;
    // Fix round 15 (review r14, P2-1): each queued snapshot gets a revision, so a failed older one
    // can tell that a newer one (the whole card's text again) was queued after it.
    const rev = ++revision.current;
    newestQueued.current = content;
    // Fix round 12 (review r11, P2-1): a readable copy is held until this save is safe, so a
    // quit that outlasts it still has the card's text to copy.
    const held = holdUnsaved(object.id, cardText(content), object.title ?? null);
    queue.current = queue.current.then(() => saveCard(content, held, rev));
    // Fix round 7 (review r6, P1-1): a restore of this note waits for it.
    void trackNoteWrite(object.id, queue.current);
  };

  const saveCard = async (content: string, held: UnsavedHold, rev: number) => {
    if (refused.current) {
      held.done(); // the refusal already kept everything typed (as unsaved typing)
      return;
    }
    // Fix round 21 (review r20, P3-3): numbered as it is sent (see the seeding below).
    const seq = issueNoteWrite(object.id);
    try {
      // Fix round 21 (review r20, P3-3): numbered as it is sent, and its answer seeds the caches
      // (if still the newest write of the note) before the queue settles — so the write hold on a
      // closed card releases only once a reopened card or Notes editor would read this text, not
      // whatever an invalidation refetch had (or failed to have) by then.
      const saved = await api.updateObject(object.id, { content }, contentHash(base.current));
      if (saved && isNewestNoteWrite(object.id, seq)) afterNoteWrite(qc, saved);
      base.current = saved?.content ?? content;
      saveFailed.current = null;
      held.done();
      onDirty?.();
    } catch (e) {
      failNoteWrite(object.id, seq); // fix round 22: a failed write doesn't count as newer
      if (!api.isNoteChangedElsewhere(e)) {
        // Fix round 15 (review r14, P2-1): a newer snapshot — queued after this one, or typed and
        // not yet sent — is the card's whole text again and supersedes this one. Re-arming this
        // older text would later be sent on the newer save's base and overwrite it. The newer
        // save's own outcome decides (it holds, re-arms or keeps its text the same way).
        if (rev !== revision.current || latest.current != null) {
          held.done();
          return;
        }
        saveFailed.current = String(e);
        // Fix round 10 (review r9, in scope: a failing disk write): a closed card holds the text
        // nowhere — keep it as unsaved typing in History, else on the clipboard. Fix round 12/13:
        // unless History takes it, the text stays held (failed) for a quit.
        if (!mountedRef.current) {
          await keepAsDraftOrClipboard(held, object.id, content, String(e));
          return;
        }
        latest.current = content;
        held.done(); // re-armed: the card's own `unsavedText` has it
        toast.error(`Couldn't save this card: ${String(e)}`);
        return;
      }
      // The phone changed this note while the card was open. Close the card first, with
      // everything typed so far (N6), then keep both texts in History and offer Keep mine.
      refused.current = true;
      const ed = editorRef.current;
      // Fix round 16 (full pass B, P2-1): with the editor gone, the newest text is what was typed
      // and not yet sent, else the newest queued snapshot — never just this refused one. The
      // queued saves behind it then let go of their holds (`refused`): this one hold carries it.
      const draft = ed && !ed.isDestroyed ? JSON.stringify(ed.getJSON()) : (latest.current ?? newestQueued.current ?? content);
      // Fix round 13 (review r12, P2-3): the hold had this queued save's text; the card held
      // newer typing. The hold carries the newest text from now until History has it.
      held.replace(cardText(draft));
      lock.acquire(REFUSED_LOCK);
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = undefined;
      latest.current = null;
      onDone();
      await phoneChangedCard(object.id, draft, held, onDirty);
    }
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
      // Fix round 11: going read-only (a close or restore lock) can blur the editor; that is
      // not the user leaving the card, and a quit's question needs the card (and its unsaved
      // text) still here. A restore closes it itself (`detach`).
      if (lockRef.current?.locked) return;
      onDone();
    },
  });

  useEffect(() => {
    editorRef.current = editor;
    if (editor && !editor.isDestroyed && lock.locked) editor.setEditable(false, false);
  }, [editor, lock]);

  // Fix round 7 (review r6, P1-1): a restore of this note locks the card, saves what it
  // holds (refused if that fails), then closes it; it reopens on the restored text.
  useEffect(
    () =>
      registerOpenEditor({
        noteId: object.id,
        lock,
        saveNow: async () => {
          flush();
          await queue.current;
          if (saveFailed.current) throw new Error(`a Canvas card of this note couldn't save: ${saveFailed.current}`);
        },
        detach: () => onDoneRef.current(),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // v0.36 fix round 4: a close (✕, tray Quit) waits for the card's last keystrokes too.
  useEffect(
    () =>
      registerCloseFlush(
        async () => {
          flush();
          await queue.current;
          // Fix round 11 (review r10, P2-1): a quit waits, or asks, while the card's text isn't
          // stored. (A refusal already kept it as unsaved typing in History.)
          if (saveFailed.current) throw new Error(`a Canvas card couldn't save: ${saveFailed.current}`);
        },
        {
          // Fix round 6 (review r5, P2-2): `closeFlush` locks and unlocks, also when this
          // flush hangs or fails. Fix round 7: with its own token, so a refusal or a restore
          // keeps the card read-only (review r6, P1-2).
          lock: () => lock.acquire(CLOSE_LOCK),
          unlock: () => lock.release(CLOSE_LOCK),
          unsavedText: () => {
            if (refused.current) return null;
            const ed = editorRef.current;
            const json = latest.current ?? (saveFailed.current && ed && !ed.isDestroyed ? JSON.stringify(ed.getJSON()) : null);
            return json ? { noteId: object.id, title: object.title ?? null, text: cardText(json) } : null;
          },
        },
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Flush on unmount too — navigating away mid-edit must not lose the last keystrokes.
  // Fix round 20 (review r19, P2): and keep the note closed ("Still saving this note…") until
  // what the card sent has settled, so no editor opens on a body it is about to replace.
  useEffect(() => {
    return () => {
      flush();
      if (noteWritesInFlight(object.id) > 0) holdNoteWhile(object.id, settleNoteWritesFully(object.id));
    };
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

/**
 * v0.36 review (P3-3): a Canvas text card's save was refused because the phone changed the
 * note while the card was open. The card has no room for the Notes editor's strip, so:
 * the phone's text goes into History, the card closes and shows it, and a toast holds the
 * card's typing behind "Keep mine" until it is closed.
 */
async function phoneChangedCard(id: string, typed: string, held: UnsavedHold, onDirty?: () => void): Promise<void> {
  try {
    await api.checkpointNoteVersion(id);
  } catch (e) {
    console.warn("[tesseract] phone-text checkpoint failed", e);
  }
  // Fix round 22 (review r21, P2-1; ADR-0055 Amendment 7): the body the card now shows — the one
  // Keep mine offers to replace. Unknown if the read fails (Keep mine then asks afresh).
  let offered: string | null = null;
  try {
    offered = (await api.getObject(id)).content ?? "";
  } catch {
    offered = null;
  }
  // ADR-0055 Amendment 4 (2026-11-19): the typing is kept as a draft version ("Unsaved
  // typing") BEFORE the toast shows, so closing or swiping the toast loses nothing.
  let where: CardTypingPlace = "history";
  try {
    await api.recordDraftVersion(id, typed);
    held.done();
  } catch (e) {
    // Re-check 2 (R5): History couldn't take it, so the clipboard does, with a lasting error.
    // Fix round 13: the text stays held (the clipboard isn't safe), for a quit to ask about.
    // Fix round 15 (review r14, P3-1): the toast says where the typing really is.
    where = (await rescueToClipboard(held, String(e), () => draftAgain(id, typed))) ? "clipboard" : "nowhere";
  }
  onDirty?.();
  cardConflictToast(id, typed, where, offered, onDirty);
}

type CardTypingPlace = "history" | "clipboard" | "nowhere";

/** The card's "Changed on your phone" toast, saying where the typing is. When neither History nor
 *  the clipboard took it (fix round 15), its button copies the typing again — and the toast comes
 *  back if that fails too; once copied, it offers Keep mine. The text also stays held, so a quit
 *  asks about it. (Sonner ignores a cancel button on a toast that can't be dismissed, so this is
 *  the toast's one action.) */
function cardConflictToast(
  id: string,
  typed: string,
  where: CardTypingPlace,
  offered: string | null,
  onDirty?: () => void,
  again = false,
): void {
  const said = again
    ? {
        history: "The note changed again since. Your typing is still in its history; Keep mine replaces the newer text.",
        clipboard: "The note changed again since. Your typing is on the clipboard; Keep mine replaces the newer text.",
        nowhere: "The note changed again since. Your typing couldn't be put in History or on the clipboard — copy it now.",
      }[where]
    : {
        history: "Changed on your phone. The card shows the phone's text; your typing is in the note's history.",
        clipboard: "Changed on your phone. The card shows the phone's text; your typing is on the clipboard.",
        nowhere:
          "Changed on your phone. The card shows the phone's text. Your typing couldn't be put in History or on the clipboard — copy it now (quitting asks about it too).",
      }[where];
  toast.warning(said, {
    id: `card-conflict-${id}`,
    duration: Infinity,
    // Closable only once the typing is safe somewhere (History or the clipboard), and a
    // swipe can't take it either when History failed.
    closeButton: where === "history",
    dismissible: where === "history",
    action:
      where === "nowhere"
        ? {
            label: "Copy typing",
            onClick: () =>
              void copyRescuesAgain().then((ok) => cardConflictToast(id, typed, ok ? "clipboard" : "nowhere", offered, onDirty)),
          }
        : { label: "Keep mine", onClick: () => void keepMineCard(id, typed, where, offered, onDirty) },
  });
}

/** A card's Tiptap JSON as readable text, for the clipboard. */
function cardText(json: string): string {
  try {
    return docToMarkdown(JSON.parse(json) as Parameters<typeof docToMarkdown>[0]);
  } catch {
    return json;
  }
}

/** "Keep mine" for a card: the phone's text stays in History, the card's typing is saved
 *  over it (its base is now the phone's body). */
async function keepMineCard(id: string, typed: string, where: CardTypingPlace, offered: string | null, onDirty?: () => void) {
  try {
    // Fix round 22 (review r21, P2-1; ADR-0055 Amendment 7): Keep mine replaces only the body the
    // toast offered. If the note changed since (the phone or another editor wrote, even if the
    // card's refresh hasn't shown it), write nothing — the typing is still kept — and offer the
    // newer body for a fresh decision.
    const stored = (await api.getObject(id)).content ?? "";
    if (offered === null || stored !== offered) {
      onDirty?.();
      cardConflictToast(id, typed, where, stored, onDirty, true);
      return;
    }
    await api.checkpointNoteVersion(id);
    await api.updateObject(id, { content: typed }, contentHash(offered));
    onDirty?.();
    toast.success("Saved your text. The phone's is in the note's history.");
  } catch (e) {
    toast.error(`Couldn't save your text: ${String(e)}`);
  }
}
