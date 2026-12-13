// v0.35 (ADR-0055): the desktop's note history panel — the parts that are logic, not
// layout, so they have tests: the list's wording, the Settings choices, how a version's
// body becomes a document, and the order a restore runs in.

import type { QueryClient } from "@tanstack/react-query";
import type { ObjectVersionResponse, ObjectVersionSource, TesseractObject } from "@tesseract/shared";
import { markdownToDoc } from "./markdown";
import { parseContent, wikilinkTargets, type TiptapNode } from "./tiptap";

/** The lengths Settings → General → Notes offers; `null` is "Forever". Mirrors
 *  `VERSION_HISTORY_DAY_CHOICES` in `vault.rs`, which refuses anything else. */
export const VERSION_HISTORY_CHOICES: readonly (number | null)[] = [7, 30, 90, 365, null];

/** The setting's value as the Select spells it (a Select value is a string). */
export function historyChoiceValue(days: number | null | undefined): string {
  if (days === null) return "forever";
  return String(days ?? 30);
}

export function historyChoiceFromValue(value: string): number | null {
  return value === "forever" ? null : Number(value);
}

export function historyChoiceLabel(days: number | null): string {
  if (days === null) return "Forever";
  if (days === 7) return "1 week";
  if (days === 365) return "1 year";
  return `${days} days`;
}

/** The badge beside a version. A `restore` version is the text a restore replaced. */
export function sourceLabel(source: ObjectVersionSource): string {
  switch (source) {
    case "phone":
      return "Phone";
    case "restore":
      return "Before restore";
    default:
      return "Desktop";
  }
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** v0.36 (ADR-0055 Amendment 5): a draft — refused desktop typing kept in History — reads as
 *  "Unsaved typing" whatever its source. */
export function versionLabel(v: Pick<ObjectVersionResponse, "source" | "isDraft">): string {
  return v.isDraft ? "Unsaved typing" : sourceLabel(v.source);
}

/** "Just now", "12 min ago", "3 h ago", "Yesterday 14:05", then a date with its time —
 *  versions of one Note can sit minutes apart, so the time stays on older ones too. */
export function versionTime(then: number, now: number): string {
  const ago = Math.max(0, now - then);
  if (ago < MIN) return "Just now";
  if (ago < HOUR) return `${Math.floor(ago / MIN)} min ago`;
  const at = new Date(then);
  const time = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const today = new Date(now);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (ago < 6 * HOUR && sameDay(at, today)) return `${Math.floor(ago / HOUR)} h ago`;
  if (sameDay(at, today)) return `Today ${time}`;
  const yesterday = new Date(now - DAY);
  if (sameDay(at, yesterday)) return `Yesterday ${time}`;
  const date = at.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${date}, ${time}`;
}

/** "1.2 KB" — a hint at size, from `byteLen`, without fetching the body. */
export function versionSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** A version's body as a document for the read-only render, decoded by its own format
 *  (which can differ from the Note's current one). */
export function versionDoc(
  version: Pick<ObjectVersionResponse, "content" | "contentFormat">,
  resolveAttachment: (id: string) => string | null = () => null,
): TiptapNode {
  return version.contentFormat === "markdown"
    ? markdownToDoc(version.content, resolveAttachment)
    : parseContent(version.content);
}

/**
 * Resolves once no mutation is in flight. The note editor saves on unmount
 * (`NoteEditor`'s cleanup calls its flush, which fires `useUpdateObject`), and that
 * mutation is registered in the cache synchronously when it fires, so "nothing
 * mutating" after the unmount means the save has landed in Rust. Gives up after
 * `timeoutMs` rather than hang the screen; the caller treats that as a failure.
 */
export function waitForMutationsIdle(qc: QueryClient, timeoutMs = 5000): Promise<void> {
  // v0.35 re-check (R2): "nothing pending" is not "saved". Every mutation seen pending
  // from now on is watched, and a failed one rejects the wait instead of passing it.
  const cache = qc.getMutationCache();
  const watched = new Set<ReturnType<typeof cache.getAll>[number]>();
  const collect = () => {
    for (const m of cache.getAll()) if (m.state.status === "pending") watched.add(m);
  };
  collect();
  return new Promise((resolve, reject) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = cache.subscribe((event) => {
      if (event.type === "added") {
        // Typed `any` by the library; look it up in the cache's own typed list.
        const added = cache.getAll().find((m) => m === event.mutation);
        if (added) watched.add(added);
      }
      collect();
      if (started) check();
    });
    const finish = (err?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsubscribe();
      if (err) reject(err);
      else resolve();
    };
    const check = () => {
      if (qc.isMutating() !== 0) return;
      const failed = [...watched].find((m) => m.state.status === "error");
      finish(failed ? new Error(`the note's last save failed: ${String(failed.state.error)}`) : undefined);
    };
    let started = false;
    // A macrotask first: the editor's unmount cleanup, and the mutation it fires, run
    // after the render that removed it.
    setTimeout(() => {
      started = true;
      timer = setTimeout(() => finish(new Error("the note's last save did not finish")), timeoutMs);
      collect();
      check();
    }, 0);
  });
}

/** For a markdown Note: the Objects its body links to, read with the editor's own
 *  markdown parser (`markdownToDoc`), so a link-looking span in code or a malformed
 *  label is not a link — exactly what an autosave would reconcile. `null` for a Tiptap
 *  JSON body, whose links Rust reconciles inside the restore itself (v0.35 re-check R3). */
export function markdownWikilinkTargets(note: { content: string | null; contentFormat?: string | null }): string[] | null {
  if (note.contentFormat !== "markdown") return null;
  return wikilinkTargets(markdownToDoc(note.content ?? "", () => null));
}

/** How often an open History panel looks for versions it didn't cause (a phone push
 *  lands with no desktop event). Only while the panel is mounted. */
export const NOTE_VERSIONS_POLL_MS = 15_000;

/** The query key of one Note's version list (and, with a version id, one version). */
export const noteVersionsKey = (id: string) => ["noteVersions", id] as const;

/**
 * Put a just-written Object into every cache that shows it — `["object", id]` and each
 * `["objects", …]` list holding it — so the next render (a remounted editor above all)
 * reads it without waiting for a refetch. A refetch that fails keeps the old body in
 * the cache, and invalidation swallows that failure; an editor mounted from it would
 * then save the old text over the new on its next keystroke (v0.35 review).
 */
export function seedObject(qc: QueryClient, obj: TesseractObject): void {
  // v0.36 review (P1-2): a refetch that started before this write would answer with the
  // older row after the seed. Cancelled first (TanStack reverts it to its last data, which
  // the seed then replaces); the caller's invalidation starts fresh ones.
  void qc.cancelQueries({ queryKey: ["objects"] });
  void qc.cancelQueries({ queryKey: ["object", obj.id] });
  qc.setQueryData<TesseractObject>(["object", obj.id], (old) => (old ? { ...old, ...obj } : obj));
  qc.setQueriesData<TesseractObject[]>({ queryKey: ["objects"] }, (list) =>
    list?.some((o) => o.id === obj.id) ? list.map((o) => (o.id === obj.id ? { ...o, ...obj } : o)) : list,
  );
}

// Fix round 20 (review r19, P2): writes of a note are numbered as they are sent (saves, keeps).
// Only the newest one's answer may seed the caches; an older answer arriving later (a slow keep
// after a newer keep or save was sent and seeded) only refreshes them, so it can't put older text
// back where an editor opening now would read it.
const issuedWrites = new Map<string, number>();

/** A note write is being sent: its number. */
export function issueNoteWrite(noteId: string): number {
  const n = (issuedWrites.get(noteId) ?? 0) + 1;
  issuedWrites.set(noteId, n);
  return n;
}

/** Fix round 22 (review r21, P3-2): writes that failed, which don't count as newer. */
const failedWrites = new Map<string, Set<number>>();

/** Write `n` of the note failed (nothing of it was stored). */
export function failNoteWrite(noteId: string, n: number): void {
  let set = failedWrites.get(noteId);
  if (!set) failedWrites.set(noteId, (set = new Set()));
  set.add(n);
}

/** Is `n` the newest write of this note that could still have stored something — every write
 *  sent after it failed (fix round 22: a newer write that failed no longer stops an older
 *  successful answer from seeding)? */
export function isNewestNoteWrite(noteId: string, n: number): boolean {
  const top = issuedWrites.get(noteId) ?? 0;
  if (n < 1 || n > top) return false;
  const failed = failedWrites.get(noteId);
  for (let k = n + 1; k <= top; k++) if (!failed?.has(k)) return false;
  return true;
}

/** Fix round 22 (review r21, P3-1): seed an answer that carries only some fields (a title or pin
 *  patch) into the cache entries that already exist — never creating a partial entry that a
 *  later reader would take for the whole row. */
export function seedObjectFields(qc: QueryClient, id: string, fields: Partial<TesseractObject>): void {
  qc.setQueryData<TesseractObject>(["object", id], (old) => (old ? { ...old, ...fields } : old));
  qc.setQueriesData<TesseractObject[]>({ queryKey: ["objects"] }, (list) =>
    list?.some((o) => o.id === id) ? list.map((o) => (o.id === id ? { ...o, ...fields } : o)) : list,
  );
}

/** After any write of a Note's content: the caches hold the new body at once, and its
 *  History list is refetched, since the write may have recorded a version. */
export function afterNoteWrite(qc: QueryClient, obj: TesseractObject): void {
  seedObject(qc, obj);
  if (obj.type === "note") void qc.invalidateQueries({ queryKey: noteVersionsKey(obj.id) });
}

/** The steps of a restore, injected so their order has a test. */
export interface RestoreSteps<T> {
  /** Make the editor read-only, so nothing typed from here on can be lost. */
  lockEditor: () => void;
  /** Resolve once every edit is saved (`NoteEditorControl.saveNow`); reject, with the
   *  draft still in the editor, when a save fails. */
  saveEditor: () => Promise<void>;
  /** Give the editor back after a refused save. */
  unlockEditor: () => void;
  /** Take the editor off screen. Nothing is pending by now. */
  unmountEditor: () => void;
  /** Belt and braces: resolve once no mutation is in flight. */
  waitForSaves: () => Promise<void>;
  /** `restore_note_version`: keeps the current content as a `restore` version, then
   *  writes the old one through the normal update path. */
  restore: () => Promise<T>;
  /** Put the restored Object into the caches (`seedObject`) so the next editor starts
   *  from it, whatever a refetch does; for markdown, reconcile its wikilinks. */
  applyRestored: (restored: T) => void | Promise<void>;
  /** Put a fresh editor back (a new React key), whatever happened after the unmount. */
  remountEditor: () => void;
}

/**
 * ADR-0055's restore order, after the v0.35 review:
 *
 * 1. Lock the editor and confirm every edit is saved **while the editor still holds
 *    them**. A save that fails stops the restore here, with the draft on screen.
 *    (Before, the editor was removed first and a failed final save lost its text:
 *    "no mutation in flight" was read as "saved".)
 * 2. Only then take the editor away, restore, and seed the caches with the Object the
 *    restore returned.
 * 3. Remount. The editor reads the seeded body, never a stale one.
 *
 * A save that landed after the restore would overwrite it, and Rust cannot tell that
 * save from an edit (`v0_35_a_save_after_a_restore_overwrites_it_so_the_order_matters`),
 * so this order is the guard.
 */
export async function runRestore<T>(steps: RestoreSteps<T>): Promise<T> {
  steps.lockEditor();
  try {
    await steps.saveEditor();
  } catch (e) {
    steps.unlockEditor();
    throw e;
  }
  steps.unmountEditor();
  try {
    await steps.waitForSaves();
    const result = await steps.restore();
    await steps.applyRestored(result);
    return result;
  } finally {
    steps.remountEditor();
  }
}
