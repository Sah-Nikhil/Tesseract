// Mirrors the canonical SQLite schema in IMPLEMENTATION_PLAN.md 1:1.
// This is what both apps import, and what the sync API (v0.10+) speaks in.

// ADR-0004's fixed enum. v0.17 added the 15th, `custom_canvas` (ADR-0020).
//
// NOTE: this union is compile-time only, and it does NOT constrain JSON arriving
// over HTTP. Runtime enforcement lives in Rust — `commands::objects::OBJECT_TYPES`
// + `validate_object_type`, called by both write funnels. Keep the two in sync.
// (Migration 0007 removed the old `objects.type` CHECK; see its header for why.)
export type ObjectType =
  | 'note' | 'voice_memo' | 'pdf' | 'image' | 'video' | 'bookmark'
  | 'website' | 'canvas_drawing' | 'task' | 'project' | 'contact'
  | 'idea' | 'code_snippet' | 'research_paper' | 'custom_canvas';

export type ObjectSource = 'inbox' | 'note_editor' | 'capture_stream' | 'import';

// v0.13, ADR-0016: per-note stored content format. 'tiptap' (default) = ProseMirror
// JSON; 'markdown' = raw markdown text, edited live through the same TipTap editor
// via a load/save codec (src/lib/markdown.ts). Fixed at creation — ObjectPatch
// deliberately has no way to change it.
export type ContentFormat = 'tiptap' | 'markdown';

/** v0.31.10 (ADR-0049): the `transcript_by` values. v0.31.11 (ADR-0050) adds
 *  `'desktop_pending'`: a memo the phone captured in `desktop` mode and did not
 *  transcribe; the desktop transcribes it once its audio arrives. */
/** v0.37 adds `'mobile_partial'` (phone-local, never pushed): a Phone-mode transcript the engine
 *  stopped early, saved with an "Incomplete" mark until a complete run replaces it. */
export type TranscriptBy = 'mobile_draft' | 'desktop' | 'user' | 'desktop_pending' | 'mobile_partial';

/** v0.31.31 (ADR-0054): one Whisper segment of a voice memo's transcript — about a
 *  sentence, with where it starts and ends in the recording. Stored as JSON in
 *  `objects.transcript_segments` on both apps; their texts, in order, are the
 *  transcript's text. */
export interface TranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

/** v0.37.1 (ADR-0060, 2026-12-10): a memo's transcript as the recognizer wrote it
 *  (`objects.transcript_original`), kept when it holds Devanagari (`hindi-script.ts`). */
export interface TranscriptOriginal {
  text: string;
  segments: TranscriptSegment[] | null;
  /** v0.37.1 round 7 (review B2): the learned spellings that applied to this memo's words when it
   *  was transcribed (normalised Devanagari word → spelling), so a spelling learned or deleted
   *  later never changes it. Absent or null: none. */
  spellings?: Record<string, string> | null;
  /** v0.40: the clean version, one entry per word of `text`: how the word is written, or '' for one
   *  left out. The memo shows it, and `text` stays what was heard. `pending`: how many of the words the
   *  desktop's AI model has gone over so far. Written by whichever device transcribed the memo
   *  (`ai::cleanup`, `cleanup.ts`). With one, `text` may be English. Absent or null: none. */
  clean?: { words: string[]; pending?: number } | null;
}

/** v0.31.31: a word the keyword half of a search matched. `prefix` is the FTS5 prefix
 *  rule (`"meet"*` also finds "meeting"); otherwise the word must match whole. */
export interface MatchTerm {
  text: string;
  prefix: boolean;
}

/** v0.31.11 (ADR-0050): who transcribes a memo recorded on the phone. Stored in the
 *  desktop's `config.json` (`transcriptionMode`), served on `/health`, mirrored on the
 *  phone.
 *
 *  v0.37.2 (ADR-0061): two values. The third, `'both'` (the phone drafts, the desktop
 *  finalises, ADR-0049), is retired: a stored or received `'both'` reads as `'phone'`
 *  (`normalizeTranscriptionMode`), which is the migration every Both user gets. */
export const TRANSCRIPTION_MODES = ['phone', 'desktop'] as const;
export type TranscriptionMode = (typeof TRANSCRIPTION_MODES)[number];

/** v0.37.2: the retired value, still written by older builds (a phone's stored setting, its
 *  queued memos' `transcription_mode_at_capture`, an older desktop's `config.json`). */
export const RETIRED_TRANSCRIPTION_MODE = 'both';

/** v0.37.2 (ADR-0061): a mode as read from storage or the wire. `'both'` is `'phone'`;
 *  anything else that is not a mode is null, for the caller to default. */
export function normalizeTranscriptionMode(raw: unknown): TranscriptionMode | null {
  if (raw === RETIRED_TRANSCRIPTION_MODE) return 'phone';
  return TRANSCRIPTION_MODES.find((m) => m === raw) ?? null;
}

export interface TesseractObject {
  id: string;
  type: ObjectType;
  title: string | null;
  aiTitle: string | null;
  aiSummary: string | null;
  content: string | null;
  source: ObjectSource;
  createdAt: number;
  modifiedAt: number;
  primaryCollectionId: string | null;
  // v0.19.4 (ADR-0024): the user pressed Pin. Sync ignores this Object entirely.
  // Narrowed in v0.19.4 — filing and tagging used to write it too, which is what made
  // it unavoidable. `setPinned` is now its only writer.
  pinned: boolean;
  // v0.19.4 (ADR-0024): the user chose this Object's Collection by hand. Sync won't
  // re-file it, and that is ALL this stops — it still feeds centroids, still gets tag
  // suggestions, still gets arranged by its box. Cleared when the Object leaves the
  // Collection, which is what hands it back to Sync. Desktop-only, like `boxPlaced`.
  filedByUser?: boolean;
  // v0.19.1 (ADR-0023): the user pinned this card inside its Collection box, so the
  // box holds its position and sizes around it instead of flowing it into the grid.
  // Desktop-only — a box is an Inbox rendering (D14) and mobile has no canvas, so
  // mobile rows simply never carry it.
  boxPlaced?: boolean;
  listPinned: boolean;    // UI pin-to-top in the note list (v0.2) — unrelated to Sync
  canvasId: string | null;
  canvasX: number | null;
  canvasY: number | null;
  deletedAt: number | null;   // set = in Trash (ADR-0014); null = active
  aiEnrichedBy: 'mobile_draft' | 'desktop' | null;   // v0.12: which pass produced ai_title/ai_summary/draft tags
  contentFormat: ContentFormat;   // v0.13, ADR-0016
  // v0.16.1: recorded length in ms, set by the phone on a Voice Memo capture and
  // pushed with it. null for every other Object Type, and for memos recorded before
  // the column existed (deliberately not backfilled — see 0006_duration.sql).
  durationMs: number | null;
  // v0.31.10 (ADR-0049): who wrote a voice memo's transcript. 'mobile_draft' is the
  // phone's short-window draft, which the desktop re-transcribes and replaces with a
  // 'desktop' one; 'user' is reserved for an edited transcript (no editor yet). NULL
  // is final: a transcript from before v0.31.10, the phone's full window, or none.
  // v0.31.11 (ADR-0050): 'desktop_pending' is a memo the phone left for the desktop.
  // Optional so a row from an older desktop, which never sends it, still parses.
  // v0.31.31: 'user' is written by an edit on either app.
  transcriptBy?: TranscriptBy | null;
  // v0.31.31 (ADR-0054): the transcript's Whisper segments, from whichever device made
  // the transcript (or the desktop's timing job for an older memo). null when there are
  // none: an edited transcript, a memo from before v0.31.31, any other Object Type.
  // Optional so a row from an older desktop still parses.
  transcriptSegments?: TranscriptSegment[] | null;
  // v0.37 (review of 2026-12-09, N-a): the version of a 'user' transcript's words (when they
  // were last edited, on either device), served on the pull and the push answer for a voice
  // memo whose transcript is the user's. The phone stores it and sends it back with its
  // pushes, so a later unrelated push cannot carry older words over a newer edit. Absent from
  // an older desktop and on every other row.
  transcriptVersion?: number;
  // v0.37.1 (ADR-0060, 2026-12-10): what the recognizer wrote, in its own script, for a voice
  // memo whose transcript held Devanagari (`objects.transcript_original`). `content` and
  // `transcriptSegments` show it in the Vault's Hindi script; each device re-derives them from
  // this. Absent (or null) means none: an English memo, an older desktop, any other type.
  transcriptOriginal?: TranscriptOriginal | null;
  // v0.37.1 round 8: the stored original no longer matches the words (a peer that knows nothing of
  // originals, or of this memo's, sent other words). The original is kept, never deleted, but
  // nothing is derived from it: the memo shows its words as they came. Sent and served as `true`
  // with a `null` original; absent = false. A later explicit original clears it.
  transcriptOriginalStale?: boolean;
  // v0.37.1 round 4 (ADR-0060, 2026-12-12): the user's kept edit of the transcript and which of
  // edit and original the memo shows (null = the edit, 'original'). Served for every voice memo
  // (null included) by a v0.37.1 desktop; absent from older ones.
  transcriptUserEdit?: string | null;
  transcriptView?: 'original' | null;
  // v0.37.2: why the desktop could not transcribe this voice memo — the reason of its newest
  // transcribe job while that job has failed for good (`objects.desktop_transcribe_error`,
  // desktop migration 0035), else null. Desktop-owned: served on the pull and the push answer,
  // never sent by the phone, and ignored by the desktop if a push carries it. A phone that left
  // the memo to the desktop shows it instead of "Waiting for the desktop to transcribe".
  // Optional: an older desktop never sends it (the phone keeps what it has).
  desktopTranscribeError?: string | null;
  // v0.15 Part A2: present only on `GET /objects` sync-pull payloads
  // (`list_since_core`'s enriched response) — absent (not present as a key at all,
  // `serde`'s `skip_serializing_if`) on every other TesseractObject-returning
  // response (desktop UI IPC, PATCH/POST conflict's `current` row). `tags`, when
  // present, is always the object's full current tag set (empty array if
  // untagged, never omitted) so a pull can fully reconcile a tag removal, not
  // just additions.
  tags?: Tag[];
  extTask?: { status: string; dueDate: number | null } | null;
  extContact?: { email: string | null; phone: string | null; handle: string | null } | null;
  // v0.18.2: `object_ext_bookmark` — the user's own remark about a link, distinct
  // from its title and from the fetched og:title. Unlike extTask/extContact above,
  // this is attached on EVERY read path that renders a bookmark (get_object,
  // list_canvas_objects, the sync pull), because cards and the Inspector both show
  // it — see models.rs's note on the bug class that motivated it.
  // v0.40.4: `pageDescription` and `picturePath` (an absolute path; `convertFileSrc` it) come
  // only from the desktop's `list_timeline`; the sync pull never sends them.
  extBookmark?: { comment: string | null; pageDescription?: string | null; picturePath?: string | null } | null;
  // v0.20.2: absolute path to this Object's image attachment, for list rows that
  // draw a thumbnail rather than a type glyph. `image` Objects only, and only on the
  // paths that feed the Folder view (collection members, tag members, timeline) —
  // everywhere else it is absent. Pass it through `convertFileSrc` before using it as
  // an `<img src>`; it is a filesystem path, not a URL.
  thumbnailPath?: string | null;
}

// Input for create_object. The Rust core owns id/timestamps/defaults.
// v0.3: optional canvas placement for objects captured directly on a Canvas.
// v0.13: contentFormat is optional — omitted ⇒ 'tiptap' (every pre-v0.13 caller
// keeps working unchanged).
export type NewObject = Pick<TesseractObject, 'type' | 'title' | 'content' | 'source'> & {
  canvasId?: string | null;
  canvasX?: number | null;
  canvasY?: number | null;
  contentFormat?: ContentFormat;
};

// Partial update for update_object. A missing field is left unchanged.
export interface ObjectPatch {
  title?: string | null;
  content?: string | null;
  listPinned?: boolean;   // v0.2: pin-to-top of the note list (NOT the Sync pin)
}

export interface Attachment {
  id: string;
  objectId: string;
  filePath: string;           // stored Vault-relative in the DB (v0.3, ADR-0009); the API resolves it to an absolute path for the desktop UI
  mimeType: string | null;
  extractedText: string | null;   // OCR/caption text (v0.5, ADR-0001)
  createdAt: number;
}

export interface Collection {
  id: string;
  name: string;
  createdBy: 'user' | 'sync';
  createdAt: number;
  canvasBox: { x: number; y: number; w: number; h: number } | null;
  // v0.19.4 (ADR-0024): may Sync propose tags for Objects filed into this Collection?
  // Per-Collection override of the Vault-wide `suggestTagsForFiled`; both must be on.
  // Optional so mobile rows, which never carry it, still satisfy the type.
  suggestTags?: boolean;
  // v0.20: position on the Folder view's Quick Open shelf, or null/absent if this
  // Collection isn't on it. Dense and 0-based among shelf members. Optional for the
  // same reason as `suggestTags` — mobile has no `collections` table at all.
  quickOpenRank?: number | null;
  // v0.24.9: the user arranges this box, not `layout_box`. Deliberately not called
  // "pinned" — CONTEXT.md reserves Pinning for Objects and for claims Sync must
  // respect; this one's audience is the layout engine. See migration 0016's header.
  // Optional for the same reason as the two above: mobile has no `collections` table.
  layoutLocked?: boolean;
  // v0.46 (ADR-0065): the Collection whose box this one's sits inside: a part of a project.
  // Its `name` is "Tesseract · Marketing"; `boxName` gives the part alone.
  partOf?: string | null;
}

/** What a Collection's box says on the Canvas: inside its project's box, the part is enough. */
export const boxName = (c: Pick<Collection, 'name' | 'partOf'>) =>
  (c.partOf && c.name.split(' · ').slice(1).join(' · ')) || c.name;

// One bar of an Object-Type histogram. Shared by v0.17's Custom Canvas preview and
// v0.20's Collection card, which render it as the same TypeIcon+count chip.
export interface TypeCount {
  type: ObjectType;
  count: number;
}

// v0.9 D7/D8 revision: 'search_results'/'saved_search' never became real rows —
// the search board is client-only and "saving" files into a real Collection
// instead (CONTEXT.md "File as Collection").
// v0.17 (ADR-0020): 'custom' joins 'inbox' — a named freeform surface that is
// itself an Object, mapped 1:1 by `object_ext_canvas`. 'inbox' remains the one
// Sync-managed Canvas (ADR-0003); Sync never touches a 'custom' one.
export interface Canvas {
  id: string;
  kind: 'inbox' | 'custom';
  name: string | null;
  sceneJson: string | null;   // native (non-Object) Excalidraw elements + appState (v0.3, D4)
  createdAt: number;
}

// An Object as rendered on a Canvas: the row plus its primary attachment file
// path (for image/pdf cards), if any. (v0.3)
export interface CanvasObject extends TesseractObject {
  attachmentPath: string | null;
}

export type RelationshipType = 'relatedTo' | 'partOf' | 'blocks' | 'duplicateOf' | 'mentions';
export type RelationshipOrigin = 'manual_wikilink' | 'manual_canvas_arrow' | 'manual_picker' | 'ai_insight';

// Peer Object summary joined onto a Relationship row so the Inspector doesn't need
// a second round trip per row (v0.6).
export interface RelationshipPeer {
  id: string;
  title: string | null;
  aiTitle: string | null;
  type: ObjectType;
}

export interface Relationship {
  id: string;
  fromObjectId: string;
  toObjectId: string;
  type: RelationshipType;
  origin: RelationshipOrigin;
  createdAt: number;
  peer: RelationshipPeer;
}

export type TieStrength = 'strong' | 'medium' | 'weak';

// v0.44: a Relationship as the Inbox draws it: a stored one (`approved`), or one that was found and
// waits for approval (`pending`, a `relationship_suggestion` Insight). `id` stays the same when a
// found one is approved. `oneWay` false also means the direction isn't known.
export interface InboxTie {
  id: string;
  status: 'pending' | 'approved';
  byHand: boolean;          // made by the user: no bulk action touches it
  from: string;
  to: string;
  type: RelationshipType;
  strength: TieStrength;
  oneWay: boolean;
  kind: string;             // one or two words: "Money", "Led to"
  reason: string | null;
}

// What `inbox_ties` sends: null on a Relationship from before v0.44, or made by hand. The desktop
// fills it in from the type (`tieDefaults`).
export interface StoredTie extends Omit<InboxTie, 'strength' | 'oneWay' | 'kind'> {
  strength: TieStrength | null;
  oneWay: boolean | null;
  kind: string | null;
}

// Outgoing + incoming edges for an Object's Inspector (v0.6). `incoming` is the
// Backlinks panel required by ROADMAP v0.6 — no separate backlinks-only surface.
export interface RelationshipList {
  outgoing: Relationship[];
  incoming: Relationship[];
}

// v0.6 adds manual CRUD; the row existed since v0.1, written only by Sync's
// tag-suggestion pass until now.
export interface Tag {
  id: string;
  name: string;
}

// v0.8: a tag + usage count — global (Tag browser) or scoped to one Collection
// (a folder's tag-subfolder histogram, D1).
export interface TagCount {
  id: string;
  name: string;
  count: number;
}

// v0.8 D1: a Collection plus its member count and tag histogram — one row per
// Folder-tree entry, its tags become subfolders.
export interface CollectionSummary extends Collection {
  memberCount: number;
  tags: TagCount[];
  // v0.20: the type histogram over the same members `memberCount` counts, so these
  // always sum to it. Drives a Collection card's glyphs.
  typeCounts: TypeCount[];
}

// v0.8: the whole Folder tree in one round trip.
export interface FolderOverview {
  collections: CollectionSummary[];
  unfiledCount: number;
}

// v0.8: an Object plus its tags, for folder/tag content lists that render tag
// chips per row without a round trip per card.
export interface ObjectWithTags extends TesseractObject {
  tags: Tag[];
}

export type InsightKind =
  | 'duplicate' | 'relationship_suggestion' | 'collection_suggestion' | 'tag_duplicate'
  | 'import_placement' | 'collection_tag';

// Payload shapes per kind (v0.7 D4-D6). `collection_suggestion` never fires this
// phase (detector deferred, see docs/plans/v0.7-insights.md scope) so it has none.
export interface DuplicatePayload {
  objectIds: [string, string];
  similarity: number;
  space: 'text' | 'image';
}

export interface RelationshipSuggestionPayload {
  from: string;
  to: string;
  suggestedType: RelationshipType;
  similarity: number;
  evidence: string[];
  // v0.44: what the Inbox's line says. Absent on suggestions from before it.
  strength?: TieStrength;
  oneWay?: boolean;
  kind?: string;
  reason?: string;
}

export interface TagDuplicatePayload {
  tagIds: [string, string];
  counts: Record<string, number>;
  defaultSurvivorId: string;
}

// v0.13 D8: one per imported folder-Collection per import batch (not per note —
// a 1000-note vault must not create 1000 insight cards). Approve pins every listed
// object (ADR-0002-consistent "manual placement confirmed"); dismiss leaves them
// unpinned but still counts as reviewed for the Sync gate (D9).
export interface ImportPlacementPayload {
  batchId: string;
  collectionId: string;
  collectionName: string;
  objectIds: string[];
}

// v0.20.6 (ADR-0031): Sync filed these Objects into a Collection whose name is not
// yet a Tag on them. Batched one card per Collection, like `import_placement` and for
// the same reason. Approving stamps the Collection Tag on every listed Object;
// dismissing writes a Tag opt-out per pair, so the answer survives the next Sync run
// (the dedupe key cannot — it covers the object set, which grows).
//
// User filing needs no payload and no card: it stamps the Tag outright. Only Sync's
// own filings arrive here, because a Collection is defined by its shared Tags and
// Sync writing that Tag back would let its next pass read its own guess as evidence.
export interface CollectionTagPayload {
  collectionId: string;
  collectionName: string;
  objectIds: string[];
}

export interface Insight {
  id: string;
  kind: InsightKind;
  payload: unknown;   // discriminate on `kind`, then narrow to the payload types above
  dedupeKey: string;  // v0.7: canonical suggestion identity — dismissed keys are never re-suggested
  status: 'pending' | 'approved' | 'dismissed';
  createdAt: number;
}

// Input for `approve_insight`. Which fields matter depends on the insight's kind —
// see docs/plans/v0.7-insights.md §5.2.
export interface ApproveInsightOptions {
  action?: 'link' | 'merge';       // duplicate
  survivorId?: string;             // duplicate (merge) + tag_duplicate
  type?: RelationshipType;         // relationship_suggestion override
}

export interface Tombstone {
  objectId: string;
  purgedAt: number;
}

// v0.9: the shared FilterSpec engine (D4) — Tag/Collection/Type lists are
// OR-within their own list; a date range is inclusive on both ends when present.
export interface FilterSpec {
  tags?: string[];
  collections?: string[];
  types?: ObjectType[];
  dateFrom?: number | null;
  dateTo?: number | null;
}

export interface SearchResults {
  results: TesseractObject[];
  vectorUsed: boolean; // false = keyword-only mode (embedding slot not installed)
  /** v0.31.31: for each result the keyword half found, the words it matched (by id).
   *  A result found only by meaning or by a tag has no entry. Optional so an older
   *  desktop's answer still parses. */
  keywordMatches?: Record<string, MatchTerm[]>;
}

// v0.13: emitted as the "obsidian-import-progress" Tauri event, throttled ~250ms.
export interface ImportProgress {
  phase: 'scanning' | 'notes' | 'links' | 'attachments' | 'done';
  done: number;
  total: number;
  currentFile: string | null;
}

// v0.13: `import_obsidian_vault`'s return value, and the Settings summary dialog's
// data shape.
export interface ImportSummary {
  batchId: string;
  notesImported: number;
  collectionsCreated: number;
  tagsApplied: number;
  attachmentsCopied: number;
  linksResolved: number;
  linksUnresolved: number;
  filesSkipped: number;
  // v0.14 D5: loose (unreferenced) vault images imported as image Objects.
  imagesImported: number;
}

// ---------------------------------------------------------------------------
// v0.17 — Custom Canvas (ADR-0020)
// ---------------------------------------------------------------------------

/// One step of the server-computed breadcrumb chain. `objectId` is null for the
/// root (the Inbox has no host Object).
export interface CanvasCrumb {
  objectId: string | null;
  name: string;
}

/// `get_custom_canvas` — everything the CustomCanvas screen needs to render its
/// chrome. The breadcrumb is computed server-side by walking
/// `objects.canvas_id -> object_ext_canvas.canvas_id -> object_id` upward, so a
/// deep link from Search lands with a correct trail.
export interface CustomCanvasView {
  canvas: Canvas;
  hostObject: TesseractObject;
  breadcrumb: CanvasCrumb[];
  /** Nesting level of this canvas: 1 = hosted on the Inbox. Capped at 2 (D13). */
  depth: number;
}

/// A Custom Canvas card's live preview, derived at query time and never stored
/// (D5 — a cached raster would need invalidating on every child edit).
/// Keyed by the HOST OBJECT's id, not the canvas id: the Inbox only ever has the
/// host Objects in hand (`objects.canvas_id` points at the *parent* canvas).
export interface CanvasPreview {
  objectId: string;
  childCount: number;
  typeCounts: TypeCount[];
  /** Absolute path to the first child image's attachment, if any. */
  coverAttachmentPath: string | null;
  /** Up to 3 child titles, for the compact grid rendering. */
  sampleTitles: string[];
}
