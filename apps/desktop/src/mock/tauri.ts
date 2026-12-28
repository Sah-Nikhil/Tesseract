/**
 * The browser-side stand-in for the whole Tauri bridge.
 *
 * This is what makes the visual layer possible: with it installed, the entire React
 * app runs in the ordinary Vite dev server and Playwright can drive it with no Tauri,
 * no Rust, no Vault on disk and no phone.
 *
 * **It shims `window.__TAURI_INTERNALS__`, not `lib/api.ts`.** takyon mocks its one
 * `api.ts` seam, and that works there because that repo has one. Here thirteen files
 * import `@tauri-apps/api` directly and five official plugins sit on top of it, and
 * every one of them — `invoke`, `listen`, `convertFileSrc`, dialog, opener,
 * autostart, clipboard, updater — bottoms out in that single global. Shimming it
 * covers all of them and leaves `lib/api.ts` untouched, which matters: a mock that
 * required reshaping the seam would be a mock of code that does not ship.
 *
 * The exposure is worth restating, because it is silent: **nothing here can catch a
 * bug where the UI is right and the Rust behind it is wrong.** Fixture data always
 * renders beautifully. `cargo test --lib` is what covers that side, and
 * `docs/records/user_test.md` is where a claim about the real app gets settled.
 */

import type {
  FilterSpec,
  Insight,
  NewObject,
  ObjectPatch,
  Relationship,
  RelationshipSuggestionPayload,
  RelationshipType,
  StoredTie,
  TesseractObject,
} from "@tesseract/shared";
import { normalizeDevanagari, parseOriginalColumn, spellingSuggestions } from "@tesseract/shared";

/** v0.37.1 round 6: the mock Vault's learned spellings (newest first). */
const learnedSpellings: { word: string; latin: string }[] = [];
import * as vault from "./vault";
import { contentHash } from "../lib/phoneEdits";
import { drawingFingerprint as sharedFingerprint } from "../lib/drawingFingerprint";
import { titleFor } from "../lib/objectTitle";
import type { VaultGraph } from "../lib/api";

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;

// --- Event bus -------------------------------------------------------------

interface Listener {
  eventId: number;
  event: string;
  callbackId: number;
}

const callbacks = new Map<number, (payload: unknown) => void>();
const listeners: Listener[] = [];
let nextCallbackId = 1;
let nextEventId = 1;

/**
 * Deliver a Tauri event to everything listening for it.
 *
 * Exposed on `window.__tesseract_mock` so a spec can drive the surfaces that only
 * an event can reach — the pairing dialog, the failed-jobs toast, a tray Sync.
 */
function emit(event: string, payload: unknown) {
  for (const l of listeners) {
    if (l.event !== event) continue;
    callbacks.get(l.callbackId)?.({ event, id: l.eventId, payload });
  }
}

// --- Asset URLs ------------------------------------------------------------

const SWATCHES: Record<string, [string, string]> = {
  "whiteboard.png": ["#8d8069", "#ece0c6"],
  "desk.png": ["#6f8791", "#d7e6ec"],
  "adr-preview.png": ["#7f7699", "#e2dbf3"],
  "drawing-desk-photo.svg": ["#232a2e", "#9ab8c4"],
};

/** v0.39: files written by `save_drawing_file` in this page, by path, as data URLs. */
const writtenFiles = new Map<string, string>();

/** A silent 3:34 WAV, so the fixture's memo plays and shows the player's normal state. */
let silentAudio: string | null = null;
function silentAudioUrl(): string {
  if (silentAudio) return silentAudio;
  const rate = 3000;
  const samples = rate * 214;
  const bytes = new Uint8Array(44 + samples).fill(128);
  const view = new DataView(bytes.buffer);
  const tag = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  tag(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  tag(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true);
  view.setUint16(32, 1, true);
  view.setUint16(34, 8, true);
  tag(36, "data");
  view.setUint32(40, samples, true);
  silentAudio = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
  return silentAudio;
}

/**
 * What an `<img src>` resolves to in the browser.
 *
 * A real `convertFileSrc` hands back an `asset:` URL the webview can read off disk;
 * there is no disk here. Returning a data-URI swatch keeps every image card drawing
 * the same pixels every run — a fetched placeholder would put the network inside a
 * screenshot diff, and a missing image would silently change a card's height.
 */
function convertFileSrc(filePath: string): string {
  const written = writtenFiles.get(filePath);
  if (written) return written;
  const name = filePath.split(/[\\/]/).pop() ?? "";
  if (name.endsWith(".m4a")) return silentAudioUrl();
  const [bg, fg] = SWATCHES[name] ?? ["#26242100", "#8a8580"];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="300">` +
    `<rect width="480" height="300" fill="${bg}"/>` +
    `<circle cx="150" cy="120" r="54" fill="${fg}" opacity="0.55"/>` +
    `<rect x="60" y="200" width="360" height="14" rx="7" fill="${fg}" opacity="0.35"/>` +
    `<rect x="60" y="230" width="220" height="14" rx="7" fill="${fg}" opacity="0.2"/>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// --- Mutable state ---------------------------------------------------------
//
// The fixtures are the read model; these hold what a spec's own clicks change, so a
// toggle in Settings or a rename in Folders behaves like the real thing within one
// page. Reset on reload, which is exactly the isolation a Playwright test wants.

/**
 * The theme a spec asked for, read from the same localStorage key the app's boot
 * mirror uses.
 *
 * Without this the `theme` fixture did not work and **`board-inbox-light.png` was a
 * picture of the dark UI** (found 2026-09-22). The fixture writes `tesseract-theme`,
 * which is only the no-flash *mirror*; `config.json` is the source of truth, and
 * `App.tsx` re-applies it the moment `get_settings` resolves — the comment there says
 * so in as many words ("once settings resolve, config wins over a stale mirror"). So
 * the mirror said light, the mocked config said dark, and dark won a frame later.
 *
 * Seeding config from the mirror is not a test-only cheat: it is what a real Vault
 * looks like, because `applyThemePref` writes the mirror and `Settings.tsx` writes
 * config in the same action. A spec that sets one and not the other is describing a
 * machine that cannot exist.
 */
function bootTheme(): Partial<typeof vault.SETTINGS> {
  try {
    const v = localStorage.getItem("tesseract-theme");
    if (v === "dark" || v === "light" || v === "system") return { theme: v };
  } catch {
    // Private mode, blocked site data. Fall through to the fixture's own value.
  }
  return {};
}

/** v0.42.1: the main view a spec asked for. The real one lives only in config.json. */
function bootMainView(): Partial<typeof vault.SETTINGS> {
  try {
    if (localStorage.getItem("tesseract-mock-main-view") === "graph") return { mainView: "graph" };
  } catch {
    // As above.
  }
  return {};
}

let settings = { ...vault.SETTINGS, ...bootTheme(), ...bootMainView() };
const noteVersions = vault.NOTE_VERSIONS.map((v) => ({ ...v }));
let autostartEnabled = false;
let clipboardText = "https://example.com/pasted-link";

const objects = vault.OBJECTS.map((o) => ({ ...o }));
const collections = vault.COLLECTIONS.map((c) => ({ ...c }));
const tags = vault.TAGS.map((t) => ({ ...t }));
/** v0.44: what a found tie says besides its type. */
type Said = Partial<Pick<StoredTie, "strength" | "oneWay" | "kind" | "reason">>;
let relationships: (Omit<Relationship, "peer"> & Said)[] = vault.RELATIONSHIPS.map(({ peer: _peer, ...r }) => ({ ...r }));
let nextRelationship = 1;
let insights = vault.INSIGHTS.map((i) => ({ ...i }));
let devices = vault.DEVICES.map((d) => ({ ...d }));

/** v0.39: drawings' photos, pictures (the fingerprint each was drawn from) and readings. The
 *  fixture drawings' pictures are current, so the startup pass has nothing to draw unless a
 *  spec changes a drawing. */
const drawingFiles = vault.DRAWING_FILES.map((f) => ({ ...f }));
const drawingReadings = new Map<string, { reading: string | null; pending: boolean; failed?: boolean }>(
  Object.entries(vault.DRAWING_READINGS).map(([k, v]) => [k, { ...v }]),
);
/** Whether "Rust" has a captioning model (the fixture's does). */
const captionerInstalled = true;
const pictures = new Map<string, string>();
/** Fix round 3 (review r2 F18): the fingerprint Rust computes, mirrored in
 *  `lib/drawingFingerprint.ts` and checked against Rust's own corpus: relative geometry on the
 *  grid, styles (missing = Excalidraw's default), and whether each live photo is stored. */
function drawingFingerprint(content: string | null, drawingId: string): string | null {
  const stored = new Set(drawingFiles.filter((f) => f.drawingId === drawingId).map((f) => f.fileId));
  return sharedFingerprint(content, stored);
}
function base64Of(bytes: number[]): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.slice(i, i + 0x8000));
  return btoa(bin);
}

const leftLoose = new Set<string>();
const partsOf = (id: string) => collections.filter((c) => c.partOf === id).map((c) => c.id);
const find = (id: string) => objects.find((o) => o.id === id);

/** v0.49: a spec asks for groups to check through this key, before the page loads. */
function bootGroups(): vault.GroupSeed[] {
  try {
    return localStorage.getItem("tesseract-mock-groups") ? vault.GROUPS : [];
  } catch {
    return [];
  }
}
const groupSeeds = bootGroups();
if (groupSeeds.length > 0) objects.push(...structuredClone(vault.GROUP_NOTES));
/** Notes and boxes answered about, and the notes of the groups that were none. */
const checked: string[] = [];
const refused: string[] = [];
const groupsNow = () =>
  groupSeeds
    .filter((g) => !(g.boxId && checked.includes(g.boxId)))
    .map(({ noteIds, ...g }) => ({
      ...g,
      notes: noteIds
        .flatMap((id) => active().find((o) => o.id === id) ?? [])
        .filter((o) => !checked.includes(o.id) && !refused.includes(o.id))
        .filter((o) => o.primaryCollectionId === null || o.primaryCollectionId === g.boxId)
        .map((o) => ({ objectId: o.id, inBox: o.primaryCollectionId !== null })),
    }))
    .filter((g) => g.notes.length > 1);
interface GroupUndo {
  notes: (Partial<TesseractObject> & { id: string })[];
  boxes: { id: string; name: string; canvasBox?: unknown }[];
  made?: string;
  checked: string[];
  refused: string[];
}
function beforeAnswer(noteIds: string[], boxIds: (string | null)[]): GroupUndo {
  return structuredClone({
    notes: objects.filter((o) => noteIds.includes(o.id)).map(({ id, primaryCollectionId, filedByUser, canvasX, canvasY }) => ({ id, primaryCollectionId, filedByUser, canvasX, canvasY })),
    boxes: collections.filter((c) => boxIds.includes(c.id)).map(({ id, name, canvasBox }) => ({ id, name, canvasBox })),
    checked,
    refused,
  });
}
/** Rust's `layout_box`, roughly: four cards to a row, and the box as large as they need. */
function layoutBox(id: string) {
  const box = collections.find((c) => c.id === id)?.canvasBox;
  if (!box) return;
  const inside = active().filter((o) => o.primaryCollectionId === id);
  inside.forEach((o, i) => Object.assign(o, { canvasX: box.x + 24 + (i % 4) * 260, canvasY: box.y + 64 + Math.floor(i / 4) * 160 }));
  box.w = 28 + Math.min(4, Math.max(1, inside.length)) * 260;
  box.h = 72 + Math.max(1, Math.ceil(inside.length / 4)) * 160;
}
const active = () => objects.filter((o) => o.deletedAt === null);

/** v0.40.4: every Object under a filter, newest first, as `FilterSpec::where_clause` picks them. */
function timelineRows(f: FilterSpec): TesseractObject[] {
  const links = active().map((o) =>
    o.type === "bookmark" || o.type === "website"
      ? { ...o, extBookmark: { comment: o.extBookmark?.comment ?? null, picturePath: o.attachmentPath } }
      : o,
  );
  return [...links, ...vault.TIMELINE_ARCHIVE]
    .filter((o) => !f.types?.length || f.types.includes(o.type))
    .filter((o) => !f.collections?.length || f.collections.includes(o.primaryCollectionId ?? ""))
    .filter((o) => !f.tags?.length || f.tags.some((t) => vault.OBJECT_TAGS[o.id]?.includes(t)))
    .filter((o) => o.createdAt >= (f.dateFrom ?? -Infinity) && o.createdAt <= (f.dateTo ?? Infinity))
    .sort((x, y) => y.createdAt - x.createdAt);
}

/** v0.44: approving a found tie keeps what it said, and its id. */
function storeTie(i: Insight) {
  const { from, to, suggestedType: type, strength, oneWay, kind, reason } = i.payload as RelationshipSuggestionPayload;
  relationships = [
    ...relationships,
    { id: i.id, fromObjectId: from, toObjectId: to, type, origin: "ai_insight", createdAt: vault.FIXED_NOW, strength, oneWay, kind, reason },
  ];
}
function inboxTies(): StoredTie[] {
  const here = new Set(active().filter((o) => o.canvasId === vault.INBOX_CANVAS_ID).map((o) => o.id));
  const said = (x: Said) => ({ strength: x.strength ?? null, oneWay: x.oneWay ?? null, kind: x.kind ?? null, reason: x.reason ?? null });
  return [
    ...relationships.map((r): StoredTie => ({
      id: r.id, status: "approved", byHand: r.origin !== "ai_insight", from: r.fromObjectId, to: r.toObjectId, type: r.type, ...said(r),
    })),
    ...insights.filter((i) => i.kind === "relationship_suggestion" && i.status === "pending").map((i): StoredTie => {
      const p = i.payload as RelationshipSuggestionPayload;
      return { id: i.id, status: "pending", byHand: false, from: p.from, to: p.to, type: p.suggestedType, ...said(p) };
    }),
  ].filter((t) => here.has(t.from) && here.has(t.to));
}

/** A stored row as Rust lists it, with the summary of the Object at its other end. */
const withPeer = (r: (typeof relationships)[number], peerId: string): Relationship[] => {
  const o = active().find((x) => x.id === peerId);
  return o ? [{ ...r, peer: { id: o.id, title: o.title, aiTitle: o.aiTitle, type: o.type } }] : [];
};
for (const o of objects) {
  const fp = o.type === "canvas_drawing" ? drawingFingerprint(o.content, o.id) : null;
  if (fp) pictures.set(o.id, fp);
}

/** v0.36: the Notes whose stored text the phone wrote last (Rust's `content_source`), so a
 *  checkpoint labels its version Phone, as `checkpoint_core` does. */
const phoneWritten = new Set<string>();

/**
 * v0.36: a phone write landing on the desktop — what `POST /objects` / `PATCH
 * /objects/:id` do to the row, then the `objects-changed` event Rust sends after its
 * guard is released. `modifiedAt` moves forward, as Rust's LWW guarantees.
 */
function phoneEdit(id: string, patch: ObjectPatch, opts: { modifiedAt?: number; announce?: boolean } = {}) {
  const row = find(id);
  if (!row) throw new Error(`no object ${id}`);
  // v0.36 review (P1-2): a push keeps the phone's clock, which may run behind or ahead of
  // the desktop's; `opts.modifiedAt` sets it (a skewed phone).
  Object.assign(row, patch, { modifiedAt: opts.modifiedAt ?? Math.max(row.modifiedAt + 1, vault.FIXED_NOW + 1) });
  if (patch.content !== undefined) phoneWritten.add(id);
  // `announce: false`: the write has landed but its event (or the refetch after it) has not
  // reached the screen yet — the window a pending desktop autosave can still race.
  if (opts.announce !== false) emit("objects-changed", { ids: [id] });
}

/** v0.31.23: the scope `start_retag` / `retag_preview` take (`lib/api.ts` RetagScope). */
interface RetagScopeArg {
  kind: string;
  days?: number;
  count?: number;
  collectionId?: string;
  ids?: string[];
}
let retagRun: { startedAt: number; total: number; done: number; failed: number; active: boolean } | null = null;
/** v0.31.31: a memo-timing run, the same way (`memo_timings_progress`). */
let timingsRun: { startedAt: number; total: number; timed: number; skipped: number; failed: number; active: boolean } | null = null;

/** v0.31.31: what `match_terms` returns for a query — its letter/digit runs, the last one of 3+ a prefix. */
function matchTermsOf(query: string): { text: string; prefix: boolean }[] {
  return query
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((tok) => {
      const runs = tok.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      return runs.map((text, i) => ({ text, prefix: i === runs.length - 1 && text.length >= 3 }));
    });
}

/**
 * What Rust's `retag_scope_ids` would pick, roughly: live, unpinned, not a canvas. The
 * mock has no embeddings or Collection opt-outs to check.
 */
function retagScopeIds(scope: RetagScopeArg): string[] {
  const taggable = active().filter((o) => !o.pinned && o.type !== "custom_canvas");
  switch (scope.kind) {
    case "createdWithinDays":
      return taggable.filter((o) => o.createdAt >= vault.FIXED_NOW - (scope.days ?? 0) * 86_400_000).map((o) => o.id);
    case "lastChanged":
      return [...taggable].sort((x, y) => y.modifiedAt - x.modifiedAt).slice(0, scope.count ?? 0).map((o) => o.id);
    case "collection":
      return taggable.filter((o) => o.primaryCollectionId === scope.collectionId).map((o) => o.id);
    case "objects":
      return taggable.filter((o) => (scope.ids ?? []).includes(o.id)).map((o) => o.id);
    default:
      return taggable.map((o) => o.id);
  }
}

/** Title-substring match, which is what both search commands reduce to here. */
function matchTitle(query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return active().filter(
    (o) =>
      (o.title ?? "").toLowerCase().includes(q) ||
      (o.aiTitle ?? "").toLowerCase().includes(q) ||
      (o.aiSummary ?? "").toLowerCase().includes(q) ||
      (o.content ?? "").toLowerCase().includes(q),
  );
}

// --- Commands --------------------------------------------------------------

/**
 * One entry per Tauri command the frontend can issue.
 *
 * Writes mutate the arrays above and read paths recompute from them, so a spec that
 * clicks Approve on an Insight sees the card leave. What a write does NOT do is
 * anything the Rust would: no embedding, no Sync, no job queue. A command whose only
 * product is a side effect in Rust returns `null` and is honest about it.
 */
/** `versions.rs::is_blank`: blank text, or a Tiptap doc with no text and no image. */
function mockIsBlank(content: string, format: string): boolean {
  if (!content.trim()) return true;
  if (format !== "tiptap") return false;
  const substance = (node: unknown): boolean => {
    if (!node || typeof node !== "object") return false;
    const n = node as { type?: string; text?: string; content?: unknown[] };
    if (typeof n.text === "string" && n.text.trim()) return true;
    if (n.type === "image") return true;
    return (n.content ?? []).some(substance);
  };
  try {
    return !substance(JSON.parse(content));
  } catch {
    return false;
  }
}

const spokenLanguages = () => settings.speechLanguages ?? ["en"];

const COMMANDS: Record<string, Handler> = {
  // --- Vault, objects ---
  vault_status: () => true,
  choose_vault: (a) => {
    if (a.mainView) settings = { ...settings, mainView: a.mainView as typeof settings.mainView };
    return a.path ?? "C:/Vault";
  },
  inspect_vault: () => null,
  get_settings: () => settings,
  update_settings: (a) => {
    settings = { ...settings, ...(a.patch as Partial<typeof settings>) };
    return settings;
  },
  set_ai_data_dir: (a) => {
    settings = { ...settings, aiDataDir: (a.path as string | null) ?? null };
    return settings;
  },

  list_objects: (a) => {
    const type = a.objectType as string | null;
    return active().filter((o) => !type || o.type === type);
  },
  // v0.39: a drawing's row carries its picture's reading.
  get_object: (a) => {
    const row = find(a.id as string);
    if (!row) return null;
    if (row.type !== "canvas_drawing") return row;
    // Fix round 2 contract (reviews R6/R15): a reading shows only while the stored picture was
    // drawn from the current scene; otherwise one is pending (a new picture is due), unless the
    // captioner is missing (`captionerInstalled`) or reading failed.
    const fp = drawingFingerprint(row.content, row.id);
    const r = drawingReadings.get(row.id);
    if (!fp) return { ...row, drawingReading: null, drawingReadingPending: false, drawingReadingFailed: false };
    if (pictures.get(row.id) !== fp)
      return { ...row, drawingReading: null, drawingReadingPending: captionerInstalled, drawingReadingFailed: false };
    return {
      ...row,
      drawingReading: r?.reading ?? null,
      drawingReadingPending: captionerInstalled && !r?.failed && (r?.pending ?? false),
      drawingReadingFailed: r?.failed ?? false,
    };
  },
  create_object: (a) => {
    const input = a.input as NewObject;
    const row = {
      ...objects[0],
      ...input,
      id: `obj-new-${objects.length}`,
      aiTitle: null,
      aiSummary: null,
      primaryCollectionId: null,
      pinned: false,
      listPinned: false,
      deletedAt: null,
      attachmentPath: null,
      createdAt: vault.FIXED_NOW,
      modifiedAt: vault.FIXED_NOW,
      canvasId: input.canvasId ?? null,
      canvasX: input.canvasX ?? null,
      canvasY: input.canvasY ?? null,
    };
    objects.unshift(row);
    return row;
  },
  // v0.35 (ADR-0055): note history. A restore keeps the current text as a "restore"
  // version and writes the old one, as `restore_version_core` does; a checkpoint
  // records nothing here (the mock has no clock of edits to compare).
  list_note_versions: (a) =>
    noteVersions
      .filter((v) => v.objectId === a.id)
      .sort((x, y) => y.createdAt - x.createdAt)
      .map(({ content: _c, contentFormat: _f, ...summary }) => summary),
  get_note_version: (a) => {
    const v = noteVersions.find((x) => x.id === a.versionId && x.objectId === a.id);
    if (!v) throw new Error("not found");
    return v;
  },
  // v0.36: records the stored text when it differs from the newest version, labelled by
  // who wrote it (`checkpoint_core`); before v0.36 this recorded nothing.
  checkpoint_note_version: (a) => {
    const row = find(a.id as string);
    if (!row || row.type !== "note") return false;
    const current = row.content ?? "";
    // A blank body is never a version (`record_at`'s `is_blank`).
    if (mockIsBlank(current, row.contentFormat ?? "tiptap")) return false;
    // Drafts left out, as `newest_version` does (ADR-0055 Amendment 5).
    const newest = noteVersions
      .filter((v) => v.objectId === row.id && !v.isDraft)
      .sort((x, y) => y.createdAt - x.createdAt)[0];
    if (newest && newest.content === current) return false;
    noteVersions.unshift({
      id: `ver-checkpoint-${noteVersions.length}`,
      objectId: row.id,
      title: row.title,
      createdAt: row.modifiedAt,
      source: phoneWritten.has(row.id) ? "phone" : "desktop",
      content: current,
      byteLen: new TextEncoder().encode(current).length,
      contentFormat: row.contentFormat ?? "tiptap",
    });
    return true;
  },
  // v0.36 (ADR-0055 Amendments 4, 5): refused desktop typing kept as a marked draft, as
  // `record_draft_core` does; the note's text is untouched.
  record_draft_version: (a) => {
    const row = find(a.id as string);
    if (!row || row.type !== "note") throw new Error("not found");
    if (row.deletedAt !== null) throw new Error("this note is in the Trash");
    const content = a.content as string;
    const newest = noteVersions
      .filter((v) => v.objectId === row.id && v.isDraft)
      .sort((x, y) => y.createdAt - x.createdAt)[0];
    // Fix round 21: a blank draft is recorded too, as `record_draft_core` does now.
    if (newest && newest.content === content) return null;
    const id = `ver-draft-${noteVersions.length}`;
    noteVersions.unshift({
      id,
      objectId: row.id,
      title: row.title,
      createdAt: Math.max(row.modifiedAt, vault.FIXED_NOW) + 1,
      source: "desktop",
      content,
      byteLen: new TextEncoder().encode(content).length,
      contentFormat: row.contentFormat ?? "tiptap",
      isDraft: true,
    });
    return id;
  },
  // v0.36 fix round 4: the frontend's answer to `close-requested`. A spec reads
  // `window.__closed` to see that the close was carried out, and when. Fix round 13: answered
  // by the mock's copy of Rust's close queue (`closeQueue` below, mirroring `close.rs`).
  finish_close: (a) => closeQueue.finish(Number(a.seq)),
  // v0.36 fix round 11: a Close/Quit acknowledged (Rust won't force it) and "Don't quit".
  close_ack: (a) => {
    const w = window as unknown as { __closeAcks?: unknown[] };
    (w.__closeAcks ??= []).push(a.seq);
    return closeQueue.ack(Number(a.seq));
  },
  cancel_close: (a) => {
    const w = window as unknown as { __closeCancels?: unknown[] };
    (w.__closeCancels ??= []).push(a.seq);
    return closeQueue.cancel(Number(a.seq));
  },
  // Fix round 16: the running app-ending close brings a hidden window back (`window.__reveals`).
  reveal_for_close: (a) => closeQueue.reveal(Number(a.seq)),
  // Fix round 13: the updater's restart, queued like any close.
  // Fix round 14: stops the model servers before a Windows update installs (none in the mock).
  prepare_update_install: () => null,
  request_restart: () => {
    closeQueue.request("restart");
    return null;
  },
  // v0.36 (ADR-0055 Amendment 5a): `keep_typing_core` — checkpoint the stored text, then
  // write the typing over it, in one call.
  // v0.36 fix round 5: App.tsx says it listens for `close-requested`.
  close_listener_ready: () => {
    (window as unknown as { __listenerReady?: boolean }).__listenerReady = true;
    return null;
  },
  keep_desktop_typing: (a) => {
    const row = find(a.id as string);
    if (!row || row.type !== "note") throw new Error("not found");
    if (row.deletedAt !== null) throw new Error("this note is in the Trash");
    // Fix round 20: conditional, as `keep_typing_core` is — refused unless the stored body is one
    // of the expected ones (or already the typing).
    const expected = a.expected as string[] | null | undefined;
    const keepPatch = a.patch as ObjectPatch;
    if (expected && expected.length > 0) {
      const current = row.content ?? "";
      if (keepPatch.content !== current && !expected.includes(contentHash(current))) throw new Error("note-changed-elsewhere");
    }
    COMMANDS.checkpoint_note_version({ id: row.id });
    // Fix round 6: the version holding the text about to be replaced (`version_holding_stored`).
    const replaced = row.content ?? "";
    let holder = noteVersions
      .filter((v) => v.objectId === row.id && !v.isDraft && v.content === replaced)
      .sort((x, y) => y.createdAt - x.createdAt)[0];
    // Fix round 7 (review r6, P2-1): a blank body gets a version of its own, as Rust does.
    if (mockIsBlank(replaced, row.contentFormat ?? "tiptap")) {
      holder = {
        id: `ver-blank-${noteVersions.length}`,
        objectId: row.id,
        title: row.title,
        createdAt: Math.max(row.modifiedAt, vault.FIXED_NOW) + 1,
        source: phoneWritten.has(row.id) ? "phone" : "desktop",
        content: replaced,
        byteLen: new TextEncoder().encode(replaced).length,
        contentFormat: row.contentFormat ?? "tiptap",
      };
      noteVersions.unshift(holder);
    }
    const patch = a.patch as ObjectPatch;
    Object.assign(row, patch, { modifiedAt: vault.FIXED_NOW });
    if (patch.content !== undefined) phoneWritten.delete(row.id);
    return { object: row, phoneVersionId: holder?.id ?? null };
  },
  restore_note_version: (a) => {
    const row = find(a.id as string);
    const v = noteVersions.find((x) => x.id === a.versionId && x.objectId === a.id);
    if (!row || !v) throw new Error("not found");
    const current = row.content ?? "";
    // Fix round 8: `{ object, replacedVersionId }`, as `restore_version_kept_core` returns.
    if (current === v.content && (row.contentFormat ?? "tiptap") === v.contentFormat) {
      return { object: row, replacedVersionId: null };
    }
    const replacedVersionId = `ver-restore-${noteVersions.length}`;
    noteVersions.unshift({
      ...v,
      id: replacedVersionId,
      title: row.title,
      createdAt: vault.FIXED_NOW,
      source: "restore",
      content: current,
      byteLen: new TextEncoder().encode(current).length,
      contentFormat: row.contentFormat ?? "tiptap",
    });
    Object.assign(row, { content: v.content, title: v.title, contentFormat: v.contentFormat, modifiedAt: vault.FIXED_NOW });
    return { object: row, replacedVersionId };
  },
  // v0.36 review (P2-1): `base` as `patch_object_core_based` checks it — a content write
  // based on a body that has since been replaced (by the phone or another desktop editor) is refused, nothing written. The desktop's
  // clock stamps it (the pinned now), even below a fast phone's `modifiedAt`, as in Rust.
  update_object: (a) => {
    const row = find(a.id as string);
    if (!row) return null;
    const patch = a.patch as ObjectPatch;
    const base = a.base as string | null | undefined;
    // Fix round 16 (full pass A2): a full compare-and-swap, whoever wrote the stored body.
    if (base && patch.content !== undefined) {
      const stored = row.content ?? "";
      if (stored !== patch.content && contentHash(stored) !== base) {
        throw new Error("note-changed-elsewhere");
      }
    }
    Object.assign(row, patch, { modifiedAt: vault.FIXED_NOW });
    if (patch.content !== undefined) phoneWritten.delete(row.id);
    return row;
  },
  // v0.31.31: what `set_memo_transcript_core` does, minus the jobs: one paragraph per
  // non-empty line, the title untouched, the transcript the user's.
  set_memo_transcript: (a) => {
    const row = find(a.id as string);
    if (!row) throw new Error("this memo no longer exists");
    const paragraphs = (a.text as string)
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (paragraphs.length === 0) throw new Error("a transcript can't be empty");
    row.content = JSON.stringify({
      type: "doc",
      content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
    });
    row.transcriptBy = "user";
    row.transcriptSegments = null;
    row.modifiedAt = vault.FIXED_NOW;
    return row;
  },
  // v0.37.1 round 6: what `memo_spelling_suggestions` does for a memo nobody edited yet (the
  // mock does not check that the words shown are the derived Latin).
  memo_spelling_suggestions: (a) => {
    // Read through `get_object`, so a spec that replaces it is seen here too.
    const row = COMMANDS.get_object({ id: a.id }) as (Record<string, unknown> & { id: string }) | null;
    const original = parseOriginalColumn(row?.transcriptOriginal);
    if (!row || !original || row.transcriptBy === "user") return [];
    return spellingSuggestions(original.text, (a.text as string).split(/\s+/).join(" "));
  },
  learn_spelling: (a) => {
    const word = normalizeDevanagari(a.word as string);
    const i = learnedSpellings.findIndex((s) => s.word === word);
    if (i >= 0) learnedSpellings.splice(i, 1);
    learnedSpellings.unshift({ word, latin: a.latin as string });
    return null;
  },
  forget_spelling: (a) => {
    const i = learnedSpellings.findIndex((s) => s.word === (a.word as string));
    if (i >= 0) learnedSpellings.splice(i, 1);
    return null;
  },
  list_learned_spellings: () => [...learnedSpellings],
  // v0.37.1 round 4: what `set_transcript_view_core` does — the edit kept, the view chosen, the
  // words shown in Devanagari (the mock does not track the script: a spec sets it).
  set_transcript_view: (a) => {
    const row = find(a.id as string) as (Record<string, unknown> & { id: string }) | undefined;
    if (!row) throw new Error("this memo no longer exists");
    row.transcriptView = a.view === "original" ? "original" : null;
    row.modifiedAt = vault.FIXED_NOW;
    return row;
  },
  // v0.37: the Rust queues a `transcribe` job; here nothing runs, the memo stays as it is.
  transcribe_memo_again: (a) => {
    const row = find(a.id as string);
    if (!row || row.type !== "voice_memo") throw new Error("only a voice memo can be transcribed again");
    return null;
  },
  delete_object: (a) => {
    const row = find(a.id as string);
    if (row) row.deletedAt = vault.FIXED_NOW;
    return null;
  },
  update_object_position: (a) => {
    const row = find(a.id as string);
    if (row) {
      row.canvasX = a.x as number;
      row.canvasY = a.y as number;
    }
    return null;
  },
  set_pinned: (a) => {
    const row = find(a.id as string);
    if (row) row.pinned = a.pinned as boolean;
    return null;
  },
  set_task_status: (a) => {
    const row = find(a.objectId as string);
    if (row?.extTask) row.extTask = { ...row.extTask, status: a.status as string };
    return null;
  },
  set_bookmark_comment: (a) => {
    const row = find(a.objectId as string);
    if (row) row.extBookmark = { comment: (a.comment as string | null) ?? null };
    return null;
  },

  // --- Attachments ---
  list_attachments: (a) => vault.ATTACHMENTS.filter((x) => x.objectId === a.objectId),
  save_attachment: () => vault.ATTACHMENTS[0],
  copy_image_to_clipboard: () => null,

  // --- Drawings (v0.39) ---
  // The fingerprint is the stored scene's hash here (Rust's ignores moves, ids and versions;
  // the mock has no need to). A drawing with no live element has none.
  drawings_needing_picture: () =>
    active()
      .filter((o) => o.type === "canvas_drawing")
      .flatMap((o) => {
        const fp = drawingFingerprint(o.content, o.id);
        return fp && pictures.get(o.id) !== fp ? [{ id: o.id, fingerprint: fp }] : [];
      }),
  drawing_needs_picture: (a) => {
    const row = find(a.id as string);
    if (!row || row.type !== "canvas_drawing") return null;
    const fp = drawingFingerprint(row.content, row.id);
    return fp && pictures.get(row.id) !== fp ? fp : null;
  },
  // Fix round 1 (review P2-7): the scene and its fingerprint from one read.
  drawing_picture_source: (a) => {
    const row = find(a.id as string);
    if (!row || row.type !== "canvas_drawing" || row.deletedAt !== null) return null;
    const fp = drawingFingerprint(row.content, row.id);
    return fp && pictures.get(row.id) !== fp ? { fingerprint: fp, content: row.content ?? "[]" } : null;
  },
  save_drawing_picture: (a) => {
    const row = find(a.id as string);
    if (!row) throw new Error("not found");
    if (drawingFingerprint(row.content, row.id) !== a.fingerprint) return false;
    pictures.set(row.id, a.fingerprint as string);
    // A new picture waits for its reading (`caption`), as `save_drawing_picture` queues it.
    drawingReadings.set(row.id, { reading: null, pending: true });
    emit("drawing-reading-changed", { id: row.id });
    return true;
  },
  save_drawing_file: (a) => {
    const drawingId = a.drawingId as string;
    const fileId = a.fileId as string;
    if (drawingFiles.some((f) => f.drawingId === drawingId && f.fileId === fileId)) return null;
    const mimeType = a.mimeType as string;
    const ext = mimeType.split("/")[1]?.replace(/\+.*$/, "") ?? "bin";
    const filePath = `C:/Vault/attachments/drawing-${fileId}.${ext}`;
    writtenFiles.set(filePath, `data:${mimeType};base64,${base64Of(a.bytes as number[])}`);
    drawingFiles.push({ drawingId, fileId, mimeType, filePath });
    // A late photo changes the drawing's fingerprint, so its reading may change (contract A).
    emit("drawing-reading-changed", { id: drawingId });
    return null;
  },
  drawing_files: (a) =>
    drawingFiles
      .filter((f) => f.drawingId === a.drawingId)
      .map(({ fileId, mimeType, filePath }) => ({ fileId, mimeType, filePath })),
  // v0.39 fix round 5: no files on disk in the browser; a spec that drives an OS drop
  // (`tauri://drag-drop`) answers this with the bytes it wants read.
  read_dropped_photo: (a) => {
    throw new Error(`no file at ${String(a.path)} in the browser mock`);
  },
  import_files_to_vault: (a) =>
    (a.paths as string[]).map((path) => {
      if (path.includes("broken")) throw new Error("The file could not be read");
      const row = {
        ...objects[0],
        id: `obj-file-${objects.length}`,
        type: path.endsWith(".pdf") ? ("pdf" as const) : ("image" as const),
        title: path.split("/").pop()!,
        content: null,
        aiTitle: null,
        aiSummary: null,
        primaryCollectionId: null,
        deletedAt: null,
        attachmentPath: null,
        canvasId: a.canvasId as string,
        canvasX: a.baseX as number,
        canvasY: a.baseY as number,
      };
      objects.unshift(row);
      return row;
    }),

  // --- Canvas ---
  get_inbox: () => vault.CANVASES[vault.INBOX_CANVAS_ID],
  list_canvas_objects: (a) => active().filter((o) => o.canvasId === a.canvasId),
  next_spawn_spot: () => [120, 860],
  save_canvas_scene: () => null,
  list_collections: () => collections,
  create_collection: (a) => {
    const row = {
      id: `col-new-${collections.length}`,
      name: a.name as string,
      createdBy: "user" as const,
      createdAt: vault.FIXED_NOW,
      canvasBox: { x: a.x as number, y: a.y as number, w: a.w as number, h: a.h as number },
      suggestTags: true,
      quickOpenRank: null,
      layoutLocked: false,
    };
    collections.push(row);
    return row;
  },
  update_collection_bounds: (a) => {
    const c = collections.find((x) => x.id === a.id);
    if (c) c.canvasBox = { x: a.x as number, y: a.y as number, w: a.w as number, h: a.h as number };
    return null;
  },
  rename_collection: (a) => {
    const c = collections.find((x) => x.id === a.id);
    if (c) c.name = a.name as string;
    return null;
  },
  relayout_collection: () => null,
  set_collection_layout_locked: (a) => {
    const c = collections.find((x) => x.id === a.id);
    if (c) c.layoutLocked = a.locked as boolean;
    return null;
  },
  set_collection_quick_open: (a) => {
    const c = collections.find((x) => x.id === a.id);
    if (c) c.quickOpenRank = (a.on as boolean) ? collections.length : null;
    return null;
  },
  reorder_quick_open: (a) => {
    (a.orderedIds as string[]).forEach((id, i) => {
      const c = collections.find((x) => x.id === id);
      if (c) c.quickOpenRank = i;
    });
    return null;
  },
  set_collection_suggest_tags: (a) => {
    const c = collections.find((x) => x.id === a.id);
    if (c) c.suggestTags = a.suggest as boolean;
    return null;
  },
  assign_to_collection: (a) => {
    const row = find(a.objectId as string);
    if (row) {
      row.primaryCollectionId = (a.collectionId as string | null) ?? null;
      row.filedByUser = a.collectionId !== null;
    }
    return null;
  },
  place_object_in_box: () => null,

  // --- Checking a group of notes (v0.49) ---
  group_cards: () => groupsNow(),
  answer_group: (a) => {
    const [noteIds, left] = [a.noteIds as string[], a.left as string[]];
    const boxId = a.boxId as string | null;
    const undo = beforeAnswer([...noteIds, ...left], [boxId, a.into as string | null]);
    let into = (a.into ?? boxId) as string | null;
    if (!into) {
      into = `col-new-${collections.length}`;
      collections.push({ ...vault.COLLECTIONS[0], id: into, name: a.name as string, createdBy: "user", canvasBox: { x: 0, y: 1300, w: 480, h: 360 }, quickOpenRank: null });
      undo.made = into;
    } else if (!a.into && a.name) collections.find((c) => c.id === into)!.name = a.name as string;
    for (const o of objects) {
      if (noteIds.includes(o.id)) Object.assign(o, { primaryCollectionId: into, filedByUser: true });
      if (left.includes(o.id) && o.primaryCollectionId) Object.assign(o, { primaryCollectionId: null, canvasY: (o.canvasY ?? 0) + 700 });
    }
    layoutBox(into);
    checked.push(...noteIds, ...left);
    if (boxId) checked.push(boxId);
    return { collectionId: into, undo };
  },
  refuse_group: (a) => {
    const noteIds = a.noteIds as string[];
    const undo = beforeAnswer(noteIds, [a.boxId as string | null]);
    for (const o of objects) if (noteIds.includes(o.id)) o.primaryCollectionId = null;
    refused.push(...noteIds);
    if (a.boxId) checked.push(a.boxId as string);
    return { undo };
  },
  undo_group_answer: (a) => {
    const undo = a.undo as GroupUndo;
    for (const was of undo.notes) Object.assign(find(was.id)!, was);
    for (const was of undo.boxes) Object.assign(collections.find((c) => c.id === was.id)!, was);
    if (undo.made) collections.splice(collections.findIndex((c) => c.id === undo.made), 1);
    checked.splice(0, checked.length, ...undo.checked);
    refused.splice(0, refused.length, ...undo.refused);
    return null;
  },

  // --- Choosing a box for a loose note (v0.48) ---
  // Two loose notes, always offered the same boxes: what Rust learns from an answer can't be seen here.
  // With them the notes of a refused group; those of a waiting one are left out.
  box_choices: () =>
    ["obj-note-review", "obj-task-release", ...refused]
      .filter((id) => !groupsNow().some((g) => g.notes.some((n) => n.objectId === id)))
      .filter((id) => !leftLoose.has(id) && active().some((o) => o.id === id && o.primaryCollectionId === null))
      .map((objectId) => ({ objectId, boxes: [{ id: "col-shipping", parts: [] }, { id: "col-writing", parts: [] }, { id: "col-research", parts: partsOf("col-research") }] })),
  leave_loose: (a) => {
    if (a.leave) leftLoose.add(a.objectId as string);
    else leftLoose.delete(a.objectId as string);
    return null;
  },

  // --- Custom Canvas (v0.17, ADR-0020) ---
  create_custom_canvas: (a) => {
    const row = {
      ...objects[0],
      id: `obj-canvas-new-${objects.length}`,
      type: "custom_canvas" as const,
      title: a.name as string,
      content: null,
      primaryCollectionId: null,
      canvasId: a.parentCanvasId as string,
      canvasX: a.x as number,
      canvasY: a.y as number,
    };
    objects.unshift(row);
    return row;
  },
  get_custom_canvas: (a) => {
    const host = find(a.objectId as string);
    return {
      canvas: vault.CANVASES[vault.FIELD_CANVAS_ID],
      hostObject: host ?? objects[0],
      breadcrumb: [
        { objectId: null, name: "Inbox" },
        { objectId: a.objectId as string, name: host?.title ?? "Canvas" },
      ],
      depth: 1,
    };
  },
  canvas_host_object: () => null, // v0.31.1: mock canvases have no Ctrl+K deep link
  rename_custom_canvas: (a) => {
    const row = find(a.objectId as string);
    if (row) row.title = a.name as string;
    return null;
  },
  canvas_previews: (a) => (a.objectIds as string[]).map(vault.canvasPreviewFor),
  create_canvas_object: (a) => ({ ...objects[0], ...(a.input as NewObject), id: "obj-canvas-child" }),
  list_canvas_trash_children: () =>
    objects.filter((o) => vault.TRASHED_CANVAS_CHILDREN.includes(o.id)),

  // --- Sync + AI ---
  run_sync: () => ({
    embedded: 4,
    filed: 3,
    newClusters: 1,
    loose: 7,
    pinnedUntouched: 1,
    named: 1,
    tagged: 5,
    generativeSkipped: false,
    collectionsCleaned: 0,
    awaitingEmbedding: 0,
  }),
  model_status: () => vault.MODEL_STATUS,
  list_slots: () => vault.SLOTS,
  // As in Rust: Hindi has a model of its own, needed while the user speaks it.
  speech_models_status: () => ({
    languages: spokenLanguages(),
    models: [{ ...vault.HINDI_SPEECH, needed: spokenLanguages().includes("hi") }],
  }),
  download_model: () => null,
  download_llama_server: () => null,
  delete_model: () => null,
  cancel_download: () => null,
  ai_setup_status: () => {
    const all = vault.AI_SETUP_STATUS;
    if (spokenLanguages().includes("hi")) return all;
    const items = all.items.filter((i) => i.slot !== "hindi-speech");
    return { ...all, items, remainingBytes: items.reduce((n, i) => n + i.remaining, 0) };
  },
  ai_setup_estimate: (a) => {
    const hindi = (a.languages as string[]).includes("hi");
    const items = vault.AI_SETUP_STATUS.items.filter((i) => hindi || i.slot !== "hindi-speech");
    // A new folder has none of them yet.
    const remainingBytes = items.reduce((n, i) => n + i.bytes, 0);
    return { pending: true, remainingBytes, neededBytes: Math.round(remainingBytes * 1.05), freeBytes: vault.AI_SETUP_STATUS.freeBytes };
  },
  start_ai_setup: () => ({ ...vault.AI_SETUP_STATUS, phase: "running", runTotal: vault.AI_SETUP_STATUS.remainingBytes }),
  stop_ai_setup: () => ({ ...vault.AI_SETUP_STATUS, phase: "stopped" }),
  pending_jobs_count: () => 3,
  queue_summary: () => vault.QUEUE_ROWS,
  retry_failed_jobs: () => 1,
  failed_jobs: () => vault.FAILED_JOBS,
  failed_jobs_for_object: (a) => vault.FAILED_JOBS.filter((j) => j.objectId === a.objectId),
  refresh_link_preview: () => null,
  // v0.31.23: a re-tag run. Starting one records it here, at 0%, and nothing advances
  // it — there is no drain. A spec that wants a bar part-way, or a run that ends,
  // replaces `retag_progress` (`setCommand`). The default is no run, so no other
  // screenshot grows a bar.
  retag_preview: (a) => ({ objects: retagScopeIds(a.scope as RetagScopeArg).length, secondsPerObject: 3.6 }),
  start_retag: (a) => {
    const ids = retagScopeIds(a.scope as RetagScopeArg);
    const asked = (a.scope as RetagScopeArg).ids?.length ?? ids.length;
    if (ids.length > 0) {
      retagRun = { startedAt: vault.FIXED_NOW, total: (retagRun?.active ? retagRun.total : 0) + ids.length, done: 0, failed: 0, active: true };
    }
    return { objects: ids.length, skipped: Math.max(0, asked - ids.length) };
  },
  retag_progress: () => retagRun,
  // v0.31.31: memo timings. Two memos in the fixture could have them; a run starts at 0%.
  memo_timings_preview: () => ({ memos: 2, audioSeconds: 274, estimatedSeconds: 31.4 }),
  start_memo_timings: () => {
    timingsRun = { startedAt: vault.FIXED_NOW, total: 2, timed: 0, skipped: 0, failed: 0, active: true };
    return { memos: 2 };
  },
  memo_timings_progress: () => timingsRun,
  cancel_memo_timings: () => {
    const run = timingsRun;
    timingsRun = run ? { ...run, total: run.timed + run.skipped + run.failed, active: false } : null;
    return { removed: run ? run.total - run.timed - run.skipped - run.failed : 0, timed: run?.timed ?? 0 };
  },
  cancel_retag: () => {
    const run = retagRun;
    retagRun = run ? { ...run, total: run.done + run.failed, active: false } : null;
    return { removed: run ? run.total - run.done - run.failed : 0, done: run?.done ?? 0 };
  },

  // --- Relationships + tags ---
  list_relationships: (a) => ({
    outgoing: relationships.filter((r) => r.fromObjectId === a.objectId).flatMap((r) => withPeer(r, r.toObjectId)),
    incoming: relationships.filter((r) => r.toObjectId === a.objectId).flatMap((r) => withPeer(r, r.fromObjectId)),
  }),
  // v0.42: as `create_relationship_core` does: two different live ends, and a repeat
  // returns the stored row with its first origin.
  create_relationship: (a) => {
    const { from, to, type, origin } = a as { from: string; to: string; type: RelationshipType; origin: Relationship["origin"] };
    if (from === to) throw new Error("An Object can't be linked to itself.");
    const live = new Set(active().map((o) => o.id));
    if (!live.has(from) || !live.has(to)) throw new Error("One of these Objects is in the Trash or no longer exists.");
    let row = relationships.find((r) => r.fromObjectId === from && r.toObjectId === to && r.type === type);
    if (!row) {
      row = { id: `rel-new-${nextRelationship++}`, fromObjectId: from, toObjectId: to, type, origin, createdAt: vault.FIXED_NOW };
      relationships = [...relationships, row];
    }
    return withPeer(row, to)[0];
  },
  delete_relationship: (a) => {
    relationships = relationships.filter((r) => r.id !== a.id);
    return null;
  },
  // A retyped wikilink becomes hand-set (`update_relationship_type_core`).
  update_relationship_type: (a) => {
    relationships = relationships.map((r) => {
      if (r.id !== a.id || r.type === a.type) return r;
      const origin = r.origin === "manual_wikilink" ? "manual_picker" : r.origin;
      return { ...r, type: a.type as RelationshipType, origin };
    });
    return null;
  },
  // v0.42: `commands/graph.rs`, from the same rows every other command here reads and writes.
  vault_graph: (): VaultGraph => {
    const live = active();
    const ids = new Set(live.map((o) => o.id));
    return {
      inboxId: vault.INBOX_CANVAS_ID,
      objects: live
        .map((o) => ({
          id: o.id,
          type: o.type,
          label: titleFor(o),
          canvasId: o.canvasId,
          primaryCollectionId: o.primaryCollectionId,
          hostedCanvasId: o.id === vault.FIELD_CANVAS_OBJECT_ID ? vault.FIELD_CANVAS_ID : null,
        }))
        .sort((x, y) => (x.id < y.id ? -1 : 1)),
      collections: collections.map(({ id, name }) => ({ id, name })).sort((x, y) => x.name.localeCompare(y.name)),
      relationships: relationships.filter((r) => ids.has(r.fromObjectId) && ids.has(r.toObjectId)),
    };
  },
  reconcile_wikilinks: () => "applied",
  // v0.35 Amendment 3: the pending list. A spec seeds `window.__pendingLinks` (also before
  // boot, from an init script) and reads the calls from `window.__reconciledPending`.
  list_pending_link_reconciles: () => [...((window as unknown as { __pendingLinks?: string[] }).__pendingLinks ?? [])],
  reconcile_pending_links: (a) => {
    const w = window as unknown as { __pendingLinks?: string[]; __reconciledPending?: unknown[] };
    (w.__reconciledPending ??= []).push(a);
    w.__pendingLinks = (w.__pendingLinks ?? []).filter((id) => id !== a.noteId);
    return "applied";
  },
  list_tags: () => tags,
  list_object_tags: (a) => vault.tagsOf(a.objectId as string),
  add_tag: (a) => ({ id: `tg-new-${tags.length}`, name: a.name as string }),
  remove_tag: () => null,
  list_tags_with_counts: () => vault.tagCountsGlobal(),
  list_tag_members: (a) =>
    active()
      .filter((o) => (vault.OBJECT_TAGS[o.id] ?? []).includes(a.tagId as string))
      .map((o) => ({ ...o, tags: vault.tagsOf(o.id) })),
  rename_tag: (a) => {
    const t = tags.find((x) => x.id === a.id);
    if (t) t.name = a.name as string;
    return t ?? tags[0];
  },
  merge_tags: () => null,
  delete_tag: () => null,

  // --- Ties on the Inbox (v0.44) ---
  inbox_ties: () => inboxTies(),
  // What Rust calls the undo is opaque to the screen; here it is both tables as they were.
  approve_ties: (a) => {
    const undo = { insights, relationships };
    const found = insights.filter((i) => (a.ids as string[]).includes(i.id) && i.kind === "relationship_suggestion");
    found.forEach(storeTie);
    insights = insights.filter((i) => !found.includes(i));
    return { count: found.length, ...undo };
  },
  remove_ties: (a) => {
    const undo = { insights, relationships };
    const ids = new Set(inboxTies().filter((t) => !t.byHand && (a.ids as string[]).includes(t.id)).map((t) => t.id));
    insights = insights.filter((i) => !ids.has(i.id));
    relationships = relationships.filter((r) => !ids.has(r.id));
    return { count: ids.size, ...undo };
  },
  restore_ties: (a) => {
    ({ insights, relationships } = a.undo as { insights: typeof insights; relationships: typeof relationships });
    return null;
  },

  // --- Insights ---
  list_insights: () => insights,
  pending_insights_count: () => insights.filter((i) => i.status === "pending").length,
  approve_insight: (a) => {
    const found = insights.find((i) => i.id === a.id);
    if (found?.kind === "relationship_suggestion") storeTie(found);
    insights = insights.filter((i) => i.id !== a.id);
    return null;
  },
  dismiss_insight: (a) => {
    insights = insights.filter((i) => i.id !== a.id);
    return null;
  },
  rescan_insights: () => 0,

  // --- Filing ---
  list_collections_with_counts: () => ({
    collections: vault.collectionSummaries(),
    unfiledCount: vault.unfiledCount(),
  }),
  list_collection_members: (a) => {
    const collectionId = a.collectionId as string | null;
    const tagId = a.tagId as string | null;
    return active()
      .filter((o) => (collectionId ? o.primaryCollectionId === collectionId : true))
      .filter((o) => (tagId ? (vault.OBJECT_TAGS[o.id] ?? []).includes(tagId) : true))
      .map((o) => ({ ...o, tags: vault.tagsOf(o.id) }));
  },
  merge_collections: () => null,
  delete_collection: (a) => {
    const at = collections.findIndex((c) => c.id === a.id);
    if (at >= 0) collections.splice(at, 1);
    return null;
  },

  // --- Trash ---
  list_trash: () =>
    objects.filter(
      (o) => o.deletedAt !== null && !vault.TRASHED_CANVAS_CHILDREN.includes(o.id),
    ),
  restore_object: (a) => {
    const row = find(a.id as string);
    if (row) row.deletedAt = null;
    return row ?? objects[0];
  },
  purge_object_now: () => null,

  // --- Search + Timeline ---
  quick_search: (a) => matchTitle(a.query as string).slice(0, a.limit as number),
  // v0.31.31: every mock hit counts as a keyword hit, so its terms ride along.
  run_search: (a) => {
    const results = matchTitle(a.query as string).slice(0, a.limit as number);
    const terms = matchTermsOf(a.query as string);
    return {
      results,
      vectorUsed: true,
      keywordMatches: Object.fromEntries(results.map((o) => [o.id, terms])),
    };
  },
  list_timeline: (a) => {
    const before = a.before as number | null;
    return timelineRows(a.filter as FilterSpec)
      .filter((o) => before === null || o.createdAt < before)
      .slice(0, a.limit as number);
  },
  timeline_entries: (a) =>
    timelineRows(a.filter as FilterSpec).map(({ createdAt, type }) => ({ createdAt, type })),
  add_search_history: () => null,
  list_search_history: () => vault.SEARCH_HISTORY,

  // --- Pairing + devices (v0.21 / v0.27) ---
  pairing_info: () => vault.PAIRING_INFO,
  server_status: () => ({ running: true, error: null }),
  tailscale_addr: () => vault.PAIRING_INFO.tsAddr,
  list_devices: () => devices,
  revoke_device: (a) => {
    devices = devices.map((d) =>
      d.id === a.id ? { ...d, revokedAt: vault.FIXED_NOW, connected: false } : d,
    );
    return null;
  },
  revoke_all_devices: () => {
    const live = devices.filter((d) => d.revokedAt === null).length;
    devices = devices.map((d) =>
      d.revokedAt === null ? { ...d, revokedAt: vault.FIXED_NOW, connected: false } : d,
    );
    return live;
  },
  rename_device: (a) => {
    devices = devices.map((d) => (d.id === a.id ? { ...d, name: a.name as string } : d));
    return null;
  },
  request_device_sync: () => null,
  // Null by default: the dialog asks on mount as well as listening (D8), and a
  // non-null answer here would put a modal over every other screenshot. The specs
  // that want it emit `pairing-request` instead.
  pending_pairing: () => null,
  answer_pairing: () => null,

  // --- Backup + import ---
  list_removable_drives: () => vault.DRIVES,
  list_snapshots: () => vault.SNAPSHOTS,
  backup_now: () => ({
    path: "E:/tesseract-backups/2026-09-15T12-00-00",
    attachmentsCopied: 24,
    pruned: 1,
  }),
  // v0.36.1: Settings → About → Third-party licences. A handful of real-looking rows
  // rather than the ~800 a generated file holds; a spec swaps in an error with
  // `setCommand` to see the missing-file message.
  third_party_licences: () => vault.LICENCES,
  import_obsidian_vault: () => ({
    batchId: "batch-2",
    notesImported: 312,
    collectionsCreated: 9,
    tagsApplied: 64,
    attachmentsCopied: 41,
    linksResolved: 188,
    linksUnresolved: 6,
    filesSkipped: 3,
    imagesImported: 12,
  }),

  // --- Plugins ---
  // Each of these is a real Tauri command the official plugins issue; they reach this
  // router the same way ours do, because every one of them goes through `invoke`.
  "plugin:event|listen": (a) => {
    const eventId = nextEventId++;
    listeners.push({
      eventId,
      event: a.event as string,
      callbackId: a.handler as number,
    });
    return eventId;
  },
  "plugin:event|unlisten": (a) => {
    const i = listeners.findIndex((l) => l.eventId === a.eventId);
    if (i >= 0) listeners.splice(i, 1);
    return null;
  },
  "plugin:event|emit": (a) => {
    emit(a.event as string, a.payload);
    return null;
  },
  // A folder picker with nobody to pick: returns the fixture Vault path, so First run
  // and the Import pane can be driven to their next state without a native dialog.
  // A spec can say what the picker returns; several files only when the app asked for several.
  "plugin:dialog|open": (a) => {
    const picked = localStorage.getItem("tesseract-mock-picked");
    if (!picked) return "C:/Vault";
    const paths = JSON.parse(picked) as string[];
    return (a.options as { multiple?: boolean } | undefined)?.multiple ? paths : paths[0];
  },
  "plugin:dialog|save": () => "C:/Vault/export.md",
  // No `message` / `ask` / `confirm` (v0.30.8): the app never asks through the plugin any
  // more, so a call that comes back lands in `unhandled` and fails the specs that check it.
  "plugin:opener|open_url": () => null,
  open_attachment: () => null,
  // Settings → About reads this; unrouted, the pane rendered "Tesseract" with no number.
  // Only first run asks: 21 is the home directory, 14 the app's own data (`BaseDirectory`).
  "plugin:path|resolve_directory": (a) => (a.directory === 21 ? "C:\\Users\\you" : "C:\\Users\\you\\AppData\\Roaming\\com.v3sper.tesseract"),
  "plugin:path|join": (a) => (a.paths as string[]).join("\\"),
  "plugin:app|version": () => "0.12.4",
  "plugin:autostart|is_enabled": () => autostartEnabled,
  "plugin:autostart|enable": () => {
    autostartEnabled = true;
    return null;
  },
  "plugin:autostart|disable": () => {
    autostartEnabled = false;
    return null;
  },
  "plugin:clipboard-manager|read_text": () => clipboardText,
  "plugin:clipboard-manager|write_text": (a) => {
    // The plugin sends the string as `label`. Anything else is a shape this mock
    // does not model, and writing `String(unknown)` would store "[object Object]"
    // and make a spec that reads it back pass on nonsense.
    // v0.36: the plugin's `writeText(text, opts)` sends `{ label: opts?.label, text }`
    // (`plugin-clipboard-manager/dist-js`), so the string is `text`; `label` is kept for
    // whatever relied on the old reading.
    clipboardText = typeof a.text === "string" ? a.text : typeof a.label === "string" ? a.label : clipboardText;
    return null;
  },
  // Null is "no update available", which is the state every screenshot wants: an
  // update prompt on launch would cover whichever screen was being photographed.
  "plugin:updater|check": () => null,
  "plugin:process|restart": () => null,
  // v0.31.1: `lib/theme.ts` sets the titlebar's theme with every theme change.
  "plugin:window|set_theme": () => null,
  "plugin:process|exit": () => null,
};

// v0.36 fix round 9: `note_ops.rs` — the op registry the restore engine asks when it gave up
// waiting. Same rules: a cancel records an unseen id as cancelled, and a command arriving with
// a cancelled id writes nothing ("note-op-cancelled"); running, done and failed are kept.
// Checked when the handler runs, so a spec that delays a command (`lateWrites`) delays its
// arrival too.
type MockOpState = { state: "running" } | { state: "done"; result: unknown } | { state: "failed"; error: string } | { state: "cancelled" };
const noteOps = new Map<string, MockOpState>();
function withNoteOp(opId: unknown, write: () => unknown): unknown {
  if (typeof opId !== "string") return write();
  if (noteOps.has(opId)) throw new Error("note-op-cancelled");
  noteOps.set(opId, { state: "running" });
  try {
    const result = write();
    noteOps.set(opId, { state: "done", result });
    return result;
  } catch (e) {
    noteOps.set(opId, { state: "failed", error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
}
// Fix round 10: restores only.
const restoreInner = COMMANDS.restore_note_version;
COMMANDS.restore_note_version = (a) => withNoteOp(a.opId, () => restoreInner(a));
COMMANDS.cancel_note_op = (a) => {
  const op = a.opId as string;
  if (!noteOps.has(op)) noteOps.set(op, { state: "cancelled" });
  return noteOps.get(op);
};

// --- Close queue (v0.36 fix round 13) ---------------------------------------------------------

type MockCloseMode = "hide" | "close" | "quit" | "restart";

/**
 * The mock's copy of `close.rs`'s `CloseQueue` and its glue: one close at a time, later ones
 * queued in arrival order (a mode already waiting isn't queued twice), each announced with a new
 * seq only once the one before has ended; an app-ending close drops the queue; the 2.5 s
 * fallback forces only an unacknowledged close. A spec asks for a close with
 * `__tesseract_mock.requestClose(mode)` (✕ / tray Quit) and reads `window.__closed` (carried
 * out: `{ seq, mode, at }`) and `window.__exited`.
 */
const closeQueue = (() => {
  let next = 0;
  let running: { seq: number; mode: MockCloseMode; acked: boolean } | null = null;
  const queued: MockCloseMode[] = [];
  let exiting = false;
  const w = () => window as unknown as { __closed?: { seq: number; mode: MockCloseMode; at: number }[]; __exited?: boolean; __windowHidden?: boolean };
  const begin = (mode: MockCloseMode) => {
    next += 1;
    const req = { seq: next, mode, acked: false };
    running = req;
    emit("close-requested", { seq: req.seq, mode });
    setTimeout(() => {
      if (running?.seq === req.seq && !running.acked) take(req.seq);
    }, 2500);
  };
  const advance = () => {
    running = null;
    const mode = exiting ? undefined : queued.shift();
    if (mode) begin(mode);
  };
  const take = (seq: number): boolean => {
    if (running?.seq !== seq) return false;
    const { mode } = running;
    (w().__closed ??= []).push({ seq, mode, at: Date.now() });
    if (mode === "hide") w().__windowHidden = true;
    if (mode !== "hide") {
      exiting = true;
      running = null;
      queued.length = 0;
      w().__exited = true;
      return true;
    }
    advance();
    return true;
  };
  return {
    request(mode: MockCloseMode): void {
      if (exiting) return;
      if (running) {
        if (!queued.includes(mode)) queued.push(mode);
        return;
      }
      begin(mode);
    },
    ack(seq: number): boolean {
      if (running?.seq !== seq) return false;
      running.acked = true;
      return true;
    },
    finish: (seq: number) => take(seq),
    cancel(seq: number): boolean {
      if (running?.seq !== seq) return false;
      advance();
      return true;
    },
    windowShown(): void {
      (w() as { __windowHidden?: boolean }).__windowHidden = false;
      for (let i = queued.length - 1; i >= 0; i--) if (queued[i] === "hide") queued.splice(i, 1);
      if (running?.mode === "hide") advance();
      emit("window-shown", null);
    },
    /** `close::reveal_for_close`: only the running app-ending close; shows a hidden window. */
    reveal(seq: number): boolean {
      if (running?.seq !== seq || running.mode === "hide") return false;
      const win = w() as { __reveals?: number[]; __windowHidden?: boolean };
      (win.__reveals ??= []).push(seq);
      if (win.__windowHidden) {
        win.__windowHidden = false;
        this.windowShown();
      }
      return true;
    },
  };
})();

// --- Installation ----------------------------------------------------------

/** What a spec can reach from the page, via `window.__tesseract_mock`. */
export interface MockControls {
  emit: (event: string, payload: unknown) => void;
  /** Replace a command's answer for this page — an error path, an empty Vault. */
  setCommand: (cmd: string, handler: Handler) => void;
  /** Commands the app called that this file has no entry for. Empty is the contract. */
  unhandled: () => string[];
  /** A command's current handler, so a spec can wrap it (count calls, delay, fail). */
  getCommand: (cmd: string) => Handler | undefined;
  /** v0.36: the phone writes this Object, then Rust announces it (`objects-changed`). */
  phoneEdit: (id: string, patch: ObjectPatch, opts?: { modifiedAt?: number; announce?: boolean }) => void;
  /** Fix round 13: ✕ (`hide` / `close`), tray Quit (`quit`) or a restart, through the close queue. */
  requestClose: (mode: MockCloseMode) => void;
  /** Fix round 13: tray Open — ends a running hide, drops queued ones, emits `window-shown`. */
  showWindow: () => void;
  /** v0.39 fix round 2: the caption job's outcome for a drawing's current picture. */
  setDrawingReading: (id: string, r: { reading: string | null; pending: boolean; failed?: boolean }) => void;
  /** v0.39 fix round 2: replace a file's bytes as `convertFileSrc` serves them (a data URL). */
  writeFile: (path: string, dataURL: string) => void;
}

const unhandled: string[] = [];

export function installTauriMock() {
  const w = window as unknown as Record<string, unknown>;

  w.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args: Args = {}) => {
      const handler = COMMANDS[cmd];
      if (!handler) {
        // Loud rather than silent: an unrouted command resolves `null` and every
        // screen downstream renders an empty state that looks deliberate. The specs
        // assert this list is empty, which is the only thing that keeps the mock in
        // step with `lib/api.ts` as commands are added.
        if (!unhandled.includes(cmd)) unhandled.push(cmd);
        console.warn(`[tauri-mock] no handler for "${cmd}"`);
        return Promise.resolve(null);
      }
      try {
        // v0.36: a copy, as real IPC serialises. Handing the app the mock's own row let a
        // later in-place change (a simulated phone edit) rewrite the query cache silently,
        // with no refetch and no render — a stale screen the real app can't have.
        // A spec's handler may answer with a promise (a delayed save) or something that
        // won't clone; those pass through as they are.
        const copy = (v: unknown) => {
          try {
            return structuredClone(v);
          } catch {
            return v;
          }
        };
        const out = handler(args ?? {});
        return out instanceof Promise ? out.then(copy) : Promise.resolve(copy(out));
      } catch (e) {
        return Promise.reject(e instanceof Error ? e : new Error(String(e)));
      }
    },
    transformCallback: (cb: (payload: unknown) => void, once: boolean) => {
      const id = nextCallbackId++;
      callbacks.set(id, (payload) => {
        if (once) callbacks.delete(id);
        cb(payload);
      });
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    convertFileSrc,
    // `@tauri-apps/api/window`'s `getCurrentWindow` reads its label from here, and
    // throws without it before any command is ever issued.
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
    plugins: {},
  };

  // `event.js`'s `_unlisten` calls this before it invokes, so an unmount throws
  // without it — during teardown, where the error is easy to miss.
  w.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (_event: string, _eventId: number) => undefined,
  };

  const controls: MockControls = {
    emit,
    setCommand: (cmd, handler) => {
      COMMANDS[cmd] = handler;
    },
    unhandled: () => [...unhandled],
    getCommand: (cmd) => COMMANDS[cmd],
    phoneEdit,
    requestClose: (mode) => closeQueue.request(mode),
    showWindow: () => closeQueue.windowShown(),
    setDrawingReading: (id, r) => {
      drawingReadings.set(id, { ...r });
      emit("drawing-reading-changed", { id }); // a caption done, failed or queued again
    },
    writeFile: (path, dataURL) => void writtenFiles.set(path, dataURL),
  };
  w.__tesseract_mock = controls;
}
