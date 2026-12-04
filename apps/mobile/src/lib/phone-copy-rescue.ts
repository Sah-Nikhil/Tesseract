// v0.35 round 13: a phone copy (`lib/phone-copy.ts`) whose note is about to leave the
// phone becomes a note of its own.
//
// Round 12 kept the copy's `sync_meta` row when its note was hard-deleted, but the only
// screen that offered a copy was its note's, and a missing note showed "Loading…" for ever:
// the text was on the phone with no way to reach it. Pairing with another Vault lost copies
// the same way ("Bring the unsent" removed their already-synced note; the unsent count left
// them out), and "Start fresh" left them behind as hidden text from the old Vault.
//
// Now, in the same transaction as the delete that would orphan it, each copy is written as
// a new phone note waiting to be pushed:
//   - its title and body are the phone's version: the copy's parts, and the note's own
//     title or body for a part the copy left out (it was the same when the copy was taken);
//   - it gets a new id (the old one is tombstoned on the desktop, or belongs to the other
//     Vault) and a marker row, keyed by the new id, naming the note it came from, so the
//     old note's screen can point to it and the new note's screen can say what it is;
//   - the copy's row is removed in the same transaction, so a process death leaves either
//     the copy or the note, never both and never neither.
// It then syncs like any phone note, so it reaches the desktop (or the new Vault) and can
// be deleted there like any other note. A copy whose value no longer parses is left in
// place, never deleted unseen.
//
// The statements are `db/phoneCopySql.ts`; this module runs them through an injected
// executor, so `scripts/lib/phone-copy-rescue-sql.test.ts` drives the same code against a
// real SQLite engine with the phone's schema. Pure otherwise (ids and clock injected).

import {
  DELETE_PHONE_COPY_SQL,
  INSERT_RESCUED_NOTE_SQL,
  LIST_PHONE_COPIES_SQL,
  PHONE_COPY_KEY_PREFIX,
  PUT_PHONE_COPY_RESCUE_SQL,
  RESCUE_OWNER_SQL,
  phoneCopyKeyPrefix,
  phoneCopyOwnerId,
  phoneCopyRescueKey,
} from '../db/phoneCopySql';
import { UNTITLED_LABEL } from '@tesseract/shared';

import { DELETE_PUSH_REFUSAL_SQL, pushRefusalKey } from '../db/pushRefusalSql';
import { flattenTiptap } from '../db/flatten';
import { parsePhoneCopy, type PhoneCopy } from './phone-copy';

export type SqlParam = string | number | null;

/** One statement inside the caller's transaction. op-sqlite's `tx.execute` fits; so does a
 *  wrapper over `bun:sqlite`. */
export type SqlExec = (sql: string, params?: SqlParam[]) => Promise<{ rows: Record<string, unknown>[] }>;

/** Why a copy became a note: its note was deleted on the desktop (or is otherwise gone), or
 *  the phone was paired with another Vault and its note stayed in the old one. */
export type RescueReason = 'deleted' | 'vault-switch';

/** The marker stored with a rescued note. */
export interface PhoneCopyRescue {
  /** The note the copy belonged to. */
  fromNoteId: string;
  reason: RescueReason;
  /** When it became a note (unix ms). */
  at: number;
}

/** The note screen's query keys: a rescued note's marker, and a missing note's leftovers. */
export function phoneCopyRescueQueryKey(noteId: string): readonly [string, string] {
  return ['notePhoneCopyRescue', noteId] as const;
}
export function missingNoteQueryKey(noteId: string): readonly [string, string] {
  return ['missingNote', noteId] as const;
}

export function encodePhoneCopyRescue(r: PhoneCopyRescue): string {
  return JSON.stringify(r);
}

export function parsePhoneCopyRescue(value: unknown): PhoneCopyRescue | null {
  if (typeof value !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.fromNoteId !== 'string' || r.fromNoteId === '') return null;
  const reason: RescueReason = r.reason === 'vault-switch' ? 'vault-switch' : 'deleted';
  const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : 0;
  return { fromNoteId: r.fromNoteId, reason, at };
}

/** What a rescue knows of the copy's note while it still exists. */
export interface RescueOwner {
  title: string | null;
  content: string | null;
  contentFormat: string | null;
}

export interface RescuedNote {
  title: string | null;
  content: string | null;
  contentFormat: 'tiptap' | 'markdown';
  contentText: string;
}

/**
 * The phone's version of the note, from a copy and (when it still exists) the note's row:
 * a part the copy holds is the phone's; a part it left out was the same on both sides when
 * the copy was taken, so the row's is used. With no row, a missing part is empty.
 */
export function rescuedNoteFor(copy: PhoneCopy, owner: RescueOwner | null): RescuedNote {
  const title = copy.title ? copy.title.value : (owner?.title ?? null);
  const content = copy.body ? copy.body.content : (owner?.content ?? null);
  const format = copy.body ? copy.body.format : owner?.contentFormat === 'markdown' ? 'markdown' : 'tiptap';
  return { title: title ? title : null, content, contentFormat: format, contentText: flattenTiptap(content) };
}

/**
 * Which copies a rescue takes:
 *  - `note`: every copy of this note, which is about to be deleted (a tombstone);
 *  - `orphans`: every copy whose note is no longer on the phone, or is in the desktop's
 *    Trash (v0.36 review: the phone has no Trash screen, so a trashed note's copy was out of
 *    reach until the desktop restored or purged the note);
 *  - `vault-switch`: every copy whose note a Vault switch that keeps the unsent removes
 *    (it already reached the old Vault), or that is already gone. A copy of a note the
 *    switch keeps stays with its note, which goes to the new Vault with it.
 */
export type RescueScope = { kind: 'note'; noteId: string } | { kind: 'orphans' } | { kind: 'vault-switch' };

type OwnerRow = RescueOwner & { unsent: boolean; trashed: boolean };

function takes(scope: RescueScope, owner: OwnerRow | null): boolean {
  switch (scope.kind) {
    case 'note':
      return true;
    case 'orphans':
      return owner === null || owner.trashed;
    case 'vault-switch':
      return owner === null || !owner.unsent;
  }
}

/**
 * Turn the copies `scope` names into notes, inside the caller's transaction. Returns the
 * new notes' ids. Throws on any failed statement, so the caller's transaction rolls back
 * and the copies stay as they were.
 */
export async function rescuePhoneCopies(
  exec: SqlExec,
  scope: RescueScope,
  opts: { reason: RescueReason; now: number; newId: () => string },
): Promise<string[]> {
  const prefix = scope.kind === 'note' ? phoneCopyKeyPrefix(scope.noteId) : PHONE_COPY_KEY_PREFIX;
  const copies = await exec(LIST_PHONE_COPIES_SQL, [prefix.length, prefix]);
  const owners = new Map<string, OwnerRow | null>();
  const made: string[] = [];
  for (const row of copies.rows) {
    const key = row.key;
    if (typeof key !== 'string') continue;
    const ownerId = phoneCopyOwnerId(key);
    if (ownerId === null || (scope.kind === 'note' && ownerId !== scope.noteId)) continue;
    if (!owners.has(ownerId)) {
      const r = (await exec(RESCUE_OWNER_SQL, [ownerId])).rows[0];
      owners.set(
        ownerId,
        r
          ? {
              title: (r.title as string | null | undefined) ?? null,
              content: (r.content as string | null | undefined) ?? null,
              contentFormat: (r.content_format as string | null | undefined) ?? null,
              unsent: Number(r.unsent) === 1,
              trashed: Number(r.trashed) === 1,
            }
          : null,
      );
    }
    const owner = owners.get(ownerId) ?? null;
    if (!takes(scope, owner)) continue;
    const copy = parsePhoneCopy(row.value);
    if (!copy) continue; // unreadable: left in place, never deleted unseen
    const note = rescuedNoteFor(copy, owner);
    const id = opts.newId();
    await exec(INSERT_RESCUED_NOTE_SQL, [id, note.title, note.content, note.contentFormat, opts.now, opts.now, note.contentText]);
    await exec(PUT_PHONE_COPY_RESCUE_SQL, [
      phoneCopyRescueKey(id),
      encodePhoneCopyRescue({ fromNoteId: ownerId, reason: opts.reason, at: opts.now }),
    ]);
    await exec(DELETE_PHONE_COPY_SQL, [key]);
    made.push(id);
  }
  return made;
}

/**
 * A tombstone's local delete (`hardDeleteObject`), inside the caller's transaction: the
 * note's copies become notes first, then the row goes, with its refusal record and (for a
 * rescued note deleted in turn) its own marker.
 */
export async function deleteObjectKeepingCopies(
  exec: SqlExec,
  id: string,
  opts: { now: number; newId: () => string },
): Promise<string[]> {
  const made = await rescuePhoneCopies(exec, { kind: 'note', noteId: id }, { reason: 'deleted', ...opts });
  await exec('DELETE FROM objects WHERE id = ?', [id]);
  // Round 12: a refusal record has nothing left to describe.
  await exec(DELETE_PUSH_REFUSAL_SQL, [pushRefusalKey(id)]);
  await exec('DELETE FROM sync_meta WHERE key = ?', [phoneCopyRescueKey(id)]);
  return made;
}

/**
 * The push's `contentFormat` field: sent only for a markdown row. A rescued note can hold a
 * markdown body (the phone's row had one), and a push that creates the row on the desktop
 * would otherwise store that text as Tiptap. The desktop reads the field only on create.
 */
export function pushedContentFormat(format: string | null | undefined): { contentFormat?: 'markdown' } {
  return format === 'markdown' ? { contentFormat: 'markdown' } : {};
}

/** The rescued note's strip sentence. */
export function rescueMessage(r: PhoneCopyRescue): string {
  return r.reason === 'vault-switch'
    ? 'Your phone kept this note when it was paired with another Vault. It is your phone’s version of a note that stayed in the old Vault, and it syncs to this one like any note.'
    : 'Your phone kept this note when the note it belonged to was deleted on your desktop. It is your phone’s version of that note, and it syncs back to your desktop like any note.';
}

/** A missing note's link to a note one of its copies became. v0.36 review: a body-only copy
 *  of an untitled note makes an untitled note, and the label read `[object Object]`
 *  (`UNTITLED_LABEL` is a map by type, not a string). */
export function rescuedNoteLinkLabel(title: string | null): string {
  return `Open “${title?.trim() || UNTITLED_LABEL.note}”`;
}

/** The sentence a missing note's screen shows. */
export function missingNoteMessage(info: { rescued: number; leftover: number }): string {
  const head = 'This note isn’t on this phone any more. It was deleted on your desktop, or stayed behind when this phone was paired with another Vault.';
  if (info.leftover > 0) return `${head} Your phone still holds its own version of it.`;
  if (info.rescued > 0) return `${head} Your phone kept its own version as a separate note.`;
  return head;
}
