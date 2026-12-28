/**
 * The fixture Vault the browser build renders.
 *
 * One deterministic snapshot of every shape the UI can draw: a loose card and a
 * filed one, a box that is locked and a box that is not, each Object Type that has
 * its own card body, a Custom Canvas with children, a Trash with a canvas in it, an
 * Insight of every kind, a phone that is connected and a phone that is revoked. If a
 * surface has a state no row here produces, that state has no screenshot.
 *
 * **Every timestamp is an absolute constant**, never an offset from `Date.now()`. A
 * baseline built from offsets is a picture of the day it was taken; the specs pin the
 * page clock to `FIXED_NOW` and the two agree by construction.
 */

import type {
  Attachment,
  Canvas,
  CanvasObject,
  Collection,
  CollectionSummary,
  Insight,
  ObjectType,
  Relationship,
  Tag,
  TesseractObject,
  ThirdPartyLicences,
  TypeCount,
} from "@tesseract/shared";
import type { Device, FailedJob, VaultConfig } from "../lib/api";

/** The wall clock the fixtures were written against — `tests/visual/fixtures.ts` pins it. */
export const FIXED_NOW = Date.UTC(2026, 8, 15, 12, 0, 0);

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const INBOX_CANVAS_ID = "cnv-inbox";
export const FIELD_CANVAS_ID = "cnv-field";

/** Host Object of the Custom Canvas — referenced from the board, the route and Trash. */
export const FIELD_CANVAS_OBJECT_ID = "obj-canvas-field";

// --- Drawings (v0.39) ------------------------------------------------------

/** "Sync, drawn": the fields Excalidraw needs; it fills in the rest when it loads the scene. */
const DRAWING_SYNC_SCENE = [
  { id: "el-box", type: "rectangle", x: 40, y: 60, width: 220, height: 110, angle: 0, roundness: { type: 3 } },
  {
    id: "el-word",
    type: "text",
    x: 100,
    y: 98,
    width: 100,
    height: 35,
    angle: 0,
    text: "sync",
    originalText: "sync",
    fontSize: 28,
    fontFamily: 5,
    textAlign: "center",
    verticalAlign: "middle",
  },
  {
    id: "el-arrow",
    type: "arrow",
    x: 270,
    y: 115,
    width: 110,
    height: 0,
    angle: 0,
    points: [
      [0, 0],
      [110, 0],
    ],
  },
  {
    id: "el-photo",
    type: "image",
    x: 390,
    y: 40,
    width: 240,
    height: 150,
    angle: 0,
    fileId: "file-desk-photo",
    status: "saved",
    scale: [1, 1],
  },
];

/** What `drawing_files` lists: a drawing's photos, each a file in the Vault. */
export const DRAWING_FILES: { drawingId: string; fileId: string; mimeType: string; filePath: string }[] = [
  {
    drawingId: "obj-draw-sync",
    fileId: "file-desk-photo",
    mimeType: "image/svg+xml",
    filePath: "C:/Vault/attachments/drawing-desk-photo.svg",
  },
];

/** What the vision model read in a drawing's picture, as Rust stores it (`drawingReading`). */
export const DRAWING_READINGS: Record<string, { reading: string | null; pending: boolean }> = {
  "obj-draw-sync": {
    reading: "Words:\nsync\n\nShows: A box labelled sync with an arrow pointing to a photo of a desk.",
    pending: false,
  },
};

// --- Objects ---------------------------------------------------------------

type ObjectSeed = Partial<CanvasObject> & Pick<TesseractObject, "id" | "type">;

/** Fills the columns every row has, so a seed states only what makes it different. */
function seed(o: ObjectSeed): CanvasObject {
  return {
    title: null,
    aiTitle: null,
    aiSummary: null,
    content: null,
    source: "inbox",
    createdAt: FIXED_NOW - 3 * DAY,
    modifiedAt: FIXED_NOW - 2 * HOUR,
    primaryCollectionId: null,
    pinned: false,
    filedByUser: false,
    boxPlaced: false,
    listPinned: false,
    canvasId: null,
    canvasX: null,
    canvasY: null,
    deletedAt: null,
    aiEnrichedBy: null,
    contentFormat: "tiptap",
    durationMs: null,
    attachmentPath: null,
    ...o,
  };
}

/** A TipTap document — the format `content` holds unless `contentFormat` says markdown. */
function doc(...paragraphs: string[]): string {
  return JSON.stringify({
    type: "doc",
    content: paragraphs.map((text) => ({
      type: "paragraph",
      content: text ? [{ type: "text", text }] : [],
    })),
  });
}

export const OBJECTS: CanvasObject[] = [
  // --- loose on the Inbox, left of every box ---
  seed({
    id: "obj-note-review",
    type: "note",
    title: "Weekly review",
    content: doc(
      "Three things that moved: the pairing rewrite, the Timeline filter, the foreground service.",
      "One that did not: nothing above release 0.9.0 has been looked at on hardware.",
    ),
    source: "note_editor",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 56,
    canvasY: 60,
    createdAt: FIXED_NOW - 6 * HOUR,
    modifiedAt: FIXED_NOW - 40 * MIN,
  }),
  seed({
    id: "obj-bookmark-adr",
    type: "bookmark",
    title: "Architecture Decision Records",
    aiTitle: "How to write an ADR that survives the decision",
    content: "https://adr.github.io/",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 56,
    canvasY: 208,
    attachmentPath: "C:/Vault/attachments/adr-preview.png",
    extBookmark: { comment: "The Consequences section is the one that earns its keep." },
    createdAt: FIXED_NOW - 2 * DAY,
    modifiedAt: FIXED_NOW - 2 * DAY,
  }),
  seed({
    id: "obj-memo-standup",
    type: "voice_memo",
    title: "Walk-and-talk: what 0.12 is for",
    aiSummary:
      "Verification, not features. Work mobile_test.md from v0.24.5 down before anything new is planned.",
    // v0.31.31: a transcript, so the Memo View has something to show and to edit.
    content: doc(
      "Okay so the point of point twelve is verification, not features.",
      "Work through the mobile test file from v0.24.5 down before anything new gets planned.",
    ),
    transcriptBy: "desktop",
    // v0.31.31 (ADR-0054): its Whisper segments, exactly its words, so its lines can be clicked.
    transcriptSegments: [
      { startMs: 0, endMs: 4200, text: "Okay so the point of point twelve is verification, not features." },
      { startMs: 4200, endMs: 9800, text: "Work through the mobile test file from v0.24.5 down before anything new gets planned." },
    ],
    source: "capture_stream",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 56,
    canvasY: 475,
    durationMs: 214_000,
    aiEnrichedBy: "mobile_draft",
    attachmentPath: "C:/Vault/attachments/standup.m4a",
    createdAt: FIXED_NOW - 22 * HOUR,
    modifiedAt: FIXED_NOW - 22 * HOUR,
  }),
  seed({
    id: "obj-task-release",
    type: "task",
    title: "Install 0.11.0 on the phone and work through mobile_test.md",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 56,
    canvasY: 553,
    extTask: { status: "open", dueDate: FIXED_NOW + 2 * DAY },
    createdAt: FIXED_NOW - 30 * HOUR,
  }),
  // v0.37 (ADR-0058, 2026-12-08): a Phone-mode memo whose transcription stopped early. It
  // shows "Incomplete" and offers "Transcribe again"; no AI title is made from it.
  seed({
    id: "obj-memo-partial",
    type: "voice_memo",
    // A title the user typed on the phone: no AI title is made while it is Incomplete.
    title: "Garden plan",
    content: doc("So the plan for the garden is to put the tomatoes along the south wall and"),
    transcriptBy: "mobile_partial",
    source: "capture_stream",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 330,
    canvasY: 650,
    durationMs: 96_000,
    attachmentPath: "C:/Vault/attachments/garden.m4a",
    createdAt: FIXED_NOW - 3 * HOUR,
    modifiedAt: FIXED_NOW - 3 * HOUR,
  }),
  seed({
    id: FIELD_CANVAS_OBJECT_ID,
    type: "custom_canvas",
    title: "Field notes",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 312,
    canvasY: 60,
    createdAt: FIXED_NOW - 9 * DAY,
    modifiedAt: FIXED_NOW - 5 * HOUR,
  }),
  seed({
    id: "obj-image-sketch",
    type: "image",
    title: "Whiteboard: the two version counters",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 312,
    canvasY: 290,
    attachmentPath: "C:/Vault/attachments/whiteboard.png",
    thumbnailPath: "C:/Vault/attachments/whiteboard.png",
    createdAt: FIXED_NOW - 4 * DAY,
  }),
  seed({
    id: "obj-draw-sync",
    type: "canvas_drawing",
    title: "Sync, drawn",
    // v0.39: a box with a word in it, an arrow, and a photo dropped in (its pixels are a
    // drawing file, `DRAWING_FILES`, not part of the scene).
    content: JSON.stringify(DRAWING_SYNC_SCENE),
    canvasId: INBOX_CANVAS_ID,
    canvasX: 312,
    canvasY: 483,
    createdAt: FIXED_NOW - 11 * DAY,
  }),

  // --- inside the Research box ---
  seed({
    id: "obj-note-embeddings",
    type: "note",
    title: "Mean-centred vector space",
    aiSummary: "Why Sync subtracts the corpus centroid before it measures anything.",
    content: doc(
      "Cosine similarity over raw embeddings scores every pair high, because the corpus has a direction.",
      "Subtract the mean first and the numbers start meaning what the UI claims they mean.",
    ),
    source: "note_editor",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 592,
    canvasY: 124,
    primaryCollectionId: "col-research",
    createdAt: FIXED_NOW - 8 * DAY,
    modifiedAt: FIXED_NOW - 3 * DAY,
  }),
  seed({
    id: "obj-pdf-rag",
    type: "pdf",
    title: "Retrieval-augmented generation for knowledge-intensive tasks",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 852,
    canvasY: 124,
    primaryCollectionId: "col-research",
    attachmentPath: "C:/Vault/attachments/rag.pdf",
    createdAt: FIXED_NOW - 12 * DAY,
  }),
  seed({
    id: "obj-note-vec0",
    type: "note",
    title: "vec0 has no ON CONFLICT",
    content: doc(
      "The virtual table takes the insert and drops the clause, so an upsert writes a second row.",
      "Delete-then-insert inside the same transaction is the only shape that holds.",
    ),
    source: "note_editor",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 592,
    canvasY: 274,
    primaryCollectionId: "col-research",
    filedByUser: true,
    createdAt: FIXED_NOW - 5 * DAY,
    modifiedAt: FIXED_NOW - 26 * HOUR,
  }),
  seed({
    id: "obj-web-llama",
    type: "website",
    title: "llama.cpp server flags",
    content: "https://github.com/ggml-org/llama.cpp",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 852,
    canvasY: 274,
    primaryCollectionId: "col-research",
    createdAt: FIXED_NOW - 7 * DAY,
  }),

  // --- inside the Writing box ---
  seed({
    id: "obj-note-release",
    type: "note",
    title: "Release notes, 0.11.0",
    contentFormat: "markdown",
    content:
      "## 0.11.0\n\n- The phone keeps transcribing with the screen off (ADR-0041).\n- One mark, one generator: `bun run brand` writes all 48 icons.\n",
    source: "note_editor",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 592,
    canvasY: 516,
    primaryCollectionId: "col-writing",
    pinned: true,
    createdAt: FIXED_NOW - 36 * HOUR,
    modifiedAt: FIXED_NOW - 90 * MIN,
  }),
  seed({
    id: "obj-idea-stream",
    type: "idea",
    title: "Capture Stream should show what it is still holding",
    canvasId: INBOX_CANVAS_ID,
    canvasX: 852,
    canvasY: 516,
    primaryCollectionId: "col-writing",
    createdAt: FIXED_NOW - 3 * DAY,
  }),

  // --- children of the Custom Canvas ---
  seed({
    id: "obj-note-field",
    type: "note",
    title: "Kitchen-table interview",
    content: doc("They never named a folder. They searched for the word they remembered."),
    source: "note_editor",
    canvasId: FIELD_CANVAS_ID,
    canvasX: 120,
    canvasY: 100,
    createdAt: FIXED_NOW - 9 * DAY,
    modifiedAt: FIXED_NOW - 5 * HOUR,
  }),
  seed({
    id: "obj-image-desk",
    type: "image",
    title: "Their actual desk",
    canvasId: FIELD_CANVAS_ID,
    canvasX: 400,
    canvasY: 100,
    attachmentPath: "C:/Vault/attachments/desk.png",
    thumbnailPath: "C:/Vault/attachments/desk.png",
    createdAt: FIXED_NOW - 9 * DAY,
  }),
  seed({
    id: "obj-task-writeup",
    type: "task",
    title: "Write the second interview up",
    canvasId: FIELD_CANVAS_ID,
    canvasX: 120,
    canvasY: 300,
    extTask: { status: "done", dueDate: null },
    createdAt: FIXED_NOW - 6 * DAY,
  }),

  // --- off-canvas: filed, or reached only from Notes / Timeline / Search ---
  seed({
    id: "obj-code-guard",
    type: "code_snippet",
    title: "RAII flag for the model supervisor",
    content: doc("struct Running(Arc<AtomicBool>);"),
    primaryCollectionId: "col-shipping",
    createdAt: FIXED_NOW - 14 * DAY,
    modifiedAt: FIXED_NOW - 14 * DAY,
  }),
  seed({
    id: "obj-contact-reviewer",
    type: "contact",
    title: "Reviewer, Android release",
    extContact: { email: "reviewer@example.com", phone: null, handle: "@reviewer" },
    primaryCollectionId: "col-shipping",
    createdAt: FIXED_NOW - 20 * DAY,
  }),
  seed({
    id: "obj-project-waterline",
    type: "project",
    title: "Verification waterline",
    aiSummary: "Nine releases above 0.9.0 and not one of them has run on hardware.",
    primaryCollectionId: "col-shipping",
    createdAt: FIXED_NOW - 25 * DAY,
    modifiedAt: FIXED_NOW - 6 * HOUR,
  }),
  seed({
    id: "obj-paper-hnsw",
    type: "research_paper",
    title: "Efficient and robust approximate nearest neighbour search",
    primaryCollectionId: "col-research",
    createdAt: FIXED_NOW - 18 * DAY,
  }),
  seed({
    id: "obj-video-pairing",
    type: "video",
    title: "Screen recording: the pairing dialog",
    attachmentPath: "C:/Vault/attachments/pairing.mp4",
    createdAt: FIXED_NOW - 16 * DAY,
  }),
  seed({
    id: "obj-note-scratch",
    type: "note",
    title: "Scratch: things the docs do not say",
    content: doc("A green suite has certified a wrong feature four times."),
    source: "note_editor",
    listPinned: true,
    createdAt: FIXED_NOW - 40 * DAY,
    modifiedAt: FIXED_NOW - 12 * HOUR,
  }),

  // --- Trash (ADR-0014: a row with `deletedAt` set, not a missing row) ---
  seed({
    id: "obj-note-trashed",
    type: "note",
    title: "Old plan for v0.22",
    content: doc("Superseded by ADR-0033."),
    source: "note_editor",
    deletedAt: FIXED_NOW - 4 * DAY,
    createdAt: FIXED_NOW - 30 * DAY,
  }),
  seed({
    id: "obj-bookmark-trashed",
    type: "bookmark",
    title: "Dead link",
    content: "https://example.invalid/gone",
    deletedAt: FIXED_NOW - 9 * DAY,
    createdAt: FIXED_NOW - 21 * DAY,
  }),
  seed({
    id: "obj-canvas-trashed",
    type: "custom_canvas",
    title: "Abandoned board",
    deletedAt: FIXED_NOW - 11 * DAY,
    createdAt: FIXED_NOW - 28 * DAY,
  }),
  // Children of the trashed canvas. `list_trash` hides them so one canvas delete is
  // one row; `list_canvas_trash_children` expands that row on demand.
  seed({
    id: "obj-trashed-child-note",
    type: "note",
    title: "Half-written argument",
    source: "note_editor",
    deletedAt: FIXED_NOW - 11 * DAY,
    createdAt: FIXED_NOW - 28 * DAY,
  }),
  seed({
    id: "obj-trashed-child-image",
    type: "image",
    title: "Screenshot from the abandoned board",
    deletedAt: FIXED_NOW - 11 * DAY,
    createdAt: FIXED_NOW - 28 * DAY,
  }),
];

export const TRASHED_CANVAS_CHILDREN = ["obj-trashed-child-note", "obj-trashed-child-image"];

// --- Canvases --------------------------------------------------------------

export const CANVASES: Record<string, Canvas> = {
  [INBOX_CANVAS_ID]: {
    id: INBOX_CANVAS_ID,
    kind: "inbox",
    name: null,
    sceneJson: null,
    createdAt: FIXED_NOW - 90 * DAY,
  },
  [FIELD_CANVAS_ID]: {
    id: FIELD_CANVAS_ID,
    kind: "custom",
    name: "Field notes",
    sceneJson: null,
    createdAt: FIXED_NOW - 9 * DAY,
  },
};

// --- Collections -----------------------------------------------------------

export const COLLECTIONS: Collection[] = [
  {
    id: "col-research",
    name: "Research",
    createdBy: "sync",
    createdAt: FIXED_NOW - 20 * DAY,
    canvasBox: { x: 568, y: 60, w: 548, h: 372 },
    suggestTags: true,
    quickOpenRank: 0,
    layoutLocked: false,
  },
  {
    id: "col-writing",
    name: "Writing",
    createdBy: "user",
    createdAt: FIXED_NOW - 15 * DAY,
    canvasBox: { x: 568, y: 452, w: 548, h: 216 },
    suggestTags: false,
    quickOpenRank: 1,
    // Locked: the box holds the arrangement it was left in (v0.24.9).
    layoutLocked: true,
  },
  {
    id: "col-shipping",
    name: "Shipping",
    createdBy: "user",
    createdAt: FIXED_NOW - 26 * DAY,
    // No box. A Collection with no Canvas rendering is still a Folder (ADR-0023).
    canvasBox: null,
    suggestTags: true,
    quickOpenRank: null,
    layoutLocked: false,
  },
];

// --- Groups to check (v0.49) -------------------------------------------------
// Only on a spec's request (`tesseract-mock-groups`): the notes would be in every other picture of the Inbox.

const groupNote = (id: string, x: number, y: number, box: string | null, ...said: string[]) =>
  seed({ id, type: "note", content: doc(...said), source: "note_editor", canvasId: INBOX_CANVAS_ID, canvasX: x, canvasY: y, primaryCollectionId: box });

export const GROUP_NOTES: CanvasObject[] = [
  groupNote("obj-plot-beans", 56, 880, null, "Climbing beans", "Two rows along the fence, sown on the ninth. Six came up, the slugs had the rest."),
  groupNote("obj-plot-water", 312, 880, null, "The water butt is empty again by Thursday, so a second one before June, on the shed side where the gutter already drips."),
  groupNote("obj-plot-soil", 568, 880, null, "Soil test", "pH 6.8. Fine for beans, too high for the blueberries: those go in pots."),
  groupNote("obj-plot-shed", 824, 880, null, "Shed door", "Hinge is loose. Two 40 mm screws and a longer plate."),
  groupNote("obj-plot-seeds", 56, 1040, null, "Seeds to order", "Chard, a short carrot for the heavy bed, and the yellow courgette from last year."),
  groupNote("obj-plot-rota", 312, 1040, null, "Watering rota", "Mondays and Fridays are ours. The neighbours take the weekend."),
  groupNote("obj-plot-choir", 568, 1040, null, "Choir, spring concert", "Bring the green folder, and ask who has the spare stand."),
  groupNote("obj-read-chunks", 824, 1040, null, "Chunk size", "Smaller chunks found more, but the answers lost their context."),
  groupNote("obj-read-rerank", 1080, 880, null, "Reranking, first try", "Twenty candidates are enough. After that it only gets slower."),
  groupNote("obj-ship-check", 1080, 1040, null, "Release checklist", "Install it over the old one first, then on a clean machine."),
];

/** `noteIds`: the one that fits least first, as Rust gives them. */
export interface GroupSeed {
  id: string;
  boxId: string | null;
  name: string;
  suggestedBox: string | null;
  noteIds: string[];
}
export const GROUPS: GroupSeed[] = [
  {
    id: "grp-plot",
    boxId: null,
    name: "Allotment",
    suggestedBox: null,
    noteIds: ["obj-plot-choir", "obj-plot-shed", "obj-plot-rota", "obj-plot-water", "obj-plot-soil", "obj-plot-seeds", "obj-plot-beans"],
  },
  { id: "grp-read", boxId: null, name: "Search quality", suggestedBox: "col-research", noteIds: ["obj-read-chunks", "obj-read-rerank"] },
  { id: "grp-writing", boxId: "col-writing", name: "Writing", suggestedBox: null, noteIds: ["obj-idea-stream", "obj-ship-check", "obj-note-release"] },
];

// --- The Timeline's past (v0.40.4) --------------------------------------------

const ARCHIVE_KINDS: { type: ObjectType; titles: string[]; body?: string }[] = [
  {
    type: "voice_memo",
    titles: ["Shop layout ideas", "Notes from the walk", "Questions for the electrician"],
    body: "The counter should face the door so people see it when they walk in, and the shelves can go along the back wall.",
  },
  {
    type: "note",
    titles: ["Packing list", "Books to look for", "Bread, second try"],
    body: "Charger, notebook, rain jacket, two pens, and the small torch from the kitchen drawer.",
  },
  { type: "bookmark", titles: ["How to choose paint for small rooms", "A short history of the pencil"] },
  { type: "image", titles: ["Shelf photo", "Paint samples on the wall"] },
  { type: "pdf", titles: ["Heater manual"] },
];
/** How many Objects each earlier month has, going back from August 2026. */
const ARCHIVE_MONTHS = [58, 34, 71, 12, 0, 45, 27, 63, 19, 8, 30, 5];

/**
 * A year of older Objects, listed by the Timeline alone (`list_timeline`, `timeline_entries`).
 * They are not in `OBJECTS` because every other screen's counts are written against that list.
 */
export const TIMELINE_ARCHIVE: TesseractObject[] = ARCHIVE_MONTHS.flatMap((count, back) =>
  Array.from({ length: count }, (_, i) => {
    const kind = ARCHIVE_KINDS[(i * 7 + back + ((i * i) % 3)) % ARCHIVE_KINDS.length];
    const title = kind.titles[i % kind.titles.length];
    // Squaring bunches them up, so that a month has busy days and empty ones.
    const day = 1 + (((i * i) % 23) + back * 5) % 28;
    const link = kind.type === "bookmark";
    return seed({
      id: `obj-archive-${back}-${i}`,
      type: kind.type,
      title,
      content: link ? "https://www.example.com/rooms" : kind.body ? doc(...(kind.type === "note" ? [title] : []), kind.body) : null,
      extBookmark: link
        ? {
            comment: null,
            pageDescription: "Light colours, and why the ceiling matters more than the walls.",
            picturePath: i % 2 === 0 ? "C:/Vault/attachments/adr-preview.png" : null,
          }
        : undefined,
      thumbnailPath: kind.type === "image" ? "C:/Vault/attachments/desk.png" : undefined,
      durationMs: kind.type === "voice_memo" ? 48_000 + i * 7_000 : null,
      primaryCollectionId: i % 4 === 0 ? "col-research" : null,
      createdAt: Date.UTC(2026, 7 - back, day, 7 + (i % 14), (i * 13) % 60),
    });
  }),
);

// --- Tags ------------------------------------------------------------------

export const TAGS: Tag[] = [
  { id: "tg-ai", name: "ai" },
  { id: "tg-research", name: "research" },
  { id: "tg-writing", name: "writing" },
  { id: "tg-rust", name: "rust" },
  { id: "tg-mobile", name: "mobile" },
  { id: "tg-release", name: "release" },
];

/** Object id -> tag ids. The only place membership is declared. */
export const OBJECT_TAGS: Record<string, string[]> = {
  "obj-note-embeddings": ["tg-ai", "tg-research"],
  "obj-pdf-rag": ["tg-ai", "tg-research"],
  "obj-note-vec0": ["tg-rust", "tg-research"],
  "obj-web-llama": ["tg-ai", "tg-rust"],
  "obj-paper-hnsw": ["tg-research"],
  "obj-note-release": ["tg-writing", "tg-release"],
  "obj-idea-stream": ["tg-writing"],
  "obj-code-guard": ["tg-rust"],
  "obj-project-waterline": ["tg-release", "tg-mobile"],
  "obj-contact-reviewer": ["tg-release"],
  "obj-note-review": ["tg-writing"],
  "obj-memo-standup": ["tg-mobile"],
  "obj-task-release": ["tg-mobile", "tg-release"],
};

// --- Relationships ---------------------------------------------------------

export const RELATIONSHIPS: Relationship[] = [
  {
    id: "rel-mentions",
    fromObjectId: "obj-note-embeddings",
    toObjectId: "obj-pdf-rag",
    type: "mentions",
    origin: "manual_wikilink",
    createdAt: FIXED_NOW - 4 * DAY,
    peer: {
      id: "obj-pdf-rag",
      title: "Retrieval-augmented generation for knowledge-intensive tasks",
      aiTitle: null,
      type: "pdf",
    },
  },
  {
    id: "rel-related",
    fromObjectId: "obj-note-vec0",
    toObjectId: "obj-note-embeddings",
    type: "relatedTo",
    origin: "ai_insight",
    createdAt: FIXED_NOW - 2 * DAY,
    peer: {
      id: "obj-note-embeddings",
      title: "Mean-centred vector space",
      aiTitle: null,
      type: "note",
    },
  },
  {
    id: "rel-partof",
    fromObjectId: "obj-project-waterline",
    toObjectId: "obj-task-release",
    type: "partOf",
    origin: "manual_picker",
    createdAt: FIXED_NOW - 1 * DAY,
    peer: {
      id: "obj-task-release",
      title: "Install 0.11.0 on the phone and work through mobile_test.md",
      aiTitle: null,
      type: "task",
    },
  },
];

// --- Insights: one card of every kind the screen can draw ------------------

export const INSIGHTS: Insight[] = [
  {
    id: "ins-duplicate",
    kind: "duplicate",
    payload: {
      objectIds: ["obj-note-embeddings", "obj-paper-hnsw"],
      similarity: 0.91,
      space: "text",
    },
    dedupeKey: "dup:obj-note-embeddings:obj-paper-hnsw",
    status: "pending",
    createdAt: FIXED_NOW - 3 * HOUR,
  },
  {
    id: "ins-relationship",
    kind: "relationship_suggestion",
    payload: {
      from: "obj-note-vec0",
      to: "obj-web-llama",
      suggestedType: "relatedTo",
      similarity: 0.78,
      evidence: ["vec0", "sqlite extension", "embedding"],
      strength: "medium",
      oneWay: true,
      kind: "Led to",
      reason: "The note picks what this page describes",
    },
    dedupeKey: "rel:obj-note-vec0:obj-web-llama",
    status: "pending",
    createdAt: FIXED_NOW - 5 * HOUR,
  },
  {
    id: "ins-tag-duplicate",
    kind: "tag_duplicate",
    payload: {
      tagIds: ["tg-ai", "tg-research"],
      counts: { "tg-ai": 4, "tg-research": 5 },
      defaultSurvivorId: "tg-research",
    },
    dedupeKey: "tagdup:tg-ai:tg-research",
    status: "pending",
    createdAt: FIXED_NOW - 8 * HOUR,
  },
  {
    id: "ins-import-placement",
    kind: "import_placement",
    payload: {
      batchId: "batch-1",
      collectionId: "col-research",
      collectionName: "Research",
      objectIds: ["obj-note-embeddings", "obj-pdf-rag", "obj-paper-hnsw"],
    },
    dedupeKey: "import:batch-1:col-research",
    status: "pending",
    createdAt: FIXED_NOW - 26 * HOUR,
  },
  {
    id: "ins-collection-tag",
    kind: "collection_tag",
    payload: {
      collectionId: "col-writing",
      collectionName: "Writing",
      objectIds: ["obj-note-release", "obj-idea-stream"],
    },
    dedupeKey: "coltag:col-writing",
    status: "pending",
    createdAt: FIXED_NOW - 30 * HOUR,
  },
];

// --- Attachments -----------------------------------------------------------

export const ATTACHMENTS: Attachment[] = [
  {
    id: "att-whiteboard",
    objectId: "obj-image-sketch",
    filePath: "C:/Vault/attachments/whiteboard.png",
    mimeType: "image/png",
    extractedText: "release version vs working-tree version",
    createdAt: FIXED_NOW - 4 * DAY,
  },
  {
    id: "att-standup",
    objectId: "obj-memo-standup",
    filePath: "C:/Vault/attachments/standup.m4a",
    mimeType: "audio/mp4",
    extractedText: null,
    createdAt: FIXED_NOW - 22 * HOUR,
  },
  {
    id: "att-garden",
    objectId: "obj-memo-partial",
    filePath: "C:/Vault/attachments/garden.m4a",
    mimeType: "audio/mp4",
    extractedText: null,
    createdAt: FIXED_NOW - 3 * HOUR,
  },
  {
    id: "att-desk",
    objectId: "obj-image-desk",
    filePath: "C:/Vault/attachments/desk.png",
    mimeType: "image/png",
    extractedText: null,
    createdAt: FIXED_NOW - 9 * DAY,
  },
  {
    id: "att-adr",
    objectId: "obj-bookmark-adr",
    filePath: "C:/Vault/attachments/adr-preview.png",
    mimeType: "image/png",
    extractedText: null,
    createdAt: FIXED_NOW - 2 * DAY,
  },
];

// --- Devices (v0.27, ADR-0042) --------------------------------------------

export const DEVICES: Device[] = [
  {
    id: "dev-pixel",
    name: "Pixel 8",
    platform: "android",
    tokenPrefix: "tsr_9f2c",
    createdAt: FIXED_NOW - 41 * DAY,
    lastSeenAt: FIXED_NOW - 3 * MIN,
    revokedAt: null,
    lastSyncAt: FIXED_NOW - 4 * MIN,
    lastSyncStatus: "ok",
    pendingObjects: 0,
    pendingAttachments: 0,
    connected: true,
  },
  {
    id: "dev-old",
    name: "Old phone",
    platform: "android",
    tokenPrefix: "tsr_41ab",
    createdAt: FIXED_NOW - 200 * DAY,
    lastSeenAt: FIXED_NOW - 63 * DAY,
    // Revoked rows stay in the list on purpose: the list's job is to explain what
    // happened to a phone that stopped syncing.
    revokedAt: FIXED_NOW - 62 * DAY,
    lastSyncAt: null,
    lastSyncStatus: null,
    pendingObjects: null,
    pendingAttachments: null,
    connected: false,
  },
];

// --- Settings --------------------------------------------------------------

export const SETTINGS: VaultConfig = {
  vaultPath: "C:/Vault",
  vaultId: "8f14e45f-ea6d-4b1c-9c4a-2b0d9a7c1e33",
  serverEnabled: true,
  serverPort: 8787,
  backupRetention: 5,
  theme: "dark",
  organiseByItself: false,
  fetchLinkPreviews: true,
  // v0.24.11 flipped both of these off by default (ADR-0039 / ADR-0032).
  allowPrivateLinkPreviews: false,
  suggestTagsForFiled: true,
  importTagKeys: ["group", "project", "area", "category", "topic"],
  aiDataDir: null,
  shortcuts: {},
  closeToTray: true,
  startMinimized: false,
  closeToTrayNoticeShown: true,
  closeToTrayPromptShown: true,
  notifyJobFailures: true,
  maxDevices: 3,
  allowLanFallback: false,
  mainView: "inbox",
  canvasOpenMode: "readable",
  canvasReadableZoom: 0.75,
  transcriptionMode: "phone",
  partialAcceptAfter: "24h",
  hindiScript: "latin",
  memoCleanup: "balanced",
  speechLanguages: null,
  versionHistoryDays: 30,
};

// --- Note version history (v0.35, ADR-0055) ---------------------------------
//
// "Weekly review" has a history covering each badge (desktop, phone, before restore)
// and both formats' worth of age wording; "Scratch" has none, for the empty state.

const versionDoc = (...paragraphs: string[]) =>
  JSON.stringify({
    type: "doc",
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  });

export interface MockNoteVersion {
  id: string;
  objectId: string;
  title: string | null;
  createdAt: number;
  source: "desktop" | "phone" | "restore";
  byteLen: number;
  content: string;
  contentFormat: "tiptap" | "markdown";
  /** v0.36 (ADR-0055 Amendment 5): refused desktop typing ("Unsaved typing"). */
  isDraft?: boolean;
}

const version = (
  id: string,
  createdAt: number,
  source: MockNoteVersion["source"],
  ...paragraphs: string[]
): MockNoteVersion => {
  const content = versionDoc(...paragraphs);
  return {
    id,
    objectId: "obj-note-review",
    title: "Weekly review",
    createdAt,
    source,
    byteLen: new TextEncoder().encode(content).length,
    content,
    contentFormat: "tiptap",
  };
};

export const NOTE_VERSIONS: MockNoteVersion[] = [
  version(
    "ver-review-4",
    FIXED_NOW - 40 * MIN,
    "desktop",
    "Three things that moved: the pairing rewrite, the Timeline filter, the foreground service.",
    "One that did not: nothing above release 0.9.0 has been looked at on hardware.",
  ),
  version(
    "ver-review-3",
    FIXED_NOW - 3 * HOUR,
    "phone",
    "Three things that moved: the pairing rewrite and the Timeline filter.",
    "Added on the train: check the foreground service.",
  ),
  version(
    "ver-review-2",
    FIXED_NOW - DAY - 2 * HOUR,
    "restore",
    "Two things moved this week.",
  ),
  version("ver-review-1", FIXED_NOW - 9 * DAY, "desktop", "Weekly review: start here."),
];

// --- The job queue, and what has gone wrong in it --------------------------
//
// v0.30: every `jobType` here must be one of migration 0018's CHECK values. Two of
// them were not — `caption_image` and `summarize` are not job types this database
// would accept — so the Background work panel rendered them through `jobLabel`'s
// unknown-type fallback and printed the raw identifiers beside properly-labelled
// neighbours. The fallback was working exactly as designed; the fixture was
// describing a queue that cannot exist. A fixture drifting from its CHECK constraint
// is invisible until something photographs it.

export const QUEUE_ROWS = [
  { jobType: "embed_text", status: "done", count: 148 },
  { jobType: "embed_text", status: "pending", count: 2 },
  { jobType: "caption", status: "done", count: 11 },
  { jobType: "caption", status: "failed", count: 1 },
  { jobType: "fetch_link_preview", status: "done", count: 27 },
  { jobType: "title_summary", status: "pending", count: 1 },
];

export const FAILED_JOBS: FailedJob[] = [
  {
    id: "job-caption-9",
    jobType: "caption",
    objectId: "obj-image-sketch",
    objectTitle: "Whiteboard: the two version counters",
    attempts: 5,
    lastError: "captioning model not installed",
    lastFailedAt: FIXED_NOW - 70 * MIN,
  },
];

// --- Model manager ---------------------------------------------------------

export const MODEL_STATUS = {
  llamaServerInstalled: true,
  textModelInstalled: true,
  textModelDir: "C:/Users/you/AppData/Roaming/tesseract/models/text",
  serverDir: "C:/Users/you/AppData/Roaming/tesseract/bin",
  serverFilename: "llama-server.exe",
  aiRootDir: "C:/Users/you/AppData/Roaming/tesseract",
};

export const SLOTS = [
  {
    slot: "text",
    dir: "C:/Users/you/AppData/Roaming/tesseract/models/text",
    models: [
      { id: "bge-small-en-v1.5", label: "BGE Small EN v1.5", sizeMb: 133, installed: true },
      { id: "e5-base-v2", label: "E5 Base v2", sizeMb: 438, installed: false },
    ],
  },
  {
    slot: "generative",
    dir: "C:/Users/you/AppData/Roaming/tesseract/models/generative",
    models: [
      { id: "qwen2.5-3b-instruct", label: "Qwen2.5 3B Instruct", sizeMb: 2010, installed: true },
      { id: "llama-3.2-3b-instruct", label: "Llama 3.2 3B Instruct", sizeMb: 2020, installed: false },
    ],
  },
  {
    slot: "captioning",
    dir: "C:/Users/you/AppData/Roaming/tesseract/models/captioning",
    models: [{ id: "florence-2-base", label: "Florence-2 Base", sizeMb: 464, installed: false }],
  },
  {
    slot: "image",
    dir: "C:/Users/you/AppData/Roaming/tesseract/models/image",
    models: [{ id: "clip-vit-b32", label: "CLIP ViT-B/32", sizeMb: 338, installed: true }],
  },
];

// v0.40: the Hindi speech model, not downloaded.
export const HINDI_SPEECH = {
  language: "hi",
  name: "SraVaani 1.5",
  slot: "hindi-speech",
  model: { id: "sravaani-1.5-q8_0", label: "SraVaani 1.5 (Hindi transcription)", sizeMb: 540, installed: false },
};

// One-tap AI setup (Windows): the AI engine is installed and the bundle's models
// partly so, which is the state the Settings row has most to say about. Nothing
// advances it — there is no download in the mock.
export const AI_SETUP_STATUS = {
  supported: true,
  phase: "idle",
  items: [
    { key: "server:llama-server", kind: "runtime", slot: "server", id: "llama-server", label: "AI engine", bytes: 33_077_827, remaining: 0, state: "installed", error: null },
    { key: "server:whisper-server", kind: "runtime", slot: "server", id: "whisper-server", label: "Transcription engine", bytes: 8_573_270, remaining: 8_573_270, state: "waiting", error: null },
    { key: "text:embeddinggemma-300m-q8", kind: "model", slot: "text", id: "embeddinggemma-300m-q8", label: "EmbeddingGemma 300m (Q8_0)", bytes: 328_577_056, remaining: 0, state: "installed", error: null },
    { key: "audio:whisper-large-v3-turbo-q5_0", kind: "model", slot: "audio", id: "whisper-large-v3-turbo-q5_0", label: "Whisper large-v3-turbo (Q5_0)", bytes: 574_041_195, remaining: 574_041_195, state: "waiting", error: null },
    { key: "hindi-speech:sravaani-1.5-q8_0", kind: "model", slot: "hindi-speech", id: "sravaani-1.5-q8_0", label: "SraVaani 1.5 (Hindi transcription)", bytes: 540_187_040, remaining: 540_187_040, state: "waiting", error: null },
  ],
  remainingBytes: 8_573_270 + 574_041_195 + 540_187_040,
  neededBytes: 1_205_000_000,
  freeBytes: 120_000_000_000,
  runDownloaded: 0,
  runTotal: 0,
  current: null,
  error: null,
};

// --- Backup ----------------------------------------------------------------

export const DRIVES = [
  {
    mountPoint: "E:/",
    name: "BACKUP",
    totalSpace: 512_110_190_592,
    availableSpace: 291_035_119_616,
    holdsVault: false,
  },
];

export const SNAPSHOTS = [
  {
    name: "2026-09-14T22-05-00",
    path: "E:/tesseract-backups/2026-09-14T22-05-00",
    sizeBytes: 418_004_992,
  },
  {
    name: "2026-09-13T22-05-00",
    path: "E:/tesseract-backups/2026-09-13T22-05-00",
    sizeBytes: 411_238_400,
  },
  {
    name: "2026-09-12T22-05-00",
    path: "E:/tesseract-backups/2026-09-12T22-05-00",
    sizeBytes: 406_847_488,
  },
  // v0.30.11: named the way `backup.rs` did before; it must show as a date too.
  {
    name: "2026-09-11-2205",
    path: "E:/tesseract-backups/2026-09-11-2205",
    sizeBytes: 402_653_184,
  },
];

// --- Pairing (v0.21, ADR-0032) --------------------------------------------

/**
 * A fixed QR, drawn rather than encoded.
 *
 * The real `qrSvg` comes back from Rust carrying a live Pairing Code, so a generated
 * one would differ every run and no baseline could hold it. Every rect here is
 * written out, which is what makes it deterministic: this is a picture in the shape
 * of a QR, and scanning it is not meant to do anything.
 */
export const PAIRING_QR_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" shape-rendering="crispEdges" width="180" height="180">',
  '<rect width="29" height="29" fill="#fff"/>',
  '<g fill="#000">',
  '<path d="M1 1h7v7h-7z M2 2h5v5h-5z M3 3h3v3h-3z"/>',
  '<path d="M21 1h7v7h-7z M22 2h5v5h-5z M23 3h3v3h-3z"/>',
  '<path d="M1 21h7v7h-7z M2 22h5v5h-5z M3 23h3v3h-3z"/>',
  '<path d="M10 1h1v1h-1z M12 2h1v1h-1z M10 4h2v1h-2z M13 5h1v1h-1z M11 7h1v1h-1z"/>',
  '<path d="M10 10h1v1h-1z M12 11h2v1h-2z M15 10h1v1h-1z M17 12h1v1h-1z M19 11h1v1h-1z"/>',
  '<path d="M21 10h1v1h-1z M23 12h1v1h-1z M25 10h2v1h-2z M22 14h1v1h-1z M26 15h1v1h-1z"/>',
  '<path d="M10 16h1v1h-1z M13 17h1v1h-1z M16 16h2v1h-2z M19 18h1v1h-1z M11 19h1v1h-1z"/>',
  '<path d="M10 22h1v1h-1z M12 24h1v1h-1z M15 22h1v1h-1z M17 26h1v1h-1z M19 24h1v1h-1z"/>',
  '<path d="M21 21h1v1h-1z M23 23h2v1h-2z M26 22h1v1h-1z M22 26h1v1h-1z M25 25h1v1h-1z"/>',
  "</g></svg>",
].join("");

export const PAIRING_INFO = {
  tsAddr: "100.92.14.7",
  // Null whenever the local-network fallback is off, which `SETTINGS` says it is.
  lanAddr: null,
  port: SETTINGS.serverPort,
  vaultId: SETTINGS.vaultId ?? "",
  code: "4718-2036",
  expiresAt: FIXED_NOW + 2 * MIN,
  qrSvg: PAIRING_QR_SVG,
};

export const SEARCH_HISTORY = ["vec0", "pairing code", "foreground service", "waterline"];

// --- Derived views ---------------------------------------------------------

export const objectById = (id: string): CanvasObject | undefined =>
  OBJECTS.find((o) => o.id === id);

export const tagsOf = (id: string): Tag[] =>
  (OBJECT_TAGS[id] ?? [])
    .map((t) => TAGS.find((x) => x.id === t))
    .filter((t): t is Tag => t !== undefined);

export const activeObjects = (): CanvasObject[] => OBJECTS.filter((o) => o.deletedAt === null);

/** Members of a Collection — the `primaryCollectionId` join, active rows only. */
export const membersOf = (collectionId: string): CanvasObject[] =>
  activeObjects().filter((o) => o.primaryCollectionId === collectionId);

export const tagCountsGlobal = () =>
  TAGS.map((t) => ({
    id: t.id,
    name: t.name,
    count: Object.entries(OBJECT_TAGS).filter(
      ([objectId, tags]) => tags.includes(t.id) && objectById(objectId)?.deletedAt === null,
    ).length,
  }));

function typeCounts(objects: TesseractObject[]): TypeCount[] {
  const byType = new Map<ObjectType, number>();
  for (const o of objects) byType.set(o.type, (byType.get(o.type) ?? 0) + 1);
  // Same order the Rust histogram uses, and the phone's replica of it: count
  // descending, then type ascending. The three must agree (apps/mobile/CLAUDE.md).
  return [...byType]
    .map(([type, count]) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}

export const collectionSummaries = (): CollectionSummary[] =>
  COLLECTIONS.map((c) => {
    const members = membersOf(c.id);
    const tagIds = [...new Set(members.flatMap((m) => OBJECT_TAGS[m.id] ?? []))];
    return {
      ...c,
      memberCount: members.length,
      tags: tagIds.map((id) => ({
        id,
        name: TAGS.find((t) => t.id === id)?.name ?? id,
        count: members.filter((m) => (OBJECT_TAGS[m.id] ?? []).includes(id)).length,
      })),
      typeCounts: typeCounts(members),
    };
  });

export const unfiledCount = (): number =>
  activeObjects().filter((o) => o.primaryCollectionId === null).length;

/** Live-derived Custom Canvas previews (D5) — never stored, keyed by HOST object id. */
export const canvasPreviewFor = (hostObjectId: string) => {
  const canvasId = hostObjectId === FIELD_CANVAS_OBJECT_ID ? FIELD_CANVAS_ID : null;
  const children = canvasId
    ? activeObjects().filter((o) => o.canvasId === canvasId)
    : [];
  return {
    objectId: hostObjectId,
    childCount: children.length,
    typeCounts: typeCounts(children),
    coverAttachmentPath:
      children.find((c) => c.type === "image")?.attachmentPath ?? null,
    sampleTitles: children.slice(0, 3).map((c) => c.title ?? "Untitled"),
  };
};

// --- Third-party licences (v0.36.1) ------------------------------------------

const BSD3_LIBOPUS =
  "Copyright 2001-2023 Xiph.Org, Skype Limited, Octasic,\n                    Jean-Marc Valin, Timothy B. Terriberry,\n                    CSIRO, Gregory Maxwell, Mark Borgerding,\n                    Erik de Castro Lopo, Mozilla, Amazon\n\nRedistribution and use in source and binary forms, with or without\nmodification, are permitted provided that the following conditions\nare met:\n\n- Redistributions of source code must retain the above copyright\nnotice, this list of conditions and the following disclaimer.\n\n- Redistributions in binary form must reproduce the above copyright\nnotice, this list of conditions and the following disclaimer in the\ndocumentation and/or other materials provided with the distribution.";

/**
 * A few rows in the generated file's shape (`scripts/third-party-notices.ts`): crates,
 * then bundled C, then npm; one with two texts, one on the canonical fallback, and
 * libopus, the entry that made the list necessary.
 */
export const LICENCES: ThirdPartyLicences = {
  components: [
    {
      kind: "crate",
      name: "opusic-sys",
      version: "0.7.9",
      licence: "BSD-3-Clause",
      licenceName: 'BSD 3-Clause "New" or "Revised" License (BSD-3-Clause)',
      repository: "https://github.com/DoumanAsh/opusic-sys",
      texts: [0],
      canonical: false,
    },
    {
      kind: "crate",
      name: "serde",
      version: "1.0.228",
      licence: "MIT OR Apache-2.0",
      licenceName: "MIT License (MIT) OR Apache License 2.0 (Apache-2.0)",
      repository: "https://github.com/serde-rs/serde",
      texts: [1, 2],
      canonical: false,
    },
    {
      kind: "crate",
      name: "symphonia-format-ogg",
      version: "0.5.5",
      licence: "MPL-2.0",
      licenceName: "Mozilla Public License 2.0 (MPL-2.0)",
      repository: "https://github.com/pdeljanov/Symphonia",
      texts: [3],
      canonical: false,
    },
    {
      kind: "c",
      name: "libopus",
      version: "1.6.1",
      licence: "BSD-3-Clause",
      licenceName: 'BSD 3-Clause "New" or "Revised" License (BSD-3-Clause)',
      repository: "https://gitlab.xiph.org/xiph/opus",
      texts: [4],
      canonical: false,
    },
    {
      kind: "npm",
      name: "@excalidraw/excalidraw",
      version: "0.18.1",
      licence: "MIT",
      licenceName: "MIT License (MIT)",
      repository: "https://github.com/excalidraw/excalidraw.git",
      texts: [5],
      canonical: true,
    },
    {
      kind: "npm",
      name: "react",
      version: "19.1.0",
      licence: "MIT",
      licenceName: "MIT License (MIT)",
      repository: "https://github.com/facebook/react.git",
      texts: [6],
      canonical: false,
    },
  ],
  texts: [
    { name: "LICENSE", text: BSD3_LIBOPUS },
    { name: "LICENSE-APACHE", text: "Apache License\nVersion 2.0, January 2004\nhttp://www.apache.org/licenses/" },
    { name: "LICENSE-MIT", text: "Permission is hereby granted, free of charge, to any\nperson obtaining a copy of this software." },
    { name: "LICENSE (upstream source)", text: "Mozilla Public License Version 2.0\n==================================" },
    { name: "COPYING", text: BSD3_LIBOPUS },
    { name: "MIT", text: "MIT License\n\nCopyright (c) <year> <copyright holders>" },
    { name: "LICENSE", text: "MIT License\n\nCopyright (c) Meta Platforms, Inc. and affiliates." },
  ],
};
