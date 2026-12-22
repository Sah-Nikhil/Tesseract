// v0.35 (ADR-0055): the phone's read-only view of a Note's version history.
//
// Versions live only in the desktop's database. The phone asks for them over
// `GET /objects/:id/versions` and `GET /objects/:id/versions/:versionId` while it is
// paired and the desktop answers, and stores nothing. Everything here is pure, so jest
// can reach it: `api/client.ts` imports native modules jest cannot load.

import type {
  TesseractObject,
  ObjectVersionResponse,
  ObjectVersionSource,
  ObjectVersionSummary,
} from '@tesseract/shared';
import { NOTE_HISTORY_BLOCKED_BY_LAN_FALLBACK } from '@tesseract/shared';

import { flattenTiptap } from '@/db/flatten';
import { unsupportedContentReasons } from './tiptap-mobile-compat';

/**
 * Why a history request gave no answer. Each is a different sentence on screen.
 *
 * - `offline`: nothing answered, the phone is not paired, or the desktop no longer
 *   knows this phone. The fix for all three is the same: reach the desktop.
 * - `not-found`: the desktop answered 404. Either the Note is unknown to it (or not a
 *   Note), or the desktop is older than v0.35 and has no such route.
 * - `failed`: the desktop answered and the request still failed.
 * - `cleartext` (ADR-0055 amendment, 2026-11-17): the only route to the desktop is its
 *   unencrypted local-Wi-Fi fallback. Refused on the phone before asking, as remote
 *   search is (ADR-0037 D6), and the desktop's 403 `lan-fallback-is-cleartext` reads
 *   the same way.
 */
export type HistoryFailure =
  | 'offline'
  | 'not-found'
  | 'failed'
  | 'cleartext'
  | 'trashed'
  | 'not-synced'
  | 'flush-failed'
  | 'conflict';

export type HistoryOutcome<T> =
  | { ok: true; value: T }
  /** `current` is set with `conflict`: the desktop's newer row (round 10). */
  | { ok: false; reason: HistoryFailure; current?: TesseractObject };

/** The sentence the plan fixes for the offline case (plan § Phone UI). */
export const HISTORY_OFFLINE_MESSAGE = "Connect to your desktop to see this note's history";

/**
 * Classify a failed history request by the HTTP status it got, or `null` when there
 * was no answer at all (network error, timeout, not paired, walk found nothing).
 *
 * A 401 reads as offline: `request` has already cleared the pairing by then, so the
 * phone is no longer connected to any desktop, and "connect to your desktop" is the
 * true next step.
 */
export function historyFailureForStatus(status: number | null, body?: unknown): HistoryFailure {
  if (status === null || status === 401) return 'offline';
  if (status === 404) return 'not-found';
  // v0.35 amendment: only the restore route answers 410, for a note in the desktop's
  // Trash. Reading history of a trashed note is a 200 (the Trash keeps its versions).
  if (status === 410) return 'trashed';
  // The desktop's own half of the cleartext gate: the two views of `allowLanFallback`
  // can disagree for a moment if the switch was flipped after this phone's last probe.
  if (status === 403 && typeof body === 'string' && body.includes(NOTE_HISTORY_BLOCKED_BY_LAN_FALLBACK)) {
    return 'cleartext';
  }
  return 'failed';
}

/**
 * The phone's half of the cleartext gate, checked before any history request is
 * composed: the same test `remoteSearch` makes on the same route (`lanFallbackEnabled`
 * from the `/health` probe, where a missing value already reads as on). `null` route
 * means no desktop could be resolved at all.
 */
export function historyGate(route: { lanFallbackEnabled: boolean } | null): HistoryFailure | null {
  if (route === null) return 'offline';
  return route.lanFallbackEnabled ? 'cleartext' : null;
}

/** What the screen says for each failure. `retry` is whether "Try again" can help. */
export function historyFailureCopy(reason: HistoryFailure): {
  message: string;
  hint: string;
  retry: boolean;
} {
  switch (reason) {
    case 'offline':
      return {
        message: HISTORY_OFFLINE_MESSAGE,
        hint: 'History is kept on the desktop. Open Tesseract there and make sure this phone can reach it.',
        retry: true,
      };
    case 'not-found':
      return {
        message: 'The desktop has no history for this note',
        hint: 'History is kept from Tesseract v0.35 on. Update the desktop app if it is older.',
        retry: false,
      };
    case 'failed':
      return {
        message: "Couldn't load this note's history",
        hint: 'The desktop answered with an error. Try again in a moment.',
        retry: true,
      };
    case 'cleartext':
      // Worded like search's refusal (`(tabs)/search.tsx`): say why, offer no
      // "anyway". A proceed button on a privacy gate is a gate that is always open.
      return {
        message: 'History needs Tailscale',
        hint: 'History is off while your desktop still accepts local-network connections, because that link isn’t encrypted yet. Connect over Tailscale to see and restore versions.',
        retry: true,
      };
    case 'not-synced':
      // ADR-0055 amendment 3: a note with changes the desktop hasn't got yet (or that it
      // has never seen) is sent first; this is what the screen says when that didn't work.
      return {
        message: "This note hasn't reached your desktop yet. History starts once it syncs.",
        hint: 'Make sure this phone can reach your desktop, then try again.',
        retry: true,
      };
    case 'flush-failed':
      // Round 10: the open note's latest typing (or title) couldn't be saved first, so
      // History would have shown older text as the current version.
      return {
        message: "Your latest edits couldn't be saved on this phone",
        hint: 'History was not opened, so it would not show older text as current. Try again.',
        retry: true,
      };
    case 'conflict':
      return {
        message: 'This note changed on your desktop too',
        hint: "Your phone's edit hasn't been sent, and nothing was overwritten. Take the desktop's version to see history: your phone's title and text stay on the note, to use or discard.",
        retry: true,
      };
    case 'trashed':
      // Only a restore gets 410 today; worded for any history screen in case a read
      // route ever answers it too.
      return {
        message: "This note is in the desktop's Trash",
        hint: 'Restore it from the Trash on your desktop first.',
        retry: true,
      };
  }
}

const SOURCES: readonly ObjectVersionSource[] = ['desktop', 'phone', 'restore'];

function isSource(v: unknown): v is ObjectVersionSource {
  return typeof v === 'string' && (SOURCES as readonly string[]).includes(v);
}

function asSummary(raw: unknown): ObjectVersionSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== 'string' || !r.id) return null;
  if (typeof r.createdAt !== 'number' || !Number.isFinite(r.createdAt)) return null;
  return {
    id: r.id,
    objectId: typeof r.objectId === 'string' ? r.objectId : '',
    title: typeof r.title === 'string' ? r.title : null,
    createdAt: r.createdAt,
    // An unknown source (a newer desktop adding a kind) still lists; it shows as an
    // edit made on the desktop, which is where every non-phone edit happens.
    source: isSource(r.source) ? r.source : 'desktop',
    byteLen: typeof r.byteLen === 'number' && Number.isFinite(r.byteLen) ? r.byteLen : 0,
  };
}

/**
 * The list body, defensively read: rows that are not versions are dropped, and the
 * result is newest first even if the desktop's order ever changes (ties by id, so the
 * order is stable). `null` when the body is not a `{ versions: [] }` at all.
 */
export function parseVersionList(body: unknown): ObjectVersionSummary[] | null {
  if (!body || typeof body !== 'object') return null;
  const versions = (body as { versions?: unknown }).versions;
  if (!Array.isArray(versions)) return null;
  const rows: ObjectVersionSummary[] = [];
  versions.forEach((raw) => {
    const row = asSummary(raw);
    if (row) rows.push(row);
  });
  return rows.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** One version with its body, or `null` when the body is unusable. */
export function parseVersion(body: unknown): ObjectVersionResponse | null {
  const summary = asSummary(body);
  if (!summary) return null;
  const r = body as Record<string, unknown>;
  if (typeof r.content !== 'string') return null;
  return {
    ...summary,
    content: r.content,
    contentFormat: r.contentFormat === 'markdown' ? 'markdown' : 'tiptap',
  };
}

/** The badge on a row. */
export function sourceBadge(source: ObjectVersionSource): {
  label: string;
  icon: 'desktop-outline' | 'phone-portrait-outline' | 'arrow-undo-outline';
} {
  switch (source) {
    case 'phone':
      return { label: 'Phone', icon: 'phone-portrait-outline' };
    case 'restore':
      return { label: 'Before restore', icon: 'arrow-undo-outline' };
    case 'desktop':
      return { label: 'Desktop', icon: 'desktop-outline' };
  }
}

/** A version's title as a row shows it. */
export function versionTitle(title: string | null): string {
  return title?.trim() || 'Untitled';
}

/**
 * "just now", "12 min ago", "3 h ago", "yesterday", "4 days ago", then an absolute
 * date. Takes `now` as an argument: an impure clock read during render is a React
 * Compiler error in this app, so the screen passes the time its fetch finished.
 */
export function relativeTime(ms: number, now: number): string {
  const diff = Math.max(0, now - ms);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

/** The exact time a version was recorded, for the version screen's eyebrow line. */
export function absoluteTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * How the version screen draws a body.
 *
 * - `rich`: Tiptap JSON the phone's editor fully supports, shown in tentap with
 *   editing off. Same parity rule as the note screen: any unsupported node, and the
 *   body falls back to text rather than risk tentap mangling it.
 * - `text`: everything else, as plain text with a line saying why. A markdown body is
 *   shown raw (the phone has no markdown renderer; the desktop owns that codec, as
 *   on the note screen).
 */
export type VersionBody =
  | { kind: 'rich'; content: string; banner: string | null }
  | { kind: 'text'; text: string; banner: string | null };

/**
 * What stands in for an image the phone cannot draw. Plain words, never an `<img>`:
 * a broken image box in the read-only view would look like the version lost it.
 */
export function desktopImagePlaceholder(alt: string | null | undefined): string {
  const label = alt?.trim();
  return label ? `[Image on your desktop: ${label}]` : '[Image on your desktop]';
}

/**
 * Whether an image's `src` can load inside the phone's editor WebView.
 *
 * A desktop-pasted image is stored as `src: convertFileSrc(filePath)` plus
 * `data-attachment-id` (`NoteEditor.tsx`'s `insertImage`): an `http://asset.localhost/…`
 * or `asset://localhost/…` URL that means something only inside the desktop's Tauri
 * WebView. The phone has no route to it, and the authenticated attachment flow cannot
 * stand in either: `ensureAttachmentDownloaded` puts the file in the app's documents
 * folder as a `file://` path, which tentap's WebView (built from an HTML string, file
 * access off) is not allowed to load, and the desktop's `GET /attachments/:id` needs a
 * bearer header an `<img>` cannot send. So any image carrying an attachment id is
 * treated as desktop-only, and of other sources only `https:` and inline
 * `data:image/` are trusted to load.
 */
export function isPhoneRenderableImageSrc(src: unknown, attachmentId: unknown): boolean {
  if (typeof attachmentId === 'string' && attachmentId !== '') return false;
  if (typeof src !== 'string') return false;
  return /^https:\/\//i.test(src) || /^data:image\//i.test(src);
}

/** Containers whose children are blocks, so a replaced image becomes a paragraph. */
const BLOCK_PARENTS = new Set(['doc', 'blockquote', 'listItem', 'taskItem']);

function placeholderText(alt: string | null | undefined) {
  return { type: 'text', text: desktopImagePlaceholder(alt), marks: [{ type: 'italic' }] };
}

/** Replace every image the phone cannot load with placeholder words, counting them. */
/**
 * A wikilink is an atom node with only attributes (`attrs.label`), so `flattenTiptap`
 * (which must keep matching the desktop's search flatten) drops it: the 2026-12-01 phone
 * run showed `see [[Device Link A]] end` as "see   end". The plain-text preview turns each
 * one into the text `[[label]]` first.
 */
function wikilinksAsText(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  const obj = node as { type?: unknown; attrs?: Record<string, unknown>; content?: unknown };
  if (obj.type === 'wikilink') {
    const label = typeof obj.attrs?.label === 'string' && obj.attrs.label.trim() ? obj.attrs.label : 'link';
    return { type: 'text', text: `[[${label}]]` };
  }
  if (!Array.isArray(obj.content)) return node;
  return { ...obj, content: obj.content.map(wikilinksAsText) };
}

function replaceDesktopImages(node: unknown, parentType: string, counter: { n: number }): unknown {
  if (!node || typeof node !== 'object') return node;
  const obj = node as { type?: unknown; attrs?: Record<string, unknown>; content?: unknown };
  if (obj.type === 'image') {
    const attrs = obj.attrs ?? {};
    if (!isPhoneRenderableImageSrc(attrs.src, attrs['data-attachment-id'])) {
      counter.n += 1;
      const alt = typeof attrs.alt === 'string' ? attrs.alt : null;
      return BLOCK_PARENTS.has(parentType)
        ? { type: 'paragraph', content: [placeholderText(alt)] }
        : placeholderText(alt);
    }
    return node;
  }
  if (!Array.isArray(obj.content)) return node;
  const type = typeof obj.type === 'string' ? obj.type : '';
  return { ...obj, content: obj.content.map((child) => replaceDesktopImages(child, type, counter)) };
}

/**
 * Markdown image syntax whose target the phone cannot load: the codec's
 * `![alt](tsr-att://<attachmentId>)` references, and any other non-https target
 * (a desktop path or asset URL).
 */
const MARKDOWN_IMAGE_RE = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;

function replaceMarkdownDesktopImages(text: string, counter: { n: number }): string {
  return text.replace(MARKDOWN_IMAGE_RE, (whole, alt: string, href: string) => {
    if (isPhoneRenderableImageSrc(href, null)) return whole;
    counter.n += 1;
    return desktopImagePlaceholder(alt);
  });
}

function imagesBanner(n: number): string | null {
  if (n === 0) return null;
  return n === 1
    ? "An image in this version is on the desktop; the phone can't show it here."
    : `${n} images in this version are on the desktop; the phone can't show them here.`;
}

function joinBanners(...parts: (string | null)[]): string | null {
  const kept = parts.filter((p): p is string => !!p);
  return kept.length > 0 ? kept.join(' ') : null;
}

/**
 * Whether a Tiptap JSON body has nothing in it: no non-blank text and no leaf other than a
 * paragraph, heading or hard break (an image, a wikilink or a rule counts). The same rule as
 * the desktop's `versions::is_blank` / `doc_has_substance`. Not JSON → not blank (a v0.1
 * plain-text note has text).
 */
function isBlankTiptap(content: string): boolean {
  let doc: unknown;
  try {
    doc = JSON.parse(content);
  } catch {
    return false;
  }
  const hasSubstance = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return false;
    const n = node as { type?: unknown; text?: unknown; content?: unknown };
    if (typeof n.text === 'string' && n.text.trim()) return true;
    if (Array.isArray(n.content) && n.content.length > 0) return n.content.some(hasSubstance);
    const kind = typeof n.type === 'string' ? n.type : '';
    return !['doc', 'paragraph', 'hardBreak', 'text', 'heading', ''].includes(kind);
  };
  return !!doc && typeof doc === 'object' && !hasSubstance(doc);
}

export function versionBody(
  version: Pick<ObjectVersionResponse, 'content' | 'contentFormat'> & { title?: string | null },
): VersionBody {
  const { content, contentFormat } = version;
  // ADR-0055 Amendment 8: a title alone is a version, so a titled one with no body is not
  // "empty"; only its text is.
  const noText = (): VersionBody => ({
    kind: 'text',
    text: '',
    banner: version.title?.trim() ? 'This version has a title but no text.' : 'This version is empty.',
  });
  if (!content.trim()) return noText();
  // Review r24 (P3): a cleared rich note is stored as an empty Tiptap document, not "", and
  // the same rule applies to it (mirrors the desktop recorder's `is_blank`).
  if (contentFormat !== 'markdown' && isBlankTiptap(content)) return noText();
  const images = { n: 0 };
  if (contentFormat === 'markdown') {
    const text = replaceMarkdownDesktopImages(content, images);
    return {
      kind: 'text',
      text,
      banner: joinBanners('Markdown note, shown as plain text.', imagesBanner(images.n)),
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object') return { kind: 'text', text: content.trim(), banner: null };
  // Images go first, before the parity check and before flattening, so a version the
  // phone shows as plain text still says where its images were instead of dropping
  // them without a word (an image node has no text to flatten).
  const rewritten = JSON.stringify(replaceDesktopImages(parsed, '', images));
  const reasons = unsupportedContentReasons(rewritten);
  if (reasons.length > 0) {
    return {
      kind: 'text',
      text: flattenTiptap(JSON.stringify(wikilinksAsText(JSON.parse(rewritten)))),
      banner: joinBanners(
        `This version has ${reasons.join(' and ')}, shown as plain text. Open it on the desktop to see it as written.`,
        imagesBanner(images.n),
      ),
    };
  }
  return { kind: 'rich', content: images.n > 0 ? rewritten : content, banner: imagesBanner(images.n) };
}

/**
 * Run one history request and turn every way it can end into an outcome. Never
 * throws, like `remoteSearch`: the screen's only job on a failure is to say which
 * sentence applies, and a screen whose only exit is a catch block is how screens hang.
 *
 * `failureOf` classifies whatever `run` threw (the client reads `ApiError`'s status and
 * body into `historyFailureForStatus`). A body that does not parse is `failed`: the
 * desktop answered, but not with a version.
 */
export async function loadHistory<T>(
  run: () => Promise<unknown>,
  parse: (body: unknown) => T | null,
  failureOf: (error: unknown) => HistoryFailure,
  /** Asked first; a reason refuses before `run` is ever called (the cleartext gate). */
  gate?: () => Promise<HistoryFailure | null>,
): Promise<HistoryOutcome<T>> {
  if (gate) {
    const refused = await gate().catch((): HistoryFailure => 'offline');
    if (refused) return { ok: false, reason: refused };
  }
  let body: unknown;
  try {
    body = await run();
  } catch (e) {
    return { ok: false, reason: failureOf(e) };
  }
  const value = parse(body);
  return value === null ? { ok: false, reason: 'failed' } : { ok: true, value };
}

/** What one push of the note reported (`lib/push-one.ts`), as History reads it. */
export type NotePushResult =
  | { kind: 'pushed' }
  | { kind: 'nothing' }
  | { kind: 'conflict'; current: TesseractObject }
  | { kind: 'unreachable' }
  | { kind: 'failed'; error: unknown };

/** What `loadHistoryAfterPush` needs, injected so jest can drive the order. */
export interface HistoryAfterPushDeps<T> {
  /** Whether the pairing that started this load still owns it. */
  isCurrent: () => boolean;
  /** Round 10: the open note's close handshake (body and title saved now, while the
   *  editor is still mounted). True when everything typed is on disk. */
  flush: () => Promise<boolean>;
  /** The cleartext gate (`historyRouteGate`): runs before anything is sent. */
  gate: () => Promise<HistoryFailure | null>;
  /** The note as the phone holds it; null when it isn't on the phone. */
  localState: () => Promise<{ needsPush: boolean } | null>;
  /** Push THIS note only and report what happened (`pushOneNoteNow`). */
  push: () => Promise<NotePushResult>;
  /** `GET /objects/:id/versions`. Never throws. */
  fetch: () => Promise<HistoryOutcome<T>>;
}

/**
 * ADR-0055 amendment 3, round 10: open a note's history so the phone's own edits are in it.
 *
 *   1. The open editor's latest body and title are saved first (the same handshake as
 *      leaving the note). If that fails, History doesn't open: it would show older text as
 *      the current version.
 *   2. The cleartext refusal, before anything is sent.
 *   3. A note with changes the desktop hasn't got (`needs_push`, which includes one created
 *      here and never sent) is pushed, this note only, and the push's own result decides.
 *      A cleared flag is never read as delivery. A 409 is `conflict` with the desktop's row:
 *      nothing local is changed, and the screen offers the choice. No desktop or a failed
 *      push is `not-synced`.
 *   4. History is loaded. A 404 for a note just sent is `not-synced` too; the "update your
 *      desktop" 404 stays for a note the desktop already had.
 */
export async function loadHistoryAfterPush<T>(deps: HistoryAfterPushDeps<T>): Promise<HistoryOutcome<T>> {
  const offline = { ok: false, reason: 'offline' } as const;
  if (!deps.isCurrent()) return offline;
  const flushed = await deps.flush().catch(() => false);
  if (!deps.isCurrent()) return offline;
  if (!flushed) return { ok: false, reason: 'flush-failed' };
  const refused = await deps.gate().catch((): HistoryFailure => 'offline');
  if (!deps.isCurrent()) return offline;
  if (refused === 'cleartext') return { ok: false, reason: 'cleartext' };
  const before = await deps.localState().catch(() => null);
  if (!deps.isCurrent()) return offline;
  const pending = before?.needsPush === true;
  if (pending) {
    if (refused) return { ok: false, reason: 'not-synced' };
    const pushed = await deps.push().catch((error: unknown): NotePushResult => ({ kind: 'failed', error }));
    if (!deps.isCurrent()) return offline;
    switch (pushed.kind) {
      case 'pushed':
      case 'nothing':
        break;
      case 'conflict':
        return { ok: false, reason: 'conflict', current: pushed.current };
      case 'unreachable':
      case 'failed':
        return { ok: false, reason: 'not-synced' };
    }
  } else if (refused) {
    return { ok: false, reason: refused };
  }
  const outcome = await deps.fetch();
  if (!deps.isCurrent()) return offline;
  if (!outcome.ok && outcome.reason === 'not-found' && pending) return { ok: false, reason: 'not-synced' };
  return outcome;
}

/** What a history screen shows, from its query's state. */
export type HistoryScreenState<T> =
  | { kind: 'loading' }
  | { kind: 'error'; reason: HistoryFailure }
  | { kind: 'ready'; value: T };

export function historyScreenState<T>(data: HistoryOutcome<T> | undefined): HistoryScreenState<T> {
  if (!data) return { kind: 'loading' };
  if (!data.ok) return { kind: 'error', reason: data.reason };
  return { kind: 'ready', value: data.value };
}

/** Whether the note screen offers History: only Notes have versions (ADR-0055). */
export function hasVersionHistory(type: string): boolean {
  return type === 'note';
}
