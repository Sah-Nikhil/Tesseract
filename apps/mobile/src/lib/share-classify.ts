import { parseLinkCapture, type ObjectType, type TranscriptionMode } from '@tesseract/shared';

import { wrapPlainText } from './tiptap';
import { captureTranscription, DEFAULT_TRANSCRIPTION_MODE } from './transcription-mode';

// v0.31 (ADR-0048): what a spooled share becomes. Pure, so jest reaches it; the drain
// (`share-drain.ts`) does the I/O.
//
// The Kotlin side (`modules/share-intent/`) only sorts a share into "text" or "file"
// and never decides an Object Type. That decision is here, beside the composer's own
// (`parseLinkCapture`), so a link shared from X and a link typed into the Stream are
// the same capture.

export const SPOOL_FORMAT_VERSION = 1;

/** Same shape `Uuid7` in `ShareSpool.kt` mints and `lib/uuid.ts` produces. */
const UUID_V7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export interface SpoolFile {
  /** Display name from the sharing app, e.g. `report.pdf`. */
  name: string;
  mime: string;
  bytes: number;
  /** Relative to the entry's folder. */
  path: string;
}

/** One `share-inbox/<id>/entry.json`, plus the `dir` URI `ShareSpool.list` adds. */
export interface SpoolEntry {
  v: number;
  id: string;
  sharedAt: number;
  kind: 'text' | 'file';
  text?: string;
  subject?: string;
  /** Typed into the share sheet. Links only. */
  comment?: string;
  file?: SpoolFile;
  sourcePackage?: string;
  dir: string;
}

/** Parses one raw entry, or returns why it cannot be used. A `null` entry is left on
 *  disk by the drain: it is the only copy of what was shared. */
export function parseSpoolEntry(raw: string): { entry: SpoolEntry } | { error: string } {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { error: 'not JSON' };
  }
  if (typeof data !== 'object' || data === null) return { error: 'not an object' };
  const e = data as Record<string, unknown>;

  if (e.v !== SPOOL_FORMAT_VERSION) return { error: `unknown version ${String(e.v)}` };
  if (typeof e.id !== 'string' || !UUID_V7_RE.test(e.id)) return { error: 'bad id' };
  if (typeof e.sharedAt !== 'number' || !Number.isFinite(e.sharedAt)) return { error: 'bad sharedAt' };
  if (typeof e.dir !== 'string' || e.dir.length === 0) return { error: 'no dir' };

  const optionalString = (k: string) => (typeof e[k] === 'string' ? (e[k] as string) : undefined);
  const base = {
    v: SPOOL_FORMAT_VERSION,
    id: e.id,
    sharedAt: e.sharedAt,
    dir: e.dir,
    subject: optionalString('subject'),
    comment: optionalString('comment'),
    sourcePackage: optionalString('sourcePackage'),
  };

  if (e.kind === 'text') {
    if (typeof e.text !== 'string') return { error: 'text entry without text' };
    return { entry: { ...base, kind: 'text', text: e.text } };
  }
  if (e.kind === 'file') {
    const f = e.file as Record<string, unknown> | undefined;
    if (
      !f ||
      typeof f.name !== 'string' ||
      typeof f.mime !== 'string' ||
      typeof f.bytes !== 'number' ||
      typeof f.path !== 'string' ||
      f.path.length === 0 ||
      f.path.includes('/') ||
      f.path.includes('\\')
    ) {
      return { error: 'file entry without a usable file' };
    }
    return {
      entry: { ...base, kind: 'file', file: { name: f.name, mime: f.mime, bytes: f.bytes, path: f.path } },
    };
  }
  return { error: `unknown kind ${String(e.kind)}` };
}

/** What the drain writes for one entry. Mirrors `createCapture`'s input. */
export interface SharePlan {
  id: string;
  type: ObjectType;
  title: string | null;
  /** TipTap JSON for a note, the URL for a bookmark, null for file-backed types. */
  content: string | null;
  comment: string | null;
  createdAt: number;
  /** A file to move into `attachments/` and attach, when the share was a file. */
  attachment: { uri: string; mime: string; name: string } | null;
  /** v0.31: `decode` for shared audio, so the pipeline turns it into the WAV Whisper
   *  takes and then transcribes it like a recorded memo. Null for everything else, and
   *  (v0.31.11) for shared audio in `desktop` mode, which the phone does not transcribe. */
  pendingPipeline: 'decode' | null;
  /** v0.31.11 (ADR-0050): `'desktop_pending'` on a voice note shared in `desktop` mode. */
  transcriptBy: 'desktop_pending' | null;
  /** v0.31.20 (ADR-0050): the mode when the share was drained, written on a voice note so
   *  its transcribe step decides from it. Null for every other type. */
  modeAtCapture: TranscriptionMode | null;
}

const NOTE_TITLE_MAX = 80;

/** `null` means Tesseract has no Object Type for this share (ADR-0004). The manifest
 *  should never let one in; the drain removes such an entry with a log line.
 *
 *  v0.31.11: `mode` is the transcription mode at the time of the drain. It only
 *  matters to a shared voice note, which follows the same rule as a recorded memo. */
export function planShare(entry: SpoolEntry, mode: TranscriptionMode = DEFAULT_TRANSCRIPTION_MODE): SharePlan | null {
  const common = {
    id: entry.id,
    createdAt: entry.sharedAt,
    pendingPipeline: null,
    transcriptBy: null,
    modeAtCapture: null,
  };

  if (entry.kind === 'text') {
    const text = (entry.text ?? '').trim();
    if (!text) return null;
    // The composer's rule, unchanged (v0.18.1): exactly one URL makes a Bookmark.
    const link = parseLinkCapture(text);
    if (link) {
      return {
        ...common,
        type: 'bookmark',
        // Null so the desktop's fetched og:title fills it (v0.18.2).
        title: null,
        content: link.url,
        comment: joinComments(entry.comment, link.comment),
        attachment: null,
      };
    }
    return {
      ...common,
      type: 'note',
      title: text.split('\n')[0]?.slice(0, NOTE_TITLE_MAX) ?? null,
      content: wrapPlainText(text),
      comment: null,
      attachment: null,
    };
  }

  const file = entry.file;
  if (!file) return null;
  const type = objectTypeForMime(file.mime);
  if (!type) return null;
  const transcription = type === 'voice_memo' ? captureTranscription(mode, 'shared') : null;
  return {
    ...common,
    type,
    // A photo gets no title, as from the camera, and neither does a voice
    // note, which is titled from its transcript like a recorded memo. A PDF or a
    // video is usually known by its file name, and the phone has no other title.
    title: type === 'pdf' || type === 'video' ? titleFromFileName(file.name) : null,
    content: null,
    comment: null,
    attachment: { uri: joinUri(entry.dir, file.path), mime: file.mime, name: file.name },
    pendingPipeline: transcription?.pendingPipeline === 'decode' ? 'decode' : null,
    transcriptBy: transcription?.transcriptBy ?? null,
    modeAtCapture: transcription?.modeAtCapture ?? null,
  };
}

/** The file families the share target registers (its `AndroidManifest.xml`; a test in
 *  `scripts/lib/share-manifest.test.ts` keeps the two lists equal). `application/ogg`
 *  is audio: some apps label an Ogg Opus voice note that way. */
export function objectTypeForMime(mime: string): ObjectType | null {
  const m = mime.toLowerCase().split(';')[0]?.trim() ?? '';
  if (m.startsWith('image/')) return 'image';
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/') || m === 'application/ogg') return 'voice_memo';
  return null;
}

/** "Q3 report.final.pdf" → "Q3 report.final". A name that is only an extension keeps
 *  it, so the title is never empty. */
export function titleFromFileName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const dot = trimmed.lastIndexOf('.');
  return dot > 0 ? trimmed.slice(0, dot) : trimmed;
}

/** What the user typed in the sheet first, then the words the sharing app sent around
 *  the link ("Check this out https://…"). */
export function joinComments(typed: string | undefined, surrounding: string | null): string | null {
  const parts = [typed?.trim(), surrounding?.trim()].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join('\n') : null;
}

function joinUri(dir: string, name: string): string {
  return dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
}
