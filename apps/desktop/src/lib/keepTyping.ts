// v0.36: what happens to desktop typing that a save couldn't write because the phone
// changed the note (`note-changed-elsewhere`), when there's no strip left to ask with.
//
// - The Notes editor being left (another note, Back, an unmount, the page unloading) with
//   "Changed on your phone" still up: ADR-0055 Amendment 5a — the latest edit wins, which is
//   the typing. One Rust call (`keep_desktop_typing`) checkpoints the phone's text as a
//   version and writes the typing over it. It is invoked synchronously, before any await, so
//   the IPC leaves even from a `beforeunload` handler (re-check 2, R1).
// - The Canvas text card keeps Amendment 4: the phone's text stays, the card's typing becomes
//   a draft version ("Unsaved typing"), recorded by the card itself.
//
// Either way, if Rust can't take the typing, it goes to the clipboard and an error toast
// stays up until it is closed, so it is never lost without a word.

import type { ObjectPatch, TesseractObject } from "@tesseract/shared";
import type { QueryClient } from "@tanstack/react-query";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { toast } from "sonner";
import { getObject, isNoteChangedElsewhere, keepDesktopTyping, recordDraftVersion } from "./api";
import { afterNoteWrite, failNoteWrite, isNewestNoteWrite, issueNoteWrite } from "./noteHistory";
import { contentHash } from "./phoneEdits";
import { trackNoteWrite } from "./noteWrites";
import { clipboardClaim, holdUnsaved, writeRescue, type UnsavedHold } from "./unsaved";
import { invalidateObjectViews } from "./queries";
import { requestLinkDrain } from "./linkDrain";

/**
 * The typing History couldn't take: to the clipboard, with an error toast that stays until
 * closed. Fix round 13 (review r12, P2-4): the clipboard isn't a safe place (the next copy
 * replaces it), so the text stays held as failed (a quit still asks about it, and Try again
 * tries History again), and the clipboard gets every such text at once, each under its note's
 * name — a second rescue never overwrites the first. Fix round 14 (review r13, P2-1): the write
 * waits its turn behind every other rescue write (`writeRescue`), computes its text then, and the
 * toast claims only what that write put there. Resolves whether the clipboard took it.
 */
export async function rescueToClipboard(hold: UnsavedHold, why: string, retry: () => Promise<boolean>): Promise<boolean> {
  hold.fail(why, retry);
  const res = await writeRescue("detached", (text) => writeText(text));
  if (res.ok) {
    toast.error(`Couldn't keep your typing (${why}). ${clipboardClaim(res.items)}`, { duration: Infinity });
    return true;
  }
  toast.error(`Couldn't keep your typing: ${why}`, { duration: Infinity });
  return false;
}

/** Fix round 15 (review r14, P3-1): "Copy typing" — every text nothing could keep, to the
 *  clipboard again (through the same coordinator). Resolves whether the clipboard took it. */
export async function copyRescuesAgain(): Promise<boolean> {
  const res = await writeRescue("detached", (text) => writeText(text));
  return res.ok && res.items.length > 0;
}

/**
 * Put the typing into every cache that shows the note, now — before Rust has answered.
 * Fix round 4 (device run, bug 1): the caches still held the phone's text after the
 * leave-time save, so reopening the note mounted an editor from them, showing the phone's
 * text over the typing that was stored, and the next keystroke would have saved it back.
 */
function seedTyping(qc: QueryClient, noteId: string, patch: ObjectPatch): number {
  const seq = issueNoteWrite(noteId);
  const merge = (o: TesseractObject): TesseractObject => ({
    ...o,
    ...(patch.content !== undefined ? { content: patch.content } : {}),
    ...(patch.title !== undefined ? { title: patch.title } : {}),
  });
  void qc.cancelQueries({ queryKey: ["objects"] });
  void qc.cancelQueries({ queryKey: ["object", noteId] });
  qc.setQueryData<TesseractObject>(["object", noteId], (old) => (old ? merge(old) : old));
  qc.setQueriesData<TesseractObject[]>({ queryKey: ["objects"] }, (list) =>
    list?.some((o) => o.id === noteId) ? list.map((o) => (o.id === noteId ? merge(o) : o)) : list,
  );
  return seq;
}

/** What a keep did: `ok` with the stored row, or not saved (and where the text went). */
export type KeepResult = { ok: true; row: TesseractObject; phoneVersionId: string | null } | { ok: false };

/**
 * Amendment 5a for a Notes editor that is going away. The IPC is sent before this returns
 * (nothing is awaited first), so it reaches Rust even from a dying page. The caches show the
 * typing at once and the saved row once Rust answers (fix round 4, bug 1). The promise
 * resolves when Rust has answered (the close path waits on it), never rejects, and says
 * whether the typing was saved (fix round 5: a failure used to look like a success, and the
 * close-to-tray path then marked the editor clean). When Rust refuses, the typing is kept
 * as a draft version ("Unsaved typing"); if that fails too, it goes to the clipboard; every
 * failure leaves an error toast that stays until closed.
 */
/** Fix round 19 (review r18, P2): the keep command still running for each note, and the body it
 *  writes (fix round 20: the keep chained after it may replace exactly that body). */
const keepsInFlight = new Map<string, { settled: Promise<void>; content: string | undefined }>();

export function keepTypingOnLeave(
  qc: QueryClient,
  noteId: string,
  patch: ObjectPatch,
  readable: string,
  opts: {
    quiet?: boolean;
    /** Fix round 20 (review r19, P2): hashes of the bodies this keep may replace — the body the
     *  strip showed, the editor's base. Rust refuses the keep otherwise, and the typing becomes a
     *  draft version. Omitted: unconditional (no caller in the app any more). */
    expected?: string[];
  } = {},
): Promise<KeepResult> {
  // Invoked before anything is awaited: this line is what reaches Rust from a dying page.
  // Fix round 19 (review r18, P2): keeps of one note run one after another — a newer keep (newer
  // typing, taken after an earlier keep of this note was sent and is still running) is sent only
  // once the earlier one has answered, so it lands last and its text wins. With none running
  // (the usual case, and a dying page) it is sent at once, as before.
  const before = keepsInFlight.get(noteId);
  // Fix round 20: a keep that follows an earlier keep of this note may replace that keep's body.
  const expected =
    opts.expected && before?.content !== undefined ? [...opts.expected, contentHash(before.content)] : opts.expected;
  const sent = before
    ? before.settled.then(() => keepDesktopTyping(noteId, patch, expected))
    : keepDesktopTyping(noteId, patch, expected);
  const settled = sent.then(
    () => undefined,
    () => undefined,
  );
  keepsInFlight.set(noteId, { settled, content: patch.content ?? undefined });
  void settled.then(() => {
    if (keepsInFlight.get(noteId)?.settled === settled) keepsInFlight.delete(noteId);
  });
  const seq = seedTyping(qc, noteId, patch);
  // Fix round 12 (review r11, P2-2): held until it is stored, or its fallback worked.
  const held = holdUnsaved(noteId, readable, patch.title ?? qc.getQueryData<TesseractObject>(["object", noteId])?.title ?? null);
  // Fix round 11: the whole keep, its draft fallback included, is tracked, so a quit waits for it.
  return trackNoteWrite(noteId, sent.then(
    (kept): KeepResult => {
      const row = kept.object;
      // Fix round 20: only the newest write of the note seeds the caches.
      if (isNewestNoteWrite(noteId, seq)) afterNoteWrite(qc, row);
      invalidateObjectViews(qc);
      void requestLinkDrain();
      if (!opts.quiet) {
        toast("Saved your typing over the phone's change", {
          id: `phone-kept-${noteId}`,
          description: "The phone's text is in the note's history.",
        });
      }
      held.done();
      return { ok: true, row, phoneVersionId: kept.phoneVersionId };
    },
    async (e: unknown): Promise<KeepResult> => {
      // Fix round 20 (review r19, P2): refused because the note changed since the keep was decided
      // (another editor saved, a second phone edit): that text stays the note. The caches drop the
      // typing seeded above for the stored row; the typing goes to History as unsaved typing.
      failNoteWrite(noteId, seq); // fix round 22: nothing of it was stored
      const changed = isNoteChangedElsewhere(e);
      if (changed && isNewestNoteWrite(noteId, seq)) {
        try {
          const stored = await getObject(noteId);
          // Fix round 21 (review r20, P3-1): checked again after the read — a newer write may have
          // been sent (and seeded) while it was slow.
          if (isNewestNoteWrite(noteId, seq)) afterNoteWrite(qc, stored);
        } catch {
          // The views refetch below.
        }
      }
      invalidateObjectViews(qc);
      await keepAsDraftOrClipboard(held, noteId, patch.content ?? "", changed ? "the note changed again meanwhile" : String(e));
      return { ok: false };
    },
  ));
}

/**
 * Fix round 5: typing Rust couldn't save as the note. First as a draft version ("Unsaved
 * typing", ADR-0055 Amendment 4), then the clipboard; an error toast stays until closed. Fix
 * round 12/13: the hold lets go only once History has it; otherwise it stays, failed, with a
 * History retry. Resolves whether History took it.
 */
export async function keepAsDraftOrClipboard(hold: UnsavedHold, noteId: string, content: string, why: string): Promise<boolean> {
  try {
    await recordDraftVersion(noteId, content);
    hold.done();
    toast.error(`Couldn't save your typing as the note (${why}). It's in the note's history as Unsaved typing.`, {
      duration: Infinity,
      closeButton: true,
    });
    return true;
  } catch {
    await rescueToClipboard(hold, why, () => draftAgain(noteId, content));
    return false;
  }
}

/** Fix round 12: a quit's "Try again" for text whose save and draft failed. */
export function draftAgain(noteId: string, content: string): Promise<boolean> {
  return recordDraftVersion(noteId, content).then(
    () => true,
    () => false,
  );
}
