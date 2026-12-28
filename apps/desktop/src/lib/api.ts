// The ONLY file that calls `invoke`. One typed wrapper per Tauri command.
import { invoke } from "@tauri-apps/api/core";
import { trackNoteWrite } from "./noteWrites";
import type { TimelineEntry } from "./timelineBuckets";
import type {
  ApproveInsightOptions,
  Attachment,
  Canvas,
  CanvasObject,
  CanvasPreview,
  Collection,
  CustomCanvasView,
  FilterSpec,
  FolderOverview,
  ImportSummary,
  Insight,
  NewObject,
  ObjectPatch,
  ObjectType,
  ObjectVersionResponse,
  ObjectVersionSummary,
  ObjectWithTags,
  Relationship,
  RelationshipList,
  RelationshipType,
  RelationshipOrigin,
  SearchResults,
  StoredTie,
  Tag,
  TagCount,
  TesseractObject,
  ThirdPartyLicences,
} from "@tesseract/shared";
import type { TranscriptionMode } from "./transcriptionMode";
import type { MemoCleanup, HindiScript, PartialAcceptAfter } from "@tesseract/shared";

export const vaultStatus = () => invoke<boolean>("vault_status");

// v0.14.5: first-run's AI-storage step travels alongside the Vault path — `aiDir`
// is `null` for the AppData default, `"{vault}\ai"`, or a fully custom folder.
// v0.43.1: so does the main view, which the app opens on as soon as the Vault exists. `null` leaves it.
export const chooseVault = (path: string | null, aiDir: string | null = null, mainView: MainView | null = null) =>
  invoke<string>("choose_vault", { path, aiDir, mainView });

/** v0.43: what a Vault already in a folder has stored. `aiDir: null` is the app data folder, and
 *  `speechLanguages: null` a question it never answered. */
export interface ExistingVault {
  aiDir: string | null;
  speechLanguages: string[] | null;
  memoCleanup: MemoCleanup;
  keepRunning: boolean;
}
/** `null` for a folder that is not a Vault; rejects for one that can't be read. Creates nothing. */
export const inspectVault = (path: string) => invoke<ExistingVault | null>("inspect_vault", { path });

export const createObject = (input: NewObject) =>
  invoke<TesseractObject>("create_object", { input });

export const getObject = (id: string) =>
  invoke<TesseractObject>("get_object", { id });

/** Fix round 7 (review r6, P3-1): Rust's own answer for a missing Object (`fetch_one`'s
 *  `"not found"`), exactly — not any error that happens to contain those words (an IPC
 *  "command get_object not found" is a failure, not a deletion). */
export const isNotFound = (e: unknown): boolean => e === "not found" || (e instanceof Error && e.message === "not found");

export const listObjects = (objectType?: string) =>
  invoke<TesseractObject[]>("list_objects", { objectType: objectType ?? null });

/** `base` (v0.36 review P2-1): `contentHash` of the stored body this content was typed on.
 *  With it, Rust refuses a content write over a body the phone changed since
 *  (`NOTE_CHANGED_ELSEWHERE`); without it, the old behaviour. */
export const updateObject = (id: string, patch: ObjectPatch, base?: string) => {
  if (patch.content === undefined) return invoke<TesseractObject>("update_object", { id, patch, base: base ?? null });
  // Fix round 7 (review r6, P1-1): a restore waits for every body write in flight. Fix round
  // 10: and is refused if one of them fails (`command`: a Rust write whose rejection means its
  // text didn't land).
  return trackNoteWrite(id, invoke<TesseractObject>("update_object", { id, patch, base: base ?? null }), { command: true });
};

/** v0.36 review (P2-1): the refusal of a based save. Mirrors
 *  `commands::objects::NOTE_CHANGED_ELSEWHERE`. */
export const NOTE_CHANGED_ELSEWHERE = "note-changed-elsewhere";
export const isNoteChangedElsewhere = (e: unknown): boolean => String(e).includes(NOTE_CHANGED_ELSEWHERE);

// v0.35 (ADR-0055): a Note's version history. The same shapes the phone reads from
// `GET /objects/:id/versions[/:versionId]` (`packages/shared/src/api.ts`).
export const listNoteVersions = (id: string) =>
  invoke<ObjectVersionSummary[]>("list_note_versions", { id });
export const getNoteVersion = (id: string, versionId: string) =>
  invoke<ObjectVersionResponse>("get_note_version", { id, versionId });
/** Called when the user leaves a Note, after its pending save has landed. Resolves to
 *  whether a version was recorded. */
export const checkpointNoteVersion = (id: string) => invoke<boolean>("checkpoint_note_version", { id });
/** v0.36 (ADR-0055 Amendment 4): keep desktop typing a refused save couldn't write as a
 *  version labelled Desktop; the note keeps the phone's text. Resolves to the version id,
 *  or null when nothing was recorded (blank, or the same as the newest version). */
export const recordDraftVersion = (id: string, content: string) =>
  invoke<string | null>("record_draft_version", { id, content });
/** v0.36 (ADR-0055 Amendment 5a): leaving the Notes editor with "Changed on your phone" up.
 *  One call: Rust checkpoints the stored (phone's) text, then writes the typing over it. */
/** Fix round 20 (review r19, P2): `expected` — hashes (`contentHash`) of the bodies this keep may
 *  replace; Rust refuses it (`note-changed-elsewhere`, nothing written) when the stored body is
 *  none of them. Omitted: unconditional. */
export const keepDesktopTyping = (id: string, patch: ObjectPatch, expected?: string[]) =>
  trackNoteWrite(id, invoke<KeptTyping>("keep_desktop_typing", { id, patch, expected: expected ?? null }), { command: true });
/** Fix round 6: the row as written, and the version holding the text it replaced (the
 *  phone's), for ADR-0055 Amendment 6's "Use phone's version instead". */
export interface KeptTyping {
  object: TesseractObject;
  phoneVersionId: string | null;
}
/** Keeps the current content as a `restore` version, then writes the old one through
 *  the normal update path. The caller unmounts the editor first (`runRestore`).
 *  Fix round 8: also returns the id of the version it kept of the replaced text (null when
 *  nothing was replaced), read in the restore's own transaction. */
export const restoreNoteVersion = (id: string, versionId: string, opId: string | null = null) =>
  invoke<RestoredNote>("restore_note_version", { id, versionId, opId });

// v0.36 fix round 9 (review r8): what became of a restore the frontend gave up waiting for
// (`src-tauri/src/note_ops.rs`). `cancel_note_op` stops it if it hasn't started (an id not yet
// seen is recorded as cancelled, so a command arriving later with it writes nothing and fails
// with `NOTE_OP_CANCELLED`), and returns the op's state either way. In memory only: a restart
// empties it, and ends every command the old process had in flight. Fix round 10: restores
// only (`note_op_status` is gone; a save's answer always arrives, plan § Failure model).
export type NoteOpState =
  | { state: "running" }
  | { state: "done"; result: unknown }
  | { state: "failed"; error: string }
  | { state: "cancelled" };
export const cancelNoteOp = (opId: string) => invoke<NoteOpState>("cancel_note_op", { opId });
/** Mirrors `note_ops::NOTE_OP_CANCELLED`. */
export const NOTE_OP_CANCELLED = "note-op-cancelled";
/** A fresh op id for a restore. */
export const newOpId = (): string => crypto.randomUUID();
export interface RestoredNote {
  object: TesseractObject;
  replacedVersionId: string | null;
}

// v0.31.31: save a voice memo's transcript as the user edited it. One paragraph per
// non-empty line; the memo's title is never touched, and the transcript becomes the
// user's (`transcriptBy: 'user'`), which nothing automatic overwrites (ADR-0049).
export const setMemoTranscript = (id: string, text: string) =>
  invoke<TesseractObject>("set_memo_transcript", { id, text });

// v0.37.1 round 6 (ADR-0060, 2026-12-13): learned spellings. The corrections a memo edit makes
// that look like spelling fixes (asked before the save, while the memo shows its derived
// Latin); a yes stores one for new memos; Settings lists and deletes them (the delete syncs).
export interface LearnedSpelling {
  word: string;
  latin: string;
}
export const memoSpellingSuggestions = (id: string, text: string) =>
  invoke<LearnedSpelling[]>("memo_spelling_suggestions", { id, text });
export const learnSpelling = (word: string, latin: string) => invoke<null>("learn_spelling", { word, latin });
export const forgetSpelling = (word: string) => invoke<null>("forget_spelling", { word });
export const listLearnedSpellings = () => invoke<LearnedSpelling[]>("list_learned_spellings");

// v0.37.1 round 4 (ADR-0060, 2026-12-12): which of an edited Hindi memo's kept edit and its
// original it shows. Nothing is replaced; the choice syncs.
export const setTranscriptView = (id: string, view: "edit" | "original") =>
  invoke<TesseractObject>("set_transcript_view", { id, view });

// v0.37 (ADR-0058, 2026-12-08): "Transcribe again" on an incomplete memo — the desktop's own
// Whisper on the recording the phone uploaded. The job replaces the cut-short words and
// clears the Incomplete mark; errors when the recording isn't on the desktop yet.
export const transcribeMemoAgain = (id: string) => invoke<void>("transcribe_memo_again", { id });

// --- Timings for older memos (v0.31.31, ADR-0054, `memo_timings`) ---

/** Before a run: how many memos, how much audio, about how long. */
export interface TimingsPreview {
  memos: number;
  audioSeconds: number;
  estimatedSeconds: number;
}

/** One run, counted from its `segment_memo` jobs. */
export interface TimingsProgress {
  startedAt: number;
  total: number;
  /** Memos that got timings. */
  timed: number;
  /** Done without timings; each job row keeps the reason. */
  skipped: number;
  failed: number;
  active: boolean;
}

export interface TimingsCancelled {
  removed: number;
  timed: number;
}

export const memoTimingsPreview = () => invoke<TimingsPreview>("memo_timings_preview");
export const startMemoTimings = () => invoke<{ memos: number }>("start_memo_timings");
export const memoTimingsProgress = () => invoke<TimingsProgress | null>("memo_timings_progress");
export const cancelMemoTimings = () => invoke<TimingsCancelled>("cancel_memo_timings");

// v0.8.5: soft delete (moves to Trash, 15-day window) — same command, same
// signature, since v0.1; only the server-side behavior changed (ADR-0014 D1/D2).
export const deleteObject = (id: string) =>
  invoke<void>("delete_object", { id });

export const saveAttachment = (
  objectId: string,
  bytes: number[],
  mime: string,
) => invoke<Attachment>("save_attachment", { objectId, bytes, mime });

// v0.13 D12: attachments for a note's markdown codec (tsr-att: resolution) and any
// other attachment-listing surface — wraps the Rust `list_for_object_core`.
export const listAttachments = (objectId: string) =>
  invoke<Attachment[]>("list_attachments", { objectId });
/** v0.40.4: opens an Object's PDF, video or other file in the computer's own program for it. */
export const openAttachment = (objectId: string) => invoke<void>("open_attachment", { objectId });

// v0.20 follow-up: "Copy image" in the lightbox's right-click menu. Takes the
// *absolute file path*, not the `convertFileSrc` URL — Rust reads and decodes the
// file itself, so no pixels cross the IPC boundary.
export const copyImageToClipboard = (path: string) =>
  invoke<void>("copy_image_to_clipboard", { path });

// --- Drawings: their picture, its reading, and their photos (v0.39, ADR-0057) ---

/** v0.39: what `get_object` adds for a Canvas Drawing (fix round 2 contract, reviews R6/R15):
 *  - `drawingReading`: the vision model's raw reply (`Words:` … `Shows:` …), only when the stored
 *    picture was drawn from the current scene; null otherwise.
 *  - `drawingReadingPending`: a reading of the current scene is expected but not stored yet (no
 *    picture, an outdated one, or one not read yet). False when the captioning model isn't
 *    installed, or the reading failed.
 *  - `drawingReadingFailed`: reading the current picture failed for good (pending is then false).
 *  All absent (or null/false) for every other Object Type. */
export interface DrawingReadingFields {
  drawingReading?: string | null;
  drawingReadingPending?: boolean;
  drawingReadingFailed?: boolean;
}
export type DrawingObject = TesseractObject & DrawingReadingFields;

/** v0.39 fix round 3 (contract A, reviews r2 F9/F16): Rust emits this whenever a drawing's
 *  reading may have changed — a picture stored, a caption done or failed, a failed caption
 *  queued again, a late photo stored. An open Drawing editor asks for its reading again. */
export const DRAWING_READING_CHANGED = "drawing-reading-changed";
export interface DrawingReadingChangedEvent {
  id: string;
}

/** The same `get_object`, typed with the drawing's reading (v0.39). */
export const getDrawing = (id: string) => invoke<DrawingObject>("get_object", { id });

/** A drawing that needs a new picture, with the shape fingerprint the picture must carry. */
export interface DrawingNeedingPicture {
  id: string;
  fingerprint: string;
}

/** v0.39: every live drawing whose picture is missing or older than its shapes. */
export const drawingsNeedingPicture = () => invoke<DrawingNeedingPicture[]>("drawings_needing_picture");

/** v0.39: the fingerprint to render for, or null when the stored picture is current (or the
 *  drawing has nothing live to read). */
export const drawingNeedsPicture = (id: string) => invoke<string | null>("drawing_needs_picture", { id });

/** v0.39 fix round 1 (review P2-7): what to draw — the stored scene and the fingerprint Rust
 *  took from it, in one DB snapshot — or null when the stored picture is current (or the drawing
 *  has nothing live to read). The picture is drawn from exactly this `content` and saved under
 *  exactly this `fingerprint`. */
export const drawingPictureSource = (id: string) =>
  invoke<{ fingerprint: string; content: string } | null>("drawing_picture_source", { id });

/** v0.39: store a rendered picture. `false`: the drawing changed since `fingerprint` was
 *  taken, nothing was written (the next leave or startup pass renders it again). */
export const saveDrawingPicture = (id: string, fingerprint: string, bytes: number[]) =>
  invoke<boolean>("save_drawing_picture", { id, fingerprint, bytes });

/** v0.39: store one photo dropped into a drawing (Excalidraw's `fileId`); a `fileId` already
 *  stored is a no-op. Tracked like a body write, so a quit waits for it even after the editor
 *  has gone. */
export const saveDrawingFile = (drawingId: string, fileId: string, mimeType: string, bytes: number[]) =>
  trackNoteWrite(drawingId, invoke<void>("save_drawing_file", { drawingId, fileId, mimeType, bytes }), {
    command: true,
  });

/** A stored drawing photo; `filePath` is absolute (read it through `convertFileSrc`). */
export interface DrawingFile {
  fileId: string;
  mimeType: string;
  filePath: string;
}

/** v0.39: a drawing's stored photos. */
export const drawingFiles = (drawingId: string) => invoke<DrawingFile[]>("drawing_files", { drawingId });

/** v0.39 fix round 5: the bytes of an image file dropped on the Drawing editor from the OS
 *  (Tauri hands such a drop over as paths). Rust reads only an image file of at most 64 MB. */
export const readDroppedPhoto = (path: string) => invoke<ArrayBuffer>("read_dropped_photo", { path });

// --- Canvas (v0.3) ---

export const getInbox = () => invoke<Canvas>("get_inbox");

export const listCanvasObjects = (canvasId: string) =>
  invoke<CanvasObject[]>("list_canvas_objects", { canvasId });

// v0.20.4: `[x, y]` for a card about to be created with no viewport to aim with.
// Same Rust function the phone's own arrivals land through — see `defaultSpot`.
export const nextSpawnSpot = (canvasId: string) =>
  invoke<[number, number]>("next_spawn_spot", { canvasId });

export const listCollections = () =>
  invoke<Collection[]>("list_collections");

export const updateObjectPosition = (id: string, x: number, y: number) =>
  invoke<void>("update_object_position", { id, x, y });

export const saveCanvasScene = (canvasId: string, sceneJson: string) =>
  invoke<void>("save_canvas_scene", { canvasId, sceneJson });

export const createCollection = (
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
) => invoke<Collection>("create_collection", { name, x, y, w, h });

export const updateCollectionBounds = (
  id: string,
  x: number,
  y: number,
  w: number,
  h: number,
) => invoke<void>("update_collection_bounds", { id, x, y, w, h });

export const renameCollection = (id: string, name: string) =>
  invoke<void>("rename_collection", { id, name });

// v0.24.9: the two items on a box's right-click menu.
// `relayoutCollection` arranges the box now and runs *through* a lock — a click the
// user just made outranks a preference they set earlier. `setCollectionLayoutLocked`
// freezes what is there; it deliberately does not tidy on the way in, or the
// arrangement you locked would be the one you lost.
export const relayoutCollection = (id: string) => invoke<void>("relayout_collection", { id });

export const setCollectionLayoutLocked = (id: string, locked: boolean) =>
  invoke<void>("set_collection_layout_locked", { id, locked });

// v0.20: the Folder view's Quick Open shelf. Adding appends to the end — ordering is
// the drag's job, not the menu item's. Both are idempotent.
export const setCollectionQuickOpen = (id: string, on: boolean) =>
  invoke<void>("set_collection_quick_open", { id, on });

/** Commits a whole drag-reorder at once, on drop — not one move per hover. */
export const reorderQuickOpen = (orderedIds: string[]) =>
  invoke<void>("reorder_quick_open", { orderedIds });

export const assignToCollection = (
  objectId: string,
  collectionId: string | null,
) => invoke<void>("assign_to_collection", { objectId, collectionId });

// --- Choosing a box for a loose note (v0.48, ADR-0067) ---

export interface BoxChoice {
  objectId: string;
  /** The boxes that suit it, best first, each with the boxes inside it, best first. */
  boxes: { id: string; parts: string[] }[];
}

export const boxChoices = () => invoke<BoxChoice[]>("box_choices");

/** "It belongs in no box": not asked again, nor filed by Sync, until its words change. */
export const leaveLoose = (objectId: string, leave: boolean) => invoke<void>("leave_loose", { objectId, leave });

// --- Checking a whole group of notes at once (v0.49) ---

/** Notes that look like one thing. With a `boxId` they have a box already that nobody has checked, and
 *  `inBox` says which of them are in it. */
export interface NoteGroup {
  id: string;
  boxId: string | null;
  name: string;
  /** An existing box they may belong in. */
  suggestedBox: string | null;
  /** The one that fits the group least comes first. */
  notes: { objectId: string; inBox: boolean }[];
}
/** Rust's own record of what an answer changed: handed back as it came. */
export type GroupUndo = unknown;

export const groupCards = () => invoke<NoteGroup[]>("group_cards");

/** `noteIds` belong together, `left` stay loose. `into`: an existing box. `name`: of a new box, or a new one for the
 *  group's own (`null` keeps it). Rust makes and places a new box. */
export const answerGroup = (a: { boxId: string | null; noteIds: string[]; left: string[]; into: string | null; name: string | null }) =>
  invoke<{ collectionId: string; undo: GroupUndo }>("answer_group", a);

export const refuseGroup = (boxId: string | null, noteIds: string[]) => invoke<{ undo: GroupUndo }>("refuse_group", { boxId, noteIds });

export const undoGroupAnswer = (undo: GroupUndo) => invoke<void>("undo_group_answer", { undo });

// --- Custom Canvas (v0.17, ADR-0020) ---

// Creates all three rows in one transaction: the `canvases` row (kind='custom'),
// the host Object (type='custom_canvas') on `parentCanvasId`, and the 1:1
// `object_ext_canvas` mapping. Rejects with "CANVAS_DEPTH_LIMIT" past depth 2 (D13).
export const createCustomCanvas = (
  name: string,
  parentCanvasId: string,
  x: number,
  y: number,
) => invoke<CanvasObject>("create_custom_canvas", { name, parentCanvasId, x, y });

// The breadcrumb chain is computed server-side (walking canvas_id -> host object
// upward), so a deep link from Search lands with a correct trail.
export const getCustomCanvas = (objectId: string) =>
  invoke<CustomCanvasView>("get_custom_canvas", { objectId });

// Writes `objects.title` AND `canvases.name` in one transaction — they must not diverge.
export const renameCustomCanvas = (objectId: string, name: string) =>
  invoke<void>("rename_custom_canvas", { objectId, name });
/** v0.31.1: the Custom Canvas Object owning a canvas; `null` for the Inbox or a trashed host. */
export const canvasHostObject = (canvasId: string) =>
  invoke<string | null>("canvas_host_object", { canvasId });

// D5: previews are derived live and never stored (a cached raster would need
// invalidating on every child edit). Keyed by HOST OBJECT id — the Inbox only ever
// has host Objects in hand, since `objects.canvas_id` points at the *parent* canvas.
// Batched: one call for every canvas card on the board, not N+1.
export const canvasPreviews = (objectIds: string[]) =>
  invoke<CanvasPreview[]>("canvas_previews", { objectIds });

// D7: a standalone todo card is a real `task` Object. (A checklist *inside* a text
// card is Tiptap TaskList nodes and creates no Objects at all — ADR-0001.)
export const setTaskStatus = (objectId: string, status: string) =>
  invoke<void>("set_task_status", { objectId, status });

// Trash rows for the children of a trashed Custom Canvas — `list_trash` hides them
// so one canvas delete is one row, and this expands that row on demand.
export const listCanvasTrashChildren = (objectId: string) =>
  invoke<TesseractObject[]>("list_canvas_trash_children", { objectId });

export const createCanvasObject = (
  input: NewObject,
  bytes: number[] | null,
  mime: string | null,
) => invoke<CanvasObject>("create_canvas_object", { input, bytes, mime });

// Native import: Rust copies files from disk into the Vault (no IPC bytes).
export const importFilesToVault = (
  paths: string[],
  canvasId: string,
  baseX: number,
  baseY: number,
) =>
  invoke<CanvasObject[]>("import_files_to_vault", {
    paths,
    canvasId,
    baseX,
    baseY,
  });

// --- Sync (v0.4) ---

export interface SyncSummary {
  embedded: number;
  filed: number;
  newClusters: number;
  loose: number;
  pinnedUntouched: number;
  named: number;              // v0.5: clusters given real names
  tagged: number;             // v0.5: objects that gained tags
  generativeSkipped: boolean; // v0.5: generative model not installed
  collectionsCleaned: number; // v0.8 D6: empty sync-created Collections swept
  /**
   * v0.19.5: Inbox Objects Sync could not see, because their text embedding hasn't
   * been written yet. They are counted in NONE of the numbers above — not `loose`,
   * not `filed` — so without this one a stalled embedding drain is indistinguishable
   * from an empty vault.
   */
  awaitingEmbedding: number;
}

export interface ModelStatus {
  llamaServerInstalled: boolean;
  // v0.28: the audio slot's runtime, downloaded separately from llama-server.
  whisperServerInstalled: boolean;
  textModelInstalled: boolean;
  textModelDir: string;
  serverDir: string;
  serverFilename: string;
  // v0.14.5: resolved AI root (config override or app_data_dir) — shown in
  // Settings' AI storage row.
  aiRootDir: string;
}

// v0.13 D9: rejects with the exact string "UNREVIEWED_IMPORTS:<n>" when pending
// `import_placement` insights exist and the flag isn't passed — Board.tsx's sync
// gate dialog parses that string out of the rejection.
export const runSync = (allowUnreviewedImports?: boolean) =>
  invoke<SyncSummary>("run_sync", { allowUnreviewedImports });

export const setPinned = (id: string, pinned: boolean) =>
  invoke<void>("set_pinned", { id, pinned });

// v0.19.4 (ADR-0024): per-Collection tag-suggestion switch, ANDed with the Vault-wide
// `suggestTagsForFiled` setting.
export const setCollectionSuggestTags = (id: string, suggest: boolean) =>
  invoke<void>("set_collection_suggest_tags", { id, suggest });

// v0.17.2 (ADR-0022): fetch a Bookmark's og:title + og:image NOW, rather than
// queueing a `fetch_link_preview` job — the card menu's "Refresh preview" wants a
// result (or an error) from the click that was just made. Also the retry path when
// the automatic job failed, and the only way in with the Settings switch off.
// Rejects with a plain string ("no title or image metadata at that URL", an HTTP
// status, a transport error) which the caller surfaces as a toast.
export const refreshLinkPreview = (objectId: string) =>
  invoke<void>("refresh_link_preview", { objectId });

// v0.18.2: the user's own remark about a link (`object_ext_bookmark.comment`) — a
// real field, not the title. `null`/blank deletes the row, so "has a comment" stays
// one condition everywhere. Bumps `modified_at`, so it rides the sync pull like any
// other content edit.
export const setBookmarkComment = (objectId: string, comment: string | null) =>
  invoke<void>("set_bookmark_comment", { objectId, comment });

export const modelStatus = () => invoke<ModelStatus>("model_status");

// --- Model manager (v0.5) ---

export interface SlotModelInfo {
  id: string;
  label: string;
  sizeMb: number;
  installed: boolean;
}

export interface SlotInfo {
  slot: string; // "text" | "generative" | "captioning" | "image" (v0.7.5) | "audio" (v0.28)
  dir: string;
  models: SlotModelInfo[];
}

export interface DownloadProgress {
  slot: string;
  modelId: string;
  file: string;
  downloaded: number;
  total: number;
  done: boolean;
  error: string | null;
}

export const listSlots = () => invoke<SlotInfo[]>("list_slots");

// v0.40: the languages the user speaks and the speech models that go with them. These models are
// not rows of `listSlots`: which of them matter follows from the languages.
export interface LanguageModelInfo {
  language: string;
  name: string;
  /** The language is one of the user's, so setup lists the model. */
  needed: boolean;
  slot: string;
  model: SlotModelInfo;
}

export interface SpeechModelsStatus {
  /** `speechLanguages` when it was answered, else English and the languages of the Vault's memos. */
  languages: string[];
  /** Languages with a model of their own on this machine; Whisper writes every other. */
  models: LanguageModelInfo[];
}

export const speechModelsStatus = () => invoke<SpeechModelsStatus>("speech_models_status");

export const downloadModel = (slot: string, modelId: string) =>
  invoke<void>("download_model", { slot, modelId });

// Fetches the llama-server binary at runtime (the pinned, hash-checked llama.cpp
// Windows Vulkan build, `ai/catalog.rs`) into {ai_root}/bin/llama.
// Progress arrives on "model-download-progress" keyed slot="server".
export const downloadLlamaServer = () => invoke<void>("download_llama_server");

// v0.28 (ADR-0044): fetches whisper.cpp's whisper-server into {ai_root}/bin/whisper —
// since one-tap AI setup the pinned cuBLAS build on an NVIDIA machine, the CPU build
// elsewhere, each checked against its sha256 before it is unpacked.
// Progress arrives on "model-download-progress" keyed slot="server".
export const downloadWhisperServer = () => invoke<void>("download_whisper_server");

export const deleteModel = (slot: string, modelId: string) =>
  invoke<void>("delete_model", { slot, modelId });

// Abort an in-flight download (a model, or the llama-server binary keyed
// slot="server", modelId="llama-server"). Rust stops at the next chunk, discards
// the partial file, and the download_* promise rejects with an "aborted" error.
export const cancelDownload = (slot: string, modelId: string) =>
  invoke<void>("cancel_download", { slot, modelId });

// --- One-tap AI setup (Windows) ---
//
// The desktop's model bundle (missing runtimes + each slot's recommended model) as one
// app-lifetime install in Rust (`ai/setup.rs`), shared by first run and Settings. It
// keeps running when the screen that started it goes away. The per-file progress
// still arrives on "model-download-progress", so each Settings row shows its own bar.

export type AiSetupItemState =
  | "installed"
  | "waiting"
  | "downloading"
  | "verifying"
  | "done"
  | "failed"
  | "stopped";

export interface AiSetupItem {
  /** `"{slot}:{id}"`, the progress-channel key — e.g. `"server:llama-server"`. */
  key: string;
  kind: "runtime" | "model";
  slot: string;
  id: string;
  label: string;
  bytes: number;
  remaining: number;
  state: AiSetupItemState;
  error: string | null;
}

export type AiSetupPhase = "idle" | "running" | "stopping" | "done" | "failed" | "stopped";

export interface AiSetupStatus {
  /** False where no AI engines are pinned for the machine (an Intel Mac). */
  supported: boolean;
  phase: AiSetupPhase;
  items: AiSetupItem[];
  remainingBytes: number;
  neededBytes: number;
  freeBytes: number | null;
  runDownloaded: number;
  runTotal: number;
  current: string | null;
  error: string | null;
}

export const AI_SETUP_EVENT = "ai-setup-status";
export const aiSetupStatus = () => invoke<AiSetupStatus>("ai_setup_status");
/** v0.43: what the bundle would download into a folder, before there is a Vault. */
export type SetupEstimate = Pick<AiSetupStatus, "remainingBytes" | "neededBytes" | "freeBytes"> & {
  /** Something is not installed yet, even if it has all been downloaded. */
  pending: boolean;
};
/** `null` where one-tap setup is not available. */
export const aiSetupEstimate = (aiDir: string | null, languages: string[]) =>
  invoke<SetupEstimate | null>("ai_setup_estimate", { aiDir, languages });
/** Starts, resumes or retries; returns at once. Rejects with the reason (disk space). */
export const startAiSetup = () => invoke<AiSetupStatus>("start_ai_setup");
export const stopAiSetup = () => invoke<AiSetupStatus>("stop_ai_setup");

export const pendingJobsCount = () => invoke<number>("pending_jobs_count");

// --- Relationships & tags (v0.6) ---

export const createRelationship = (
  from: string,
  to: string,
  type: RelationshipType,
  origin: RelationshipOrigin,
) => invoke<Relationship>("create_relationship", { from, to, type, origin });

export const deleteRelationship = (id: string) =>
  invoke<void>("delete_relationship", { id });

export const updateRelationshipType = (id: string, type: RelationshipType) =>
  invoke<void>("update_relationship_type", { id, type });

export const listRelationships = (objectId: string) =>
  invoke<RelationshipList>("list_relationships", { objectId });

/** v0.42: every live Object, Collection and Relationship in the Vault, small enough to draw. */
export type VaultGraph = {
  /** Null until the Inbox has first been opened: reading the graph never creates it. */
  inboxId: string | null;
  objects: Array<{
    id: string;
    type: ObjectType;
    /** What `titleFor` shows, worked out in Rust so no Note body crosses IPC. At most 240
     *  characters, ending in "…" when cut. */
    label: string;
    /** The surface it is placed on: the Inbox, or a Custom Canvas's `hostedCanvasId`. */
    canvasId: string | null;
    primaryCollectionId: string | null;
    /** The surface this Object hosts (a Custom Canvas), else null. */
    hostedCanvasId: string | null;
  }>;
  collections: Array<{ id: string; name: string }>;
  /** Each stored row once; both ends are always in `objects`. */
  relationships: Array<Omit<Relationship, "peer">>;
};

export const vaultGraph = () => invoke<VaultGraph>("vault_graph");

// D2: diffs the note's current wikilink targets against its manual_wikilink edges.
/** v0.35 Amendment 3: the Notes whose wikilinks still need reconciling (`lib/linkDrain.ts`). */
export const listPendingLinkReconciles = () => invoke<string[]>("list_pending_link_reconciles");
/** Reconcile a pending Note's links and take it off the list, only if `expected*` is still its
 *  stored body ("applied"); otherwise nothing changes ("stale"). */
export const reconcilePendingLinks = (
  noteId: string,
  targetIds: string[],
  expectedContent: string | null,
  expectedFormat: string,
) =>
  invoke<"applied" | "stale">("reconcile_pending_links", { noteId, targetIds, expectedContent, expectedFormat });

/** v0.35 (R5-5): `expectedContent`/`expectedFormat` are the body the targets were parsed
 *  from; Rust applies the diff only if that is still the stored body, else answers
 *  "stale" and changes nothing. */
export const reconcileWikilinks = (
  noteId: string,
  targetIds: string[],
  expectedContent: string | null,
  expectedFormat: string,
) => invoke<"applied" | "stale">("reconcile_wikilinks", { noteId, targetIds, expectedContent, expectedFormat });

export const listTags = () => invoke<Tag[]>("list_tags");

export const listObjectTags = (objectId: string) =>
  invoke<Tag[]>("list_object_tags", { objectId });

export const addTag = (objectId: string, name: string) =>
  invoke<Tag>("add_tag", { objectId, name });

export const removeTag = (objectId: string, tagId: string) =>
  invoke<void>("remove_tag", { objectId, tagId });

// --- Ties on the Inbox (v0.44) ---

/** What an answer changed, as it was before. Only `count` is for the screen: hand the rest back whole. */
export type TieUndo = { count: number } & Record<string, unknown>;
/** Every Relationship and every pending `relationship_suggestion` with both ends on the Inbox. */
export const inboxTies = () => invoke<StoredTie[]>("inbox_ties");
/** Approve found ties, as approving their Insights does. One already answered elsewhere is skipped. */
export const approveTies = (ids: string[]) => invoke<TieUndo>("approve_ties", { ids });
/** Deny or remove found ties for good: they are never suggested again. One made by hand is left alone. */
export const removeTies = (ids: string[]) => invoke<TieUndo>("remove_ties", { ids });
/** Undo either: puts the rows back exactly as they were. */
export const restoreTies = (undo: TieUndo) => invoke<void>("restore_ties", { undo });

// --- Insights (v0.7) ---

export const listInsights = () => invoke<Insight[]>("list_insights");

export const pendingInsightsCount = () =>
  invoke<number>("pending_insights_count");

export const approveInsight = (id: string, options: ApproveInsightOptions) =>
  invoke<void>("approve_insight", { id, options });

export const dismissInsight = (id: string) =>
  invoke<void>("dismiss_insight", { id });

// Manual re-scan from the Insights screen. Resolves with the number of newly
// inserted pending insights.
export const rescanInsights = () => invoke<number>("rescan_insights");

// --- Filing System (v0.8) ---

export const listCollectionsWithCounts = () =>
  invoke<FolderOverview>("list_collections_with_counts");

export const listCollectionMembers = (
  collectionId: string | null,
  tagId: string | null,
) => invoke<ObjectWithTags[]>("list_collection_members", { collectionId, tagId });

// D2: same write path as a Canvas drag (assign_to_collection); place_object_in_box
// is a position nicety since Folder view has no drag gesture to derive one from.
export const mergeCollections = (loserId: string, survivorId: string) =>
  invoke<void>("merge_collections", { loserId, survivorId });

export const deleteCollection = (id: string, unpinMembers: boolean) =>
  invoke<void>("delete_collection", { id, unpinMembers });

export const placeObjectInBox = (objectId: string, collectionId: string | null) =>
  invoke<void>("place_object_in_box", { objectId, collectionId });

export const listTagsWithCounts = () => invoke<TagCount[]>("list_tags_with_counts");

export const listTagMembers = (tagId: string) =>
  invoke<ObjectWithTags[]>("list_tag_members", { tagId });

export const renameTag = (id: string, name: string) =>
  invoke<Tag>("rename_tag", { id, name });

export const mergeTags = (loserId: string, survivorId: string) =>
  invoke<void>("merge_tags", { loserId, survivorId });

export const deleteTag = (id: string) => invoke<void>("delete_tag", { id });

// --- Re-tag what you choose (v0.31.23, `sync::retag`) ---
//
// Each chosen Object gets one `suggest_tags` job; the background drain redoes its AI
// tags one Object at a time, without holding Sync. Tags you added or imported,
// Collection Tags, opt-outs and pinned Objects are never touched. Replaces v0.14's
// `retag_collection` and v0.19.6's `retag_vault`, which ran in one go under Sync's lock.

/** Which Objects a run covers (`sync::retag::RetagScope`). */
export type RetagScope =
  | { kind: "everything" }
  | { kind: "createdWithinDays"; days: number }
  | { kind: "lastChanged"; count: number }
  | { kind: "collection"; collectionId: string }
  | { kind: "objects"; ids: string[] };

/** How many Objects a scope covers (only those the tag pass may tag), and the timing. */
export interface RetagPreview {
  objects: number;
  /** The last run's own timing, else the measured 3.6 s. */
  secondsPerObject: number;
}

export interface RetagQueued {
  objects: number;
  /** Named ids (Search, Timeline, a card) that can't be tagged and got no job. */
  skipped: number;
}

/** One run's progress, counted from its jobs. `active: false` is the last run, ended. */
export interface RetagProgress {
  startedAt: number;
  total: number;
  done: number;
  failed: number;
  active: boolean;
}

export interface RetagCancelled {
  removed: number;
  done: number;
}

export const retagPreview = (scope: RetagScope) => invoke<RetagPreview>("retag_preview", { scope });

/** Rejects with "generative model not installed". */
export const startRetag = (scope: RetagScope) => invoke<RetagQueued>("start_retag", { scope });

export const retagProgress = () => invoke<RetagProgress | null>("retag_progress");

export const cancelRetag = () => invoke<RetagCancelled>("cancel_retag");

// --- Trash (v0.8.5) ---

export const listTrash = () => invoke<TesseractObject[]>("list_trash");

export const restoreObject = (id: string) => invoke<TesseractObject>("restore_object", { id });

// D7: immediate purge, bypasses the 15-day window — the caller must confirm strongly.
export const purgeObjectNow = (id: string) => invoke<void>("purge_object_now", { id });

// --- Search & Timeline (v0.9) ---

// D10: fast keyword-only lookup for the live Spotlight-style dropdown.
export const quickSearch = (query: string, limit: number) =>
  invoke<TesseractObject[]>("quick_search", { query, limit });

// D3/D10: full hybrid (FTS5 + vector RRF) search for the Search screen's board.
export const runSearch = (query: string, filter: FilterSpec, limit: number) =>
  invoke<SearchResults>("run_search", { query, filter, limit });

export const listTimeline = (filter: FilterSpec, before: number | null, limit: number) =>
  invoke<TesseractObject[]>("list_timeline", { filter, before, limit });

/** v0.40.4: the creation time and type of every Object under the filter, newest first. */
export const timelineEntries = (filter: FilterSpec) => invoke<TimelineEntry[]>("timeline_entries", { filter });

export const addSearchHistory = (query: string) => invoke<void>("add_search_history", { query });

export const listSearchHistory = () => invoke<string[]>("list_search_history");

// --- Desktop backend/infra (v0.10) ---

export interface VaultConfig {
  vaultPath: string;
  vaultId: string | null;
  serverEnabled: boolean;
  serverPort: number;
  // v0.21 (ADR-0032) removed `apiToken`. A credential is a `devices` row now — see
  // `listDevices`/`revokeDevice` below. Don't re-add it: the Rust struct no longer
  // emits the field, so a declaration here would type as `string | null` and always
  // read `undefined`.
  backupRetention: number;
  theme: "dark" | "light" | "system";
  // v0.47 (ADR-0066): sort the Inbox again when something changed, not only on Sync. Default false.
  organiseByItself: boolean;
  // v0.17.2 (ADR-0022): fetch a pasted bookmark's title + thumbnail automatically.
  // Default true. Off leaves queued jobs pending rather than cancelling them, so
  // switching it back on previews everything pasted meanwhile.
  fetchLinkPreviews: boolean;
  // v0.24.11 (ADR-0039): may a preview be fetched from an address on this machine or
  // this network (loopback, RFC1918, unique-local, link-local, or the CGNAT range
  // Tailscale uses)? Default FALSE. Public URLs are unaffected either way — a public
  // URL doesn't resolve to a private address — so this only ever governs self-hosted
  // bookmarks, and the reason it is off is that a bookmark can arrive from a phone.
  allowPrivateLinkPreviews: boolean;
  // v0.19.4 (ADR-0024): may Sync suggest tags for Objects the user filed by hand?
  // Default true — filing shouldn't cost you the AI. Per-Collection override lives on
  // the Collection itself (`suggestTags`).
  suggestTagsForFiled: boolean;
  // v0.14 D2: frontmatter keys mapped to tags on import (default ["group",
  // "project","area","category","topic"]); empty list disables mapping.
  importTagKeys: string[];
  // v0.14.5: root for AI artifacts (models/, bin/) — null means the AppData
  // default; otherwise `{vault}\ai` or a fully custom folder.
  aiDataDir: string | null;
  // v0.16 D1: keyboard-shortcut OVERRIDES only (action id → combo). Absent rows
  // fall back to `SHORTCUTS`' defaults in src/lib/shortcuts.ts; `{}` = all defaults.
  shortcuts: Record<string, string>;
  // v0.19.7 D2/D8 (ADR-0026): does ✕ hide to the tray instead of quitting? Default
  // false. Windows-only in the UI (D17) — on macOS the app already survives its last
  // window closing. NOTE the asymmetry with launch-at-startup, which is deliberately
  // NOT here: that one is OS state and lives in the registry / LaunchAgent, read via
  // `@tauri-apps/plugin-autostart`. See ADR-0026.
  closeToTray: boolean;
  // v0.19.7 D9/D10: start hidden in the tray at login. Inert unless autostart is on.
  startMinimized: boolean;
  // v0.19.7 D4: has the one-time "still running in the tray" notification fired?
  // Written by the Rust close handler, not by any control.
  closeToTrayNoticeShown: boolean;
  // v0.19.7 D2b: has the user been *asked* whether ✕ should keep the app running?
  // Set by FirstRun either way it was left, or by the prompt on the first Phone sync
  // enable — whichever comes first. Distinct from closeToTrayNoticeShown: this one
  // records the question, that one records the after-the-fact explanation.
  closeToTrayPromptShown: boolean;
  // v0.20.5: notify when a background job fails for good. Defaults on — shipping it
  // off would preserve the exact silence the phase exists to end. The rail badge is
  // NOT gated on this: off means "stop interrupting me", not "stop telling me".
  notifyJobFailures: boolean;
  // v0.21 D11 (ADR-0032): how many phones may hold a live credential at once.
  // Checked before the approval prompt is raised. Lowering it revokes nothing.
  maxDevices: number;
  // v0.21 D14: may a phone reach this Vault over the local network when Tailscale
  // isn't available? Defaults ON, and while it is on that path is UNENCRYPTED —
  // anyone able to intercept traffic on the network reads the sync and can lift a
  // token. Off makes the server bind the Tailscale address alone and skip mDNS, so
  // the port isn't present on the LAN at all. v0.22 encrypts it (see ADR-0033).
  allowLanFallback: boolean;
  // v0.30.7: how a canvas frames itself when it opens. "readable" fits everything
  // but never zooms out past `canvasReadableZoom` (centred); "all" is v0.19.8's
  // plain fit. Default "readable" at 0.75.
  canvasOpenMode: CanvasOpenMode;
  canvasReadableZoom: number;
  // v0.42.1: the screen the app opens on and the first in the sidebar; the other one has
  // no sidebar entry. Read it through `mainViewOf` (`lib/mainView.ts`).
  mainView: MainView;
  // v0.31.11 (ADR-0050): who transcribes a memo recorded on the phone. Default
  // "phone" (v0.37.2, ADR-0061: "both" is retired and read as "phone"). The phone can change it too (`PUT /settings/transcription-mode`), which
  // arrives here as `SETTINGS_CHANGED_EVENT`.
  transcriptionMode: TranscriptionMode;
  // v0.37 (ADR-0058, 2026-12-08): when an incomplete phone transcript is kept as it is.
  // Vault-level like `transcriptionMode`; the phone can change it too.
  partialAcceptAfter: PartialAcceptAfter;
  // v0.37.1 (ADR-0060, 2026-12-10): the script a Hindi transcript is shown in, "latin" (the
  // default) or "devanagari". Vault-level; the phone can change it too.
  hindiScript: HindiScript;
  // v0.40: the AI level: how much a memo transcribed here is tidied. Default "balanced". A memo from the phone
  // follows the phone's own.
  memoCleanup: MemoCleanup;
  // v0.40: the languages the user speaks; null = never answered. Read the effective ones from
  // `speechModelsStatus().languages`.
  speechLanguages: string[] | null;
  // v0.35 (ADR-0055): days of Note version history kept — 7, 30, 90, 365, or null for
  // forever. Default 30.
  versionHistoryDays: number | null;
}

/** v0.30.7: see `VaultConfig.canvasOpenMode`. */
export type CanvasOpenMode = "readable" | "all";

/** v0.42.1: see `VaultConfig.mainView`. */
export type MainView = "inbox" | "graph";

/** v0.31.11: see `VaultConfig.transcriptionMode`. */
export type { TranscriptionMode };

export interface SettingsPatch {
  serverEnabled?: boolean;
  serverPort?: number;
  maxDevices?: number; // v0.21 D11, ADR-0032
  allowLanFallback?: boolean; // v0.21 D14 — changing this rebinds the server
  backupRetention?: number;
  theme?: "dark" | "light" | "system";
  fetchLinkPreviews?: boolean; // v0.17.2, ADR-0022
  organiseByItself?: boolean; // v0.47, ADR-0066
  allowPrivateLinkPreviews?: boolean; // v0.24.11, ADR-0039
  suggestTagsForFiled?: boolean; // v0.19.4, ADR-0024
  importTagKeys?: string[];
  // v0.16: replaces the whole override map — `{}` means "reset all to defaults".
  shortcuts?: Record<string, string>;
  closeToTray?: boolean; // v0.19.7 D2, ADR-0026
  startMinimized?: boolean; // v0.19.7 D9
  closeToTrayNoticeShown?: boolean; // v0.19.7 D4
  closeToTrayPromptShown?: boolean; // v0.19.7 D2b
  notifyJobFailures?: boolean; // v0.20.5
  canvasOpenMode?: CanvasOpenMode; // v0.30.7 — anything else is refused
  canvasReadableZoom?: number; // v0.30.7 — clamped to 0.2–1 in Rust
  mainView?: MainView; // v0.42.1 — anything else is refused
  transcriptionMode?: TranscriptionMode; // v0.31.11, ADR-0050 — anything else is refused
  partialAcceptAfter?: PartialAcceptAfter; // v0.37 — anything else is refused
  hindiScript?: HindiScript; // v0.37.1 — anything else is refused; re-derives every Hindi memo
  memoCleanup?: MemoCleanup; // v0.40 — anything else is refused; memos transcribed here from then on
  speechLanguages?: string[]; // v0.40 — an unknown code or an empty list is refused
  versionHistoryDays?: number | null; // v0.35, ADR-0055 — 7/30/90/365 or null; anything else is refused
}

export const getSettings = () => invoke<VaultConfig>("get_settings");

/** v0.31.11: `config.json` was changed by something other than this screen (today:
 *  the phone setting the transcription mode). Re-read `getSettings` on it. */
export const SETTINGS_CHANGED_EVENT = "settings-changed";

/** v0.35 (ADR-0055 amendment): the phone restored a version of a Note; the payload is the
 *  Note's id. Mirrors `server::handlers::NOTE_VERSIONS_CHANGED_EVENT`. */
export const NOTE_VERSIONS_CHANGED_EVENT = "note-versions-changed";

/** v0.36: a phone write changed these Objects (or what a screen draws for them: tags,
 *  attachments, relationships, filing). Sent by every HTTP write route after its database
 *  guard is released, and only when something really changed. An empty `ids` means
 *  "Objects changed, ids unknown" (a phone-started Sync). Mirrors
 *  `server::announce::OBJECTS_CHANGED_EVENT`; `lib/objectsChanged.ts` handles it. */
export const OBJECTS_CHANGED_EVENT = "objects-changed";
export interface ObjectsChangedEvent {
  ids: string[];
}

/** v0.36 fix round 4: a close (✕, ✕ to the tray, tray Quit, the updater's restart) is held
 *  until the editors have saved; answer with `finishClose(seq)`. Mirrors
 *  `close::CLOSE_REQUESTED_EVENT`. Fix round 13: Rust runs one close at a time; a request that
 *  arrives while one runs is announced (with its own seq) only once that one has ended. */
export const CLOSE_REQUESTED_EVENT = "close-requested";
export interface CloseRequestedEvent {
  seq: number;
  mode: "hide" | "close" | "quit" | "restart";
}
/** Carry out the running close `seq`. `false`: `seq` isn't the running close (stale — the
 *  fallback took it, or showing the window ended its hide); nothing happened. */
export const finishClose = (seq: number) => invoke<boolean>("finish_close", { seq });
/** v0.36 fix round 5: `App.tsx` listens for `close-requested` now; until this is called,
 *  Rust closes at once (nobody would answer). */
export const closeListenerReady = () => invoke<void>("close_listener_ready");
/** Fix round 11: a Close/Quit/Restart is being handled here (saves awaited, maybe a question):
 *  Rust's fallback must not force it. Mirrors `close::close_ack`. */
export const closeAck = (seq: number) => invoke<boolean>("close_ack", { seq });
/** Fix round 11: "Don't quit" — drop the running close (the next queued one then starts).
 *  Mirrors `close::cancel_close`. */
export const cancelClose = (seq: number) => invoke<boolean>("cancel_close", { seq });
/** Fix round 13: the updater's restart, queued like any close. Mirrors `close::request_restart`. */
export const requestRestart = () => invoke<void>("request_restart");
/** Fix round 16 (full pass C, P2-1): the running close/quit/restart `seq` still waits for saves or
 *  asks; bring a hidden or minimized window back and focus it. Mirrors `close::reveal_for_close`. */
export const revealForClose = (seq: number) => invoke<boolean>("reveal_for_close", { seq });
/** Fix round 14 (review r13, P3-1): stop the model servers before the updater's `install()` (on
 *  Windows it ends the process itself, skipping `RunEvent::Exit`). Mirrors
 *  `prepare_update_install` in `lib.rs`; does nothing elsewhere. */
export const prepareUpdateInstall = () => invoke<void>("prepare_update_install");
/** v0.36 (ADR-0055 Amendment 6): the window was shown again (tray Open, second launch).
 *  Mirrors `close::WINDOW_SHOWN_EVENT`. */
export const WINDOW_SHOWN_EVENT = "window-shown";

/** v0.36 review (P3-2): the phone dismissed an insight (payload: its id). Mirrors
 *  `server::handlers::INSIGHTS_CHANGED_EVENT`. */
export const INSIGHTS_CHANGED_EVENT = "insights-changed";

/** v0.30.2: whether the phone-sync listener is actually bound — `serverEnabled` is
 *  what was asked for, this is what happened. `error` is set while it keeps failing
 *  (Rust retries on its own; nothing here needs to). */
export interface ServerStatus {
  running: boolean;
  error: string | null;
}
export const getServerStatus = () => invoke<ServerStatus>("server_status");
export const SERVER_STATUS_EVENT = "server-status";

/** This machine's Tailscale address, or null when Tailscale isn't up. Its own command
 *  so Settings can show it without minting a pairing code. */
export const getTailscaleAddr = () => invoke<string | null>("tailscale_addr");

export const updateSettings = (patch: SettingsPatch) =>
  invoke<VaultConfig>("update_settings", { patch });

// Launch at startup (v0.19.7, ADR-0026) deliberately has NO entry in this file.
// It is not a Tauri command of ours and not a `SettingsPatch` field: the OS owns
// that state, and `StartupSection.tsx` calls `@tauri-apps/plugin-autostart`'s
// `isEnabled`/`enable`/`disable` directly. Windows' Task Manager → Startup apps and
// macOS' System Settings → Login Items both change it behind the app's back with no
// event to observe, so anything cached here would confidently display the wrong
// state. Always ask; never mirror.

// --- AI storage location (v0.14.5) ---

// Dedicated command (not part of SettingsPatch — heavy side effects: shuts down
// every running AI host, moves multi-GB files). `path: null` resets to the
// AppData default. On failure, existing files are left in place and the config
// is not written — the caller should suggest deleting + re-downloading models
// into the new folder as a fallback.
export const setAiDataDir = (path: string | null) =>
  invoke<VaultConfig>("set_ai_data_dir", { path });

// --- Pairing + devices (v0.21, ADR-0032) ---

// D3 as amended by v0.21: one scan bootstraps both transports (Tailscale/LAN
// addresses), a Vault-identity sanity check (vaultId), and a *claim on a code* —
// deliberately NOT a credential. Addresses are re-detected server-side on every
// call, not cached.
export interface PairingInfo {
  tsAddr: string | null;
  // Null whenever the local-network fallback is off — the server isn't listening
  // there, so offering the address would just make the phone probe a dead end.
  lanAddr: string | null;
  port: number;
  vaultId: string;
  // The short-lived Pairing Code. Never a token.
  code: string;
  // Wall-clock ms. Past this the QR on screen produces an error, so stop showing it.
  expiresAt: number;
  qrSvg: string; // SVG XML, embed directly — no client-side QR library needed
}

// EVERY call mints a fresh code and discards the previous one. That is why the
// Settings pane calls this on an explicit "Show pairing code" rather than on mount:
// a QR permanently on screen is exactly what v0.21 removes.
export const pairingInfo = () => invoke<PairingInfo>("pairing_info");

// A paired phone. No token here, hashed or otherwise — `tokenPrefix` is enough to
// tell two rows apart, and a field that exists eventually gets rendered.
export interface Device {
  id: string;
  name: string;
  platform: string;
  tokenPrefix: string;
  createdAt: number;
  lastSeenAt: number | null;
  // Non-null means cut off. Revoked rows stay in the list on purpose: the list's job
  // is to explain what happened to a phone that stopped syncing.
  revokedAt: number | null;
  // v0.27 (ADR-0042): what the phone last said about **itself**, via
  // `POST /devices/me/sync-report`. All four are null on a device that has never
  // reported — a phone paired before v0.27, or one that has not synced since. That is
  // a third state, not a failure, and `lib/device-link.ts` renders it as one.
  lastSyncAt: number | null;
  /** `"ok"`, `"syncing"`, or the phone's own error string, verbatim. */
  lastSyncStatus: string | null;
  pendingObjects: number | null;
  pendingAttachments: number | null;
  /**
   * **Not a column.** Whether the phone is holding its command channel open right
   * now. This is the exact signal — `lastSeenAt` is throttled to a minute and
   * `lastSyncAt` is whenever the phone last finished a run — and it is also what
   * decides whether "Sync now" can do anything at all.
   */
  connected: boolean;
}

export const listDevices = () => invoke<Device[]>("list_devices");
export const revokeDevice = (id: string) => invoke<void>("revoke_device", { id });
/** v0.30.3: Settings' "Disconnect all phones". Returns how many live devices it cut. */
export const revokeAllDevices = () => invoke<number>("revoke_all_devices");
export const renameDevice = (id: string, name: string) =>
  invoke<void>("rename_device", { id, name });

// v0.27 (ADR-0042) D6: ask a phone to sync now. Rejects with "device is not
// connected" when nothing is parked, which is the honest answer — the desktop cannot
// wake a phone whose app is closed, so the UI disables the button rather than
// offering one that quietly does nothing.
export const requestDeviceSync = (id: string) => invoke<void>("request_device_sync", { id });

/** The `device-presence` event payload: a phone arrived, or a phone left. */
export interface PresenceEvent {
  deviceId: string;
  connected: boolean;
}

// The `pairing-request` event payload, and what `pendingPairing` returns.
export interface PairingRequest {
  requestId: string;
  deviceName: string;
  platform: string;
  remoteAddr: string;
}

// D8: the recovery path for the approval dialog. The `pairing-request` event is the
// normal one, but a webview that reloaded would miss it and leave a phone waiting the
// full 90s with nothing on screen — so the dialog asks on mount as well as listening.
export const pendingPairing = () => invoke<PairingRequest | null>("pending_pairing");

// Answer the pending request. `approved: false` is a Deny; either way the phone's
// blocked `POST /pair` is released immediately rather than timing out.
export const answerPairing = (requestId: string, approved: boolean) =>
  invoke<void>("answer_pairing", { requestId, approved });

// D10: removable volumes currently connected — the drive picker's source list.
export interface DriveInfo {
  mountPoint: string;
  name: string;
  totalSpace: number;
  availableSpace: number;
  /** v0.30.11: on the Vault's own disk. Not offered; `backup_now` refuses it. */
  holdsVault: boolean;
}

export const listRemovableDrives = () => invoke<DriveInfo[]>("list_removable_drives");

export interface SnapshotInfo {
  name: string;
  path: string;
  sizeBytes: number;
}

export const listSnapshots = (targetDrive: string) =>
  invoke<SnapshotInfo[]>("list_snapshots", { targetDrive });

export interface BackupSummary {
  path: string;
  attachmentsCopied: number;
  pruned: number;
}

export const backupNow = (targetDrive: string) =>
  invoke<BackupSummary>("backup_now", { targetDrive });

// D6b: queue inspector — counts by job type/status.
export interface QueueRow {
  jobType: string;
  status: string;
  count: number;
}

export const queueSummary = () => invoke<QueueRow[]>("queue_summary");

export const retryFailedJobs = () => invoke<number>("retry_failed_jobs");

// v0.20.5: one failed job, with the reason. `QueueRow` above is GROUP BY job_type,
// status — it can say `embed_text | failed | 1` and nothing more, which is all it
// could say while one job failed on every drain for days (v0.20.3).
export interface FailedJob {
  id: string;
  jobType: string;
  objectId: string | null;
  objectTitle: string | null;
  attempts: number;
  /** Null for a job that failed before v0.20.5 — the reason genuinely wasn't kept. */
  lastError: string | null;
  lastFailedAt: number | null;
}

export const failedJobs = () => invoke<FailedJob[]>("failed_jobs");

export const failedJobsForObject = (objectId: string) =>
  invoke<FailedJob[]>("failed_jobs_for_object", { objectId });

export interface JobsFailedEvent {
  /** Failures from *this* drain, not the running total — a total would re-announce
   *  the same dead job every pass, which teaches you to ignore it. */
  count: number;
  /** Rust already sent an OS notification (the window was hidden). Don't also toast. */
  notified: boolean;
}

export const JOBS_FAILED_EVENT = "tesseract://jobs-failed";

// --- Obsidian import (v0.13) ---

// Async, may take a while for a large vault; emits "obsidian-import-progress"
// (ImportProgress payloads) throughout — Settings.tsx listens for those separately.
export const importObsidianVault = (vaultPath: string) =>
  invoke<ImportSummary>("import_obsidian_vault", { vaultPath });

// v0.36.1 (ADR-0056): Settings → About → Third-party licences. Read from the bundled
// `THIRD_PARTY_NOTICES.json` only when that view opens. Rejects with a sentence meant for
// the user when the file is missing (a `--no-bundle` test build) or damaged.
export const thirdPartyLicences = () => invoke<ThirdPartyLicences>("third_party_licences");
