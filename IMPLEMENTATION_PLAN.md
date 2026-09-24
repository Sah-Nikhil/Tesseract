# Tesseract Implementation Plan

This document is the "how" companion to [`ROADMAP.md`](./ROADMAP.md) (the "what, in what order") and [`CONTEXT.md`](./CONTEXT.md) + [`docs/adr/`](./docs/adr/) (the "why"). It exists to be handed to a coding agent phase-by-phase — read the referenced ROADMAP section for the checklist, this document for the concrete shape of the code, and CONTEXT.md/ADRs for intent when something is ambiguous.

**Rule for whoever (human or AI) picks this up:** don't re-derive decisions already made. If CONTEXT.md defines a term or an ADR settles a tradeoff, treat it as fixed. If you hit a genuine gap this document doesn't cover, that's worth flagging back to the user rather than silently improvising — several ADRs exist specifically because a naive default would have been wrong here.

---

## Project structure

A single monorepo, Bun workspaces (no need for Nx/Turborepo at this scale — one human, two apps, some shared types; Bun matches what Diktafone already uses successfully, including under Expo/Metro, so `apps/mobile` doesn't need a package-manager migration when it's forked):

```
tesseract/
├── apps/
│   ├── desktop/              # Tauri + React/TypeScript
│   │   ├── src/               # React UI
│   │   ├── src-tauri/         # Rust core (ADR-0010)
│   │   └── ...
│   └── mobile/                # Expo/React Native (ADR-0011)
│       ├── src/
│       └── ...
├── packages/
│   └── shared/                 # TypeScript types + API contract shared by both apps
│       └── src/
│           ├── schema.ts        # mirrors the SQLite DDL below
│           ├── api.ts           # request/response types for the sync API (v0.10+)
│           ├── tokens.ts        # THE color palette — both apps generate from it (ADR-0017)
│           ├── oklch.ts         # oklch -> sRGB hex, for mobile's JS-side colors
│           └── duration.ts      # formatDuration(ms) — the one clock-string formatter both apps render memo lengths with (v0.16.1)
├── scripts/
│   └── gen-tokens.ts           # `bun run tokens` — emits both apps' tokens.css from tokens.ts
├── CONTEXT.md
├── docs/adr/
├── ROADMAP.md
└── IMPLEMENTATION_PLAN.md
```

**Colors are generated, never hand-written (ADR-0017).** `packages/shared/src/tokens.ts` is the only place a color is defined; `bun run tokens` regenerates `apps/desktop/src/styles/tokens.css` (oklch, `:root` + `.dark`), `apps/mobile/src/styles/tokens.css` (hex, `:root` + a `prefers-color-scheme` media query), and the marked boot-style block in `apps/desktop/index.html`. `bun run tokens:check` fails on a stale file. The two apps need different output because they flip to dark differently — a class on `<html>` vs the device scheme. Generated files carry a DO-NOT-EDIT header; edit the palette and regenerate. Fonts are deliberately per-app and `tokens.ts` refuses to carry a font stack: desktop bundles **Geist**, mobile bundles **Switzer** (v0.24, ADR-0036 — four static weights in `apps/mobile/assets/fonts/`, loaded via `expo-font`). **Corrected 2026-09-15: this line said "mobile uses system fonts", which stopped being true at v0.24.** Mobile's `global.css` must also override `.font-medium`/`.font-semibold`/`.font-bold` to switch the font *family*, because React Native resolves a weight by family name and never synthesises one — without those rules every heading renders at 400, silently.

**The mark is generated from the same file (v0.24.12, ADR-0040).** `brand/geometry.ts` holds the path data and `bun run brand` writes all 48 icon files; `bun run brand:check` fails on stale output. Colour still comes from `tokens.ts` and only `tokens.ts`. Never run `tauri icon` — it overwrites the whole `icons/` directory and drops the tray pair.

`apps/mobile` starts as a copy/fork of the Diktafone project structure (ADR-0011) with Convex/Clerk stripped out and replaced with local SQLite + the sync API client from `packages/shared`.

**Desktop Tauri config is split per-platform (ADR-0019).** `apps/desktop/src-tauri/tauri.conf.json` is the shared base; two sibling override files sit next to it — `tauri.windows.conf.json` (`bundle.targets: ["nsis"]`, preserving ADR-0015's deliberate Windows-only NSIS choice) and `tauri.macos.conf.json` (`["dmg"]`, for the aarch64 macOS CI build). Tauri v2's CLI auto-merges the override for the host OS at build time, so the base file's `bundle.targets` is `"all"` (inert on its own — pinned per platform by whichever override matches). The macOS build is CI-only, ad-hoc-signed, and best-effort (`continue-on-error`) — see ADR-0019 and `docs/ops/git-release.md` for the job graph; the updater `latest.json` gains a `darwin-aarch64` key alongside `windows-x86_64`.

---

## Core schema (SQLite)

This is canonical from v0.1 onward — every later phase adds behavior on top of it, not new tables that contradict it. IDs are UUIDv7 (sortable by creation time, useful for the Timeline view in v0.9).

```sql
-- One row per Object, regardless of Object Type (ADR-0004)
CREATE TABLE objects (
  id                    TEXT PRIMARY KEY,
  -- v0.17 (0007_custom_canvas.sql, ADR-0004 Revision): this column's CHECK — which listed the then-14 Object
  -- Types — was REMOVED, not widened, when `custom_canvas` became the 15th. SQLite can't ALTER a CHECK, so
  -- changing it meant rebuilding this 22-column table (8 FK dependants, 4 indexes, 3 triggers feeding a
  -- rowid-keyed external-content FTS index) on desktop AND mobile in the same release — or the phone's next
  -- pull hits a constraint failure and wedges its sync loop. Removing costs the same as widening and never has
  -- to happen again. Enforcement lives in `commands::objects::OBJECT_TYPES` + `validate_object_type`, called by
  -- BOTH write funnels (`insert_object`, `upsert_object_core`) — strictly more coverage than the CHECK gave,
  -- since Rust types this column as a bare String and the shared TS `ObjectType` union is compile-time only,
  -- so `POST /objects` from the phone previously reached SQL with no runtime guard at all. The enum is still
  -- fixed and still not user-extensible. Contrast `canvases.kind`/`sync_jobs.job_type`, which KEEP their CHECKs.
  type                  TEXT NOT NULL,      -- 'note' | 'voice_memo' | 'pdf' | 'image' | 'video' | 'bookmark' | 'website' | 'canvas_drawing' | 'task' | 'project' | 'contact' | 'idea' | 'code_snippet' | 'research_paper' | 'custom_canvas' (v0.17)
  title                 TEXT,               -- user-set title, if any. NULL unless a human typed it: `title` beats `ai_title` in every display fallback chain, so a machine-written placeholder here permanently masks the AI title (the v0.16.1 voice-memo bug — capture paths must write NULL, not a stand-in string)
  ai_title              TEXT,               -- AI-generated (v0.5+). AI-owned: background jobs write this and never `title`
  ai_summary            TEXT,               -- AI-generated (v0.5+)
  content               TEXT,               -- Note: Tiptap/ProseMirror JSON doc, or raw markdown text if content_format='markdown' (v0.13, ADR-0016). Voice Memo: transcript. **Bookmark/Website: the URL itself** (v0.18.1 — `openUrl(o.content)` on both apps depends on it; the older "fetched text" note was never what the code did). A Bookmark's fetched title goes to `ai_title` (v0.17.2, ADR-0022) and the user's remark to `object_ext_bookmark.comment` (v0.18.2).
  source                TEXT NOT NULL,      -- 'inbox' | 'note_editor' | 'capture_stream' | 'import'
  created_at            INTEGER NOT NULL,   -- unix ms
  modified_at           INTEGER NOT NULL,
  primary_collection_id TEXT REFERENCES collections(id),  -- ADR-0002
  pinned                INTEGER NOT NULL DEFAULT 0,        -- ADR-0002, NARROWED v0.19.4 (migration 0010, ADR-0024): 1 = the user pressed Pin. Sync ignores the Object entirely — no re-filing, no re-layout, no tag suggestions. `set_pinned` is the ONLY writer. Until 0010 every manual gesture wrote it (filing, un-filing, adding a tag, removing a tag, approving an import), which meant a person could never claim a Collection without also banning the AI, and dragging a card OUT of a box left it `pinned = 1` with no Collection — stranded and invisible to Sync forever. If a new call site wants "Sync should skip this", it almost certainly wants `filed_by_user` or an `object_tag_optouts` row instead
  list_pinned           INTEGER NOT NULL DEFAULT 0,        -- v0.2 "pin note to top of list" (Apple Notes-style UI affordance) — deliberately a separate column from `pinned`, which is the Sync-classification pin (ADR-0002); overloading one column would make a list-pin silently freeze Sync classification
  box_placed            INTEGER NOT NULL DEFAULT 0,        -- v0.19.1 (migration 0009, ADR-0023): 1 = the user PINNED this card inside its Collection box, so the box's auto-layout leaves it alone and sizes around it. Written only by `set_pinned`, alongside `pinned`; cleared by any membership write. The third pin-shaped flag and, like `list_pinned`, deliberately not `pinned` itself: `pinned` is membership (which box), this is layout (where in it), and every filed card is `pinned` — reading it for layout is what made a hand-filled box unable to arrange itself. Desktop-only: a box is an Inbox rendering (D14), mobile has no canvas, and this never crosses the sync payload
  filed_by_user         INTEGER NOT NULL DEFAULT 0,        -- v0.19.4 (migration 0010, ADR-0024): 1 = the USER chose this Object's `primary_collection_id` (canvas drop, Folder move, File as Collection, approved Import Review). Sync will not re-file it — and that is ALL this stops: the Object still feeds Collection centroids, still gets tag suggestions, still gets arranged by its box. Follows the membership exactly: set when filing into a Collection, cleared when the membership is cleared, which is what hands a card dragged out of a box back to Sync. Desktop-only, like `box_placed` — filing is a canvas/Folder gesture and mobile has neither
  canvas_id             TEXT REFERENCES canvases(id),      -- NULL if this Object never sits on a Canvas directly (e.g. content embedded inside a Note body, per ADR-0001)
  canvas_x              REAL,
  canvas_y              REAL,
  deleted_at            INTEGER,                           -- NULL = active. Set = in Trash (ADR-0014). Excluded from all normal queries; a plain field update, so it rides existing last-write-wins sync for free.
  embedded_hash         TEXT,                              -- v0.4: hash of the last-embedded text input; enqueue-on-save skips when unchanged (prevents autosave re-embed storms)
  embedded_hash_image   TEXT,                              -- v0.4: ditto for the image-embedding slot
  content_text          TEXT,                              -- v0.9: plain-text flattening of `content` (Tiptap JSON → text), maintained by the same code path that builds embedding input; what FTS5 indexes
  ai_enriched_by        TEXT CHECK (ai_enriched_by IN ('mobile_draft','desktop')),  -- v0.12: 'mobile_draft' = on-device Qwen3-1.7B molding pass; desktop re-runs enrichment for these and overwrites (desktop pass wins, larger model), setting 'desktop'
  content_format        TEXT NOT NULL DEFAULT 'tiptap' CHECK (content_format IN ('tiptap','markdown')), -- v0.13, ADR-0016: 'tiptap' | 'markdown', fixed at creation
  duration_ms           INTEGER,            -- v0.16.1: recorded length of a Voice Memo, written by the phone at capture and carried on its push. NULL for every other Object Type and for memos recorded before the column existed (not backfilled — the recording that knew the length is gone). On `objects`, not `attachments`: it describes the Object every surface renders, and the attachment row is a generic file record shared with images/PDFs
  synced_at             INTEGER NOT NULL DEFAULT 0  -- v0.20.2 (migration 0012, ADR-0028): the SECOND clock. "Mobile-visible state changed here, without the content changing" — set only by the four writers of `primary_collection_id` (`assign_to_collection_core`, Sync's apply loop, `merge_collections_core`, `delete_collection_core`). `modified_at` stays the CONTENT clock, and the desktop's four `modified_at DESC` surfaces (Timeline, Notes, Recent, Search) are why: bumping it on a filing would let one Sync run reshuffle and re-date all of them. The mobile pull watermark is `MAX(modified_at, synced_at)` — never either column alone. 0 on every pre-existing row and deliberately never backfilled, because `MAX(modified_at, 0)` is exactly `modified_at`, so no phone re-downloads the Vault on upgrade. Written via `next_watermark` (`max(now_ms(), current_max + 1)`), so it is STRICTLY INCREASING and can lead wall clock during a filing burst — it is a cursor, not a timestamp, and must never be rendered
);

CREATE INDEX idx_objects_type ON objects(type);
CREATE INDEX idx_objects_created_at ON objects(created_at);   -- Timeline (v0.9)
CREATE INDEX idx_objects_modified_at ON objects(modified_at); -- note-list ordering (v0.2). NO LONGER the sync pull cursor — see idx_objects_sync_watermark
CREATE INDEX idx_objects_collection ON objects(primary_collection_id);
CREATE INDEX idx_objects_sync_watermark ON objects(MAX(modified_at, synced_at), id);  -- v0.20.2 (ADR-0028): the mobile pull cursor (GET /objects?since=). An EXPRESSION index — `list_since_core` must spell `MAX(modified_at, synced_at)` identically (it holds the string in `commands::objects::SYNC_WATERMARK`) or the pull silently degrades to a full scan. `id` is the composite cursor's tiebreaker and must sort with it

-- Per-type schema extensions (ADR-0004) — only for types that need extra fields
CREATE TABLE object_ext_task (
  object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  status     TEXT NOT NULL CHECK (status IN ('todo','in_progress','done')),
  due_date   INTEGER
);

CREATE TABLE object_ext_contact (
  object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  email      TEXT,
  phone      TEXT,
  handle     TEXT
);

-- v0.17 (0007_custom_canvas.sql, ADR-0020): the 1:1 host Object <-> hosted Canvas mapping for a Custom Canvas.
-- Same per-type-extension pattern as the two tables above, rather than a new `objects` column (that column list
-- is interpolated positionally into most queries — appending to it is the bug class that broke every image card
-- in v0.13) or a canvas id smuggled into `content`. A real `canvases` row must exist because a child's
-- `objects.canvas_id` is an FK to it; membership is that column and nothing else, exactly like the Inbox.
CREATE TABLE object_ext_canvas (
  object_id  TEXT PRIMARY KEY REFERENCES objects(id) ON DELETE CASCADE,
  canvas_id  TEXT NOT NULL UNIQUE REFERENCES canvases(id) ON DELETE CASCADE,  -- UNIQUE: one Canvas has exactly one host Object, so an orphan canvas is a constraint violation rather than silent state. SQLite backs UNIQUE with an implicit index, so no separate index is created.
  depth      INTEGER NOT NULL DEFAULT 1   -- 1 = hosted on the Inbox, 2 = hosted on another Custom Canvas. Capped at 2 in Rust (ADR-0020) — unbounded nesting makes breadcrumbs unbounded, back-nav ambiguous, and is the one shape that could become a containment cycle if a future "move to another Canvas" action ships.
);

-- Project's "member objects" are expressed via relationships(type='partOf'), not a column here.

CREATE TABLE attachments (
  id             TEXT PRIMARY KEY,
  object_id      TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  file_path      TEXT NOT NULL,      -- v0.3: stored RELATIVE to the Vault root (e.g. 'attachments/<uuid>.<ext>') for backup/restore portability (ADR-0009); resolved to an absolute path only at the API boundary for the UI. Legacy absolute values still resolve, since join(absolute)=absolute.
  mime_type      TEXT,
  extracted_text TEXT,               -- OCR/caption output for inline Note images (v0.5, ADR-0001): concatenated into the parent Note's search/embedding input; the image never becomes an independent Object
  created_at     INTEGER NOT NULL
);

CREATE TABLE tags (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE
);

CREATE TABLE object_tags (
  object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  tag_id    TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  source    TEXT NOT NULL DEFAULT 'user' CHECK (source IN ('user','import','ai')), -- v0.14: tag provenance (re-tag action). v0.20.6: a Collection Tag is written as 'user' and carries NO distinguishing marker — that indistinguishability is the design (ADR-0031), and it is what lets rename/merge/strip/opt-out stay ignorant of the feature.
  PRIMARY KEY (object_id, tag_id)
);

-- v0.19.4 (migration 0010, ADR-0024): "the user removed this Tag from this Object, so Sync must never re-apply it."
-- Necessary because tag edits stopped setting `objects.pinned`: before 0010, deleting a tag opted the whole Object
-- out of Sync, which is what made curating tags cost you the AI. Without a record, the very next tag pass would put
-- the deleted tag straight back — a worse loop than the pin it replaced. Honoured by `sync::insert_ai_tag`, the
-- single write path for every `source='ai'` tag row. Adding the same tag back by hand deletes the row (the user
-- changed their mind). Scoped per (object, tag): removing a tag from one Object says nothing about any other.
CREATE TABLE object_tag_optouts (
  object_id  TEXT    NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  tag_id     TEXT    NOT NULL REFERENCES tags(id)    ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (object_id, tag_id)
);

-- A Collection is the one concept behind "categories"/"folders"/"canvas boxes" (CONTEXT.md)
CREATE TABLE collections (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  created_by       TEXT NOT NULL CHECK (created_by IN ('user','sync')),
  created_at       INTEGER NOT NULL,
  canvas_box_x     REAL,      -- bordered-box position on the Canvas, if rendered there
  canvas_box_y     REAL,
  canvas_box_w     REAL,
  canvas_box_h     REAL,
  suggest_tags     INTEGER NOT NULL DEFAULT 1, -- v0.19.4 (migration 0010, ADR-0024): may Sync propose tags for Objects filed into this Collection? Per-Collection override of `VaultConfig.suggest_tags_for_filed`; both must be on. Exists so one noisy box can be silenced without a Vault-wide setting. Narrower than it reads — `TAG_SPARSE_THRESHOLD = 2` already excludes any Object with 2+ tags from the candidate query
  quick_open_rank  INTEGER                     -- v0.20 (migration 0011): position on the Folder view's **Quick Open** shelf. NULL = not on the shelf; otherwise DENSE and 0-based. Quick Open is about *access*, not a claim on data — it is deliberately not a fourth sibling of Pinning/Filing/Tag opt-out, and unlike all three it is scoped to a Collection rather than an Object. Density is an invariant: `set_collection_quick_open`, `reorder_quick_open`, `delete_collection_core` and `merge_collections_core` all funnel through `densify_quick_open`, because a gap left by a delete still *sorts* correctly and so is invisible until something reads a rank as a position. Desktop-only — mobile has no `collections` table,
  layout_locked    INTEGER NOT NULL DEFAULT 0  -- v0.24.9 (migration 0016, ADR-0038): the user arranges this box; `layout_box` does not. A claim on the **layout engine**, not on Sync — which is why it is not called `pinned` (CONTEXT.md reserves Pinning for Objects and for claims Sync must respect; ADR-0024 exists because two claims once shared one flag). Locked stops the arrange step only: the box still accepts new members (it falls through to the grow-only `ensure_box_fits`), still lets a card be dragged inside it — and the drag now stands, since there is no next pass to undo it — still moves when dragged, and is still tidied by the explicit "Tidy up now" menu item, which calls `layout_box_core` straight through the lock. Desktop-only, like `quick_open_rank`
);
-- Partial index: the only read is `WHERE quick_open_rank IS NOT NULL ORDER BY quick_open_rank`,
-- so the index holds shelf members (a handful) rather than one entry per Collection.
CREATE INDEX idx_collections_quick_open ON collections(quick_open_rank) WHERE quick_open_rank IS NOT NULL;

-- Canvas kinds: 'inbox' is the one persistent, Sync-managed Canvas — everything lands here AND Sync draws/labels
-- boxes directly on this same surface, in place. There is no separate "main" canvas (an earlier draft of this
-- schema invented one without a real decision behind it — corrected). v0.9 D7/D8 revision (grilled 2026-07-10,
-- see docs/plans/v0.9-search-timeline.md and ADR-0006 "Revision"): 'search_results'/'saved_search' never became
-- real rows. The Search Results board is rendered entirely client-side from a fresh query each time (nothing to
-- persist — it was never required to survive a reload); "saving" a search files its results into a real,
-- Sync-eligible Collection (CONTEXT.md "File as Collection") via the existing assign_to_collection/
-- place_object_in_box commands, not a canvas-kind flip. Those two kinds still never become rows.
--
-- v0.17 (0007_custom_canvas.sql, ADR-0020 + ADR-0006 "Revision 2"): 'inbox' is NO LONGER the only value ever
-- written — 'custom' joins it. That does not reopen the v0.9 revision above, whose claim was the narrow one
-- that *search* never needs a kind. A Custom Canvas earns a row on every axis a search fails: user-created and
-- named, genuinely persistent, and owned by a host Object 1:1 via `object_ext_canvas`. 'inbox' remains the one
-- Sync-managed Canvas (ADR-0003) — more than one KIND of Canvas is not more than one Canvas Sync touches.
-- This CHECK is KEPT (unlike objects.type's, removed in the same migration): two values, closed, and both drive
-- behaviour — `ensure_inbox` selects on kind='inbox'.
CREATE TABLE canvases (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('inbox','custom')),
  name       TEXT,
  scene_json TEXT,               -- v0.3: native Excalidraw elements (freehand strokes etc. with no objectId) + appState. Object cards are NOT stored here — they're rebuilt from `objects` rows on load; this blob is only the non-Object scene content.
  created_at INTEGER NOT NULL
);

-- Shipped in 0001 (seeded ahead of need) but genuinely unused as of v0.9 — the search-results board turned out
-- to need no persisted positions at all (see the canvases.kind note above). Left in place rather than removed;
-- harmless, documented dead schema.
CREATE TABLE search_canvas_members (
  canvas_id  TEXT NOT NULL REFERENCES canvases(id) ON DELETE CASCADE,
  object_id  TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  canvas_x   REAL,
  canvas_y   REAL,
  PRIMARY KEY (canvas_id, object_id)
);

-- v0.9: keyword half of hybrid search (ADR-0006 surface, no generative synthesis). External-content FTS5 over
-- objects, kept in sync by AFTER INSERT/UPDATE/DELETE triggers (db/migrations/0002_search.sql); indexes title,
-- ai_title, ai_summary, content_text.
CREATE VIRTUAL TABLE fts_objects USING fts5(
  title, ai_title, ai_summary, content_text,
  content='objects', content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

-- v0.9: past Search query strings only (CONTEXT.md "Search History") — not results, not layout. Independent of
-- whether a given search was ever filed as a Collection. Capped small (trimmed to the most recent 20 on insert).
CREATE TABLE search_history (
  id         TEXT PRIMARY KEY,
  query      TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Typed edges (ADR-0005)
CREATE TABLE relationships (
  id             TEXT PRIMARY KEY,
  from_object_id TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  to_object_id   TEXT NOT NULL REFERENCES objects(id) ON DELETE CASCADE,
  type           TEXT NOT NULL CHECK (type IN ('relatedTo','partOf','blocks','duplicateOf','mentions')),
  origin         TEXT NOT NULL CHECK (origin IN ('manual_wikilink','manual_canvas_arrow','manual_picker','ai_insight')),
  created_at     INTEGER NOT NULL
);

CREATE INDEX idx_relationships_from ON relationships(from_object_id);
CREATE INDEX idx_relationships_to ON relationships(to_object_id);   -- backlinks query
-- v0.6: the same edge created twice (e.g. wikilink + canvas arrow between the same pair) collapses to one row (INSERT OR IGNORE)
CREATE UNIQUE INDEX idx_relationships_unique ON relationships(from_object_id, to_object_id, type);

-- Insights never mutate Objects directly (ADR-0003) — they sit here until approved/dismissed
CREATE TABLE insights (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('duplicate','relationship_suggestion','collection_suggestion','tag_duplicate','import_placement','collection_tag')),  -- v0.13: 'import_placement' = Obsidian Import's per-Collection review Insight (ADR-0016). v0.20.6: 'collection_tag' = Sync asking to stamp a Collection's name as a Tag on the Objects it filed there (ADR-0031) — user filing writes that Tag outright and raises no Insight.
  payload    TEXT NOT NULL,     -- JSON: subject object id(s) or tag ids + suggested action, shape depends on kind
  dedupe_key TEXT NOT NULL UNIQUE,  -- v0.7: canonical key per suggestion (e.g. 'duplicate:<idA>:<idB>' with ids sorted). Dismissed rows are kept forever so the same suggestion is never re-raised — dismissal must be durable or Insights becomes a nag. v0.20.6 exception: 'collection_tag' batches a whole Collection, so its key carries an FNV-1a digest of the object-id set and is unstable by construction — dismissing it writes `object_tag_optouts` rows instead of relying on the key (ADR-0031).
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','dismissed')),
  created_at INTEGER NOT NULL
);

-- Embeddings via sqlite-vec (ADR-0008, ADR-0012). Two tables, not one: EmbeddingGemma (text) and SigLIP2
-- (image) produce vectors in unrelated spaces — cosine similarity across them is meaningless, so they must
-- never share a table or be compared against the same Collection centroid. In v0.4, text Objects cluster in
-- text space and image Objects cluster only among themselves in image space; in v0.5, captions give every
-- image Object a text embedding too, unifying clustering in text space (image space then serves image-image
-- duplicate detection and visual similarity).
CREATE VIRTUAL TABLE object_embeddings_text USING vec0(
  object_id TEXT PRIMARY KEY,
  embedding FLOAT[768]        -- EmbeddingGemma output dim (use Matryoshka truncation if perf demands it later)
);

CREATE VIRTUAL TABLE object_embeddings_image USING vec0(
  object_id TEXT PRIMARY KEY,
  embedding FLOAT[768]        -- SigLIP2 base checkpoint output dim; fixed by the chosen checkpoint (a swap to so400m/1152d is a migration)
);

-- Opportunistic job queue (v0.10, ADR-0009) — drained whenever the desktop app is running, not on a rigid cron.
-- The Trash purge (ADR-0014) is a job_type here too, same opportunistic cadence as everything else.
CREATE TABLE sync_jobs (
  id         TEXT PRIMARY KEY,
  object_id  TEXT REFERENCES objects(id) ON DELETE CASCADE,
  job_type   TEXT NOT NULL CHECK (job_type IN ('embed_text','embed_image','classify','caption','title_summary','suggest_tags','extract_text','insight_scan','mold_transcript','name_cluster','purge_trash','fetch_link_preview')),  -- v0.17: 'fetch_link_preview' is pre-declared by 0007_custom_canvas.sql but NOT yet enqueued anywhere — sub-phase v0.17.2 (locally cached link previews) is its only consumer. Declared early so that phase needs no second rebuild of this table. CHECK kept: job types never cross a network boundary, so this catches a typo'd enqueue without any of the wedge risk that removed objects.type's CHECK.
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed')),
  attempts   INTEGER NOT NULL DEFAULT 0,   -- v0.4: failed jobs retry on next wake, max 3 attempts
  created_at INTEGER NOT NULL,
  last_error     TEXT,                     -- v0.20.5 (migration 0013, ADR-0030): why the last attempt failed, capped at `jobs::ERROR_MAX_CHARS`. Written ONLY by `jobs::mark`, which takes a `Result` rather than a `bool` so a failure cannot be recorded without one. Cleared by SUCCESS ONLY — it deliberately survives the move back to `pending` that "Retry failed" and the launch auto-retry perform, because wiping it there blanks the rail badge and leaves the Job queue describing a job it can no longer explain. NULL on a job that failed before v0.20.5: not backfilled, because the reason genuinely was not kept
  last_failed_at INTEGER                   -- v0.20.5: epoch ms of the most recent failure. Distinguishes "failed ten minutes ago" from "failed in March and nobody looked", and orders the Settings list
);

-- v0.20.5: the Settings list and the rail badge both ask "what is failed, newest
-- first". Partial, because `failed` is the rare state and `claim`'s hot
-- `WHERE status = 'pending'` read must not pay for it.
CREATE INDEX idx_sync_jobs_failed ON sync_jobs(last_failed_at DESC) WHERE status = 'failed';

-- v0.4: at most one pending job per (object, type) — repeated saves replace rather than stack
CREATE UNIQUE INDEX idx_sync_jobs_dedup ON sync_jobs(object_id, job_type) WHERE status = 'pending';

-- v0.5: tag-vocabulary embeddings (text space) for retrieval-grounded tag suggestion — avoids near-duplicate tags (`f1` vs `formula-one`)
CREATE VIRTUAL TABLE tag_embeddings USING vec0(
  tag_id    TEXT PRIMARY KEY,
  embedding FLOAT[768]
);

-- Written only when an Object is hard-deleted (Trash purge, 15 days after soft-delete). Lets the other
-- device know to remove its local copy instead of silently resurrecting it on next pull (ADR-0014).
CREATE TABLE object_tombstones (
  object_id  TEXT PRIMARY KEY,
  purged_at  INTEGER NOT NULL
);

-- v0.21 (ADR-0032, migration 0015). One row per phone that has been approved on the desktop.
-- Replaces `config.json`'s single shared `api_token`, which had no notion of a device and so could not be
-- counted, named, distinguished or revoked one at a time.
--
-- `token_hash` is the sha256 of the bearer token; the plaintext is returned to the phone exactly once, by
-- `POST /pair`, and never stored. That protects the database at rest (a snapshot on a backup drive, a copied
-- Vault folder) and does NOT protect the wire — see ADR-0032 D9 before summarising it otherwise.
--
-- `revoked_at` is a TOMBSTONE, not a delete: the row survives revocation so the device list can still explain
-- what happened to a phone that stopped syncing, and so re-pairing mints a new identity rather than reviving an
-- old one. EVERY auth lookup must therefore carry `revoked_at IS NULL` — a query that forgets it silently
-- re-authenticates every device ever removed, with no error anywhere.
--
-- `last_seen_at` is written from the auth middleware, throttled to at most once a minute per device (D10), so
-- it is approximate by design and must not be rendered as a precise timestamp for a recent value. **It witnesses
-- that the phone spoke, never what it said** — a pull, a push, an upload and a bare /health probe are the same
-- event to it, and none of them can see the phone's own push queue. That is why v0.27 (ADR-0042) added the four
-- reported columns below instead of inferring a sync state from this one.
--
-- The four `*_sync_*` / `pending_*` columns are written ONLY by `POST /devices/me/sync-report`, i.e. by the phone
-- describing itself. All four are NULL on a device that has never reported — a phone paired before v0.27, or one
-- that has not synced since. **NULL is a third state, "has told us nothing", and must never render as a failure.**
-- There is deliberately no backfill: seeding `0 pending, 'ok'` would tell the user every phone ever paired is
-- synced, which is a claim nothing has made.
--
-- Whether a device is connected RIGHT NOW is not here and must not be added. That is the parked long-poll on
-- `GET /devices/me/commands`, held in memory in `server::presence` — a connection that survived a restart would
-- be a connection to nothing (same reasoning as `pairing_code`).
CREATE TABLE devices (
  id                  TEXT PRIMARY KEY, -- UUIDv7, minted server-side on approval
  name                TEXT NOT NULL,    -- as reported by the phone; shown in the approval dialog and the list
  platform            TEXT NOT NULL,    -- 'ios' | 'android'
  token_hash          TEXT NOT NULL UNIQUE, -- sha256 hex of the bearer token
  token_prefix        TEXT NOT NULL,    -- first 6 chars, display only — tells two rows apart without holding anything usable
  created_at          INTEGER NOT NULL,
  last_seen_at        INTEGER,
  revoked_at          INTEGER,
  -- v0.27 (ADR-0042), migration 0017:
  last_sync_at        INTEGER,          -- when the phone last reported, start or end of a run
  last_sync_status    TEXT,             -- 'ok' | 'syncing' | the phone's own error string, clamped to 500 chars
  pending_objects     INTEGER,          -- objects.needs_push ON THE PHONE
  pending_attachments INTEGER           -- attachments.needs_push ON THE PHONE
);
CREATE INDEX idx_devices_token_hash ON devices(token_hash);
```

**Note editor content format:** Tiptap (ProseMirror-based) — chosen because it has maintained extensions for tables, checklists, and images, runs in React, and its document is plain JSON that maps cleanly onto the `content` column. Don't reach for a different rich-text engine without a concrete reason; this was picked to close an open question, not left open on purpose. **v0.13 amendment (ADR-0016):** `content_format` makes this a per-Note choice rather than an absolute rule — a `'markdown'` Note stores raw markdown text in `content` instead of Tiptap JSON, but is still edited through this same Tiptap editor via a load/save codec, not a separate plain-text editor.

**Canvas ↔ Object bridge:** Excalidraw elements support an extensible `customData` field. Every Excalidraw element that represents a first-class Object stores `{ objectId }` in `customData`, so the Canvas renderer is a view over `objects` rows (filtered by `canvas_id`), not a second source of truth. Canvas position (`canvas_x`/`canvas_y`) is persisted on the `objects` row itself, not only inside Excalidraw's own scene JSON, so Sync (which runs outside the canvas UI) can update placement directly.

---

## Shared TypeScript types (`packages/shared/src/schema.ts`)

Mirror the SQL schema 1:1 — this is what both apps import, and what the sync API (v0.10+) speaks in.

```typescript
// v0.17 added the 15th, `custom_canvas` (ADR-0020). NOTE: this union is compile-time only and does NOT
// constrain JSON arriving over HTTP — runtime enforcement is Rust's `commands::objects::OBJECT_TYPES` +
// `validate_object_type`, called by both write funnels. Keep the two in sync (migration 0007 removed the
// `objects.type` CHECK that used to be the last line of defence here).
export type ObjectType =
  | 'note' | 'voice_memo' | 'pdf' | 'image' | 'video' | 'bookmark'
  | 'website' | 'canvas_drawing' | 'task' | 'project' | 'contact'
  | 'idea' | 'code_snippet' | 'research_paper' | 'custom_canvas';

export type ContentFormat = 'tiptap' | 'markdown';  // v0.13, ADR-0016: fixed per-Note at creation

export interface TesseractObject {
  id: string;
  type: ObjectType;
  title: string | null;
  aiTitle: string | null;
  aiSummary: string | null;
  content: string | null;
  source: 'inbox' | 'note_editor' | 'capture_stream' | 'import';
  createdAt: number;
  modifiedAt: number;
  primaryCollectionId: string | null;
  pinned: boolean;        // v0.19.4 (ADR-0024): the user pressed Pin — Sync ignores the Object entirely. `setPinned` is its only writer
  filedByUser?: boolean;  // v0.19.4 (ADR-0024): the user chose this Object's Collection. Blocks re-filing and nothing else. Desktop-only, like boxPlaced
  listPinned: boolean;    // UI pin-to-top in the note list (v0.2) — unrelated to Sync
  canvasId: string | null;
  canvasX: number | null;
  canvasY: number | null;
  deletedAt: number | null;   // set = in Trash (ADR-0014); null = active
  aiEnrichedBy: 'mobile_draft' | 'desktop' | null;   // v0.12: which pass produced ai_title/ai_summary/draft tags
  contentFormat: ContentFormat;   // v0.13, ADR-0016: how `content` is encoded — 'tiptap' JSON or raw markdown
  durationMs: number | null;      // v0.16.1: Voice Memo recorded length; also on IncomingObject (the phone is its only writer — the upsert COALESCEs, so an omitted value never clears it)
  // v0.15 Part A2: present only on the `GET /objects` sync-pull payload (absent —
  // not just `undefined`, the key itself is omitted — on every other response:
  // desktop UI IPC, PATCH/POST 409's `current` row). `tags` is the object's full
  // current tag set when present (empty array if untagged, never omitted), so a
  // pull can reconcile a tag *removal*, not just additions.
  tags?: Tag[];
  extTask?: { status: string; dueDate: number | null } | null;
  extContact?: { email: string | null; phone: string | null; handle: string | null } | null;
}

export interface Attachment {
  id: string;
  objectId: string;
  filePath: string;           // desktop: stored Vault-RELATIVE in the DB (v0.3, ADR-0009 portability), but the API resolves it to an absolute path for the UI; mobile keeps its own local cache path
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
  suggestTags?: boolean;          // v0.19.4, ADR-0024 — optional: mobile rows never carry it
  quickOpenRank?: number | null;  // v0.20 — position on the Folder view's Quick Open shelf; null/absent = not on it. Optional for the same reason
}

// v0.20: one bar of an Object-Type histogram. Shared by v0.17's Custom Canvas preview
// (`CanvasPreview.typeCounts`) and v0.20's Collection card (`CollectionSummary.typeCounts`),
// which render it as the same TypeIcon+count chip. Was `CanvasTypeCount`; wire shape unchanged.
export interface TypeCount {
  type: ObjectType;
  count: number;
}

export interface Canvas {
  id: string;
  kind: 'inbox' | 'custom';   // v0.17, ADR-0020 — 'custom' is a named user-created surface hosted by an Object
  name: string | null;
  sceneJson: string | null;   // native (non-Object) Excalidraw elements + appState (v0.3, D4)
  createdAt: number;
}

// v0.17: one step of the server-computed breadcrumb chain. `objectId` is null for the root (the Inbox has no
// host Object). Computed by walking `objects.canvas_id -> object_ext_canvas.canvas_id -> object_id` upward,
// server-side, so a deep link from Search lands with a correct trail.
export interface CanvasCrumb {
  objectId: string | null;
  name: string;
}

// v0.17: `get_custom_canvas`'s return — everything the CustomCanvas screen needs for its chrome.
export interface CustomCanvasView {
  canvas: Canvas;
  hostObject: TesseractObject;
  breadcrumb: CanvasCrumb[];
  depth: number;              // 1 = hosted on the Inbox; capped at 2 (ADR-0020)
}

// v0.17: a Custom Canvas card's live preview — derived at query time and NEVER stored (a cached raster would
// need invalidating on every child edit). Keyed by the HOST OBJECT's id, not the canvas id: the Inbox only ever
// has host Objects in hand, since `objects.canvas_id` points at the *parent* canvas.
export interface CanvasPreview {
  objectId: string;
  childCount: number;
  typeCounts: { type: ObjectType; count: number }[];
  coverAttachmentPath: string | null;   // absolute path to the first child image's attachment, if any
  sampleTitles: string[];               // up to 3, for the compact grid rendering
}

export type RelationshipType = 'relatedTo' | 'partOf' | 'blocks' | 'duplicateOf' | 'mentions';
export type RelationshipOrigin = 'manual_wikilink' | 'manual_canvas_arrow' | 'manual_picker' | 'ai_insight';

export interface Relationship {
  id: string;
  fromObjectId: string;
  toObjectId: string;
  type: RelationshipType;
  origin: RelationshipOrigin;
  createdAt: number;
}

export interface Insight {
  id: string;
  kind: 'duplicate' | 'relationship_suggestion' | 'collection_suggestion' | 'tag_duplicate' | 'import_placement';
  payload: unknown;   // discriminate on `kind` at call sites — 'import_placement' carries ImportPlacementPayload (v0.13)
  dedupeKey: string;  // v0.7: canonical suggestion identity — dismissed keys are never re-suggested
  status: 'pending' | 'approved' | 'dismissed';
  createdAt: number;
}

export interface Tombstone {
  objectId: string;
  purgedAt: number;
}
```

---

## Sync API contract (`packages/shared/src/api.ts`, implemented v0.10, consumed v0.11)

Plain REST/JSON over Tailscale-or-LAN (ADR-0009) — deliberately boring, since the two ends (Rust/Tauri, TS/Expo) don't share a language, so there's no benefit to anything fancier than HTTP+JSON. **Implemented as of v0.10** (`apps/desktop/src-tauri/src/server/handlers.rs`, mirrored in `packages/shared/src/api.ts`); the shapes below are the real ones, amended past the original sketch during implementation (see `docs/plans/v0.10-desktop-backend.md`'s "Revision" note for why).

```
GET  /objects?since={ms}&sinceId={id}&limit={n}
                                       -> ObjectsPage { objects, serverTime, nextCursor, nextCursorId }
                                            Pull cursor is `MAX(modified_at, synced_at) > since`, INCLUDING
                                            soft-deleted rows (ADR-0014). v0.20.2 amendment (ADR-0028): it was
                                            `modified_at > since`, which meant FILING never reached the phone —
                                            filing is not a content edit, so no filing writer bumps the content
                                            clock, and the row never re-entered this window. Paginate on
                                            `nextCursor` while non-null; once null, the client's next `since` is
                                            `serverTime` — never a client-computed timestamp, to avoid
                                            clock-skew corrupting the cursor.
                                            v0.20.2: the cursor is a COMPOSITE `(watermark, id)` pair. Echo
                                            `nextCursorId` back as `sinceId` while paging, so a page ending
                                            inside a group of rows sharing one watermark resumes within the
                                            group instead of skipping its remainder (a latent row-loss bug since
                                            v0.10 — a bulk import stamps hundreds of rows with one timestamp).
                                            `sinceId` is intra-run state and is NEVER persisted; an absent one
                                            keeps `since` strictly exclusive, which is what every stored cursor
                                            means and what keeps an older client working unchanged.
                                            v0.15 Part A2 amendment: each object in this payload also carries
                                            `tags`/`extTask`/`extContact` (batched joins in `list_since_core`,
                                            not N+1) — the fields `TesseractObject` otherwise leaves absent
                                            everywhere else (desktop UI IPC, PATCH/POST 409's `current` row).
                                            Closes the "no bulk object_tags pull" gap docs/records/KNOWN_ISSUES.md §v0.11
                                            flagged: before this, a desktop-tagged note arrived tagless on the
                                            phone. Mobile's `upsertFromServer` reconciles `object_tags`/
                                            `object_ext_task`/`object_ext_contact` per pulled object; this is
                                            pull-only — `POST /objects`'s `draftTags` push allowlist is
                                            unchanged.
POST /objects                          <- IncomingObject (id/type/title/content/source/createdAt/modifiedAt/
                                            canvasId/X/Y) -> TesseractObject
                                            Upsert by client-generated UUIDv7 id — a retried identical POST is a
                                            no-op, not a duplicate (`modifiedAt >=` guard).
                                            v0.12 D4-D6 amendment: also carries optional aiTitle/aiSummary/
                                            aiEnrichedBy/draftTags — the phone's on-device voice-memo draft,
                                            riding this same upsert rather than a separate endpoint. `draftTags`
                                            applies additively (find-or-create by normalized name) and never
                                            pins the object — molding is capture-time initialization, not a Sync
                                            re-categorization (D6) — so it deliberately bypasses the pinning
                                            `POST /objects/:id/tags` below. The server ignores all four fields
                                            once the row is already `aiEnrichedBy: 'desktop'` (a stale/retried
                                            push must never downgrade a desktop-refined Object). See
                                            docs/records/KNOWN_ISSUES.md §v0.12 — the original v0.12 plan assumed these fields
                                            already existed on this endpoint; they didn't, and neither did any
                                            mechanism for tags to cross the wire at all.
PATCH /objects/:id                     <- PatchRequest { title?, content?, listPinned?, pinned?, deleted?,
                                            modifiedAt } -> TesseractObject | 409 { error } with the current row
                                            Only these five fields are phone-writable this phase (not
                                            primaryCollectionId/canvasId/X/Y — Canvas placement stays a
                                            desktop-only concept through v0.11). `deleted` is a bool, not a raw
                                            timestamp: the server always stamps its own clock on delete/restore.
                                            `modifiedAt` is the row version the client last saw — stale (server
                                            row now newer) gets a 409 + the current row instead of applying (LWW).
GET  /collections                      -> Collection[]
GET  /insights?status=pending          -> Insight[]
POST /insights/:id/approve             <- ApproveInsightOptions (JSON body required, `{}` if no options apply)
POST /insights/:id/dismiss
GET  /tombstones?since={ms}            -> Tombstone[]              (ADR-0014 — hard-deletes the other device must also apply)
GET  /objects/:id/attachments          -> Attachment[]             (metadata only)
GET  /attachments/:id                  -> binary stream            (mobile downloads lazily, on view — attachments can be large; genuinely streamed server-side, not buffered)
PUT  /attachments/:id?objectId={id}    <- raw bytes, Content-Type = mime -> Attachment
                                            id is client-generated UUIDv7; objectId as a query param (not a JSON
                                            body, since the body is the raw file). Upload is buffered server-side
                                            (capped ~200MB via DefaultBodyLimit), not streamed to disk — flagged
                                            as a revisit if real usage ever pushes near that cap.
POST /sync/run                         -> SyncSummary               (triggers a Sync pass on the desktop, v0.4+; mobile calling this is optional)
GET  /health                           -> { ok, vaultId, version, serverTime, pendingJobs, lanFallbackEnabled }
                                            `pendingJobs` lets the mobile client show sync-queue depth; deciding
                                            Tailscale-vs-LAN transport by calling this over each address in turn
                                            is the mobile client's job (v0.11) — v0.10 only exposes both
                                            addresses via the pairing payload below, it doesn't race them itself.
                                            v0.25 amendment: `lanFallbackEnabled` mirrors config.json's
                                            `allowLanFallback`. The phone caches it from the probe that resolved
                                            the transport and uses it to refuse a remote search BEFORE composing
                                            one (see /search below). Optional in the TS type so an older desktop
                                            still parses, and a MISSING value must be read as `true` — a privacy
                                            gate fails closed, or it opens silently on the builds that can't
                                            answer.

-- v0.11 D11 amendment: NOT in the original v0.10 sketch above — added while
-- building the mobile client once it became clear the object detail sheet needs
-- tag read+write and read-only backlinks, and there was no way to reach either
-- over HTTP (desktop's own UI has had both since v0.6/v0.8, only via Tauri IPC).
-- See docs/records/KNOWN_ISSUES.md §v0.10/§v0.11.
GET  /tags                             -> Tag[]                     (the whole vocabulary; no bulk object↔tag membership endpoint exists — see KNOWN_ISSUES §v0.11)
GET  /objects/:id/tags                 -> Tag[]                     (one object's current tags)
POST /objects/:id/tags                 <- { name: string }  -> Tag   (pins the object, ADR-0002 — same rule as the desktop IPC `add_tag`)
DELETE /objects/:id/tags/:tagId        -> 200                        (pins the object, ADR-0002 — same rule as the desktop IPC `remove_tag`)
GET  /objects/:id/relationships        -> RelationshipList           (read-only on mobile in v0.11 — no relationship editing, D11)

-- v0.25 (ADR-0037): semantic search for the phone, executed on the desktop.
GET  /search?q=&limit=                 -> RemoteSearchResponse { ids: string[], mode: "hybrid"|"keyword" }
                                            The phone sends a QUERY, not a corpus. It already holds every Object
                                            (that is what Sync is for), so the response carries ranked ids and
                                            NOTHING else — no titles, no snippets, no content — and the phone
                                            materialises rows from its own SQLite. A ranked id the phone has not
                                            pulled yet is skipped silently: the pull cursor lags by design
                                            (ADR-0028), so that is normal, not an error, and never a blank row.
                                            Runs `search::run_search_core`, the SAME pipeline the Tauri command
                                            runs — the fuse is deliberately not duplicated here, or the phone
                                            becomes the surface where two rankers disagree.
                                            `mode` is WHAT RAN, not what was asked for: a desktop with no
                                            embedding slot installed answers `keyword`, because `run_search`
                                            degrades rather than erroring (`vectorUsed: false`).
                                            `limit` clamps to 1..500 (default 50), like `/objects`.
                                            An empty `q` returns `{ ids: [], mode: "keyword" }` — deliberately
                                            NOT the Tauri command's "blank query lists everything matching the
                                            filters" branch, which would hand the phone the whole Vault. Filters
                                            are a desktop concern this phase; the phone sends none.
                                            403 `lan-fallback-is-cleartext` while `allowLanFallback` is true
                                            (v0.25 D6). The phone refuses client-side too, off /health's
                                            `lanFallbackEnabled` — that half is what keeps the query off the
                                            wire, this half is what stops the policy being enforced only by the
                                            party that benefits from skipping it. Both die with v0.22/ADR-0033.

POST /pair                             <- PairRequest { code, deviceName, platform }
                                       -> PairResponse { token, deviceId, vaultId }
                                            v0.21 (ADR-0032). THE ONLY UNAUTHENTICATED ROUTE IN THE APP.
                                            Claims a Pairing Code and then BLOCKS until a human presses
                                            Approve/Deny on the desktop (up to 90s) — read a slow response as
                                            "waiting for a person", not as a hang. Statuses: 401 no active code
                                            or wrong code · 403 declined/cancelled · 408 nobody answered ·
                                            409 code already used | another pairing in flight | device cap
                                            reached · 410 code expired or locked after 5 wrong attempts.
                                            Carries its own 4KB body limit rather than the 210MB attachment
                                            one — an unauthenticated route inheriting that is a memory
                                            exhaustion vector needing no credential.

POST /devices/me/sync-report           <- SyncReportRequest { pendingObjects, pendingAttachments, status }
                                       -> 200
                                            v0.27 (ADR-0042). The phone describing ITSELF, at the start and at
                                            the end of every run. `status` is 'ok' | 'syncing' | the run's own
                                            error string, stored and rendered verbatim (it is the only
                                            diagnostic that device has) and clamped to 500 chars server-side,
                                            because it is remote text on its way into the desktop's UI.
                                            Best-effort on the phone: it must never fail the sync it reports on.
                                            Its own 4KB body limit, same reasoning as /pair's.

GET  /devices/me/commands              -> DeviceCommandsResponse { commands: ('sync')[] }
                                            v0.27 (ADR-0042). BLOCKS for up to 25s, then returns an empty list.
                                            The phone parks one of these while it is foregrounded; while it is
                                            parked, that device is "connected", and that is the only exact
                                            presence signal in the system. It is also the wire a desktop
                                            "Sync now" rides. One parked request per device — a second
                                            displaces the first. Deliberately a blocking GET rather than SSE or
                                            a WebSocket, so v0.22/ADR-0033's native pinned-HTTPS client carries
                                            it unchanged instead of needing a second pinning path.
```

Auth: every request carries a bearer token (`Authorization: Bearer <token>`). `/health` included — no authenticated route is exempt, since an open health probe would leak Vault existence. Tailscale encrypts/gates its transport, but the LAN fallback is reachable by anything on the home WiFi, so the API itself must authenticate.

**v0.21 amendment (ADR-0032) — the token is per-device and the QR no longer carries one.** Until v0.21 the bearer token was a single shared string in `config.json`, generated once and placed *inside* the pairing QR. Three consequences, all fixed here: seeing the pairing screen (a photo, a screenshot, a screen share) granted permanent access; the server had no device identity at all, so it could not count, name or distinguish phones; and the only revocation was rotating the token, which cut off every device at once.

The QR now encodes `{ tsAddr, lanAddr, port, vaultId, code }` — a **Pairing Code**, not a token: 16 random bytes, in memory only, valid 120s, single-use, dead after 5 wrong attempts. Claiming it raises an approval prompt on the desktop; only an Approve mints a token, which is returned exactly once by `POST /pair` and stored server-side as a sha256 in the `devices` table. `lanAddr` is null whenever `allowLanFallback` is off. Revocation is per-device (`revoke_device`), and every auth lookup filters `revoked_at IS NULL` — a query that forgets that clause silently re-authenticates every device ever revoked.

**v0.27 amendment (ADR-0042) — the phone reports its own sync state, and the desktop asks it nothing.** `devices.last_seen_at` witnesses that a phone *spoke*, never what it said, and it cannot see the phone's push queue at all — so the desktop could not answer "is my phone synced?" and had no channel through which to ask for one. Both are fixed by the two routes above: the phone volunteers `{ pendingObjects, pendingAttachments, status }` on every run, and holds a long-poll open while its app is foregrounded. The held request is what "connected" means, and the honest limit is that **a desktop-initiated sync only works while the phone's app is open** — Android suspends the JS thread otherwise, so `request_device_sync` refuses rather than pretending.

**A 401 on any other endpoint is terminal, not transient.** It means this device's token is no longer live (revoked, or minted before v0.21), and the client must clear its stored pairing and send the user to re-pair rather than retry — mobile's `probeHealth` distinguishes it from unreachable for exactly this reason (ADR-0032 D13).

The transport is still plain HTTP and the LAN fallback is still unencrypted; `allowLanFallback` (default true) makes that exposure visible and stoppable, and turning it off binds the Tailscale address alone so the port is not present on the LAN at all. Encrypting it is **ADR-0033 / v0.22**.

Conflict handling: last-write-wins per Object field, since this is single-writer-at-a-time in practice (CONTEXT.md — one Vault, one user); no CRDT merge engine. If this assumption ever breaks in practice (you genuinely edit the same Object offline on both devices between syncs), revisit — don't build CRDT machinery preemptively.

## Vault config (`config.json`, v0.10 addition)

Not part of the SQLite schema — a small JSON file alongside the Vault, holding device-pairing state (never synced to the phone, never versioned with the DB). Added in v0.10 without touching the canonical DDL above:

```typescript
interface VaultConfig {
  vaultPath: string;
  vaultId: string | null;        // UUIDv7, minted at Vault creation, backfilled for pre-v0.10 configs
  serverEnabled: boolean;        // default false — "Phone sync" toggle in Settings
  serverPort: number;            // default 7414
  // v0.21 (ADR-0032) REMOVED `apiToken`. A credential is a `devices` row now, not a config field — one shared
  // string could not be counted, named, told apart or revoked individually, and it was what the QR carried.
  // The key survives in already-written config.json files until the next save and is ignored on read.
  maxDevices: number;            // v0.21 D11: default 2, min 1. Checked BEFORE the approval prompt is raised. Lowering it revokes nothing — it refuses the next device
  allowLanFallback: boolean;     // v0.21 D14, **default flipped to FALSE in v0.24.11**. On = bind 0.0.0.0 + advertise over mDNS, as since v0.10. Off = bind the detected Tailscale address alone and skip mDNS, so the port is not present on the LAN at all (stronger than "present and refusing"). WHILE ON, THAT PATH IS UNENCRYPTED — a LAN observer reads the sync and lifts a bearer token that never expires. Off with no Tailscale address is a refusal to start, not a silent fallback (D15). The default flip costs no upgrade: `write_config` serialises every field, so an existing config carries an explicit value and `#[serde(default)]` fires only for a missing one
  backupRetention: number;       // default 3, min 1 — snapshot count kept per D9
  theme: "dark" | "light" | "system"; // default "system" — UI overhaul (post-v0.12); localStorage mirrors it for flash-free boot
  fetchLinkPreviews: boolean;   // v0.17.2 (ADR-0022): fetch a pasted Bookmark's og:title/og:image once and cache them locally. Default true. Gates the `fetch_link_preview` DRAIN, not the enqueue — jobs queued while off run when it's switched on
  allowPrivateLinkPreviews: boolean; // v0.24.11 (ADR-0039): may a preview be fetched from an address on this machine or this network — loopback, RFC1918, unique-local, link-local (incl. 169.254.169.254), or the CGNAT range Tailscale uses? Default FALSE. Relaxes the ADDRESS check only; the http(s) scheme allowlist is not a setting. Public URLs are unaffected either way, so this governs self-hosted bookmarks alone — and it is off because a bookmark's URL can be written by a paired phone, which makes an unguarded fetch a request the desktop makes on the phone's behalf into a network the phone cannot reach
  suggestTagsForFiled: boolean; // v0.19.4 (ADR-0024): may Sync propose tags for Objects the user filed into a Collection by hand? Default true — filing shouldn't cost you the AI, which is the premise of splitting `filed_by_user` off `pinned`. ANDed with the per-Collection `collections.suggest_tags`. Narrower than it reads: `TAG_SPARSE_THRESHOLD = 2` already excludes any Object with 2+ tags, and an explicit Pin silences suggestions on its own
  importTagKeys: string[];      // v0.14: frontmatter keys mapped to tags at Obsidian import, default ["group","project","area","category","topic"]; empty list disables mapping
  aiDataDir: string | null;     // v0.14.5: root for AI artifacts (models/, bin/); null = app_data_dir default. Set by first-run's AI-storage step or Settings' "Change…"/"Reset to default" (`set_ai_data_dir`, which moves the existing files rather than requiring a re-download)
  shortcuts: Record<string, string>; // v0.16: keyboard-shortcut OVERRIDES only (action id → combo, e.g. {"nav.settings":"Ctrl+9"}); {} = every shortcut at its shipped default
}
```

`apiToken` used to be redacted (set to `null`) whenever this file was copied into a backup snapshot, so a stale token in a long-lived backup folder wouldn't stay valid indefinitely. **v0.21 deleted the field, so there is nothing left to redact** and `backup::backup_now` writes the config as-is. The snapshot's `tesseract.db` does carry the `devices` table, and that is safe by construction: it stores `token_hash`, never a usable token (ADR-0032 D9). A future config field holding a secret would need the redaction restored — and kept out of the v0.30.2 mirror below as well.

**v0.30.2 amendment (ADR-0046) — the file has two breadcrumbs.** `config.json` lives in `app_config_dir()` (`%APPDATA%\com.v3sper.tesseract`), which the NSIS uninstaller deletes when "Delete the application data" is ticked. Every `write_config`, and every successful launch, also writes a mirror of it to `{vault}\tesseract.config.json` and a pointer `{ "vaultPath": … }` to `%APPDATA%\com.v3sper.tesseract.vault\location.json`, a sibling the uninstaller does not reach. `init_from_config` rebuilds a missing `config.json` from pointer → mirror (`vaultPath` rewritten to the folder's current location, a vanished `aiDataDir` reset to `null`), and `choose_vault` adopts an existing Vault's mirror instead of minting a new `vaultId`. `config.json` stays authoritative while it exists; nothing merges the copies.

**v0.30.2 amendment — API surface.** Every `401` from the authenticated router carries **`x-tesseract-vault-id: <vaultId>`** (`VAULT_ID_HEADER` in `packages/shared/src/api.ts` and `server::VAULT_ID_HEADER`, pinned equal by a test); the phone clears its pairing only when that id is its own Vault's, or absent (a pre-v0.30.2 desktop). New Tauri command **`server_status` → `{ running: boolean, error: string | null }`** and event **`server-status`**: `serverEnabled` is what the user asked for, this is whether anything is listening. `server::keep_trying` retries a failed start with 2/5/10/30/60 s backoff while `serverEnabled` stays true.

**v0.30.3 amendment — Disconnect.** New authenticated route **`DELETE /devices/me` → 204**: the calling device revokes itself (keyed by `CallerDevice`, no id in the path), its channel is cut, and `device-presence` is emitted. A 401 there means the device was already revoked. New Tauri command **`revoke_all_devices` → number**: revokes every live device in one `UPDATE … RETURNING id`, cuts each channel, and leaves already-revoked rows' `revoked_at` untouched. `pairing::cut_channel` is the one place a revoke drops presence and notifies the UI. `PairResponse` and `HealthResponse` gain an optional **`desktopName`** (the OS machine name via `sysinfo`, trimmed, `null` when blank), which the phone stores in its pairing as `desktopName` and shows in Settings instead of an address. No schema change.

`shortcuts` is deliberately an **overrides-only** map rather than a full serialized keymap (v0.16 D1): the Rust core never interprets it, the action set and every default binding live in the UI layer (`apps/desktop/src/lib/shortcuts.ts`), and storing only the rows the user actually rebound means a later release can ship a better default without every existing `config.json` having pinned the old one. `resolveKeymap(overrides)` layers the stored rows over the defaults on read; `toOverrides(keymap)` strips defaults back out on write, so "Reset all to defaults" persists as `{}`. Unknown action ids (a shortcut removed in a later release) are ignored on read rather than throwing. One action, `paste.inbox`, is marked `fixed` and ignores any stored override — clipboard contents only reach the page through the browser's native `paste` event, so it is bound to the system paste gesture rather than to a combo of our choosing.

`aiDataDir` is read through a single helper, `vault::ai_root(app)` (config override else `app_data_dir()`), that every AI path (`models_host::llama_server_runtime_dir`/`text_model_path`/`image_model_path`, `ai::slot_dir`, `commands::system::model_status`'s display dir) resolves through — no call site touches `app_data_dir()` for AI artifacts directly. Moving it (`vault::set_ai_data_dir`) shuts down every running AI host first (Windows holds file locks on the running llama-server/embedder), preflights free disk space at the destination, then moves `models/` and `bin/` (`vault::move_ai_tree` — `fs::rename` fast path, recursive copy+delete fallback for cross-volume moves). On failure the old files are left in place and `config.json` is never written. `{vault}\ai` is a safe choice for this even though it sits inside the Vault folder — `backup::backup_now` copies selectively (db, `attachments/`, redacted config, RESTORE.md), so models never bloat a snapshot.

---

## Phase-by-phase notes

Each entry below assumes the ROADMAP.md checklist for that version is open alongside it.

### v0.1 — Foundations
- Create the monorepo structure above. `bun init` at root, `workspaces` field in the root `package.json` covering `apps/*` and `packages/shared`.
- `apps/desktop`: scaffold via `npm create tauri-app@latest`, React + TypeScript template.
- First launch asks for a Vault folder (defaulting to something like `C:\Users\<user>\TesseractVault`) and creates `tesseract.db` + `attachments/` inside it — a visible, single copyable directory, which is what makes the backup-to-external-SSD story (ADR-0009, v0.10) trivial. Downloaded model files do **not** live in the Vault (they're multi-GB and re-downloadable) — they go to app-data.
- Wire `rusqlite` in `src-tauri`, run the DDL above via a tiny `PRAGMA user_version`-based runner over numbered embedded `.sql` files. (Deliberate upgrade from an earlier "single .sql, no migrations" stance: v0.2/v0.4/v0.5 already have known schema additions, and a ~20-line version-check loop is not a framework.)
- Load the `sqlite-vec` extension at connection time (it's a loadable extension, not a separate service).
- Tauri commands: `create_object`, `get_object`, `list_objects`, `delete_object` — thin wrappers around SQL, no business logic yet.
- Minimal React screen: a text input + "create note" button + a list rendering `title`/`created_at`.

### v0.2 — Note-taking
- Integrate Tiptap with extensions: `StarterKit`, `TaskList`/`TaskItem` (checklists), `Table`, `Image`.
- Note content saves to `objects.content` as Tiptap's JSON (`editor.getJSON()`), debounced autosave on change — updates `modified_at`.
- Pasted images: store the file via `attachments` (linked to the Note's `object_id`), render inline via Tiptap's `Image` node — do **not** create a row in `objects` for it (ADR-0001).
- Folder navigation at this stage can be a flat list grouped by nothing in particular — real Folder view is v0.8; don't over-build this screen twice.

### v0.3 — Canvas + Inbox
- `npm install @excalidraw/excalidraw`, mount it in a dedicated route/screen.
- On app first-run, create one `canvases` row with `kind = 'inbox'` — this is the permanent default landing Canvas (ADR-0001).
- Every capture path (new Note, pasted image, dropped PDF) that doesn't explicitly target another Canvas sets `canvas_id` to the Inbox's id.
- Manual box creation: draw a rectangle in Excalidraw, prompt for a name, create a `collections` row with `created_by = 'user'` and the box's bounds in `canvas_box_*`.
- Dragging an Object into a box: update `primary_collection_id` and set `pinned = 1` (ADR-0002 — manual placement is sticky from day one, even before Sync exists to respect it). **v0.19.1 (ADR-0023):** the same write sets `box_placed = 0`, handing the card's *position* to the box, and the box then lays itself out (`layout_box`): unpinned members flow into rows of `MAX_COLS` cards (real 240px card width + 20px gap, rows as tall as their tallest card's type per `nominal_card_h`), pinned members are left where they are, and the box is resized to fit — floored at one card's footprint. The same pass runs on removal, on pin/unpin, on restore, and inside Sync's `materialize`, which no longer has a layout of its own. `ensure_box_fits` remains the grow-only path for events the user didn't perform on the canvas (mobile push, import approval, Insight actions, a plain drag). The drop test is an **overlap** one (an eighth of the card's area inside the box), not the card's centre point.

### v0.4 — Sync (algorithmic core)
- Stand up EmbeddingGemma behind a local inference process (subprocess, per ADR-0008/0010) that the Rust core calls over local HTTP or stdin/stdout — pick whichever the chosen runtime (e.g. llama.cpp's embedding server mode) supports.
- On object creation/edit, enqueue an `embed_text` (or `embed_image`) `sync_jobs` row.
- A background Rust task drains `sync_jobs` opportunistically (app-running-triggered, per ADR-0009 — no cron). Note: this means the job-queue infrastructure ROADMAP lists under v0.10 actually goes live here in minimal form; v0.10 only generalizes it (more job types, API exposure), it doesn't introduce it.
- Image embeddings (SigLIP2) live in a separate vector space from text embeddings (see the two vec0 tables above): image Objects are assigned/clustered only among themselves in v0.4, never against text centroids. Unification happens in v0.5 when captions give image Objects a text embedding.
- Sync algorithm (triggered by the Sync button, calls into the same Rust core):
  1. For each unpinned Object with an embedding: compute cosine similarity to each existing Collection's centroid (mean of its members' embeddings).
  2. Assign to the best-matching Collection above a similarity threshold; below threshold, mark as "unassigned" for clustering.
  3. Run density-based clustering (e.g. HDBSCAN via a Rust crate, or a hand-rolled DBSCAN if a maintained crate isn't available) over unassigned embeddings to discover new clusters.
  4. New clusters become `collections` rows with `created_by = 'sync'` and a placeholder name (real naming is v0.5).
  5. Update each affected Object's `primary_collection_id`; update/redraw the corresponding Canvas box bounds.

### v0.5 — Generative layer
- Stand up Qwen3-8B (Q4_K_M GGUF — ~5GB, fits the RTX 4060's 8GB VRAM fully on-GPU) via `llama-server` subprocess; loaded per batch and unloaded after, never held resident (ADR-0009/0010).
- Cluster naming job: sample N Objects from a newly-discovered cluster, prompt Qwen3 for a short label, update `collections.name`.
- Title/summary job: prompt Qwen3 with an Object's `content`, write `ai_title`/`ai_summary`.
- Tag suggestion: retrieve the current `tags` table as candidate context in the prompt, ask Qwen3 to pick existing tags and/or propose new ones sparingly — write results to `object_tags`. (As of v0.14, this pass is also grounded in the note's Primary Collection — see `docs/plans/v0.14-grounded-categorization.md`.)
- Image captioning: SmolVLM2 as the default captioning slot, Moondream2 as the documented swap-ready fallback (ADR-0008), via subprocess, same job-queue pattern as above (`caption` job type). A caption written to an image Object's `content` triggers an `embed_text` job — this is the moment image Objects join the unified text embedding space (closing v0.4's two-space split).
- OCR: `Windows.Media.Ocr` via `windows-rs` first; if confidence is low or the image is flagged as likely handwritten, re-run through the captioning VLM with an OCR-style prompt.
- Settings screen, model management section: one download button per model slot (embedding/generative/captioning/transcription), not automatic — these are multi-GB files (ADR-0008's swappable-slot design applies here directly: swapping a fallback model in later is the same download-button flow, not a code change). Mirror this screen in the mobile app (v0.11) with a Wi-Fi-only-by-default toggle, since mobile data is more often metered.

### v0.6 — Relationships
- Wikilink parsing: a Tiptap extension (or a regex pass on save) detecting `[[Object Title]]` and resolving to an `object_id`, writing a `relationships` row with `origin = 'manual_wikilink'`.
- Canvas connector arrows: Excalidraw's native arrow elements already support binding to two elements — on binding, if both ends have `customData.objectId`, write a `relationships` row with `origin = 'manual_canvas_arrow'`.
- "Link to..." picker: a search-and-select modal, writes the same table with `origin = 'manual_picker'`.
- Backlinks panel: `SELECT * FROM relationships WHERE to_object_id = ?`, rendered on the Object detail view.

### v0.7 — Insights
- Duplicate detection job: nearest-neighbor search in `object_embeddings` for each Object, flag pairs above a high similarity threshold, write an `insights` row (`kind = 'duplicate'`).
- Relationship suggestion job: similar, lower threshold, `kind = 'relationship_suggestion'`.
- Tag-duplicate detection job: compare tag name strings/embeddings for near-duplicates (`f1` vs `formula-one`), write `kind = 'tag_duplicate'` with both tag ids in the payload.
- Insight feed screen: list `insights WHERE status = 'pending'`, approve → apply the payload's action (e.g. insert the suggested `relationships` row with `origin = 'ai_insight'`, or run the tag-merge SQL below) and set `status = 'approved'`; dismiss → `status = 'dismissed'`, no other effect.

### v0.8 — Filing System
- Folder tree: derive from `collections`, not a new hierarchy — a "folder" is a Collection, a "subfolder" is a Collection whose objects are a subset filtered by an additional Tag.
- Tag browser: straightforward `tags` + `object_tags` join, with counts.
- Verify: editing an Object's Collection from the Folder view updates the same `primary_collection_id` column the Canvas reads — there must be exactly one write path here, not two views each with their own update logic.
- Rename tag: plain `UPDATE tags SET name = ?`, identity is by id so nothing else needs to change.
- Merge tags (manual multi-select action, or approving a `tag_duplicate` Insight from v0.7): repoint `object_tags` rows from the losing tag id to the surviving one, then delete the losing tag row.
- Merge/delete Collection: repoint `objects.primary_collection_id` from losing to surviving Collection (or to `NULL` on delete, which re-queues those Objects for the next Sync pass), then delete the losing Collection row.
- End-of-Sync cleanup: delete any `collections` row with zero member Objects **and** `created_by = 'sync'`. Never auto-delete a `created_by = 'user'` Collection just because it's temporarily empty — that's a deliberate placeholder, not scaffolding.

### v0.8.5 — Trash
- Delete action sets `objects.deleted_at = now()` instead of removing the row; excluded from every normal query (Canvas, Folder, Timeline, Search) via `WHERE deleted_at IS NULL`.
- Trash view: `WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`, showing days remaining (`15 - days_since(deleted_at)`).
- Restore: `deleted_at = NULL` — a plain field update, syncs the same way any other edit does.
- Purge job (`purge_trash`, opportunistic cadence like every other `sync_jobs` entry, ADR-0009): for rows past 15 days, hard-delete (cascades handle tags/relationships/embeddings; `sqlite-vec`'s virtual table needs an explicit delete alongside the cascade, since vec0 tables don't support foreign keys), remove attachment files from disk, and write one row to `object_tombstones`.
- Sync: the mobile pull also fetches `/tombstones?since=...` and hard-deletes matching local rows — otherwise a purged Object silently reappears on the next `/objects` pull.

### v0.9 — Search & Timeline
- Hybrid search: SQLite FTS5 (keyword) + `object_embeddings` vector similarity, merged/re-ranked via reciprocal rank fusion (k=60) — no generative synthesis step, per your call.
- Timeline view: bucket boundaries (Today/Yesterday/This Week/month/year) computed **client-side** from a flat, `created_at`-ordered query — a deliberate deviation from "computed in the query layer": "Today" is a local-timezone concept SQLite's UTC-only date functions get wrong near midnight; combinable with the same Tag/Collection/Type/date FilterSpec used elsewhere.
- Search Results board: **revised 2026-07-10** (grilled against ADR-0006, see that ADR's "Revision" and `docs/plans/v0.9-search-timeline.md`) — no `canvases` row at all. Rendered entirely client-side from a fresh search call; positions are React state, gone on navigation, nothing to persist. "Saving" a search files its current results into a real, `user`-created Collection via the existing `assign_to_collection`/`place_object_in_box` commands (same as a Folder-view "Move to…") — pinned, and open to future Sync-driven growth like any other Collection, **not** disconnected from Sync as the original ADR-0006 design had it.

### v0.10 — Desktop backend/infra
- API contract above implemented as an `axum` HTTP server inside the Tauri Rust core (`server/`), bound to `0.0.0.0:{port}` (not localhost-only — Tailscale and LAN both need to reach it), gated by the bearer token, running only while "Phone sync" is enabled in Settings.
- Pairing (`pairing.rs`): token generation/rotation, a QR pane rendered server-side (`qrcode` crate → SVG, no client-side QR library), Tailscale address via the `tailscale` CLI with an interface-scan (CGNAT range) fallback, mDNS advertisement (`mdns-sd`, `_tesseract._tcp.local`) as the LAN-discovery fallback for when a stored address goes stale.
- External SSD detection: polled every 5s via `sysinfo::Disks` (not a mount/unmount event API — simpler, and 5s latency is fine for a "want to back up?" banner) rather than triggering automatically; "Back up now" runs an online-consistent `rusqlite::backup` snapshot + attachments copy + redacted `config.json`, prunes beyond the configurable retention count.
- Tailscale-vs-LAN address *racing* (trying both, picking whichever answers) is NOT built here — v0.10 only detects and exposes both addresses via the pairing payload; the mobile client (v0.11) is what actually calls `/health` over each to decide which transport to use.
- Job-queue table (`sync_jobs`) has run since v0.4 — this phase didn't introduce it, only added `pendingJobs` to `GET /health` and a Settings queue-inspector (counts by type/status, retry-failed button).

### v0.11 — Mobile app
- `apps/mobile` forked from Diktafone (`C:\Programming\SELF\01MonoRepos\diktafone`), keeping only the build/native plumbing (native model-integration deps + config plugins for `llama.rn`/`whisper.rn`/`@siteed/audio-studio`, the `patchedDependencies` patch, `scripts/install-llama-artifacts.mjs`, NativeWind/`react-native-css` theming, `useMemoRecorder`) — every screen was written fresh against Tesseract's schema, since Diktafone's own screens (people/memos/contacts) don't map onto Objects/Collections. `convex`, `@clerk/expo`, and every Convex-coupled file (`ConvexClientProvider`, `src/edits/`, `src/ai/draft.ts`/`pipeline.ts`) were dropped, not ported — v0.11 has no accounts (device pairing is the gate, not identity).
- Local DB (`src/db/`): `@op-engineering/op-sqlite`, migrations as TS statement arrays (not `.sql` files — Metro doesn't bundle arbitrary file assets, and splitting a multi-statement script on `;` breaks `CREATE TRIGGER ... BEGIN...END` bodies). Same DDL as desktop minus `object_embeddings_*`/`tag_embeddings` (vec0) and minus `canvases`/`search_canvas_members` (no Canvas UI on mobile, and no `/canvases` endpoint exists to populate one — `objects.canvas_id/x/y` are plain FK-less passthrough columns). Plus D3's `needs_push` (objects/attachments), `local_path`/`downloaded` (attachments), and a locally-computed `content_text` (desktop's own `content_text` is DB-internal, never exposed over the API — mobile flattens `content` itself, `src/db/flatten.ts`, mirroring `flatten_tiptap`). `PRAGMA foreign_keys = ON` must be set explicitly per connection (SQLite defaults it off) or the schema's `ON DELETE CASCADE`s silently don't fire.
- API client (`src/api/client.ts`) + sync engine (`src/api/sync.ts`): D4's push-before-pull-cursor-commit ordering exactly, `needs_push` as the local-wins guard, a 409 takes the server row. D5 transport selection tries `tsAddr` → `lanAddr` → `react-native-zeroconf` rediscovery by `vaultId`, caching whichever answered for the session.
- Mobile Note editing uses `@10play/tentap-editor` — checked its bundled bridges directly (no Table, no way to register the custom `wikilink` node from v0.6). A note containing either opens fully read-only with a banner (`src/lib/tiptap-mobile-compat.ts`) rather than attempting per-node splicing — see KNOWN_ISSUES §v0.11 for why the coarser fallback was chosen.
- Capture Stream (`src/app/(tabs)/index.tsx`): inverted `FlatList` over local `source='capture_stream'` rows; bubbles render by `type`; "reply" bubbles are just the same row's `aiTitle`/`primaryCollectionId` once a later sync pulls them in, not stored messages (ADR-0007).
- Browse tab: Folder view is fully live (Collections sync via the existing `/collections` endpoint); Tag view is vocabulary-only (`GET /tags`) — no bulk tag↔object membership endpoint exists, flagged for v0.12+ in KNOWN_ISSUES rather than adding a third new endpoint without checking in.
- Attachments: upload (capture → `needs_push` → `PUT /attachments/:id` in the sync engine's push loop) and lazy download (`src/api/attachments.ts`'s `ensureAttachmentDownloaded` — fetches `GET /objects/:id/attachments` metadata on first render, then the bytes, then caches to `FileSystem.documentDirectory/attachments/`) are both built; a tombstone pull deletes the cached file too, not just the row.

### v0.12 — Voice Memo pipeline
- Recording via `@siteed/audio-studio` (already proven in Diktafone).
- On stop, run `whisper.rn` transcription locally, create an `objects` row (`type = 'voice_memo'`, `source = 'capture_stream'`, `content = transcript`).
- Immediately run a local `llama.rn` (Qwen3-1.7B) pass for a draft title/summary/tags so the Capture Stream bubble shows *something* right away; mark it for re-processing by the bigger desktop Qwen3 on next sync (overwrite draft fields if the desktop pass produces a better result — desktop pass wins on conflict, since it runs a larger model).
- Mobile-local schema (`apps/mobile/src/db/migrations.ts`'s `MIGRATION_3`, TS statement arrays per v0.11 D3's convention — not a `.sql` file): `objects.pending_pipeline` (the transcribe→mold stage machine, `src/ai/pipelineStage.ts`), `objects.wav_path` (transient transcription input, cleared post-transcribe), `objects.draft_tags` (JSON array, denormalized rather than local `object_tags` rows — see docs/records/KNOWN_ISSUES.md §v0.12 for why: mobile's local `tags`/`object_tags` are wholesale-replaced every sync, v0.11 D11, which would cascade-delete any locally-inserted draft tag). All three are local-only, never in the `POST /objects` push payload's allowlist literal (`api/sync.ts`). **v0.16.1's `objects.duration_ms` (`MIGRATION_6`) is the opposite case and worth the contrast:** it lives beside them in the same table but IS in the allowlist, because it's a real cross-platform field the desktop renders — a column being mobile-authored doesn't make it mobile-local.
- **v0.26 (ADR-0041) adds four more local-only columns to the same table, in `MIGRATION_10`:** `objects.pipeline_error` (TEXT — why the last attempt failed, ADR-0030's rule applied to the phone; cleared by success and only by success), `objects.pipeline_next_at` (the backoff window `listPendingPipeline` skips a row inside), `objects.pipeline_started_at` (stamped at the top of a stage, cleared when it ends) and `objects.pipeline_priority` (a pinned position in the worked order). All nullable, no backfill, no index. **They join the three above outside the allowlist and there is no desktop twin** — they describe the phone's own CPU, not the Object, so under ADR-0028's test they move neither clock. The queue's ordering expression is `ORDER BY COALESCE(pipeline_priority, created_at) ASC, created_at ASC`, which is byte-for-byte the old `created_at ASC` until something is dragged; `apps/mobile/src/lib/queue-reorder.ts`'s `sortQueue` is the JS half of that same rule and the two must stay equal.
- Desktop side (`apps/desktop/src-tauri`): `IncomingObject` gained `ai_title`/`ai_summary`/`ai_enriched_by`/`draft_tags` (see the `POST /objects` amendment above); `jobs::enqueue_enrichment` re-enqueues `title_summary` for a still-`mobile_draft` object even though it already has an `ai_title`; `sync::suggest_tags_pass` treats `ai_enriched_by='mobile_draft'` as always a tagging candidate (bypassing the sparse-tag-count gate), replaces (not merges) its tags, then flips it to `'desktop'`.

### v0.13 — Markdown Notes & Obsidian Import
- Schema: `content_format` column (`0003_markdown.sql`, ADR-0016) + `insights` table rebuild adding `'import_placement'` to its `kind` CHECK (SQLite can't `ALTER` a CHECK constraint).
- New Tauri commands: `import_obsidian_vault` (one-transaction bulk import — see `docs/plans/v0.13-markdown-obsidian.md` §5.7 for the pass-1/pass-2 breakdown) and `list_attachments` (wraps the existing `list_for_object_core`, exposed for the markdown codec's image resolution; distinct from the existing HTTP `GET /objects/:id/attachments`, which already served the same data to mobile since v0.10).
- `src/lib/markdown.ts`: the `markdownToDoc`/`docToMarkdown` codec (`@tiptap/markdown`-based) that lets a `content_format='markdown'` Note load and save through the same Tiptap editor as a `'tiptap'` Note.
- Sync gains an unreviewed-imports gate: `run_sync(app, allow_unreviewed_imports)` returns `UNREVIEWED_IMPORTS:<n>` unless pending `import_placement` Insights are cleared or the flag is explicitly passed — surfaced as a warning dialog at the one `runSync` call site (`Board.tsx`).
- Mobile: `content_format` mirrored in `apps/mobile/src/db/migrations`; markdown Notes render read-only with a fallback banner (no mobile markdown editor this phase).

### v0.17 — Custom Canvas
- Schema: `0007_custom_canvas.sql` (`user_version` 6 → 7) — `objects` rebuilt **without** its `type` CHECK (see the DDL note above and ADR-0004's v0.17 Revision), `canvases.kind` widened to `('inbox','custom')`, new `object_ext_canvas`, `'fetch_link_preview'` pre-declared in `sync_jobs.job_type`. Mobile mirrors the two rebuilds in `MIGRATION_7`, shipped in the **same release** — desktop shipping the 15th type alone would wedge the phone's sync loop on its next pull.
- **The migration runner changed, and it applies to every migration from here on.** `db::run_migrations_to` now sets `PRAGMA foreign_keys = OFF` **outside** the transaction, applies the migration, runs `pragma_foreign_key_check` and fails (rolls back) if anything is orphaned, commits, and restores `foreign_keys = ON` even on failure — SQLite's own documented procedure for a table rebuild. This is not belt-and-braces: with FKs on, `DROP TABLE objects` performs an implicit `DELETE FROM objects` which **fires every `ON DELETE CASCADE` pointing at it**, emptying `object_tags`/`attachments`/`relationships`/`object_ext_task`/`sync_jobs` before the drop completes. `PRAGMA defer_foreign_keys` does *not* prevent this (it defers constraint *checking*, not referential *actions*) and a plain `PRAGMA foreign_keys` is a documented no-op inside a transaction, which is why it has to be set by the runner and not by the `.sql` file. Verified empirically — see docs/records/KNOWN_ISSUES.md § v0.17.
- The `objects` rebuild copies **rowids explicitly** alongside all 22 columns. `fts_objects` is an external-content FTS5 index keyed on `objects.rowid` and `search/mod.rs` joins `objects.rowid = fts_objects.rowid` directly, so reassigned rowids would silently return the wrong rows. The three FTS triggers are recreated verbatim and the index rebuilt afterwards. Do **not** derive the column list from `COLS` (`commands/objects.rs`) — it names 19 of the 22; `embedded_hash`, `embedded_hash_image` and `content_text` are DB-internal, and dropping them would force a full re-embed of the Vault and empty the FTS index.
- UI: `Board.tsx`'s hand-rolled pan/zoom/drag was extracted into `src/components/CanvasSurface.tsx` (knows only ids + geometry — `cards`/`boxes` props, `renderCard`/`renderBox` slots, `toolbar`/`overlay`/`chrome` slots, a `CanvasSurfaceHandle` ref API) plus `components/ObjectCard.tsx`, `components/CardContextMenu.tsx` and `lib/use-file-drop.ts`, so a second surface reuses it instead of forking it. `board.css` split into `components/canvas-surface.css`, `components/object-card.css` and `src/ctx-menu.css` — all still plain CSS on tokens, per the Tailwind-scope convention in CLAUDE.md.
- The pure viewport math (`clientToWorld`/`worldToClient`/`zoomAtCursor`/`hitTestBox`) lives in `src/lib/canvasView.ts` with its own `bun test` coverage — it was previously trapped in a component closure and unreachable from any test.
- Shared types: `ObjectType` gains `'custom_canvas'`; `Canvas`, `CanvasCrumb`, `CustomCanvasView`, `CanvasPreview` added (shapes above).
- **Scoping is the invariant to hold** (ADR-0020): no automatic process may read a Custom Canvas child's geometry or write its `canvas_x/y`, `canvas_id`, or `primary_collection_id`. Enforced at the geometry call sites via `commands/canvas.rs`'s `inbox_id`/`is_on_inbox` helpers — `ensure_box_fits`'s member count and position-bounding floor both filter on the Inbox id, and `place_object_in_box_core` early-returns for a non-Inbox object. `materialize`'s call into `ensure_box_fits` is covered by the same fix (the plan's §7.2 table wrongly marked it already-scoped). Insights stays deliberately unscoped (ADR-0003: it only suggests); a Custom Canvas child *may* have a Primary Collection, and filing one from Folders is allowed.
- New Tauri commands (`commands/canvas.rs`): `create_custom_canvas` (one transaction — `canvases` row, host Object, `object_ext_canvas` row; rejects `depth > MAX_CANVAS_DEPTH` with `CANVAS_DEPTH_LIMIT`), `get_custom_canvas` (server-computed breadcrumb, walking upward with cycle/truncation guards so a deep link from Search always lands rooted at "Inbox"), `rename_custom_canvas` (writes `objects.title` **and** `canvases.name` in one transaction — they must never diverge), `canvas_previews` (one batched query, never stored), `set_task_status`. Deletion reuses soft-delete (ADR-0014) but recurses into children in one transaction via the new `delete_object_core`; `purge_one` deletes the hosted `canvases` row explicitly, since nothing cascades in the `objects → canvases` direction.
- Not built: sub-phase **(b)** ink/arrows (ADR-0021, reserved) and **(c)** cached link previews (ADR-0022, reserved). Nothing in v0.17 has been GUI-verified — see `docs/records/KNOWN_ISSUES.md` § v0.17.

### v0.20 — The Folder view's front door (Quick Open)
- Schema: `0011_quick_open.sql` (`user_version` 10 → 11) — one nullable `collections.quick_open_rank` plus a partial index. Plain `ADD COLUMN`, no table rebuild, so the FK/implicit-DELETE trap above does not apply. **Mobile deliberately unmirrored**: `apps/mobile/src/db/index.ts` has no `collections` table at all, so unlike v0.17 there is no same-release obligation.
- New Tauri commands (`commands/canvas.rs`): `set_collection_quick_open(id, on)` (append on add, `NULL` + re-densify on remove; idempotent both ways so a double-click can't reorder the shelf) and `reorder_quick_open(ordered_ids)` (commits a whole drag at once, on drop). Ids not already on the shelf are ignored by the reorder — ordering must never be a membership back door — and shelf members missing from a truncated payload keep their membership and land on the end.
- **`densify_quick_open` is the single writer of the dense invariant**, and `delete_collection_core`/`merge_collections_core` both call it. Both `DELETE FROM collections`, which takes the rank with the row and leaves the survivors sparse; nothing looks broken because the `ORDER BY` still sorts, which is exactly why the tests assert rank values rather than rendered order.
- `row_to_collection` reads by index and now needs ten columns, so its three callers were consolidated onto a `COLLECTION_COLS` constant — previously each spelled its own list, and a missed column is an `InvalidColumnIndex` at *runtime*, not a compile error.
- `list_collections_with_counts_core` gains a per-Collection `GROUP BY objects.type` beside its existing tag histogram, under the same `deleted_at IS NULL` guard, so `typeCounts` always sums to `memberCount`.
- Shared types: `Collection.quickOpenRank?: number | null` (optional for the same reason as `suggestTags` — mobile never carries it), `CollectionSummary.typeCounts`, and `CanvasTypeCount` renamed to a shared `TypeCount` now that two surfaces render the same TypeIcon+count chip. Wire shape unchanged.
- UI: `screens/Folders.tsx` gains a `{ kind: 'root' }` Selection — the new default — whose main pane is the Quick Open shelf, an All Collections grid and a Recent list (`useTimeline({}, null, 8)`, no new query). `components/CollectionCard.tsx` is the card for both grids; a **single click opens** it, because the single-click-inspects rule is about Objects and a Collection has no Inspector. Shelf reordering uses a second DnD mime (`application/x-tesseract-collection-id`) so a Collection drag can never be read as an Object drag by the filing drop targets.
- **The tree stays flat.** Guide lines are CSS pseudo-elements on the existing `.folder-row.subfolder` markup; they make the parent/child relation legible and do **not** introduce folder-in-folder, which CONTEXT.md and v0.8 D1 both forbid.

### v0.20.1 — Deletion Markers in the Capture Stream (mobile)
- **First mobile-only *table*** (migration 9, `stream_tombstones (object_id, type, created_at, purged_at)`). The canonical schema above stays canonical for the Vault: this is not Vault data, it is what one device remembers about data that no longer exists anywhere. Mobile-local *columns* (`needs_push`, `pending_pipeline`, `wav_path`, `draft_tags`, `content_text`, attachments' `local_path`/`downloaded`) already established the precedent; ADR-0027 extends it to a table. **No desktop twin will ever be added** — the desktop has `object_tombstones` and a real Trash view.
- **No `REFERENCES objects(id)`, and that is not an oversight.** `PRAGMA foreign_keys` is ON per connection, so `ON DELETE CASCADE` would destroy the marker in the same statement as the row it exists to outlive, and a non-cascading reference would abort `hardDeleteObject` and wedge step 5 of every subsequent sync (the same failure class as v0.15's FK crash and v0.20's `INSERT OR IGNORE` abort). The table is orphaned by construction; `migrations.test.ts` asserts the absence.
- **Sync step 5 gains one ordered call**: `recordStreamTombstone` → `deleteCachedAttachmentFiles` → `hardDeleteObject`. The first copies `type` and `created_at` off the local row, because the wire tombstone is only `(objectId, purgedAt)` — enough to delete a row, not to draw a marker where it was. It is an `INSERT OR IGNORE ... SELECT ... WHERE id = ? AND source = 'capture_stream'`, so a replayed tombstone, an Object this phone never held, and a desktop-authored Object all no-op in SQL rather than in a branch.
- **No schema, API, wire-format or Rust change.** Trashing already reaches the phone as `deleted_at` on the `?since=` pull (ADR-0014's field-update trick) and purging already reaches it via `GET /tombstones`. `TesseractObject`, `IncomingObject`, `Tombstone` and every endpoint are untouched — this phase is entirely read-side plus one local table.
- Stream reads: `listCaptureStream` keeps its `deleted_at IS NULL` filter and two new queries select `(id, type, created_at)` only, so a deleted capture's content is never SELECTed (ADR-0027 D3 enforced at the query, not the component). `lib/stream-entries.ts` merges the three, `lib/object-display.ts` now owns mobile's single `TYPE_META` map.

### v1.0 — Polish
- Swap-test: temporarily point each model slot (embedding/generative/captioning) at its documented fallback (ADR-0008) and confirm the app doesn't need code changes to do so — if it does, that's a sign the model-slot abstraction leaked implementation details somewhere and needs tightening.
- Confirm models are loaded per-batch-job and unloaded after, not held resident, per the RAM-budget reasoning in ADR-0009/0010.
- Actually perform one full backup → wipe local data → restore drill before trusting the backup path.
