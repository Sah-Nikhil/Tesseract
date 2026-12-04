// v0.35 round 11: the phone's own version of a note, kept after "Take the desktop's version".
//
// Round 10 kept the phone's body only in memory (`noteDrafts`), and only the editable note
// screen offered it. The review found three ways that lost text:
//   - a process death (Android kills a backgrounded app at any time) dropped it;
//   - a note the phone shows read-only (the desktop's version has a table, a wikilink or a
//     markdown body) never offered it, so it could not be reached at all;
//   - the phone's title was not kept.
// Now the phone's title and body are written to the database in the same transaction as
// the desktop's row that replaces them (`db/queries.ts` `applyDesktopRowOverPending`, SQL in
// `db/phoneCopySql.ts`). The note screen offers each part (`components/phone-copy-strip.tsx`)
// until the user uses or discards it, whether the note is editable on the phone or not.
//
// A copy holds only the parts that differed from the desktop's version when it was taken,
// so a later rename never makes an unchanged title look like something to bring back.
//
// Pure, so jest drives it.

import type { TesseractObject } from '@tesseract/shared';

import { flattenTiptap } from '../db/flatten';
import { unsupportedContentReasons } from './tiptap-mobile-compat';

export type PhoneCopyPart = 'title' | 'body';

export interface PhoneCopy {
  /** When the desktop's version replaced the phone's (unix ms). */
  setAsideAt: number;
  /** The desktop version's `modifiedAt` that replaced it. */
  desktopModifiedAt: number;
  /** The phone's title, when it differed. `value: null` means the phone's note had none. */
  title?: { value: string | null };
  /** The phone's body, when it differed, in the format the phone's row had. */
  body?: { content: string | null; format: 'tiptap' | 'markdown' };
}

/** A copy as the note screen reads it: its database key with it. */
export interface StoredPhoneCopy {
  key: string;
  copy: PhoneCopy;
}

/** The note screen's query key for a note's copies. */
export function phoneCopiesQueryKey(noteId: string): readonly [string, string] {
  return ['notePhoneCopies', noteId] as const;
}

function titleOf(v: string | null | undefined): string | null {
  return v ? v : null;
}

/**
 * What to keep of the phone's row before the desktop's row is written over it: the parts
 * that differ, or null when the two already say the same thing (nothing to lose).
 */
export function phoneCopyFor(
  phone: { title: string | null; content: string | null; contentFormat: string | null },
  desktop: Pick<TesseractObject, 'title' | 'content' | 'modifiedAt'>,
  setAsideAt: number,
): PhoneCopy | null {
  const copy: PhoneCopy = { setAsideAt, desktopModifiedAt: desktop.modifiedAt };
  if (titleOf(phone.title) !== titleOf(desktop.title)) copy.title = { value: titleOf(phone.title) };
  if ((phone.content ?? null) !== (desktop.content ?? null)) {
    copy.body = { content: phone.content ?? null, format: phone.contentFormat === 'markdown' ? 'markdown' : 'tiptap' };
  }
  return copy.title || copy.body ? copy : null;
}

export function encodePhoneCopy(copy: PhoneCopy): string {
  return JSON.stringify(copy);
}

/** A stored value read back, defensively: anything malformed is dropped part by part, and
 *  a value with no part left is null. */
export function parsePhoneCopy(value: unknown): PhoneCopy | null {
  if (typeof value !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(value);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const copy: PhoneCopy = {
    setAsideAt: typeof r.setAsideAt === 'number' && Number.isFinite(r.setAsideAt) ? r.setAsideAt : 0,
    desktopModifiedAt:
      typeof r.desktopModifiedAt === 'number' && Number.isFinite(r.desktopModifiedAt) ? r.desktopModifiedAt : 0,
  };
  const t = r.title as Record<string, unknown> | undefined;
  if (t && typeof t === 'object' && (t.value === null || typeof t.value === 'string')) {
    copy.title = { value: titleOf(t.value) };
  }
  const b = r.body as Record<string, unknown> | undefined;
  if (b && typeof b === 'object' && (b.content === null || typeof b.content === 'string')) {
    copy.body = { content: b.content, format: b.format === 'markdown' ? 'markdown' : 'tiptap' };
  }
  return copy.title || copy.body ? copy : null;
}

/** The copy with one part used or discarded; null when nothing is left to offer. */
export function withoutPart(copy: PhoneCopy, part: PhoneCopyPart): PhoneCopy | null {
  const next: PhoneCopy = { ...copy };
  delete next[part];
  return next.title || next.body ? next : null;
}

/** The phone body as words the strip can show (and the user can select), whatever the note
 *  screen can edit. */
export function phoneCopyBodyText(body: NonNullable<PhoneCopy['body']>): string {
  if (body.format === 'markdown') return body.content ?? '';
  return flattenTiptap(body.content).trim();
}

/**
 * Whether the phone's body can go back into the phone's editor. Only on a note the screen
 * edits, and only a Tiptap body the phone's editor fully supports: anything else would be
 * mangled by tentap. Otherwise the text stays readable (and selectable) in the strip, and is
 * never written over the desktop's version without the editor.
 */
export function canUsePhoneBody(body: NonNullable<PhoneCopy['body']>, noteEditable: boolean): boolean {
  if (!noteEditable || body.format !== 'tiptap') return false;
  return unsupportedContentReasons(body.content).length === 0;
}

/** The strip's sentence for a copy. */
export function phoneCopyMessage(copy: PhoneCopy, opts: { bodyUsable: boolean; more: number }): string {
  const parts = copy.title && copy.body ? 'title and text' : copy.title ? 'title' : 'text';
  const verb = copy.title && copy.body ? 'are' : 'is';
  const head = `You took the desktop’s version of this note. Your phone’s ${parts} ${verb} kept here until you use or discard ${
    copy.title && copy.body ? 'them' : 'it'
  }.`;
  const readOnly =
    copy.body && !opts.bodyUsable
      ? ' This note can’t be edited on the phone, so the text can only be read and selected here.'
      : '';
  const more = opts.more > 0 ? ` ${opts.more} older ${opts.more === 1 ? 'version is' : 'versions are'} kept too.` : '';
  return head + readOnly + more;
}
