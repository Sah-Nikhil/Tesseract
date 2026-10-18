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

import type { NewObject, ObjectPatch } from "@tesseract/shared";
import * as vault from "./vault";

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
  "whiteboard.png": ["#2b2a28", "#d8c49a"],
  "desk.png": ["#232a2e", "#9ab8c4"],
  "adr-preview.png": ["#1f2430", "#b7a3e0"],
};

/**
 * What an `<img src>` resolves to in the browser.
 *
 * A real `convertFileSrc` hands back an `asset:` URL the webview can read off disk;
 * there is no disk here. Returning a data-URI swatch keeps every image card drawing
 * the same pixels every run — a fetched placeholder would put the network inside a
 * screenshot diff, and a missing image would silently change a card's height.
 */
function convertFileSrc(filePath: string): string {
  const name = filePath.split(/[\\/]/).pop() ?? "";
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

let settings = { ...vault.SETTINGS, ...bootTheme() };
let autostartEnabled = false;
let clipboardText = "https://example.com/pasted-link";

const objects = vault.OBJECTS.map((o) => ({ ...o }));
const collections = vault.COLLECTIONS.map((c) => ({ ...c }));
const tags = vault.TAGS.map((t) => ({ ...t }));
let insights = vault.INSIGHTS.map((i) => ({ ...i }));
let devices = vault.DEVICES.map((d) => ({ ...d }));
// v0.32: the desktop key and the firewall rule, both changed by their own buttons.
let serverStatus = { ...vault.SERVER_STATUS };
let firewall: unknown = vault.FIREWALL_STATE;

const find = (id: string) => objects.find((o) => o.id === id);
const active = () => objects.filter((o) => o.deletedAt === null);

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

/** Disconnect every live phone, as `revoke_all_devices` does. Returns how many. */
function revokeAllDevices(): number {
  const live = devices.filter((d) => d.revokedAt === null).length;
  devices = devices.map((d) =>
    d.revokedAt === null ? { ...d, revokedAt: vault.FIXED_NOW, connected: false, path: null } : d,
  );
  return live;
}

/** v0.32 (D6): what both identity resets leave behind. */
function remintIdentity() {
  revokeAllDevices();
  serverStatus = {
    ...serverStatus,
    running: true,
    error: null,
    desktopKeyShort: "B52D0E7A",
    identityState: "ready",
    identityError: null,
  };
}

/**
 * One entry per Tauri command the frontend can issue.
 *
 * Writes mutate the arrays above and read paths recompute from them, so a spec that
 * clicks Approve on an Insight sees the card leave. What a write does NOT do is
 * anything the Rust would: no embedding, no Sync, no job queue. A command whose only
 * product is a side effect in Rust returns `null` and is honest about it.
 */
const COMMANDS: Record<string, Handler> = {
  // --- Vault, objects ---
  vault_status: () => true,
  choose_vault: (a) => a.path ?? "C:/Vault",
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
  get_object: (a) => find(a.id as string) ?? null,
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
  update_object: (a) => {
    const row = find(a.id as string);
    if (!row) return null;
    Object.assign(row, a.patch as ObjectPatch, { modifiedAt: vault.FIXED_NOW });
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
  import_files_to_vault: () => [],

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

  // --- Custom Canvas (v0.17, ADR-0020) ---
  create_custom_canvas: (a) => ({
    ...objects[0],
    id: `obj-canvas-new-${objects.length}`,
    type: "custom_canvas" as const,
    title: a.name as string,
    canvasId: a.parentCanvasId as string,
    canvasX: a.x as number,
    canvasY: a.y as number,
  }),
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
  download_model: () => null,
  download_llama_server: () => null,
  delete_model: () => null,
  cancel_download: () => null,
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
    outgoing: vault.RELATIONSHIPS.filter((r) => r.fromObjectId === a.objectId),
    incoming: vault.RELATIONSHIPS.filter((r) => r.toObjectId === a.objectId),
  }),
  create_relationship: () => vault.RELATIONSHIPS[0],
  delete_relationship: () => null,
  update_relationship_type: () => null,
  reconcile_wikilinks: () => null,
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

  // --- Insights ---
  list_insights: () => insights,
  pending_insights_count: () => insights.filter((i) => i.status === "pending").length,
  approve_insight: (a) => {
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
  delete_collection: () => null,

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
    const rows = [...active()].sort((x, y) => y.createdAt - x.createdAt);
    return rows.slice(0, a.limit as number);
  },
  add_search_history: () => null,
  list_search_history: () => vault.SEARCH_HISTORY,

  // --- Pairing + devices (v0.21 / v0.27) ---
  pairing_info: () => vault.PAIRING_INFO,
  server_status: () => serverStatus,
  tailscale_addr: () => vault.PAIRING_INFO.tsAddr,
  // v0.32 (D13). The real `firewall_allow` raises a UAC prompt; this just says yes.
  firewall_state: () => firewall,
  firewall_allow: () => {
    firewall = "allowed";
    return firewall;
  },
  // v0.32 (D6): both disconnect every phone and leave a fresh, readable key.
  reset_desktop_identity: () => {
    remintIdentity();
    return null;
  },
  confirm_repair_after_restore: () => {
    remintIdentity();
    return null;
  },
  list_devices: () => devices,
  revoke_device: (a) => {
    devices = devices.map((d) =>
      d.id === a.id ? { ...d, revokedAt: vault.FIXED_NOW, connected: false, path: null } : d,
    );
    return null;
  },
  revoke_all_devices: () => revokeAllDevices(),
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
  "plugin:dialog|open": () => "C:/Vault",
  "plugin:dialog|save": () => "C:/Vault/export.md",
  // No `message` / `ask` / `confirm` (v0.30.8): the app never asks through the plugin any
  // more, so a call that comes back lands in `unhandled` and fails the specs that check it.
  "plugin:opener|open_url": () => null,
  "plugin:opener|open_path": () => null,
  // Settings → About reads this; unrouted, the pane rendered "Tesseract" with no number.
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
    clipboardText = typeof a.label === "string" ? a.label : clipboardText;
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

// --- Installation ----------------------------------------------------------

/** What a spec can reach from the page, via `window.__tesseract_mock`. */
export interface MockControls {
  emit: (event: string, payload: unknown) => void;
  /** Replace a command's answer for this page — an error path, an empty Vault. */
  setCommand: (cmd: string, handler: Handler) => void;
  /** Commands the app called that this file has no entry for. Empty is the contract. */
  unhandled: () => string[];
  /** v0.32: make a command reject with Rust's error string, as Tauri delivers it. */
  failCommand: (cmd: string, message: string) => void;
}

const unhandled: string[] = [];
const failures = new Map<string, string>();

export function installTauriMock() {
  const w = window as unknown as Record<string, unknown>;

  w.__TAURI_INTERNALS__ = {
    invoke: (cmd: string, args: Args = {}) => {
      const failure = failures.get(cmd);
      if (failure !== undefined) {
        // Tauri rejects a command returning `Result<_, String>` with the bare string,
        // and the UI prints it as it arrives; an `Error` here would read "Error: …".
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        return Promise.reject(failure);
      }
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
        return Promise.resolve(handler(args ?? {}));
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
    failCommand: (cmd, message) => {
      failures.set(cmd, message);
    },
  };
  w.__tesseract_mock = controls;
}
