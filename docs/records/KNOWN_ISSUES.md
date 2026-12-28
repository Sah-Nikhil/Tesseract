# Known Issues & Bug Log

A per-version record of problems hit during implementation, their status, and — for open items — where a later planned version is expected to resolve them. Append a new section per version as work proceeds.

**Status legend:** ✅ Fixed · 🔴 Open · 🟡 Partial / open · 🧹 Dead code (cleanup) · 🔍 Needs GUI verification · ⚪ Deferred by plan (not a bug)

> Note on "auto-resolution": some open issues are already scoped into a later version and will be fixed there as a side effect — those list an **Expected fix** version. Items with no Expected fix need explicit attention regardless of how far we get.

---

## v0.1 — Foundations

| Issue | Status | Detail / resolution |
|---|---|---|
| `cargo` / `rustc` "not recognized" | ✅ (env) | Rust installed but not on the shell PATH. Prepend `%USERPROFILE%\.cargo\bin`. Not an app bug; recurs in any fresh shell. |
| Root `typecheck` script couldn't find `tsc` | ✅ Fixed | `tsc` isn't in the root `node_modules/.bin`. Root script now delegates: `bun run --filter=@tesseract/desktop typecheck`. |
| Plan §8 said "15 tables", schema creates 16 | ✅ (doc) | Canonical IMPLEMENTATION_PLAN schema also has `search_canvas_members` (v0.9) + `tag_embeddings` (v0.5); followed canonical. The v0.1 plan's count was stale. |

---

## v0.2 — Note-taking

| Issue | Status | Detail / resolution |
|---|---|---|
| `@tiptap/extension-table` default-import error (TS2613) | ✅ Fixed | Tiptap v3's umbrella package exports `Table/TableRow/TableCell/TableHeader` as **named**, not default. Switched to a named import. |
| Stale closure in `editorProps.handlePaste` — image insert saw a `null` editor | ✅ Fixed | The `useEditor` config captures closures once at creation. Routed image insertion through an `editorRef`. |
| User report: pasted-into note **vanished** (image file stayed in `attachments/`) | ✅ Fixed (root cause in v0.3) | Not a v0.2 bug — the v0.3 canvas delete-detector was hard-deleting the Object (cascade dropped the `attachments` row, left the file). Fixed in v0.3. Notes already lost are unrecoverable (no Trash until v0.8.5). |
| User report: editor "doesn't look like Tiptap" | 🔍 Needs verification | Added `immediatelyRender: false` (Tiptap's view can fail to attach on first mount under React StrictMode in dev). **Confirm the toolbar + rich text render.** |
| No visibility into whether autosave persisted | ✅ Fixed | Added a `Saving… / Saved ✓ / Save failed: <err>` indicator under the toolbar. |

---

## v0.3 — Inbox + Canvas

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| Excalidraw stripped our `customData`? (investigated) | ✅ Verified fine | It's preserved via `ElementConstructorOpts`. Was not the bug. |
| Canvas delete-detector **mass-deleted real Objects** | ✅ Fixed | It treated "card missing from the live scene" as a deletion; load/refetch races made that set look empty → a "Delete N?" confirm → hard-deleted notes. Now detects deletion **only** via Excalidraw's explicit `isDeleted` flag. (This was the cause of the v0.2 "vanishing note".) |
| Excalidraw-as-Inbox was the wrong design | ✅ Redesigned | Fighting Excalidraw's canvas model (image cards, double-click, drag-drop). Rebuilt the Inbox as a **custom DOM bulletin board**; Excalidraw now used **only** in the Drawing editor. Recorded in ADR-0010 "Refinement (v0.3)" + CONTEXT.md + v0.3 plan revision note. |
| Windows case-insensitive FS: `app.css` collided with scaffold `App.css` | ✅ Fixed | Renamed to `rail.css`. |
| **Native drag-drop of files does nothing** | ✅ Fixed — verified | Three code-level attempts (HTML5 handlers, `getCurrentWebview().onDragDropEvent`, `getCurrentWebviewWindow().onDragDropEvent`) all "didn't work." The "target-kind mismatch" theory below is **disproven**: Tauri source (`crates/tauri/src/manager/window.rs` + `manager/mod.rs`) shows drag events emit to `EventTarget::AnyLabel{label}`, and the emit filter matches `Window`/`Webview`/`WebviewWindow`/`AnyLabel` listeners on that label — both prior listener variants were already valid. **Real root cause: Windows UIPI.** User was running `bun run tauri dev` from an **Administrator terminal**; Explorer (non-elevated) cannot OLE-drag-drop into an elevated process, so Windows blocks the drop before Tauri/WebView2 ever sees it (visible as the 🚫 cursor). No code change fixes this — the fix is running dev from a normal terminal. Hardened `Board.tsx` regardless: `.catch`+`console.warn` on the listener registration promise, `.catch` on `importFilesToVault` surfaced as a board toast instead of vanishing. See `docs/plans/fix-drag-drop-elevation.md`. Confirmed working from a non-admin terminal (2026-07-08). |
| Box management incomplete (create + move only) | 🟡 Partial | **Rename now wired** (right-click a box → prompt → `rename_collection`). **Merge/delete now wired (v0.8)** — from the Folders screen's collection context menu, not the Canvas itself. **Resize still missing, no version scoped** (see the v0.8 section). |
| Notes created in the **Notes** screen don't appear on the Inbox until next launch | ✅ Fixed | `Notes.tsx` `newNote` now passes `canvasId` (from `useInbox()`) + a small random position, so the card lands on the board immediately (CONTEXT: all captures land on the Inbox). |
| Cross-screen cache staleness | ✅ Fixed | Central `invalidateObjectViews(qc)` in `lib/queries.ts` invalidates `["objects"]`, `["object"]`, `["canvasObjects"]`, `["collections"]` on every object-touching mutation; `Board.tsx`'s `refresh()` now delegates to it. Both surfaces stay live. |
| Attachment files orphaned on Object delete | ✅ Fixed (v0.8.5) | Delete is soft now (nothing cascades until purge); the purge job removes attachment files on hard-delete, plus a full `attachments/` orphan sweep every purge pass for anything that slipped through earlier (v0.2-era hard deletes, failed file removals). |
| Hard delete = permanent (no undo) | ✅ Fixed (v0.8.5) | Delete is soft (`deleted_at`); Trash view restores or force-purges; the opportunistic job hard-deletes past 15 days. |
| Dead code after the Inbox rebuild | 🧹 | `save_canvas_scene` command + `canvases.scene_json` (were for Excalidraw scribbles on the Inbox; drawings now store their scene in `objects.content`); `rename_collection` (unwired until box-rename). Harmless; clean up when box-rename lands. |
| Excalidraw fetches fonts from a CDN at runtime (in Drawings) | ⚪ Deferred | First open of a drawing wants network. Offline font-vendoring (`window.EXCALIDRAW_ASSET_PATH` + bundled assets) later. |
| GUI-unverified flows | 🔍 Open | Board pan/zoom/drag/pin and drawing thumbnails compile + typecheck but weren't driven in the GUI. Need confirmation. (Image rendering split out below — root-caused and fixed in v0.15.) |
| **Image rendering after the relative-path change (ADR-0009) never actually worked** | ✅ Fixed (v0.15, live-debugged) | **Actual root cause (found by instrumenting the live app — tauri's asset-protocol denial log showed the request was for `D:\Vault\tiptap`)**: `list_canvas_objects` (`commands/canvas.rs`) read the `attachment_path` subquery column by positional index `row.get(17)` — correct until v0.13 appended `content_format` to the shared `COLS` list (index 17 *became* `content_format`), after which every image card's `attachmentPath` was the literal string `"tiptap"`/`"markdown"` and the asset protocol 403'd it. Fixed by reading the column **by name** (`row.get("attachment_path")`); command split into a testable `list_canvas_objects_core` with regression test `v0_15_canvas_objects_attachment_path_not_content_format`. The earlier v0.15 hypothesis (mixed path separators in `resolve_attachment`) was **disproven** by a scope-logic probe — tauri canonicalizes both sides, so mixed separators always matched; that rewrite is kept as documentation/hygiene, not as the fix. `vault.rs` `allow_directory` failures now log to stderr instead of `let _ =`. Lesson: positional `row.get(N)` after a `{COLS}` interpolation is drift-prone — read appended columns by name. |

---

## v0.4 — Sync (algorithmic core)

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Image embeddings (SigLIP2) not built** | ✅ Built (v0.7.5) | Took the plan's D4 fallback (text-only) for this phase and v0.5. Built in v0.7.5 — see that section. Sync's D3 two-space design (image Objects cluster only among themselves, never against text centroids) still applies; only now the image space actually has vectors in it. |
| **Entire phase is GUI/GPU/model-unverified** | 🔍 Open | Written compile-clean (cargo check + typecheck + build all green) but I have no GPU, model files, or GUI here. Nothing in the embed→cluster→Sync path has actually run. Needs your machine + the §-verification in `docs/records/user_test.md`, then threshold tuning together. |
| `llama-server` binary can't be committed | 🟡 (setup) | ~tens of MB, GPU/platform-specific. Two acquisition paths: build-time (`bundle.resources` slot + `scripts/fetch-llama-server.ps1`, dev finds it via a fallback path, prod bundles it) or, as of the Settings redesign, runtime (Settings → AI models → "Download all defaults" fetches it into `{app_data}/bin/` in-app, no PowerShell). `llama_server_path` checks the runtime copy first. Not a bug, but the app is inert until one of these has run + a `.gguf` is placed. |
| sqlite-vec insert format assumption | 🔍 Open | Embeddings are written as JSON text into vec0 (`INSERT OR REPLACE … VALUES(?, '[...]')`) and read via `vec_to_json`. Assumed sqlite-vec parses JSON on insert — **unverified**; if it rejects JSON, switch to an f32 blob. First real Sync will tell. |
| EmbeddingGemma prompt prefix unverified | 🔍 Open | `config::DOC_PREFIX` is a best guess; must be checked against the model card. Wrong/mixed prefixes silently degrade clustering and need a full re-embed to fix. Tune during verification. |
| Threshold / DBSCAN eps are guesses | 🟡 Superseded (v0.19.6) | `ASSIGN_THRESHOLD=0.60`, `DBSCAN_EPS=0.35`, `MIN_CLUSTER_SIZE=3` are starting points in `sync/config.rs`. Expect to tune by feel on a seeded corpus. *Checked 2026-09-24: no longer guesses. v0.19.6 swept them on a real Vault in mean-centred space and they are now `ASSIGN_THRESHOLD=0.35`, `DBSCAN_EPS=0.70` (`MIN_CLUSTER_SIZE` still 3). They are one Vault's optimum, so still estimates rather than measurements; see § v0.19.6.* |
| No streaming Sync progress | 🟡 Open | v0.4 shows a running state + a final summary toast, not per-item progress events (plan §5.3.8 wanted streaming). Fine for small Vaults; add events + a cancel button if first-Sync-on-a-big-backlog drags. |
| Orphaned `llama-server` on force-kill | 🟡 Partial | `kill_on_drop(true)` + idle-kill handle normal quit / hot-reload. A hard `kill -9` of the app could orphan the GPU process (no Windows job-object guard yet). Verify Task Manager is clean after normal quit; add `win32job` later if it orphans. *Checked 2026-09-24: it did orphan (twelve in ten days), and `models_host::supervisor::sweep_orphans` (`e7b59ad`, 2026-07-30) now kills leftovers at startup, matched by exact executable path. Still no job object, so an orphan lives until the next launch.* |
| Empty Sync-created boxes not cleaned up | ✅ Fixed (v0.8) | Sync's algorithmic pass now sweeps `created_by='sync'` Collections with zero live members as its last step (D6), deleting the row (and its box) — never a `created_by='user'` Collection. Reported in the Sync summary toast as "N empty collection cleaned up". |
| Canvas layout after Sync is untuned | 🔍 Open | Box placement / member grid math is written blind; likely needs position tuning once visible. Existing user boxes are not moved (D10). |
| **Box auto-grow on overflow** (flagged in `docs/plans/v0.4-sync-core.md:83`: "if members overflow visually, that's fine in v0.4") | ✅ Fixed (v0.15.3) | Existing boxes never resized past their stored bounds as more members were filed in — see § "v0.15.3" below for `ensure_box_fits` and its five call sites. |

## v0.5 — Generative layer

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Native OCR tier-1 not built** | ⚪ Deferred, conditionally scheduled (v1.0 §5.4) | Plan wanted `Windows.Media.Ocr` first, VLM fallback (D8). Shipped VLM-only: the caption prompt asks for legible text verbatim, so screenshots/documents still get their text extracted — slower and GPU-bound vs native OCR, but functional. **v1.0's perf pass (§5.2) measures actual VLM-OCR timing/GPU cost; the native tier-1 only gets built if that data says it's needed** — otherwise the flag closes as accepted-as-is. Not an automatic build. |
| **SigLIP2 image-embedding slot still deferred** | ✅ Built (v0.7.5) | Was v0.4-deferred-to-v0.5, deferred again here — see the v0.7.5 section for the eventual build. Mitigation from this phase (captions put image Objects into *text* space, D4) still stands independently — images cluster in both spaces now. |
| **PDF extraction uses `pdf-extract`, not `pdfium-render`** | 🟡 Deviation | Plan D12 named pdfium; it requires shipping the pdfium native DLL. Chose pure-Rust `pdf-extract` (text layer only, same scope). Quality on complex PDFs may lag pdfium — swap later if it disappoints; the job type and chain are identical. |
| **Entire generative path GPU/model-unverified** | 🔍 Open | Compile-clean only (cargo check / tsc / vite all green). Unverified at runtime: llama-server JSON-schema constraint (`json_schema` body field), Qwen3 `enable_thinking:false` + `/no_think` behavior, SmolVLM2 `--mmproj` multimodal captioning via the OpenAI-compat endpoint, download resume + HF URLs. Needs the user's machine; `<think>`-stripping is defensive if the template flag fails. |
| **Registry sha256 pins missing** | 🟡 Open | `slots.rs` has `sha256: None` for all files ⇒ corrupt-download detection is off (D9 wanted pinned hashes). Pin after first verified download (`Get-FileHash`). |
| **No download cancel button** | ✅ Fixed | Downloads stream with progress + `.part` resume, but no cancel; killing the app mid-download is safe (resume works). Add a cancel flag if it annoys. *Found fixed 2026-09-24: `ai::download::cancel_download` is wired to a Stop button for model downloads and for both engine downloads (`Settings.tsx`, `api.cancelDownload`).* |
| **Sync duration now includes generative tail** | 🟡 Watch | Naming + tagging ~1–3s/LLM call; capped at 40 tag-objects/Sync (`MAX_TAG_OBJECTS_PER_SYNC`). No streaming progress yet (same as v0.4). Tune from real use. |
| **Backlog re-title on every edit** | 🟡 Watch | `title_summary` re-runs when content changes (by design); rapid edits are deduped by the pending-unique index, but a long editing session can still queue several regenerations over time. Acceptable; revisit if GPU churn annoys. |

## v0.6 — Relationships & Knowledge Graph

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Canvas connector arrows not built** | ⚪ Deferred by plan | The v0.6 plan's D4 assumed the v0.3 Excalidraw-as-Inbox bridge; v0.3's own post-implementation revision replaced the Inbox with a custom DOM board, which has no arrow-drawing primitive. Rather than invent a new affordance mid-phase — and with boxes already grouping related Objects spatially — this was punted to a standalone future decision rather than silently reinterpreted. Recorded in ADR-0005 "Revision (v0.6)", ROADMAP.md, and the v0.6 plan itself. **No expected-fix version** — open question whether it's worth building at all. |
| **Entire phase GUI-unverified** | 🔍 Open | Compile-clean only (`cargo check`, `cargo build`, `tsc`, `vite build` all green) — no GPU dependency this time, but still no way to drive the actual window from here. The `[[` suggestion popup (positioning, keyboard nav), the Inspector panel layout, and the tag/relationship/backlink flows have never been clicked through. Needs the checklist in `docs/records/user_test.md`'s v0.6 section. |
| **No dedicated search command for wikilink/picker** | 🟡 Known scaling limit | Both the `[[` popup and the Inspector's "Link to…" picker filter titles client-side over the already-fetched Object list (`lib/search.ts`), not a DB-side query. Fine for a single-user vault at current scale; real search infra is v0.9 — revisit if the object count makes client-side filtering feel slow. |
| **Wikilink dedupe vs. reconciliation ordering** | 🟡 Untested edge case | If a `relatedTo` edge to the same target already exists via the picker, then the user also wikilinks the same target, the wikilink's `INSERT OR IGNORE` silently no-ops (unique index collision on `(from,to,type)`, origin doesn't factor in) — correct per D5, but deleting the wikilink text afterward only deletes rows with `origin='manual_wikilink'`, so the picker's row correctly survives. Logic checked by inspection, not exercised live. |

## v0.7 — Insights

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Image-space duplicate detection is inert** | ⚪ Deferred (carried forward) | D4's image-space branch (cosine ≥0.96 over `object_embeddings_image`) is fully wired — `insights/scan.rs` queries it exactly like text space — but the table has zero rows until SigLIP2 (v0.4/v0.5-deferred) actually lands. No code gap: the query just returns nothing today and will start working the moment that table is populated, no detector change needed. Text-space duplicate detection (captions put images in text space too, v0.4 D4) still catches near-identical images with similar captions; only pure visual-duplicate detection (e.g. two screenshots with different/no captions) is missing until then. |
| **Entire phase GUI/model-unverified** | 🔍 Open | Compile-clean only (`cargo check`, `tsc` both green) — detectors need real embeddings + a live Vault to exercise; approve/merge/dismiss flows, the badge, and the Inspector "Suggestions" row have never been clicked through. Needs the `docs/plans/v0.7-insights.md` §8 verification script on your machine. |
| **`insight_scan` staleness check uses `sync_jobs`, not a dedicated table** | 🟡 Design note | D1's "~12h" check is `MAX(created_at) FROM sync_jobs WHERE job_type='insight_scan' AND status='done'` — reuses the existing job-queue table rather than adding settings/metadata storage. Works because `object_id` is nullable there already; dedup against double-enqueueing is a manual `COUNT` check (the partial unique index doesn't fire for `NULL` object_id — SQL treats every `NULL` as distinct). Not a bug, just worth knowing if `sync_jobs` ever gets pruned. |
| **Merge is hard-delete** (D7) | ✅ Fixed (v0.8.5 D8) | Merge-loser now soft-deletes into Trash instead of a hard `DELETE`; the merge dialog's copy softened to match ("moves to Trash" instead of "discarded — can't be undone"). |

## v0.7.5 — SigLIP2 image embeddings (unblocking v0.7's image-space detector)

Not a numbered ROADMAP phase — closing out the image-embedding gap that v0.4 D4 explicitly deferred and v0.7's KNOWN_ISSUES flagged forward. v0.4's plan (D2) already settled the architecture: SigLIP2 vision tower via the `ort` crate (ONNX Runtime), in-process, no subprocess.

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Deviation from D2's work-breakdown: HF download instead of a local export script** | 🟡 Deviation (user-confirmed) | The v0.4 plan's §5.1 named a one-time local Python export script (`scripts/export_siglip2_onnx.py`, needing transformers+optimum) as the ONNX source. Used `onnx-community/siglip2-base-patch16-256-ONNX`'s pre-exported `vision_model_fp16.onnx` instead — same Settings-screen download-button UX as the other three slots, zero Python needed. Trusts a third-party export rather than one you produce yourself; the architecture (D2: `ort`, in-process, 768d) is unchanged. |
| **Entire slot is GPU/model/runtime-unverified** | 🔍 Open | `cargo check`/`cargo test`/`cargo build` all compile clean, and the `ort-sys` build script successfully fetched the onnxruntime + DirectML dylibs during `cargo check` (network access worked in the sandbox this was built in) — but nothing has actually *run*: no GPU here, no way to download the ~186MB model file, no way to embed a real image. First real run is the test. |
| **Output tensor name is a guess** | 🔍 Open | `ImageEmbedder::pooled_output_index` looks for an output named `pooler_output` (SigLIP's pooled embedding) and falls back to the model's *last* output if not found — a defensive guess, not a confirmed fact about this specific ONNX export's graph. If embeddings come out wrong/nonsensical, the fix is one line: print `session.outputs()` names (already have the call site) and correct the match. |
| **Bicubic resample approximated** | 🟡 Watch | `preprocessor_config.json` specifies PIL resample=2 (bicubic); the `image` crate has no exact bicubic filter, used `FilterType::CatmullRom` (the closest bicubic-family filter available). Should be close enough for embedding purposes (small resample differences rarely flip a cosine-similarity threshold) but wasn't validated against the reference preprocessor numerically. |
| **CPU-fallback speed unknown** | 🟡 Watch | DirectML is registered and *should* pick up the RTX 4060 automatically (ort's documented fallback-to-CPU-on-failure behavior); if it doesn't for some reason, a 768d ViT-B/16 forward pass on CPU is "probably fine" at personal-Vault batch sizes but genuinely untimed here. |
| **`embed_image` job vs. the `embed_text` phase's error handling differ slightly** | 🟡 Design note | `drain_embed_image` treats "attachment not written yet" as a job failure (retried next drain, capped by `MAX_ATTEMPTS`) rather than silently marking done — intentional, since unlike text content, an image Object's *only* content is its attachment; skipping it would mean it never gets embedded. |

## v0.8 — Filing System (Folder/Tag view)

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Entire phase GUI-unverified** | 🔍 Open | Compile-clean only (`cargo check`, `tsc` both green) — the Folder tree, Tag browser, drag-to-move, and all three maintenance dialogs (rename/merge/delete) have never been clicked through. Needs a manual pass: create a few boxes + tags on the Canvas, then confirm the tree/tag browser agree, drag/move round-trips, and merge/delete behave per the plan's §8 verification script. |
| **`place_object_in_box` added, not in the original plan's command list** | 🟡 Deviation (scoped) | The plan's §8 item 3 requires a Folder-view move to visually land inside the target box on the next Canvas visit, but D2 pins `assign_to_collection` as the *only* membership write path and it deliberately never touches position (Board's own drag calls `update_object_position` separately, driven by the mouse). Added a small sibling command that grid-packs the Object into the target box's bounds, called right after `assign_to_collection` from the Folder-view move action — same two-call shape as the Board drag path, membership write path unchanged. Does **not** implement the plan's flagged `place_in_box()` extraction/reuse with Sync's `materialize()` (risk item, marked optional) — Sync's placement code is untouched. |
| **Row tag chips required a new `ObjectWithTags` wrapper (N+1 query)** | 🟡 Design note | `list_collection_members`/`list_tag_members` fetch each row's tags with one extra query per Object rather than a single joined query — same "fine at this scale, no dedicated index infra yet" tradeoff already accepted for client-side title search (v0.6) and Insights previews (v0.7). Revisit if a large Vault makes folder-open feel slow. |
| **Drag-and-drop uses native HTML5 DnD, not Board.tsx's pointer-tracking scheme** | ⚪ Deliberate, not a bug | Board's custom drag exists because cards/boxes are freely positioned in canvas space; Folder rows are a plain list with fixed drop targets (tree rows), so `draggable`/`onDragOver`/`onDrop` is the right-sized tool. Right-click → "Move to…" covers the same action without a drag gesture. |
| **`list_collection_members`'s `type_filter` param (named in the plan's §5.1 command shape) not implemented** | ⚪ Deferred, unused | No UI in this phase calls for a type filter (not in §5.2/5.3's work breakdown); adding a dead parameter/control wasn't worth it. Add if v0.9's Search filter engine (which the plan's §7 flags as reusing this query shape) ends up wanting it. |
| **Tag delete doesn't pin objects it untags** | ⚪ Deliberate, flagged in the plan itself | Matches plan §5.3/§7: vocabulary-wide operations (rename/merge/delete of a tag) are not per-object classification edits, so D6's pinning rule doesn't apply. Revisit if Sync re-tagging something the user just vault-wide-untagged ever surprises in use. |
| **Collection box resize still missing** | ⚪ Still open, no version scoped | Carried from v0.3's flag — v0.8's Collection-maintenance scope was explicitly rename/merge/delete only (§3), never resize. Create + move + rename + merge + delete are all wired now; resize remains a Board.tsx gap with no assigned version. |

## v0.8.5 — Trash

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Entire phase GUI-unverified** | 🔍 Open | Compile-clean only (`cargo check`, `tsc` both green) — soft delete, the Trash view, restore, "Delete now", and the purge job (including the orphan sweep) have never been driven against a real Vault. Needs the plan's §8 script, especially item 4 (manually backdate `deleted_at` 16 days, relaunch, confirm the purge actually runs and a tombstone lands). |
| **§5.5 exclusion audit — grep-audit recorded here per the plan's instruction** | ✅ Audited | Every browse/list surface already carried `deleted_at IS NULL` from v0.1's discipline (objects/canvas/relationships) or v0.8's own additions (Folder/Tag views) — confirmed by reading each query, no gaps found there. Two real gaps found and fixed: (1) `insights::actions::merge_objects` hard-deleted the merge loser — now soft-deletes it (D8). (2) `WikilinkChip.tsx` resolved a trashed target via `get_object` (which deliberately doesn't filter `deleted_at` — see below) and rendered it as fully alive/clickable — now checks `object.deletedAt` and renders struck-through + "(in Trash)", same treatment as a truly-gone target but distinguishable. |
| **`get_object`/`fetch_one` deliberately does not filter `deleted_at`** | ⚪ Deliberate, not a gap | It's a by-id fetch, not a browse surface — the Trash view's preview, restore flow, and the wikilink-chip fix above all need to successfully fetch a trashed Object's current state. Every *list* query still filters; only single-object lookup by known id doesn't. |
| **Restore-time "Collection died while trashed" check (a risk item in the plan) was not implemented** | ⚪ Deliberate, verified unnecessary | The plan flagged needing a check in `restore_object` for a dead `primary_collection_id`. Traced it instead: v0.8's `delete_collection`/`merge_collections` clear `primary_collection_id` **unconditionally** (not filtered by `deleted_at`) for every Object referencing that Collection before dropping the row, and `PRAGMA foreign_keys = ON` (db/mod.rs) would refuse the `DELETE FROM collections` otherwise. A trashed Object can structurally never end up pointing at a dead Collection — added no code, just a comment explaining why in `trash.rs`. |
| **Insights' `tag_usage_count` doesn't filter trashed objects** | 🟡 Minor, pre-existing, not fixed | `insights/scan.rs`'s tag-duplicate detector counts `object_tags` rows regardless of whether the linked Object is trashed (unlike v0.8's Tag browser, which does filter) — a tag-duplicate Insight's displayed "N uses" and its default-merge-survivor tie-break can include trashed Objects' tags, drifting slightly from the live Tag view count. Cosmetic only (doesn't surface a trashed Object anywhere, doesn't block anything); not part of this plan's explicit scope. Fix alongside if the Tag browser's counting logic ever gets centralized. |
| **Mobile tombstone pull** | ⚪ Deferred by plan | Explicitly out of scope (§3) — no mobile app or sync API exist before v0.10/v0.11. This phase delivers exactly what the plan asked for: `deleted_at` bumping `modified_at` (verified — `delete_object`/`merge_objects`/`restore_object` all set both in one statement) and `object_tombstones` rows with `purged_at` written at purge time. Re-verify end-to-end once v0.11 exists. |
| **Tombstone garbage collection** | ⚪ Explicitly out of scope (ADR-0014) | Not built, matches the plan. |

## v0.9 — Search & Timeline

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Architecture revised mid-plan** (grilled 2026-07-10) | ✅ Resolved, documented | The written plan's D7/D8 (Excalidraw-parameterized results canvas; a `saved_search` Canvas kind + `query_json`) were both stale/wrong before a line of code was written — see CONTEXT.md ("Search Results Canvas"/"File as Collection"/"Search History"), ADR-0006's "Revision (v0.9 planning)", and the plan doc's own D7/D8/D9/D10/D11. Net effect: simpler than originally scoped — no new canvas persistence, "saving" reuses v0.8's `assign_to_collection`/`place_object_in_box` verbatim. |
| **Entire phase GUI-unverified, but not compile-clean-only this time** | 🔍 Partially open | The two highest-risk pieces of new SQL/logic — FTS5 external-content triggers (the plan's own §7 risk item: "the classic pitfall, update = delete+insert against stored values") and RRF fusion/query sanitization — are covered by real `cargo test` runs (`db::tests::fts_triggers_track_insert_update_delete`, `search::tests::*`), not just `cargo check`. Still fully unverified: the actual UI (popup, board drag, File-as-Collection, Timeline buckets), the llama-server query-embedding round trip, and real corpus search quality. |
| **`QUERY_PREFIX` is an unverified guess, same caveat as `DOC_PREFIX`** | 🔍 Open | `"task: search result \| query: "` — grounded in EmbeddingGemma's documented instruction-style prefix convention (matches `DOC_PREFIX`'s own format closely) but not confirmed against the model card. Wrong prefix silently degrades semantic search relevance without erroring. Verify alongside `DOC_PREFIX` when real hardware/model testing happens (carried from v0.4 KNOWN_ISSUES). |
| **Search board has no pan/zoom camera** (deviation from Board.tsx) | ⚪ Deliberate, not a bug | The results board is a bounded, scrollable ranked grid (≤50 cards, drag-to-reposition within it), not an open-ended canvas — Board.tsx's pointer-camera-transform machinery wasn't needed and wasn't built. Simpler, matches the "dashed-border ranked grid" description in D7/D9 without extra code. |
| **Timeline "infinite scroll" is a manual Load More button** | 🟡 Simplification | D5 says "infinite scroll"; shipped as cursor-paginated pages behind a button rather than viewport-intersection-triggered loading. Same end result (more items load), less code. Revisit if it feels wrong in use. |
| **RRF candidate pool fixed at 100 per system** (§7 risk item, already flagged in the plan) | 🟡 Tuning knob, not a bug | A narrow FilterSpec over a broad query can post-filter the top-100 pool down to fewer results than actually exist in the Vault, since filtering happens after fusing (D4). Acceptable at personal-Vault scale (same tolerance already accepted for v0.7's brute-force Insights scan); bump `POOL_SIZE` in `search/mod.rs` if real use under-returns. |
| **Spotlight popup's click on a non-Note/Drawing result jumps to the Search screen keyed by that object's own title, rather than opening an inline preview** | 🟡 Pragmatic simplification | `App.tsx` has no global Inspector instance (each screen owns its own, self-contained pattern since v0.3/v0.6). Building one just for the popup felt like scope creep for a rare path (Notes and Drawings — the two directly-editable types — already open directly). The title-keyed re-search reliably resurfaces the exact object as the top hit, one extra click to its Inspector. Revisit if this feels janky in use. |
| **`quick_search` (the live dropdown) ignores FilterSpec entirely** | ⚪ Deliberate | D10: the dropdown is a fast, unfiltered "did you mean this" jump-to, not a scoped search — filters only apply once you commit to the full board (`run_search`). |

## v0.10 — Desktop backend/infra

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **`core::` module rename not done literally** | ⚪ Deliberate deviation (documented in the plan) | D11/§5.1 said "move logic into `core::objects`, `core::collections`, etc." Most of that already existed (`fetch_one`/`insert_object`/`row_to_object` etc. were already free functions separate from the `#[tauri::command]` wrappers). Extracted the remaining inline command bodies (`patch_object_core`, `list_since_core`, `upsert_object_core`, `list_collections_core`, `list_pending_core`, `approve_core`, `dismiss_core`, `list_tombstones_core`, attachment core fns, `pending_count_core`) as sibling `pub(crate) fn`s in their existing modules instead, called by both the Tauri command and the HTTP handler. Same requirement met (zero duplicated business logic), smaller diff. |
| **PATCH /objects/:id's field surface is narrower than a literal `Partial<TesseractObject>`** | ⚪ Deliberate scoping | Supports `title`/`content`/`listPinned`/`pinned`/`deleted` (the ADR-0002/ADR-0014 field-update tricks) — not `primaryCollectionId`/`canvasId`/`canvasX`/`canvasY`, since Canvas placement is a desktop-only concept through v0.11's scope (mobile has no canvas). Revisit if a later phase needs the phone to write those fields. |
| **Attachment upload (`PUT /attachments/:id`) buffers the whole body rather than streaming to disk** | 🟡 Simplification, flagged in the plan | Capped by `DefaultBodyLimit` (~200MB) so memory use is bounded; download (`GET /attachments/:id`) *is* genuinely streamed via `tokio_util::io::ReaderStream`, which matters more for the "mobile downloads lazily, on view" case the plan's §7 risk item calls out. Revisit upload if real usage ever pushes near the cap. |
| **Redacting `apiToken` from `config.json` inside a backup snapshot** | ⚪ Addition beyond the plan's literal D9 wording | The plan didn't say to scrub the token from the backed-up config, but a stale token sitting in an old, possibly-longer-lived backup folder shouldn't stay valid indefinitely after a Re-pair. `RESTORE.md` in each snapshot notes that a restore needs a fresh Re-pair. |
| **Entire phase is hardware/GUI-unverified** | 🔍 Open, same caveat as every prior AI/GPU-dependent phase | `cargo check`/`cargo test`/`cargo clippy`, `tsc`, and `vite build` are all green, and `scripts/api-smoke.ps1` exercises the full localhost API surface (health/auth, `/objects` pull+push+patch+LWW-409, soft-delete-then-pull, `/collections`, `/insights`, `/sync/run`). **Not** verified here: the actual Windows Firewall prompt on first bind, real Tailscale/LAN reachability from a second device, `dns-sd`/mDNS discovery from another machine, and a real `PUT`/`GET /attachments/:id` round trip with a binary file. Needs your machine + a second device, per `docs/plans/v0.10-desktop-backend.md` §8 items 2, 6, 8. |
| **`tailscale ip -4` / interface-scan fallback (D4) unverified against a real Tailscale install** | 🔍 Open | `server::detect_tailscale_addr`/`detect_lan_addr` compile and the CGNAT-range/private-range filtering logic is straightforward, but neither has run against an actual `tailscale.exe` or a real NIC list yet. |
| **mDNS advertisement (D5) unverified** | 🔍 Open | `pairing::start_mdns` registers `_tesseract._tcp.local` via `mdns-sd` and is wired into the server lifecycle, but no `dns-sd -B`/equivalent browse has confirmed it's actually visible on the LAN. |
| **axum handlers/auth middleware (`server::handlers`) have no unit tests** | ⚪ Deliberate scoping | They're 1-2 line wrappers over the same `_core` fns the desktop IPC commands call (already unit-tested), plus a live `AppHandle`/network bind they can't get in a `#[cfg(test)]` context. `scripts/api-smoke.ps1` covers this surface end-to-end instead. Same reasoning for `jobs::drain_*`/`sync::run_sync`'s async model-subprocess paths — tested indirectly via the pure helpers they call (`dbscan`, `embed_input_for`, prompt schemas, ...), never through the drain loop itself, so the whole suite runs with zero AI models installed. |
| **API contract gap found while building v0.11: no `/tags` or `/relationships` endpoints** | ✅ Fixed (v0.11 D11 amendment) | v0.10's original contract (`IMPLEMENTATION_PLAN.md`) never included tags or relationships — desktop's own UI has had both since v0.6/v0.8 via Tauri IPC, but the phone only talks over HTTP, and that surface had no door to either. Closed by adding `GET /tags`, `GET/POST /objects/:id/tags`, `DELETE /objects/:id/tags/:tag_id`, `GET /objects/:id/relationships` (read-only) — thin handlers over the same `tags_for_object`/`add_tag_core`/`remove_tag_core`/`list_relationships_core` functions the desktop UI already used, same D11 "zero duplicated logic" pattern as every other v0.10 handler. User-confirmed before building (see the v0.11 session's clarifying question). |

## v0.11 — Mobile: Capture Stream & core views

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Mobile unit tests added retroactively, after CLAUDE.md said not to** | ✅ Done, user-directed override | `CLAUDE.md`'s Testing section explicitly said v0.11 was manual-verification-only "by design, not a gap" — the user asked for it anyway (backfill TDD pass, `/tdd`), flagged before doing it. Added `jest`/`jest-expo` to `apps/mobile` (none existed) and tested the pure-logic seams (`flattenTiptap`, `wrapPlainText`, `unsupportedContentReasons`, `bucketTimeline`, `uuidv7`'s byte layout) — 24 tests, phase-tagged `v0_11 ...` to match the existing convention. Deliberately did **not** unit-test the DB layer/API client/sync engine (native-bound: `op-sqlite` JSI, `expo-secure-store`, `fetch`, `react-native-zeroconf` — heavy mocking for shallow payoff); those stay covered by `docs/records/mobile_test.md`'s manual checklist only. `scripts/run-tests.ts` (the `bun run test` entry point) extended to also run+parse `apps/mobile`'s `jest --json` output alongside the existing cargo/bun suites. |
| **Jest setup itself needed three non-obvious fixes** | ✅ Fixed, documented in `CLAUDE.md` § Testing for next time | (1) `@react-native/jest-preset`'s default `transformIgnorePatterns` regex assumes npm/yarn's nested `node_modules/@scope/pkg/` layout — bun's flattened `.bun/@scope+pkg@version+hash/node_modules/@scope/pkg/` layout trips the regex on the bun-internal segment before it reaches the real package, so every RN/Expo ESM dependency failed to transform ("Cannot use import statement outside a module"). Fixed with `transformIgnorePatterns: []`. (2) `babel-jest` needs an explicit `babel.config.js` even though Metro doesn't (Metro applies `babel-preset-expo` internally; Jest's transform doesn't auto-detect it) — `apps/mobile` never had one, since nothing needed it until now. (3) `@types/jest` was correctly installed (confirmed via its `node_modules/@types/jest` symlink) but TS's automatic `@types` discovery didn't pick it up regardless — needed an explicit `"types": ["jest"]` in `tsconfig.json`. |
| **`D8` retry-jump bug, caught before shipping** | ✅ Fixed | The first pass of `upsert_object_core`'s `ON CONFLICT` clause blindly overwrote `canvas_id`/`canvas_x`/`canvas_y` with the incoming (always-`NULL`-from-mobile) values on every push — meaning a retried identical `POST` would un-place an already-Inbox-gridded object and `ensure_inbox` would re-grid it into a **different** slot, making the card visibly jump on a network retry. Fixed with `COALESCE(excluded.canvas_id, objects.canvas_id)` (and same for x/y) so a retry preserves whatever placement the first successful push already got. Covered by `v0_11_upsert_retry_preserves_canvas_placement` (`commands/objects.rs`). |
| **Mobile's local `PRAGMA foreign_keys` was never turned on, caught before shipping** | ✅ Fixed | SQLite defaults this OFF per-connection (matches desktop's own `db/mod.rs` comment on the same pragma) — without it, every `ON DELETE CASCADE` in the mobile schema (attachments/object_tags → objects) would silently not fire, leaking orphaned rows on every hard delete/tombstone application. Set once in `apps/mobile/src/db/index.ts`'s `getDb()`, right after `open()`. |
| **Tag *membership* is not bulk-synced — Tag view in Browse is vocabulary-only** | ✅ Fixed (v0.15 Part A2) | Even with `GET /tags` (vocabulary) and `GET /objects/:id/tags` (one object's tags) added, there was still no endpoint that said "which objects have tag X" in bulk — the v0.10 contract had no `object_tags` pull, so a desktop-tagged note arrived tagless on the phone. Closed by folding `tags: Tag[]` (plus `extTask`/`extContact`) directly into `GET /objects`'s `ObjectsPage` payload (`list_since_core`'s batched post-processing pass, not N+1) — the "fold tag ids into `ObjectsPage`" option this row already named. Mobile's `upsertFromServer` reconciles `object_tags` per pulled object. Browse's Tag view still isn't its own separate tap-through-to-members screen, but the underlying data gap (tags never reaching local storage at all) is closed. |
| **tentap parity resolved coarser than the plan's per-node-placeholder idea (D2/§5.6)** | ⚪ Deliberate, documented before building | Checked `@10play/tentap-editor@0.7.4`'s bundled bridges directly in `node_modules` — no Table bridge, no way to register Tesseract's custom `wikilink` node type (v0.6). Rather than splice individual unsupported nodes in place (real risk of mangling a document if tentap's unknown-node handling errors/drops on a real device this environment can't test against), a note containing *any* unsupported node type opens **fully read-only** with a banner naming what's missing (`src/lib/tiptap-mobile-compat.ts`), instead of allowing partial edits. Guarantees "never silently dropped, never corrupted" at the cost of edit granularity — revisit with per-node splicing once device-verified. **Update (v0.1.0): tentap upgraded 0.7.4 → 1.0.1 for RN 0.85 — see the v0.1.0 release section below; bridge set not re-audited against 1.0.1.** |
| **`draft.ts`/`pipeline.ts` dropped from the Diktafone fork, not ported** | ⚪ Deliberate — real v0.12 work, not a mechanical copy | Both import `convex` directly (`@/lib/convexClient`, `../../convex/_generated/api`) for writing Diktafone's memo-processing results. Since v0.12's transcription/molding pipeline writes to local SQLite instead, porting these now would mean rewriting them anyway — kept out of the fork entirely rather than carrying dead Convex-coupled code. `embeddings.ts`/`modelManager.ts`/`extraction.ts`/`transcription.ts`/`types.ts` (no Convex coupling, checked via grep) were kept, dormant, per the plan's explicit "present but dormant" scope. |
| **NativeWind (Tailwind-for-RN) kept from the fork, not replaced with plain `StyleSheet`** | ⚪ Deliberate | Already fully wired in Diktafone (`src/tw/` custom `react-native-css` wrapper components, OKLCH design tokens in `global.css`, `metro.config.js`/`postcss.config.mjs`) — ripping it out was pure risk for no functional benefit, despite desktop's own convention being plain inline styles. |
| **`android/` regenerated fresh via `expo prebuild`, not copied from Diktafone's committed native project** | ✅ Verified this works | New package identity (`com.v3sper.tesseract` vs `com.anonymous.diktafone`) would make a copied `android/` stale immediately. `llama.rn`/`@siteed/audio-studio`/`expo-camera` are config-plugin-based in modern Expo — confirmed a clean `expo prebuild --platform android` links all of them (mic/camera permissions present in the generated manifest, correct `applicationId`/`namespace` in `build.gradle`) without needing any hand-ported native edits from Diktafone's own `android/`. |
| **`react-native-zeroconf` has no TypeScript types** | ⚪ Documented, not a gap | Checked `node_modules` directly — no `.d.ts`, no `"types"` field in its `package.json`. Wrote a minimal ambient declaration (`src/types/react-native-zeroconf.d.ts`) covering only what D5's rediscovery flow uses, shape confirmed against the package's own README (`.on('resolved', ...)`, `.scan(type, protocol, domain)`, `service.{name,addresses,port,txt}`). |
| **Hand-rolled UUIDv7 (`src/lib/uuid.ts`)** | ⚪ Necessary — no dependency provides it | `expo-crypto`'s `randomUUID()` is v4 only (checked its type declarations), and IMPLEMENTATION_PLAN.md requires UUIDv7 (sortable-by-creation-time) for every Object id. Built from `expo-crypto`'s `getRandomBytes` per RFC 9562 §5.2 (48-bit big-endian unix-ms timestamp + version/variant bits + random fill) — not device-tested for actual randomness/monotonicity quality, just structurally correct. |
| **`src/tw/index.tsx`'s pre-existing TS2590/TS2339 errors, confirmed not a regression** | ⚪ Inherited from Diktafone, suppressed with documented `@ts-expect-error` | Ran Diktafone's own `bun run typecheck` directly — identical 4 errors in the identical file, so this predates the fork and isn't something introduced here. Suppressed (with a comment citing this finding) rather than left red, since this repo's own `bun run typecheck` is meant to be a real gate. |
| **Entire phase is hardware/GUI-unverified — no Android device or emulator attached in this environment** | 🔍 Open, same caveat as every AI/GPU-dependent desktop phase | `adb devices` returns empty here (SDK is installed, no device connected). Verified from this environment: `bun install` resolves cleanly, root `bun run typecheck` is green (desktop + mobile), `bunx expo prebuild --platform android` succeeds twice (once at initial scaffold, once again after all deps landed) with correct package identity and native plugin linking, desktop's `cargo test --lib` is green (76 tests, +2 for the D8 fix). **Not** verified: the app actually launching on a device, QR pairing against a real desktop instance, the sync engine's push/pull/tombstone/attachment-download cycle against live data, tentap's actual WebView behavior (both the happy path and the unsupported-content read-only fallback), voice recording via `@siteed/audio-studio`, and `react-native-zeroconf`'s rediscovery on real Android network-permission/doze behavior. See `docs/records/mobile_test.md` for the full manual checklist. |

## v0.12 — Voice Memo pipeline end-to-end

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Plan's "0003_pipeline.sql" filename doesn't match mobile's actual migration convention** | ✅ Deviation, deliberate | The v0.12 plan (written before v0.11's `.ts`-array convention was itself finalized) named a `.sql` file. v0.11 D3 already settled migrations as TS arrays in `apps/mobile/src/db/migrations.ts` (Metro can't bundle arbitrary file assets; naive `;`-splitting breaks `CREATE TRIGGER ... BEGIN...END` bodies) — followed that, not the plan's literal filename. Added as `MIGRATION_3` (`pending_pipeline`, `wav_path`, `draft_tags` columns + a partial index), registered as `[3, MIGRATION_3]`. |
| **Plan §5.3 assumed PATCH/POST "already carr[y] the fields... verify serialization only"** | ✅ Found false, fixed | Checked `apps/desktop/src-tauri/src/models.rs`: neither `IncomingObject` (`POST /objects`) nor `ObjectPatch` (`PATCH /objects/:id`) had `ai_title`/`ai_summary`/`ai_enriched_by` at all — a mobile push of a drafted voice memo would have silently dropped them. Added the three fields (plus `draft_tags: Option<Vec<String>>`) to `IncomingObject` only (mobile always pushes new/updated Capture Stream rows via the upsert path, never PATCH — that's Notes-tab-only, v0.11 D11); threaded through `upsert_object_core`. |
| **How do mobile's draft tags cross the wire? Not addressed by the plan at all** | ✅ Resolved (real design decision, not in the plan) | The only existing tag-write endpoint (`POST /objects/:id/tags`) explicitly pins the object (ADR-0002) — using it for molding-time draft tags would wrongly pin every voice memo before Sync's tag pass ever got a chance to replace them (breaking D5 entirely). Instead, `draftTags: string[]` rides the same `POST /objects` upsert payload as the other draft fields; desktop applies them via `upsert_object_core`'s own non-pinning find-or-create (mirrors `sync/mod.rs`'s existing additive tag-insert style, `normalize_tag` made `pub(crate)` for reuse), gated on the row's *current* `ai_enriched_by` so a stale retry can never re-apply onto an already-desktop-refined object. |
| **Mobile's local `tags`/`object_tags` tables are wholesale-replaced every sync (v0.11 D11) — would have silently deleted draft tags** | ✅ Found and avoided before writing any code; underlying wholesale-replace mechanism itself removed in v0.15 | `replaceTags` (api/sync.ts step 4) did `DELETE FROM tags` + reinsert from `GET /tags` every cycle; `object_tags.tag_id REFERENCES tags(id) ON DELETE CASCADE` meant that wipe would cascade-delete any locally-inserted `object_tags` row — including ones from *this same* `runSync()` call, right after push. Since nothing wrote to local `object_tags` before v0.12 (confirmed: Tag view is vocabulary-only, v0.11 D11), this was latent, never triggered. Resolved at the time by **not** writing draft tags into local `object_tags` at all — they live in a denormalized `draft_tags` TEXT (JSON array) column directly on `objects` (same bolt-on pattern as `ai_title`/`needs_push`). **v0.15 Part A** later rewrote `replaceTags` itself to upsert + targeted-stale-delete (no more wholesale `DELETE FROM tags`), and **Part A2** now does write pulled tags into local `object_tags` per object (`upsertFromServer`) — the cascade this row warned about can no longer happen by construction (a stale tag delete only removes ids the server itself dropped, and Part A's reorder runs vocabulary sync before any object pull in the same cycle). `draft_tags` stays a separate column regardless — it's the phone's own ungrounded draft with its own replace-on-next-Sync lifecycle (D5), not a candidate for folding into the pulled-tags mirror. |
| **`upsertFromServer`'s INSERT had a genuine pre-existing off-by-one (column list vs. VALUES placeholders)** | ✅ Found and fixed | Interpolating `${OBJECT_COLS}` into the INSERT's column list gave 19 column names against 18 filled value-slots (17 bound `?` + one literal `0` for `needs_push`) — would have thrown a parameter-count error on the very first real sync pull. Never caught because v0.11 has no attached Android device (KNOWN_ISSUES §v0.11's standing caveat) to ever execute a pull. Forced to touch this function anyway (v0.12's two new local-only columns must **never** be written by a server pull — see the row above), so rewrote it with an explicit, verified 1:1 column/placeholder list instead of interpolating `OBJECT_COLS`. |
| **D8's "model missing" vs. "transient failure" are two different bubble states — resolved with a per-run skip set, not a stage-string flag** | ⚪ Deliberate | `pipeline.ts`'s queue checks `isModelDownloaded` before attempting a stage; if absent, the row is skipped for *this run* (tracked in a local `Set`, not persisted) rather than burning one of D8's 3 auto-retries — the bubble derives "Tap to set up transcription" independently via `useModels()`, not from the stage string. A transient failure (bad WAV, OOM, model load hiccup) still gets the real 3-strikes-then-`:failed` treatment via `nextStageOnFailure`. |
| **`llama.rn`'s JSON-schema/grammar constraint (plan §7 risk item)** | ✅ Resolved same as extraction.ts | Not re-verified independently — reused `extraction.ts`'s already-established finding (`response_format`/grammar both threw a native `std::exception` with this exact GGUF+binding combination) rather than re-discovering it. `molding.ts` uses the same manual ChatML prompt + defensive JSON parse; the parser is isolated in `moldParse.ts` (no native imports) specifically so the plan's own "isolate in one function so upgrading the binding later deletes the hack" is literally true, and so it's unit-testable without mocking llama.rn. |
| **Settings screen is a plain pushed route (`app/settings.tsx`), not a 6th tab** | ⚪ Deliberate, scoped down from plan §5.1's implied path | The plan named `app/settings/models.tsx`; the actual router already has a non-tab full-screen precedent (`app/pairing.tsx`), and Settings isn't a daily-use surface — reached via the voice-memo bubble's "Tap to set up transcription" (D8) or `router.push('/settings')` directly. No entry point was added to the tab bar itself; revisit if that turns out to be needed. |
| **`useModels()`'s `install()` gained an `allowCellular` param + Wi-Fi check (D2)** | 🔍 Open, hardware-unverified | Uses `expo-network`'s `getNetworkStateAsync()` — added as a new dependency (`bunx expo install expo-network`, SDK-56-aligned version) this phase. Never exercised against a real device/network transition. |
| **Qwen3-1.7B is Q8_0 (~1.83GB), not the plan's D1 estimate of Q4_K_M (~1.1GB)** | ⚪ Pre-existing deviation, never documented until now | `apps/mobile/src/ai/modelManager.ts::MODELS.qwen3` was built dormant during v0.11's scaffold, before this plan's D1 was written — its own comment explains Qwen's official HF repo only ships Q8_0, with a third-party Q4_K_M (`unsloth/Qwen3-1.7B-GGUF`) commented out as a documented, not-yet-registered swap. Caught while auditing `docs/ops/models.md` for accuracy in this session, not a new decision made now — recorded here and in `docs/ops/models.md` so the size/quant mismatch isn't a surprise later. |
| **EAS cloud build (github flow) failed at `export:embed`: `Unable to resolve module buffer`** | ✅ Found and fixed (first real EAS build) | `whisper.rn`→`safe-buffer`→`require('buffer')`; the `buffer` polyfill was installed nowhere and RN/Metro has no builtin, so native bundling died. Never hit locally — only `export:embed`/native bundling walks the `transcription.ts`→`whisper.rn` path. Fixed by adding `buffer@^6.0.3` to mobile deps **and** pinning it in `metro.config.js` (`resolver.extraNodeModules.buffer = require.resolve("buffer/")`) so it resolves deterministically under bun's isolated `.bun` store (a deeply-nested `safe-buffer` can't walk up to a hoisted `buffer`). Same run also: added `expo-asset` (missing `expo-audio` peer, "crash outside Expo Go"), pinned `react-native-reanimated` 4.3.2→4.3.1 (SDK-56 exact), and gitignored `apps/mobile/.expo/`. Deliberately **not** actioned from `expo doctor`: the duplicate-native-module warnings (bun `.bun`-symlink-store artifact, not corruption — same layout gotcha as the Jest note in CLAUDE.md; only real dup is web-only `react-dom@18` via tentap), and the CNG/app.config warning (committed `android/` is the intended signing workflow, ADR-0015 — not a Prebuild project). Residual harmless log line: `whisper.rn ... not listed in "exports"` (falls back to the `react-native` source field). |
| **Entire phase is hardware/GUI-unverified — no Android device or emulator attached in this environment** | 🔍 Open, same standing caveat as v0.11 and every AI/GPU-dependent desktop phase | `bun run typecheck` and the new Rust/TS unit tests (5 Rust: upsert guard, draft-tag apply, enqueue-enrichment rerun/skip, `normalize_tag`; TS: `pipelineStage`, `moldParse` pure-logic seams) are green. **Not** verified: recording → transcribe → mold on a real phone, `@siteed/audio-studio`'s dual WAV+M4A output actually producing a Whisper-compatible file, `whisper.rn`/`llama.rn` load/release timing and RAM behavior back-to-back, the Settings download flow (progress/resume/Wi-Fi-gate/delete), the full bubble lifecycle end-to-end, and the desktop-side re-enrichment/tag-replacement round trip against a live mobile push. See `docs/plans/v0.12-voice-memo-pipeline.md` §8 for the verification script to run once a device is attached. |

## UI overhaul (post-v0.12) — theme tokens, dark/light/system, shadcn/Tailwind, Geist, lucide

Not a numbered ROADMAP phase (same interstitial pattern as v0.7.5). Full desktop visual overhaul: first-ever theme layer (CSS custom properties, `.dark` class on `<html>`, shadcn variable scheme), t3-code × Obsidian blend aesthetic, Dark/Light/System toggle in Settings (config.json `theme` field is source of truth, localStorage mirror kills the boot flash), bundled Geist Sans/Mono (local woff2, no CDN), lucide-react icons replacing every emoji glyph (single `TypeIcon` map replaced 6 duplicated per-screen GLYPH maps), and shadcn/ui + Tailwind v4 for interactive primitives (Dialog, ContextMenu, DropdownMenu, Command palette for Ctrl+K, Sonner toasts replacing all 5 hand-rolled toast systems, Tabs, Switch, ToggleGroup).

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **Tailwind adoption is deliberately partial** | ⚪ Scoped decision, documented | **Permanently out of scope, and this list is exhaustive** (`docs/plans/tailwind-consolidation-desktop.md` § Category D): `styles/tokens.css` + `index.html`'s boot block (generated by `bun run tokens`, ADR-0017 — hand edits fail `tokens:check`), `styles/global.css` (*is* the Tailwind entry + Geist `@font-face`), `editor.css` (targets ProseMirror-generated DOM — there is no JSX element to class), `components/object-card.css`, `components/canvas-card.css`, `components/canvas-surface.css`, `board.css` (canvas geometry is positioned inline from JS, and box size is owned by `ensure_box_fits`/`compact_box` in `commands/canvas.rs`), `components/ui/*` (vendored shadcn — a future `shadcn add` overwrites it), and — **added 2026-07-31** — `folders.css` (v0.20 grew it 169 → 351 lines; four rules *draw* the cascading guide lines with `::before`/`::after`, two recolour a child from the row's selected state which would mean adding `group` wrappers to the JSX, and the drag/drop states are interleaved with the layout on the filing surface, where ADR-0020's two-mime rule makes a mis-edit a data bug). Don't "finish the migration" mechanically; the split is intentional. **Converted 2026-07-31 (Phases 1–4 of that plan, all GUI-unverified):** `settings-ui.tsx`, `Settings.tsx`, `Insights.tsx`, `KeyboardSection.tsx`, `StartupSection.tsx`, `BookmarkCard.tsx` + `bookmark-card.css`, `App.tsx`'s rail + `rail.css`, `AudioPlayer.tsx` + the layout half of `audio-player.css`. The three CSS files are **commented out, not deleted**, pending that GUI pass (`docs/records/user_test.md` § Phase 4) — delete them once it ticks. **`ctx-menu.css` is the only file still undecided** — assessed and recommended-convert (plan §6.1: 43 lines, and only *two* real consumers, since `Folders.tsx`'s import of it is stale — that screen uses Radix menus now), but deliberately not started until the Phase 1–4 GUI pass ticks. Still open per that plan's **Phase 7**: the app has twelve distinct font sizes across ~145 sites and no named type scale. |
| **Board's canvas right-click menu kept custom** | ⚪ Deliberate | Board.tsx's `.ctx-menu` is opened at pointer coordinates from custom canvas hit-testing — wrapping the whole pannable canvas in a Radix `ContextMenuTrigger` would fight that. Folders' menus (collection rows, content rows) did convert to Radix `ContextMenu`. `.ctx-menu` CSS stays (tokenized) for Board + Search's history dropdown. |
| **Excalidraw fetches fonts from a CDN at runtime** | ⚪ Carried forward (v0.3 flag) | Unchanged by this overhaul; `theme` prop now wired (`useResolvedTheme()`), but font vendoring is still open. |
| **Drawing thumbnails may be low-contrast in dark mode** | 🟡 Watch | Board thumbnails are transparent-background SVG exports (`exportBackground:false`) rendered on `--secondary`; dark ink on the dark card is legible-ish but untuned. Fix if it annoys: theme-aware `exportToSvg` re-render. |
| **Sonner toast position/styling vs old `.board-toast`** | 🔍 Needs GUI verification | All toasts route through one `<Toaster position="bottom-center">` in App.tsx; DrawingEditor renders outside that tree branch but Toaster is portal-based so it should still show — unverified. |
| **`ComandDialog` bypassed for SearchPopup** | ⚪ Deliberate | The vendored `CommandDialog` wrapper doesn't expose cmdk's `shouldFilter`; SearchPopup composes `Dialog` + `Command shouldFilter={false}` directly since results are DB-ranked (FTS) and must not be re-filtered client-side. Enter now selects the always-first "Search for …" item (same handoff to the full Search screen as before). |
| **Entire overhaul is GUI-unverified** | 🔍 Open | `bun run typecheck` + `bun run test` green; nothing clicked through. Both themes need a manual pass per `docs/records/user_test.md`'s "UI overhaul" section — especially: no white flash on cold start, System-follows-OS live switch, Excalidraw theme flip, wikilink chip + suggestion popup colors in dark, FilterBar dropdowns, Folders context menus + dialogs, Ctrl+K palette. |
| **`next-themes` removed from shadcn's sonner.tsx** | ⚪ Note for future `shadcn add` runs | The vendored `sonner.tsx` was edited to use `useResolvedTheme()` from `src/lib/theme.ts` instead of `next-themes` (not installed, Next-only). If a future `shadcn add sonner --overwrite` regenerates it, re-apply. |

## Cross-version resolution map (quick reference)

| Open item | Expected fix |
|---|---|
| ~~Box rename / delete (Collections)~~ | ✅ fixed (v0.8 — rename was already wired in v0.3; merge/delete now in the Folders screen) |
| Box **resize** (Collections) | **none — open, not scoped by any version's plan** |
| ~~Empty Sync-created boxes not cleaned up~~ | ✅ fixed (v0.8 D6 — Sync's last step sweeps empty `created_by='sync'` Collections) |
| Image embeddings / SigLIP2 (image↔image similarity) | ✅ built (v0.7.5) — GPU/model-unverified, same as every other AI slot until run on real hardware |
| Native OCR tier-1 (`Windows.Media.Ocr`) | v1.0 §5.4 — conditional on §5.2 perf data; VLM tier covers function meanwhile and may turn out sufficient |
| ~~Orphan attachment files on delete~~ | ✅ fixed (v0.8.5 — purge job removes files + full orphan sweep) |
| ~~Hard-delete data loss (no undo)~~ | ✅ fixed (v0.8.5 — soft delete + Trash view restore/purge-now) |
| ~~Merge-loser was a hard delete~~ | ✅ fixed (v0.8.5 D8 — merge-loser now trashes, restorable) |
| ~~Native drag-drop not firing~~ | ✅ fixed + verified (root cause: Windows UIPI blocks drag-drop into an elevated process — run dev unelevated) |
| ~~Drag-drop import leaves a "ghost" Object (title shows in Inbox/Folders, can't open; "Import failed" toast)~~ | ✅ fixed (`import_files_core` now wraps insert+copy in a transaction so a copy failure rolls back the Object instead of orphaning it; `persist_attachment*` + `open_vault` self-heal a missing `attachments/` dir — the likely copy-failure cause). Regression-tested; production repro not yet re-confirmed on device. **Diagnostics hardened (pending release):** release builds now ship Tauri's `devtools` feature (`Cargo.toml`) so a release-only recurrence isn't a black box with no console; the "Import failed" toast is now sticky + copyable (`duration: Infinity` + a Copy action) and `console.error`'d in `Board.tsx`, since the old 4s auto-dismiss threw away the OS error string before it could be read or reported. |
| ~~Notes-screen note not on Inbox until restart~~ | ✅ fixed (create passes inbox canvasId) |
| ~~Cross-screen cache staleness~~ | ✅ fixed (central invalidateObjectViews) |
| Editor-render + save + board GUI verification | **none — needs your manual confirmation** |
| Canvas connector arrows | **none — open question, not scheduled** (see v0.6 section) |
| Wikilink/Inspector/tag/relationship GUI verification | **none — needs your manual confirmation** (see `docs/records/user_test.md`'s v0.6 section) |
| Folder tree / Tag browser / drag-move / merge-delete GUI verification | **none — needs your manual confirmation** (see the v0.8 section above) |
| Trash view / restore / purge-now / purge-job GUI verification | **none — needs your manual confirmation** (see the v0.8.5 section above, especially §8 item 4's backdate-and-relaunch test) |
| Mobile tombstone pull (cross-device resurrection check) | v0.11 — desktop-side facts (modified_at bump, tombstone row) verified now; full round trip needs the mobile app |
| Search popup / board drag / File-as-Collection / Timeline GUI verification | **none — needs your manual confirmation** (see the v0.9 section above; FTS triggers + RRF fusion are unit-tested, everything UI-facing is not) |

## v0.1.0 (first distributable release) — Android release build & tentap 1.0.1

First time a full signed **release** build (`assembleRelease` / GitHub Actions `release.yml`) was ever run — every prior phase verified mobile via typecheck + jest + Metro only. Doing so surfaced three build-time blockers, in order hit:

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **`@10play/tentap-editor@0.7.4` Kotlin won't compile against RN 0.85.3** | ✅ Fixed — the real blocker | Expo 56 pins `react-native@0.85.3`; tentap 0.7.4 predates it. `TenTapViewManager.kt` calls `UIManagerModule.onBatchComplete()` (removed in RN 0.85) and its `newarch` spec imports codegen classes (`TenTapViewManagerDelegate`/`Interface`) that RN 0.85's codegen no longer emits from tentap's old spec — the four `set*` "overrides nothing" errors all cascade from that. **Not** patchable app-side (can't hand-write RN codegen output). Fixed by upgrading to **`@10play/tentap-editor@1.0.1`** (newest stable), which is new-arch-only and collapses the whole ViewManager to a single Fabric `TenTapPackage.kt` — no `onBatchComplete`, no stale delegate spec. Verified: module Kotlin compiles clean, mobile typecheck green, 39/39 jest pass, public API (`RichText`/`TenTapStartKit`/`useEditorBridge`) unchanged so no app-code edits. **Side benefit:** tentap 1.0.1 bundles tiptap **v3** (0.7.4 was v2), so mobile's editor now matches desktop's direct tiptap-v3 dep — the two apps are no longer split across tiptap majors for the shared Tiptap-JSON note format. **NOT verified:** tiptap-v3 editor runtime behavior on a real device (render/edit/wikilink read-only fallback) — needs a phone. |
| **Windows local `assembleRelease`: `ninja: manifest 'build.ninja' still dirty` (CMAKE_OBJECT_PATH_MAX)** | ⚠️ Windows-only, **not actually worked around**; absent on Linux CI | Repo root (`C:\Programming\SELF\01MonoRepos\tesseract`) + bun's `.bun/<pkg>@<ver>+<hash>/node_modules/...` layout pushes native object-file paths past CMake's 250-char limit (react-native-worklets/op-sqlite/screens/siteed-audio-studio/llama.rn `.cxx`). The documented `subst T: C:\Programming\SELF\01MonoRepos` + `cd T:\tesseract` workaround was **re-tested in v0.15.3's Android-signing verification and does not actually fix it**: Gradle/the JVM appears to resolve the `subst`'d drive back to its real underlying path before generating CMake's object paths — `ninja: manifest 'build.ninja' still dirty` recurs identically, still showing `C:\Programming\...` paths in the ninja invocation, even when built from `T:\tesseract`. GitHub Actions' `build-mobile` runs on `ubuntu-latest`, where this cannot occur at all; treat the `subst` line above as disproven rather than a real local escape hatch. **CI is no longer the only path, though — WSL2 works: see § "Local Android builds via WSL2" below.** |
| **Windows local Metro bundle: `global.css` lightningcss deserialize error** | ✅ **Gone as of 2026-09-23 — re-test before believing this row.** `bunx expo export --platform android` ran clean on Windows from a worktree with junctioned `node_modules`, producing a 7.6 MB Hermes bundle. **`react-native-css` is still exactly 3.0.7**, the version named below, so the fix is not there: the installed `lightningcss` is **1.30.1**, not the 1.32.0 this row blames. That inverts the practical conclusion — **local Metro works on this host**, so `expo start` and a debug build's hot reload are available without WSL, and only the *native* compile below still needs it. Original diagnosis, kept because the failure will recur if lightningcss moves again: | `react-native-css@3.0.7`→`lightningcss@1.32.0` throws `failed to deserialize; expected an object-like struct named Specifier, found ()` on the (valid Tailwind-v4) `src/global.css` — a lightningcss native-binary/JS mismatch under bun's `.bun` store on Windows. Confirmed Windows-specific: the EAS/Linux build (§v0.12) got past JS bundling fine. Not fixed locally (no need — Android releases build on Linux CI). Revisit only if a local Windows APK build is ever required. |
| **`release.yml` publish is gated on BOTH builds — a mobile failure blocks desktop too** | ⚪ By design, noted | `publish` is `needs: [build-desktop, build-mobile]`, so nothing publishes unless both succeed (self-protecting: a broken APK can't ship a half-release). Trade-off: a healthy desktop installer won't publish while mobile is red. Fall back to `gh release create v<x> releases/v<x>/*.exe --generate-notes` for a desktop-only cut if needed. |
| **versionCode reset 13000 → 1000 on the 0.13.0 → 0.1.0 renumber** | ⚪ Safe — nothing had shipped | The `bump` script derives versionCode from the semver (0.13.0→13000, 0.1.0→1000), so the renumber is a *decrease*. Android requires monotonically-increasing versionCode across installs, but no 0.13.0 APK was ever published or sideloaded, so there's nothing to conflict with. First real install is 0.1.0 (1000); go up from here. |
| **Full `assembleRelease` end-to-end (JS bundle → sign → package) unproven on CI** | 🔍 Open — verify on first tagged run | Every prior CI run died at the tentap Kotlin step (early). With that fixed, the later steps — Metro JS bundle on Linux, keystore signing from Actions secrets, APK packaging — should work but have never actually executed. The v0.1.0 tag push is the first run expected to reach `app-release.apk`. Watch `build-mobile` end-to-end. |

## Local Android builds via WSL2 — the Windows blockers do not apply

Established 2026-07-20, while GitHub Actions minutes were exhausted on this private
repo. Both Windows-only blockers in § v0.1.0 above (`CMAKE_OBJECT_PATH_MAX`, the
lightningcss `global.css` error) are **absent under WSL2 Ubuntu**, making a local
Android build possible without CI. A build run there compiled every native module
through the NDK and reached `:app:createBundleReleaseJsAndAssets` — i.e. past both
blockers — so the "CI is the only working path" note in § v0.1.0 is superseded.

| Aspect | Detail |
|---|---|
| **Why it works** | The blockers are properties of the Windows host, not the project. Object paths under `~/tesseract` in the WSL filesystem are far below CMake's 250-char limit, and lightningcss's Linux native binary loads correctly (the same reason `ubuntu-latest` CI never hit either). |
| **Hard requirement: repo location** | The checkout must live **inside** the WSL filesystem (`$HOME/tesseract`). Building from `/mnt/c/...` reintroduces the original long Windows paths (and is very slow) — it defeats the entire point. |
| **Toolchain (no sudo needed)** | WSL's default user requires a sudo password, so `apt` is unavailable to automation. Everything installs in userspace instead: Temurin JDK 17 tarball → `~/jdk17`, Node 22 tarball → `~/node` (Gradle's `react {}` block shells out to `node`; `scripts/release-android.ts` hard-fails without it), bun → `~/.bun`, Android cmdline-tools/platform-36/build-tools-36/NDK 27.1.12297006/CMake → `~/android`. `~/.bashrc` gets the PATH exports, but note Ubuntu's `.bashrc` returns early for **non-interactive** shells — scripted `wsl.exe -- bash -c` calls must `source` an env file explicitly. |
| **Memory — the real failure mode** | WSL2 defaults to ~50% of host RAM (7.4 GB of 15.2 GB here), which the Gradle JVM (`-Xmx4096m`, `gradle.properties`) plus the Metro/Node bundler and Kotlin daemon overshoot. The Linux OOM killer takes Gradle mid-`createBundleReleaseJsAndAssets` with **no `BUILD FAILED` marker** — the build simply stops, which reads like a hang. Confirmed via `dmesg` (`Out of memory: Killed process … (java) anon-rss:4438928kB`). Fixed with `%USERPROFILE%\.wslconfig` → `[wsl2] memory=10GB` + `swap=8GB`, then `wsl --shutdown`. Watch for stale daemons too: two concurrent Gradle daemons at 4 GB heap each will re-trigger it (`./gradlew --stop`). |
| **Process lifetime gotcha** | Background processes started from a one-shot `wsl.exe -- bash -c "… &"` do **not** survive that call exiting — `nohup`/`setsid` did not help. A local Android build must be run as a foreground command in an interactive WSL terminal. |
| **Commands** | `wsl -d Ubuntu-24.04` → `source ~/env.sh` → `cd ~/tesseract` → `bun install` → `bun run release:android --skip-preflight [--allow-debug-signing]`. `--skip-preflight` is **mandatory** here: preflight runs `bun run test`, which includes `cargo test`, and Rust is not installed in WSL (nor needed — the desktop half builds natively on Windows). Retrieve the APK with `cp releases/v*/Tesseract_*.apk /mnt/c/Users/<you>/Downloads/`. |
| **Not yet observed** | A **completed** APK. Every attempt was cut short by tooling/session limits rather than any build error — the last one stopped mid-Kotlin-compile with the daemon healthy. The native-compile cache and Gradle build cache persist in WSL, so a resumed run skips the slow phase. Treat "clears both blockers" as proven and "produces a finished APK locally" as still pending one uninterrupted run. |

## macOS (Apple Silicon) — CI-only, ad-hoc-signed, Gatekeeper bypass required

Added 2026-07-23 (ADR-0019) — a third desktop target (aarch64 macOS `.dmg`) built only on GitHub Actions' `macos-latest` runner, best-effort (`continue-on-error`), alongside the Windows installer + Android APK. Unlike every other build in this repo, there is **no local or CI-local way to even confirm the job produces a working artifact** — there is no Mac anywhere in the toolchain (Tauri can't cross-compile macOS from the Windows host, and WSL2 doesn't help here the way it did for Android). So this is build-unverified in the strongest sense: not "compiles here but GUI-unverified", but "cannot be run at all until a real tag executes the job." The **first tagged release is the entire proving ground** — same "first run on CI will tell us" framing this doc uses for the mobile OTA binding (§ Auto-update) and the first `assembleRelease` (§ v0.1.0).

| Aspect | Detail |
|---|---|
| **Why CI-only, no local path** | Tauri cannot cross-compile a macOS bundle from Windows (needs the macOS SDK + Apple's linker, which exist only on a Mac), and there is no Mac in the local toolchain. The build runs exclusively on `macos-latest` (Apple Silicon). There is no WSL2-style local escape hatch as there is for Android — this is genuinely CI-only, full stop. |
| **Ad-hoc signing (the floor, not a choice)** | No Apple Developer Program membership (declined — $99/yr), so no Developer ID cert and no notarization. The build is **ad-hoc signed** (`codesign -s -`) only — required just to make the binary *executable*, since Apple Silicon (unlike Intel) refuses to run a completely unsigned binary. A free Apple ID "Personal Team" identity does **not** help: it's for local Xcode development on your own devices, not for a downloaded/distributed app. |
| **Gatekeeper block + the per-install workaround** | Because the `.dmg`/`.app` is unnotarized, a *downloaded* copy is blocked by Gatekeeper ("Apple could not verify this app is free of malware"). There is no way around this without paying for notarization. Workaround, **once per install and once per update**: right-click the app → **Open** (or strip quarantine: `xattr -dr com.apple.quarantine /Applications/Tesseract.app`). Auto-update inherits the same friction — the updater can stage a build but Gatekeeper still gates its first launch. |
| **No new secrets / keypair** | Reuses the existing `TAURI_SIGNING_PRIVATE_KEY` / `..._PASSWORD` updater secrets (ADR-0018) — the minisign updater keypair is one keypair across all platforms. Nothing new to set in GitHub. |
| **`latest.json` third key** | The updater manifest gains a `darwin-aarch64` platform key (alongside `windows-x86_64`), pointing at the Mac build's `.app.tar.gz` + `.sig` updater artifact (distinct from the `.dmg` first-install asset). Added **conditionally** so the manifest still assembles if the `continue-on-error` Mac job produced nothing. |
| **Best-effort, never blocks the real release** | `build-desktop-mac` is `continue-on-error: true` — a Mac build failure must never hold up the Windows + Android release, which is the relied-upon path for this single-user project. macOS is additive. |
| **aarch64 only** | The user's Mac is Apple Silicon; no Intel/universal build (same "build only what's used" discipline as ADR-0015's arm64-v8a-only Android). |
| **Update, 2026-12-25** | v0.16.0's CI run did produce the `.dmg`, the updater archive and the `darwin-aarch64` entry; whether the app runs is still unchecked. Nothing after v0.16.0 has a Mac build. **From macOS 15, right-click → Open no longer works**: open the app once, then System Settings → Privacy & Security → Open Anyway. **AI setup does not work on a Mac**: both engine downloads are Windows files, and whisper.cpp publishes no Mac server. A MacBook is available now; the plan is `docs/plans/macos-port.md`. |
| **Update, 2026-12-25 (later that day)** | The app runs on a Mac now, as a development build, and a local build exists (`bun run build:macos`, ADR-0019 amended), so "CI-only" and "no Mac in the toolchain" above are history. AI setup is on for Apple Silicon and carries its own `whisper-server`. What is known and still open: § "macOS port (2026-12-25)" at the end of this file. |
| **Not verified (everything)** | That the job produces a runnable `.app`, that ad-hoc signing lets it launch, that the right-click → Open bypass works, that the `darwin-aarch64` updater artifact is well-formed, and that `latest.json` assembles with the third key — all pending the first `v*` tag that runs the job. Watch `build-desktop-mac` end-to-end on that run. |

## v0.13 (mobile) — Note editor: JSON-as-HTML corruption, safe area, toolbar

Three defects found by opening a mobile-authored Note on a real device (first time the Notes tab was exercised on hardware since v0.11 — everything before this was typecheck + jest + Metro only, per §v0.1.0).

| Issue | Status | Detail / resolution |
|---|---|---|
| **Reopening a Note showed its raw Tiptap JSON as literal text — and the next keystroke saved that over the real content** | ✅ Fixed (code) — **device-unverified** | tentap types `initialContent` as `string \| object` and routes the two differently: an object loads as a ProseMirror JSON doc, a **string is parsed as HTML**. `note/[id].tsx` passed the `content` column (a Tiptap JSON *string*) straight through, so tiptap parsed the JSON as HTML and flattened the whole document into one paragraph of literal `{"type":"doc",...}` text. Silently destructive, not just cosmetic: the debounced autosave then re-serialized that mangled doc back into `content`, so each open→type cycle double-wrapped the note. Fixed by `parseInitialContent` (`src/lib/tiptap-mobile-compat.ts` — split out of the screen so it's testable without tentap's native imports, same pattern as `moldParse.ts`; unit-tested `v0_13 parseInitialContent`). **Existing notes already double-wrapped by this bug are not auto-repaired** — no migration written, since the corruption is only reachable if a note was opened *and edited* on mobile between v0.11 and this fix. |
| **Note header rendered under the status bar** | ✅ Fixed (code) — **device-unverified** | Root `Stack` is `headerShown: false` (`app/_layout.tsx`), so each screen owns its own top inset; `(tabs)/browse.tsx`, `search.tsx` and `settings.tsx` all do `paddingTop: insets.top + 12`, and the note screen was the one that never did. Now matches, and the back affordance moved from a `‹ Back` text link to `settings.tsx`'s `Ionicons arrow-back` + `ICON_MUTED`. |
| **No bold/italic/heading controls in the mobile editor** | ✅ Added (code) — **device-unverified** | Never wired, not broken: tentap ships a `Toolbar` component and the screen only mounted `RichText`. Now mounted in a bottom-anchored `KeyboardAvoidingView`; tentap's Toolbar self-hides unless the keyboard is up *and* the editor is focused, so it costs nothing while reading. Editor body also now follows the app's dark/light scheme via tentap's `darkEditorTheme` (it was hardcoded light against a dark app chrome). |

**Still open:** markdown-format Notes remain read-only on mobile with a banner — ADR-0016 §Consequences, unchanged this pass. Desktop's codec (`apps/desktop/src/lib/markdown.ts`) is desktop-local and would need to move to `packages/shared`, plus mobile-side handling of the `[[tsr:...]]` / `tsr-att://` micro-syntaxes, before mobile could edit markdown.

## Post-v0.12 UI overhaul — one generated color palette for both apps

Desktop and mobile each had their own hand-written palette (indigo/violet vs Diktafone's sage green) — two different designs sharing only shadcn's token names. Both now generate from `packages/shared/src/tokens.ts` (ADR-0017), and the palette itself was replaced with the warm-taupe/cream scheme.

| Issue | Status | Detail / resolution |
|---|---|---|
| **Two independent palettes; editing a color meant editing both by hand** | ✅ Fixed — desktop verified live, **mobile device-unverified** | `bun run tokens` generates `apps/desktop/src/styles/tokens.css` (oklch, `:root` + `.dark`), `apps/mobile/src/styles/tokens.css` (hex, `:root` + `prefers-color-scheme`), and the boot block in `index.html`. `bun run tokens:check` fails on drift (verified: deliberately editing the palette without regenerating flags all three files and exits 1). |
| **`index.html`'s no-flash boot style still hardcoded the OLD dark background (`#0d0d0d`)** | ✅ Fixed | Found by reading the live app's computed `<html>` style, not by grep-luck: every component had picked up the new palette while `<html>` still resolved `rgb(13,13,13)`. It runs before `global.css` parses so it *can't* use a token — the generator now owns that block between `tokens:boot:start/end` markers. This is the exact failure mode the whole change exists to prevent, and it had already happened. |
| **Mobile's JS-side colors couldn't follow any CSS palette** | ✅ Fixed | Ionicons `color`, `shadowColor` and tentap's editor theme take raw strings; RN can't read a CSS var from JS. `useTokens()` (`src/hooks/use-tokens.ts`) serves them from the same palette via `@tesseract/shared`'s `HEX` export. This is why the palette is TS rather than a shared `.css` — a CSS-only base would have left these permanently drifted. |
| **Mobile note editor was themed by tentap's stock `darkEditorTheme` (hardcoded `#1C1C1E`)** | ✅ Fixed (code) — **device-unverified** | The editor body is a WebView, unreachable by Tailwind or the app's tokens. Now injects the shared palette via `CoreBridge.configureCSS` + a token-built `theme` for the toolbar. |
| **Timeline's 14 per-type tints were hex literals in the screen** | ✅ Fixed | Moved to `TYPE_TINTS` in the palette. Added `--tint-foreground` (near-white in *both* themes) for the glyph on those circles — `primary-foreground` is a dark teal in the dark theme and would have sunk the icon into its own tint. |
| **`packages/shared` tests were outside `bun run test`** | ✅ Fixed | `test:ts` was `--cwd apps/desktop`, so the new `oklch.test.ts` never ran. Now `bun test apps/desktop packages/shared` (bun 32 → 42 tests). |
| **oklch → hex conversion is hand-rolled (no dep)** | ⚪ By design, validated | `packages/shared/src/oklch.ts`, ~40 lines, build-time only, keeps `packages/shared` dependency-free. Cross-checked against colorjs.io (what react-native-css@3 uses internally) on 12 palette anchors — **all 12 matched exactly**; those values are now the unit-test expectations. |
| **Mobile's `global.css` claimed "RN has no OKLCH parser"** | ⚪ Stale comment, now moot | `react-native-css@3` *does* compile oklch via colorjs.io (`compiler/declarations.js:1161`). Mobile still gets hex, but for a different reason: its JS-side colors need hex anyway, and emitting one notation beats trusting two conversion paths to agree. |
| **Dead Diktafone leftovers still hold a third palette** | ✅ Fixed in v0.24 (ADR-0036) | Deleted outright rather than restyled, on the user's call: `src/constants/theme.ts`, `src/hooks/use-theme.ts`, `components/ui/collapsible.tsx`, `components/external-link.tsx`, and `primitives.tsx`'s whole "people surfaces" half (`Avatar`/`AVATAR_TINTS`/`tintFor`/`initial`/`PersonRow`/`Highlight`/`SectionHeader`/`OverlineLabel`/`ScreenHeader`). All were verified unreferenced first. The three raw hexes went with them — both `shadowColor: '#000'` literals now use `--hairline-bottom`, and `attachment.tsx`'s `color="#ffffff"` uses `--tint-foreground`. |

**Verification status.** Desktop was verified live against the running Vite dev server, not just compiled: `--background`/`--primary`/`--accent-text`/`--board-dot` all resolve to the new palette in both themes, real components resolve it (the primary button computes to the new cream, `text-muted-foreground` to the new grey), Geist survives, and `<html>` boots at `#111111`. **Mobile is code-only — no Android device or emulator was attached** (same standing gap as §v0.11/§v0.12). The mobile palette, `useTokens()`, the editor CSS injection and the Timeline tints are all unverified on hardware; see `docs/records/mobile_test.md`.

---

## Auto-update (ADR-0018) — desktop Tauri updater, mobile OTA + APK check

In-app self-update wired for both apps (ADR-0018, `docs/plans/auto-update.md`). Desktop and the pure logic are verified; the mobile native update path is inherently CI/device-gated and is the acceptance risk for the *next* release cut.

| Issue | Status | Detail / resolution |
|---|---|---|
| **Manual update = uninstall + reinstall each release** | ✅ Fixed (the whole point) | Desktop: `tauri-plugin-updater` polls `latest.json` on the Release, verifies the signature, installs in place. Mobile: EAS Update OTA for JS, GitHub-API APK check for native. Manual "Check for updates" in both Settings screens. |
| **Desktop updater compiles + typechecks** | ✅ Verified | `cargo build --lib` (updater + process plugins link clean, cfg(desktop)-gated) and `tsc` both pass. The actual update *loop* needs an older-vs-newer Release pair to exercise — cut a throwaway release to confirm the prompt (see `docs/records/user_test.md`). |
| **Mobile version-compare logic** | ✅ Verified | Isolated in `src/lib/semver.ts` (no native imports, per the house pattern) with `semver.test.ts` — 4 jest cases green. `updates.ts` itself imports `expo-updates` (native) so it's not unit-tested. |
| **Mobile OTA native binding (`expo-updates` + fingerprint)** | 🔍 CI/device-unverified | Wired by hand-editing the committed native project (`AndroidManifest.xml` `ENABLED=true` + `EXPO_UPDATE_URL` + channel headers; `app.json` `runtimeVersion.policy=fingerprint`), **not** a `prebuild --clean` (which would churn the patched native project). The fingerprint↔`u.expo.dev` handshake can only be confirmed on a real CI build + device. **Treat the first release cut after this as the OTA acceptance gate.** If OTA misbehaves, run `bunx eas-cli update:configure` once to reconcile native config. |
| **Mobile APK-update hand-off** | 🔍 Device-unverified | On a newer GitHub release the app opens the `.apk` asset URL (Android download manager + system installer take over) — deliberately no FileProvider/install-intent (ADR-0018). The version check + `Linking.openURL` are inspectable; the OS install prompt needs a device. |
| **Three release secrets not yet set** | ⚪ By design — user-owned | `TAURI_SIGNING_PRIVATE_KEY` (+ `_PASSWORD`) and `EXPO_TOKEN`. Desktop build **hard-fails** without the Tauri pair (can't sign); `publish-ota` is `continue-on-error` and skips without `EXPO_TOKEN`. Setup steps in `docs/ops/git-release.md`. |
| **`eas update` failed on `better-sqlite3` (web export)** | ✅ Fixed | `eas update` defaults to `--platform all`, which bundles web/static rendering (`web.output: "static"` in `app.json`). The web render pulls op-sqlite's Node fallback → `better-sqlite3` (not installed) → export fails. Android bundled fine. Scoped the CI job to `--platform android` (the only platform we ship OTA to). Non-fatal regardless — `publish-ota` is `continue-on-error`, so the release still published. |
| **CI Metaspace OOM + ABI regression (mobile build)** | ✅ Fixed | Separate from OTA: `build-mobile` hit `OutOfMemoryError: Metaspace` (512m cap too low for New-Arch codegen + the Expo graph after expo-updates) and a `prebuild` had reset `reactNativeArchitectures` to all 4 ABIs. Bumped `org.gradle.jvmargs` to `-Xmx4096m -XX:MaxMetaspaceSize=2048m` and re-pinned `arm64-v8a` only. See `docs/ops/git-release.md` gotchas. |
| **Desktop "Check for updates" fails: "Could not fetch a valid release JSON"** | 🔍 Diagnosed, fix deferred (user's call) | Root cause: the GitHub repo (`Sah-Nikhil/tesseract`) is **private**, and the Tauri updater's anonymous fetch of `releases/latest/download/latest.json` gets a 404 — GitHub doesn't serve release assets on a private repo without auth, which the updater plugin doesn't send. `latest.json` itself is valid; this isn't a signing or JSON-shape problem. Fix is either make the repo public or move Releases to a separate public repo — deliberately not done this session (repo visibility is the user's call, not a code change). |

**2026-10-17 (v0.32.2): mobile OTA removed.** `expo-updates`, its manifest entries, app.json's `updates` / `runtimeVersion`, the launch check and the `publish-ota` job are gone; every phone update is the signed APK (ADR-0018 amended). The OTA rows above are history, and so is the "mobile OTA fingerprint handshake" in the paragraph below; what the phone still needs checked is `mobile_test.md` § v0.32.2. `scripts/lib/no-ota-updates.test.ts` fails if any piece comes back.

**Open (2026-10-17): the phone's "Check for updates" can't see a release.** The same cause as the desktop row above: the repo is private, and `apps/mobile/src/lib/updates.ts` asks `https://api.github.com/repos/Sah-Nikhil/tesseract/releases/latest` without auth, which answers 404, so Settings reports an error instead of offering the APK. This was true before v0.32.2. With OTA gone, it's now the phone's only update path. Until it's fixed, phone updates are installed by hand: download the APK from the release page while signed in to GitHub, or install it over ADB. The user decided (2026-10-17) to merge v0.32.2 anyway. The planned fix is serving releases from the self-hosted (VPS) endpoint; making the repo public, or a separate public releases repo, would also work.

**Verification status.** Desktop updater and both apps' pure logic are compile/typecheck/test-verified in this environment. Everything requiring a *published Release* (the desktop download-install-relaunch loop, `latest.json` fetch) or a *device* (mobile OTA fingerprint handshake, APK install hand-off) is unverified here — no Android device was attached (standing gap since §v0.11) and no throwaway Release was cut. The next real release is the end-to-end acceptance test; `docs/records/mobile_test.md`/`docs/records/user_test.md` carry the checklists.

## Sync fix + chat UI (post-v0.12) — auto-sync triggers, sync visibility, shadcn-style stream

Not a numbered ROADMAP phase (same interstitial pattern as the UI overhaul). Triggered by a real field failure: an image captured on mobile never reached the desktop, and nothing anywhere said why.

| Issue | Status | Detail / resolution / expected fix |
|---|---|---|
| **On-capture was the ONLY sync trigger — docs claimed foreground/interval sync that didn't exist** | ✅ Fixed | The sole `runSync()` call site was the Stream screen's post-capture `syncThenRefresh`; `_layout.tsx`'s foreground trigger only ran the *pipeline* queue. A capture made while the desktop was unreachable sat at `needs_push=1` until the next capture happened to retry it — this doc's own §v0.12 troubleshooting advice ("background then foreground the app to force a cycle") described a trigger that wasn't wired. Fixed: `src/api/use-sync-trigger.ts` (launch + background→active + 60s interval while foregrounded, interval cleared on background), mounted in `_layout.tsx` next to the pipeline trigger. `runSync` also gained a module-level in-flight guard so overlapping triggers coalesce instead of racing two push loops over the same rows. |
| **Sync outcome was invisible — result swallowed, no pending count, no last-sync time** | ✅ Fixed | Every `runSync` attempt (including thrown transport errors) now records `tesseract.lastSyncAt`/`lastSyncStatus` into the existing `sync_meta` KV. Surfaced three ways: a status line under the Stream header (`n pending` / `Synced · Xm ago` / tap-for-error, `formatSyncStatusLine` in `src/lib/sync-state.ts`), a per-bubble glyph for non-image captures (clock = object row unpushed, cloud-up = binary uploading), and an upload veil on image thumbnails. Stage derivation (`deriveSyncState`: `objects.needs_push` → `attachments.needs_push` → synced) is pure and jest-covered (`sync-state.test.ts`), per the moldParse.ts isolation pattern. |
| **Desktop Inbox never picked up pushed items on its own** | ✅ Fixed | `useInbox`/`useCanvasObjects` had no `refetchInterval` — a successfully pushed mobile item appeared only after window refocus/navigation, which read as "sync is broken" even when it wasn't. Both now poll at 15s (same pattern as the Insights badge's 30s). |
| **Capture Stream restyled on shadcn's chat-component anatomy — as an RN port, not the real packages** | ⚪ Deliberate | shadcn's June-2026 chat components (Bubble/Attachment/Marker/MessageScroller) are React DOM only — uninstallable in Expo/RN. Ported the anatomy + variant API by hand onto the shared tokens (ADR-0017): `src/components/ui/bubble.tsx` (7 variants, start/end align, BubbleGroup), `attachment.tsx` (thumbnail/file card + upload veil), `marker.tsx` (day separators via pure `src/lib/stream-sections.ts`, jest-covered). Deliberately NOT ported: MessageScroller (the inverted FlatList already does that job) and BubbleReactions (no reactions in the domain). BubbleGroup groups a capture with its AI reply (same Object, two turns) rather than same-day runs — day grouping via a wrapper component doesn't fit FlatList's per-row rendering. |
| **Hardware/GUI-unverified — no Android device attached** | 🔍 Open, standing caveat since §v0.11 | Typecheck/lint/jest green (new: `sync-state.test.ts`, `stream-sections.test.ts`). **Not** verified: the 60s interval / foreground trigger firing on a real device (AppState behavior, doze), the status line and veil rendering, the restyled bubbles, and the actual fix for the originating symptom (image reaching the desktop Inbox unattended). `docs/records/mobile_test.md` § "Sync status & chat UI" carries the checklist. |

## v0.14 — Grounded Categorization (import mapping, tag provenance, re-tag)

ROADMAP phase v0.14 (`docs/plans/v0.14-grounded-categorization.md`).

| Issue | Status | Detail / resolution |
|---|---|---|
| **Pre-v0.14 AI-applied tags are strip-immune** | ⚪ Deliberate | Migration 0004 defaults every existing `object_tags` row to `source='user'` — provenance of old rows is unknowable, and guessing risks deleting human tags. "Re-tag with AI" therefore won't strip tags applied by syncs before this migration; the manual tag delete/merge surfaces still cover them. |
| **Re-tag duration on large Collections** | ⚪ Deliberate | `retag_collection` drops the per-Sync LIMIT (user asked for the whole folder) — ~1–3 s per LLM call means a 200-note folder runs minutes with no progress events. Explicit user action; add a progress event only if it bites. |
| **Subprocess console windows on Windows** | ✅ Fixed (runtime-unverified) | Every llama-server spawn (`ai/chat.rs`, `models_host/mod.rs`) and the `tailscale ip` probe (`server/mod.rs`) popped a visible cmd window — console-subsystem exes spawned from a GUI app allocate a console unless `CREATE_NO_WINDOW` (0x08000000) is set. All three spawn sites now set it, Windows-only. Compiles + tests green; not yet observed against a live model run. |
| **GUI/model-unverified** | 🔍 Open | Compile + 244 automated tests green. Not verified live: the Settings `importTagKeys` input, the Folders "Re-tag with AI" dialog/toast, `partOf` edges appearing in the Inspector after an import, loose-image Objects landing in the folder Collection + `import_placement` card, caption/tag *quality* with the new grounded prompts (needs models + real vault), and the no-console-window behavior above. `docs/records/user_test.md`-style pass pending — delete + re-import of the hackerhut vault is the intended end-to-end check. |

## v0.14.5 — Configurable AI storage location (models + llama-server off C:)

Not a numbered ROADMAP phase (same interstitial pattern as the UI overhaul / auto-update above). Every AI artifact used to hang unconditionally off `app_data_dir()` — multi-GB on the C: drive with no way to move it once downloaded.

| Issue | Status | Detail / resolution |
|---|---|---|
| **AI models/binary hardcoded to `app_data_dir()`, no way off C:** | ✅ Fixed | `VaultConfig.aiDataDir: Option<String>` (`None` = old behavior, additive `#[serde(default)]`); `vault::ai_root(app)` is the single helper every AI path (`models_host`'s three functions, `ai::slot_dir`, `commands::system::model_status`'s display dir) now resolves through instead of calling `app_data_dir()` directly. |
| **First-run had no way to pick where models go** | ✅ Fixed (code) | `FirstRun.tsx` is now two steps: Vault folder, then "Where should AI models go?" (Default / Inside the Vault `{vault}\ai` / Custom folder…). `choose_vault` gained an `ai_dir: Option<String>` param, creates the dir up front. |
| **Changing it later meant losing already-downloaded models** | ✅ Fixed (code) | `set_ai_data_dir` (Settings → AI models → "Change…") shuts down every running AI host first (embedder/generative/captioner/image_embedder — Windows holds file locks on a running llama-server/loaded ONNX session), preflights free disk space at the destination (reusing `ai::download::free_space_bytes`), then moves `models/`+`bin/` via `vault::move_ai_tree` (`fs::rename` same-volume fast path, recursive copy+delete fallback for cross-volume). On failure, old files are left in place and `config.json` is never written; the Settings error toast tells the user they can also delete the models and re-download into the new folder. "Reset to default" passes `path: null`. |
| **Tests** | ✅ Green | `v0_14_5_ai_data_dir_defaults_none_on_old_config` (old config JSON → `None`, mirrors the existing `theme` default test), `v0_14_5_move_ai_tree_moves_models_and_bin` / `..._ok_when_source_missing` (pure fs, temp dirs, no Tauri). |
| **GUI-unverified** | 🔍 Open | Compile (`cargo build --lib`) + typecheck + full test suite (282 tests: 173 Rust, 42 desktop/shared bun, 67 mobile jest) green. Not verified live: the first-run 3-option AI-storage step, Settings' "Change…"/"Reset to default" actually moving files on a real multi-GB install and leaving embedding/generation working afterward, and the disk-space-preflight error path. `docs/records/user_test.md`'s "AI storage location" section carries the manual checklist — this is the intended way for the user to migrate their existing real install off C: after this ships. |

## v0.15 — Sync Reliability + Image Preview + Tag Quality

Not a numbered ROADMAP phase (same interstitial pattern as v0.14.5/the UI overhaul). User-reported: mobile sync threw `statement execution error: Foreign key constraint failed` on every retry, desktop image previews (Board cards/lightbox/inline Note images) never rendered, and Sync's AI tag pass was minting junk one-off tags ("internship-reflection", "crush", "financial-insecurity").

| Issue | Status | Detail / resolution |
|---|---|---|
| **Mobile sync FK crash — persistent, every retry** | ✅ Fixed | Root cause (client-side, `bridge.cpp:499` native op-sqlite error): `runSyncInner` pulled+upserted objects *before* pulling+replacing Collections/tags, so an object referencing a Collection that didn't exist yet locally (first sync, or desktop filed a memo into a brand-new Collection) violated `objects.primary_collection_id`'s FK (`REFERENCES collections(id)`, no `ON DELETE` action) — uncaught, aborting the whole sync before the cursor ever committed, so every retry failed identically. Compounding: `replaceCollections`/`replaceTags` did a wholesale `DELETE FROM collections`/`tags` + reinsert, which itself violated the same FK class the moment any local object was filed (desktop solved this exact class in v0.8.5 — mobile never got the equivalent pre-clear). Fixed: (1) reordered `runSyncInner` — tag vocabulary + Collections now pull+replace *before* the object pull; (2) `replaceCollections`/`replaceTags` rewritten as upsert (`INSERT … ON CONFLICT DO UPDATE`) + targeted stale-row delete, with `replaceCollections` pre-clearing `primary_collection_id` on any object still filed into a now-stale Collection before deleting it (mirrors desktop's v0.8.5 discipline); (3) `upsertFromServer` defensively nulls `primary_collection_id` if the referenced Collection is still somehow absent (a same-page race), rather than throwing — self-repairs next cycle. Stale-id diffing is a pure helper (`db/syncDiff.ts::staleIds`), unit-tested (`v0_15 staleIds`, jest). |
| **`GET /objects` pull payload had no tags/extension data — desktop-tagged notes arrived tagless on the phone** | ✅ Fixed (closes §v0.11's "no bulk object_tags pull" gap above) | `list_since_core` now attaches each object's `tags` (always `Some(vec)`, empty if untagged — so a tag *removal* on desktop reconciles too, not just additions) plus `extTask`/`extContact` (only for `type='task'`/`'contact'`, batched `IN (...)` joins, not N+1) as a post-processing pass — every other `TesseractObject` caller (desktop UI list/get/create/update, canvas/tag listing) is unaffected, since `row_to_object` itself always leaves these `None`. Mobile's `upsertFromServer` reconciles `object_tags`/`object_ext_task`/`object_ext_contact` per pulled object. `draft_tags`/the `POST /objects` push path are untouched — pull-only amendment. `IMPLEMENTATION_PLAN.md`'s `GET /objects` contract + `TesseractObject` shape amended in the same session. |
| **Desktop image preview (Board cards, lightbox, inline Note images) never rendered** | ✅ Fixed (live-debugged) | See the entry in §v0.3 above — real cause was a positional-index drift in `list_canvas_objects` (`row.get(17)` returned `content_format`, i.e. the string `"tiptap"`, as the attachment path), not the separator hypothesis. Fixed by-name read + `list_canvas_objects_core` regression test. |
| **AI tag pass minting junk one-off tags** ("internship-reflection", "crush", "financial-insecurity") | ✅ Fixed (code), quality-unverified (needs a live model) | `SUGGEST_TAGS_SYSTEM` (`ai/prompts.rs`) had no rubric — just "prefer existing tags, invent up to 2." Rewrote it: a tag must be a reusable topic/project/person/domain ("would 5+ future notes plausibly share it?"), explicitly forbids emotions/moods/one-off descriptors, states zero tags is a correct and preferred outcome over a weak one, and tightens the invention bar (new tag only when nothing existing fits AND the topic clearly recurs). `SUGGEST_TAGS_SCHEMA`'s `new.maxItems` 2→1, mirrored in the application-side `.take(2)`→`.take(1)` cap in `sync/mod.rs`. Mobile's `moldPrompt.ts` (voice-memo drafting, a different/lighter model) got a mirrored-but-lighter rubric line, kept at 0-2 tags since drafts are throwaway by design (replaced wholesale by the desktop's grounded pass next Sync, D5). **Existing pollution is not auto-cleaned** — run Folders → "Re-tag with AI" per Collection to strip + re-tag under the new rubric (`docs/plans` — no code needed, existing v0.14 D10 feature). |
| **Orphaned mobile-draft tags never swept** | ✅ Fixed | `suggest_tags_pass_scoped`'s mobile-draft replacement (`sync/mod.rs`) deleted a draft's `object_tags` rows before applying grounded picks, but never checked whether that left the draft's ungrounded tag at zero memberships vault-wide — those tags lingered forever as dead vocabulary the tag-suggestion prompt could keep surfacing. Extracted `strip_ai_tags_core`'s zero-membership sweep into a shared `sweep_orphaned_tags` helper, now called from both `strip_ai_tags_core` (unchanged behavior) and the mobile-draft replacement path (new). Unit-tested with `TestVault` (`v0_15_sweep_orphaned_tags_*`). |
| **Tests** | ✅ Green | Rust (`v0_15_*`, `TestVault`): `list_since_core`'s tags/ext attach + batching-no-cross-contamination, `resolve_attachment`'s separator normalization + old-absolute-path regression, the prompt rubric/schema assertions, the orphan-sweep helper. TS/jest (`v0_15 ...`): `syncDiff.ts::staleIds` (pure, no DB). `replaceCollections`/`replaceTags`/`upsertFromServer` themselves are **not** unit-tested (op-sqlite-native, per CLAUDE.md's testing house rule) — covered by `docs/records/mobile_test.md`'s manual checklist instead. |
| **GUI/hardware-unverified** | 🔍 Open | Compile + typecheck + full automated suite green. Not verified live: desktop image rendering (Board/lightbox/inline), phone sync after filing into a new Collection (no FK error), tags appearing on the phone after a desktop tag/sync, and AI tag quality against a real model + vault. See `docs/records/mobile_test.md`'s sync-section additions and `docs/records/user_test.md` for the manual passes. |

## v0.15.1 — Repo-wide lint script + mobile Appearance toggle

New root `bun run lint` (`lint:ts` + `lint:rust`, see `ROADMAP.md`'s v0.15.1 entry). Documenting every lint rule deliberately disabled at config level, per CLAUDE.md's "never scattered inline eslint-disable" rule — each has its own one-line reason comment in the config file it lives in, repeated here for a single lookup point.

| Rule disabled | Where | Why |
|---|---|---|
| `@typescript-eslint/no-unused-vars` — `argsIgnorePattern`/`varsIgnorePattern: '^_'` (not off, just retargeted) | `apps/desktop/eslint.config.js`, `packages/shared/eslint.config.js` | Matches tsc's own `noUnusedParameters`/`noUnusedLocals` convention already relied on repo-wide: a leading underscore marks a var/param as intentionally unused. The base eslint rule doesn't know that convention by default; without this it would have flagged existing, deliberately-named `_id`-style params as errors. |
| `clippy::type_complexity` — off, crate-wide | `apps/desktop/src-tauri/src/lib.rs` (`#![allow(...)]`) | SQL row-mapping code legitimately returns/destructures nested tuple types (e.g. `Vec<(String, String, Option<Vec<f32>>)>` for a joined query result). Clippy's fixed-arity complexity threshold flagged 4 call sites; a one-off `type` alias per query wouldn't make any of those call sites clearer, so this is disabled repo-wide rather than scattered per-site `#[allow]`s. |
| `react-hooks/set-state-in-effect` — off for one file | `apps/mobile/eslint.config.js`, scoped to `src/hooks/use-color-scheme.web.ts` | `eslint-config-expo`'s bundled `eslint-plugin-react-hooks@^7` is the React-Compiler-era package; this rule flags `use-color-scheme.web.ts`'s stock Expo hydration-guard idiom (`setHasHydrated(true)` in a mount-only effect) as a false positive. Also low-stakes: web is not a shipped platform for this app (Android-only, ADR-0011), so this file is unused in any shipped build. |
| `eslint-plugin-react-hooks`'s own `recommended`/`recommended-latest` config — not used at all, only 2 of its ~17 rules wired manually | `apps/desktop/eslint.config.js` | v7 of this plugin ships the full React Compiler rule set (`purity`, `immutability`, `gating`, `set-state-in-render`, `error-boundaries`, `config`, ...) under both `recommended` and `recommended-latest`. Desktop doesn't use the React Compiler, so those ~15 rules are irrelevant noise. Only `rules-of-hooks` (error) and `exhaustive-deps` (warn) — the two classic hook-correctness rules — are wired, matching the source plan's "the one React rule set that catches real bugs." |

No pre-existing mobile lint debt was left unaddressed for `bun run lint` to stay green: `apps/mobile`'s existing `expo lint` had 3 real errors surfaced once `bun run lint:ts` started running it as part of the aggregate gate (a missing `display name` on an anonymous tab-icon component, an unescaped apostrophe, and the `set-state-in-effect` false positive above) — the first two were real fixes, not suppressions. 11 pre-existing stylistic warnings in mobile (`@typescript-eslint/array-type`, `import/no-duplicates`, `import/first`) were left as-is — warnings don't fail `bun run lint`, and mass-fixing them was out of scope (not new noise from this change, and touching that many unrelated files risks unrelated churn).

## v0.15.2 — CI + release workflow speed

CI/infra only — no app code changed, no lint rule changed. Full detail in `ROADMAP.md`'s v0.15.2 entry. Everything below is **unverified until the next real push (for `ci.yml`) and tag (for `release.yml`)** — GitHub Actions timing can't be measured locally; only YAML validation (`actionlint`, clean) and local `bun run typecheck`/`lint`/`test` (297 tests, unchanged) could be checked in this session.

| Change | Expected effect | Verified how |
|---|---|---|
| `ci.yml`: `ts` job split into parallel `ts-desktop`/`ts-mobile` + tsbuildinfo caching | CI ~5m27s → **~2.5m** (rust job, ~3m30s warm, becomes the long pole instead of sequential typecheck) | Speculative — real number only from next push |
| `apps/desktop`/`packages/shared` `tsconfig.json` gained `incremental`+`tsBuildInfoFile` | `bun run typecheck` cold ~2m41s → warm ~3s (measured locally) | Measured locally, both cold and warm; negative test (introduced a real type error with a warm buildinfo present, confirmed it was still caught, then reverted) |
| `release.yml`: `build-desktop` drops duplicate `cargo test --lib`+clippy; `preflight` waits on CI instead of re-running typecheck/lint/test | release ~51m57s → **~40m** (mainly build-mobile's 39m gradle, now closer to the actual floor) | Speculative — real number only from next tag push |
| `build-mobile`'s `.cxx` cache path/key fix (was pointing at the app module, which has no native code, instead of `node_modules/{llama.rn,whisper.rn}/android/.cxx`) | gradle assembleRelease 39m06s → **meaningfully less**, exact number unknown — first tag after this change is still a cold cache (new key), so the speedup only shows on the *second* tag after this lands | **Speculative** — most uncertain number in this batch; ccache was evaluated and skipped (no clean env-only hook into llama.rn/whisper.rn's vendored `build.gradle` cmakeArgs) |
| `ci.yml` rust job + `build-desktop` share a `rust-cache` `shared-key` (`rust-desktop`) | tag builds restore what `main` already warmed instead of a cold `Swatinem/rust-cache` (previously 2s = empty restore) | Speculative — real number only from next tag push |

## v0.15.3 — Collection-box auto-grow + auto-file on create

Not a numbered ROADMAP phase (same interstitial pattern as v0.15.1/v0.15.2). Two related Board gaps, both behavior changes rather than bugfixes-to-a-spec: boxes now visibly grow, and creating/pasting/dropping something inside a box now files it there automatically.

| Change | Status | Detail |
|---|---|---|
| **Box auto-grow** — closes the v0.4 plan's "box auto-grow is a candidate v0.5 polish" flag (`docs/plans/v0.4-sync-core.md:83`) and the matching `docs/plans/v1.0-polish.md` row | ✅ Fixed (code), **GUI-unverified** | New `pub(crate) fn ensure_box_fits` (`commands/canvas.rs`) grows a Collection's box `w`/`h` to fit its current members — grid-capacity floor (member count vs. columns derived from the box's own current width) plus a position-bounding floor (covers pinned/dragged members near an edge) — grow-only, never shrinks, `x`/`y` never touched (ADR-0002/D10 unaffected: only the user repositions a box). Wired into all five member-add paths: Board drag (`assign_to_collection_core`), Move-to/File-as (`place_object_in_box_core`, grown *before* the slot is computed so the new slot always fits), Sync's `materialize` existing-box branch, a mobile push landing on an object already filed into a box (`upsert_object_core`, checked against the row's post-upsert state since the wire type carries no membership field), and import-placement approval (`apply_import_placement`, safety net). `CELL_W`/`CELL_H`/`BOX_PAD`/`HEADER` unified into `sync/config.rs` as the single source of truth (previously `commands/canvas.rs`'s backfill grid and `place_object_in_box` each kept their own divergent copies). |
| **Auto-file on create** (new Board behavior, not previously specced) | ✅ Fixed (code), **GUI-unverified** | Pasting an image, creating a note/drawing/bookmark from the toolbar, or dropping a file whose spawn point lands inside a box now files the new Object into that Collection (pinned, same as a drag — ADR-0002/D7). `Board.tsx`'s drag-drop pointer-up hit-test was extracted into a shared `hitTestBox`/`fileIfInsideBox`, reused by every creation path; a multi-file native drop hit-tests each file's own cascaded landing position (`import_files_core`'s `base_x/y + i*28`), not just the shared drop point. The URL→bookmark paste branch (separate from the image-paste branch) was deliberately left untouched — out of this change's scope. |
| **`boxPos` seed-once bug** (found while wiring the above, not separately flagged before) | ✅ Fixed | `Board.tsx`'s `boxPos` map only ever seeded a box's bounds from `collections` the first time it saw that id — a server-side auto-grow (or any other bounds change) would never reach the client until the box happened to be dragged. Now re-syncs `{x,y,w,h}` from every `collections` refetch, skipping only the one box currently mid-drag (so an in-flight drag doesn't jump under the pointer). |
| **Tests** | ✅ Green | 7 new Rust (`v0_15_3_*`, `TestVault`): grow-on-assign-beyond-capacity, encloses-a-far-positioned-pinned-member, never-shrinks, never-moves-x/y, no-op-without-bounds, `materialize` grows an existing box, `place_object_in_box_core`'s slot fits after grow. `cargo test --lib`: 191/191. No new TS tests — `Board.tsx` is GUI-verified manually per this repo's testing conventions (op-sqlite/DOM-heavy UI, not unit-test surface). |
| **GUI-unverified** | 🔍 Open | Compile + typecheck + full automated suite green. Not verified live: pasting/creating/dropping inside a box actually files + pins it (with the toast), dragging a card into a full box grows it, Sync filing into an existing full box grows it on next refresh. See `docs/records/user_test.md`'s new v0.15.3 checklist items. |

## Android release-signing regression — debug-signed releases shipped, now fixed (v0.15.3)

`apps/mobile/android/app/build.gradle`'s release `buildType` was found hardcoded to
`signingConfig signingConfigs.debug`, with nothing anywhere reading
`keystore.properties` — the wiring `docs/ops/git-release.md:44-68` and `docs/adr/0015-release-and-distribution.md:25`
both document as already done. Root cause believed to be an `expo prebuild --clean` run
regenerating `build.gradle` wholesale at some point after the keystore wiring was
originally hand-added (the same regeneration mechanism that periodically resets the
arm64-v8a ABI pin in `gradle.properties`, `docs/ops/git-release.md`'s Gotchas § "CI disk +
ABIs") — `build.gradle` isn't the kind of file a human edits by hand and then forgets,
but it's exactly the kind of file a templated regeneration silently clobbers.

| Aspect | Detail |
|---|---|
| **Regression window / impact** | Every Android release APK cut while this was broken was **debug-signed, not release-signed** — cosmetically installs and runs identically (debug and release builds are functionally the same app), so this was invisible without explicitly checking `apksigner verify --print-certs`. The concrete consequence is forward-looking: once the properly-signed (real release keystore) APK ships, its signing certificate differs from every debug-signed build a user may have sideloaded during the regression window — **Android refuses to install-over-update an APK signed with a different certificate**, so any user on a debug-signed build will hit an install failure ("App not installed — conflicts with an existing package") and must **uninstall the old app before installing the new one**, losing nothing server-side (the desktop Vault is the source of truth, ADR-0009) but losing any local-only app state (should be none, by design — worth a spot-check before announcing this to anyone who sideloaded during the window). |
| **Fix** | `build.gradle` now conditionally loads `apps/mobile/android/keystore.properties` (via `rootProject.file(...)`, same path `scripts/release-android.ts` already checks) into a new `signingConfigs.release`, and the release `buildType` uses it when present. Falls back to `signingConfigs.debug` with a `logger.warn(...)` printed directly in Gradle's build output when the file is absent (local dev convenience — matches `release-android.ts`'s own `--allow-debug-signing` escape hatch, which independently refuses to copy a debug-signed build into `releases/` without that flag). A prominent comment block documents the prebuild-regeneration trap directly above the code, cross-referencing the ABI-pin trap of the same class; `docs/ops/git-release.md`'s Gotchas list gained a matching bullet so both traps are discoverable the same way. |
| **Verification** | A full local `gradlew assembleRelease` could **not** be run to completion — blocked by a **pre-existing, unrelated, already-documented** Windows-only CMake object-path-length limit (`ninja: manifest 'build.ninja' still dirty`, native modules `siteed-audio-studio`/`llama.rn`; see § "v0.1.0" above) that has nothing to do with signing and reproduces identically on an unmodified checkout. The documented `subst`-drive workaround was retried and **found not to work** (see the amended § "v0.1.0" row above) — corrected in `docs/ops/git-release.md` too. Verified the actual signing logic instead, which needs project *configuration* but not a native compile: created a throwaway keystore (`keytool -genkeypair`, scratchpad-only) + a temp `keystore.properties` pointing at it, then `gradlew :app:signingReport` — confirmed `Variant: release / Config: release` resolves to the throwaway keystore/alias (`SHA-256: 54:29:E3:44:AE:95:AD:C4:E6:14:40:D8:2F:71:A1:E9:5D:E2:B0:77:B2:24:49:A3:C4:88:93:D2:AC:D8:73:14`), distinct from `Variant: debug`'s cert; removed `keystore.properties` and re-ran, confirming the fallback (`Variant: release / Config: debug`, plus the loud warning text) fires correctly. Additionally signed a minimal placeholder artifact with `apksigner sign` using the exact same throwaway keystore/alias/passwords and ran `apksigner verify --print-certs` against it, independently confirming the identical cert fingerprint end-to-end through the real signing tool (not just Gradle's own report). All temp files (keystore, `keystore.properties`, signed/unsigned placeholder artifacts) removed after; `keystore.properties` was gitignored throughout (confirmed via `git check-ignore`) and never appeared in `git status`. **Not verified:** an actual `gradlew assembleRelease`/`release.yml` run producing a real signed APK — blocked as above; the next tagged release on CI (Linux, where the CMake path issue doesn't occur) is the real acceptance gate for this fix, per `docs/ops/git-release.md`'s own stated CI-only build policy. |
| **`.gitignore` note** | `*.keystore` and `keystore.properties` are already ignored at the **repo root** `.gitignore` (not `apps/mobile/android/.gitignore`, which only has generic Android/IntelliJ patterns) — confirmed via `git check-ignore -v` during this fix. No `.gitignore` change was needed. |

## v0.16 — Keyboard shortcuts, global paste-to-Inbox & undo

Code complete, `bun run typecheck`/`lint`/`test` all green (cargo 194, bun 73, jest 72).
Everything below is **GUI-unverified** — no interactive run was made in the environment
this was built in. `docs/records/user_test.md` § "v0.16" is the acceptance checklist.

| Aspect | Detail |
|---|---|
| **Keymap dispatch** | The global `keydown` dispatcher (`src/lib/use-shortcuts.ts`) is unit-tested at its pure seam (combo encoding, keymap resolution, conflict detection) but the listener itself is not — it needs a real DOM with real focus. Unverified in a running app: that `Alt+1..6`/`Ctrl+,` actually navigate, that `Ctrl+N` from the Board lands on Notes with a new note selected, and that the rail's active highlight follows a keyboard navigation the same way it follows a click. |
| **Editable / modal guards** | `inEditable()` (INPUT/TEXTAREA/SELECT/`isContentEditable`) and `modalOpen()` (`[data-radix-focus-guard], [role="dialog"][data-state="open"]`) are both **selector-based assumptions about Radix's rendered DOM**, asserted from the component source rather than observed. If a future `shadcn add dialog` changes those attributes, the guard degrades silently — the symptom would be `Alt+1` navigating out from under an open confirm dialog. Worth an explicit check during the manual pass (`docs/records/user_test.md` § v0.16 steps 7 and 10). |
| **Tiptap coexistence** | The claim that `Ctrl+Z`/`Ctrl+V` inside a note reach ProseMirror and *not* the global handlers rests on `allowInEditable` being unset for those two actions plus the paste listener's own editable bail-out. Not observed against a live editor. This is the highest-value thing to verify manually — silent breakage here would mean losing an in-progress edit's undo history. |
| **Undo across an unmount** | An undo entry pushed by `Board` closes over `Board`'s `setPositions`/`setBoxPos`/`setMember`. If `Ctrl+Z` runs while `Board` is unmounted the DB write still happens and those setters no-op; `Board` re-seeds `positions`/`member` from the DB on mount, so it should self-correct. Route-tagging (D4) makes this hard to reach at all — you'd have to be on a route that shares an entry's tag without the pushing screen being mounted — but it isn't reachable from a unit test either. |
| **`create.box` / `create.bookmark` off-Board** | Both are Board-only (there's no viewport to spawn into elsewhere) and show an explanatory toast rather than doing nothing when pressed from another screen. Deliberate; the Settings row also says "Only on the Inbox board". Unverified that the toast reads sensibly in context. |
| **`comboRejection`'s reserved list** | Hand-picked (`Escape`/`Tab`/`Enter`/`Ctrl+C`/`Ctrl+X`/`Ctrl+A`/`Ctrl+V`/`F5`) rather than derived from anything. It is certainly incomplete — e.g. `Ctrl+W`, `Ctrl+R`, `F11`, `Alt+F4` are all bindable today and would be shadowed by (or would shadow) the webview/OS. Left deliberately narrow for now: over-blocking is more annoying than under-blocking, and a bad binding is one "Reset all to defaults" away. |
| **Non-QWERTY / non-Windows layouts** | Letter and digit tokens come from `e.code` (position-based, so caps-lock- and layout-safe), but punctuation comes from `e.key` — so `Ctrl+,` on a layout where comma sits elsewhere will bind to whatever character that physical key produces. Consistent (the same function encodes both the rebind capture and the dispatch), but the *displayed* combo may not match the keycap. Only testable on a non-US layout, which wasn't available. |
| **Mac modifiers** | `eventToCombo` emits `Meta` for ⌘ and `formatCombo` is currently an identity function, left as an explicit seam. Defaults are all `Ctrl+…`, so on macOS they'd want ⌘. Not a live concern — desktop is Windows-only for v1 (ADR-0009) — but the seam is where a future Mac pass goes. **✅ Done 2026-12-25 (macOS port):** `shortcutsFor(mac)` turns the defaults into ⌘ and `formatCombo` draws ⇧⌘N. Seen on a Mac. |

## v0.16.1 — Voice memo titles, duration & audio playback

Code complete, `bun run typecheck`/`lint`/`test` all green (cargo 196, bun 78, jest 72).
Everything below is **GUI-unverified** — no interactive run and no attached Android
device in the environment this was built in. `docs/records/user_test.md` § "v0.16.1" and
`docs/records/mobile_test.md` § "v0.16.1" are the acceptance checklists.

| Aspect | Detail |
|---|---|
| **The migrations run once, on real data** | Both `0005_voice_memo_title.sql` and mobile's `MIGRATION_5` are unconditional `UPDATE`s over existing rows, and neither was run against a Vault that actually contains legacy memos — the Rust test inserts its own fixtures and re-runs the statement, which proves the `GLOB` predicate but not the upgrade path. The failure mode if the `GLOB` is wrong in either direction is asymmetric: too broad clears a title the user typed (unrecoverable — no undo covers a migration), too narrow just leaves a memo showing its old placeholder, fixable by renaming it. Worth eyeballing the memo list right after the first launch on the upgraded Vault. |
| **Mobile migration is untested at all** | Mobile's migration runner is `op-sqlite` (JSI-native, deliberately outside the jest suite per the testing conventions), so `MIGRATION_5` has no automated coverage — only the desktop twin of the same statement does. It also runs on a DB that may still be mid-sync. |
| **Nothing regenerates a missing `ai_title` on the phone** | Clearing `title` on a legacy memo whose mold step never ran (models not downloaded at the time, or a `:failed` stage) leaves it displaying the bare type label "Voice memo" until the desktop's `enqueue_backlog` fills `ai_title` in and the phone pulls it. Deliberate — mobile's pipeline queue only picks up rows with a `pending_pipeline` stage, and re-queuing every untitled memo would re-run whisper on audio that's already been transcribed and deleted. |
| **`RenameTitleDialog` is the app's first RN `Modal`** | There was no dialog primitive on mobile to reuse, so its layering, keyboard avoidance (`KeyboardAvoidingView`, iOS `padding` / Android's native resize), backdrop (`bg-overlay`) and `autoFocus` behaviour are all unobserved. Most likely rough edge: the keyboard covering the input on a short Android screen. |
| **Rename → sync round trip** | Mobile renames go through `patchLocalObject` (`needs_push=1`) and then a best-effort `runSync()`; the desktop's LWW check is server-side. Unverified end-to-end that a phone rename lands on the desktop card, and that the reverse (desktop rename, phone pull) doesn't get clobbered by the phone's own pending push. |
| **Long-press is the only rename affordance on mobile** | No visual hint beyond an `accessibilityHint`, and it's absent from the Stream tab (a memo's bubble there is a state readout, not a title row). If it turns out to be undiscoverable, the fix is a trailing "⋯" on the row, not a different gesture. |
| **`duration_ms` has no backfill** | Every memo recorded before this build shows no length anywhere — the column is NULL and stays NULL. Re-deriving it would mean decoding each stored AAC file, which isn't worth it for a display-only value, but it does mean the Timeline/card/Inspector look inconsistent across the upgrade boundary until old memos age out. |
| **Duration is the recorder's number, never re-checked** | It comes from `useMemoRecorder`'s `durationMs` (audio-studio's own count) and is written once at capture. Nothing validates it against the encoded file, so if audio-studio ever reports a wrong length — or a recording is truncated after the fact — the displayed duration and the actual playback length disagree silently. The desktop `<audio>` element uses its own decoded duration for scrubbing, so a mismatch would show up there first. |
| **Mobile audio player is unrun** | `components/ui/audio-player.tsx` is new and expo-audio's `useAudioPlayer`/`useAudioPlayerStatus` have never executed in this app (the dependency was only ever used for `getRecordingPermissionsAsync`). Unverified: that a `file://` URI from `ensureAttachmentDownloaded` loads at all, that `status.currentTime` ticks often enough for the progress bar to look smooth, that playback survives scrolling the memo off-screen (the `FlatList` may unmount the bubble mid-play), and that two memos can't play over each other — there is no global "one player at a time" coordinator, so tapping play on a second bubble probably starts both. |
| **Audio downloads now widened to voice memos** | The Stream's lazy-download query used to cover images only; it now covers images + voice memos, so opening the Stream on a phone that has pulled many desktop-side memos will fetch every one of their AAC files. Small (64 kbps) but not free, and there's no "download on play" deferral. |
| **Desktop `<audio>` under the asset protocol** | Playback relies on `convertFileSrc` + the Tauri asset scope, the same mechanism that silently broke image previews on Windows in v0.15 (mixed path separators vs the scope glob). The v0.15 fix is shared code so this should inherit it, but audio has never actually been loaded through that path — a scope failure would look like a player that renders and refuses to play. |
| **No playback anywhere but the Inspector / Stream bubble** | Desktop: the Board card shows the duration but has no play button (double-click still hands the file to the OS player); the Timeline/Folders/Search rows show nothing. Mobile: the Timeline row shows duration only. Deliberate — one player per app to verify first. |
| **Desktop rename is Inbox-only** | The card context menu on the Board got **Rename**; the Folders screen's content rows and the Inspector did not (the ask was the Inbox). Notes are excluded there deliberately — `titleFor` derives a note's card title from the document's first heading, so a stored `title` wouldn't show. |

## v0.17 — Custom Canvas

Sub-phase **(a) is code complete**: the `<CanvasSurface>` extraction (Commit A), the
`canvasView.ts` math seam (Commit B), migration `0007_custom_canvas.sql` + its runner fix,
the shared types, the five Rust commands, `screens/CustomCanvas.tsx`, the nav stack +
breadcrumbs, the live card preview, the scoping fixes, and recursive delete/restore.
Sub-phases **(b) ink/arrows and (c) link previews are not started**; their ADRs (0021, 0022)
are reserved, not written.

`bun run typecheck`/`lint`/`test` all green. Everything below is **GUI-unverified** — nothing
in v0.17 has been clicked through in a running app, and no Android device was attached. That
caveat is unusually load-bearing this phase: the refactor's entire ship-it-alone strategy
rests on a manual sweep that hasn't happened (the "Commit A's Inbox regression sweep" row).

| Aspect | Status | Detail |
|---|---|---|
| **`PRAGMA defer_foreign_keys` does NOT protect a table rebuild — the plan's prescribed procedure would have destroyed data** | ✅ Fixed (runner), **the single most valuable finding of the phase** | `docs/plans/v0.17-custom-canvas.md` §4 landmine (a) prescribed `PRAGMA defer_foreign_keys = ON` to survive `DROP TABLE objects`. That is wrong, and it was **proven wrong empirically, not reasoned about**: `DROP TABLE` performs an implicit `DELETE FROM`, and that DELETE **fires every `ON DELETE CASCADE` pointing at the table**. A probe run with `defer_foreign_keys = ON` took `object_tags` and `attachments` from 1 row to 0 — and *then* still failed with `FOREIGN KEY constraint failed`. `defer_foreign_keys` defers constraint *checking*, not referential *actions*; the two are unrelated mechanisms. On a real Vault this is silent, permanent loss of the entire tag / attachment / relationship graph, committed by a migration that appears to succeed. The correct fix (SQLite's own documented procedure for "other kinds of table schema changes") had to go in the **runner**, because `PRAGMA foreign_keys` is a documented no-op inside a transaction and `run_migrations` wraps every file in one: `db::run_migrations_to` now sets `foreign_keys = OFF` *outside* the transaction, applies the migration, runs `pragma_foreign_key_check` and fails the migration (rolling back, leaving the Vault on the previous version) if anything is orphaned, commits, then restores `foreign_keys = ON` **even on failure** — a long-lived connection left with FKs off would silently disable every cascade in the app. **This now applies to all migrations, not just 0007.** Any future rebuild inherits it; any future migration written against the old assumption is wrong. |
| **`objects.type`'s CHECK was removed, not widened** | ⚪ Deliberate (ADR-0004 Revision) | Adding the 15th Object Type meant rebuilding a 22-column table with 8 FK dependants, 4 indexes and 3 triggers feeding a rowid-keyed external-content FTS index — on desktop **and** mobile in the same release. Rather than re-run that risk for every future type, the CHECK is gone and enforcement moved to `commands/objects.rs` (`OBJECT_TYPES` + `validate_object_type`, called by **both** write funnels, `insert_object` and `upsert_object_core`). This is **strictly more coverage than before**: Rust types `type` as a bare `String` and the shared TS `ObjectType` union is compile-time only, so `POST /objects` from the phone previously reached SQL with no runtime guard except that CHECK. The residual risk is drift — the Rust const and the TS union are now two hand-maintained lists with no compiler link between them; both carry a cross-reference comment, and that is the whole mitigation. `canvases.kind` and `sync_jobs.job_type` keep their CHECKs (closed sets, no network exposure). |
| **Commit A's Inbox regression sweep is UNVERIFIED, and it gates everything else** | 🔍 Open | `Board.tsx` went 965 → 610 lines and `board.css` 200 → 48, with pan/zoom/drag, the card body, the context menu and file-drop moved into four new files. Class names were kept identical specifically so the visual diff is provably zero — but "provably zero" is an argument, not an observation. The plan (§6) made this sweep a **gate**: Commit A ships alone and gets clicked through *before* anything else touches those files, so that a later Inbox regression is attributable to one commit rather than to a 900-line rewrite. **That gate was not honoured** — the rest of sub-phase (a) landed on the same files in the same session, so the attribution benefit is already partly spent. Run `docs/records/user_test.md` § v0.17 Part A item 1 (every §v0.3 and §v0.15.3 row, re-run) before Part B regardless; if something is broken there it is far more likely the extraction than the feature. Highest-risk specifics: the non-passive wheel listener (zoom-to-cursor), the merge-not-clobber position effects, and the centre-based `hitTestBox` that decides drag-into-box. |
| **Nothing in v0.17 has been seen in a GUI** | 🔍 Open | The standing repo caveat, restated because this phase is unusually easy to mistake for verified: the migration has real tests, but they run against a temp `TestVault`, not an upgraded Vault with a person's data in it. The extraction has a typecheck and a lint pass, neither of which can see a wheel event. |
| **The migration has never run on a real Vault** | 🔍 Open | Six new Rust tests cover the ways the `objects` rebuild can fail *silently* (column round-trip across all 22 columns, FTS survival + re-index on a post-migration UPDATE, `foreign_key_check` clean, rowid preservation, the new kind/type values accepted) — built by constructing the real pre-migration state at `user_version` 6 via the new `TestVault::at_version`/`migrate_to` seam and stepping forward. What they cannot cover is scale and mess: a Vault with thousands of rows, orphaned edges from earlier hard deletes, or a half-synced state. **Back up the Vault folder before first launch on this build.** |
| **`COLS` names 19 of `objects`' 22 columns** | ⚪ Documented | `embedded_hash`, `embedded_hash_image` and `content_text` are DB-internal and never cross IPC, so they are absent from `COLS` (`commands/objects.rs`). The migration's copy lists all 22 explicitly for exactly this reason: a `COLS`-derived copy would have dropped them, forcing a full re-embed of the Vault (both hashes) and emptying the FTS index (`content_text`) — neither of which throws. The plan's own count (21 columns / 18 in `COLS`) was stale. |
| **Rowids had to be copied explicitly** | ⚪ Documented | `fts_objects` is external-content FTS5 keyed on `objects.rowid`, and `search/mod.rs` joins `objects.rowid = fts_objects.rowid` directly. A rebuild that let SQLite reassign rowids would leave search silently returning the *wrong rows* for every pre-migration Object — the index would be internally consistent and externally wrong. The `INSERT ... SELECT` names `rowid` first on both sides, the three triggers are recreated verbatim, and `INSERT INTO fts_objects(fts_objects) VALUES('rebuild')` runs afterwards. |
| **Mobile `MIGRATION_7` is never executed by a test** | 🔍 Open | Mobile's migration runner is `op-sqlite` (JSI-native, deliberately outside the jest suite per the testing conventions), so no test runs the statements against a real DB. `src/db/migrations.test.ts` closes as much of that gap as is closeable without native mocking — it asserts *pure invariants over the exported SQL strings* (every column present and in matching order on both sides of the `INSERT ... SELECT`, rowid copied, triggers recreated), which is exactly the class of failure that would otherwise be silent. What remains unproven is behaviour: that it runs cleanly on a real device DB, mid-sync, at size. Mobile's `objects` also carries local-only columns the desktop twin doesn't (`pending_pipeline`, `wav_path`, `draft_tags`, `needs_push`) — the list is mobile's own, not a copy, so the desktop tests don't transfer. `docs/records/mobile_test.md` § v0.17 items 1–3 (sync loop doesn't error; tags survive; attachments survive) are the real check, and they are this finding's blast radius on the phone. |
| **`sync/mod.rs`'s `materialize` was a real leak, contrary to the plan** | ✅ Fixed (code), **GUI-unverified** | The plan's §7.2 table marks `materialize`'s box-geometry calls "transitively inbox-scoped ✅". They were not: `materialize` calls `ensure_box_fits`, which counted and bounded a Collection's members by `primary_collection_id` with **no canvas predicate** — so a Custom Canvas child filed into an Inbox Collection would have inflated that Collection's Inbox box, and a child at a far-out position on its own canvas would have stretched the box to enclose a point that isn't on the Inbox at all. `ensure_box_fits` now takes the Inbox id and both of its floors filter on it; `place_object_in_box_core` early-returns for a non-Inbox object (`is_on_inbox`). The plan's table is amended in place — do not re-derive scoping from the ✅ marks in it. |
| **`delete_object` had no `_core` split** | ✅ Fixed | Recursive soft-delete of a Custom Canvas and its children has to happen in **one** transaction, and every other command that needed that has a `*_core(conn, …)` inner function to call; `delete_object` was a Tauri command straight through. Split out as `delete_object_core`, which the recursive pass in `trash.rs` now drives. |
| **`purge_one` would have orphaned a `canvases` row** | ✅ Fixed | Hard-deleting a `custom_canvas` host cascades `object_ext_canvas` away (FK), but nothing cascades in the `objects → canvases` direction — leaving a canvas with no host, exactly the state `object_ext_canvas.canvas_id`'s UNIQUE constraint exists to make impossible. `purge_one` now deletes the hosted `canvases` row explicitly. |
| **Recursive delete is one confirm click over an unbounded subtree** | 🔍 Open | Trashing a Custom Canvas soft-deletes every child (and every nested canvas's children), stamped with the host's own `deleted_at` so Restore brings the exact same set back. `TrashCanvasDialog` states the child count for precisely this reason. Unverified in a GUI: that the count is right before you confirm, and that Restore really returns every child to the same canvas at the same position. This is the one v0.17 action that can destroy a lot of work in a single click. |
| **`TestVault` always migrated to head** | ✅ Fixed | The plan's §13 rebuild tests were literally unwritable as specified: every test DB comes from `db::open`, which migrates to `LATEST_VERSION`, so there was no way to construct pre-migration state. Added `TestVault::at_version(n)` / `migrate_to(n)` on top of a new `db::run_migrations_to(conn, upto)`. Nothing in the app calls it with anything but `LATEST_VERSION` — it exists for tests, and it is the reason the six migration tests are real rather than tautological. |
| **Inline Tiptap cards on a canvas are an unmeasured perf question** | 🔍 Open | A text card on a Custom Canvas is a real `note` Object rendered with an inline editor. N mounted ProseMirror instances on one pannable surface has never been measured here — the mitigation is to mount the editor only on focus and render a static snippet otherwise, and whether that's actually what happens under a fast pan with ~40 text cards is unverified. Symptom to watch for: pan/zoom going choppy as a canvas fills up. |
| **`'fetch_link_preview'` is a declared job type with no producer and no consumer** | ⚪ Deferred by plan | Pre-declared in `0007` so sub-phase (c) needs no second `sync_jobs` rebuild. Until then it is a value nothing enqueues and nothing drains. Harmless, but it will read as dead schema to anyone auditing the job queue — same category as `search_canvas_members`, and noted here so it isn't "cleaned up". |

### v0.17 — post-implementation stress test (2026-07-27)

An adversarial read of the finished phase, done *after* the suite was already green.
Everything below was found by reading the code, not by a failing test — which is the
point: the suite covered the Rust core well and the UI read path not at all. All four
are fixed, each with a regression test where a test can reach it.

| Issue | Status | Detail |
|---|---|---|
| **A todo card's checkbox could never render ticked** | ✅ Fixed | `TodoCard` reads `extTask.status`, but `list_canvas_objects_core` builds rows through `row_to_object`, which hard-codes `ext_task: None` — v0.15 Part A2 populated that field *only* on the `GET /objects` sync-pull payload. Ticking the box wrote `object_ext_task.status = 'done'` correctly and the card redrew unticked, on that render and after every relaunch, so it read as a persistence bug rather than a rendering one. `list_canvas_objects_core` now attaches ext-task rows through the same batched `ext_tasks_for_objects` helper `list_since_core` uses (one extra query per canvas, not per card). Test: `v0_17_list_canvas_objects_attaches_task_status`. **This is the exact step `docs/records/user_test.md` §v0.17 asks you to check** — it would have failed. |
| **A Custom Canvas could not be opened from Search, Timeline, Folders, or Ctrl+K** | ✅ Fixed | All four gate navigation on `type === 'note' \|\| 'canvas_drawing'`; a `custom_canvas` row fell through to "select in the Inspector" (Search/Folders) or to nothing at all (Timeline). Exit criterion 4 and the "Search reach" checklist row both assert you can navigate in from Search, so both were unmet. `onOpenCanvas` is now threaded from `App.tsx` through all four. |
| **A separately-trashed child became unreachable in the Trash** | ✅ Fixed | `list_trash_core` hid any row whose canvas had a trashed host. Trash a note on canvas C, *then* trash C: the note vanished from the Trash list (host trashed) **and** from `list_canvas_trash_children` (which filters on the host's `deleted_at`, and the note's is earlier). The row existed, was restorable by no UI path, and would have been purged at 15 days. The filter now hides exactly the rows the host's Restore will bring back (`AND h.deleted_at = o.deleted_at`) — `delete_object_core` stamps one timestamp across the whole subtree, so that set is precisely the recursive delete. Test: `v0_17_separately_trashed_child_stays_visible_in_trash`. |
| **Cards never moved when the server repositioned them** | ✅ Fixed | `CanvasSurface`'s `positions` map was seed-once (`if (!m.has(id))`), inherited verbatim from `Board.tsx`. So a **Sync pass — whose entire job is re-gridding cards into their boxes — changed nothing on screen** until the component remounted. v0.15.3 hit the identical bug with box bounds and fixed it by re-syncing every refetch, but cards can't overwrite blindly: that would snap a just-dragged card back during the window between the drag ending and the position write landing. The reconcile now adopts a server position only when the *prop value itself* changed since last observed (a stale refetch returns the old value → keep the optimistic one), and never for a card under an active drag. Pre-existing since v0.3, surfaced here because the extraction put it under scrutiny. |

Two smaller things left open rather than changed, both flagged deliberately:

- **`＋ Canvas` on the Inbox does not auto-file into a Collection box**, while every other create path does (v0.15.3) and *dragging* a canvas card into a box still files it. Not filing is the right call — a canvas is a container, not a filable item — but the asymmetry is now a decision on the record rather than an accident.
- **`create_custom_canvas` enqueues `embed_text` / `embed_image` / `title_summary`** via `insert_object`, for a host Object that has no content by construction. The jobs find nothing and complete, so this is three wasted queue rows per canvas, not a correctness problem.

---

## v0.18 — Memo View (desktop)

Code complete: `screens/MemoView.tsx`, `components/AudioPlayer.tsx` + `audio-player.css`,
`contentBlocks` exported from `lib/tiptap.ts`, the `memo` route on v0.17's nav stack, and
the six open-an-Object paths re-pointed. No schema change, no new Rust, no new IPC command —
this phase only reads data that already syncs.

`typecheck`/`lint` green; cargo 220 / bun 88 / jest 79 pass. Everything below is
**GUI-unverified** — nothing in v0.18 has been clicked through in a running app. That
compounds with v0.17's identical caveat: this screen is reached from `Board.tsx` and
`CustomCanvas.tsx`, neither of which has been run either.

| Aspect | Status | Detail |
|---|---|---|
| **The transcript was never visible on the desktop, and that wasn't recorded anywhere** | ✅ Fixed | The phone has written a memo's transcript into `objects.content` since v0.12 and pushed it; the desktop indexed it for search and showed it to nobody. `snippetFor` returns `""` for any type that isn't a note, so the card was blank, the Inspector had no content section, and a double-click fell through `openObject`'s `attachmentPath` arm to `openPath` — i.e. the app's answer to "what did I say" was "here's the file, ask your OS". This was not in KNOWN_ISSUES, `docs/records/user_test.md` or the roadmap as a gap; it was invisible because every surface degraded quietly. Worth remembering as a class: a fallback chain that ends in "do something plausible" hides a missing feature better than an error would. |
| **Audio playback still has never run through the asset protocol** | 🔍 Open (inherited from v0.16.1) | `AudioPlayer` uses `convertFileSrc`, the same mechanism that silently broke image previews on Windows in v0.15 (mixed path separators vs the Tauri asset-scope glob). v0.16.1 shipped a player nobody pressed play on, and this phase replaced that player without ever having seen the original work. A scope failure looks like a transport that renders and refuses to play — `docs/records/user_test.md` § v0.18 step 5 is the check, and it is the single most likely failure in the phase. |
| **Seek depends on a duration the element may not report** | 🟡 Partial | The scrub bar's `max` is the media's own decoded duration when it is finite, else `objects.duration_ms` (v0.16.1), else seeking is disabled and only the position counter moves. A file served over the asset protocol without a usable `Content-Length` can report `Infinity` until fully buffered, so the honest failure is "the bar is dead for a moment", not a bar that lies. Untested against a real AAC: it is possible the fallback never engages, or that it engages and the two lengths disagree visibly (a memo recorded before v0.16.1 has neither number and gets no bar at all until metadata lands). |
| **One-player-at-a-time is a module-level variable** | ⚪ Deliberate, unverified | The Memo View can show its own player *and* the Inspector's player for the same memo, so two transports on one file is the normal case, not an edge case. `AudioPlayer` keeps a module-scoped `activeEl` and pauses the previous element on every `play` — no context, no store, matching `lib/undo.ts`'s reasoning. It also pauses-and-clears on unmount, because `activeEl` holds a reference to a detached `<audio>` and a detached element that was playing **keeps playing** — without that, navigating away mid-memo would have the audio follow you to the next screen. Both behaviours are reasoned, neither is observed. |
| **The transcript is read-only, and that will read as a bug** | ⚪ Deferred by plan | Whisper output has errors in it; wanting to fix a word is the obvious next thing a user tries. It is not a prop on `NoteEditor`: `content` is the input to the embedding + FTS index and to the desktop enrichment pass, and `NoteEditor`'s autosave would additionally run `deriveTitle` over the doc (a memo's `source` is `capture_stream`, not `import`) and **overwrite the memo's title with its first transcript line 600ms after opening it** — the exact bug class v0.16.1 existed to fix. An editable transcript needs its own save path that touches `content` and `content_text` and leaves `title` alone. Tracked in ROADMAP § v0.18. |
| **`contentBlocks` drops empty blocks, so paragraph structure is approximate** | ⚪ Documented | It reuses `summarize`'s flattening (that's the point — one codec, not two), which filters empty blocks. For a whisper transcript, which arrives as one or a few paragraphs of plain text, that's invisible. For a memo whose content was later edited into something with deliberate blank-line spacing, the rendering will close those gaps. Not worth a second walk of the doc until something actually produces structured memo content. |
| **No rail entry is active on the memo route** | ⚪ Deliberate | A memo can be opened from the Inbox, Timeline, Search, Folders or Ctrl+K, so highlighting any one rail item would be wrong four times out of five. v0.17 made the Inbox stay lit for a Custom Canvas because a canvas genuinely lives inside the Inbox; a memo doesn't live anywhere in particular. Back is the orientation cue, not the rail. |
| **Memo View has no rename, no trash, no tags of its own** | ⚪ Scoped out | All three exist in the Inspector or the card context menu, and the Inspector is one click away in the header. If the Memo View becomes where memos are actually managed, a header title you can click to rename is the first thing to add — deliberately not added blind. |
| **The search index would trail an edited transcript** | ⚪ Note for the editable-transcript phase | Nothing here writes, so nothing here is affected today. Recording it because the two apps keep `content_text` (the FTS input) fresh in opposite ways: mobile writes it inline with `content` (`applyTranscript`), while the desktop's `update_object` only re-enqueues `embed_text`, which re-flattens `content_text` when the job **drains**. So an edited transcript would be visibly correct and findable-as-the-old-text until the queue catches up — fine for notes, more surprising for a memo you just corrected a name in. |

### v0.18 — post-implementation stress test (2026-07-27)

An adversarial read of the whole app after the suite was already green, in the same
spirit as v0.17's. Scope was deliberately wider than the phase: the v0.18 diff, then
the HTTP surface, the SQL construction, the asset-protocol path, and the query-cache
invalidation graph. **Everything below was found by reading code, not by a failing
test** — three are fixed with tests, the rest are recorded.

| Issue | Status | Detail |
|---|---|---|
| **`PUT /attachments/:id` wrote arbitrary files outside the Vault** | ✅ Fixed | `put_with_id_core` built `format!("attachments/{id}.{ext}")` and `vault.join`'d it, where `id` is a **raw URL path segment** and `ext` derives from a **raw `Content-Type` header** (`ext_for_mime` falls through to `mime.rsplit('/').next()` for anything unknown, which is every audio type). Neither was validated. `PUT /attachments/..\..\evil` needs no percent-encoding to survive routing and `\` is a separator on Windows; `Content-Type: audio/..\..\x` is the same hole through the other parameter. The write is auth-gated by the bearer token, but the server binds `0.0.0.0` — so on any network the phone can reach, token-in-hand means arbitrary file write with the app's privileges. The two sibling writers (`persist_attachment`, `persist_attachment_from_path`) mint their own UUID and could never hit it, which is precisely why the one caller that takes a client-supplied id was easy to overlook. Now both components go through an **allowlist** `is_safe_component` (alphanumerics/`.`/`_`/`-`, non-empty, never `.` or `..`) — a denylist would have to be right about every platform's separator set, and this only ever has to admit a UUID and a file extension. Test: `v0_18_put_attachment_rejects_traversal_in_id_and_mime`. |
| **`["attachments"]` was invalidated by nothing, anywhere in the app** | ✅ Fixed | `invalidateObjectViews` — the broad "any Object write touches everything" invalidator — listed nine query keys and not this one, and no other call site invalidated it either. Two distinct failures: (1) a **desktop write** that adds an attachment (NoteEditor's paste-an-image, a file import) left every mounted `useAttachments` on the pre-write list; (2) an attachment's *arrival* is normally a **mobile push landing server-side with no client event**, which invalidation can't cover at all. The user-visible shape is the v0.18 Memo View's "No audio synced for this memo yet" staying on screen indefinitely after the audio actually arrived — and the same staleness in the Inspector's audio section and a markdown note's inline images. Only a window blur/focus round trip cleared it (React Query's default `refetchOnWindowFocus`), which is why it would read as "sometimes it just works". Fixed on both axes: the key joins `invalidateObjectViews`, and `useAttachments` gets the same `refetchInterval: 15_000` `useInbox`/`useCanvasObjects` carry for exactly this reason. Safe against the editor: NoteEditor's markdown load is gated by `loadedNoteId`, so a background refetch can't re-run `setContent`. Safe against playback: `AudioPlayer` keys on the `filePath` *string*, not the array, so a refetch that returns identical paths doesn't restart the audio. |
| **`put_with_id_core` didn't `create_dir_all`** | ✅ Fixed | Its two siblings do. `open_vault` self-heals `attachments/` on every open so this is normally masked; it would surface as a bare OS error on a push into a Vault whose folder was removed under the running app. Fixed in the same edit. |
| **The asset-protocol scope turned out to be fine for audio** — the v0.16.1/v0.18 risk row is narrower than written | 🟡 Narrowed | `tauri.conf.json` has `assetProtocol.scope: []`, which reads alarming, but `open_vault` registers `<vault>/attachments` recursively at runtime via `asset_protocol_scope().allow_directory(…, true)` — it has to be runtime, the Vault path isn't known at build time. `csp` is `null`, so there is **no `media-src` to block audio** (a CSP was my first hypothesis and it's wrong). And a memo pushed with `Content-Type: audio/m4a` lands as `attachments/<uuid>.m4a`, a real extension the protocol's mime guess handles. So the residual risk for `docs/records/user_test.md` §v0.18 step 5 is **not** scope or CSP — it is narrowed to whether WebView2/WKWebView decode that particular AAC. Still unrun, but the failure mode to look for changed. |
| **SQL construction is clean** | ✅ Verified, no action | Checked every `format!`-built query in `search/`, `filter.rs`, `commands/`: all interpolate only `COLS`, `?` placeholder runs, and fixed clause fragments — user values always go through `params!`/`params_from_iter`. FTS5 is the interesting one and `sanitize_fts_query` handles it correctly: each whitespace token is wrapped in its own quoted literal with embedded quotes doubled, which neutralises `-`, `:`, `*` and `NEAR` rather than letting a stray `"` throw a parse error at the user. |
| **The API token is compared with `==`** | ✅ Resolved by v0.21 (ADR-0032) — **row corrected 2026-09-15, it had stayed 🔴 Open for three phases after the code it describes was deleted** | The `p == e` this describes no longer exists. There is no single API token any more: `auth_middleware` hands the bearer to `pairing::device_for_token`, which is a SQLite lookup on `token_hash` filtered by `revoked_at IS NULL` (`pairing.rs:319`). Kept as history because the original wording is what a search will find. Original text: `auth_middleware` does `p == e` on a 32-byte hex token, so comparison is not constant-time. Over a network, with jitter far exceeding the timing signal, this is close to untestable in practice — recorded for completeness rather than as something to act on before a real fix list. A constant-time compare is a one-line dependency-free change whenever this area is touched again. |
| **The tail of a memo can be un-resumable if the stored duration undercounts** | 🔴 Open (edge) | `AudioPlayer`'s "pressing play on a finished memo replays it" check is `positionMs >= totalMs - 250`, and `totalMs` falls back to `objects.duration_ms` when the element reports a non-finite duration. If the stored length is *shorter* than the real file and metadata never resolves, every play press past that point rewinds to 0. `preload="metadata"` normally resolves `mediaMs` before any play, so this needs a source that never reports a finite duration — but it's the concrete failure behind KNOWN_ISSUES' more general "the two lengths disagree" row. |
| **Playback speed resets to 1× on every mount** | ⚪ Deliberate for now | Reasonable default, but if you listen at 1.5× you re-select it for every memo. It belongs in `config.json` next to `theme` rather than in component state — deferred, not forgotten. |
| **`titleFor` exists three times** | 🔴 Open (drift risk) | `components/ObjectCard.tsx`, `screens/Timeline.tsx` and `lib/search.ts`'s `objectLabel` each implement "what do we call this Object", with slightly different fallbacks. They agree today for voice memos. This is the same class of drift `formatDuration` and `contentBlocks` were centralised to avoid, and it is the next one to collapse. *2026-09-24: it grew, and it bit. There are now seven (`ObjectCard.tsx`, `SearchPopup.tsx`, `lib/search.ts`, and `Folders.tsx`, `Search.tsx`, `Timeline.tsx`, `Trash.tsx`), and v0.30.4 found five of them showing a markdown note's raw `## ` because each called `summarize` without `contentFormat`. Fixed in each copy; the duplication stands.* |
| **`run_sync` over HTTP bypasses the unreviewed-import gate** | ⚪ Pre-existing, documented in code | `handlers::run_sync` passes `Some(true)`, skipping the review gate `Board.tsx` shows the desktop caller, because the phone has no UI for that dialog. Already commented at the call site; surfacing it here so it's in the issue log too, not only in a comment. |

---

## v0.17.2 — Link previews (sub-phase c)

Code complete: `link_preview.rs` (parse + fetch + apply + the `refresh_link_preview`
command), the `fetch_link_preview` drain phase, `BookmarkCard` + its CSS, the card
menu entry, and `config.json`'s `fetchLinkPreviews` switch. **No migration** —
migration `0007` pre-declared the job type a phase early for exactly this, and that
call paid off. ADR-0022 written.

`typecheck`/`lint` green; cargo 229 / bun 88 / jest 79. **GUI-unverified**, and
additionally **network-unverified**: no fetch has ever run against a real site from
this build.

| Aspect | Status | Detail |
|---|---|---|
| **No real URL has ever been fetched** | 🔍 Open | The parser is unit-tested against hand-written HTML, which proves it reads the tags it was shown and nothing about the pages you'll actually paste. Real-world HTML is where this will break: sites that put OG tags below 64KB of inlined CSS, ones that serve tags only to a browser user agent, ones behind Cloudflare that 403 anything unrecognised, and SPAs whose `<head>` is empty until JS runs (a fetch can never work on those — that's not a bug to fix, it's the shape of the approach). `docs/records/user_test.md` § v0.17.2 asks for a spread of hosts precisely because one working YouTube link proves very little. |
| **The `<meta>` scan is not an HTML parser and never will be** | ⚪ Deliberate (ADR-0022) | It string-scans for `<meta …>` and `<title>`. It will be fooled by a `<meta>` inside a comment, inside a `<script>` string, or by exotic attribute quoting. The cost of every one of those is a missing or wrong thumbnail on one card, which is why a DOM dependency isn't worth it. One subtlety is load-bearing and tested: the lowercasing must be `to_ascii_lowercase` (length-preserving), because `to_lowercase` on e.g. 'İ' changes the byte length and would shift every offset after it, slicing garbage out of the original string on any non-ASCII page. |
| **`fetchLinkPreviews` gates the drain, not the enqueue** | ⚪ Deliberate | Jobs are queued for every pasted bookmark regardless of the switch; the phase is skipped when it's off. Intended, and the nicer behaviour (turn it on later → everything you pasted gets previewed). The visible consequence is that `sync_jobs` accumulates pending rows while it's off — the same steady state as a model-dependent phase whose model isn't installed, and `pending_jobs_count` will include them. |
| **A no-metadata page marks the job done, not failed** | ⚪ Deliberate | A page with no OG tags and no `<title>` is a *successful* fetch that found nothing; retrying finds the same nothing twice more and burns the attempt budget. Transport/HTTP errors do count as failures and retry up to `MAX_ATTEMPTS`. Consequence: a site that was briefly serving a blank shell gets one shot, and the manual "Fetch preview" is the recovery. |
| **Fetching is sequential and inside the drain** | 🟡 Partial | `LINK_PREVIEW_BATCH` is 4, and each fetch is up to a 10s timeout plus an image download. Four dead hosts in one pass means ~40s of the drain spent waiting on the network before embeddings start. Fine at personal scale, visibly wrong if a hundred links are pasted at once; the fix (if it ever matters) is to run this phase concurrently rather than to raise the batch. |
| **Thumbnails are unbounded in count, bounded in size** | ⚪ Documented | 5MB cap per image, one per bookmark, replaced not stacked on refresh (tested). No global budget on how much Vault disk previews may consume. They are ordinary attachments, so Trash/purge/backup handle them correctly for free. |
| **A preview is a snapshot and will go stale** | ⚪ Deliberate (ADR-0022) | Refresh is manual. Arguably correct for a knowledge Vault — what you saved is what you meant to save — but it will read as a bug the first time a site redesigns and the card shows the old title. |
| **`title_summary` no longer runs for bookmarks** | ⚪ Intended, worth knowing | A bookmark's `content` is its URL, so the generative pass was titling objects from URL strings. `enqueue_enrichment` now skips it for `bookmark` and enqueues `fetch_link_preview` instead. If a preview permanently fails, that bookmark has **no** `ai_title` at all and the card shows the URL — exactly what it did before this phase, but it does mean the two paths are now either/or rather than belt-and-braces. |
| **Path-relative `og:image` values are skipped** | ⚪ Documented | `absolutize` handles absolute and protocol-relative and root-relative; `a.png` returns None rather than being guessed at, since resolving it properly needs a URL parser. Costs a thumbnail on the rare site that does it, never correctness. |

---

## v0.18.1 — Link capture (mobile + desktop parity)

Code complete: `packages/shared/src/link-capture.ts` + 10 tests, mobile `onSendText`,
desktop `inbox-paste.ts`, and a read-only bookmark detail view on mobile. No schema
change, no migration, no new dependency.

`typecheck`/`lint` green; cargo 229 / bun 98 / jest 79. **GUI-unverified on both
apps**, and no Android device has been attached in any environment since v0.11 — so
the mobile half, which is the half that was actually broken, is the less verified one.

| Aspect | Status | Detail |
|---|---|---|
| **The comment lives in `title`, not a field of its own** | ⚪ Deliberate, revisit if it bites | The honest shape is `object_ext_bookmark(object_id, comment, description, site_name)`, matching `object_ext_task`/`_contact`/`_canvas`. It costs desktop migration `0008` **and** mobile `MIGRATION_8` in the same release — the exact cost that deferred `og:description` one phase earlier, for a field that renders correctly in `title` today (mobile's bookmark bubble already draws `title` bold with `content` muted beneath; the desktop card reads `title ?? aiTitle ?? url`). The tell that this was the right call for now: the two consumers *compose* — your comment beats the site's own headline, which is the precedence you want. The tell that it's wrong later: a comment long enough to be prose, which will render as a truncated title in every list row. Graduating is a data move (`UPDATE … SELECT title`), not a redesign. |
| **Two or more URLs in one message stay a Note** | ⚪ Deliberate | A Bookmark's `content` is a single URL; picking the first and discarding the rest would silently lose data, and a message listing links is a note *about* them. Unverified against how it feels in practice — if sending two links at once is common, the answer is probably N Bookmarks, not a Note. |
| **A scheme is required** | ⚪ Deliberate | `example.com is down` and `rewrite it in Node.js` must not become Bookmarks, and no TLD-guessing rule separates those from a real bare host. Cost: pasting `www.foo.com` (no scheme) leaves a Note. Mobile share sheets essentially always include the scheme, so this should be rare — worth re-checking against real usage. |
| **Trailing-punctuation stripping is heuristic** | 🟡 Partial | `https://x.test/a.` → the trailing `.` is stripped, because `openUrl` on it fails in a way that reads as a broken link. A closing paren is restored when the URL has an unmatched `(` (Wikipedia's `Mercury_(planet)` — tested). Still wrong for a URL genuinely ending in `!` or `'`, which exist but are vanishingly rare next to "someone ended a sentence". |
| **No test drives mobile's `onSendText`** | 🔍 Open | The parser is unit-tested in `packages/shared`; the *branch* that calls it lives in `app/(tabs)/index.tsx`, which imports `op-sqlite` transitively and is outside the jest suite per the testing conventions. So "a link actually becomes a `bookmark` row on the phone" is verified only by `docs/records/mobile_test.md`. This is the same seam every mobile DB write has, but worth naming here because it's the whole point of the phase. |
| **The mobile bookmark detail is new UI nobody has seen** | 🔍 Open | `BookmarkDetail` replaces what used to be a tentap editor. Unverified: that `Linking.openURL` opens the browser from inside the app, that the title field above it still saves the comment on blur, and that a `website`-type Object (which shares the branch) looks right. |
| **Existing link-Notes are not migrated** | ⚪ Documented | Every URL captured on the phone before this build is still a `note` whose body is a URL. Nothing converts them, and nothing will — a heuristic re-type of existing user data is a worse risk than a few legacy Notes. New captures only. |
| **Desktop paste behaviour changed, not just mobile** | ⚪ Intended, worth watching | Pasting "see this https://x.test" on the desktop used to make a Note and now makes a Bookmark with "see this" as its title. That is the point, but it is a behaviour change to a path that was working, and it's the one thing here that could annoy rather than help — flagged so a "my pasted text became a bookmark" report is recognised rather than debugged from scratch. |

---

## v0.18.2 — Bookmark comments + mobile keyboard

Two unrelated things in one phase because both were reported together.

**(a) The comment correction.** v0.18.1 put a link's comment in `objects.title`,
reasoning that "your words about a link" and "the link's name" were close enough.
They are not: a title names a thing, a comment is a remark *about* it, and they have
to be visible at the same time. Corrected with the extension table that phase
explicitly deferred — desktop migration `0008` + mobile `MIGRATION_8`, shipped
together.

**(b) The Stream keyboard.** Unrelated bug, no schema involvement.

`typecheck`/`lint` green; cargo 231 / bun 98 / jest 82. **GUI-unverified on both
apps**, and no Android device has been attached in any environment since v0.11 —
which is a problem for (b) specifically, since it is a fix to Android keyboard
behaviour that has never run on Android.

| Aspect | Status | Detail |
|---|---|---|
| **I chose `title` in v0.18.1 and was wrong** | ✅ Fixed | Worth recording as a judgement error, not just a change. The reasoning ("a short message about a link *is* a label for it, and it renders correctly in every existing surface") was true about the common case and false about the concept — it only held while comments stayed short, and it made a rename and a remark destroy each other. I had flagged the extension table as the "honest shape" and then argued myself out of it on cost. The cost was real; it was also one migration on a table that didn't exist yet, which is the cheap kind. |
| **Two migrations must ship in the same release** | 🔍 Open, load-bearing | Desktop `0008` and mobile `MIGRATION_8` are independent (neither pulls from the other), so a version skew degrades rather than wedges: an old phone simply never sends or stores `comment`, and the desktop's COALESCE means it can't blank one. That is *milder* than v0.17's skew risk (which could wedge the sync loop on a constraint failure), but it is still untested across versions. |
| **The comment is attached on three read paths, not one** | ⚪ Deliberate, watch for a fourth | `fetch_one`, `list_canvas_objects_core`, `list_since_core`. This deliberately breaks the `ext_task`/`ext_contact` precedent of "sync pull only", because that precedent is what produced v0.17's un-tickable checkbox. The cost is that a **fourth** reader is easy to add and easy to forget — `list_objects_core` (Notes list, wikilink picker) does *not* attach it today, which is correct because nothing there renders a comment, but it is the next place this can silently be `undefined`. |
| **`undefined` vs `null` on the pull is a real distinction** | ⚪ Documented | Mobile's `upsertFromServer` treats `extBookmark === undefined` as "this payload says nothing" (leave the local row alone) and `{comment: null}` as "cleared". Collapsing those into one falsy check would make every pull from a pre-v0.18.2 desktop silently delete comments. Same class of bug as the `tags !== undefined` guard right above it. |
| **No test drives the mobile write path** | 🔍 Open | `MIGRATION_8`'s SQL is asserted (3 new jest tests) and desktop's round-trip is covered by 2 new Rust tests, but `setBookmarkComment`/`createCapture` run through op-sqlite and are outside the jest suite per the testing conventions. "Typing a comment on the phone persists and pushes" is verified only by `docs/records/mobile_test.md`. |
| **The keyboard fix is a hypothesis about edge-to-edge, verified by nobody** | 🔍 Open | The Stream had no keyboard handling at all and used to work by accident: Android's `adjustResize` shrank the window and the flex layout followed. Expo SDK 54+ enforces edge-to-edge, where the window no longer resizes — that is the stated cause, inferred from the SDK version (`expo ~56`) and the symptom, **not** observed in a debugger. If the real cause is something else (a `softwareKeyboardLayoutMode` default, a tab-navigator quirk), this fix will look right and change nothing. |
| **`keyboardVerticalOffset` is a hardcoded 58** | 🟡 Partial | It is `TAB_BAR_HEIGHT`, now exported from `(tabs)/_layout.tsx` and used by both. The right answer is `useBottomTabBarHeight()`, but `@react-navigation/bottom-tabs` is not a declared dependency of `apps/mobile` — it arrives transitively through expo-router, and bun's flattened `node_modules/.bun/` layout makes reaching for it directly fragile. If the tab bar's height ever changes in one place only, the input bar will sit wrong by the difference. |
| **`behavior="padding"` on Android is unusual** | 🟡 Partial | The common recipe is `padding` on iOS and `height`/undefined on Android. Under edge-to-edge with an **inverted** FlatList, `height` fights the list's content offset, so both platforms use `padding` here. Deliberate, and the most likely thing to need adjusting once someone actually types on a device. |
| **Only the Stream was fixed** | 🔍 Open | Search, Browse and the note title field are also tab screens with text inputs and no `KeyboardAvoidingView`. They were not reported and are not touched. If the edge-to-edge diagnosis is right, they have the same latent bug — worth checking on the same device pass rather than assuming the Stream was special. |

---

## v0.18.3 — Paste dedupe + card placement

`typecheck`/`lint` green; cargo 231 / bun 108 / jest 82 (+10 bun: 6 `freeSpot`,
4 `linkKey`/`sameLink`). **GUI-unverified** — no interactive run happened in the
environment this was built in, and both halves are things you only believe by
watching a card land.

| Aspect | Status | Detail |
|---|---|---|
| **Card height is a guess** | ⚪ Deliberate | `freeSpot` assumes 240×160. Real heights vary (a bookmark with a thumbnail and a comment is taller; a bare task is shorter), and the true height isn't knowable until after layout — one frame too late to choose a spawn point. So a tall card can still be clipped by the card below it. Generous by ~20px rather than tight, which biases toward a visible gap instead of an overlap. The measured alternative (spawn, measure, re-place) trades a one-off nudge for a visible jump. |
| **The 10s spawn memory can block a slot** | 🟡 Partial | `useSpawnPoint` remembers points it handed out for 10s because the `cards` query lags the create. If you create a card and immediately drag it away, its ghost keeps that slot reserved for the remainder of the 10s and the next card lands one slot over. Harmless and self-clearing; the alternative (no memory) is the stacking bug this phase exists to fix. |
| **Dedupe is canvas-scoped, and that is a choice** | ⚪ Deliberate | Decided with the user. The same link on the Inbox and on a Custom Canvas is two cards, on purpose. If "I already saved this anywhere" turns out to be what's wanted, the change is a new Rust query (`find_bookmark_by_url`), not a redesign — `sameLink` is already the shared rule. |
| **A trashed bookmark doesn't count as a duplicate** | ⚪ Deliberate | `list_canvas_objects_core` filters `deleted_at IS NULL`, so re-pasting a link you trashed makes a fresh card rather than silently pointing at a card in the Trash. That is the right default; worth knowing it is a consequence of the read path, not an explicit rule. |
| **Query strings are never folded** | 🔍 Open, by design | `?utm_source=…` makes a link distinct from its clean twin, so pasting the shared version and then the clean version gives two cards. Deliberate: no rule strips tracking params without also eating `?v=` and `?page=`. If this proves annoying in daily use, the fix is a small explicit denylist (`utm_*`, `fbclid`, `gclid`) in `linkKey`, not a general "drop the query". |
| **The dedupe costs an extra IPC read per link paste** | ⚪ Documented | `findLinkOnCanvas` lists the canvas's objects before creating. On a keystroke the user just pressed, on a local SQLite read — not worth optimising, but it is why `pasteToInbox` is no longer a pure "create" path. `defaultSpot` does the same for off-canvas creates. |
| **`revealCard` pans; it does not zoom** | ⚪ Deliberate | If the existing card is off-screen at 0.2× zoom, the board pans to it at that zoom — the card is centred but small. Changing zoom under the user is more disorienting than a small card. |
| **The pulse is CSS-only and untested** | 🔍 Open | `.board-card-flash` is a 1.6s keyframe on `box-shadow` using `--ring`. Nothing asserts it renders, and the pan (`revealCard`'s arithmetic) has no unit test either — it reads `getBoundingClientRect`, so it would need the DOM the rest of `CanvasSurface` deliberately keeps out of `canvasView.ts`. First thing to look at if a duplicate paste seems to do nothing. |
| **Mobile is untouched** | 🔍 Open | The phone still creates a Bookmark per captured link with no dedupe, and its Stream has no canvas placement to stack. `sameLink` is exported from `packages/shared` and ready; nothing calls it there yet. |

---

## v0.18.4 — Box auto-shrink

`typecheck`/`lint`/`clippy` green; cargo 242 (+11) / bun 108 / jest 82.
**GUI-unverified** — the whole feature is a thing you judge by watching a box move.

| Aspect | Status | Detail |
|---|---|---|
| **Re-packing moves cards the user didn't touch** | ⚪ Deliberate, user's call | Offered "tighten around the cards where they are" vs "re-grid then shrink"; the second was chosen. The blast radius is smaller than it sounds: every hand-filed card is pinned (D7) and exempt, so only Sync-placed members move. Still the most likely thing to feel wrong in daily use — trashing one card can visibly re-flow the others. Reverting is a one-line change (skip the re-grid loop). |
| **Undo doesn't restore the re-pack** | 🔍 Open | Ctrl+Z after a drag-out re-assigns the card and re-grows the box, but the *other* members' positions were rewritten by the compaction and stay where the re-grid put them. The undo entry only ever carried one object's position. Restoring the whole layout would mean snapshotting every member's x/y per removal — worth doing only if this proves annoying. |
| **A box can shrink out from under a drag** | 🔍 Open | Drag card A out of a box while the pointer is still over card B: the compaction lands in SQLite immediately, and the refetch redraws B at its new grid slot. Nothing corrupts, but a card can appear to jump mid-gesture. Not reproduced — no GUI run — and the surface's "adopt only when the prop changed" rule is what will decide how visible this is. |
| **The 480×360 floor is duplicated** | 🟡 Partial | `sync/config.rs`'s `MIN_BOX_W/H` and `Board.tsx`'s `BOX_W`/`BOX_H` are the same numbers in two languages, agreeing by comment only. The tokens pipeline is the precedent for generating such a pair, and it is heavier than this is worth today. If one changes alone, a new box will immediately shrink (or refuse to) on its first removal. |
| **Sync does not compact** | ⚪ Deliberate | `materialize` re-grids every member of every box it touches and calls `ensure_box_fits` (grow-only) on the reuse branch, so a Collection that *loses* members during re-clustering keeps its old size until some other removal path touches it. Adding `compact_box` there would re-grid twice in one pass under two different column rules; the honest fix is to make materialize use `compact_box` as its single layout step, which is a bigger change than this phase. |
| **`f64::EPSILON` compare on the write guard** | ⚪ Documented | `compact_box` writes only when the computed size differs from the stored one. The values are sums of integral constants, so exact equality would work; the epsilon compare is there for the day someone introduces a fractional cell size. It does mean a sub-epsilon difference is silently not written, which is the intended reading. |
| **Empty boxes still linger** | ⚪ Unchanged | An emptied box shrinks to 480×360 but is not deleted — Sync's existing empty-Collection cleanup (`collectionsCleaned`) still owns that, on its own schedule. Two mechanisms now act on an empty box; they don't conflict, but "why is my empty box still here" has two possible answers. |

---

## v0.19 — A box owns its layout

`typecheck`/`lint`/`clippy` green; cargo 251 (+9) / bun 114 (+6) / jest 82.
**GUI-unverified.** v0.18.4 was reported not working *in the app* while its own tests
passed — the tests encoded the wrong concept, not wrong arithmetic. Treat a green
suite here as weaker evidence than usual and drive `docs/records/user_test.md` § v0.19.

| Aspect | Status | Detail |
|---|---|---|
| **Existing boxes re-flow once, on first touch** | 🟡 Deliberate, needs watching | Migration 0009 backfills `box_placed = 0` everywhere, so the first add or removal in each existing box re-grids all of its members into the square grid. Nothing leaves its box and nothing is deleted, but a layout you arranged by hand months ago will rearrange itself. The alternative (backfill 1) would have made every existing box permanently un-tidyable, which is the bug. Re-place anything you care about by dragging it where you want inside its box — that sets the flag and it sticks. |
| **The third pin-shaped flag on `objects`** | 🟡 Partial | `pinned` (Sync membership), `list_pinned` (Notes list order), now `box_placed` (position in box). Three booleans that all mean "the user decided something" about different axes. They are genuinely independent, and 0009's header + ADR-0023's table say which is which — but a fourth would be a sign the model needs a rethink rather than another column. |
| **Sync's `materialize` disagrees with `grid_shape`** | 🔍 Open, load-bearing | `materialize` lays every box out at a fixed 4 columns and calls the grow-only `ensure_box_fits`. So a Sync pass can leave a box in a wide-strip shape this release exists to avoid, and the next add/removal will then re-flow it into a square. Two layout engines with different rules on the same boxes. The honest fix is for `materialize` to use `compact_box` as its single layout step; it was out of scope here and is the first thing to do if Sync visibly undoes tidy boxes. |
| **`box_placed` is desktop-only, by design** | ⚪ Deliberate | No mobile migration, not in the sync payload, not on the shared TS type. Correct today (D14 — boxes are an Inbox rendering, mobile has no canvas), and the thing that breaks it is mobile ever growing a canvas. Contrast v0.18.2's `comment`, which had to ship both sides in one release. |
| **The Rust core never exposes `box_placed` to the UI** | ⚪ Deliberate | It is absent from `COLS`/`row_to_object`, so no screen can show "this card is placed" or offer to un-place it. Layout ownership is invisible: you find out a card is placed by watching it not move. If that proves confusing, the cheap fix is a context-menu "Let the box arrange this" that clears the flag. |
| **Undo doesn't restore a layout** | 🔍 Open (unchanged from v0.18.4) | Ctrl+Z after a drag-out re-files the card and re-sizes the box, but the other members were re-gridded and stay put. The undo entry only ever carried one Object's position. |
| **The 1/8 overlap rule is untested against a real pointer** | 🔍 Open | `hitTestBoxByOverlap` is unit-tested at the boundary (30px of a 240px card, corner cases, the zero-area guard), but "does this feel right when dragging" is not something a test answers. It is deliberately forgiving; if cards start filing into boxes you were only dragging *past*, `BOX_CLAIM_FRACTION` is one constant. |
| **A card can be claimed by a box it barely touches, then snap across the board** | 🔍 Open | An eighth of overlap files the card, and filing arranges it into the grid — so a card dropped at a box's far edge can jump to the box's first free slot. That is the intended behaviour (the box owns layout) but it is a large visual movement from a small gesture, and the most likely thing to feel wrong on first use. |
| **`grid_shape` ignores how tall a card actually is** | ⚪ Documented | It reasons in 300×200 grid cells, the same fiction `materialize` and `ensure_box_fits` use. A box of tall bookmark cards with thumbnails will look less square than the arithmetic thinks. Measuring real heights is the same problem `spawn.ts` has (KNOWN_ISSUES § v0.18.3) and has the same answer: not knowable before layout. |

---

## v0.19.1 — Box layout, corrected

`typecheck`/`lint`/`clippy` green; cargo 248 / bun 114 / jest 82. **GUI-unverified.**

Read that with the history in mind: this is the **third** attempt at box sizing, and
the first two also had green suites. v0.18.4 tested the wrong concept; v0.19 tested
rules the user rejected on sight. Tests here certify arithmetic, not judgement —
`docs/records/user_test.md` § v0.19.1 is the only thing that can settle it.

| Aspect | Status | Detail |
|---|---|---|
| **Nominal card heights are still a fiction** | 🟡 Partial | `nominal_card_h` branches on Object Type (image 250, note 120, ...) instead of one flat 200, which is most of the fix. But a real card's height is content-driven — a note with a long snippet, or a bookmark with a thumbnail *and* a comment, can exceed its nominal and overlap the row below. The numbers round up to make that unlikely, not impossible. The exact fix is the client reporting measured heights, which is a bigger change than this correction warranted. |
| **Existing boxes re-flow once** | 🟡 Deliberate | Unchanged from v0.19: migration 0009 backfills `box_placed = 0`, so the first layout pass in each existing box arranges everything in it. Nothing leaves its box, nothing is deleted. Pin whatever you want to keep in place. |
| **Sync now re-flows boxes too** | 🟡 New, watch it | `materialize` calls `layout_box`, which was the point (one engine), but it means a Sync pass re-arranges every box it touches, not just ones you edited. Pinned cards are exempt. If this feels intrusive the fix is to have Sync lay out only Collections whose membership it actually changed. |
| **An unpinned card you drag inside a box snaps back later, not immediately** | 🔍 Open | A plain drag is respected until the next layout pass (an add, a removal, a pin, or a Sync), at which point the card returns to its grid slot. That is the user's stated model — pin it if you mean it — but the delay means the jump arrives detached from the action that caused it. The alternative (snap back on release) is more predictable and more annoying; worth deciding once it has been felt. |
| **A held card can be overlapped by the grid** | 🔍 Open | Pinned cards are laid out *around* only in the sense that the box grows to contain them — the flowing grid does not route around their rectangles. Pin a card in the middle of a box and the next flowed card can land underneath it. Avoiding that needs real collision-aware packing. |
| **`box_placed` and `pinned` can be read apart, and the UI hides that** | ⚪ Deliberate | A card in a box is always `pinned = 1`; the menu and glyph show `box_placed`. So "is this pinned?" has two answers and the UI only ever shows one. Correct for the user (membership pinning is automatic and not a decision they made), but a source of confusion when reading the DB or the sync payload. |
| **Un-pinning a card inside a box also clears `pinned`** | 🔍 Open | `set_pinned(false)` writes both flags, so un-pinning to let the box arrange a card also hands its membership back to Sync, which may re-file it elsewhere on the next run. Probably not what "let the box arrange it" should mean. Not fixed here because the honest fix — keeping `pinned = 1` while a card has a `primary_collection_id` — changes what un-pin means for every other surface too. |
| **`MIN_BOX_W/H` no longer matches `Board.tsx`'s `BOX_W/BOX_H`** | ⚪ Deliberate | A hand-made box is still created at 480×360 (a comfortable drop target) but now shrinks to 288×208 on its first layout pass. That is intended — an empty box you just made and never filled will visibly shrink the first time you use it. |
| **No test drives the Board's pin toggle** | 🔍 Open | `set_pinned` writing both flags and re-laying the box is covered in Rust, but the "which flag does this card's menu read" logic is a TSX expression with no test. It is the one place where getting `pinned` vs `boxPlaced` backwards would look exactly like v0.18.4's bug again. |

---

## v0.19.2 — Mobile composer + pausable recorder

`typecheck`/`lint` green; jest 82 (no new tests — see the first row). **GUI-unverified,
and unverifiable here:** no Android device or emulator has been attached in any
environment since v0.11, and every item below is a visual or gesture claim.

| Aspect | Status | Detail |
|---|---|---|
| **Nothing here is unit-testable, and nothing here is tested** | 🔍 Open | The whole change is layout arithmetic inside RN's renderer, Android caret metrics, and a native recorder's state machine. There is no pure-logic seam to isolate (the `moldParse.ts` trick doesn't apply), so `docs/records/mobile_test.md` § v0.19.2 is the only verification that exists. Read that as the repo's usual warning: a green suite has certified a wrong feature here three times (ADR-0023). |
| **The keyboard offset fix is derived, not measured** | 🔍 Open, most likely to be wrong | `keyboardVerticalOffset = 0` comes from reading RN 0.85's `KeyboardAvoidingView.js:110` and reasoning about what `frame` and `endCoordinates.screenY` mean under Android edge-to-edge — not from watching it on a phone. If the band is still there, the next value to try is the *negative* of the tab bar; if the composer now hides *under* the keyboard, `frame` is full-window after all and the original `TAB_BAR_HEIGHT` was right for the wrong reason. Either way the algebra at the call site says which assumption failed. |
| **Search and Browse were not touched** | 🔴 Open | Only the Stream has any keyboard handling. Search's input almost certainly sits under the keyboard for the same edge-to-edge reason the Stream did before v0.18.2; it was out of scope and is untested. |
| **`includeFontPadding: false` is Android-only** | ⚪ Deliberate | It is ignored on iOS, where the caret was never the problem. The explicit `lineHeight` and the wrapper's padding do the work on both. |
| **The level meter allocates a fresh 26-element array per amplitude bucket** | 🟡 Partial | `intervalAnalysis: 100` means ~10 re-renders a second while recording, each rebuilding the bar array and 26 Views. Cheap in absolute terms, but it is real work on the JS thread for the whole length of a memo. If a long recording gets janky, throttle the slice rather than dropping the meter. |
| **Double-tap on stop lost the memo** | ✅ Fixed | Reported: *"Call to function 'FileSystemFile.move' has been rejected. → Caused by: Destination already exists"*. audio-studio de-dupes the **native** stop — two concurrent `stopRecording()` calls are handed the identical promise and so the identical `rec` — but nothing de-duped the JS work after it, so both callers moved the same file to the same path. One won; the other threw, and `stop` returned null, so that tap produced no Object. Newly reachable in v0.19.2: a dedicated stop button stays live for the 100-500ms the native stop plus two file moves take, whereas the old single mic toggle turned a second tap into a *new* recording. Fixed in three places — `finalizeRef` de-dupes finalisation in `useMemoRecorder` (`stop` and `cancel` share it), `moveOnce` treats "destination exists, source gone" as success rather than an error, and the strip disables + dims while finalising. |
| **`File.move` defaults to `overwrite: false`** | ⚪ Documented | expo-file-system's new API throws rather than clobbering. That is the right default — `overwrite: true` would let a second finalisation quietly destroy the first recording's audio — but it makes every move non-idempotent, which is why `moveOnce` exists. Any new code moving into `memos/` should use it, not `File.move` directly. |
| **A discarded recording is silent** | 🔍 Open | X stops and deletes with no confirmation and no toast. Correct for a mis-tap you noticed immediately, wrong for a ten-minute memo. No undo exists for it — the files are gone. |
| **Pause has no time limit, and neither does recording** | 🔴 Open | A recording left paused holds the mic session (and the audio focus) indefinitely; nothing here stops it, warns, or auto-finalises. `MEMO_TARGET_MS` (2 min) has been declared in `useMemoRecorder` since v0.11 and is still enforced by nothing. |
| **Backgrounding the app mid-recording is undefined** | 🔍 Open | Untested before this change and untested now, but pause makes it much more likely to happen — a paused recording is exactly the state you leave the app in. Whether audio-studio survives the app going to background, and whether the strip comes back showing the right elapsed time, is unknown. |
| **`durationMs` across a pause is the recorder's, unverified** | 🔍 Open | The strip and the stored column both read `studio.durationMs`. Whether that excludes paused time (it should) has not been checked against a real clock. If a memo's stored duration is longer than its audio, this is why. |

---

## v0.19.3 — Sync status dot

`typecheck`/`lint` green; `tokens:check` ok; jest 91 / bun 114. **GUI-unverified** —
no Android device attachable here. `deriveSyncHealth`'s precedence is tested; nothing
about how the dot *looks* is.

| Aspect | Status | Detail |
|---|---|---|
| **The status is now invisible until you look for it** | 🟡 Deliberate, the main tradeoff | A red banner was impossible to miss; a 10px dot is easy to. That was the point — an always-on error strip stops being read — but the failure mode flips from "nagged into ignoring it" to "never noticed sync broke". Nothing notifies. If captures start silently piling up, the answer is probably a toast on the *transition* into `failed`, not a return to the banner. |
| **Four colors, and only three were asked for** | 🟡 Watch it | Amber `pending` was added because a green dot with twelve unsent captures is a lie. It also means the dot is amber for a second or two after every capture, before the sync trigger fires — normal operation showing a not-green color. If that reads as alarming, fold `pending` into `ok` (one line in `deriveSyncHealth`) rather than changing the color. |
| **`--info` has no desktop consumer** | ⚪ Deliberate | The token is generated into both apps' `tokens.css` but only mobile reads it. That is the palette's contract (one source, both apps) rather than an oversight — but it is the first token that exists for one app's benefit, and `tokens:check` will happily keep it alive forever whether or not anything uses it. |
| **Blue is the one hue the palette had no room for** | ⚪ Documented | `--info` sits at the same L/C band as `success` (0.55/0.12 light, 0.75/0.12 dark) at hue 250. It is deliberately outside the warm 42–155 family everything else lives in, so it will look like a foreign object next to `primary` if it ever lands somewhere prominent. Fine for a 10px dot; think again before using it for a button. |
| **The pulse animates whenever a sync runs** | 🟡 Partial | `useSyncTrigger` fires every 60s while foregrounded, so the dot breathes briefly once a minute even when nothing is wrong. Each run is usually sub-second, so in practice it is a blink — but on a slow link it is a light flashing on the header for as long as the sync takes. |
| **`useNow` ticks at 30s; "ago" can be half a minute stale** | ⚪ Deliberate | The sheet's timestamp refreshes on a 30s interval while open. Cheaper than a per-second clock and the label's own granularity is minutes. |
| **Nothing tests the dot, only the derivation** | 🔍 Open | `deriveSyncHealth` and `syncHealthLabel` are covered. The colour map, the pulse, the sheet's layout, and the `TabHeader` `accessory` slot are all untested TSX — the same class of thing that made v0.19.1 need three attempts. |
| **`formatSyncStatusLine` is now unused by any screen** | 🧹 Dead code | Kept because `sync-state.test.ts` still covers it and it is the obvious thing to reach for if a compact one-line status is ever wanted again (a Settings row, a different tab). Delete it with its tests if that never happens. |
| **Only the Stream has a dot** | ⚪ Deliberate | Notes/Browse/Timeline/Search show no sync state at all, same as before. Capture is where it matters; if it turns out to matter elsewhere, `TabHeader`'s `accessory` slot is the seam. |
| **`countPendingPush` and `countPendingBreakdown` are two queries over one question** | 🧹 Cleanup | `countPendingPush` no longer has a caller — the breakdown supersedes it. Left in `queries.ts` rather than removed in the same change that swapped the UI. |

---

## v0.19.4 — Filing is not pinning (ADR-0024)

`typecheck`/`lint`/clippy green; cargo 258 / bun 114 / jest 91. **GUI-unverified** —
the migration's backfill and the Sync guards are unit-tested; nothing about how any of
it looks or feels has been clicked.

| Aspect | Status | Detail |
|---|---|---|
| **The first Sync after upgrading will do more than usual** | 🟡 Expected, but it will look alarming | Migration 0010 frees every Object that was pinned by a tag edit or stranded by a drag-out — potentially a large share of a real Vault, accumulated silently over many releases. Those Objects become live Sync candidates again, so the first pass may re-file a lot at once. That is the repair working, but there is no preview, no summary of what the migration changed, and no way to undo the pass. Run Sync once deliberately after upgrading rather than discovering it later. |
| **`pinned = box_placed` loses pre-0009 explicit pins on loose cards** | 🟡 Accepted | `box_placed` only exists from migration 0009, so an Object explicitly pinned while loose on the Inbox *before* v0.19 has no record to recover and un-pins here. It rejoins Sync and can be re-pinned. There is no way to distinguish it from a tag-edit pin in the data — that ambiguity is exactly why the flag needed splitting. |
| **Nothing has been clicked** | 🔍 Open | The drag-out-of-a-box round trip, the Inspector's new "Filed here by you" line, the Folder right-click toggle, and the Settings switch are all untested TSX/behaviour. `docs/records/user_test.md` § v0.19.4 is where this gets settled. Note CLAUDE.md's standing warning: a green suite has certified a wrong box-layout feature three times. |
| **Tag suggestions still write without asking** | ⚪ Documented, unchanged | `suggest_tags_pass_scoped` inserts `object_tags` rows directly during a Sync pass — they are not Insights and there is no approval step (CONTEXT.md: Sync is the only process that mutates Tags). The opt-out record exists precisely because those writes are unattended. Widening this into an approval flow is a bigger change and was not attempted here. |
| **Opt-outs die with their tag** | ⚪ Deliberate | `object_tag_optouts.tag_id` cascades on delete, so merging two tags or deleting one from the vocabulary drops its opt-out rows. The tag the user objected to no longer exists as a distinct thing, so re-suggesting the *survivor* is defensible — but a user who merges tags may see a previously-rejected tag return under the survivor's name. |
| **The two suggestion switches are narrower than they read** | 🟡 Watch the copy | `TAG_SPARSE_THRESHOLD = 2` already excludes any Object with 2+ tags from the candidate query, so turning either switch off only changes behaviour for filed Objects carrying 0 or 1 tags. Both the Settings paragraph and the ADR say so, but the control's label ("Suggest tags for objects you filed yourself") still sounds broader than it is. |
| **`TAG_SPARSE_THRESHOLD` is still a compile-time constant** | ⚪ Deliberate | The user asked about suppressing suggestions for cards that "already have a few tags", which this threshold already does at 2. Making it configurable was not in scope; if 2 turns out to be the wrong number, it is one line in `sync/config.rs` and a new `VaultConfig` field. |
| **`filed_by_user` never crosses the wire** | ⚪ Deliberate | Desktop-only, like `box_placed` — filing is a canvas/Folder gesture and mobile has neither. Mobile still carries `pinned` alone, whose narrowed meaning it already matches, so there is no mobile migration. If mobile ever gains a filing gesture this needs revisiting in the same release on both sides (see v0.18.2's `comment` for the shape of that). |
| **Deleting a Collection now always clears `filed_by_user`** | ⚪ Deliberate | Both branches of `delete_collection_core`, regardless of `unpin_members` — the claim names a Collection that no longer exists. `unpin_members` now governs only `pinned`, which makes its name slightly wrong; it was left alone rather than renaming a command's parameter in the same change. |

---

## v0.19.5 — The silent drain (ADR-0025)

`typecheck`/`lint`/clippy green; cargo 267 / bun 114 / jest 91. **The repair itself is
unverified against the vault it was written for** — the fixes are structural and unit-
tested, but nobody has yet watched the 15 stuck jobs drain.

| Aspect | Status | Detail |
|---|---|---|
| **Two bugs were stacked, and the first diagnosis only found the outer one** | 🔴 Correction, recorded on purpose | The orphaned llama-servers were real and the supervisor fix is right — but they were **not** what stopped the embeddings. After the fix shipped and the app was relaunched with one clean llama-server and no orphans, the 15 jobs were *still* `pending` at `attempts=1`. The real blocker was `INSERT OR REPLACE` on a `vec0` table, which sqlite-vec rejects: re-embedding an already-embedded Object has never worked in any release. One edited note (`019f7b1f-a940`, first in claim order) failed its write, `?` aborted the whole drain, and everything behind it starved — including phases 1b–5, which is the whole rest of the AI pipeline. Both fixes were needed; only the second one was sufficient. The lesson is in the sequencing: a plausible root cause that explains the symptom is not the same as the one that produces it, and "green suite + fix shipped" was not verification. |
| **`INSERT OR REPLACE` is silently wrong on every vec0 table** | 🟠 Fixed, but worth knowing | The clause parses, type-checks and passes review — it just isn't honoured by sqlite-vec's virtual-table implementation, so it degrades to a plain `INSERT` and fails only when a row already exists. Nothing in the type system or the linter catches it, and the happy path (first-ever embedding) works perfectly, which is why it survived from v0.4 to v0.19.4. `write_vec_row` is now the single writer for all three tables; a fourth vec0 table must go through it. |
| **The exact await that wedged the drain was never identified** | 🟡 Honest gap, now partly moot | Everything here is inferred from state, not from a stack: the background loop had stopped past `drain_embeddings` (a 45-min-idle llama-server that `kill_if_idle` never reaped), a Sync returned in 0.44s having spawned nothing, and job `attempts` froze at 1 across two 20s ticks. That is conclusive for *"the guard was held and never released"* and not conclusive for *which line held it*. An unbounded `kill().await` on an unkillable orphan is the best candidate and is now bounded, but it is a candidate. The fixes remove the class — an unreleasable flag, an unbounded kill, an unverified readiness — rather than a confirmed line. If it recurs, the guard now releases, so it will present as a repeating error instead of permanent silence. **Post-correction note:** with the vec0 bug found, it is no longer clear the guard was ever wedged at all — the 0.44s Sync and the unreaped 45-min-idle process still point that way for the *pre-restart* session, but every observation from the post-restart session is explained by the write failure alone. The `FlagGuard` and the drain timeout are kept regardless: they are correct independent of which bug caused what. |
| **Ports are no longer predictable** | ⚪ Deliberate, ADR-0025 | `pick_port` falls back to an ephemeral port when the configured one is held. Attaching a debugger or `curl` to a model slot now means reading the port off the process arguments. Nothing in the repo assumed the constant; an external habit might. |
| **The startup sweep would kill a second instance's servers** | 🟡 Accepted | `sweep_orphans` matches on exact executable path, so two Tesseracts sharing a vault would fight over each other's subprocesses. Single-instance is the normal case and Tauri's single-instance plugin is not wired up. A PID file was rejected as worse: a recycled PID points at an innocent process. |
| **The sweep only runs at startup** | ⚪ Deliberate | A crash mid-session leaks one process until the next launch. Rule 1 makes that harmless to the *port*, so the cost is RAM until relaunch. A periodic sweep would mean a process scan on a loop for a case that only arises after a crash. |
| **`awaiting_embedding` is Inbox-scoped** | ⚪ Deliberate | It counts what *this pass* was blind to, and the pass is Inbox-scoped (D14). An unembedded Object on a Custom Canvas is outside Sync's remit anyway, but it also won't appear in this number — so the toast is not a whole-vault embedding-health readout, and shouldn't be read as one. `/health`'s `pendingJobs` is the vault-wide figure. |
| **Nothing surfaces the count outside the Sync toast** | 🔍 Open | A toast is gone in seconds. If the drain is genuinely broken the number will be non-zero on every pass, but nothing accumulates it, badges the rail, or writes it anywhere durable — the same "invisible until you look for it" tradeoff v0.19.3 took with the mobile sync dot, and the same reason this went unnoticed for ten days. A persistent indicator is the obvious follow-up. |
| **`ai/download.rs` builds two `reqwest::Client::new()` with no timeout** | 🟡 Untouched, same class | Lines 78 and 197. Not under the drain guard — model downloads are Settings-triggered — so this bug could not have caused the stall, but a stalled connection to a model host hangs that download forever with nothing to break it. Found during the await audit; deliberately not fixed in the same change as the pipeline work. |
| **Re-embedding memos is not automatic** | 🟡 Watch it | The Voice Memo input fix changes what `embed_input_for` returns, so an already-embedded memo's `embedded_hash` no longer matches — but nothing walks existing rows to re-enqueue them. `enqueue_embed`'s hash guard will re-embed a memo the next time one is saved through a path that calls it. In the vault this was found in, no memo had an embedding at all, so the question doesn't arise yet; in a vault that has embedded memos, they keep their JSON-flavoured vectors until touched. |
| **`filed`/`loose` still exclude what Sync can't see** | ⚪ Deliberate | The counters were left alone; `awaiting_embedding` sits beside them instead. Folding invisible Objects into `loose` would be a different lie — they aren't loose, they're unexamined — but it does mean `filed + loose` still doesn't equal the Inbox's card count, which is what made the original summary readable as healthy. |
| **The image Object's `embed_text` job has been pending since 07-19** | ⚪ Explained, not a bug | `hackerhut_logo.png` has no caption yet (its `caption` job is also pending), so its embed input is its filename alone. It will drain with the rest. Noted because it is the oldest stuck job and looks alarming in the table. |

---

## v0.19.6 — Similarity that means something

`typecheck`/`lint`/clippy green; cargo 271 / bun 114 / jest 91. **The arithmetic is
measured; the outcome is not.** Every number below came from read-only probes against
the real vault (`D:\Tesseract Vault`, 21 Objects, 2026-07-30). Nobody has yet pressed
Sync and watched a box appear.

### The measurement, in full, so it never has to be re-derived

| | median | p75 | the Tesseract group (4 Objects) |
|---|---|---|---|
| **raw cosine** | 0.467 | 0.542 | 0.525 – 0.714 |
| **mean-centred** | −0.106 | 0.040 | 0.250 – 0.508 |

The group's real signal sat *inside* the noise band raw, which is why no value of
`DBSCAN_EPS` could have found it. `ASSIGN_THRESHOLD` centred: HackerHut's real members
+0.577..+0.723, worst outsider −0.219. eps sweep: **0.65** → group under-clusters to 3 of
4; **0.70** → the whole group, nothing else; **0.75** → a junk cluster of `Goal Setting` +
`Power Rangers` + `Remote Job Sites`.

| Aspect | Status | Detail |
|---|---|---|
| **The corpus mean is noisy at small Vault sizes** | 🟡 Known limit, watch it | `mean_center` recomputes the mean per pass over exactly the Objects being clustered, so it tracks the Vault as it grows — and a 21-document mean is itself a small sample. Adding one very unusual Object shifts the mean and therefore *every* pairwise score, which means Collection membership can change on a pass where nothing about the existing Objects changed. The alternative (a frozen mean, computed once) trades that for drift as the Vault's subject matter moves, which is worse for a personal knowledge base. Revisit if boxes are seen re-forming between passes on an unchanged Vault. |
| **Both constants were re-measured, not converted — and only against one Vault** | 🟠 Accept with eyes open | 0.35 and 0.70 are swept optima on **a single 21-Object corpus belonging to one user**. They are far better grounded than the values they replace (which were guesses from v0.4 and had a documented near-miss), but "measured" here means "measured once, on the vault that reported the bug". A second vault with a different topic mix could want different numbers. If clustering misbehaves on a bigger vault, re-run the sweep before assuming the mechanism is wrong. |
| **Nothing re-embeds when the metric changes** | ⚪ Deliberate | Centring happens at *read* time, over vectors as they come out of the DB — the stored embeddings are untouched, so there is no migration and no re-embed. That is the whole reason this was cheap. It also means the change is fully reversible by deleting one function call. |
| **`TAG_MIN_SIM` is raw cosine while everything else is centred** | ⚪ Deliberate, and it looks wrong | The shortlist compares a **document** embedding against a **tag-name** embedding — two different populations. The mean computed over documents does not describe tag names, so centring the comparison would subtract the wrong vector. The floor is the cruder tool that works across populations. Anyone tidying this up into "one consistent metric" would be introducing a bug. |
| **0.45 is a floor, not a measurement** | 🟡 Watch it | Unlike the other two constants, `TAG_MIN_SIM` was chosen to sit below the observed good-tag scores and above the observed junk, on a vocabulary of 20. It has no sweep behind it. Symptom if it's too high: Objects come back with no tags at all. Too low: the pollution returns in a milder form. |
| **The re-tag is destructive to `source='ai'` rows and cannot be undone** | 🟠 By design, guarded by being explicit | "Strip and rebuild AI tags" deletes every AI-applied tag in the Vault before re-running the pass. There is no snapshot and no undo. It is behind an explicit button in Settings → Job queue rather than being run automatically on upgrade, precisely because it is destructive — and it *has* to exist, because `TAG_SPARSE_THRESHOLD = 2` means an Object left carrying two wrong tags is excluded from re-tagging forever. `source='user'` and `source='import'` rows are never touched. |
| **`hackerhut_logo.png` will leave its box on the next Sync** | 🟡 Expected, tell the user | It scores **+0.144** against the HackerHut centroid once centred — real, but under 0.35. It was filed by the *old* threshold in the old space, so this is the new metric disagreeing with the old one rather than a regression. Dragging it back in once sets `filed_by_user` and makes it permanent (ADR-0024). This is the visible cost of the threshold move, and it is one card. |
| **An empty shortlist is a new input shape for the naming/tag prompt** | 🟡 Untested end-to-end | `TAG_MIN_SIM` can now produce an Object with **no** "existing tags nearest to this note" section at all. The prompt handles it structurally, but what an 8B model does with the empty case — invent freely, or return nothing — has not been observed. The first Object in a fresh Vault will hit this. |
| **Nothing measures whether the tags actually got better** | 🔍 Open | The pollution had a crisp signature (a bookmark tagged `hackerhut`), so its absence is checkable by eye. Tag *quality* is not: there is no held-out set, no metric, and no way to tell a mediocre tag from a good one except reading it. The user's original complaint had two halves — "the same tags everywhere" and "the tags aren't that great yet" — and only the first half is addressed by anything falsifiable here. |
| **Clustering still ignores user Tags** | ⚪ Deferred by decision | `docs/plans/tags-as-a-clustering-signal.md`. CONTEXT.md defines a Collection as "usually defined by one or more shared Tags" and the code has never implemented that half. Deferred because the Vault has nine user tags, all nine on exactly one Object — tag-driven clustering would have produced zero Collections. Needs an ADR when picked up; it changes what a Collection is computed from. |

---

## v0.19.7 — Launch at startup, and staying alive (ADR-0026)

`typecheck`/`lint`/clippy green; cargo 280 / bun 114 / jest 91. **Nothing here has been
clicked.** Every interesting behaviour in this phase is OS state or a window event —
the tray icon, the notification, what a reboot does, what an uninstall leaves behind —
and none of it is reachable from a test. Treat the whole section as unverified until
`docs/records/user_test.md` § v0.19.7 is walked on a real install.

| Aspect | Status | Detail |
|---|---|---|
| **Windows hides new tray icons behind the overflow chevron** | 🟠 Will happen to the first user, every time | A fresh tray icon is not pinned to the taskbar by default. So the first ✕ in close-to-tray mode looks exactly like "the app vanished" until the user goes hunting behind the `^`. D4's one-time notification is the entire mitigation, which is why that decision is not optional — and it is also why the notification says *"right-click the tray icon to quit"* rather than assuming the icon is visible. Nothing can pin the icon programmatically; Windows removed that ability deliberately. |
| **The `--minimized` launch has never been observed** | ✅ Observed 2026-09-29 on the test build, short of a reboot: the Run value is `…\desktop.exe --minimized`; launching exactly that showed no window in 8 s (polled every 50 ms; only two 22×22 transparent helper windows), the server answered, a second launch exited and showed the first window, a Task Manager-style disable read "off", and switching off removed the value. A real login is still unobserved. | `wants_minimized` is unit-tested against argument vectors, but that the *login registration actually passes the flag*, that `visible: false` plus a conditional `show()` doesn't flash a window, and that the app is reachable on `/health` with no window — all three are reboot-only findings. `docs/records/user_test.md` steps 6–7. |
| **`visible: false` is now the window's shipped default** | 🟠 New failure mode, worth knowing | Before this phase the window appeared because the OS made it appear. It now appears because `setup` calls `show()`. That call is placed first, before the tray build and before anything fallible, precisely so a later error can't leave the app with no window — but a panic *before* it (`ort::init`, the config read) would now mean an invisible app rather than a visible broken one. Accepted as the price of not flashing a window at every login. |
| **The tray's Quit shares today's exit path, which was never a clean teardown** | 🟡 Unchanged, not improved | D5 asked that Quit not become a *second* exit route, and it isn't — `app.exit(0)` is what the last window closing already does. But that path does not run `Drop` for the model subprocesses either: `kill_on_drop` has always missed a hard exit, which is why `sweep_orphans` exists (KNOWN_ISSUES § v0.19.5). Close-to-tray makes the app long-lived, so the sweep now runs *less* often per unit of uptime. If leaked `llama-server` processes reappear, this is the interaction to look at. |
| **`close_to_tray` does nothing on macOS, and macOS ✕ still quits** | 🟠 Deliberate, ADR-0026 / D17 | The switch is not rendered there, so the flag stays false and ✕ quits — which is *less* macOS-native than Windows now is, not more. Fixing it properly means the menu bar item and unconditional survive-last-window behaviour, which is phase 3 and blocked on ADR-0019 (no macOS machine has ever been attached to this project). A user who opens the same Vault on a Mac and had ticked the switch on Windows gets a config field that is read and ignored. **✅ Changed 2026-12-25 (macOS port):** ✕ always hides the window on a Mac and the app keeps running; a Dock click or the menu bar icon brings it back, ⌘Q quits. Seen on a Mac. |
| **`StartupApproved` turned out to be handled** | ⚪ Plan corrected | The plan's 🔴 top risk assumed `auto-launch` reads the `Run` key only, so the switch could read "on" while Windows silently refused to launch the app. It doesn't: 0.5.0's `is_enabled()` ANDs the Run key against the `StartupApproved` blob and `enable()` writes the approving value. A Task Manager disable therefore reads as **off**, which is correct. The probe the plan declined to build stays unbuilt for a better reason than "too costly". Still worth confirming by hand — `docs/records/user_test.md` step 9 — because this is inferred from the crate source, not observed. |
| **`auto-launch` writes the Run value unquoted** | 🟡 Latent, not currently reachable | The registry value is `format!("{} {}", app_path, args.join(" "))` — no quotes around the path. With a space in the install directory that produces `C:\Program Files\...\Tesseract.exe --minimized`, which Windows resolves only via CreateProcess' successive-interpretation heuristic. Tauri's NSIS bundle installs per-user to `%LOCALAPPDATA%\Tesseract` (no spaces), so this doesn't bite today. A per-machine install into `C:\Program Files` would be the trigger, and the failure is silent at boot. Nothing to fix inside our code — it would need an upstream change or a hand-rolled registry write. |
| **Self-heal re-registers rather than compares** | ⚪ Deliberate | D12 asked for "compare the recorded target against `current_exe()`, re-register if they differ". The plugin wraps `auto_launch::AutoLaunch` in a private tuple field and exposes no getter, so there is nothing to read without re-deriving the registry/plist layout ourselves. `enable()` is idempotent and writes `current_exe()`, so the write *is* the comparison. Cost: one registry write per launch, and no log line distinguishing "healed a stale path" from "wrote the same value again". |
| **A second instance focuses the window and exits — but the guard is process-wide, not Vault-wide** | 🟡 Accepted | D13 stops two Tesseracts on one machine, which is the case autostart creates. It does not stop two machines' apps pointed at the same Vault on a network share; nothing ever did, and ADR-0009's laptop-only framing says that isn't a supported setup. |
| **The FirstRun switch writes after `choose_vault`, not inside it** | 🟡 Small window | Two calls, not one transaction: if `update_settings` fails between them the Vault exists and the preference silently didn't take. Deliberate (plan §4 item 6 — `choose_vault` already creates the Vault, the attachments folder and the AI folder, opens the DB and writes the first config), but it means the FirstRun switch is best-effort in a way the Settings switch is not. |
| **D2b's second half was not built** | 🔍 Open, flagged in the plan | The plan suggested offering the same choice *again* the first time Phone sync is enabled, since at first run `server_enabled` is false and "keep running so your phone can sync" describes a feature the user hasn't set up yet. Only the FirstRun half shipped. An existing Vault never sees FirstRun at all, so for every current install the Settings switch remains the only path — which is exactly the discoverability problem D2b was about. |
| **Nothing tells the user the app is running when it starts hidden** | 🔍 Open | D4's notification fires on the first ✕, not on a start-hidden login. So the very first boot after enabling both switches produces no window and no message — correct behaviour, and indistinguishable from the app having failed to start. The tray icon is the only signal, and see the overflow-chevron row above. |
| **Idle RAM with an always-resident process is unmeasured** | 🟡 Worth watching | ADR-0009's budget assumes model slots load per batch and unload on idle, which is unchanged. But the *base* process now sits resident all day rather than for a work session. The plan asked for one idle-RSS measurement before calling this done; it hasn't been taken. |

### v0.19.7 — post-build audit (2026-07-30)

Findings from re-reading the phase against the crates it depends on, after it was code
complete. One was a defect and is fixed; the rest are recorded because they are
interactions, not local bugs, and none of them is visible from inside this phase's own
tests.

| Finding | Status | Detail |
|---|---|---|
| **A start-hidden launch bypassed the `tray_ok` guard** | 🔴 **Was a real defect — fixed** | The first cut computed `start_hidden` and hid the window *before* building the tray, and only the ✕ handler consulted `tray_ok`. So `--minimized` + `start_minimized` + a tray that failed to build = a running process with no window and no tray icon: unreachable, unquittable except via Task Manager, and the exact outcome D1 was written to prevent. The tray is now built first and `start_hidden` is ANDed with `tray_ok`, so a tray failure produces a *visible* app — the better failure. |
| **The update prompt is invisible when the app starts hidden** | 🔴 The one that will actually bite | `App.tsx` calls `checkForUpdatesOnLaunch()` on mount, and the webview mounts whether or not the window is shown. An available update therefore raises a `duration: Infinity` Sonner toast with an "Install & Restart" action **inside a window nobody can see**. Compounding it: the check is launch-only, and close-to-tray means the process can now run for weeks without a launch. So v0.19.7 quietly degrades ADR-0018 for exactly the users it is built for — the ones who never close the app. Neither half is hard to fix (a periodic re-check; route the prompt to the tray menu or an OS notification when the window is hidden) but both are design choices, not corrections, so neither was folded in unasked. |
| **Auto-update's relaunch is NOT broken by single-instance** | ⚪ Hypothesis checked and dropped | Worth recording because it looks like a bug and isn't. D13's guard is a named mutex plus a hidden `-siw` window, released only on `RunEvent::Exit`. `tauri::process::restart` spawns the successor *then* exits, which would have raced. But on Windows the updater never reaches that path: `downloadAndInstall()` ends in a raw `std::process::exit(0)` immediately after `ShellExecuteW` launches the NSIS installer, so the old process is gone (and Windows has freed its mutex) before anything else starts. Side effect, pre-existing and not ours: the `relaunch()` call on the following line in `lib/updater.ts` is unreachable on Windows. |
| **The frontend cannot see `tray_ok`** | 🟠 Open | It lives in a `setup` local and is never exposed. So if the tray fails to build, the Settings switch and the D2b prompt both still offer close-to-tray, the config records `true`, and ✕ quits anyway. Safe (nothing is stranded) but the UI states something untrue. Fixing it means an `AppState` flag plus a command — deliberately not added, because a Windows notification area that refuses a tray icon is rare enough that the honest cost/benefit is unclear. |
| **`start_minimized` on with `close_to_tray` off is a coherent footgun** | 🟡 Open, arguably intended | The app starts hidden in the tray; the user clicks the tray icon to open it, presses ✕ — and it quits, because that switch is separate. Nothing is broken, but "start hidden in the tray" strongly implies residency, and the two switches are independent by design (D8/D9). Worth deciding whether enabling one should nudge the other. *2026-09-24: narrowed, not closed. v0.30.2's FirstRun switch "Keep Tesseract always running" turns on all three together, but Settings → General still lets "Start hidden in the tray" be on with close-to-tray off; it is gated on launch-at-login only.* |
| **`start_minimized` is not cleared when autostart is turned off** | 🟡 Minor | The UI disables the row, but the config keeps `true`. Re-enabling autostart months later silently restores start-hidden, with the reason long forgotten. Inert in between (`--minimized` is only ever passed by the login registration). |
| **The dev-build guard uses two different signals** | 🟡 Narrow but real | The switch is disabled by `import.meta.env.DEV` (frontend), the self-heal by `#[cfg(not(debug_assertions))]` (Rust). These agree for `bun run dev` and for a release build, and **disagree for `tauri build --debug`**: production frontend (`DEV` false → switch enabled) plus a debug binary (self-heal disabled). A user of such a build could register autostart pointing at a debug exe whose path would then never be healed. Only reachable if a debug installer is ever distributed. |
| **A hidden window still receives every `emit`** | ⚪ Fine, verified | `backup.rs`'s removable-drive banner and `ai/download.rs`'s progress events all fire into the hidden webview. Nothing in Rust depends on the window being visible, and nothing outside `lib.rs` touches `get_webview_window`, so the REST server, the drain and the model slots are genuinely window-independent — which is the property the whole phase rests on. |
| **`PackageInfo.name` is `productName`, so the Run key really is `Tesseract`** | ⚪ Verified | `tauri-codegen` sets `PackageInfo.name` from `productName`, and `tauri-plugin-autostart` falls back to it for the entry name. The NSIS hook's hardcoded `"Tesseract"` therefore matches, and a test ties the hook, the conf and the product name together so a rename can't silently orphan the key. |
| **The NSIS installer must close an app that has no window** | 🟡 Untested | An update installs by closing the running app. With close-to-tray the app is usually resident with no visible window, so whatever the NSIS template does about "the app is running" now happens against a tray-only process. It kills by process name, so this should be fine — but "should" is doing work in that sentence and no update has been installed over a tray-resident app. |
| **Windows shutdown / logoff with `prevent_close` armed** | 🟡 Untested | `WM_QUERYENDSESSION` is not a `CloseRequested`, so in principle logoff is unaffected. Unverified, and the failure mode ("Windows won't shut down, one app is preventing it") is unpleasant enough to be worth one deliberate check. |
| **Tray → Run Sync has no progress and no way to cancel** | 🟡 Accepted | A full pass can take minutes on a cold model, and the tray shows nothing while it runs — the menu item stays enabled, so a second click just returns "Sync is already running." Tauri's menu items can be disabled dynamically, but that means holding the `MenuItem` past `build()` and driving it from the async task; not worth it until someone actually double-clicks it. The Board's spinner remains the only progress indicator. |
| **A tray Sync's toast can race the window being shown** | ⚪ Cosmetic | `report_sync` decides notify-vs-toast by reading `is_visible()` once, when the pass *finishes*. Hide the window mid-Sync and you get the notification (right); show it in the same instant and the check could go either way. Worst case is one duplicated or one missing message for a pass you were watching anyway. |
| **`sync_summary_line` duplicates `Board.tsx`'s wording in Rust** | 🟡 Watch it | Two copies of the same sentence in two languages, with a test pinning the Rust one. Changing the Board's toast without changing this leaves the tray describing the same pass differently — the drift is silent and the test won't catch it, because it asserts the Rust string against itself. |

### v0.19.8 — A Canvas opens on its own content

| Finding | Status | Detail |
|---|---|---|
| **The whole behaviour is GUI-unverified** | 🔍 Open | `fitView` is unit-tested arithmetic over rects. That a real Inbox — with real card heights, a real Inspector width and a real second display — frames itself correctly has not been clicked. `docs/records/user_test.md` § v0.19.8. |
| **Content wider than the 0.2 zoom floor still overflows** | ⚪ Deliberate | `fitView` clamps to the surface's `zoomRange` rather than escaping it, so a card dragged tens of thousands of px out leaves the fit at 0.2 with cards off screen. Raising the floor to make a pathological spread fit would make every ordinary Inbox unreadable; the fix for that case is moving the card, not the clamp. |
| **The 120ms settle is a timer, not a signal** | 🟡 Accepted | Cards and boxes are two independent queries and the fit waits for both to stop arriving. On a very slow cold query the box layer can land after the fit, leaving boxes partly outside the framed area until the next arrival. Reading both queries' `isFetched` would be exact, but the surface deliberately knows nothing about queries — it takes arrays. |
| **Auto-fit is once per mount, so a later card can land off screen** | ⚪ Deliberate | Create or drag a card beyond the fitted bounds and the view stays put; the next arrival re-fits. Re-fitting on every content change would yank the canvas out from under a drop. |
| **Card heights are measured after layout, not after images load** | 🟡 Minor | A bookmark thumbnail that decodes after the fit can grow its card past the bottom margin. `FIT_PADDING` (56px) absorbs the usual case. |

### v0.20 — The Folder view's front door (Quick Open)

| Finding | Status | Detail |
|---|---|---|
| **The whole screen is GUI-unverified** | 🔍 Open | Nine `v0_20_` Rust tests settle the rank arithmetic and the type histogram. Nothing has been clicked: not the root view's layout, not a shelf drag, not whether the guide lines read as a tree or as stray rules, not the collapse animation, not a card as a drop target. `docs/records/user_test.md` § v0.20. This is the third phase in a row where a green suite proves arithmetic and nothing else. |
| **The default view changed for everyone** | 🟡 Deliberate, worth watching | Folders opened on `Unfiled` since v0.8 and now opens on `root`. Unfiled is still the second tree row and still a drop target, so nothing is unreachable — but muscle memory is. If the root view turns out to be noise for a small Vault, the cheap correction is to default to `root` only when there is at least one Collection. |
| **The shelf's drag order is optimistic and only the drop writes** | 🟡 Accepted | `shelfOrder` is local state during the drag; if `reorder_quick_open` fails, the shelf silently snaps back to the server's order on the next query settle, with no error surfaced. The mutation has no `onError`. Cheap to add once there is any evidence it can fail — it is one `UPDATE` per member on a local SQLite file. |
| **A card is both a reorder source and a filing drop target** | 🟡 Narrow | Kept apart by two mimes (D9) plus a `shelfDragId` guard. The guard is *frontend* state, so a drag that starts and ends across a remount would leave `shelfDragId` stale — `onDragEnd` clears it, but a drag interrupted by something that unmounts the grid is untested. |
| **`reorder_quick_open` is not one transaction** | 🟡 Minor | `write_dense_ranks` issues one `UPDATE` per member outside an explicit transaction, so a mid-loop failure could leave the shelf half-reordered — still dense-ish, but not the order the user dropped. The next drag rewrites it wholesale. Worth wrapping if the shelf ever grows past a handful. |
| **Nothing enforces a maximum shelf size** | 🟡 Open | Every Collection in the Vault can be added, at which point the shelf is a second, differently-ordered copy of the sidebar tree and stops meaning "the ones I actually use". No cap, no warning. The concept assumes the user exercises restraint, which is a design assumption rather than a guarantee. |
| **An empty shelf makes the default view a hint line** | 🟡 Open | Since the root pane is Quick Open alone (D15), a Vault where nothing has been added yet lands on one sentence plus Recent. That is the honest state — but it is also the *first* thing a new user sees, and the only route out of it is a right-click they have not been told about except by that sentence. Watch whether it reads as empty-by-design or as broken. |
| **Right-click has no spellcheck suggestions, and can't** | 🔴 Open, no cheap fix | `suppressNativeContextMenu()` cancels every `contextmenu` event, and `components/TextContextMenu.tsx` replaces the clipboard half of what was lost. The spellcheck half is **not replaceable from JS** — no web API exposes Chromium's suggestion list, so a misspelling still gets its red underline with no way to accept a correction by mouse. The only real options are bundling a dictionary (nspell + ~1MB of English) with a ProseMirror decoration plugin — which would cover the editor but *not* native `<input>`s, since those can't be decorated — or letting the native menu back in for editable fields alone (one `closest()` check in `lib/native-menu.ts`). Neither is built. |
| **`TextContextMenu` mutates through `document.execCommand`** | 🟡 Accepted | Deprecated, and the only single code path that edits both a native input and a ProseMirror document while dispatching the `input`/`beforeinput` events React and Tiptap need. Assigning `.value` or editing the DOM would be invisible to both. There is no standards-track replacement for "insert this text at the caret, undoably". If a browser drops it, cut/paste in the menu breaks silently — the buttons stay, the text doesn't change. |
| **The menu opens one async tick after the click** | 🟡 Minor | Paste is only offered when the clipboard actually has text, which means `readText()` must resolve before the menu can render. On a slow clipboard read the menu appears late; there is no spinner and no fallback that shows the other items first. |
| **Suppressing the native menu killed every Radix menu once** | ⚪ Fixed, worth not repeating | The first version listened with `{ capture: true }`. Radix wires handlers through `composeEventHandlers`, which defaults to `checkForDefaultPrevented: true` and **skips its own handler when the event is already `defaultPrevented`** — so every Radix `ContextMenu` in the app silently stopped opening while the hand-rolled canvas menus kept working, which reads like a canvas bug rather than a global one. The listener is bubble-phase now and `apps/desktop/CLAUDE.md` says why. |
| **A pointer-positioned menu ran off the bottom of the window** | ⚪ Fixed 2026-08-01, GUI-unverified | Both hand-rolled menus wrote `e.clientX/clientY` straight into `left`/`top`, so they always opened down-and-right: right-click a card near the bottom of the viewport and Inspector / Move to Trash were drawn past the window edge and unreachable (there is no scroll — `.board` is `overflow: hidden` and the menu is `position: fixed`). Radix does this for the menus it owns; these two don't use Radix on purpose, so `lib/menuPosition.ts` now does it — `fitMenu` opens forward, flips back over the click point when that would overflow, and caps `max-height` when the window is shorter than the menu (eight `v0_20_1` tests, including that the fit is idempotent under its own output, which is what stops the measure/apply loop oscillating). **Unverified in the GUI:** the flip has been proved arithmetically, not seen. `docs/records/user_test.md` § Context menu placement. |
| **A new folder made from ＋ is anchored at the world origin** | 🟡 Accepted | The Folder screen has no viewport to derive a world position from, so the box lands at `(0,0)` at `BOX_W`×`BOX_H`. Sync's layout moves boxes anyway, and the Board's own box tool uses the viewport centre — so the two creation paths place differently, which will read as inconsistent to anyone who notices. |
| **The sidebar filter matches names only** | ⚪ Deliberate | Substring over `collection.name` / `tag.name`, client-side over data already in hand. It does not search Object contents — Ctrl+K and the Search screen do that, and duplicating them behind a sidebar box would be a third search with different semantics. |
| **`densify` runs on every Collection delete and merge, shelf or not** | ⚪ Fine | Two extra queries on a path that already rewrites every member's `primary_collection_id`. Not worth a conditional. |

### Mobile sync wedged permanently on a re-created tag id (2026-07-31, reported from a real phone)

Reported as `Error: [op-sqlite] statement execution error: FOREIGN KEY constraint failed`
in the phone's sync sheet, every attempt, with nothing waiting to upload. The message
names the wrong table and the wrong step: the FK failure is the **second** error in the
chain, and the first one had already been swallowed.

| Finding | Status | Detail |
|---|---|---|
| **`tags.name` is UNIQUE, and a tag name changes id routinely** | 🔴 **Was the real defect — fixed** | `replaceTags` upserted the server vocabulary **by id** and only then deleted stale rows. The desktop deletes and re-creates tag rows as a matter of course — `sweep_orphaned_tags` drops a tag the instant its last `object_tags` row goes, the next AI tag pass re-creates the same name with a fresh UUIDv7, and `merge_tags`/`delete_tag_core` do the same. So the phone held `old-id → "tesseract"` while `/tags` served `new-id → "tesseract"`, the upsert hit `UNIQUE constraint failed: tags.name`, and op-sqlite rolled the whole transaction back — leaving the vocabulary frozen at its old state, every cycle, forever. Fixed by parking the superseded row's name under a per-id sentinel first, upserting, then re-pointing its `object_tags` rows at the new id before deleting it (`supersededTags` in `db/syncDiff.ts` is the pure, tested half). Re-pointing rather than letting the stale-delete cascade matters: the desktop does not bump `objects.modified_at` when it re-tags, so a cascaded-away membership would never come back on a `?since=` pull. |
| **`INSERT OR IGNORE` does not suppress a foreign-key violation** | 🔴 **Was the visible crash — fixed** | SQLite's IGNORE conflict resolution behaves as **ABORT** for FK constraints. So the object pull's `INSERT OR IGNORE INTO object_tags` threw the moment it met a tag id the frozen vocabulary didn't have — out of `runSyncInner`, before `setCursor`, which is why the cursor never advanced and *every* later sync repeated the identical failure. `upsertFromServer` now skips an unknown tag id, the same defensive shape as the `primary_collection_id` guard beside it (v0.15). **The rule this is the second instance of: a pull must always be able to advance the cursor.** v0.17 dropped `objects`' `type` CHECK for exactly this failure class; this is the same wedge through a different constraint. |
| **A step-3 error was swallowed whenever a later step threw** | 🟠 **Fixed — it is why the report named the wrong table** | `runSyncInner` catches `/tags` and `/collections` failures into `errors[]` and carries on (correct: a failed push retries next cycle). But that array was only written to `sync_meta` on the **success** return, so a throw further down recorded `String(e)` alone — for a full release the phone displayed the FK symptom and never once displayed the `UNIQUE constraint failed: tags.name` that caused it. The array is now owned by `runSyncRecorded`, and the throw path appends ` (also: …)`. That status string is the only diagnostic the phone has; treat anything that reduces it as a regression. |
| **The whole chain was reproduced off-device, not on the phone** | 🟡 Verified as far as it can be here | Both halves were replayed in real SQLite against `apps/mobile`'s own `MIGRATIONS` with `foreign_keys = ON` — the failure first (both errors, in order), then the fix (no throw, membership carried across the id change, unknown tag id skipped, `PRAGMA foreign_key_check` clean). A full pull of the live vault through the desktop's API into a fresh mobile schema also passes. What has **not** happened is a sync on the actual phone, because no device has been attached since v0.11. The phone will not recover until it runs a build containing this fix. |
| **Mobile's DB layer is still untested by the suite** | ⚪ Unchanged | Only `supersededTags` is unit-tested (`v0_20 supersededTags`, jest). `replaceTags`/`upsertFromServer` are op-sqlite-native and remain manual-checklist-only, per `apps/mobile/CLAUDE.md`'s pure-seam policy — which is why this bug survived a green suite. |

## v0.20 follow-up — Copy image in the lightbox

`typecheck`/`lint` green on desktop; cargo 297 / bun 122. **Not clicked.** The one thing
that matters here — that a real image lands on the real Windows clipboard and pastes
into another app — is not reachable from a test, so treat the feature as unverified
until `docs/records/user_test.md` § "Image preview — Copy image" is walked.

| Aspect | Status | Detail |
|---|---|---|
| **Nothing has been pasted anywhere** | 🔴 The only claim worth making | `decode_rgba` is unit-tested against a real PNG and a real JPEG (dimensions, buffer length, opaque alpha), which settles the decode and nothing else. `ClipboardExt::write_image` → arboard → the Win32 clipboard is untested end to end, and so is the toast. Steps 3–4 of the checklist are the whole verification. |
| **A format the `image` crate doesn't have enabled fails at copy time, not at open time** | 🟠 Known gap | The `<img>` renders whatever the WebView can decode; the clipboard path handles png/jpeg/webp/gif/bmp only (the features SigLIP2 captioning turned on). An **SVG** or **AVIF** attachment — both of which `ext_for_mime` happily stores — will preview fine and then toast `Couldn't copy image: …` on copy. Adding `avif` is a Cargo feature flip; SVG needs a rasteriser and is not worth it. |
| **A 10MP image allocates ~40MB of RGBA in the Rust process** | 🟡 Accepted | Transient, freed as soon as the clipboard has taken a copy. The alternative considered — decoding in the WebView and shipping the pixels down — puts that same buffer through the JSON IPC as a `number[]`, which is roughly an order of magnitude worse. Step 9 checks for a visible freeze. |
| **Escape now closes the image preview** | ⚪ New, deliberate | It previously closed only on click. The menu needed a keyboard dismissal, and a preview that ignores Escape while its own menu honours it would be the odd one. `Escape` is already in `lib/shortcuts.ts`'s `RESERVED` set, so no user binding can collide. |
## v0.20.1 — Deletion Markers in the Capture Stream

| Finding | Status | Detail |
|---|---|---|
| **Entire phase device-unverified** | 🔍 Open | Typecheck, lint and `bun run test` are green (cargo 296 / bun 122 / jest 108), but no Android device has been attached since v0.11 — no marker has ever been seen rendering, and the purge path in particular has never run end-to-end anywhere. `docs/records/mobile_test.md` § v0.20.1 is the script. |
| **Order dependence in the tombstone sync step is invisible if broken** | 🟡 By design, worth knowing | `recordStreamTombstone` must run **before** `hardDeleteObject` — it reads the type and capture time off the row that is about to be deleted, because desktop's tombstone payload carries only `(objectId, purgedAt)`. Reversed, it silently writes nothing: no error, green suite, and the feature simply appears to do nothing for purged captures. The comment at the call site says so; there is no test that can catch it (the DB layer is op-sqlite-native and unit-tested nowhere). |
| **`stream_tombstones` grows forever** | ⚪ Deliberate (ADR-0027 D4) | One four-column row per ever-purged capture, never GC'd — the same tradeoff ADR-0014 already accepted for desktop's `object_tombstones`, at the same personal-Vault scale. Expiring markers would also reintroduce the silent hole they exist to prevent, just later. |
| **A marker can outlive the Vault's knowledge of it** | ⚪ Deliberate | It has no FK to `objects` (it must survive the row's hard delete) and is never reconciled against the desktop afterwards. If the phone's DB is kept and the desktop's Vault is restored from a backup predating the purge, the Object comes back as a live bubble *and* the old marker is dropped by the id dedupe in `mergeStreamEntries` — the one case where that dedupe is load-bearing rather than defensive. |
| **A locally-dirty row won't take a remote delete** | 🟡 Pre-existing, unchanged | `upsertFromServer` early-returns when the local row has `needs_push = 1`, so a capture edited on the phone and not yet pushed keeps rendering as a live bubble even after the desktop trashes it, until its push lands. Inherited from v0.11's LWW; the marker just makes it visible. |
| **Cached attachment files are not deleted when a capture is trashed** | 🟡 Minor, pre-existing | Only the *purge* path calls `deleteCachedAttachmentFiles`. A trashed photo or memo keeps its downloaded copy on the phone for the full 15 days even though nothing can render it. Left alone deliberately this phase: a restore would otherwise re-download, and the sync step would have to track which trashed objects it had already swept to avoid redoing it every 60 seconds. |
| **The marker cannot say *when* it was deleted** | ⚪ Deliberate | `purged_at` is stored but not shown, and a trashed capture has no "days remaining" (desktop's Trash view computes that from `deleted_at`, which the marker deliberately doesn't read). Showing a countdown would make the marker a restore affordance on a device that cannot restore — ADR-0027 D3. |
| **Mobile's DB layer is still untested by the suite** | ⚪ Unchanged | The three new queries (`listTrashedStreamCaptures`, `listPurgedStreamCaptures`, `recordStreamTombstone`) are op-sqlite-native and covered only by `docs/records/mobile_test.md`, per `apps/mobile/CLAUDE.md`'s pure-seam policy. What *is* tested: the merge ordering (`stream-entries.test.ts`) and migration 9's SQL, including the assertion that it declares no foreign key. |

---

## v0.20.2 — The pull cursor stops being the edit clock (ADR-0028)

| Issue | Status | Detail / resolution |
|---|---|---|
| Desktop and mobile Folder views disagreed on counts **and** contents | ✅ Fixed | `GET /objects?since=` filtered `modified_at`, the content clock. Filing changes no content, so no writer of `primary_collection_id` bumped it — the row never re-entered the pull window and the phone kept the membership the Object had when its *text* was last edited. Every desktop Sync run widened the gap. Fixed by migration 0012's `synced_at` + the `MAX(modified_at, synced_at)` watermark. |
| Rows sharing one `modified_at` could be dropped by pagination | ✅ Fixed | `nextCursor` was the last row's timestamp and the next page asked for `> that`, so a page boundary inside a tied group skipped the remainder permanently. Reachable since v0.10 via bulk Obsidian import. Fixed by the composite `(watermark, id)` cursor. |
| `upsertFromServer`'s "the next cycle repairs it" was never true | ✅ Fixed | Mobile nulls `primary_collection_id` when the Collection isn't local yet (the v0.15 FK guard) and relies on a later pull to repair. No later pull could come — repair needed a bump that filing never produced. Rows nulled during the v0.15 era have been Unfiled on the phone since. The watermark makes the repair reachable again once the row is re-filed or edited. |
| **Objects filed *before* v0.20.2 stay stale on the phone** | 🔴 Open (bounded) | No backfill, by design: `synced_at = 0` keeps `MAX(modified_at, 0) = modified_at`, so upgrading doesn't force every phone to re-download the Vault. **Repair: run Sync once on the desktop** — it rewrites `primary_collection_id` for every Object whose membership isn't the user's and stamps a fresh watermark on each. Hand-filed Objects (`filed_by_user = 1`) are skipped by Sync by design (ADR-0024) and only re-propagate when re-filed or edited. |
| `synced_at` can exceed wall-clock `now_ms()` | ⚪ By design | `next_watermark` is `max(now_ms(), current_max + 1)` so a filing burst can't create ties (ADR-0028 D3). It is a cursor, not a timestamp. **Never render it.** Nothing does today. |
| The watermark expression is spelled in two places | ✅ Guarded (v0.31.1): `v0_31_1_the_pull_uses_the_watermark_index` asks SQLite for the pull's plan and fails if it stops using `idx_objects_sync_watermark` (proven red by respelling the constant). | Migration 0012's index and `commands::objects::SYNC_WATERMARK` must match character-for-character or the pull silently degrades to a full table scan — slow, not wrong, so it would not show up as a failure. Every query interpolates the constant; only the migration duplicates the text. |
| `attach_thumbnails` is opt-in per read path | 🔴 Open (latent) | A future screen rendering `ContentRow` from a fourth query gets glyphs and no error — the same shape as the six-`openObject`-branches trap. Three call sites today: `list_collection_members`, `list_tag_members`, `list_timeline`. |
| Mobile folder view still shows no images | ⚪ Deferred by plan | Out of scope for v0.20.2 (see `docs/plans/v0.20.2-sync-watermark.md` § Scope). The phone downloads attachment bytes only from the Capture Stream; a Browse thumbnail needs a new lazy-download pass with its own offline / Wi-Fi-only behaviour. |
| Everything above is 🔍 GUI- and device-unverified | 🔍 Needs verification | cargo 302 / bun 122 / jest 108 green, typecheck / lint / clippy clean. That settles the cursor arithmetic and the migration's shape, not the two screens. No Android device attached since v0.11. |

---

## v0.20.3 — An Object too long to embed

| Issue | Status | Detail / resolution |
|---|---|---|
| One `embed_text` job failed forever in the live Vault | ✅ Fixed | The Object is a captured screenshot whose **caption** ran to 21,493 characters (one sentence repeated 168×, the VLM having generated until its context filled). `embed_input_for` handed all of it to llama-server, which rejected it: `input (3983 tokens) is too large to process. increase the physical batch size (current batch size: 512)`. Fixed at both ends — `EMBED_MAX_CHARS` caps the input, `CAPTION_MAX_TOKENS` caps the caption. |
| **Every Object over ~2000 characters was un-embeddable, on every install** | ✅ Fixed | The real ceiling was never `-c 2048`; it was `-ub`, left at llama.cpp's default 512. Pooled embedding is non-causal so the sequence must fit one physical batch. This has been true since v0.4 and simply had not been reached: the next-largest Object in this Vault is 1,021 characters. A single long note, a PDF's extracted text or a long transcript would each have hit it. `-b`/`-ub` now come from `EMBED_UBATCH` alongside `-c`. |
| **The failing job re-enqueues itself indefinitely** | ⚪ Understood, not changed | `idx_sync_jobs_dedup` is `WHERE status = 'pending'`, so once a job burns `MAX_ATTEMPTS` and turns `failed` it no longer blocks a fresh `pending` row for the same Object. Nothing repairs `embedded_hash` (still NULL after a failure), so the next `enqueue_embed` legitimately re-queues. Correct behaviour once the underlying failure is fixable; it is what made this visible as "keeps on failing" rather than a one-off. |
| **The 21k-character caption** | 🟡 Cleared by hand; re-caption pending | Done in the live Vault 2026-08-01: `content`, `content_text`, `ai_title`, `ai_summary`, `ai_enriched_by` and `embedded_hash` nulled on `019fbc02-ff74-7bfb-8b81-209afa6599fd`, and its three stale `embed_text` rows deleted (the queue now has zero non-`done` jobs). FTS follows via `trg_objects_fts_update`, so search dropped it without a rebuild. **The image has no caption at all now** — its card falls back to the attachment filename per `titleFor`. Deliberately *not* re-enqueued yet: `enqueue_enrichment` would have the **currently installed build** generate the replacement, and that build is the one with no `max_tokens`. Queue the `caption` job after installing a build containing this fix. |
| There is no "re-caption this Object" affordance | 🟡 Open, worth building | Settings → Job queue (Insights → Background work since v0.30; still true there, checked 2026-09-24) has Retry failed and Strip-and-rebuild-AI-tags but nothing that redoes a caption, so repairing a bad one means hand-written SQL. The nearest UI route is renaming the Object, since `update_object` calls `enqueue_enrichment`, which queues a `caption` for an `image` with empty content — discoverable by nobody. |
| A long Object's tail is silently dropped from its embedding | ⚪ Deliberate | 4000 characters is ~750 tokens of English against a 2048-token batch (measured: 4000 characters of real caption text → 765 tokens), so the cap only bites on genuinely long text, and it is a **char** cap standing in for a **token** limit — a script that tokenises much denser than English keeps the headroom. Chunk-and-average was rejected: one Object is one vector throughout this codebase, and `sync::mean_center`, `ASSIGN_THRESHOLD` and `DBSCAN_EPS` are all calibrated on that assumption. |
| Nothing tells the user an embedding was truncated | 🟡 Open, minor | `SyncSummary.awaiting_embedding` distinguishes a stalled drain from an idle vault (v0.19.5) but there is no counterpart for "embedded, partially". For a 4000-character cap on a personal Vault this is noise; it would matter if the cap ever had to come down. |
| **The app has not been launched** | 🔍 Needs verification | The mechanism is verified against a live embeddinggemma-300M — the exact failing input replayed 500 before and 200 after, a full 16-item batch containing it 200, and 8000 previously-fatal characters 200. Verified against the *model*, not through *Tesseract*: no build has been run, Retry failed has not been clicked, and no caption has been watched coming back short. `docs/records/user_test.md` § v0.20.3. |

---

## v0.20.4 — A new card lands where the work is (ADR-0029)

| Issue | Status | Detail / resolution |
|---|---|---|
| A phone capture, or a Ctrl+N note made off-Canvas, landed at the canvas corner | ✅ Fixed | `ensure_inbox`'s grid and `defaultSpot` both aimed at `(100, 100)`. A Canvas is unbounded and its content drifts, so within days that corner is several hundred pixels away from anything the user can see. Replaced by `spawn_anchor`: a fresh row under the live content, measured over every card and box on the canvas. |
| An unaimed card could be placed inside a Collection box it wasn't in | ✅ Fixed | The spiral only avoided cards. A card drawn inside a box frame with `primary_collection_id` NULL reads as filed on both screens, and nothing distinguishes it from one that is. `free_spot_avoiding` now treats box rects as blocked. Board creates keep the old behaviour on purpose — landing in a box there is aimed and gets filed (v0.15.3). |
| **Existing cards are not moved** | 🟡 By design | The fix places *new* arrivals. Anything already sitting up at the old corner stays there — the repair is to drag it, or to let Sync file it. Retro-placing existing cards would move material the user may have positioned deliberately, which ADR-0023 forbids. |
| The canvas grows downward, one arrivals row at a time | ⚪ Deliberate (ADR-0029) | The anchor never reuses gaps higher up. A gap above is where the user has stopped looking; the auto-fit (v0.19.8) follows the content down, so the growth costs nothing but coordinates. |
| The spiral is still written twice, in two languages | ✅ Guarded (v0.31.1): `scripts/lib/spawn-constants-parity.test.ts` reads both files and compares card size, gap and ring count. The algorithm itself is still two copies. | `commands/canvas.rs`'s `free_spot_avoiding` and `lib/spawn.ts`'s `freeSpot` are the same algorithm with the same constants (`SPAWN_CARD_W/H`, `SPAWN_GAP`, ring order), kept in step by comments in both files. v0.20.4 narrowed the exposure — the *anchor* now exists only in Rust — but a constant changed on one side alone still drifts silently. |
| A Custom Canvas gets the anchor but never the box rects | ⚪ Correct, worth knowing | Boxes are Inbox-only (D14), so `canvas_occupancy` returns an empty box list for a Custom Canvas. The anchor still works there (it measures cards). If boxes ever reach a Custom Canvas, that query's `inbox_id` check is the line to change. |
| ~~The TypeScript half is untypechecked and unlinted~~ | ✅ Settled 2026-08-01 | Written in a worktree with no `node_modules`, so the TS gate did not run there. Since run from the main checkout: `bun run typecheck` and `bun run lint` clean, `bun run test` green (cargo 330 / bun 130 / jest 108, 0 failed). The Rust half is 311 tests, five new `v0_20_4`, clippy-clean. GUI still unverified. |
| Everything here is 🔍 GUI-unverified | 🔍 Needs verification | No card has been watched landing. The claim is arithmetic — where the coordinates come out — not what the Board looks like. `docs/records/user_test.md` § v0.20.4 is the script that settles it. |

## v0.20.5 — A failed job says why (ADR-0030)

| Issue | Status | Detail / resolution |
|---|---|---|
| A failed job recorded no reason | ✅ Fixed | `jobs::mark` now takes `Result<(), String>`, so a failure cannot be recorded without one — eight sites read `Err(_) => mark(..., false)` and dropped an error they were holding. `sync_jobs.last_error` + `last_failed_at` (migration 0013), capped at `ERROR_MAX_CHARS`. |
| The failure-marking SQL existed in three places | ✅ Fixed | `insights/mod.rs` and `trash.rs` each had their own copy of the attempts/`failed` UPDATE, so adding the reason naively would have covered one of three. Both route through `jobs::mark`. |
| Nothing announced a failure | ✅ Fixed | Rail badge (ungated) + notification/toast (gated on `notifyJobFailures`, default on), reporting **new failures per pass** rather than a running total. |
| **The whole phase is GUI-unverified, and this phase is entirely GUI** | 🔴 Open | Five `v0_20_5` Rust tests settle `mark`, the retry invariant and the cap. Nothing else is settled. The badge has never rendered, the notification has never fired, the two new Settings cards and the Inspector row have never been seen. `docs/records/user_test.md` § v0.20.5. *2026-09-24: the rail badge has now rendered, in the browser mock during v0.30's visual pass (2026-09-22), which settles its layout and nothing behind it. v0.30 also moved the failed-jobs list from Settings to Insights → Background work.* |
| ~~The TypeScript was never compiled~~ | Settled 2026-08-01 | `typecheck` / `lint` / `bun test` / `jest` could not run in the worktree (no `node_modules`). All four have since run from the main checkout and are green (cargo 330 / bun 130 / jest 108, 0 failed), so `App.tsx`, `Settings.tsx`, `Inspector.tsx`, `queries.ts` and `api.ts` are compiler- and lint-checked. Still never clicked — see the GUI row below. |
| `bg-warn/5` and `border-warn/40` are unproven | 🟡 Open | `--color-warn` is registered in `tokens.css:146`, and `text-warn` is used in `KeyboardSection`/`Insights`, so the base utility is real. The **opacity modifiers** on it are new here and rely on Tailwind v4's `color-mix()` path — plausible, unverified, and a silent no-op if wrong (the card would render with no tint rather than erroring). |
| Auto-retry on launch re-runs genuinely doomed work | ⚪ Deliberate (D3) | It costs one pass per Vault open. Adopted after being argued against: the objection is that retrying hides the symptom, which is true only while nothing can see the symptom. The reason survives the retry, so a job that fails again returns to the list with its explanation. **Once per launch, never on a timer** — a loop is v0.20.3's shape. |
| A pre-v0.20.5 failure has no reason | ⚪ Deliberate | Migration 0013 backfills nothing; those rows read "reason not recorded". Seeding a placeholder would invent an explanation for a failure that predates the recording. Asserted by a test. |
| Nothing still exercises a real model | 🔴 Open — the other half of v0.20.3 | Every test written for v0.20.3 and v0.20.5 is a pure function. A model swap, a changed `-ub`, or a smaller context still passes a green suite and fails in production, which is the pattern that took box layout three releases. `scripts/api-smoke.ps1` is the precedent for the fix; an `embed-smoke` script was scoped out of this phase deliberately. *2026-09-24: a real model has now run through the app once, by hand: v0.28's whisper slot, on a dev build against a copy of the live Vault (2026-09-21, `user_test.md` § v0.28). Nothing automated exercises one, so the row stands.* |
| One failure per job, no history | ⚪ Deliberate | `last_error` holds the latest only. A failure history is a table, and a single-user Vault does not need one. |
## v0.20.6 — A Collection stamps its name as a Tag (ADR-0031)

| Issue | Status | Detail / resolution |
|---|---|---|
| A filing decision was invisible to every Tag filter | ✅ Fixed | A Collection is "usually defined by one or more shared Tags" (CONTEXT.md) but was stored only as `objects.primary_collection_id`. Tags and Collections are separate axes in `FilterBar`, the Folders **Tags** tab and all of mobile, so a card dragged into a box could not be caught by a Tag query. Filing now stamps the Collection's name as an ordinary `source='user'` tag. |
| **Renaming a Collection does not rename or re-stamp its Tag** | 🔴 Open (by design, rough edge) | The Tag is a snapshot taken at filing time. Coupling them would let a Collection rename silently mutate a Tag that other Objects carry for unrelated reasons, and a rename colliding with an existing Tag name would trigger a merge across Objects that were never in that Collection. Objects filed *after* a rename get the new name; the old Tag stays. Renaming a busy Collection therefore splits its members across two tags with no warning. Workaround: merge the two tags by hand (Folders → Tags → merge). |
| Tags accumulate on much-moved Objects | ⚪ Deliberate | Leaving a Collection keeps the Tag — a silent deletion on a drag is invisible data loss, and nothing distinguishes a Collection Tag from an identically-named hand-typed one (that indistinguishability is the design). A card moved A → B carries both. Remedy is the Inspector's tag ✕, which additionally records the opt-out that stops it returning. |
| The Tag vocabulary grows by roughly the number of Collections in use | ⚪ Deliberate | That is the feature, but it means the **Tags** tab is now partly a mirror of the Folder tree. Merging a Collection Tag into another tag is an ordinary tag merge and is **not** reflected back into the Collection — the two stop agreeing and nothing says so. |
| `dismiss_core` is no longer uniformly a status flip | 🟡 By design, worth knowing | It branches on `kind`: `collection_tag` writes `object_tag_optouts` rows before flipping status, because its `dedupe_key` covers a hash of the object *set* and changes the moment Sync files one more Object into that Collection. A kind added later gets the plain path unless it opts in — and a new *batched* kind that forgets to will re-ask about everything the user dismissed. |
| The `dedupe_key` digest must never change | ✅ Guarded (v0.31.1): `v0_31_1_the_digest_value_never_changes` pins the value for a fixed input, computed outside Rust. | `insights::scan::digest` is FNV-1a specifically because `DefaultHasher`'s output is not guaranteed stable across Rust releases — a toolchain bump would silently re-open every dismissed card. There is a test pinning order-sensitivity and separator behaviour, but nothing can catch a deliberate reimplementation. |
| Sync's *tag-suggestion* pass is unchanged and still unattended | ⚪ Unchanged | ADR-0031 narrows only Sync's **filing**, which now proposes rather than writes. `suggest_tags_pass_scoped` still writes `source='ai'` tags directly during a pass, as ADR-0024 describes. The two are easy to confuse when reading the Insights feed: a tag that appeared with no card came from that pass. |
| Backfilled rows re-pull once on the phone | ⚪ Deliberate | Migration 0013 bumps `synced_at` for every Object that gained a Tag, one distinct value each. Without it the backfill would be invisible to mobile forever (ADR-0028). Distinct rather than shared because a phone build sending no `sinceId` pages on a strictly-exclusive `since`, and a tied group split across a page boundary loses its remainder. |
| Everything above is 🔍 GUI-unverified | 🔍 Needs verification | Full gate green: `cargo test --lib` 330 (fourteen new `v0_20_6`), `bun test` 130, clippy clean, tsc clean on shared/desktop/mobile, eslint clean on desktop/shared. That settles the migration's shape, opt-out precedence and the detector's exclusions — **not one pixel**. Nobody has clicked the Insights card, dragged a card into a box, or seen a backfilled tag render. `docs/records/user_test.md` § v0.20.6 is the script. |
| Typechecking a worktree needs main's `node_modules` junctioned in | ⚪ Process note | `.claude/worktrees/*` has no `node_modules` and `bun install` is deliberately never run there. Resolution does **not** fall through to the repo root, because `typescript`, `react` et al. live in `apps/desktop/node_modules`, not the hoisted root. The gate was run by creating four directory **junctions** (`/`, `apps/desktop`, `packages/shared`, `apps/mobile`) pointing at main's, then deleting the reparse points only — never `rm -rf`, which Git Bash would follow into main and destroy the real install. `tsconfig` `paths` are relative (`../../packages/shared/src/index.ts`), so the worktree's own `schema.ts` is what gets checked, not main's. |

## v0.20.7 — Tapping a photo on the phone opens it

| Issue | Status | Detail / resolution |
|---|---|---|
| A photo in the Capture Stream could not be opened | ✅ Fixed | Not a rendering failure — there was no viewer and no tap handler. `CaptureBubble` passed no `onPress` to `Attachment`, which only becomes a `Pressable` when given one, so the 200×150 thumbnail was the entire mobile experience of an image Object. New screen `src/app/image/[id].tsx`. |
| **The whole screen is GUI-unverified, and this phase is entirely gesture** | 🔴 Open | Eleven `v0_20_7` jest tests cover `clampScale` / `fitContain` / `maxOffset` / `clampOffset` — arithmetic, and only arithmetic. No pinch, pan, double-tap or dismiss has happened on a device, and no Android device has been attached in any environment since v0.11. `docs/records/mobile_test.md` § v0.20.7 is the script that settles it. *2026-09-24: the second half is out of date. Release 0.7.0 carried this onto the phone, it has been used there since, and a phone was attached over ADB on 2026-09-24. The checklist is still unworked.* |
| `GestureHandlerRootView` was missing app-wide until now | 🟡 Worth knowing | react-native-gesture-handler has been a dependency since the fork but nothing mounted its root view, so any `GestureDetector` would have been inert on Android. Adding it wraps every existing screen too; nothing else in the app uses RNGH gestures today, so the blast radius is believed nil — but "believed", not observed. |
| The bubble's tap is guarded on the local URI | ⚪ Deliberate | A photo whose bytes haven't reached the device renders `Attachment`'s "downloading…" placeholder and is **not** pressable. The viewer would have nothing to show, and the download it would trigger is already retrying on the Stream's 4s refetch. |
| No share, no save-to-camera-roll | ⚪ Deliberate, out of scope | Desktop's lightbox has "Copy image" (`copy_image_to_clipboard`). The phone equivalent is the OS share sheet, which needs `expo-sharing` / `expo-media-library` — a dependency add, not a UI change. The photo is on disk under `Paths.document/attachments/` either way. |
| No swipe between photos | ⚪ Deliberate, out of scope | The viewer takes one Object id. A pager would need the Stream's image list threaded through the route, and a horizontal swipe competes with the pan gesture at zoom > 1× — the interaction that needs designing, not the plumbing. |
| Zoom state resets on every open | ⚪ Deliberate | The screen unmounts on Back. Persisting a scale across opens is state nobody asked for. |
| `Infinity` and `NaN` collapse to 1× rather than clamping | ⚪ Deliberate | A pinch that starts with two pointers already on the glass can hand the handler a non-finite factor; treating it as a reset is the only reading that can't poison every later offset with `NaN`. Asserted by a test. |
| Browse / Folders images are still not openable | ⚪ Unchanged | Mobile downloads attachment bytes **only** from the Capture Stream (KNOWN_ISSUES § v0.20.2), so there is nothing for a Browse thumbnail to open yet. The viewer resolves by Object id, so it is already the right seam once that lands. |

## v0.20.8 — Everything opens on the phone

| Issue | Status | Detail / resolution |
|---|---|---|
| Nothing but a note opened from Browse, Search or Timeline | ✅ Fixed | `isOpenable` admitted `note` and `custom_canvas` only, and all three screens gated their tap on it. A photo, memo, bookmark, PDF or task row looked pressable and did nothing, with no error and no feedback. Replaced by `openRouteFor`, a total `Record<ObjectType, …>`. |
| A Search result showed only a title | ✅ Fixed | Both list screens rendered a bare `<Text>{rowLabel(item)}</Text>`, so every type looked identical and an untitled Object read as the literal `(image)`. New `components/ui/object-row.tsx` carries the type icon, tint, title and a snippet. |
| **The whole change is GUI-unverified** | 🔴 Open | Ten `v0_20_8` jest tests assert the routing table is total and that a memo never routes into the note editor. No row has been tapped, no memo has played on this screen, and no Android device has been attached in any environment since v0.11. `docs/records/mobile_test.md` § v0.20.8 is the script. *2026-09-24: the second half is out of date. Release 0.7.0 carried this onto the phone and it has been used there since. The checklist is still unworked.* |
| A PDF, video or drawing "opens" to a banner, not to the file | ⚪ Deliberate | The phone can render none of the three. `/note/[id]`'s read-only branch names the Object and says to open it on desktop. A screen that says what the thing is beats a tap that does nothing, but it is not a viewer and should not be read as one. |
| The memo screen's transcript is read-only | ⚪ Deliberate | Desktop's `MemoView` transcript isn't editable either (KNOWN_ISSUES § v0.18). An editor here would be the phone claiming an affordance the Vault's other half doesn't have — and the transcript is machine output the mold pass may still rewrite. |
| `/memo/[id]` and `/image/[id]` share `/note/[id]`'s query key | 🟡 Deliberate, worth knowing | All three read one row under `['note', id]`, so a rename made on one screen is already fresh on the others. The key's name is now wrong for two of its three users; renaming it means touching every invalidation site, which is not worth doing mid-fix. |
| Tapping a Tag in Browse still does nothing | ✅ Fixed in v0.31.30 | The Tags list is vocabulary-only — no bulk tag↔object membership on the phone (KNOWN_ISSUES § v0.11). Out of scope here: this release fixed **Object** rows, and a tag row has no Object to open. It is now the only inert row left on the screen, which makes it look more like a bug than it did. *v0.31.30: the "no membership" premise had been stale since v0.15 Part A2, whose pull writes each Object's tags into `object_tags`; only the read was missing. A tap now opens the Tag's Objects (§ v0.31.30 below).* |
| Long-press-to-rename is unchanged and still absent from Search | ⚪ Unchanged | `isRenamable` still gates it, and Search never had it. `ObjectRow` takes an optional `onLongPress` so adding it is one prop. |

## v0.21 — Pairing is a device, not a secret (ADR-0032)

**The local-network fallback is still unencrypted, and it is on by default.** This is the largest
known hole in the app and v0.21 does not close it — it makes it visible and stoppable.

The server speaks plain `http://` (Android needs `usesCleartextTraffic: true` to permit it at all).
On the Tailscale path that is fine: WireGuard is underneath. On the local-network fallback, anyone
who can intercept traffic on that network — an active ARP spoof works on any switched LAN they have
joined, WPA2 and WPA3 alike; passive capture works on WPA2 with a known password — reads the entire
sync **and lifts a bearer token**, which then pulls the whole Vault at leisure from anywhere that
can reach the port.

Three things that shrink this and do not close it, stated plainly because each is easy to over-read:

- **Tokens are per-device and revocable.** That bounds the blast radius. It does not help until you
  notice, and nothing tells you.
- **Tokens are stored hashed** (`devices.token_hash`). That protects the **database at rest** — a
  snapshot on a backup drive, a copied Vault folder. A token sniffed in flight is fully live.
- **`allowLanFallback` off removes the exposure entirely** by binding the Tailscale address alone,
  so the port is not on the LAN at all. It is default *on* because defaulting it off would break
  every working setup on upgrade, in a release that already breaks every pairing. *(v0.24.11
  flipped the default to off, on the finding that the upgrade reasoning was wrong: `write_config`
  serialises every field, so an existing config keeps its value. Noted 2026-09-24.)*

The fix is **v0.22 / ADR-0033**, planned in `docs/plans/v0.22-encrypted-transport.md`: a per-Vault self-signed cert whose fingerprint is pinned
out-of-band through the pairing QR. It needs a native module on the phone — RN's `fetch` exposes no
trust hook and the OS rejects an unknown cert before any JS runs, and every off-the-shelf RN pinning
library pins at *build* time while ours is generated at runtime. That is the whole reason it could
not be done desktop-side only, and why it ships alone rather than on top of an auth change.

**An old mobile build against a v0.21 desktop fails permanently and cannot explain itself.** The
desktop drops `api_token` on upgrade (D12), so a phone running v0.20.x or earlier 401s on every
request — and the un-paired surface that turns that into a sentence is *in the v0.21 mobile build*.
Ship mobile first or alongside; a desktop-only update strands the phone with "desktop unreachable".

**None of v0.21 has been exercised on real hardware.** No QR has been scanned, no approval dialog
has been clicked, no device has been revoked mid-sync, and no second machine has been pointed at the
port with the fallback switched off. The suite settles the code policy (TTL, single-use, attempt
cap, revocation filtering, the bind decision, the failure wording) and the migration. It settles
nothing about the screens. No Android device has been attached in any environment since v0.11.

**`last_seen_at` is approximate.** It is written from the auth middleware and throttled to once a
minute per device (D10), so a device that synced 20 seconds ago may read as "syncing now" for up to
a minute. Do not render it as a precise timestamp for a recent value.

**A denied or timed-out pairing gives no second chance from the phone's side.** The code is consumed
by the claim, so retrying after a Deny needs a fresh code from Settings. That is intended — a code
that survived a decline would let someone retry until the user mis-clicks — but it does mean an
accidental Deny costs a trip back to the desktop.


## The pull stops paying per statement (2026-08-05, no version — performance)

| Issue | Status | Detail / resolution |
|---|---|---|
| Mobile ran without a journal mode | ✅ Fixed | `db/index.ts` now sets `PRAGMA journal_mode = WAL` and `synchronous = NORMAL` at open. Desktop has set WAL since v0.1; mobile never did. **Confirmed from op-sqlite's build inputs, not assumed:** `SQLITE_DEFAULT_JOURNAL_MODE` is defined in none of `android/CMakeLists.txt`, `op-sqlite.podspec`, or our `sqliteFlags` (`package.json`'s `op-sqlite` block is `{ "fts5": true }`), so the compiled-in defaults applied — `journal_mode = DELETE`, `synchronous = FULL`, i.e. a rollback journal fsynced around every auto-commit statement. |
| `synchronous = NORMAL` is load-bearing, not decoration | ⚪ Deliberate | op-sqlite only compiles `SQLITE_DEFAULT_WAL_SYNCHRONOUS=1` when its `performanceMode` toggle is on (`android/build.gradle`'s `defaultSqliteFlags`; the podspec's `optimizedCflags`). Ours is off. Without the explicit pragma, WAL alone would still fsync every commit and forfeit most of the win. Turning `performanceMode` on is a separate, larger decision — it also flips `SQLITE_DQS=0`, `SQLITE_THREADSAFE=2` and `SQLITE_OMIT_DEPRECATED` — and was **not** taken here. |
| `upsertFromServer` was ~10 auto-commits per Object | ✅ Fixed | One transaction per Object. Write set unchanged. Per-Object rather than per-page on purpose: a page-wide transaction would roll back 499 good rows for one bad one, which is the sync wedge this codebase has already been bitten by twice. |
| The tag-existence check ran twice per tag | ✅ Fixed | `loadKnownTagIds` reads the vocabulary once per pull. The check itself stays — `INSERT OR IGNORE` does not suppress an FK violation, and that is what wedged sync in v0.20. |
| **WAL conversion is one-way in practice** | ⚪ Deliberate | `journal_mode` is persistent: it rewrites the existing `tesseract.db` into WAL on the first launch after this release and stays that way. Nothing reverts it. Two `-wal` / `-shm` sidecar files now sit beside the DB in the app sandbox — anything that copies the Vault file by itself would copy a torn database. Nothing on mobile does that today; a future export/backup feature must checkpoint or copy all three. |
| **`synchronous = NORMAL` can lose the last transactions on power loss** | ⚪ Deliberate | Documented SQLite behaviour: under WAL, NORMAL fsyncs at checkpoints, not at every commit. An **app** crash is still safe; an OS crash or battery pull can drop recent commits. Acceptable here because every durable row on the phone is a replica the next pull re-fetches, and the sync cursor is committed last (`sync.ts` step 6) — a lost tail means a re-pull, not a lost Object. A locally-authored capture that had not yet been pushed is the one thing genuinely at risk, and that window is the seconds between capture and the next sync. |
| **No timing has been measured** | 🔍 Needs verification | The whole case above is an argument from statement counts. Nobody has run a before/after sync on hardware, because no Android device has been attached in any environment since v0.11. Treat the size of the win as unknown; the direction is not in doubt. |
| Everything here is 🔍 device-unverified | 🔍 Needs verification | `db/queries.ts` and `db/index.ts` import op-sqlite and are outside the jest suite by policy (see `apps/mobile/CLAUDE.md` § Testing), so **no test covers any of this change**. The gate being green (cargo 351 / bun 130 / jest 143) says the Rust half behaves and the typed surface didn't move. `docs/records/mobile_test.md` § "The pull stops paying per statement" is the script that would actually settle it. |
| Narrowing `invalidateObjectViews` — examined and **rejected** | ⚪ Deliberate | The audit claimed dragging one card refetches eleven query keys. **It does not, on two counts.** (1) `Board.tsx`'s `onCardMoved` invalidates only inside `if (collChanged)` — a plain move, including a move within a box, invalidates nothing, and the comment there says why: refetching on every drag fights `CanvasSurface`'s optimistic positions. (2) TanStack Query refetches only **mounted** queries; `trash`, `collectionMembers` and `tagMembers` live on other screens, so a Board-side invalidation costs about three refetches, not eleven. What remains is a modest over-fetch on deliberate, IPC-bound user actions. Against that: ~39 call sites across `queries.ts`, `App.tsx`, `Inspector.tsx` and `Board.tsx`, and v0.18's lesson that a **missing** invalidation is silent and shipped (`attachments` was invalidated by nothing, anywhere, for a whole phase). Blunt-and-correct wins here. Don't re-derive this; if it is reopened, the trigger should be a measured refetch storm on a specific screen, not the key count. |
| Rust: two pedantic lints tried and reverted | ⚪ Process note | `redundant_closure_for_method_calls` rewrites `\|r\| r.ok()` as `std::result::Result::ok`; `single_match_else` squashes a `match` with a substantial arm into a one-line `if let … else`. Both were applied, reviewed, and reverted as net-negative. Also learned: the crate is **not** rustfmt-formatted — `cargo fmt --check` reports 677 hunks against the hand-formatting — so `cargo fmt` must never be used to clean up after `clippy --fix`. |


## The linter can see promises now (2026-08-06, no version — tooling + fixes)

| Issue | Status | Detail / resolution |
|---|---|---|
| Desktop + shared linted without type information | ✅ Fixed | Both upgraded to `tseslint.configs.recommendedTypeChecked`. 57 errors surfaced; 30 fixed, the rest configured off with reasons at the config site. |
| `DrawingEditor` swallowed a failed load | ✅ Fixed | `api.getObject(...).then(...)` had no `catch`, so an IPC failure left `initial` null and the screen sat on its loading state indefinitely, silently. Now toasts. **This is the one user-visible behaviour change in the batch** — see `docs/records/user_test.md`. |
| `App.tsx`'s paste listener could raise an unhandled rejection | ✅ Fixed | An `async` function was registered directly with `addEventListener`, which discards the return. Wrapped so the discard is explicit. |
| Nine callback props were checked bivariantly | ✅ Fixed | Method-shorthand props (`onClose(): void`) skip `strictFunctionTypes`. Converted to arrow-property types on `CanvasSurfaceProps` and `ImageLightbox`. Nothing was relying on the looser check — typecheck passed unchanged. |
| `markdown.ts` trusted `MarkdownToken`'s `any` fields | ✅ Fixed | `@tiptap/core` declares `[key: string]: any`, so `token.href ?? ""` gave `""` for a missing href and passed a number or object through for a malformed one. New `tokenString` narrows. |
| `tokens.ts` widened every palette value to `any` | ✅ Fixed | `Object.entries` on an interface without an index signature. Now keyed indexing; `bun run tokens:check` confirms generated CSS is byte-identical, so this was types-only. |
| **`ci.yml`'s lint step is now slower** | ⚪ Deliberate | eslint builds a TS program to run type-aware rules. Not measured — v0.15.2 tuned CI timings carefully, so if the lint job becomes the critical path, that is where to look. |
| **`apps/mobile`'s pairing gate hung the app's first screen** | ✅ Fixed | Found by extending the same rules to mobile. `loadPairing()` reads SecureStore, which throws on Android when the keystore is unreadable — a restored backup, a re-encrypted device. Unhandled, that rejection skipped `setChecked(true)`, so `PairingGate` sat on its `ActivityIndicator` **forever**, with no error and no exit but a reinstall. `setChecked` moved into `finally`; an unreadable store now resolves as *not paired*, routing to `/pairing` rather than returning a UI whose every request 401s. **No test could have caught it** — that file imports native modules and is outside jest by policy. |
| `apps/mobile` upgraded too, by rule name | ⚪ Process note | `eslint-config-expo` already registers the `@typescript-eslint` plugin, so spreading `tseslint.configs.recommendedTypeChecked` fails with `Cannot redefine plugin "@typescript-eslint"`. Enable the rules **by name** instead — that is why mobile has four rules where desktop has the full set. Its 13 warnings are pre-existing and untouched. |
| **`audio-player.tsx` — suspected bug, deliberately not fixed** | 🔍 Needs verification | `player.seekTo(0)` is async, `player.play()` is not, so replay after a memo finishes may start before the seek lands — plausibly the "dead button" that branch was written to fix, still present. Awaiting it is the obvious candidate, but that retimes playback on a path never exercised on a device, and this repo has certified a wrong feature off a green suite three times. `void` preserves shipped behaviour exactly; the question is flagged at the call site and in `docs/records/mobile_test.md`. **Resolve it on hardware, not in the editor.** |
| Excalidraw stays an untyped boundary | ⚪ Deliberate | File-scoped unsafe-family disables on `ObjectCard.tsx` and `DrawingEditor.tsx`, each with the reason inline. Typing the scene means vendoring Excalidraw's element union — a large surface for a thumbnail, and ADR-0010 exists to keep that footprint small. `Array.isArray` remains the real guard. |
| `no-misused-promises` off for JSX attributes | ⚪ Deliberate | `onClick={async () => …}` is the app's idiom and React discards a handler's return, so there is no bug to find there. `checksVoidReturn.arguments`/`returns`/`variables` stay **on** — that is what caught the `addEventListener` path above, so don't widen the exemption to the whole rule. |
| Everything here is 🔍 GUI-unverified | 🔍 Needs verification | Gate green (cargo 351 / bun 130 / jest 143, tsc + lint clean, `tokens:check` clean). That covers the type and lint changes completely, and the `DrawingEditor` toast not at all — no drawing has been opened, and no failing load has been simulated. |

## Search never showed its results (2026-08-10, no version — bug fix)

| Issue | Status | Detail / resolution |
|---|---|---|
| **The Search screen sat on "Searching…" forever** | ✅ Fixed | Reported from a real Vault: type a query, press Enter from the Ctrl+K popup, and the screen never leaves its loading state. **Nothing was wrong with the backend.** Measured against the live Vault (`D:\Tesseract Vault`, read-only copy): `fts_objects MATCH "hackerhut"` returns 10 rows instantly, all 34 Objects carry a text embedding, `sync_jobs` holds zero `failed` and zero `running` rows, and llama-server spawned with the app's exact args was **ready in 1.14s and embedded the query in 0.01s**. `run_search` returns; the answer never reached React. `Search.tsx` called `runSearch.mutate(vars, { onSuccess, onError })`, and TanStack Query drops a call's per-mutate callbacks when the observer has no listeners at the moment the response lands — `MutationObserver.#notify` guards on `hasListeners()`, and `onUnsubscribe` **detaches the in-flight mutation outright** (`addObserver` runs only inside `mutate`, so re-subscribing does not re-attach). `useMutation` subscribes through `useSyncExternalStore`, whose subscription is torn down and rebuilt on mount under StrictMode, and this screen's only automatic search fires from a mount effect — so the Enter-from-the-popup path landed in that window every time. Neither callback ran: no results, no error, `searching` stuck `true`, and the Search button `disabled` behind it. Now `await runSearch.mutateAsync(...)` in `try/catch/finally` — that promise is the mutation's own and settles regardless of who is listening. Same family as v0.21's `PairingGate` hang: **a UI whose exit is a callback that may never fire.** |
| A failed search was indistinguishable from an empty one | ✅ Fixed | The old `onError: () => setSearching(false)` cleared the flag and said nothing, leaving "No results yet — type a query and press Enter." on screen. It now clears results and toasts the error. Worth showing, because `run_search` **degrades** to keyword-only when the embedder is absent rather than erroring — so an error that does reach the frontend is a real fault. |
| Corroborating evidence | ⚪ Note | `search_history`'s newest row was **2026-07-19**, three weeks before the report. History is written only inside the dropped `onSuccess`, so the table is a log of how long the callback had not been firing. |
| **A tag name was never in the search index** | ✅ Fixed | `fts_objects` is external-content over `objects` (migration 0002) and indexes title / ai_title / ai_summary / content_text — there is **no tags column**, so a tag was reachable from keyword search only when an Object happened to spell it out in its own text. Found while confirming the report: `hackerhut` is a tag on 10 Objects in the live Vault and matched only because those notes contain `[[HackerHut]]` in their bodies. Fixed as a **third RRF candidate list** (`search::tag_search`), not by widening the FTS table: folding tags in needs a denormalized `objects.tags_text` plus triggers on `object_tags` **and** `tags`, and a denormalized column that drifts is invisible until someone searches. `rrf_fuse` now takes a slice of lists instead of a fixed pair, and breaks ties on id so repeated identical searches cannot shuffle. A token matches a tag name as a **prefix** (`hacker` → `hackerhut`), which the FTS half deliberately does not do for body text; shorter tag names rank first. Wired into `run_search` **and** `quick_search`, since the popup is where a tag name gets typed first. |
| Audit: other `mutate(vars, { onSuccess })` sites | ⚪ Examined, all safe | Every other call site in `apps/desktop` (`Insights.tsx`, `Folders.tsx`, `Inspector.tsx`, `Trash.tsx`, `Notes.tsx`, `FirstRun.tsx`, `NoteEditor.tsx`'s autosave) fires from a user event or a debounce timer, long past the mount-time subscribe teardown. `Search.tsx` was the only one firing from a mount effect. The rule that keeps it that way is in `apps/desktop/CLAUDE.md`. |
| **GUI-unverified** | 🔍 Needs verification | Gate green (cargo **356** / bun 130 / jest 143, tsc + lint clean) and five new `v0_22_` Rust tests cover `tag_search` and the three-way fuse. What no test covers is the actual fix: the callback-drop is a React runtime behaviour, and `apps/desktop`'s screens have no component tests. **Settle it in the app** — search `hackerhut` from Ctrl+K and confirm results render, then confirm a tag-only match appears. See `docs/records/user_test.md`. |

## OTA was inert from the day it was "set up" (2026-08-14, no version — bug fix)

| Issue | Status | Detail / resolution |
|---|---|---|
| **expo-updates never ran on any shipped APK** | ✅ Fixed | `a50783a "Auto Update Setup"` (2026-07-18) was a **hand edit to `AndroidManifest.xml`**, not an `expo prebuild` — it flipped `ENABLED` false→true and typed in `EXPO_UPDATE_URL` and the channel header. Three of the four keys expo-updates requires got added; `EXPO_RUNTIME_VERSION` did not. `UpdatesConfiguration.kt:287` returns `INVALID_MISSING_RUNTIME_VERSION` when it is absent, and `UpdatesController.kt:80` handles that with a `logger.warn` and falls through to **`DisabledUpdatesController`**. No crash, no user-visible signal, no CI failure. Every release from **0.5.2 through 0.8.2 — roughly eight** — shipped advertising updates with the subsystem switched off, while `release.yml`'s `publish-ota` job dutifully published to a channel no client ever queried. |
| Fix: `appVersion` policy with the value written into the manifest | ✅ Fixed | `app.json` `runtimeVersion.policy` is now `appVersion`, and the manifest carries a literal `EXPO_RUNTIME_VERSION`. The policy is normally resolved by `expo prebuild`, but **`android/` is committed here and never regenerated**, so nothing would ever write it — hence the literal. `scripts/bump-version.ts` gained a row that rewrites it alongside `app.json`'s version and `build.gradle`'s `versionCode`/`versionName`, so one `bun run bump` keeps all four equal. |
| Why not keep `fingerprint` | ⚪ Deliberate | It is the more capable policy — an update reaches every install with matching native state, across version bumps — and it was **rejected on this repo's specific shape**. It needs two things neither of which exists: `EXPO_RUNTIME_VERSION = file:fingerprint`, and the `expo-updates-gradle-plugin` wired into `settings.gradle`/`app/build.gradle` to emit the `assets/fingerprint` file at build time. The only string `expo-updates` anywhere under `android/` today is a comment in `gradle.properties`. The deciding argument was **`scripts/local-release.ps1`**: it builds a signed APK locally in WSL and never publishes an OTA, and it uses the **same release keystore** as CI — so locally-built installs are real, upgradeable artifacts in the wild. Under `fingerprint` those are exactly the installs that would be stranded, because the fingerprint computed by local Gradle must equal the one `eas update` computes on the CI runner days later, and a mismatch is **silent** — the identical failure mode as the bug above, re-entered from a different direction. Under `appVersion` the build path is irrelevant: the value is read from a file, not computed. |
| The cost that was accepted | ⚪ Deliberate | An OTA now reaches only installs on the **same version string**. Bump 0.8.2 → 0.8.3 and every 0.8.2 install needs a new APK. In practice OTA is a hotfix channel for the current release, which is what it is mostly used for anyway. Revisit only if cross-version reach becomes a real constraint — and if it does, the prerequisite is deciding what `local-release.ps1` builds are *for*, not wiring the Gradle plugin. |
| The version now lives in a fourth place | ⚪ Deliberate | This repo already warns about its two version counters (root `CLAUDE.md`), and a hand-written runtime version is another copy to drift. `replaceOnce`'s exactly-once contract is the guard: if a future `expo prebuild` rewrites or drops that manifest key, `bun run bump` **fails loudly** rather than shipping a stale runtime version. That guard is the part that makes this choice safe — don't remove the bump row and leave the literal. |
| **Entirely device-unverified** | 🔍 Needs verification | Nothing here is covered by any test, and it cannot be: expo-updates resolves its config in native Android code at process start, there is no emulator in CI, and mobile's DB/API/sync layers are outside jest by policy. What *is* settled is static — the manifest parses, `app.json` is valid, all four required keys are present, the bump regex matches exactly once, and the validation path in `UpdatesConfiguration.kt` now returns `VALID` by inspection. **What has not happened: no APK has been built with this change, installed, or observed fetching an update.** The first release after this lands is the test. Confirm on hardware that an OTA published for the same version actually applies — and note that proving it requires *two* releases, since there must be an install to update. |

## The local release path never installed dependencies (2026-08-15, no version — bug fix)

| Issue | Status | Detail / resolution |
|---|---|---|
| **`local-release.ps1` built the APK against whatever `node_modules` happened to be in the WSL repo** | ✅ Fixed | The WSL half went `git fetch`/`merge` → version check → `cp` keystore → `gradlew assembleRelease`, with **no `bun install` anywhere**. The WSL checkout is long-lived and only ever merged, so its `node_modules` was whatever the last by-hand install left. CI has always done `bun install --frozen-lockfile` before `assembleRelease` (`release.yml` § build-mobile); the local path never did. Now runs it after the version check, before the keystore copy, with **exit code 13** and an error that explicitly tells you not to fall back to a bare `bun install`. |
| Why it was silent rather than loud | ⚪ The reason it matters | `settings.gradle`'s `expoAutolinking.useExpoModules()` enumerates native modules **from `node_modules`**. A native dependency added on main, built locally without installing, produces an APK that **compiles clean and crashes at runtime** the first time JS reaches the missing module. The embedded JS bundle (`export:embed`) reads the same tree. Only an outright-missing package fails loudly, because `app/build.gradle` resolves `@expo/cli` and `expo/scripts/resolveAppEntry` from there. |
| The doc said "only needed if deps changed" | ✅ Fixed | `docs/ops/local_release.md`'s by-hand path *did* list `bun install --frozen-lockfile`, qualified with "only needed if deps changed" — a judgement call a human has to make correctly every time, about a failure that is invisible when they get it wrong. Now unconditional, with the reason inline. |
| Gradle cache invalidation — considered and **not** added | ⚪ Deliberate | The original plan was to also bust Gradle caches when `apps/mobile/package.json` changes. **Checked, and it isn't needed here:** `apps/mobile/android/gradle.properties` sets neither `org.gradle.configuration-cache` nor `org.gradle.caching`, so autolinking re-evaluates on every configure and the local build has no build cache at all (CI passes `--build-cache` explicitly on its own command line). Adding `rm -rf` of build directories to a 20–40 minute build for a problem that doesn't exist would be a net loss. **If configuration cache is ever enabled, revisit this** — that is the change that would make a stale module list survive a correct `bun install`. |
| Interaction with the OTA fix landed the day before | ⚪ Note | Now that `EXPO_RUNTIME_VERSION` is real, a CI-published OTA **will** apply to a locally-built APK of the same version — the keystore is shared, so Android sees them as the same app. CI builds its bundle from `--frozen-lockfile`; before this fix the local APK could be built from a different tree, and nothing would have distinguished them afterwards. |
| **Unverified** | 🔍 Needs verification | Static only: the PowerShell parses (0 syntax errors), the generated bash passes `bash -n` with all six placeholders substituted, and the `if ! bun install ...; then exit 13; fi` form is correct under the script's `set -euo pipefail`. **No release has been run through the changed script.** The next local release is the test. |

---

# Recorded retrospectively (2026-08-15)

The seven sections below cover work that landed between 2026-08-13 and 2026-08-15 and
was tracked only in `ROADMAP.md` and commit messages at the time. They are ordered by
when the work landed, not by when this note was written, and they sit after the two
dated bug-fix sections above for that reason.

**Verification state for all of them:** everything through **release 0.9.0** has run on
real hardware, desktop and Android, and most of it has been used — so a row here marked
✅ was seen working, not merely compiled. What that does *not* settle is the
`docs/records/user_test.md` / `docs/records/mobile_test.md` checklists, which have still never been worked through
section by section (root `CLAUDE.md` § "Below the waterline means used, not checked").
**Release 0.9.1 — working-tree v0.24.5 — has not run anywhere.** Whether it shipped an APK
is unchecked: its artifacts are inside `releases/v0.8.2-v0.9.1.7z` and the archive was not
opened. **v0.24.6, which reverts its splash visuals back to v0.24.4, has since shipped in
releases 0.9.2 and 0.9.3, both of which did build an APK** — so a build of the reverted
splash exists on disk; nothing records it being installed.

## v0.24 — One warm light (mobile UI overhaul, ADR-0036)

| Issue | Status | Detail / resolution |
|---|---|---|
| The dark theme read as holes, not objects | ✅ Fixed (ADR-0036) | `#191919` flat fills with a uniform border on a `#111111` ground give a surface no direction. Ten primitives in `components/ui/` now own the look — the load-bearing one is `surface.tsx`'s lit top edge plus **one** `bloom.tsx` per screen. A second bloom is the bug that makes every lit edge elsewhere a lie. Palette unchanged; ADR-0017 intact. |
| Six additive tokens | ✅ | `surface-raised`, `surface-floating`, `hairline-top`, `hairline-bottom`, `bloom`, `glow-primary` in `packages/shared/src/tokens.ts`. Desktop regenerates them as unused CSS vars — nothing on that side changes. |
| Every heading rendered at weight 400 after bundling Switzer | ✅ Fixed | RN resolves a weight **by family name** and never synthesises one, so four static weights are four families. `apps/mobile/src/global.css` overrides `.font-medium`/`.font-semibold`/`.font-bold` to switch family. Without those three rules the failure is silent — no warning, correct-looking classes. |
| `src/tw/index.tsx`'s TS2590 suppressions could never all be correct | ✅ Fixed | The "union type too complex" budget is **global**, so which wrapper trips it moves when unrelated code lands — the four new native deps flipped it from `Link` to `Pressable`, and suppressing it there flipped it back. Every flip fails typecheck twice at once (TS2590 where it lands, TS2578 for the now-unused directive). One loosely-typed `useCssElementLoose` seam replaces all of them. |
| Search and Browse had no keyboard handling at all | ✅ Fixed | Both were documented as "presumed broken the same way the Stream was before v0.18.2". They were. |
| `EmptyState` swallowed `style` | ✅ Fixed | `VirtualizedList` clones `ListEmptyComponent` with an inverted list's `scaleY: -1` counter-transform passed through **`style`** — the Stream's empty state rendered upside down. It looks like an unused prop. |
| A caller's `className` lost to the variant it meant to override | ✅ Fixed | CSS resolves a conflict by **stylesheet source order, not attribute order**, so `${variant} ${className}` is silently variant-wins. `lib/cn.ts` (clsx + tailwind-merge — both were declared deps imported nowhere) makes last-wins true. |
| Notes was the fourth row idiom in an app whose CLAUDE.md forbids a fourth | ✅ Fixed | Private `NoteRow` dropped for the shared `ObjectRow`. |
| Browse's Tag rows looked navigable and were not | ✅ Fixed | Styled identically to folder rows while never navigating, which reads as broken. Now visibly non-navigational. |
| Dead Diktafone leftovers held a third palette | ✅ Fixed | ~8 components deleted outright rather than restyled (the file list is in the v0.12 UI-overhaul section's row). Three hardcoded hexes went with them. |
| Blur | 🔍 Needs verification | `BLUR_ENABLED` in `surface.tsx` is the switch. It has shipped on; **whether it janks on the actual device under a scrolling list has not been judged deliberately.** Flip it to `false` if it does. |
| The ambiguity that was the real risk | ⚪ Resolved by shipping | v0.24 landed on top of v0.21, which had also never been on hardware, so a device failure could have been either. Both shipped together in **0.8.0** and paired successfully, which retired the question. |

## v0.24.1 — six fixes from the first hardware session (release 0.8.1)

| Issue | Status | Detail / resolution |
|---|---|---|
| **Grey screen whenever animations were enabled** | ✅ Fixed | `SyncStatusDot` imported `Easing` from **react-native** instead of react-native-reanimated and called it inside a `useDerivedValue` worklet. RN's `Easing` is plain JS and cannot run on the UI thread: it threw, the ReactHost destroyed the instance, and the process survived **with no UI**. Invisible with animations off (the reduceMotion branch returns before touching it), and it also needed a sync in flight, which is why the app "worked for a bit" first. The two `Easing`s have the same shape, so the wrong import typechecks, lints and bundles clean. |
| **Timeline unreadable; a square border around the round mic** | ✅ Fixed | One cause. `PressableSurface` applied `className` to an inner `Animated.View` while `style` stayed on the `Pressable`. `flex-1` is `flex-basis: 0%`, so on a child of the Pressable's *column* it zeroed the card's **height** instead of claiming width in a row — every Timeline title and snippet was clipped away. The same split put `rounded-full` on one node and `borderWidth` on another. Fixed by animating the Pressable itself (`Animated.Pressable` in `tw/animated.tsx`) so className, transform and touch target are one node. |
| Tab bar: pill-on-plate read as near-black on near-black | ✅ Decided on hardware | Took the plan's recorded "docked, rebuilt" fallback, contained entirely in `tab-plate.tsx` exactly as designed. `TAB_BAR_HEIGHT` unchanged, so no screen's padding and no keyboard algebra moved. |
| AI replies were the same colour as your own captures | ✅ Fixed | In dark, `--accent-subtle` and `--secondary` are both `#393028`, so `tinted` and `secondary` render identically. **That collision is in the shared palette and is not mobile's to change** — the reply now takes a neutral surface with an accent left edge and a "Desktop" label. The machine is cool and quiet; you are warm. |
| Segmented control invisible | ✅ Fixed | Track `#222222` against indicator `#23211f` — one value step apart. The track is now the darkest ground so it reads as recessed; the indicator keeps the lit top edge every other raised object has. |
| Notes was fourteen identical brown discs | ✅ Fixed | On a single-type list the type icon carries no information. `ObjectRow` gained `showIcon` and `trailing`; Notes drops the disc for a date, which actually varies down the column. Timeline also promotes the title above the meta line — "NOTE" had been the loudest thing in every card. |
| The shared-palette collision itself | 🔴 Open | `--accent-subtle` == `--secondary` in dark is still true in `tokens.ts`. Mobile routed around it; **any future surface needing "tinted vs neutral" to be visibly different in dark hits the same wall.** Fixing it properly is an ADR-0017 change affecting both apps. |

## v0.24.2 — three centring defects, two root causes (release 0.8.2)

| Issue | Status | Detail / resolution |
|---|---|---|
| Focused tab's icon+label sat left of and below its own indicator | ✅ Fixed | `tab-plate.tsx` measured the indicator's geometry on the **padded** row while the tab items divided the **content** row — two boxes, one arithmetic. They share an unpadded parent now, so the indicator's slot and the item's slot are the same division of the same width. |
| Stream's Settings button and Notes' "New" button sat high against their titles, by *different* amounts | ✅ Fixed | `screen-header.tsx` aligned the row's two sides by their bottom edges and then lifted the actions 4px — a fudge, not a rule, and one whose error scales with the title's line height. The eyebrow moved out of the left column so title and actions share a centre line. |
| Notes' title changed size when you arrived from another tab | ✅ Fixed | It was the only tab root not rendering its title at `display` scale. It is `hero` like the other four. |
| None of it was a spacing value | ⚪ The lesson | All three were reported as "off centre" and none was fixed by nudging a number. A centring bug in a layout system is almost always two boxes disagreeing about which box they are centring in. |
| Seen on the device | 🔍 Partial | Shipped in 0.8.2 and used since, so the screens are not broken. The specific geometry — indicator slot == item slot at every tab width — was reasoned, not measured. |

## v0.24.3 — semantic search stops returning the whole vault (desktop, release 0.8.3)

| Issue | Status | Detail / resolution |
|---|---|---|
| **Typing anything into Search returned every Object in the vault** | ✅ Fixed | The vector half of `run_search` was `ORDER BY vec_distance_cosine(...) LIMIT POOL_SIZE` with **no relevance predicate at all** — a sort of the corpus, not a search. On a 34-Object vault `LIMIT 100` never bites, so every embedded Object entered the RRF fuse for every query. Shipped this way **since v0.9** and invisible for as long, because the results were never *wrong*: the right answer was always first, with the whole vault stapled underneath. |
| `POOL_SIZE` is not a relevance mechanism | ⚪ The trap | A vault over 100 Objects would have hidden the symptom while fixing nothing — the 100 nearest are still 100 unfiltered rows. Exclusion has to be a predicate. |
| The first threshold sweep produced 0.47, and it was wrong | ✅ Fixed, and the reason is the lesson | The sweep read **distances with no titles attached** and concluded that a query whose nearest neighbour was 0.488 must be a query nothing matched. Labelling the rows disproved it instantly: 0.488 was *Cluly for mobile.* — the relevant band, discarded as noise. At 0.47 the query `mobile app tags and folders` kept **1 of 4** genuinely relevant Objects. **A distance without a title is unfalsifiable**; `debug_label_distances` exists so a re-sweep reads names. |
| `VECTOR_MAX_DISTANCE = 0.55` | ✅ Swept on the real Vault (2026-08-14, 36 Objects) | Three bands, not two: ~0.29 exact, ~0.49–0.53 related, ~0.57+ tangential. Two queries with *differently placed* gaps (0.532→0.572 and 0.460→0.563) both bracket 0.55, which is what makes it a threshold rather than a fit to one query. None of `ASSIGN_THRESHOLD`/`DBSCAN_EPS`/`TAG_MIN_SIM` transfers — those compare mean-centred document↔document pairs; this is raw query↔document. |
| A mis-tuned ceiling must cost recall, never everything | ✅ Test pins it | The keyword and tag halves are not gated by the ceiling, so an exact title/body/tag match still returns when the vector half contributes nothing. A future "unify the candidate systems" refactor that puts all three behind one threshold turns a tuning mistake into a search box that returns nothing. |
| A bare category word is a bad semantic query | ⚪ Recorded, not a bug | `application` returns a 0.035 spread across its top 8 — everything equidistant, because a one-word query lands near the corpus centroid. `mobile app tags and folders` returns 0.288→0.532 over the same Objects. This argues for keeping all three systems in the fuse, not for tuning one harder. |
| Raw vs mean-centred space for search | 🟡 Open, downgraded | Search compares in **raw** space; `mean_center` is never called there. The sweep shows raw space does separate on this Vault (0.29–0.45 against a 0.488 floor), so the `QUERY_PREFIX`/`DOC_PREFIX` prefixes are doing their job. It stays open because the gap is **narrow** — as similarity that is 0.55–0.71 signal against 0.512 noise, the same compression `sync/config.rs:10` measured before v0.19.6 centred it. **If remote search on the phone feels low-recall, look here first, not at the threshold.** Measure before changing anything. |

## Desktop, release 0.8.3 — the Alt rebind and the Search restyle

| Issue | Status | Detail / resolution |
|---|---|---|
| Nav shortcuts moved `Ctrl+1..6` → **`Alt+1..6`** | ✅ Changed | `lib/shortcuts.ts` defaults only. Bindings are an **overrides-only** map in `config.json` (v0.16 D1), so a config that had pinned `Ctrl+1` keeps it — the new default reaches anyone who never rebound. `Ctrl+,`, `Ctrl+K` and every editing combo are unchanged. Docs referring to `Ctrl+1..6` were updated with it; the two stale copies left in the repo are inside `.claude/worktrees/`, which is not the checkout. |
| `Ctrl+Q` dropped from `RESERVED` | ✅ Changed | It is not a Windows system combo and refusing it cost a usable binding. `Ctrl+W`, `Alt+F4`, `Ctrl+Alt+Del`, `Ctrl+Shift+Esc` and the editing set stay reserved. |
| Search screen restyle | ✅ Done | Full Tailwind pass over `screens/Search.tsx`: shadcn `Empty` states, an `aria-live` result summary, board/list `ToggleGroup`, "File as Collection" with a count badge, and a warn-toned banner for the keyword-only degraded mode. |
| The recent-searches dropdown was borrowing `.ctx-menu` | ✅ Fixed | It imported that stylesheet and overrode its `position: fixed` back to `absolute` — a hack tying a pointer-positioned menu's CSS to an input-anchored popover. It is now anchored to the input with ordinary popover tokens (`bg-popover`, `shadow-md`) plus `role="combobox"`/`role="listbox"` and arrow-key navigation. `useMenuFit` is for the two hand-rolled pointer menus only. |
| **GUI-unverified in the strict sense** | 🔍 Needs verification | Shipped in 0.8.3 and used since, so Search is not broken. What no test covers and daily use does not exercise: the listbox's **keyboard** path (↑/↓/Enter/Escape, `aria-activedescendant` tracking), the degraded-mode banner (needs the embedding slot absent), and that `Alt+1..6` navigate while the rail highlight follows. See `docs/records/user_test.md` § "Alt rebind + Search restyle". |

## v0.25 — remote semantic search on the phone (ADR-0037, release 0.9.0)

| Issue | Status | Detail / resolution |
|---|---|---|
| The phone could find an Object that *spells* what you typed, not one that *means* it | ✅ Fixed | `searchObjects` is FTS5 with no vector half, and putting the embedder on the phone is exactly what v0.23 removes. So the phone sends a **query string** to `GET /search?q=` and receives **ranked ids** — a few hundred bytes carrying no Object content — and renders them from its own local rows. |
| Two rankers would have been indistinguishable from a transport fault | ✅ Avoided | `run_search_core` is extracted from the Tauri command so the HTTP route runs **the same** fuse. A second implementation on the HTTP side would make the phone the only surface where they disagree, with no way to tell that from a network problem. |
| A ranked id the phone hasn't synced | ✅ Skipped silently, by design | The pull cursor lags by design (ADR-0028), so the desktop legitimately ranks Objects the phone doesn't have. `orderByIds` drops them — it must never throw, never warn, never render a blank row. |
| The desktop's order **is** the answer | ✅ | `WHERE id IN (...)` returns rows in whatever order SQLite likes. Not re-sorting to the given id order discards the entire search and leaves the right Objects arranged at random — the same job as the desktop's `materialize_in_order`. |
| `mode` is what **ran**, not what was asked for | ✅ | A desktop with no embedding slot answers `keyword`, because `run_search` degrades rather than erroring. The screen says so. |
| A search screen whose only exit is a catch block | ✅ Avoided | `remoteSearch` never throws: unreachable, timeout, 403 and a dead token all return `{ ok: false, reason }`, the caller falls back to local FTS, and the notice is a **sentence that stays on screen**, not a toast. Four distinct sentences, because each implies a different thing to do. Same failure shape as v0.21's `PairingGate` hang. |
| The 30s timeout is deliberate | ⚪ Note | A cold `llama-server` load is seconds; a 5s cap would fail the cold path every time while the warm path worked. |
| Refusal over the cleartext LAN fallback | ✅ Enforced on **both** sides | While `allowLanFallback` is on the link is cleartext (v0.22/ADR-0033 fixes it), and a query is more revealing than the object sync already on that wire. The phone reads `lanFallbackEnabled` off `/health` during `resolveBaseUrl` and refuses before composing the request; the desktop **also** 403s. The client half keeps the query off the wire; the server half stops the policy being enforced only by the party that benefits from skipping it. **A missing flag reads as `true` — the gate fails closed.** |
| Local FTS gained prefix matching | ✅ | `meet` finds `meeting`. `ftsMatchQuery` puts the `*` **outside** the quotes, so the quoting stays an injection guard; a punctuation-only or empty phrase returns zero rows rather than an FTS5 syntax error (checked against FTS5, not assumed). Cheap, offline, and it improves the fallback the refusal above makes load-bearing. |
| **`docs/records/mobile_test.md` § v0.25 has not been worked through** | 🔍 Needs verification | It shipped in 0.9.0 and the phone has run it, so the feature is not inert. The route, the transport, the id resolution and the four fallback sentences are all untested layers by standing policy. §1 of that section proves the route with `curl` **before** the phone is involved, precisely because a failure is otherwise ambiguous four ways. |

## v0.24.4 — the first frame is ours (mobile splash, release 0.9.0)

| Issue | Status | Detail / resolution |
|---|---|---|
| **The launch screen was Expo's scaffold default, and had been since v0.11** | ✅ Fixed | A `#FFFFFF` ground, `values-night/colors.xml` an empty `<resources/>`, and `splashscreen_logo.png` the starter template's chevron. The first thing a user saw was a white flash carrying somebody else's logo, in front of a `#111111` app. Three defects, one cause: nobody had looked. |
| `Theme.App.SplashScreen` was the pre-Android-12 form | ✅ Fixed | Parented to `AppTheme` with a single `android:windowBackground`. Android 12 replaced that with `windowSplashScreen*` attributes and **ignores `windowBackground` entirely**, so on any modern phone none of the configuration above was even read — the system drew the launcher icon on a default ground. With no `postSplashScreenTheme` the activity never left the splash theme either, leaving a splash drawable behind every screen for the whole session. Reparented to androidx's `Theme.SplashScreen`, which core-splashscreen backports below API 31, so there is no legacy path to maintain alongside it. |
| `MainActivity.kt` | ✅ Fixed | `SplashScreenManager.registerOnActivity(this)` before `super.onCreate`, and `setTheme(R.style.AppTheme)` commented out. **Both are required** — switching themes before `installSplashScreen()` takes the splash attributes off the activity, which is exactly the state this project was in. |
| Five stock PNGs → two vector drawables | ✅ Fixed | The Tesseract mark as a vector drawable per theme, authored from `packages/shared/assets/logo-3cube-mono.svg`. Crisp at every density, a palette change is a one-line edit, and it is a measured **168KB APK reduction** (176,350 bytes → 7,834). |
| `app.config.ts` gained the `expo-splash-screen` plugin entry | ⚪ Trap insurance | It does not configure the build we ship — `android/` is committed and hand-patched. It exists so a future `expo prebuild --clean` regenerates this splash instead of restoring the placeholder. **Third instance of that trap class**, alongside the ABI pin and the release signing block; `docs/ops/git-release.md` § Gotchas lists all three. |
| The hand-off is an equality, not an approximation | ✅ | `MARK_DP` (160) is the mark's rendered height because `ui/tesseract-mark.tsx`'s viewBox is its own bounding box, and the drawable scales the identical 355-unit box into the same 160dp on Android's 288dp splash canvas. Break it and the mark jumps — **nothing will fail to build.** |
| `hideAsync()` moved to the overlay's own `onLayout` | ✅ Fixed | It had been in an effect keyed on fonts, i.e. the native splash could be dismissed before its replacement was on screen. |
| A forced theme flipped in front of the user | ✅ Fixed | The Light/Dark/System preference is read from AsyncStorage asynchronously, so anyone forcing a theme against their OS launched in the wrong one for a few frames. `lib/theme-preference.tsx` publishes a hydration signal (`useThemeHydrated`, a module store like `pairing-store` — the provider is rendered *by* the component that must read it) and the splash waits on it. Its own 1200ms watchdog covers a promise that never settles, which `.finally` does not. |
| `_layout.tsx` returned `null` until ready | ✅ Fixed | That kept the bare native splash up, and once readiness included the theme it would have **deadlocked** — the provider performing the read lives inside the tree that wasn't being rendered. Providers mount immediately now; only the navigator waits, and it still mounts with `PairingGate` because a `<Redirect>` needs a navigator to redirect within. |
| Reduce motion: `FADE_MS.reduced` is 0, and that is a bug fix | ✅ | Reanimated collapses every `withTiming` to its final value on its own (`ReduceMotion.System`), so a non-zero fade that never runs leaves the overlay's opacity at 0 **while the component stays mounted** — an invisible view swallowing taps. The hold also shortens (620→380ms): with nothing arriving on screen, a longer hold reads as a stall. |
| Nothing waits on an animation callback | ✅ | Every path off the splash is a JS timer plus a 6s unconditional backstop. With animations disabled an animation is exactly the thing that might not run, and **a splash that cannot leave is a dead app with no error message** — the same call `_layout.tsx` makes when it treats a font *error* as ready. |
| `res/drawable/ic_launcher_background.xml` | 🧹 Deleted | Dead resource (the adaptive icon uses `@mipmap/…`; the splash plugin overwrites this path as an upstream quirk), but still compiled, and its `<bitmap>` item could not hold a vector. |

## v0.24.5 — the splash assembles (release 0.9.1 — **nothing here has run**)

> **⚠️ The visual half of this section was reverted by v0.24.6 — read that section
> first.** Every row below about the layer split, the assembly, the bloom height, the
> breath, the wordmark colour and the 500ms hold describes code that no longer exists in
> the working tree. The rows about the three deferred background jobs and about pointer
> events are still live and still true. The section is kept rather than deleted because
> its argument is sound and the next person to have the same idea should find out here
> that it was already built, and why it lost.

Amends v0.24.4, which shipped in 0.9.0. Two of that section's claims are now false and
are corrected here: the native drawables no longer carry the whole mark, and "the mark
does not jump at hand-off" is no longer the check — the hand-off is where the animation
begins.

| Issue | Status | Detail / resolution |
|---|---|---|
| A system splash cannot animate; a JS splash cannot fade in a mark the system already drew | ✅ Resolved by splitting the shape | The mark is a hypercube projection — nested cubes plus the edges between them — so the two splashes were split along the shape's own seams. **Native draws stage one only** (outer hexagon + middle cube), which is still a finished logo, so a launch that never reaches JS shows a whole thing rather than a fragment. `components/splash.tsx` completes it: innermost cube settles in from 0.82 scale, then the connecting edges light up, then the name. Objects first, then what relates them — the shape's logic and the product's. |
| **Two silent contracts** | 🔍 Needs verification (by eye) | (1) Which layers are native is written in the drawables **and** in `NATIVE_LAYERS`/`ASSEMBLED_LAYERS` in `ui/tesseract-mark.tsx`. Disagree and a layer pops at hand-off, or never arrives. (2) `MARK_DP` still has to equal the drawable's rendered height. Both give a clean typecheck, clean lint and a clean bundle when broken. `docs/records/mobile_test.md` § v0.24.5 checks them by eye. |
| The bloom reached the mark for the first time | ✅ | `Bloom`'s default 0.42 height is anchored for screens whose content is at the top; at centre-screen the ramp finished *above* the mark, leaving it in flat unlit ground looking pasted on. 0.62 puts it in the lower falloff — lit from above, ground still going dark below, which is the premise `ui/surface.tsx`'s lit top edge rests on. Still one light, same component, same off-centre `cx`. |
| The wordmark is `text-primary` at 0.55, **not** `text-muted-foreground` | ⚪ Deliberate | muted-foreground is a neutral grey (`#b4b4b4` dark), and neutral grey under a cream mark inside a warm bloom would be the only cold pixel on the screen. |
| **Three background jobs came off the launch path** | ✅ Fixed | `runPipelineQueue` (on-device Whisper/Qwen inference), `useSyncTrigger`'s first sync and `checkOtaSilently` all fired on root mount, against font loading, the theme read, the first screen's queries and the splash's own timers. None has a deadline. They now wait for `splashDone`, ceilinged by the splash's 6s backstop. **The symptom was never a stuttery animation** — reanimated runs the splash on the UI thread, so a blocked JS thread could not touch the fade. It delayed `setLit` and the hold timer: the splash *left late*, indistinguishable from a slow launch. |
| Hold 620 → 500ms | ✅ | Set to just outrun the assembly. Bounded and self-cancelling by construction: the timer runs from mount and the exit needs `ready && held`, so on a cold start it has already elapsed and costs zero. It is only ever spent on a warm start. |
| Pointer events released the moment the fade starts | ✅ Fixed | The app underneath is live by then; holding them meant a screen that looked ready and ignored you. |
| Cost | ✅ Measured | Android bundle unchanged at 7.5MB (the two new modules are ~6.4KB of non-comment source). Everything is opacity or transform on the UI thread; every SVG is drawn once, stacked so animating the inner cube does not re-rasterise the hexagon around it. No new dependency — react-native-svg was already on every screen via `ui/bloom.tsx`. |
| Reduce motion, cheaper | ✅ | The mark renders as **one** `TesseractMark` instead of three stacked layers — nothing is animating, so the split has no purpose and costs three views. Policy unchanged: no animation at all, shortened hold, `FADE_MS.reduced` of 0, no exit path waiting on a callback. The breath is gated on `reduceMotion` **explicitly** rather than left to `ReduceMotion.System` — an infinite `withRepeat` is where trusting the library is least safe, the same reason `SyncStatusDot`'s pulse branches. |
| **Nothing here has been on a device** | 🔍 Needs verification | **No APK that can be confirmed to carry v0.24.5 exists.** 0.9.1 is the only release that would, and its artifacts sit unopened in `releases/v0.8.2-v0.9.1.7z`; the 0.9.2 and 0.9.3 APKs carry v0.24.6, which is the *revert* of this. So this specific arrangement is not installable from anything on disk today. It touches the Android manifest theme chain and `MainActivity.onCreate`: a wrong `Theme.App.SplashScreen` parent or a missing `registerOnActivity` fails at **launch**, not at compile. The layer split also makes the hand-off newly visible — if the drawables and `NATIVE_LAYERS` disagree, the failure is a pop at the exact moment the eye is on the mark. See `docs/records/mobile_test.md` § v0.24.5. |

## v0.24.6 — the splash stops assembling (release 0.9.2 — **nothing here has run either**)

Reverts v0.24.5's visual half back to v0.24.4, which is what release 0.9.0 shipped and
what was found good in use. Keeps v0.24.5's launch-cost half untouched. v0.24.5 was
never in an APK, so this un-does a design that reached one pair of eyes on a local
build.

| Issue | Status | Detail / resolution |
|---|---|---|
| **The assembling splash looked worse than the still frame it replaced** | ✅ Reverted | The layer split was internally coherent and wrong about the medium. The native frame is on screen long enough to be read as *the logo*, not as a first act — so the launch presented a bare cube-in-a-hexagon, held it, then sprouted an inner cube and a web of edges. That reads as a logo finishing loading, not as one assembling. A splash gets ~400ms of attention; a gesture needing a second to make sense has nowhere to happen. Not a defect report against v0.24.5's engineering, which was cheap, correct and accessible — it was simply worse to look at, and the still frame is free. |
| The native drawables carry the whole mark again | ✅ | All four files (`assets/splash/splashscreen_logo{,_night}.xml` and the `res/drawable{,-night}/` copies) restored to v0.24.4 content: web, outer hexagon, middle cube, inner cube. |
| `ui/tesseract-mark.tsx` is whole-mark-only again | ✅ | `MarkLayer`, `LAYERS`, `MARK_STACK`, `NATIVE_LAYERS`, `ASSEMBLED_LAYERS` and the `layers` prop are gone — with the split reverted they had no caller, and a layer-addressable mark left lying around invites re-deriving the decision. **v0.24.5's "two silent contracts" row collapses to one:** there is no longer a native/JS layer split to disagree about, only `MARK_DP` vs the drawable's `0.4507` group scale. |
| `components/splash.tsx` restored to v0.24.4 | ✅ | One `TesseractMark`, bloom rising behind it, wordmark under it, hand-off whose job is to be invisible. Hold back to 620/380ms, fade back to 300ms, bloom back to `Bloom`'s default 0.42 height, no breath, wordmark back to plain `variant="overline"`. |
| **The wordmark was racing the splash's own exit** | ✅ Fixed (v0.24.6) | A real defect in the v0.24.4 design, found while reverting. The wordmark waits on `fontsLoaded`; `_layout.tsx`'s `ready` is `(fontsLoaded \|\| fontError) && themeHydrated`. On any launch where the four Switzer faces settle last — the normal cold start — `fontsLoaded` flipping true started the 340ms fade-**in** at the same instant it started the 300ms fade-**out**. The opacities multiply, so the name ghosted in at about a third of full and died with the overlay: **never properly visible on the launch it was written for**, and worse the faster the rest of the launch got. Fixed with `WORD_DWELL_MS` — a floor measured from the wordmark's arrival (fade + a 140ms beat), not a delay: the hold still runs from mount, so a launch with fonts ready early pays nothing. |
| The new exit gate could have become a new way to hang | ✅ Guarded | `wordmarkSettled` short-circuits to true when `fontsLoaded` is false while `ready` is true — that combination means a font *error*, so no wordmark is coming and waiting would park every such launch on the 6s backstop. The exit now has three gates (`ready`, `held`, `wordmarkSettled`), each with its own escape, `SAFETY_MS` under all three. |
| The native splash phase still shows no wordmark | 🔍 Open question, not a regression | Unchanged from v0.24.4 and from every build that shipped. The drawable draws the mark only, so the name cannot appear until JS is up. Baking it in means converting Switzer glyphs to vector paths **and** risking Android's 192dp icon mask clipping anything placed below the 160dp mark — which is the same constraint that caps the mark at 160dp in the first place. |
| The three deferred background jobs | ⚪ Kept from v0.24.5 | `runPipelineQueue`, `useSyncTrigger` and `checkOtaSilently` still gate on `splashDone`. This was the valuable half of v0.24.5 and it is independent of what the splash draws. |
| Pointer events released at fade start | ⚪ Kept from v0.24.5 | Behaviour, not appearance. |
| Why the reverted design is documented rather than deleted | ⚪ Deliberate | The argument for building the mark inward is a good story about the shape and a bad thing to watch. `components/splash.tsx`'s header and `apps/mobile/CLAUDE.md` both now carry the counter-argument, so the next pass reads it before rebuilding. |
| **Nothing here has been on a device** | 🔍 Needs verification | Shipped in **release 0.9.2**, which — corrected 2026-08-18 — **did** build an APK, as did 0.9.3 after it; the earlier "desktop installer only" note here was wrong. So a build carrying v0.24.5 and v0.24.6 exists in `releases/`; what is missing is any record of it being installed, which leaves this row exactly as unverified as before. What this restores is the arrangement 0.9.0 shipped, so the risk is narrower than v0.24.5's — but four Android drawables and `splash.tsx` were still edited, and the failure mode is at **launch**, not at compile. One question by eye: does the mark hold perfectly still across the hand-off? See `docs/records/mobile_test.md` § v0.24.6. |

---

## v0.24.7 — A card's height stops being a guess (desktop, shipped in release 0.9.3)

`typecheck`/`lint:rust` green; cargo 381 (+1) / bun 130 / jest 179.
**Not seen in the app** — but read that differently from v0.19.1's identical line. This
pass changes six numbers and no rules, and its test is written against the CSS rather
than against the constant it checks, which is the thing the previous three passes could
not say.

| Aspect | Status | Detail |
|---|---|---|
| **An image card hung out of the bottom of its box** | ✅ Fixed | User-reported with a screenshot. `nominal_card_h`'s image budget was 250 against a real card of `max-height: 260` picture plus a ~25px type row. `layout_box` uses that number for the row cursor **and** for the box's own height, so the shortfall came off the bottom of the box, not just off the gap between rows — and `ensure_box_fits`, which reads the same constant, could not grow its way out. Every nominal is now an upper bound derived from the stylesheet. |
| **These constants track CSS and nothing in the build knows it** | 🟡 Permanent, documented | Rust cannot see `object-card.css`, `canvas-card.css` or `BookmarkCard.tsx`'s Tailwind classes. Each arm of `nominal_card_h` now names the file that draws it and `sync/config.rs` carries the arithmetic, but the enforcement is a comment. Change a card's markup without changing these and boxes quietly go back to clipping — a clean typecheck, a clean lint and a green suite the whole way. |
| **Existing boxes stay too short until something touches them** | 🟡 Expected | `layout_box` runs on a membership change, a pin/unpin, a restore, or Sync's `materialize` — never on read and never on launch. So the box in the report keeps its stored height until a card is filed into or out of it, or Sync runs. No data is wrong; the stored `canvas_box_h` is just the old engine's answer. Run Sync, or drag one card in and out. |
| **`normal` line-height is costed at ~1.35×, not measured** | ⚪ Documented | `global.css` sets no line-height anywhere (deliberate — see apps/desktop/CLAUDE.md), so every unstyled line box is Geist's own font metrics, which Rust has no way to read. 1.35 rounds past the ~1.2 those metrics actually produce. The slack is ~2px per card; the direction is the safe one. |
| **The tightenings are the risky half, not the growth** | 🟡 Watch | pdf/video/voice_memo/task/contact went 100–150 → 84, on the ground that `.card-body` renders their title and nothing else (`snippetFor` returns "" for every type but note, `ObjectCard.tsx`). That is true today. Give any of those types a snippet, a thumbnail or a second row on the card and its box clips immediately — the growth cases would merely waste space. |
| **A held card can still be overlapped by the grid** | 🔍 Open (unchanged from v0.19.1) | Unrelated to heights. Pinned cards are laid out *around* only in the sense that the box grows to contain them; the flowing grid does not route around their rectangles. Needs collision-aware packing. |
| **A row is still as tall as its tallest card's *type*** | ⚪ Deliberate | One image in a row of notes makes the whole row 287 tall, which is the visible gap under the notes in the report's screenshot. That is the row model working, not a defect — and it is now honest about the image rather than 37px short of it. Per-card packing is a different feature. |
| **Nothing verified in the running app** | 🔍 Needs verification | The suite settles the arithmetic and the new test settles that the arithmetic is checked against something other than itself. It cannot settle whether the boxes now *look* right, which is the only question this feature has ever failed on. `docs/records/user_test.md` § v0.24.7. |

---

## v0.24.9 — A box you arrange yourself (desktop, released in 0.9.4 and again in 0.11.0)

`typecheck`/`lint:rust`/`lint:ts` green; cargo 389 (+8) / bun 130 / jest 188.
**Nothing seen in the app**, and everything here is judged by watching a box move.

| Aspect | Status | Detail |
|---|---|---|
| **v0.24.7 shipped and appeared to do nothing** | ✅ Fixed, and the diagnosis was wrong first | Release 0.9.3 carried the height correction; the vault's boxes were untouched by it because `layout_box` runs on membership changes and never on launch. Verified against the real DB, not inferred: HackerHut was still `canvas_box_h = 888` with rows at +64/+204/+474/+614, the old engine's exact output, under a binary that had the new constants compiled in. `db::open` now runs one pass, keyed off the `user_version` the file arrived with. **Recorded because the first explanation offered was that the installed build predated the fix — it did not.** The observation (nothing changed) had two candidate causes and the wrong one was asserted before checking which binary was running. |
| **The one-time pass is a Rust step, not a migration** | ⚪ Deliberate | `layout_box` is Rust; expressing its arithmetic in SQL would create a second layout engine, which is the failure ADR-0023 § "One layout engine" exists to prevent. The cost is that it is not visible in `migrations/` — someone auditing the upgrade path by reading SQL will not find it. `0016`'s header and `db::open`'s comment both point at it. |
| **It runs once and cannot be re-run from the UI** | 🟡 Partial | Keyed off `user_version < 16`, so a Vault that has already opened on this build will not do it again. That is right (a launch-time re-layout every time would undo every manual drag), but there is no "tidy every box" command — only per-box **Tidy up now**. Three boxes in the reporting Vault, so not worth a Settings action today. |
| **A locked box's cards can overlap** | ⚪ Deliberate, by definition | Nothing arranges them, so two cards can sit on top of each other and a card can hang half outside (the box grows around it rather than tidying it). That is the deal the lock offers; the way out is one menu click. |
| **Locking is invisible, so the label carries a glyph** | ⚪ Documented | Same argument that gave `box_placed` its pin on a card. Without it, "why isn't this one tidying itself?" has no answer anywhere on screen. The glyph is `--accent-text` so it reads as state rather than as part of the name. |
| **"Tidy up now" runs through the lock** | ⚪ Deliberate | A click the user just made outranks a preference set earlier, and a lock with no way back is a trap. It does mean the menu's two items can look contradictory on a locked box — the toast says "still locked" for exactly that reason. |
| **Locking does not tidy on the way in** | ⚪ Deliberate | It freezes what is there. Tidying first would destroy the arrangement the user was trying to keep. Consequence: locking a messy box keeps it messy, which is correct and will still surprise someone. |
| **Two v0.19.1 issues are answered but not closed** | 🟡 Partial | *An unpinned card you drag inside a box snaps back later* and *Sync now re-flows boxes too* both have a fix now — lock the box. Neither default changed, so both rows still stand for anyone who never finds the menu. |
| **Moving a box now writes N+1 rows** | ⚪ Documented | One `collections` row plus one per positioned member, in a single transaction. A drag already wrote the box row on every drop; this makes a 13-member box a 14-row write on local SQLite. Not measured, and not expected to matter — but it is no longer a one-row update, which is worth knowing before adding a live-drag write. |
| **The translation is silent about Custom Canvas children** | ⚪ Deliberate | `box_members`' Inbox predicate skips them, so a child filed into this Collection but living on another board stays at its own coordinates. There is a test. It does mean such a member is *in* the box by data and never moves with it — correct per D14, and invisible either way since it does not render on this canvas. |
| **`box_placed` is still the only per-card escape** | 🔍 Open | Locking is per-box. A user who wants one card held inside an otherwise self-arranging box still pins it, and the two mechanisms have no shared UI — the card menu says "Pin in place", the box menu says "Lock arrangement", and nothing explains that one is the other's finer grain. |
| **Nothing verified in the running app** | 🔍 Needs verification | The suite settles the arithmetic and the lock's logic; it cannot settle whether the menu reads right, whether the glyph is legible at canvas zoom, or whether dragging a box with 13 cards feels instant. `docs/records/user_test.md` § v0.24.9. |

## v0.24.11 — The security pass (desktop, released in 0.9.5 and again in 0.11.0)

`typecheck`/`lint:ts`/`lint:rust`/`tokens:check` green; **cargo 400 (+11) / bun 130 / jest
228**, all three re-run. The desktop frontend bundles. **Nothing seen in the app.**

Fixes vuln-0018 / 0019 / 0020 from `docs/ops/security_findings.md` and 13 of its 17 dependency CVEs.

| Aspect | Status | Detail |
|---|---|---|
| **The LAN-fallback default flip changes nothing for an existing Vault** | ✅ Fixed, and the old rationale was wrong | ADR-0032 D14 defaulted it on because "defaulting it off would break every working setup on upgrade". It would not: `write_config` serialises every field, so every config the app has written carries an explicit `allowLanFallback` and `#[serde(default)]` fires only for a missing one. What the default actually bought was a *fresh* Vault putting a cleartext port on the Wi-Fi with nobody choosing it. Both halves are pinned by one test. |
| **A fresh Vault with no Tailscale cannot turn Phone sync on** | ⚪ Deliberate | `choose_bind` refuses and names both ways out — start Tailscale, or turn the fallback back on. That message is unchanged from v0.21; what changed is how often it will be seen. It is a refusal with instructions, not a dead end, but it *is* a new first-run speed bump. |
| **A token still never expires** | 🔍 Open, deliberately deferred | `devices` has no expiry column, so a captured token is valid until revoked by hand. Bounding it needs a migration plus renewal on the phone; the renewal half has two failure modes worth designing around (a desktop off longer than the TTL strands the phone; a racing renewal writes a stale token and locks it out with no error the user can act on). Written up in ADR-0032 § Consequences. ADR-0033 removes the threat it defends against, so it is sequenced after. |
| **A self-hosted bookmark gets no preview** | ⚪ Deliberate, with a switch | The blocklist includes RFC1918, unique-local and CGNAT, so a NAS, a router page, a local dev server or anything on your tailnet is refused. The card still opens; it just shows the raw URL, which is what every Bookmark did before v0.17.2. `allowPrivateLinkPreviews` is the way back and is off. |
| **DNS is resolved twice, so rebinding is not closed** | 🔍 Open, stated in ADR-0039 | The guard resolves the host and reqwest resolves it again at connect time. A record that answers differently between the two defeats the hostname arm. Closing it needs a pinned custom resolver; not worth the machinery for a single-user local app whose remaining precondition is "holds a device token you approved". Becomes mandatory if this ever grows a hosted mode. |
| **`retry_failed_on_launch` still re-arms refused preview jobs** | ⚪ Documented | Every Vault open resets failed jobs to `pending` with a clean attempt budget. Harmless now — a refused job re-runs the same check and is refused again for the cost of a DNS lookup — but the amplifier the assessment named is unchanged. |
| **The og:image base URL silently changed** | ✅ Fixed, and it was a bug before it was a finding | `absolutize` now resolves against the URL the page *finally* came from, not the one originally requested. A page redirecting `example.com` → `cdn.example.com` with an `og:image` of `/hero.png` previously resolved it against the wrong host. Nobody had reported it; following redirects by hand is what made it visible. |
| **`POST /pair` is throttled per source address, not globally** | ⚪ Deliberate | Burst 20 per 60s per IP. An attacker with many addresses still gets 20 each — but the per-code cap already bounds what any single request achieves, and a global limiter would let one attacker lock the *owner* out, which is the failure this exists to prevent. |
| **The `/pair` throttle keeps an in-memory map** | ⚪ Documented | Pruned only when it passes 1024 entries, and pruning deliberately keeps any address still inside its window — evicting a spent budget would hand it a fresh one and turn the cleanup into the bypass. There is a test. The map does not survive a restart, which is correct: so does nothing else about a pairing code. |
| **brace-expansion's two CVEs are unfixed** | 🔍 Open, and the reason is the interesting part | It looked like the safer of the two dev-tooling bumps and is the opposite. v1 is `module.exports = expandTop` — a bare function — and v5 exports a **named** `expand`. minimatch v3 does `var expand = require('brace-expansion')` then `expand(pattern)`, so a blanket override gives `expand is not a function` at runtime, inside eslint's and jest's globbing, where nothing typechecks it first. Bun's `overrides` are flat, so there is no per-path scoping to reach only the v5 consumer. Both CVEs are dev-only (unbounded expansion in a glob). |
| **image-size's two CVEs have no published fix** | 🔍 Open, upstream | `image-size@1.2.1`, reached through metro/expo. JXL/HEIF and ICNS infinite loops. Nothing to bump to; revisit when metro or react-native moves. Dev/build-time only. |
| **The §4 hardening watchlist is untouched** | 🔍 Open, next phase | `tauri.conf.json` still ships `"csp": null` while exposing ~100 IPC commands; `opener` permissions are unscoped; path-taking commands have no vault-root containment; model and llama-server downloads have no digest pinning; mobile `allowBackup="true"` includes the unencrypted vault DB and expo-updates has no code signing. All real, all deliberately left out — folding them in would have turned four verified changes into one unverified one. |
| **Nothing verified in the running app** | 🔍 Needs verification | The suite settles the address arithmetic, the budget arithmetic and that the guard is *wired* rather than merely present. It cannot settle the one regression that matters — whether a real redirecting bookmark still gets its title and thumbnail — because no test here may make a network request. `docs/records/user_test.md` § v0.24.11. |

---

## v0.24.12 — One mark, one generator (both apps, released in 0.9.5 and again in 0.11.0)

**Nothing in this phase has been seen running**, and unusually little of it *can* be:
every claim it makes is about how something looks in a taskbar, a launcher or a splash
hand-off. See `docs/records/user_test.md` § v0.24.12 and `docs/records/mobile_test.md` § v0.24.12.

| Issue | Status | Detail / resolution |
|---|---|---|
| The mark's path data existed in **seven** files, with the `MARK_DP` / `0.4507` pair breaking *silently* if either moved | ✅ Fixed | `brand/geometry.ts` is the only source; both halves are now emitted as `MARK_DP` and `MARK_DP / BOX.h`. ADR-0040. |
| The icon plate was `#7C9082`, a Diktafone-fork green in no palette in either app | ✅ Fixed | `DARK.background` `#111111` everywhere. ADR-0017 removed this green from mobile's *UI* in v0.24 and never reached the icons. |
| The glyph was a cold metal gradient (`#fbfbfc`→`#83898f`), likewise in no palette | ✅ Fixed | `MARK_GRADIENT` in `tokens.ts` — four warm stops, midpoint exactly `DARK.primary`. ADR-0036's one warm light is why it is warm and not silver. |
| `apps/desktop/index.html` asked for `/icon.png`; the app had no `public/` directory | ✅ Fixed | The request had 404'd since the project was scaffolded and the WebView showed Vite's default. `public/{favicon.svg,favicon.ico,icon.png,mark.svg}` are generated now. |
| No tray glyph existed — `tray.rs` used the plated app icon in a 16px slot | ✅ Fixed | Two polarities, picked from `SystemUsesLightTheme` and swapped by a thread on `RegNotifyChangeKeyValue`. 🔍 **Both the legibility at 16px and the runtime swap need eyes.** |
| Rasters were downscales of one large source, so the favicon read as a smudge | ✅ Fixed | Every raster is authored at its own size, with each layer floored in device pixels (`MIN_PX`). |
| First cut of the optical sizing used fixed per-tier stroke constants and was **not monotonic** — the 64px icon rendered with less of the mark than the 48px one | ✅ Fixed before commit | Caught by looking at a contact sheet, which is not a mechanism. Replaced by a floor, which makes the mistake unwriteable. Worth remembering: this is the same shape as every other "a green suite certified a wrong feature" entry here. |
| A generated module shipped `outer: undefined` — a template literal interpolated `DETAIL.outer` after `DETAIL` stopped having that field | ✅ Fixed | Caught by adding `brand` to `typecheck` and `lint:ts`. A generator that is not typechecked emits `undefined` into a real file with nothing failing. |
| The whole generated tree was written to `brand/apps/…` on the first run | ✅ Fixed | Targets are repo-relative and were being resolved against the process cwd; `bun run --cwd brand build` runs from inside `brand/`. Resolved against `import.meta.dir` now. |
| **API 24–25 still shows the green launcher icon** | 🔴 Open | `mipmap-*/ic_launcher_*.webp` cannot be regenerated (resvg writes PNG; a same-named PNG beside a `.webp` is a duplicate resource) and cannot be deleted (`android:icon="@mipmap/ic_launcher"` needs a non-v26 fallback). The adaptive XMLs are re-pointed instead, so API 26+ is correct. Android 7.x only. **Expected fix:** a webp encoder in `brand/build.ts`, or `minSdk` 26. |
| The splash hand-off is now generated on both sides — a generator bug would break it in a *new* way | 🔍 Needs GUI verification | The emitted drawables are byte-identical to the committed v0.24.6 geometry, transform, stroke widths and colours; only the header comment differs. That equality was checked with `diff`, but "the file matches" is not "the launch looks right". |
| The launcher foreground is a PNG where the monochrome layer is a vector | ⚪ Deliberate | A vector drawable *can* carry a gradient stroke (`aapt:attr`, API 24+), but one an OEM's renderer declines is an invisible icon at runtime with a clean build. A raster cannot fail that way. |
| `@resvg/resvg-js` is a new native devDependency | ⚪ Deliberate | In its own `brand` workspace so the addon stays out of both apps' trees. Build-time only; neither shipped binary contains it. |

---

## v0.24.13 — the titlebar is not a launcher (desktop, released in 0.10.0/0.10.1 and again in 0.11.0 — **not** in 0.9.5, whose APK predates it)

| Issue | Status | Detail / resolution |
|---|---|---|
| The plated icon read as a black hole in the app's own titlebar | ✅ Fixed | The window icon is now a separate plateless asset (`icons/window-icon.png`); `icon.ico` keeps its plate. Reported from a screenshot, not found by any check — nothing in the repo renders a titlebar. |
| `MARK_GRADIENT` is unusable on transparency | ✅ Fixed | It runs from near-white down, which only works over `#111111`. `MARK_GRADIENT_BARE` is the same hues shifted down. Two ramps is the cost of one mark serving both a plate and an unknown ground. |
| `tauri.conf.json` cannot set a window icon | ⚪ Not a bug | Tauri v2's `WindowConfig` has no `icon` field — verified against `gen/schemas/desktop-schema.json`, not assumed. Hence `tray::apply_window_icon` from `lib.rs`. |
| `type Ramp = typeof MARK_GRADIENT` broke the moment a second ramp existed | ✅ Fixed | `as const` makes the stop colours string *literal* types, so `"#e8c9a8"` was not assignable to `"#fff6ea"`. Caught by the brand typecheck added in v0.24.12 — second time that seam has paid for itself. |
| Matching the pre-v0.24.12 cold silver exactly | ⚪ Rejected | It is what "same as previous versions" literally meant, and a rendered comparison showed it washed out on a light titlebar (`#fbfbfc` into `#f9f9f9`). The old icons had that flaw; reproducing it would have inherited it. |
| The window icon is one fixed asset, not a theme-swapped pair | ⚪ Deliberate | One image serves the titlebar (app theme) and the taskbar button (system theme), and Windows lets those disagree. A pair would be right for one surface and wrong for the other. |
| Nobody has launched the app with this build | 🔍 Needs GUI verification | A 1:1 titlebar mock was rendered and looked at. That is not the titlebar. |

---

## v0.27 — the desktop stops guessing whether the phone is synced (both apps, released in 0.10.1 and again in 0.11.0)

| Issue | Status | Detail / resolution |
|---|---|---|
| **The desktop could not answer "is my phone synced?" at all** | ✅ Fixed | `devices.last_seen_at` witnesses that a phone *spoke*, is throttled to once a minute, and cannot see `objects.needs_push`, which lives on the phone. The phone now reports `{ pendingObjects, pendingAttachments, status }` on every run (ADR-0042, migration 0017). |
| **A desktop "Sync now" had nothing to send a command through** | ✅ Fixed | The phone parks a ~25s `GET /devices/me/commands` while foregrounded. That held request is also the only exact presence signal in the system. |
| **"Sync now" cannot wake a phone whose app is closed** | ⚪ Deliberate, and the UI says so | Android suspends the JS thread, so the channel is foreground-only by construction. `request_device_sync` refuses with `device is not connected` and the button is disabled with the reason beside it. A button that appeared to work would teach the user that sync is broken. |
| **A phone paired before v0.27 reads as "never synced" until it syncs once** | ⚪ Deliberate | All four columns are nullable with no backfill. NULL means *has told us nothing*, which is a third state and not a failure — seeding `0 pending, 'ok'` would tell the user every phone ever paired is synced. |
| `Settings.tsx`'s `lastSeenLabel` said "syncing now" under two minutes | ✅ Deleted | That was the desktop inferring a sync state from a timestamp that cannot carry one — the exact habit this phase exists to end. `lib/device-link.ts` owns every device-time string now, worded as the phone words them. **This is a visible change in Settings**, made so the pill and the device row cannot disagree. |
| `["pairingInfo"]` was invalidated in `Settings.tsx` with no such query anywhere | ✅ Removed | Pre-existing dead line, adjacent to this work. |
| **Two new authenticated routes, added after the 2026-08-21 assessment** | ✅ Reviewed, no findings | `/security-review` run against the branch: nothing at HIGH or MEDIUM. What it confirmed rather than assumed — `CallerDevice` is inserted server-side only and both routes sit inside `authenticated()` above the auth layer, so it cannot be forged or bypassed; `record_sync_report` binds the id from the caller alone (the request body has no id field) and carries `revoked_at IS NULL`; every new statement is parameterised and `DEVICE_COLS` is a `concat!` of literals; `send_command` is reachable only from the Tauri command, never from HTTP, so no device can address another; the reported status reaches React as a text child, and the one `dangerouslySetInnerHTML` in the touched files is pre-existing and fed by a locally generated QR. Body limit 4KB, status clamped to 500 chars. |
| A revoke that lands microseconds after a poll clears auth | ⚪ Known, below the bar | The phone can re-park for up to 25s. The consequence is a stale "connected" dot and one useless `sync` command to a phone whose every subsequent request 401s — no confidentiality or integrity impact. Noted so it is a decision rather than an oversight. |
| A leaked presence registration would leave "Sync now" enabled against a phone that is gone | 🔍 Covered by tests, unverified in the app | `Registration`'s `Drop` frees the slot and carries a sequence number so a late drop cannot evict a reconnected phone's replacement. Three Rust tests pin the release semantics; none of them is an axum handler being cancelled mid-park, which is the real case. |
| A run that starts and is backgrounded leaves `'syncing'` on the row | ⚪ Handled, not prevented | The desktop trusts `'syncing'` only while the phone is *also* connected and the report is under two minutes old; otherwise it falls back to what the phone knew when the run began. It is deliberately never read as a failure — being backgrounded mid-sync is ordinary phone behaviour. |
| The phone reports twice per run where it used to report zero times | ⚪ Accepted | Two small POSTs per 60s cycle while foregrounded, against a sync that is already many requests. The start-of-run report is the only way "syncing right now" can exist on the desktop. Watch battery in `docs/records/mobile_test.md` § v0.27 §1. |
| **Nothing here has run, and the suite cannot settle any of it** | 🔍 Needs GUI verification, both devices | Every exit criterion is two devices talking to each other. 26 new tests settle the state precedence, the staleness override, the migration's non-destructiveness, the presence guard and the status clamp — and nothing about whether a phone and a laptop can reach each other. `docs/records/user_test.md` § v0.27 and `docs/records/mobile_test.md` § v0.27 are the only things that close it. |
| **The mobile command channel could run two loops at once** | ✅ Fixed, and the fix is tested | Backgrounding aborts the parked request, but the rejection lands a microtask later — so a background→foreground toggle faster than that let the old run see the flag flipped back and continue beside the new one, each displacing the other on the desktop forever. A boolean cannot answer "am I still the current run?"; it is a generation counter now. Would have shown up as a phone that flickers connected/disconnected after a few app switches, i.e. as a bad network. The rule moved into `lib/command-loop.ts` so jest can reach it, and the test was **proven non-vacuous by reverting the guard**: the boolean version reports **9** concurrent runs across eight toggles, which is worse than the 2 the audit predicted. |
| **No mobile test could use `async`/`await`, in an app whose hard parts are all asynchronous** | ✅ Fixed | `@babel/runtime` was unresolvable from `apps/mobile` under bun's flattened layout, so `_asyncToGenerator` failed the whole test file at import — including when the `async` was in a module the test merely *imported*. Documented as a known trap since v0.11 and quietly excluding every asynchronous seam from the suite ever since. Added as a dev-only dependency pinned to the 7.29.7 already in the tree (`bun add` resolves 8.x; that would be a second major in one repo). |
| **Stopping the server left phones marked connected** | ✅ Fixed in the same session, by audit | Aborting the accept loop does not cancel the per-connection tasks hyper already spawned, so a phone parked when Phone sync was switched off stayed connected for up to 25s. `server::stop` clears the map. |
| **The channel retried every 15s on an unpaired phone** | ✅ Fixed in the same session, by audit | It now reads the same pairing store `PairingGate` watches and does not start at all — and stops for good when a revoke clears the store, rather than retrying for the life of the app. |
| **A negative pending count would have read as an all-clear** | ✅ Fixed in the same session, by audit | `pending > 0` is what paints amber, so `-5` was quieter than the truth. Floored in `record_sync_report` beside the status clamp, because the handler is untested by policy. |
| **The pill flashed "No phone paired" on every Board mount** | ✅ Fixed in the same session, by audit | It derived a state before the devices query resolved. A wrong *and* alarming sentence is how a status indicator teaches you to distrust it; it renders nothing until both answers are in. |
| The `device-presence` / `device-report` listeners were scoped to the pill | ✅ Moved to `App.tsx` | Settings renders the same states from the same cache and went stale whenever the Inbox was not mounted. |
| Two phones at once | 🔍 Unit-tested only | The pill takes the loudest state and names the phone responsible. Nobody has two paired phones to look at. |
| A desktop restart while a phone is parked | 🔍 Open | The phone should reconnect inside its 15s backoff. Untested in either direction; `docs/records/mobile_test.md` § v0.27 §3 carries the step. |

---

## v0.26 — the transcription queue outlives the screen (mobile + one desktop line, released in **0.11.0**)

| Issue | Status | Detail / resolution |
|---|---|---|
| **Memos recorded back to back were never transcribed** | ✅ Fixed | The drain was foreground-only JS: Android suspends the JS thread on lock, progress is persisted *between* stages and never *within* one, so every interruption restarted that memo from zero — and `created_at ASC` put the longest memo at the head, starving the short ones behind it. An Android foreground service (`modules/pipeline-service/`) keeps the process unfrozen; the queue's code is unchanged in shape (ADR-0041 D1/D2). |
| **Three auto-retries were spent in about a second** | ✅ Fixed | `for(;;)` retried with no delay, so a fast failure walked `transcribe` → `:1` → `:2` → `:failed` before anyone could look at the screen. `nextRetryDelayMs` is 30 s then 2 min, and `listPendingPipeline` skips a row inside its window rather than spinning on it. |
| **A failure recorded nothing at all** | ✅ Fixed | `pipeline.ts` carried a bare `catch {}` — error discarded, nothing stored, nothing logged, one red bubble with no reason on it. `pipeline_error` now holds the reason, shown on the queue row and the bubble, and is cleared by success and only by success (ADR-0030 Part 2). |
| **An untranscribed memo showed a UUID on the desktop Canvas** | ✅ Fixed | `titleFor` fell through to `fileName(attachmentPath)` and an upload is stored as `attachments/{uuidv7}.m4a`. It now reads `Voice memo`, matching `MemoView.tsx` — the card and the detail view had been disagreeing about the same row. |
| **The desktop still cannot title a memo with no transcript** | ⚪ Deliberate | `enqueue_enrichment`'s `has_content` gate is untouched. Loosening it would invent titles from nothing; the fix is to get the memo transcribed, which is the rest of this phase. |
| A row that failed before migration 10 has no reason stored | ⚪ Handled | Rendered as "reason not recorded", never "no reason". Same third-state treatment ADR-0042 gives an unreported device. |
| **A wake lock held over a dead drain** | 🔍 Guarded three ways, unverified | A 2-hour hard ceiling on `acquire`, release in `onDestroy`, and `stopPipelineService()` in the drain's `finally` so a throw from anywhere — `getDb` included — still tears it down. This is the one defect here that costs the user something whether or not they notice. `docs/records/mobile_test.md` § v0.26 §5 is the check: the notification goes away when the queue drains, and stays away. |
| **Building a local Expo module dumps ~108 untracked files into the tree** | ✅ Fixed in audit (`.gitignore`) | `apps/mobile/android/.gitignore` has carried `build/` since the project was scaffolded, but it governs only that directory — and a local module lives in `apps/mobile/modules/`, outside its reach. So `./gradlew :pipeline-service:compileDebugKotlin` left `modules/pipeline-service/android/build/` fully visible to git. Now ignored at the root as `apps/mobile/modules/*/android/{build,.gradle,.cxx}/`, as **directory** patterns with trailing slashes so the committed `build.gradle` sitting right beside `build/` is never caught. This will bite again for the second local module if the pattern is ever narrowed to this one. |
| **A memo recorded during a backoff waited behind it** | ✅ Fixed in audit | `running` is true for the whole drain, so every other trigger — the post-recording one especially — no-ops while it is parked. Sleeping the full two-minute backoff in one call meant a memo captured during it sat untouched until an unrelated row's timer expired: a smaller version of exactly the starvation this phase exists to fix. The wait is now taken in 5-second slices, each of which re-reads the queue. |
| `Notification.Action.Builder(null, …)` was an ambiguous overload | ✅ Hardened in audit | It is overloaded on `(int, …)` and `(Icon, …)`, so an un-hinted `null` leaves resolution to the compiler's specificity rules. Now `null as Icon?`. Cheap insurance in a module whose build failures surface at app launch — and this one did compile, so it was insurance rather than a fix. |
| The manifest and the config plugin were two copies of one fact with nothing checking them | ✅ Fixed in audit | `scripts/lib/pipeline-service-manifest.test.ts` pins the committed `AndroidManifest.xml` against `plugins/withPipelineService.ts`, and both against the Kotlin class names, `expo-module.config.json` and the JS `requireOptionalNativeModule` string. This is the `MARK_DP`/`0.4507` shape and it already cost this repo once. **Its own first draft was vacuous**: `toContain("return START_NOT_STICKY")` passed with the flag flipped, because `onStartCommand` returns in two places and the ACTION_STOP branch still matched. Caught by trying the break; now asserted as the absence of the sticky form plus an occurrence count. |
| **The service is the first native module written in this repo** | 🟡 Compiles and links; still never launched | Every previous native dependency arrived as a package with its own Expo plugin. **Two of the three unknowns were closed during the audit by running Gradle**: `./gradlew projects` lists `:pipeline-service`, so autolinking does pick up `./modules` with no registration; and `./gradlew :pipeline-service:compileDebugKotlin` is BUILD SUCCESSFUL with no warnings from these sources, so the Kotlin is valid against this expo-modules-core. What is still open is **runtime** — whether the module registers under the name JS asks for, and whether Android grants the service — which only a launch settles. The APK it lands in also carries v0.24.8, v0.24.10, v0.24.12 and v0.24.13, none of which has run on a phone, so a launch failure there still has several candidate causes. |
| **Foreground-service policy is OEM-dependent** | ⚪ Known, and the claim is worded down | Battery optimisation on Xiaomi, Samsung and OnePlus kills long-running services by rules of their own, and `dataSync` on API 34+ has a documented daily time budget. The honest claim is "survives screen-off and app-switch on a stock device", not "always runs". |
| **Swiping the app out of Recents may still stop JS** | ⚪ Stated rather than fixed | `android:stopWithTask="false"` keeps the service alive, but some OEMs tear the RN host down with it. That case resumes at next launch, which the persisted `pending_pipeline` already makes safe. Claiming more would be claiming something no test here can check. |
| **A 28-minute memo is still 30–60 minutes of phone CPU** | ⚪ Out of scope by plan | This phase makes that time *available*; it does not shorten it. Changing the Whisper tier is the biggest lever and is a quality regression nobody asked for — one phase, one variable. The first real run may be what argues for the desktop transcription slot instead. |
| **The desktop transcription slot would make most of this redundant for long memos** | ✅ Decided 2026-09-17 (ADR-0043), built v0.28 | The audio is already in the Vault and the desktop already has `sync_jobs`, three attempts, `last_error`, a rail badge and a Retry failed button — this phase builds a smaller copy of all of it on the phone. Built this way first because mobile capture has to work with the laptop asleep, off, or a continent away. Worth settling explicitly rather than drifting into two queues. *Settled (status updated 2026-09-24): ADR-0043 keeps both queues on purpose. The phone keeps every memo it records, because capture must survive the laptop being off, and the desktop takes only what the phone provably cannot do. v0.28 built the desktop half; the explicit hand-off is v0.29, unbuilt.* |
| **Stop on the notification is "stop after this one"** | ⚪ Honest limit, stated in the checklist | A `whisper.rn` call cannot be cancelled once it has started, so `cancelled` is checked between memos rather than inside one. Stop takes the notification and the service immediately and the queue takes no further memo; the one in flight finishes its stage. The alternative is throwing away a transcript the phone has already paid minutes of CPU for. `docs/records/mobile_test.md` § v0.26 §5 words the step accordingly. |
| `OBJECT_COLS` gained a column and nearly reached a write path | ✅ Caught in audit, comment hardened | Adding `pipeline_error` to that constant is safe only because every use is a `SELECT` and `upsertFromServer` spells its INSERT out by hand. Had it been interpolated there, the pull would have blanked the reason a memo failed on every cycle, silently, and only on rows the desktop happened to return. The call-site comment now says *why* the explicit list exists rather than only that it does. |
| `pipeline_started_at` was written by the drain and read by nothing | ✅ Fixed in audit | It cost an UPDATE per stage and told no one anything. A row still carrying one while the queue is **not** running is a stage that was interrupted — the app killed, or the process frozen part-way through — which is the exact condition this phase is about, so the queue row now says "interrupted — will resume" instead of "Queued". Not a failure and needs no action: `pending_pipeline` is persisted. |
| `hasWav` meant "has a path", not "has a file" | ✅ Fixed in audit | The row menu decides whether to offer a retry from it, so a row whose file had vanished still got a Retry that could only fast-fail again — the one thing the terminal-on-first-attempt rule exists to prevent. The missing-file fast-fail now clears `wav_path` too, in its own statement: every *other* failure must leave that column alone, because losing it is what makes a memo unrecoverable. |
| Settings promised background transcription unconditionally | ✅ Fixed in audit | On a build where the native module failed to link, `requireOptionalNativeModule` returns null and every call no-ops — so the only symptom would have been memos quietly not finishing, which is indistinguishable from the bug this phase fixed. The footnote reads from `isPipelineServiceAvailable()` and says so instead. Given that a linking mistake is this phase's top risk, that sentence is the cheapest diagnostic in it. |
| Dragging does not push the other rows aside | ⚪ Deliberate, and forced | `react-hooks/immutability` is an error here and refuses an assignment to any shared value the component did not create — as a prop **and** at module scope, checked in that order. So there is no cross-row drag state: the dragged row rides over the slot it will take, and the list re-reads from the database after the drop. |
| **Nothing here can be settled by the suite** | 🔍 Needs GUI verification, on a phone | 25 new jest tests cover reorder arithmetic, the backoff schedule and the migration's column list, and all three groups were proven non-vacuous. Every other claim this phase makes is about a phone with its screen off, and there is no emulator in CI. `docs/records/mobile_test.md` § v0.26 and `docs/records/user_test.md` § v0.26 are the only things that close it. |

## v0.28 — the desktop transcribes what the phone cannot (desktop + one mobile line, unreleased)

🔍 **The app has never done this end to end.** *Narrowed twice on 2026-09-21.* The decode is
settled, and `whisper-server` has now transcribed the 28:30 memo outside the app with the
binary the picker chooses, the model the registry declares and the flags `ai::transcribe`
passes (12.3 s, 10,514 characters — `user_test.md` § v0.28). What remains unwitnessed is
everything the **app** owns: that it spawns the slot, drains a `transcribe` job, writes
`content`, enqueues enrichment, syncs to the phone, and names the right missing half when a
download is incomplete. Those are the checklists, and exit criterion 7 is still a human.

✅ **Settled 2026-09-21: the decoder, on the real memos.** All six measured Vault memos decode
at exactly their `ffprobe` duration, including the 28:30 one (1710.400 s, 27.4M samples, 3.6 s),
and one was compared sample-for-sample against an ffmpeg reference decode: **100% of 409,600
samples within ±1 LSB, SNR 65.3 dB**. The framed WAV reads back as `pcm_s16le / 16000 / mono`.
Numbers and method in `user_test.md` § v0.28.

🐞 **`retry_failed_on_launch` retries nothing, whenever any failed job is also backlog-eligible.
Pre-existing (v0.20.5), not v0.28 — found by v0.28's verification run on 2026-09-21.**

`retry_failed` is one blanket statement:

```sql
UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE status = 'failed'
```

`idx_sync_jobs_dedup` is UNIQUE on `(object_id, job_type)` **WHERE status = 'pending'** — a
*partial* index, unchanged since migration 0001 and carried verbatim by 0018. So a **failed**
row never blocks `enqueue_backlog` from inserting a **pending** row for the same object and job
type; both then exist. `vault.rs` runs `enqueue_backlog` at line 506 and
`retry_failed_on_launch` at line 511 — five lines apart, same function, that order, every vault
open. The UPDATE hits the collision, **the whole statement aborts, and zero jobs are retried**,
leaving only `[tesseract] could not retry failed jobs at launch: UNIQUE constraint failed`
on stderr while Settings tells the user *"Tesseract retries them once automatically the next
time it starts."*

Observed live: four `title_summary` jobs failed, and the next launch retried none of them.

**v0.28 does not cause it but makes it easy to reach**, because a memo that has just gained a
transcript is precisely an object that becomes backlog-eligible for `title_summary`. A fix is
small — skip rows that would collide, or delete the redundant failed row — but it is v0.20.5
machinery and was left alone rather than folded into a desktop-transcription phase.

⚠️ **The phone still has the repetition-loop default; the desktop no longer does.** Measured
2026-09-21: whisper's unlimited decoder context (`-mc -1`) makes a long memo degenerate into a
repetition loop — on the Vault's 28:30 memo it lost ~40 s of speech to *"I am telling you. I am
telling you. … Thank you."* and ran 2.5× slower. The desktop now passes **`-mc 0`** and recovers
a third more text at a tenth the repetition; `apps/mobile/src/ai/transcription.ts` sets
`language`, `translate` and `temperature` but **not** `maxContext`, so `whisper.rn` is still on
the unlimited default and a long memo transcribed *on the phone* still degenerates.

This is a real divergence in what the two devices produce from the same audio, which is exactly
what ADR-0043's one-owner rule is meant to keep from mattering — but the parity test
(`whisper-model-parity.test.ts`) pins only the **model weights**, not the decoder parameters,
so nothing catches it. **Not fixed here because v0.28 is explicitly desktop-only** (§ Scope
puts any change to the phone's pipeline out). The fix is one option on the phone's
`transcribe` call plus an extension of the parity test to cover decode params; it belongs with
v0.29's mobile work.

⚠️ **The whisper runtime is ~674 MB on an NVIDIA machine, not ~8 MB.** The ~8 MB figure is
`whisper-bin-x64.zip`, the CPU build. `whisper-cublas-12.4.0-bin-x64.zip` is 674,539,285 bytes
because it carries the CUDA runtime — `ggml-cuda.dll` alone is 520 MB and `cublasLt64_12.dll`
452 MB, which is also why the extractor must keep **every** DLL. Enabling transcription on a
GPU machine is therefore a **~1.25 GB** download once the 574 MB model is added, and the
Settings card now says so rather than starting it unannounced.

⚠️ **The resample and downmix paths never run in production.** Every m4a in the Vault is
*already* 16 kHz mono — the phone records at whisper's own rate — so `resample_linear` and
`downmix_to_mono` are both no-ops on every file this feature exists for. The plan called a
wrong-rate resample the phase's highest-severity failure; on the actual data it cannot occur.
They are exercised only by the 44.1 kHz fixture and the synthetic tests, and the case they
genuinely cover is an **imported** recording, not a phone one.

⚠️ **A decoded AAC file exceeds full scale.** Both fixtures decode to a peak of ~1.027, because
a lossy transform codec does not reconstruct a clipped waveform inside ±1.0. Harmless, and
handled — `to_wav_16bit_mono` clamps before casting — but worth knowing before anyone treats
`decode_to_mono_16k`'s output as normalised, or adds gain anywhere in this path.

✅ **Fixed here: eight decode tests that never decoded anything.** Every `ai::audio` test written
during implementation ran on a `Vec<f32>` the test itself built, so removing `"aac"` from
symphonia's cargo features — the most likely regression in this phase, since both features are
opt-in and nothing else references them — left the entire suite green while the decoder
supported no codec at all. Two committed fixtures (13 KB + 17 KB, AAC-LC at the Vault's exact
parameters) close it: dropping the feature now fails exactly three tests with
`unsupported audio codec (CodecType(4100))` and passes the other 27. **The generalisable form:
a test that constructs its own input cannot witness a missing dependency.**

⚠️ **The six-hour abandonment window is a heuristic, and it is load-bearing until v0.29.**
`TRANSCRIBE_ABANDONED_AFTER_MS` decides which memos the desktop takes. It exists because the
desktop **cannot see `wav_path` or `pending_pipeline`** — both are mobile-local and never
pushed (`api/sync.ts`'s allowlist) — so its entire view of an un-transcribed memo is "has
audio, has no content", which is equally true of a memo recorded ninety seconds ago that a
phone is transcribing right now. Without the window, both devices decode the same audio and
race to write `content` under last-write-wins.

The known imperfection: **a phone offline for longer than the window comes back and re-does
work the desktop already finished.** The cost is wasted CPU and an LWW overwrite with
equivalent text, not data loss. ADR-0043's explicit one-owner state (v0.29) removes it, after
which the window survives only as the fallback for a phone that has never reported.

⚠️ **The CPU path will ship untested.** `whisper.cpp` publishes no Vulkan build for Windows, so
acceleration is cuBLAS on NVIDIA and CPU everywhere else. The development machine has an
RTX 4060, so cuBLAS is what gets exercised and the CPU branch is the one nobody will have run.

⚠️ **The whisper runtime is pinned to a nightly tag, by necessity.** whisper.cpp's semver
releases (`v1.9.4`, `v1.9.3`) carry **zero assets**; the Windows binaries exist only on its
nightly `b####` tags. `download_whisper_server` therefore scans `/releases` for the newest one
that actually has the asset it wants, rather than asking for `/releases/latest` the way
`download_llama_server` does — a straight copy of that function would have downloaded nothing,
forever, with an unhelpful error. A nightly is not a stability contract: if upstream renames
its assets the download fails loudly naming what it looked for, which is the intended failure
mode, but it is a maintenance edge that does not exist for llama-server.

⚠️ **Only AAC-LC is covered.** `symphonia`'s AAC support is rated "Great" — "most streams play
with potential minor issues". *Updated 2026-09-21*: that the common case decodes is no longer
merely hoped for — all thirteen m4a files in this Vault are AAC-LC and six were decoded and
checked against ffmpeg. What remains uncovered is everything else: **HE-AAC, ALAC, or an
imported recording in any other container** fails by name rather than producing silence, and
failing-by-name is still the only guarantee pinned for them.

✅ **Fixed here: `sync_jobs.job_type`'s CHECK constraint silently discarding a new job type.**
Worth recording because the mechanism generalises. `insert_job` is an `INSERT OR IGNORE`,
written to swallow duplicate enqueues — and `OR IGNORE` swallows a **CHECK violation** exactly
as quietly. Adding the `transcribe` job type without migration 0018 produced an enqueue that
counted the right eligible memos, returned success, and wrote nothing at all, with no error at
any layer. **Any future job type needs a migration**, and the test for one must assert on the
row rather than on the call's return value — the return value was already correct while the
table stayed empty.

✅ **Fixed here: the Capture Stream promising transcription nobody was doing.**
`CaptureBubble.tsx` printed "Transcription pending…" whenever `content` was empty, without
consulting the queue, so a memo restored by sync claimed to be queued while
`/transcription-queue` correctly showed nothing. The branch's own comment already said the two
cases were different. It reads "No transcript" now, and gains an action in v0.29.

---

## v0.28.1 — two servers, one directory (desktop, fixes a bug shipped in **0.12.0**)

Reported from a live Vault on 2026-09-22: four `embed_text` jobs failed within five minutes
of the audio slot being downloaded, all with the same line in the Job queue.

🔴→✅ **Fixed here: whisper's download replaced llama.cpp's libraries.**
`download_llama_server` and `download_whisper_server` both extracted into `{ai_root}/bin`,
flattened, keeping **every** `.dll` in the archive. llama.cpp and whisper.cpp each ship
`ggml.dll`, `ggml-base.dll`, `llama.dll` and nine `ggml-cpu-*.dll`, built from different ggml
commits, and ggml has no stable ABI. Whichever slot downloaded second won, and the other was
left with its own executable calling into a stranger's libraries. On the reporting machine the
July llama-server met September's ggml and died with
`llama_init_from_model: failed to initialize the context: Unsupported ctx type`, then exit code
`0xC0000005` (access violation). Each server now downloads into its own directory
(`bin/llama`, `bin/whisper`), which is sufficient because Windows resolves a DLL from the
loading executable's directory first.

Two things worth keeping:

- **The shared directory was justified in a comment, and the justification was the bug.** It
  read "It shares `{ai_root}/bin` with llama-server because they are both 'the binaries this
  app fetched', not because they are related." Both halves are true. Neither is the question:
  what decides the layout is which file each executable loads at startup.
- **The flat directory is now read-only and distrusted when it holds both executables.** An
  install that only ever fetched llama is still coherent and keeps working from where it is,
  so the fix costs a re-download only to someone it actually broke. Which of two co-located
  servers still works is not decidable from the file names, so neither is used.

🔴→✅ **Fixed here: a failed extraction left the slot permanently half-updated.**
Both loops wrote each file straight into the destination with `File::create`, and the only
post-check was that the executable *existed* — which a stale one satisfies. One locked or
failed file therefore left two builds' libraries side by side with no error and no way back.
Extraction now runs into a staging directory and the destination is replaced only once the
whole archive is out and the executable is confirmed present. A running server holds its files
open and makes the swap fail, which is reported rather than worked around.

🔴→✅ **Fixed here: the supervisor guessed at a cause it had already ruled out.**
A child that exited before becoming ready produced
`… exited before becoming ready (exit code: …) — port NNNNN may be held by another process`.
That clause was appended unconditionally, and it is the one explanation `pick_port` has already
eliminated: it binds the preferred port itself and falls back to an ephemeral one when it
cannot, so a reported preferred port proves the port was free. Worse, `stderr` was
`Stdio::null()`, so the child's actual explanation was discarded at the moment it was most
needed — diagnosing this took running `llama-server.exe` by hand with the app's own arguments.
The supervisor now drains stderr on a background task, keeps the last 8 lines (capped at 600
characters, same reasoning as `ERROR_MAX_CHARS`), and reports them on both the crash and the
timeout path. Draining is concurrent with the readiness poll on purpose: an unread pipe fills
and blocks the writer, so a chatty server would hang instead of starting.

🔍 **Not verified in the app.** The suite covers the directory split, the staging swap and the
predicate; nothing here has been watched fixing a real Vault. The reporting machine still has
the poisoned flat directory, and confirming the fix means re-downloading both slots and
watching the four failed jobs succeed on retry.

🔴 **Still shared, deliberately untouched here: the bundled `resources/bin`.**
Both resolvers still fall back to one `resources/bin`, so the same collision would return if a
build ever bundled both servers. It cannot today — `scripts/fetch-llama-server.ps1` puts
llama.cpp there and nothing puts whisper.cpp there — so this is a latent shape, not a live bug,
and splitting it means moving a Tauri `resources` path rather than changing a function. Fix it
in whichever phase first bundles the audio slot.

🧹 **Narrower consequence: `sweep_orphans` now looks in the new directory.**
It reaps by exact executable path (`llama_server_path`), so a llama-server orphaned from the old
flat `bin/` is no longer matched and survives until the machine restarts. Harmless by
construction — the supervisor already falls back to an ephemeral port, so an orphan costs RAM
and not a slot — and self-correcting, because nothing spawns from the flat directory any more.

---

## v0.28.2 — the retry that retried nothing (desktop, fixes bugs shipped in 0.12.0/0.12.1)

Reported from a live Vault: *"the rerun the jobs we have in the setting is not really
working for some reason."* It was not working at all, and had never worked on that Vault.

🔴→✅ **Fixed here: `retry_failed`'s UPDATE rolled back against a partial unique index.**
`idx_sync_jobs_dedup` is `(object_id, job_type) WHERE status = 'pending'` — **partial**, so
it forbids two *pending* jobs for one object and says nothing about a `failed` row sitting
beside them. `insert_job`'s `INSERT OR IGNORE` therefore enqueues a fresh pending job for an
object whose previous attempt is still sitting failed, and the reporting Vault had four such
pairs (failed rows last attempted 10:24–10:27, pending twins created at 12:44:50 and never
attempted). The retry was one blanket statement:

```sql
UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE status = 'failed'
```

Flipping a failed row into `pending` collides with its twin, so SQLite raised
`UNIQUE constraint failed: sync_jobs.object_id, sync_jobs.job_type` and **rolled the entire
statement back**. Zero jobs retried, on every press. Confirmed by running that exact UPDATE
against a copy of the live database before changing anything. `retry_failed_on_launch` was
broken identically, so v0.20.5's retry-once-per-launch had been dead there too — and it only
`eprintln`s, so nothing recorded it.

The fix runs both statements in one transaction: delete the redundant pending twin, then
flip. **The failed row is the one kept**, because it carries `last_error` and ADR-0030
requires the reason to survive the move back to `pending`; the twin has no history. The
`object_id IS NOT NULL` guard matches the index exactly — vault-wide jobs (`purge_trash`,
`name_cluster`) have a NULL `object_id`, which SQLite treats as distinct in a unique index,
so they never collide and must not be deleted as though they had.

**The rule worth keeping:** a partial index constrains only the rows inside its `WHERE`, and
a statement that moves a row *into* that predicate must be written as though the index
applies — because it does, at the destination.

🔴→✅ **Fixed here: the failure was invisible.**
`Settings.tsx`'s retry had `try/finally` and **no `catch`**, so the rejection went nowhere:
the button spun, reset, and reported nothing. It now toasts the retried count on success and
the error on failure. A command that returns a count must render the count, or "it did
nothing" and "it did nothing visible" are indistinguishable from the outside.

🔴→✅ **Fixed here: "Download all defaults (0 + server · 0 MB)".**
On a Vault with every model already present and only the runtime binaries missing, the
button offered zero things at zero megabytes — while the banner directly below it told the
user to press that button. Two separate misreports in one label: `missingSizeMb` sums
`missingDefaults` only, so neither runtime contributes a byte, and **whisper-server was never
named at all** even though `downloadAllDefaults` fetches it and the comment above the flag
asks for the two to be reported separately. The label now counts models and runtimes
separately and prints a size only when one is known.

🔍 **Not verified in the app.** The suite covers the retry transaction. Nothing has watched
the button clear a real queue, because the reporting Vault also cannot resolve
`llama-server.exe` at all (v0.28.1's directory split refuses its poisoned flat `bin/` until
both runtimes are re-downloaded), so no job there can drain regardless of retry.

---

## v0.28.3 — the llama picker asked the wrong endpoint (desktop, fixes a long-standing bug)

Found while testing v0.28.2 on a dev build: "Download all defaults" left `bin/whisper`
holding 23 files and `bin/llama` **empty**, and the "llama-server.exe not found" banner
never cleared.

🔴→✅ **Fixed here: `/releases/latest` has not carried a Windows build for some time.**
`download_llama_server` asked `https://api.github.com/repos/ggml-org/llama.cpp/releases/latest`
and looked for an asset containing `bin-win-vulkan-x64`. GitHub's `latest` is the newest
**non-prerelease**, and llama.cpp now publishes semver releases alongside its nightly build
tags. Queried on 2026-09-22:

```
tag: v0.4.1
asset count: 1
matches bin-win-vulkan-x64: NONE
```

Every real Windows binary lives on the nightly `b#####` tags — `b11099` had 33 assets
including `llama-b11099-bin-win-vulkan-x64.zip`. So the download failed on its **first
lookup**, for every user, on every version that had this code. It had already created an
empty `bin/llama` on the way, which is the state the dev build was found in.

`pick_llama_asset` now walks `/releases?per_page=20` newest-first and takes the first
release carrying a wanted asset, mirroring `pick_whisper_asset`. It matches **substrings**
rather than exact names, because the build number is baked into the filename and no exact
name survives a release.

**This was predicted, in this repo, and not acted on.** `pick_whisper_asset`'s doc comment
has said since v0.28: *"whisper.cpp's semver tags carry zero assets — the Windows builds
live only on the nightly `b####` tags. Asking for `/releases/latest` the way
`download_llama_server` does would therefore find nothing at all, forever, with a confusing
error."* The author noticed the older caller had the same defect, wrote it down as an aside,
and fixed only the one in front of them.

🔴→✅ **Fixed here: `scripts/fetch-llama-server.ps1` had the identical line.**
It is the fallback the error banner tells the user to run (*"or run
`pwsh scripts/fetch-llama-server.ps1`"*), so both routes out of the failure were broken the
same way. It walks `/releases` now. **The two are separate implementations of one rule and
must change together** — there is no shared code to keep them honest, only this note and the
comment in each file.

**The generalisable rule:** a fix written against one vendor's release habits is not a fix
until every caller with the same habit is changed. Three call sites shared one assumption
here; v0.28 changed one of them.

⚪ **Not a regression from v0.28.1.** The directory split did not cause this and would fail
identically on 0.12.0 and 0.12.1. It only became *visible* now, because the poisoned flat
`bin/` had been masking it: llama-server resolved from there (and crashed on a mismatched
ggml) instead of being reported missing.

🔍 **Not verified end to end.** The picker is pinned by four tests and was checked against
the live API — it selects `b11099`'s Vulkan x64 zip and that URL returns `HTTP 200` — but
**nothing has watched the download complete and the banner clear.** That needs a real fetch
of a few hundred MB into `bin/llama`, and then the eight stranded jobs draining.

🔴→✅ **Also fixed here: `bun run release --local` could not sign anything.**
Hit while trying to cut 0.12.2. The updater key lives in `scripts/release.secrets.ps1`,
which is PowerShell, and **only `local-release.ps1` ever read it** — it sets
`TAURI_SIGNING_PRIVATE_KEY` and `..._PASSWORD` at its line 48 and clears them at 57. The TS
path (`release.ts --local` → `release-desktop.ts` → `tauri build`) set no environment at
all, so Tauri found the public key in `tauri.conf.json`, no private key, and stopped with
*"A public key has been found, but no private key"* — **after** writing the NSIS bundle,
i.e. a full compile later. Since `docs/ops/releases-master.md` mode A names
`bun run release --local` as the wrapper, the one documented one-command path was the one
that could not produce a publishable build.

`loadSigningEnv()` resolves it from the environment first — that is how `release.yml`
supplies it, and a file on a developer's disk must never silently override what CI was told
to use — then falls back to dot-sourcing the secrets file through `pwsh`. It dot-sources
rather than parsing, because the file is PowerShell and its values may use `$PSScriptRoot`,
so a regex over the text would be a second, worse implementation of PowerShell. A probe that
fails leaves a path that does not exist, which the `existsSync` guard rejects, so a broken
secrets file degrades to "no key" rather than to garbage in the environment.

Two properties worth keeping: the check runs **before** the build rather than being
discovered by it, and `--unsigned` exists for a deliberate smoke-test build. `--unsigned` is
refused by `--git` and `--all` for the same reason `--allow-debug-signing` is — with no
`.sig` there is no `latest.json`, so a publishing mode that accepted it would produce a
release nobody could receive (ADR-0018).

**The two implementations remain separate.** `local-release.ps1` still sets the same two
variables its own way; nothing keeps them in step but the comment in each file. That is the
same two-copies-of-one-fact shape as `pick_llama_asset` and `fetch-llama-server.ps1` above,
and it is accepted here for the same reason: one is PowerShell driving WSL, the other is TS,
and there is no shared runtime to put the rule in.

🔴→✅ **Also fixed here (v0.28.3): `bun run release --local` could not build the APK, and
silently ignored a version argument.**

Two separate gaps, both reported the same way — *"my older local setup used to run the WSL2
underlying too so that I could get my apk release as well locally."* It did: that was
`local-release.ps1`. The TS path never had it.

`release.ts --local` called `release-android.ts` **natively**, which on Windows cannot work
at all (CMake object-path limit, lightningcss). So `parseReleaseArgs` defaulted Android off
on `win32`, and `--android` there forced an attempt at the impossible path — the flag meant
"try the thing that never works". The WSL orchestration is not just gradle: it syncs the WSL
repo from `origin/main`, asserts the version matches, installs with `--frozen-lockfile`
(the long-lived WSL `node_modules` drifts, and `expoAutolinking` enumerates native modules
from it), copies the keystore in, and refuses a debug-signed APK.

That half is now `scripts/local-android.ps1`, extracted from `local-release.ps1` rather than
reimplemented in TypeScript. **Both entry points call the one script.** A TS reimplementation
would have been a third spelling of one rule, in a repo that has already paid for two today
(`pick_llama_asset` vs `fetch-llama-server.ps1`; `loadSigningEnv` vs `local-release.ps1`).
It dot-sources `release.secrets.ps1` itself, so no secret passes through the bun process.

**It stays opt-in on Windows, and the reason changed.** It used to be off because it was
impossible; it is now off because it costs 20-40 minutes against the desktop installer's
~80 seconds, and a bare `bun run release --local` must not quietly become a forty-minute
command. `--no-android` still skips it elsewhere.

🔴→✅ **And: `--local` accepted a version and built a different one.**
`bun run release --local 0.12.3` built **0.12.2** — the committed version — because only
`--git`/`--all` parse a version argument. Nothing said so; the only clue was a compile line.
`docs/ops/run.md` documented the wrong form (`bun run release --local <version>`), which is
where the habit came from. It is refused now, and the error names both commands that would
have worked (`bun run bump 0.12.3`, or `release --git 0.12.3`). **A release command that
accepts a version and quietly cuts a different one is the worst available shape** — worse
than one that refuses, and worse than one that has no opinion.

🔍 **The WSL path is unverified.** The extraction is byte-for-byte the previous script's
body and both files parse, but **no APK has been built through either entry point since**.
That needs a real 20-40 minute run, and the check is an `apksigner` output naming your
certificate rather than `CN=Android Debug`.
*2026-09-24: the path has run twice since. Releases 0.12.3 (2026-09-22) and 0.12.4 (2026-09-23)
are local cuts with an APK each, and 0.12.3's is the build on the real phone. The `apksigner`
output is still not recorded, so the signing half of this row stays 🔍.*

## v0.30 — An empty feed says why it is empty (2026-09-22)

**Two fixture bugs, both found by photographing a surface rather than by any test.**
`apps/desktop/src/mock/vault.ts`'s `QUEUE_ROWS` and `FAILED_JOBS` used `caption_image` and
`summarize` as `jobType` values. **Neither is legal** — migration 0018's CHECK lists
`caption` and `title_summary` — so the Background work panel rendered both through
`jobLabel`'s unknown-type fallback and printed raw snake_case identifiers next to properly
labelled neighbours. The fallback behaved exactly as its doc comment promises ("should look
obviously unfinished, not plausible"); the fixture was describing a queue SQLite would
reject. Separately, `surfaces.spec.ts`'s "an empty Vault" emptied `failed_jobs` but not
`queue_summary`, so the empty-Vault screenshot showed a pill claiming three jobs in progress.
Both fixed. **The rule: a fixture is only checked against the schema by something that looks
at it.** Nothing in `bun run test` reads `mock/vault.ts`, and nothing will.

**The light-theme visual test rendered dark from the day it was added until 2026-09-22, and
is fixed.** `board.spec.ts`'s `test.use({ theme: "light" })` wrote the `tesseract-theme`
localStorage key before load, as the fixture intended — but that key is only the **no-flash
mirror**. `config.json` is the source of truth, and `App.tsx:124` re-applies it the moment
`get_settings` resolves; its own comment says so ("once settings resolve, config wins over a
stale mirror"). `mock/vault.ts` hardcoded `theme: "dark"`, so the mirror said light, the
mocked config said dark, and dark won one frame after boot. `board-inbox-light.png` was a
picture of the dark UI for its whole life. `mock/tauri.ts` now seeds `settings` from the same
localStorage key, which is what a real Vault looks like: `applyThemePref` writes the mirror
and `Settings.tsx` writes config in one action, so a spec setting one and not the other was
describing a machine that cannot exist.

**Why nothing caught it, which is the part worth keeping.** The baselines are gitignored, so
`toHaveScreenshot` writes rather than compares — a wrong-theme screenshot is a **pass**, every
run, forever. The fix is not more screenshots: the light test now **asserts** before it
photographs (no `.dark` class on `<html>`, `--background` lightness above 0.5, and the rail's
computed background equal to `body`'s). **In a suite whose baselines are gitignored, anything
that must be true needs an `expect`, not a picture.** A picture is a thing to look at; only an
assertion can fail. Two consequences: light mode had **zero** coverage until this phase, so a
token reading badly on a light ground would have shipped unseen; and the same "pass forever"
hole applies to every other shot in the suite that has no assertion beside it.

*A note on the colour check.* The first version parsed `getComputedStyle(nav).backgroundColor`
with an `rgb()` regex, matched nothing, and asserted on an empty array — Chromium does not
serialise a computed colour from an `oklch()` token in that form. It compares the rail against
`body` instead, which needs no parser and states the real invariant.

**A defect the narrow panel exposed, fixed in this phase.** `JobQueueView`'s failed row put
the job type, the Object title and the failure timestamp on one flex line. At the Settings
page's width that was fine; at the panel's 280px the title collapsed to `W…` — the one field
that identifies *which* Object failed was the one that gave way, because it was the only
flexible item in the row. It has its own line now. **The general shape: a row whose flexible
child is its most important one degrades worst exactly where space is tightest**, and moving
a component to a narrower home is when that surfaces.

🔍 **A sub-poll drain can still pass unseen, and that is accepted.** With `invalidateQueueViews`
wired into both Sync paths the pill now reacts when a Sync *finishes*, but it is still a 5s
poll in between. A drain that starts and completes entirely between two polls, on a vault small
enough for that, renders nothing at all — the work happened and the pill never spoke. In
practice Sync's step 10 enqueues an `insight_scan` that outlives the call, so there is almost
always something pending immediately afterwards for the invalidated refetch to find. Closing
the remaining hole properly needs a push from Rust — a `jobs-changed` event beside the existing
`tesseract://jobs-failed` — which is new Rust and outside what v0.30 scoped. **The honest
statement is that the pill reports the queue's state at up to 5s resolution, not every
transition through it.**

**The failed-jobs toast never deep-linked to the queue, even before it was deleted.** The
v0.30 plan described repointing `reset({ kind: "settings", page: … })`; no such call existed.
`App.tsx`'s toast action was `setStack([{ kind: "settings" }])` with no page, landing on
Appearance and leaving the user to find the queue — the exact trip the action exists to save.
Grep found **zero** `page: "queue"` construction sites repo-wide, so D3's "dangling deep link"
risk was smaller than the plan feared and the real defect was a different one.

## v0.30.1 (mobile) — `Surface` dropped every `className` it was given

**Symptom.** `/transcription-queue` drew each waiting memo as an empty rounded card with a
drag handle flush against its left edge and nothing else — no title, no status, no capture
time, no actions button, and no gap between cards. The header above it correctly said
"2 waiting", so the queue itself was working; the screen whose only job is to say *what* is
waiting said nothing. Reported from a phone screenshot, 2026-09-23.

**Cause, and it is two bugs stacked.**

1. `components/ui/surface.tsx` passed its caller's `className` to a `LinearGradient`
   imported straight from `expo-linear-gradient`. `metro.config.js` sets
   `globalClassNamePolyfill: false` — react-native-css is opt-in per component — so the
   class list was **dropped with no error, no warning and no style**. This is `Surface`'s
   *default* branch; `sunken` and `edgeless` each render a `@/tw` View and were always
   correct, which is why nothing built on top of it ever looked wrong enough to chase.
2. Even delivered, those classes were on the wrong element. `Surface`'s `className` styles
   its outer box, and the children render in the fill view two levels down — so
   `flex-row items-center px-3` could never lay the row out. The children therefore fell
   back to a column, and in a column `flex-1` is `flex-basis: 0` on the **height**: the
   text block measured zero and was clipped by the fill view's `overflow: hidden`. Title,
   status and reason were all present in the tree the whole time.

**Blast radius was five callers, not one.** Browse, Notes and Search pass `mx-4 mb-3 mt-1`
to the card wrapping their list and the memo screen passes `mb-6`; all four have been
drawing flush to the screen edge since v0.24 and nobody noticed, because a card with no
gutter still looks like a card. Only the queue row passed layout, and only the queue row
looked broken.

**Fix.** `LinearGradient` became the tenth `@/tw` wrapper, which is the right fix rather
than moving the class to `style`: the registry is the documented seam and `Surface` needs
the class to be a class. The queue row moved its layout to a `View` inside the surface —
the pattern `group.tsx` and the Timeline card already use — and `SurfaceProps.className`
now documents that it styles the outer box only.

**Why nothing caught it.** Neither `tsc` nor eslint can see a dropped `className`: the prop
is declared, accepted and ignored. The mobile suite has no renderer, by policy. So the
enforcement added here is static — `scripts/lib/mobile-classname-registry.test.ts` walks
every `.tsx` under `apps/mobile/src` and fails if a `className` reaches a component
imported from a third-party module. It is proven non-vacuous against the shipped line.

**The generalisable rule, and this repo has now paid for it twice** (v0.19.4's
`KeyboardAvoidingView` losing `flex: 1` and pushing the composer off-screen for two
releases, and this): **a convention that lives only in a CLAUDE.md is enforced by whoever
last read it.** If a mistake is silent — no error, no warning, no visible failure at the
call site — writing it down is not a control. The control is a test.

🔍 **Unverified on hardware.** No APK has been built from this branch. See
`docs/records/mobile_test.md` § v0.30.1. *2026-09-24: release 0.12.4's APK carries this fix,
but the phone runs 0.12.3 and nothing records 0.12.4 being installed.*

## v0.30.2 — the Vault survives a reinstall (desktop + mobile)

### 🔴 Open, by decision: a 401 discloses the `vaultId` to anyone who can reach the port

**What.** Every 401 from the sync server now carries `x-tesseract-vault-id`
(`server::unauthorized`, `server/mod.rs`). It exists so a phone can tell "my Vault revoked
me" from "a different Vault is answering on this address" and keep its credential in the
second case (ADR-0046 § Consequences). The cost is that **any unauthenticated request** to
port 7414 learns the Vault's id, and with it that a Tesseract instance is listening. Before
v0.30.2 a request with no token got a bare `unauthorized`. The `auth_middleware` doc comment
says why that mattered: an unauthenticated probe "would leak Vault existence".

**Why it was accepted for now.** With the LAN fallback **off** (the default since v0.24.11)
the server binds the Tailscale address only, so the only callers are devices on the user's
own tailnet. With it **on**, `pairing::start_mdns` already broadcasts `{vaultId, port}` in
the mDNS TXT record to the whole segment, so the header discloses nothing new there. The id
is an identifier, not a credential: it authenticates nothing, and the device token remains
the only thing that opens the Vault.

**Why it is still worth fixing.** It is a fingerprint. It confirms to a scanner which port
is Tesseract and which Vault is behind it, and a stable id lets the same Vault be
recognised across networks. The mDNS broadcast has the same shape of problem and was never
recorded as one.

**Fix directions, cheapest first:**

1. **Send a keyed digest, not the id.** The phone knows its Vault's id; the desktop could
   send `HMAC(vaultId, token-supplied-by-caller)` or `sha256(vaultId ‖ per-request nonce)`
   and let the phone compare. A caller without the id learns nothing reusable. Needs a
   matching change in `apps/mobile/src/api/client.ts`'s two 401 checks and the
   `refusedByAnotherVault` seam.
2. **Only answer with it when the caller presented a well-formed token.** A bare probe with
   no `Authorization` header gets the old bare 401. This narrows disclosure to callers that
   already hold *some* token, which for Tesseract means a device that was once paired.
3. **Fold it into v0.22 / ADR-0033's pinned transport.** Once the channel is encrypted and
   the desktop's certificate is pinned, the phone can identify the Vault from the pin
   itself and the header can be removed entirely. This is the complete fix; 1 or 2 are
   interim.

Whichever lands, keep the invariant it protects: **only the Vault a phone paired with may
revoke it.** The regression to avoid is going back to "any 401 unpairs the phone".

**Tracked also in:** `docs/ops/security_findings.md` § 4 and `WHATS_LEFT.md` ("Security, still open").

### ✅ Fixed (ADR-0026 amended, same day): a manual reinstall switches launch-at-login off

**Resolution.** Option (a), refined. ADR-0026 was amended rather than worked around.
`NSIS_HOOK_PREUNINSTALL` checks, on a non-update uninstall, whether the entry was
*effectively* on (`Run` present and Task Manager has not disabled it, `auto-launch`'s rule).
If so, it writes a one-shot `autostart-on-reinstall` marker beside the Vault pointer.
`tray::restore_autostart_after_reinstall` consumes it on the next release launch: it
re-registers only if the marker is under 7 days old and the OS says off, and deletes it
either way. The note is written by the uninstaller, not by a runtime snapshot, so it cannot
drift from a Task Manager change made while the app ran. Verified by
`scripts/test-installer-hooks.ps1` (the shipped macros compiled with Tauri's `makensis`
against a scratch `HKCU` key, 5 cases, proven non-vacuous) and two cargo tests. **Not covered:**
the first upgrade *onto* v0.30.2, because it runs the older uninstaller, which has no
pre-uninstall hook. 🔍 Not run through a real install.

**Correction found while fixing it.** v0.30.2's first half said `installer-hooks.nsh`
removed the Run key on every in-app update. It never ran on one: Tauri's installer skips
the uninstaller entirely under `/UPDATE` (`PageLeaveReinstall`). The guard is harmless and
stays, but the bug it was said to fix did not exist. Corrected in the hook, ADR-0046,
`ROADMAP.md` and `apps/desktop/CLAUDE.md`.

The original entry follows.

**What.** Tauri's own uninstaller template deletes the `HKCU\...\CurrentVersion\Run`
value on **every** uninstall that is not an update (`${If} $UpdateMode <> 1`), whether or
not "Delete the application data" is ticked. The installer's "Uninstall before installing"
(pre-selected when upgrading) runs that uninstaller without `/UPDATE`, so every manual
upgrade that keeps the default leaves "Start Tesseract when I log in" off. v0.30.2's guard
on `installer-hooks.nsh` only covers our hook and the in-app updater, which never
uninstalls. `tray::self_heal_autostart` cannot help: it refreshes an entry that exists and
never creates one.

**Why not fixed.** Re-registering needs Tesseract to remember that the user wanted it on.
ADR-0026 settles that launch-at-login has **no** config field, and a `vault.rs` test pins
the field's absence, because the OS is the only honest source of that state. Doing this
means amending ADR-0026, not working around it.

**Options.** (a) Amend ADR-0026 so the v0.30.2 mirror carries a one-shot "was registered
at uninstall" note, written by `NSIS_HOOK_PREUNINSTALL`'s view of the Run key and consumed
on the next launch. That records a past OS fact, not a preference. (b) Leave it, and
document that "Do not uninstall" and the in-app updater both keep the registration.

### ✅ Fixed, found by running the installed build: FirstRun adopted Phone sync without starting it

`choose_vault` adopts an existing Vault's mirror (ADR-0046), including `serverEnabled`,
but only wrote the config. `init_from_config`, the one startup path that starts the
server, had already returned for want of a config. So the switch read **on**, nothing
listened, and a paired phone's still-valid token could not reach the Vault until the next
launch. The unit tests could not see it: they check `adopt_or_create`'s returned config,
and the missing call was in the command around it. Found by `user_test.md` § v0.30.2 run 1
(stand-in phone token timed out after 90 s). Fixed: `choose_vault` calls
`server::keep_trying` when the adopted config has Phone sync on. The phase was re-run on a
rebuilt installer and passed.

### 🔴 Open, needs a decision: the installer kills any `desktop.exe`, by name

The main binary is `desktop.exe`, from the Cargo package name. Tauri's NSIS template runs
`CheckIfAppIsRunning "${MAINBINARYNAME}.exe"` in both the installer and the uninstaller,
through `nsis_tauri_utils::FindProcessCurrentUser` / `KillProcessCurrentUser`, which match
the **executable name, not the path**. Interactively it asks "Tesseract is running, OK to
close?". In silent and passive mode, **including the in-app updater's `/P`**, it kills without
asking. Any other program named `desktop.exe` for the same user is closed as if it were
Tesseract: another Tauri app left on the default name, a scaffold, or a second Tesseract
build. Observed 2026-09-23: a silent install of a differently-named test build
(`TesseractTest`) closed the real, running Tesseract. It is the same trap in reverse for
every future verification run.

**Fix direction:** set `mainBinaryName` in `tauri.conf.json` to something unique
(`Tesseract` or `tesseract-desktop`). That is a user decision, not a rename to slip into a
patch, because four things follow. The Run value points at the old exe path until
`self_heal_autostart` re-registers it (it does on the next launch, since it writes
`current_exe()`). The first update installs the new exe beside the old `desktop.exe`, which
only an uninstall removes. `models_host::sweep_orphans` and anything else keyed on the
binary name must be checked. And `docs/ops/*` and `scripts/` references to `desktop.exe`
change. **Until then: never run any Tesseract installer, test or real, while another
`desktop.exe` you care about is running.**

### ✅ Fixed (mobile): a blank gray screen after every QR scan, and a revoked phone's missing explanation

**Symptom, reported by the user as long-standing:** after scanning a pairing QR the phone
showed a flat gray screen and stayed there until the app was restarted. Reproduced
2026-09-24 on a Nothing Phone (3a) Pro (Android 16). The gray is `#303030`, Android's stock
dark window, not the app's `#111111` ground, so React was drawing **nothing at all**. A
second symptom has the same cause: a phone revoked mid-session landed on the pairing
screen without its "This device is no longer paired…" banner (this run's M5).

**Cause.** `PairingGate` returned a `<Redirect>` *in place of* its children (the root
`<Stack>`) whenever it believed the device was unpaired, and it learned about a
`savePairing` by re-reading SecureStore **asynchronously**. After a scan, `pairing.tsx`
awaited `savePairing` and called `router.replace('/(tabs)')` while the gate still held
`paired = false`. The gate swapped the navigator out, the read landed, the navigator
remounted and drew nothing. On a revoke the same swap delivered `/pairing?reason=revoked`
to a freshly remounted navigator, which lost the `reason`.

**Fix.** Two parts, either of which alone would leave a gap:

- `pairing-store.ts` keeps a synchronous `PairingSnapshot` (`paired`, `wasPaired`),
  updated **before** listeners run and before `savePairing`/`clearPairing` resolve.
- `PairingGate` never unmounts the navigator after the first read. It redirects with
  `router.replace` once `useRootNavigationState().key` says the root navigator is ready,
  which is expo-router's documented pattern. The decision is the pure `pairingRedirect`
  in `lib/pairing-route.ts`.

**Tests:** 12 jest tests (`pairing-route.test.ts` 8, `pairing-store.test.ts` 4, with
SecureStore mocked as the system boundary). **Non-vacuous:** restoring the old
notify-without-state `savePairing` fails 3 of the 4 store tests.

**Verified on the phone** with a "Tesseract Test" build of this branch: straight after a
scan the app showed Stream, not gray, with nothing touched (V1). A mid-session revoke
landed on pairing *with* its banner (V2). Screenshots were read by eye. Re-scanning from the
revoked screen (V3) is not yet confirmed: no scan reached the desktop in that window.
**Why every earlier check missed it:** the mobile suite has no renderer, and this run's
own first pairing check (M1) only asserted that the pairing screen had gone, which a blank
screen also satisfies. The re-run checks the tabs' text and the absence of `#303030`.

## v0.30.3 — Disconnect from either side (desktop + mobile)

### ✅ Fixed (desktop): no "are you sure?" in the app ever stopped anything

**Found while verifying v0.30.3's Disconnect on an installed build.** `tauri-plugin-dialog`
replaces `window.confirm` in the WebView with an **async** function
(`async function(i){return await n("plugin:dialog|confirm",…)}`), so it returns a Promise.
Every guard was written `if (!window.confirm(msg)) return;`, which tests a Promise, and a
Promise is always truthy, so **no guard ever returned**. The action ran at once and the OS
dialog appeared afterwards, where Cancel did nothing. There were **nine** such sites, all in
shipped releases:

- **Trash: "Permanently delete…? This cannot be undone." and "Empty Trash"** (data loss)
- Board and Notes: move to Trash (recoverable for 15 days)
- Settings: delete a model, move AI storage, reset AI storage, revoke a device

**Why nothing caught it:** in the browser mock `window.confirm` is the real synchronous one,
so every visual test saw a working guard. The installed build is the only place the plugin's
override exists.

**Fix.** `lib/confirm.ts`'s `confirmAction()` awaits the plugin's `confirm` and returns its
boolean, with a named OK button ("Delete forever", "Disconnect", …). All nine sites use it.
**`scripts/lib/no-window-dialogs.test.ts`** fails the suite if `window.confirm`, `window.alert`
or `window.prompt` appears anywhere under `apps/desktop/src`, and pins the shipped shape as
a positive case. **Verified on the installed test build** through Windows UI Automation:
Cancel in the native dialog now leaves the phone paired, and confirming disconnects it.
Before the fix, the action ran before any button was pressed.

### ✅ Fixed during the run (mobile): the Disconnect sheet never opened

`DesktopSection` kept its `Sheet` mounted and flipped `open` from false to true. On the
phone that never presented: the tap landed on the button (bounds from UI Automator) and
nothing appeared, even after 5 s. Every other Sheet in the app is mounted **only while
open** (`{open && <Sheet open …/>}`), which `sheet.tsx`'s header describes. It now follows
that, and opens on the tap before the pending-changes count is read, so a slow read can't
make the button look dead. **Rule, now in the component:** mount a Sheet to open it; never
toggle a mounted one.

### ✅ Fixed in code (v0.31.1), phone check pending: a stale "Sync failed" survives a re-pair

**Fix:** `useSyncTrigger` runs a sync the moment a pairing goes from absent to present (`justPaired` in `lib/pairing-route.ts`, jest-tested), so the old session's red lasts seconds, shown as blue while that sync runs.

After "Forget on this phone only" with the desktop off, then a re-pair, the Stream header
kept the previous session's **Sync failed** until the next sync ran (≤ 60 s, or at once on
a relaunch). The pairing itself was healthy: the desktop showed the phone connected, and
the next sync reported `ok`. The likely fix is to kick one sync when `savePairing` publishes
`paired: true`, rather than waiting for the interval. Not done; recorded so it isn't mistaken
for a pairing failure.

### ⚪ Design change (user's rule): the device list is capped at the device limit

Revoked rows used to stay listed forever, so a Vault that had paired and dropped a few
phones grew a long struck-through list. Now live devices always show, revoked ones fill the
remaining room newest first, and the rest fade out (height and opacity, 300 ms, CSS only;
the faded rows stay mounted and `inert`). This narrows CONTEXT.md's **Device** rule;
recorded there.

### ✅ Fixed, verified on the test phone: the app never asked for notification permission

**Found while testing the transcription queue's notification, 2026-09-24.** Since Android
13, `POST_NOTIFICATIONS` is a runtime permission: the manifest line is not enough, the app
has to ask, the way the recorder asks for the mic. Nothing in the app ever asked. On the
Android 16 test phone both the real app and the test app showed
`POST_NOTIFICATIONS: granted=false`, the app's notification importance `NONE`, and
`numEnqueuedByApp=2, numPostedByApp=0`. **So v0.26's foreground-service notification (ADR-0041)
has never appeared on any Android 13+ phone in any shipped release.** The service still ran
and memos still transcribed, but the one sign that it was running was dropped by the OS.
After granting the permission by hand (test app only), "Transcribing · Transcribing a voice
memo" appeared at once on the `transcription` channel with the service in the foreground.

**Fix (user's rule for when to ask):** on the first mic press, and on every mic press after
that while it is still denied, and when the Whisper model is downloaded. Android caps the
nagging itself: after two "Don't allow"s it stops showing the popup and the request returns
`never_ask_again` at once. From then on, Settings → Transcription queue shows
**Notifications are off · Allow**, and the same button opens Android's settings page. The
recording starts whatever the answer is. `lib/notifications.ts`; the pure half is
jest-tested.

### ✅ Fixed, verified on the test phone: a blank notification that outlived every recording

After the permission was granted, recording a memo put up a card with **no title and no
text** that stayed after the recording stopped, until the app was killed. The mic was not
recording (`RECORD_AUDIO` last used minutes earlier; the stop was logged). The card is
`@siteed/audio-studio`'s `AudioRecordingService`, channel `recording_service`, which
always starts foreground with `" "` as its title and text. Two library behaviours combine:

- `keepAwake` (default **true** on Android) starts that service, which is right: it keeps the
  mic alive with the screen off.
- The stop path (`AudioRecorderManager.kt`, `stopRecording` and `cleanup`) stops the service
  **only when `showNotification` is true**, and the app never set it.

**Fix:** `useMemoRecorder` sets `showNotification` with a real title ("Recording a voice
memo") on its own channel ("Recording"), and no Pause button, since the Stream's strip is
the one place a recording is paused. It uses the service's notification id, so it replaces
the blank card instead of sitting beside it. **It is set only when the permission is
granted**, because audio-studio rejects the whole recording with
`NOTIFICATION_PERMISSION_DENIED` otherwise. That would turn "no notification" into "no
memo".

**Verified 2026-09-24** on the Android 16 test phone (`mobile_test.md` § v0.30.3,
Notifications): the popup on the first and second mic press, none on the third, the
recording starting whatever the answer, the Settings row and its Allow going to Android's
page, the ask on the Whisper download, the titled recording card that is gone after
Finish with the service stopped, and the queue's "Transcribing" notification appearing and
going away.

### ✅ Fixed in code (v0.31.1), phone check pending: with notifications denied, the recording service still outlives the recording

**Fix:** neither route below. `pipeline-service`'s native module gained `stopRecordingService`, which stops audio-studio's service by class name (its `onDestroy` only drops the foreground state), and `useMemoRecorder` calls it after both finalisations of a recording that ran with `showNotification` off. No library patch.

The case the fix above cannot reach. With the permission denied, `showNotification` must stay
off, so the library still leaves its service running after stop. Android hides the card, so
nothing shows in the shade, but the app stays in Android's "active apps" list until it is
killed. The routes are a patch to audio-studio's stop path, or calling its native
`checkRecordingStatus` after stop, which stops an orphaned service. That second route also
runs the library's `cleanup()`, which rewrites the WAV header of a file the app has already
moved and fires a `recordingStopped` interruption event, so it was not taken unexamined.
**Related, removed 2026-09-24 (user's call):** `apps/mobile/package.json` carried a
`patchedDependencies` entry for `@siteed/audio-studio@3.2.0`, but the lockfile resolves
**3.2.1**, and bun reads `patchedDependencies` from the root `package.json` only, so it
applied to nothing. It was a Kotlin compile fix (18 `reject(code: String` overrides made
`String?`), and **3.2.1 ships that change itself**: all 19 overrides there read
`code: String?`. The entry and `apps/mobile/patches/` were deleted. `bun.lock` never
referenced them, so nothing needed reinstalling. A future audio-studio patch (for the
service leak above) must go in the **root** `package.json`.

### ✅ Fixed, verified on the test phone: "Tap to set up transcription" on a memo that is already transcribed

With Whisper installed and Qwen3 not, a memo that has been transcribed and waits on the
drafting step shows **Tap to set up transcription** (`CaptureBubble.tsx`, the `!modelReady`
branch, whatever the step is). The transcript is there. What is missing is the drafting
model. The label should name the step. Seen on both test memos.

**Fix:** `ai/pipelineStage.ts`'s `missingModelLabel(step)`, jest-tested beside `stageLabel`.
A memo waiting on Qwen3 now reads **Transcribed · Drafting model missing, tap to
download**, and one waiting on Whisper still reads "Tap to set up transcription". Both
open Settings. Seen on the phone 2026-09-24 on three fresh memos with Whisper installed and
Qwen3 not.

### ✅ Fixed, verified on the test phone: a short memo's duration is clipped to "0:0"

Seen during the same run. Two 3-second memos showed **Voice memo 0:0** in their Stream
bubbles, while UI Automator read the full text as `0:03`. A 2-second one rendered `0:02`
in full. **It is not the string's width:** every Switzer digit advances 576 units, so
`0:03` and `0:08` are exactly 23.472 dp at 12 px. **It is a one-pixel box.** UI Automator
on the phone (density 375, 2.34 px/dp) put the `0:03` text in a **54 px** box and `0:06` in
**55 px**, and the text needs 55.01 px. One pixel short, Android wraps the last glyph onto
a second line the box has no height for. Which strings lose depends on sub-pixel
rounding, not on the digits.

**First fix, disproved on the phone:** `textBreakStrategy="simple"`. The rebuilt APK still
drew `0:0`, because the box was still 54 px. **Fix:** a width floor from the font's own
metrics, `lib/digit-width.ts`'s `digitRunMinWidth` (advances ÷ 1000 × font size × system
font scale + 1.5 dp, rounded up), so `0:03` gets 25 dp ≈ 58.6 px. Jest-tested, and **seen
on the phone** 2026-09-24: both `0:03` memos draw in full, and every duration box measures
60 px (was 54).

**Side finding:** Switzer has **no `tnum` feature**, so `fontVariant: ['tabular-nums']`
(the recording timer in `InputBar.tsx`, a caption in `notes.tsx`) does nothing. It doesn't
need to, because the digits are equal width already.

## v0.30.4 — Settings says less, and both apps line up (desktop + mobile)

*Section added 2026-09-24 by the docs sync. The phase's bug fixes were recorded only in
`ROADMAP.md` § v0.30.4; each is summarised here so this file keeps one entry per bug. The
ROADMAP section has the full detail.*

| Bug | Status | Notes |
|---|---|---|
| **The Tailscale row said "Not detected" on a connected machine** until "Show pairing code" was pressed | ✅ Fixed, 🔍 real machine | It read the address off the pairing response. New Tauri command `tailscale_addr`. Seen in the browser mock only (the mock answers the command); `user_test.md` § v0.30.4 has the real-machine check. |
| **List titles cut mid-word with no ellipsis** (Timeline, Folders, Notes, Search) | ✅ Fixed | `summarize` sliced at 80 characters, so CSS's ellipsis never applied. Now `capWithEllipsis`, 2 bun tests, the first proven failing against the bare slice. Seen in the mock. |
| **A markdown note's title showed its raw `## `** (Timeline, Folders, Search, Trash, Ctrl+K) | ✅ Fixed | Five local `titleFor` copies called `summarize` without `contentFormat`. The drift the v0.18 row "`titleFor` exists three times" predicted; the copies still exist. |
| **The Notes list drew pin and trash on every row** | ✅ Fixed, 🔍 keyboard | Its `row-actions` class had no CSS rule behind it. Now revealed on hover, focus or selection. Hover seen in the mock; keyboard focus not checked. |
| **Mobile: camera and gallery sat below the text field's centre** (14 px low, the mic 7 px) | ✅ Fixed, 🔍 on a phone | Controls of different heights in an `items-end` row. `h-9` is 31.5dp here because NativeWind resolves 1rem to 14px. Every composer control now fills a 44dp slot. **No APK has been built from this branch.** |
| **Mobile: every round icon button was 31.5dp**, under Android's 48dp minimum | ✅ Fixed, 🔍 on a phone | Sizes written in px, and `hitSlopFor(size)` pads the hit area to 48dp. The rule is now in `apps/mobile/CLAUDE.md`. |
| **Mobile: the Send button cast a square shadow** | ❌ Not fixed; see v0.30.10 | `elevation` on a `rounded-full` view. The shadow now sits on a view with a numeric radius. **The phone still showed the square; the cause named here was wrong.** |
| **`bun run tour` clicked a "Job queue" pane v0.30 deleted** | ✅ Fixed | `tour.spec.ts` had not been updated when v0.30 moved the queue to Insights. |

## v0.30.5 — release builds start warm (CI only, 2026-09-25)

CI and docs only; no app code changed. Full detail in `ROADMAP.md` § v0.30.5. **Answers the
v0.15.2 row above that called the `.cxx` cache fix "speculative": it never restored once.**

| Issue | Status | Notes |
|---|---|---|
| **Every release built the APK from nothing** (38m50s on v0.12.1) | ✅ Fixed, 🔍 next two releases | GitHub scopes a cache to the ref that saved it; a tag reads the default branch's caches and never another tag's. `release.yml` runs only on tags and nothing on `main` built Android, so no Android cache was ever readable. v0.12.1's log: "Gradle User Home cache not found. Will initialize empty.", "Cache not found for input keys: android-cxx-…", 1077 of 1240 tasks executed; `gh cache list` held no Android or Gradle entry anywhere. Fixed by `android-cache.yml`, which runs the same build on `main`'s release commit. |
| **The v0.15.2 `.cxx` cache never restored** | ✅ Replaced | Same scoping cause. Removed in favour of ccache, which hashes content instead of trusting timestamps across a fresh `bun install`. |
| **"ccache has no env-only hook"** (v0.15.2's reason for skipping it) | ✅ Wrong, 🔍 on a run | CMake 3.17+ reads `CMAKE_<LANG>_COMPILER_LAUNCHER` from the environment on a first configure, and AGP runs CMake with the Gradle daemon's environment. Unproven until a run's `ccache --show-stats` shows calls: zero calls means the variables never reached CMake. |
| **Tag runs saved caches nothing could read** | ✅ Fixed | v0.13.1 saved 576 MB of macOS Rust cache and 395 MB of bun cache under its own tag, against the repo's 10 GB budget. Every cache in `release.yml` is now restore-only; a static test keeps it so. |
| **An NDK cache would have saved nothing** | Not needed | The log's "Install NDK" lines finish in milliseconds: the runner image already carries 27.1 and 27.0. |

## v0.30.6 — the phone drafted a title the desktop had already written (mobile)

| Bug | Status | Notes |
|---|---|---|
| **A memo's transcript stayed hidden until the phone had drafted its title** (30–60 s) | ✅ Fixed, 🔍 on a phone | `CaptureBubble` rendered only the stage line while any stage was set, although `applyTranscript` had already written the text. The stage is now a line under the memo. |
| **A memo said "Drafting title & tags…" after the desktop's title had arrived** | ✅ Fixed, 🔍 on a phone | The transcript is pushed as soon as Whisper finishes, so the desktop usually titles the memo before the phone's Qwen3 does. Drafting steps with a desktop title are now skipped and cleared (`DRAFT_SUPERSEDED`, `supersedeDesktopTitledDrafts`). Confirmed as the cause on the live Vault for the reported memo. |
| **A late phone draft replaced the desktop's title on the phone** | ✅ Fixed, 🔍 on a phone | Found in the code, not observed in this report: `applyMoldResult` wrote unconditionally, the desktop refused the draft, and the desktop's row did not change, so the phone never re-pulled the real title. `APPLY_MOLD_SQL` keeps a desktop title. |
| **The bubble showed the phone's draft tags after the desktop had replaced them** | ✅ Fixed, 🔍 on a phone | `draft_tags` is phone-only and no pull updates it. A desktop-enriched memo now shows the Vault's tags. |
| **Open, not this phase: a desktop refinement of a memo the phone drafted first may never reach the phone** | 🔍 Checked 2026-09-28: it arrives, but only after the desktop's next Sync pass | If the phone's draft wins the race, the desktop's later `title_summary` writes `ai_title`/`ai_summary` only (`jobs/mod.rs:1240`): `ai_enriched_by` stays `mobile_draft` and neither `modified_at` nor `synced_at` moves, so the phone keeps its draft title and draft-dot tags. Seen: three shared voice notes, desktop titles "Tesseract test reminder" / "…voice note reminders" while the phone showed "Tesseract test reminders" on all three. Pressing Sync on the desktop flipped all three to `desktop` and bumped `synced_at` in the same pass, which is what carries the title to the phone. So the gap lasts until a Sync runs. |

## v0.30.8 — every "Are you sure?" was Windows' own message box (desktop)

| Bug | Status | Notes |
|---|---|---|
| **Every confirm was a grey Windows message box** (system font, yellow triangle, light in dark mode) | ✅ Fixed, 🔍 in the installed app | v0.30.3's `lib/confirm.ts` called `tauri-plugin-dialog`'s `confirm()`, which is native. It now queues the question for `components/ConfirmDialog.tsx`. `no-window-dialogs.test.ts` bans the plugin's `confirm`/`ask`/`message` under `apps/desktop/src`. |
| **The browser mock never drew a confirm** | ✅ Fixed | `plugin:dialog\|confirm` resolved `true` in the mock without drawing anything, so no visual spec had seen one. The dialog is React now, so the mock draws the real thing. |
| **With no description, the dialog's `aria-describedby` named a missing element** | ✅ Fixed | Radix sets it by default. Dropped when there is no description; `confirm.spec.ts` checks it. |
| **A card on a Custom Canvas went to Trash without a question** | ✅ Fixed, 🔍 in the installed app | Against v0.3 D8, and unlike the Inbox. The card menu called `doTrash` directly since v0.17. `confirm.spec.ts` fails on the old code. |
| **Excalidraw's own `window.confirm` / `window.alert`** (library link, library publish) | 🔍 Open | They reach the dialog plugin's native box; the confirm is always-true async. Our scan doesn't cover `node_modules`. See ROADMAP § v0.30.8, "Not done". |

## v0.30.10 — v0.30.4's Send fix didn't fix it (mobile)

| Bug | Status | Notes |
|---|---|---|
| **Mobile: a pale square behind the Send button, again** | ✅ Fixed, 🔍 on a phone | Seen in a screenshot (dark mode, four lines typed) of a build that has v0.30.4. The glow was Android's elevation shadow cast from a rectangular outline, with a hard square cut out where the disc sits. v0.30.4's numeric radius didn't change it. All three round glows (Send, the recording strip, the sync dot) now use `boxShadow` through `glow()` in `lib/color.ts`, which RN draws from the view's current border radius. Why the outline stayed a rectangle is unproven; the two suspects are in ROADMAP § v0.30.10. |
| **Six other views still glow with `elevation`** | ✅ Fixed in code (v0.31.32, see § v0.31.32 below); phone check pending. Was: 🔍 Open | The search field, the Timeline, pairing (two), `segmented.tsx`, `surface.tsx`, `tab-plate.tsx`. Same mechanism as the Send button, not changed here. Look at each on the phone before converting it. |

## v0.31 — Share to Tesseract (mobile)

| Item | Status | Notes |
|---|---|---|
| **Only the unpaired half has run on a phone** | ✅ Paired half run too (2026-09-28, second session) | 2026-09-28, test build over ADB: the share targets, the sheet (link, text, a real photo from Google Photos), the keyboard, Save, Cancel, the headless task cold and warm, the drain, "Open in Tesseract", and a normal launch after a background run all worked (ROADMAP § v0.31). The same day, paired to a test desktop with Whisper and Qwen3 on the phone: both sending modes, the desktop off and back, three photos, a PDF, a video, the 200 MB refusal, light mode, a real Chrome share, and shared voice notes (Opus, m4a, mp3, a 3-minute m4a) decoding and transcribing word for word. `docs/records/mobile_test.md` § v0.31 has each line. |
| **A Chrome share became a "Photo" of the site's logo** | ✅ Fixed, checked on the phone | Found in the paired run. Chrome's toolbar Share sends `text/plain` with the URL in `EXTRA_TEXT` plus a `ClipData` holding a `content://` thumbnail; `ShareItem.parse` fell back to ClipData URIs whenever `EXTRA_STREAM` was empty, so the thumbnail won. ClipData now counts only when there is no text. After the fix the sheet said "Link · rust-lang.org". |
| **With the desktop off, the headless task held its wake lock for minutes** | ✅ Fixed, checked on the phone | Found in the paired run: the sync tried Tailscale, the LAN and mDNS, Android froze the process 9 s in, and the wake lock stayed 2 min 32 s+ until the app was opened. The task now waits for its sync at most 6 s (`withDeadline`, `SHARE_SYNC_DEADLINE_MS`) and then ends; the share syncs on the next run. Seen after the fix: "sync still running after 6000 ms; ending the task anyway", service stopped at 6031 ms, no wake lock. Tests: `deadline.test.ts`, and `share-manifest.test.ts` refuses a bare `await runSync()`. |
| **A black strip under the sheet, behind the gesture bar** | ✅ Fixed (second try), checked on the phone | Both themes, stark in light. Setting `navigationBarColor` alone changed nothing: Android applies it only while the window draws its own bar backgrounds, which the legacy `Theme.Translucent` parent leaves off. The theme now sets `windowDrawsSystemBarBackgrounds` and `ShareActivity` adds `FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS`. After: the sheet colour reaches the bottom edge in both themes (sampled #23211F and #FFFFFF where it was #000000). |
| **A shared voice note could fail for good as "no longer on this device"** | ✅ Fixed, checked on the phone | Found in the paired run: two voice notes shared together with "Open in Tesseract", and the first failed at once with no retry left. The drain created the capture already queued (`pending_pipeline = 'decode'`), then moved the file, then inserted the attachment; the pipeline pass the app starts at launch read the memo in that gap. A transaction would not close it (op-sqlite has one connection, and the pipeline's reads see uncommitted rows). The drain now creates the capture unqueued and queues it after the attachment (`QUEUE_SHARED_CAPTURE_SQL`, idempotent for a killed drain). After the fix, four voice notes shared the same way all queued. Tests: `scripts/lib/share-drain-queue.test.ts` (real SQLite + an order scan), both proven red. |
| **A 3-minute voice note takes about 8–9 minutes to transcribe on the phone** | ⚪ Measured, not a bug | Nothing Phone (3a) Pro, Whisper large-v3-turbo on the CPU (~0.35× realtime, 448% CPU). It kept going with the app swiped away from Recents: the process, the foreground service and its notification all survived the swipe on this phone. |
| **The headless task never ended; its wake lock stayed for minutes** | ✅ Fixed, checked on the phone (cold and warm: service stopped 2–19 ms after the JS, no wake lock left) | Seen on the phone: JS ended in 32 ms, but `ShareDrainTaskService` and `PARTIAL_WAKE_LOCK 'com.facebook.react.HeadlessJsTaskService'` were still there 2½ minutes later. RN 0.85 Android registers no `HeadlessJsTaskSupport` native module (nothing references `HeadlessJsTaskSupportModule` outside its own file), so JS's `notifyTaskFinished` goes nowhere, and Android froze the process 9 s after the task, before React Native's 60 s timeout could run. The task now ends itself through `finishShareTask()` → `ShareDrainTaskService.finishFromJs()`. Opening the app unfroze the process and released the lock, which is how the phone got out of it. |
| **`am start` cannot share a MediaStore photo** | ⚪ Test limit, not a bug | `--grant-read-uri-permission` from the ADB shell does not grant `content://media/...` to the app (`SecurityException: … has no access`). Share through a real app's chooser (Google Photos worked) to test files. The sheet reported it correctly as "Couldn't read this file." |
| **A shared file is read whole into JS memory to upload** | ⚪ Deliberate, capped | `putAttachment` takes a `Uint8Array`, so a 200 MB video is 200 MB of JS heap during the push, possibly inside a headless task on a low-memory phone. Android killing it loses nothing (the row keeps `needs_push`), but a big file may only go up with the app open. The 200 MB cap bounds it; streaming uploads would fix it. |
| **The desktop cannot be the fallback for a shared `.opus`** | ⚪ Deliberate | Its symphonia is built with `isomp4` + `aac` only. A voice note the phone fails to decode, or one still untranscribed after v0.28's six hours, fails on the desktop with a decode error. The phone's MediaCodec decodes Opus on current Android. |
| **Text sent beside a file is kept, not used** | ⚪ Deliberate | Some apps add a line of text when they share a photo. It is stored in the spool entry's `text` and dropped by the classifier, rather than becoming a second capture or a caption the schema has no field for. |
| **A mixed share (a photo and a PDF together) does not offer Tesseract** | ⚪ Deliberate | Android types such a share as `*/*`, and registering `*/*` would put Tesseract on every share sheet, for files it cannot store (ADR-0004). |
| **The sheet follows the phone's dark mode, not the app's** | ⚪ Deliberate | The app's Light/Dark override is in AsyncStorage, which native code can't read. Only matters when the two disagree. |
| **"Open in Tesseract" lands on the Stream, not the capture's own screen** | ⚪ Changed from the plan | The plan said the detail route. The Stream is where a capture made in the app appears, and a PDF or video has no phone viewer to land on. |
| **The headless task does not start transcription** | ⚪ Deliberate (plan: Out) | A shared voice note transcribes the next time the pipeline runs (app open or resumed). Starting Whisper from a background task would need a foreground service Android may refuse from the background. |

## 2026-09-28 test run: older phases (found; most fixed in v0.31.1)

Found while working through `user_test.md` and `mobile_test.md` on a TesseractTest desktop (a
copy of the real Vault, new identity, port 7415, hard-linked AI folder) and the "Tesseract Test"
phone app. Each is pre-existing unless it says otherwise. Most were fixed in v0.31.1
(2026-09-29, ROADMAP § v0.31.1); the Status column says which, and how each was checked. The phase named
is where the behaviour was introduced or is checked. Details, numbers and screenshots are in
the run's notes in `user_test.md` / `mobile_test.md` under each phase.

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **A freshly paired phone's folder counts disagree with the desktop's** | v0.20.2 / v0.15 | ✅ Fixed in code (v0.31.1); phone check pending. Cause confirmed from the desktop's data: every phone folder held exactly the members whose watermark is after the pairing, so the first pull stored the rest Unfiled and nothing re-sent them. Fix: the pull re-pulls from a page that dropped a link, and `MIGRATION_11` re-pulls the Vault once. | Phone Browse vs desktop Folders after several desktop Syncs: Unfiled 46 vs 34, App Ideas 0 vs 6, Money printing AI 0 vs 2, HackerHut 5 vs 13, Tesseract 7 vs 16, Takyon 3 vs 5, Rust Exploration 6 vs 4, Cold Pair Check 9 vs 8; only folders created that day matched. App Ideas' six members are live, on the Inbox, last changed in August. Likely mechanism (from the code, not proven): the pull nulls `primary_collection_id` when the Collection isn't on the phone yet (`queries.ts:384–389`, "the next cycle repairs it"), but a later cycle only re-sends Objects past the cursor, so an old Object never comes back to be re-filed. The extras (Rust Exploration, Cold Pair Check) suggest a second path: some unfiling on the desktop not bumping `synced_at`. v0.20.2's checklist step 1 is exactly this parity check. |
| **A title can't be cleared, anywhere** | v0.16.1 / Inspector redesign | ✅ Fixed (v0.31.1, checked on the desktop) | Both the card's Rename dialog ("Leave it empty to fall back to the AI-generated title.") and the Inspector send `{ title: null }`, but `ObjectPatch.title` is `Option<String>` with `#[serde(default)]` (`models.rs:141–142`), so `null` arrives as "not given" and `patch_object_core` skips it (`objects.rs:343`). The call succeeds, the UI says "Title cleared", and the old name stays. Fix direction: a double option for `title`, with a test that sends `null`. |
| **No error boundary in the desktop app** | UI | ✅ Fixed (v0.31.1, checked on the desktop) | Any render error unmounts the whole tree and leaves a blank white window with no message; only a WebView reload brings it back. Seen once in this run (self-inflicted: the test script deleted toast DOM nodes React owned). |
| **Sync put Goal Setting and Power Rangers in one box** | v0.19.6 | ✅ Fixed (v0.31.1): not the threshold. A bookmark's embedding input was its user `title` plus the URL, never the page title the link preview writes to `ai_title`, so every bookmark nobody renamed was embedded from its bare URL; three YouTube links and bbc.co.uk sat together. Now the card's name (`title`, else `ai_title`); the launch backlog re-embeds the affected bookmarks by itself. Re-embedded and clustered on a copy of the real Vault: the four no longer group at `DBSCAN_EPS` 0.70, and 0.70 still gives the six real groups (0.60 loses three), so it stays. On the 192-Object test Vault, dense with near-identical test notes, 0.70 chains 113 Objects into one group: a watch item for large Vaults. | "Discipline Goals" holds both, the pairing v0.19.6 step 3 names as the sign `DBSCAN_EPS` is too loose on real data. Three title-less test bookmarks sat in it too, which may have helped. |
| **A wikilink's label is missing from the note's search text** | v0.6 | ✅ Fixed (v0.31.1, checked on the desktop) | `content_text` for "This links to [[Hypercube - Wikipedia]] and done." reads "This links to   and done.", so the linked name isn't searchable or embedded from the note. |
| **"Phone sync off" doesn't cut a phone that is already connected** | v0.27 / v0.30.4 | ✅ Fixed (v0.31.1; tested with a real keep-alive socket, not yet with the phone) | `server::stop` aborts the accept loop only. The listener goes, but the phone's keep-alive connections stayed open 30 s+ and kept serving: it synced "ok" 12 s after the switch-off, the popover still said "connected", and Sync now still worked. A new parked request re-registers presence after `Presence::clear()`. The comment at `server/mod.rs:521` expects only a parked long-poll to outlive the listener, for ≤25 s. Fix direction: graceful shutdown fired by `stop()`, or a layer that answers 503 + `Connection: close` once stopped. |
| **A job on a trashed Object stays "in progress" forever** | v0.30 | ✅ Fixed (v0.31.1, checked on the desktop) | `claim()` skips `deleted_at IS NOT NULL` Objects; `pending_count_core()` counts every pending job. The pill said "1 in progress" for a trashed bookmark's preview job until the purge. `retry_failed()` also re-queues failed jobs of trashed Objects. |
| **The Inbox opens on an empty gap** | v0.30.7 | ✅ Fixed (v0.31.1, checked on the desktop) | It centres on the middle of the content's bounding box; with the boxes above and the phone captures in a column below, the middle is empty canvas. Same at 50% and maximised. |
| **New arrivals stack in one column and are never in frame** | v0.20.4 | ✅ Fixed (v0.31.1, checked on the desktop) (desktop creates; phone pushes use the same function) | Four Ctrl+N notes from the Notes screen landed at the same x, 192 px apart, ~4,000 px below the opening view (the checklist says a row along the bottom). Phone captures do the same. Nothing overlapped. |
| **Undoing a box move leaves the frame drawn at the moved spot** | v0.24.9 | ✅ Fixed (v0.31.1, checked on the desktop). Cause: a move doesn't refetch, so the undo's refetch returned the cached bounds unchanged and the surface never re-synced. | Ctrl+Z ("Undid: Move box") restores the box and its cards in the database, and the cards on screen, but the empty frame stays where it was dropped until the Inbox reloads. |
| **Sync adds a second "Tag from Collection" card for the same Collection** | v0.20.6 | ✅ Fixed (v0.31.1, checked on the desktop) | Two pending `collection_tag` rows each for Rust Exploration and Cold Pair Check, from two Sync runs; the rule is one card per Collection. |
| **A YouTube link never gets a preview, and the job says "done"** | v0.24.11 / v0.17.2 | ✅ Fixed (v0.31.1, checked on the desktop) | `MAX_HTML = 64 KB` (`link_preview.rs:31`); YouTube's `<title>` is at byte 708,858 of a 1.29 MB page. The redirect is followed correctly. Fix direction: read to `</head>` with a larger cap, and don't call a fetch that found no title "done". |
| **The Bookmark dialog stores a URL with no scheme** | v0.24.11 | ✅ Fixed (v0.31.1, checked on the desktop) (new bookmarks; the old `nytimes.com` row stays as stored) | "nytimes.com" was saved as typed; its preview fails for good with "that is not a URL this can preview". Pasting a bare domain is deliberately not a link (`link-capture.ts:29`); the dialog should add `https://` or refuse. |
| **A successful manual "Fetch preview" leaves the failed job behind** | v0.24.11 | ✅ Fixed (v0.31.1; unit-tested, not re-run by hand) | The card got its title, but the `fetch_link_preview` row stayed failed with its old reason, so Background work and the badge still count it. |
| **Bookmarks show their URL where a title exists** | v0.30.8 and earlier | ✅ Fixed (v0.31.1, checked on the desktop) | `titleFor` (six copies: ObjectCard, Folders, SearchPopup, Trash, Timeline, Search) is `title \|\| content` for a bookmark, skipping `aiTitle`, against `apps/desktop/CLAUDE.md`'s rule. Seen on cards, Search results, Folders' Recent, the Inspector header ("Untitled") and the confirm dialog. The Timeline also names an untitled memo "voice memo" (lowercase type label) where the card and memo view say "Voice memo". |
| **Arriving on Search with a query opens Recent searches over the results** | Search restyle | ✅ Fixed (v0.31.1, checked on the desktop) (history de-duplicated too) | The box is `autoFocus` and `onFocus` opens the history regardless of the query (`Search.tsx:385–388`). The history is also not de-duplicated ("hackerhut" ×6). |
| **✕ empties the search box but keeps the old results** | Search restyle | ✅ Fixed (v0.31.1, checked on the desktop) | "22 results for "hacker"" stays; the idle "Search the Vault" state never shows. |
| **Search returns results for gibberish** | v0.24.3 | ✅ Fixed (v0.31.1, checked on the desktop). No per-result ceiling separates it: near-empty bookmarks sit 0.41–0.55 from every query, closer than some real matches. The vector half now needs its best result at least `NULL_QUERY_MARGIN` (0.065) nearer the query than an empty query is; swept on two Vaults (30 queries, titles read), real queries clear 0.105+, loose paraphrases 0.070+, gibberish and off-topic reach 0.058 at most. The first cut (0.08) lost "Funding to study abroad" (0.079), caught by the phone run the same afternoon. Live: "qwxzvbnm", "asdfghjkl", "lorem ipsum…" → 0 results and "No matches"; "mobile app tags and folders" and the Zuckerberg query unchanged. Loses one vague query ("kids superhero tv show" → Power Rangers at 0.536). | "qwxzvbnm" returned 21 results, so "No matches for …" is unreachable; a tag-only query ranked an unrelated PDF above the tagged note. The 0.55 ceiling was measured on 36 Objects; this Vault has 102. Re-sweep per ROADMAP § v0.24.3. |
| **Whisper's sound annotations get past the no-speech rule** | v0.28 | ✅ Fixed (v0.31.1, both apps; unit-tested, not re-run with a real memo) | A tone-only memo was transcribed as "*phone rings*" and marked done instead of failing with "no speech found …"; `transcribe_one` rejects only an empty transcript. Strip annotation-only output (`*…*`, `[…]`, `(…)`) before the check, on both apps. |
| **The titlebar doesn't follow the app's theme** | v0.24.13 | ✅ Fixed (v0.31.1, checked on the desktop). Two causes: `null` for System tied the bar to Windows' system mode while the page follows app mode, and a theme set while the window is hidden isn't painted; now the resolved theme is sent, again on the next focus. | Light and Dark in Settings both leave a dark titlebar on this machine (Windows mode dark, app mode light). The checklist says the titlebar ground changes with the app theme. |
| **Mobile: on "System", the running app never follows the phone back to dark** | v0.15.1 | ✅ Fixed in code (v0.31.1); phone check pending | Dark → light is followed; light → dark is not, even 10 s later, until a restart. Likely cause: the one-shot `suppressNextChange` flag in `theme-preference.tsx` stays set when `setColorScheme` gets the scheme the app already has, and swallows the next real change; after that `setColorScheme('light')` pins the app. Fix direction: `Appearance.setColorScheme('unspecified')` for "system". |
| **Mobile: a network switch mid-download shows a raw native error** | v0.30.4 | ✅ Fixed in code (v0.31.1); phone check pending (the message; still no resume) | "Call to function 'FileSystemDownloadTask.start' has been rejected. → Caused by: Unable to download a file: Software caused connection abort". No retry or resume. |
| **Mobile Diagnostics: every drafting step says "<think> LEAKED"** | v0.21.2 | ✅ Fixed in code (v0.31.1); phone check pending | `sawThinkBlock` matches the empty `<think></think>` pair Qwen3 emits in `/no_think` mode (`molding.ts:74`); these runs predicted 39–55 tokens and never hit the limit. |
| **Mobile: every transcription costs at least ~55 s** | v0.26 | ✅ Fixed in code for memos up to 14 s (v0.31.2: whisper.rn 0.7.4 + `patches/whisper.rn@0.7.4.patch` + `ai/whisperWindow.ts`); phone check pending. Longer memos: `docs/research/voice-transcription/WHISPER_WINDOW_RESEARCH.md`. | 3-second clips took 55–57 s of compute; 179 s took 8 m 55 s. Whisper pads each clip to a 30-s window. The "2s audio" label floors 3.07 s. **2026-09-29:** whisper.cpp's `audio_ctx` shrinks that window, but no whisper.rn release passes it to Whisper: 0.7.4 (latest) and 0.8.0-rc.1 read `audioCtx` only for Parakeet (`RNWhisperJSI.cpp:957`), not in Whisper's `createTranscribeConfig` (lines 868–925). Measured on this PC with the phone's model file (large-v3-turbo q5_0, CPU, 4 threads, TTS clips with known text, `tmp\actx\` of the v0.31.1 job): a fixed 512 is ~4.2× faster on a 3 s memo (24.7 → 5.9 s) and word-perfect on every clip up to 10 s; 768 is ~2.5× and clean up to 15.6 s; both cut the transcript once audio outruns ctx/50 s. "Duration × 50 + padding" is faster but repeated a sentence or produced garbage on 3 of 6 clips at +0 and at least once at every padding tried. Rule to try: `durS <= 9 ? 512 : durS <= 14 ? 768 : 0` (0 = full), plus dropping a segment equal to the one before. Needs a 3-line `bun patch` of whisper.rn (in the root `package.json`, see the audio-studio note above; draft for 0.7.4 in the job's `tmp\wrn\whisper.rn@0.7.4.patch`) and an A/B on real phone memos. Phone estimate if the ratio holds: ~55 s → ~13 s for a 3 s memo. |
| **Mobile: `language: 'en'` is read from freed memory** | v0.11 / v0.26 | ✅ Fixed in code (v0.31.2: upgraded to whisper.rn 0.7.4, which has the upstream fix); phone check pending | whisper.rn 0.6.0 (installed) sets `params.language = config.language.c_str()` in `createTranscribeConfig`, then copies `config` into the async task (`[holder, config, …]`, `RNWhisperJSI.cpp:1650`), so the pointer refers to the destroyed original (upstream issue #333: `prompt` and `language` silently ignored, identical output with and without a prompt). Transcripts have come back in English, so it has read "en" or auto-detected so far, but it is undefined behaviour. 0.7.3 re-binds the pointers inside the task (`bindStringParams`). Upgrading to 0.7.4 keeps the same API (`initWhisper`, `transcribe`, `release`), Android build file and `wsp_`-prefixed ggml (so it still links beside llama.rn); it adds Parakeet (~1.2 MB more native source). Avoid 0.8.0-rc: it drops the `wsp_` prefix. The upgrade needs `bun install` in the main checkout and a phone check of transcripts. |
| **Mobile Search flashes "No matches" before every search** | v0.25 | ✅ Fixed in code (v0.31.7, `searchEmptyState` in `db/searchQuery.ts`, jest-tested); phone check pending | 2026-09-29 phone run: for the 400 ms debounce after typing, both modes show "Nothing in your Vault matches …" before the spinner or the results. The query and `waitingOnDesktop` follow `debounced`, but the empty state checks the undebounced `typed` (`app/(tabs)/search.tsx:125`, `:229–243`), so while `query !== debounced` nothing is fetching and the "No matches" branch renders. Fix direction: treat `query.trim() !== debounced.trim()` as pending (the spinner in Semantic, nothing in Keyword). |
| **Semantic search finds less than keyword for one short word** | v0.24.3 / v0.25 | ✅ Fixed (v0.31.7, checked on the test desktop): the desktop's keyword half prefix-matches words of 3+ letters (`sanitize_fts_query`), and a query of several words matches a tag only when every word of the tag is in it (`tag_search_sentence`, stopwords ignored). "meet" → the 2 notes the phone's keyword mode finds; "mobile app tags and folders" → 5 results, no study PDFs (was 19, PDFs at ranks 3–8). | 2026-09-29: semantic "meet" → "No matches" on the phone and the desktop, while the phone's keyword mode finds 2. The desktop's keyword half quotes each word with no `*` (`sanitize_fts_query`, `search/mod.rs:210–215`; tokenizer `unicode61`, no stemmer), so "meet" misses "meeting", and the vector half returns nothing for a lone word (margin gate or 0.55 ceiling; the release build doesn't log which). The phone's keyword search prefix-matches (`"tok"*`). Fix direction: prefix matching in the desktop's keyword half, as the phone does. Also: `tag_search` ORs every word against tag-name prefixes with no stopwords or minimum length, so "and" matches `android-integration` and "app" matches `app ideas`, pulling unrelated PDFs to ranks 3–8 for "mobile app tags and folders". |
| **AI output quality on thin input** | v0.5 / v0.19.6 | 🟡 Partly fixed. v0.31.1: a bookmark that is only its URL (no user title, no page title, no comment) is no longer a tag candidate (checked on the test desktop). v0.31.3: a bookmark waits for its preview before it can be tagged, keeps the page's description, is embedded and tagged with its description and comment, and an error-page title fails the preview (unit-tested; `docs/plans/v0.31.3-bookmark-page-details.md`). Short notes, captions and drawings: see the next row and `docs/plans/v0.31.4-tags-that-fit.md`, `v0.31.5-summaries-from-what-was-written.md`. | An empty 404 bookmark got five unrelated AI tags; a two-word note "v027 pill check" was summarised as "Checked v027 pills for correct dosage and expiration dates."; a drawing's summary describes its JSON coordinates. |
| **A third of the AI tags are unrelated** | v0.19.6 / v0.14 | 🟡 Partly fixed in code (v0.31.18: the plan's changes 1–4, margin 0.08, at most 3 AI tags); unchecked on the test desktop; existing tags change only after Rebuild AI tags (the user, later); changes 5–6 left for later | Real-Vault copy (64 Objects, 72 tags), all 180 AI tag rows judged by hand: 49% related, 19% weak, **32% unrelated**; the user had also removed 93 AI tags by hand. Unrelated by cause: thin or invented input 37 (bodies of ≤ 5 words are 50% unrelated; the model reads `ai_summary`, not the body, and for 17 Objects the summary is longer than what was written, 43% unrelated), a few "hub" tags that fit anything 11 (startup-identity: 12 uses, 0 related), a Collection's top-5 feeding its own AI tags back 7. Objects with 4–5 AI tags are 45% unrelated against 16% with 2. The shortlist (`TAG_MIN_SIM` 0.45) passes 171 of the 180 applied tags, and an `existing` pick is checked only by name. A per-Object margin (tag similarity minus the Object's mean similarity to all tags) separates far better than the raw floor (AUC 0.85 vs 0.76): at 0.08 it keeps 74/89 related and drops 43/57 unrelated and 54 of the 88 hand-removed. Proposed, in order: gate every applied tag on that margin; tag from the body, not the summary; cap 2–3 per pass; a minimum input; the Collection hint from non-AI tags only; compare names with `normalize_tag`; then "Rebuild AI tags". One judge on one small Vault: re-sweep while reading titles. Scripts: the v0.31.1 job's `tmp\tags\`. |
| **"Retry failed" did nothing once a job had failed twice, and the failed count grew every launch** | v0.20.5 / v0.28.2 | ✅ Fixed (v0.31.1, checked on the desktop) | Found 2026-09-29: the work pill said "76 failed" for 16 dead jobs (test links returning 404, a PDF with no text, the tone-only memo). The backlog re-queues a job whose last attempt failed; that attempt fails too and becomes a second failed row; `retry_failed` then moved both rows to `pending`, broke `idx_sync_jobs_dedup` ("UNIQUE constraint failed: sync_jobs.object_id, sync_jobs.job_type") and rolled back, so nothing was retried and each launch added a row. Now the older failed duplicates are dropped first, keeping the newest reason. After the fix, the next launch collapsed all 76 rows into 26 pending jobs. |
| **A loaded model server outlived "Quit Tesseract"** | v0.19.5 / v0.19.7 | ✅ Fixed (v0.31.1, checked on the desktop) | Found 2026-09-29 with the real tray menu: after a search had loaded the embedder, Quit left `llama-server` running with no parent (until the next launch's sweep). `lib.rs` ran the app with `.run(context)` and no event handler, so the `RunEvent::Exit` cleanup the tray's comment relies on never existed, and `process::exit` skips `kill_on_drop`. Now `RunEvent::Exit` shuts every model slot down (5 s cap). Checked: embedder loaded → Quit from the tray → no model server left. The same path covers ✕ with close-to-tray off. |
| **Phone memos stayed `mobile_draft` after every Sync** | v0.12 / v0.21.3 | ✅ Fixed (v0.31.1, checked on the desktop) | Found 2026-09-29: eight memos recorded on the test phone kept their draft tags and `mobile_draft` through two Syncs. The tag pass takes at most `MAX_TAG_OBJECTS_PER_SYNC` (40) candidates with no `ORDER BY`, so every Sync took the same first 40 rows in storage order, mostly Objects the model had declined to tag (they stay candidates); the drafts sat at positions 98–106 of 107 and were never reached. Now drafts first, then newest (`TAG_CANDIDATE_ORDER_LIMIT`, test `v0_31_1_a_new_phone_draft_is_not_starved_by_the_cap`). Checked: one Sync flipped all 8 to `desktop` with grounded tags. Older untaggable Objects still retry every Sync; a last-tried time would spread the cap properly. |
| **Folders → Tags showed no members for any tag** | v0.8 | ✅ Fixed (v0.31.1, checked on the desktop) | Found 2026-09-29: every tag read "Nothing here." under "15 object(s)". `list_tag_members` selected the bare `COLS` across a `JOIN object_tags`, and `object_tags` has its own `source` column, so SQLite refused "ambiguous column name: source". Now an `EXISTS` subquery (`list_tag_members_core`, test `v0_31_1_a_tags_members_are_listed`). The other `COLS` queries use subqueries and were fine. |
| **A Tags-tab load that fails reads "Nothing here."** | v0.8 | ✅ Fixed (v0.31.1, checked on the desktop with the IPC call forced to fail) | Now a red "Couldn't load this list." with the reason, Try again, and a toast. Was: The error above never reached the screen: no toast, nothing in the console. `apps/desktop/CLAUDE.md` says a failed load must show an error. |
| **＋ Box could land inside another box** | v0.3 / v0.20.4 | ✅ Fixed (v0.31.1, checked on the desktop) | Found 2026-09-29: the new box went to the raw view centre, which was inside App Ideas' frame; a card dropped in its middle was filed into App Ideas. Now `freeBoxSpot` (`lib/spawn.ts`) walks outward to a spot clear of every box and card. Checked: a new box landed clear of all 13 boxes and 135 cards. |
| **The [[ popup closed at the first space** | v0.6 | ✅ Fixed (v0.31.1, checked on the desktop) | Tiptap's Suggestion ends at a space unless `allowSpaces` is set, so "[[Wiki t" found nothing and only one-word queries worked. |
| **A nested canvas's breadcrumb covered ＋ Note and ＋ Todo** | v0.17 | ✅ Fixed (v0.31.1, checked on the desktop) | At 1100 px wide, "Inbox › Marathon 0929 renamed › Leg one 0929" (x 80–408) sat over the centred toolbar (x 283–884); clicks landed on the rename crumb. The toolbar now drops a row when the two would touch (`canvas-toolbar-stacked`). |
| **The drawing editor's back button said "Inbox"** | v0.17 | ✅ Fixed (v0.31.1, checked on the desktop) | Since v0.17 it pops the stack, so from a Custom Canvas it returns to that canvas. Now "Back". |
| **Ctrl+K opens a Custom Canvas note in Notes** | v0.17 | ✅ Fixed (v0.31.1, checked on the desktop) | Now it opens on its canvas, breadcrumb shown, the card centred and flashed (`canvas_host_object`, the route's `focusId`, `revealCard`); a note on the Inbox still opens in Notes. Was: § v0.17's "opening it navigates in, and the breadcrumb is correct on arrival" doesn't happen: the note opens in the Notes editor, with no breadcrumb and no way back to its canvas except the rail. |
| **Retyping a wikilink's relationship leaves two links** | v0.6 | ✅ Fixed (v0.31.1, checked on the desktop) | A retyped wikilink edge becomes hand-set (`manual_picker`), and a chip adds its edge only when the note has no link to that target at all; Obsidian's frontmatter `partOf` links are untouched. Removing the chip leaves a retyped link (delete it in the Inspector). Was: Retype a `manual_wikilink` row from Related to → Part of: the next save of the source note re-creates a Related to row from the chip, so the pair now has both. |
| **"Download recommended" under-states its size, and Stop cancels one item** | v0.28 / v0.30.4 | ✅ Fixed (v0.31.1, checked on the desktop). The label adds the engines (`lib/modelDownloads.ts`: "Download recommended (up to 1.2 GB)"), "Stop all" and a row's own Stop both end the batch ("Download stopped."), and a stopped or failed download no longer counts as running (every Download button stayed disabled and the row stayed on "Stop" until the page was left). Checked with the engine and model renamed away: both Stops ended the batch before the model started. | With the transcription engine missing, the button read "(574 MB)" (the model) but fetches the engine first (up to ~670 MB). Stop on the engine let the batch go on to the model, which then downloaded. |
| **Rebuild AI tags forgets it is running** | v0.19.6 / v0.30 | ✅ Fixed (v0.31.1, checked on the desktop) | The running flag lives outside the screen (`lib/retagRun.ts`), and "already running" is a plain toast, not a red failure. Was: The busy state lives in the Settings component: leave the page mid-rebuild and come back, it reads "Rebuild" again, and a click answers "Re-tag failed: sync already running" in red. |
| **Mobile: the mic-permission message sits inside the composer** | v0.19.2 | ✅ Fixed in code (v0.31.1); phone check pending. Every recorder error is now an Android toast (`lib/toast.ts`), and once Android stops asking it says to allow the mic in Settings. | Reported by the user 2026-09-29: "Microphone permission is required to record." renders in the composer row and pushes its controls out of line. They would rather see a toast. Happens once an "Only this time" grant lapses. |
| **Mobile: the "Transcribing" notification and wake lock stayed up over an idle queue** | v0.26 | ✅ Backstop in code (v0.31.1); phone check pending. Root cause not proven. | Found 2026-09-29 (phone run): from 12:09 the test app showed "Transcribing a voice memo" with `PipelineForegroundService` up and `Tesseract:pipeline` held for 1 h 18 min and counting, while the process idled at 3–7% CPU and 150 MB (Whisper loaded is ~1 GB). Its whisper.rn worker thread (`Thread-8`) had used 93 s of CPU, about one transcription, and was parked; the JS thread had used 15 s in total. So the transcription most likely finished natively and its promise never settled; whisper.rn drops a resolve silently when its module is shutting down or its invoker is gone (`RNWhisperJSI.cpp` `createPromiseTask`), but which path fired is unknown (release builds log nothing). The drain had no deadline on any step, so `running` stayed true and the service stayed up; the wake lock's 2-hour ceiling frees the CPU, not the service. Now every step has a deadline (`stepDeadlineMs`: drafting 20 min, Whisper 10 min + 4× the audio, capped at 100 min); a step that hits it fails with a reason, backs off as usual, and ends the drain so the service stops. |
| **Mobile: the sync sheet counted a photo or memo twice** | v0.19.3 / v0.27 | ✅ Fixed in code (v0.31.1); phone check pending | Two notes, a photo, a memo and a memo edit captured offline read "7 items · 5 notes · 2 files": each photo and memo was its Object row (as a "note") plus its file. The desktop's phone popover sums the same two numbers. Now an Object whose file is still waiting counts once, as the file (`db/pendingSql.ts`, `scripts/lib/pending-count.test.ts`); the report to the desktop keeps its shape. |
| **Mobile: Android killed the queue for memory with another app in front** | v0.26 | 🟡 Mitigated in code (v0.31.1); the model half is v0.23's. Each memo bubble's player now loads its file on the first Play (`ui/audio-player.tsx`), so the Stream no longer holds a decoder, AudioTrack and thread per rendered memo. The drafting model's ~2 GB is what v0.23 (a title-only draft on a smaller model) exists to remove. | 2026-09-29 10:49:20: four memos queued, the user opened X; `exit-info` says LOW_MEMORY at importance 125 (foreground service) with 3.4 GB RSS. Drafting holds 1.9–2.6 GB, Whisper 1.0–1.1 GB, so 3.4 GB looks like both resident at the hand-off (not proven). The notification went with the process and three memos waited for the next launch (`START_NOT_STICKY`, as designed). Also seen: 24 ExoPlayer instances (one per memo bubble in the Stream, each with a codec and an AudioTrack) alive in one process. |
| **Mobile: the sync dot opens the queue sheet** | v0.19.3 / v0.30.4 | ✅ Fixed in code (v0.31.1); phone check pending. The two dots' facing slop is 3 dp each (`SLOP_TOWARD_QUEUE`), inside the 7 dp gap; top, bottom and outer sides keep 12. | With the queue dot showing, a tap on the sync dot's centre opens the Transcription queue; the queue dot's hit-slop ([363,184][429,239]) reaches over the sync dot ([323,200][347,223]). Only a tap left of the dot opens the sync sheet. |
| **Mobile: offline, the dot is blue most of the time** | v0.19.3 | ✅ Fixed in code (v0.31.1); phone check pending. A failed transport walk is believed for 10 s (`lib/reachability.ts`), so the rest of the run fails at once: one walk (~11 s) instead of one per item. | In airplane mode each sync attempt spent ~90 s on "Syncing…" (one "desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)" per pushed item, nine in the error), then ~15–20 s red. The sync should stop at the first unreachable. |
| **Mobile: a retrying row loses its failure reason while it runs** | v0.26 | ✅ Fixed in code (v0.31.1); phone check pending. `rowState` moved to `lib/queue-row-state.ts` (jest-tested); the working row keeps the reason and says which attempt it is. | The queue row shows the reason while waiting ("Retrying in 18s") but not during the attempt: `rowState()` returns `reason: null` for the working row (`transcription-queue.tsx:97`). The checklist says the reason stays until a run succeeds. |
| **Mobile: the notification's "N more queued" goes stale** | v0.26 | ✅ Fixed in code (v0.31.1); phone check pending. A capture during a drain recounts the queue and relabels the notification (`refreshQueueNotification`). | Set when a step starts, not when memos join: "Drafting a title and tags · 2 more queued" with 3 behind it. The queue screen's count was right. |
| **Mobile: Timeline's "This month" and "Last 30 days" stop at 100 rows** | v0.24.10 | ✅ Fixed in code (v0.31.1); phone check pending. The Timeline pages (`useInfiniteQuery`, `nextTimelineCursor`), 100 at a time as you scroll, the filter still in SQL. | 88 today + 12 yesterday filled the read's 100-row cap; 2–26 Sep can't be reached (no "load more"). A custom range under 100 rows is fine. |
| **Mobile: one draft took 8 minutes** | v0.21 / v0.30.6 | ⚪ Observed | A 7 s memo sat on "Drafting title & tags…" ~8 min at 200% CPU; others took ~20 s. The desktop had titled it by then. Not reproduced; possibly Qwen3 not stopping. |
| **Request: hand queued memos to the desktop** | v0.29 | ⚪ Request | From the user, 2026-09-29: select memos in the phone's queue, pause them there and have the desktop transcribe them instead. |
| **Mobile: Back ignored an open sheet** | v0.24 | ✅ Fixed in code (v0.31.1); phone check pending. `Sheet` handles Android's Back while open (gorhom's modal doesn't; the RN `Modal` it replaced did). | 2026-09-29 phone run: from the queue row's ⋯ menu Back left the queue screen; from the sync dot's sheet it left the app. |
| **Mobile: the Timeline's date filter survived leaving the tab** | v0.24.10 | ✅ Fixed in code (v0.31.1); phone check pending. Reset on the navigator's `blur`. | Tab screens stay mounted, so the "screen-local" filter state outlived a trip to the Stream: "Today" was still on when coming back. `apps/mobile/CLAUDE.md` already said it resets. |
| **A desktop title was replaced by the phone's draft** | v0.30.6 / v0.12 | ✅ Fixed (v0.31.1; unit-tested through the real upsert, not yet seen on the phone) | 2026-09-29: the desktop titled a lock-test memo "Basil watering reminder" before the phone drafted, but its `title_summary` job left `ai_enriched_by` NULL, and both the desktop's upsert and the phone's `DRAFT_SUPERSEDED` yield only to `'desktop'`, so the phone's later draft won. The job now marks a voice memo with no draft yet `'desktop'` and bumps `synced_at` so the phone pulls it (`apply_title_summary`). A `mobile_draft` row keeps its mark for Sync's tag pass. |
| **Mobile: killed for memory with the screen off** | v0.26 | 🟡 Same cause as the row above it (3.7 GB); v0.23's | 2026-09-29 15:27: three memos queued, screen locked 15:25; Android killed the app at 15:27:33 for LOW_MEMORY (3.7 GB, the third kill that day). Two transcripts done before it reached the desktop only after unlock (15:28:06). |
| **Mobile: drafting ran at 0.1 tokens/s under memory pressure** | v0.21 / v0.26 | ⚪ Measured; v0.23 is the fix | Reproduced the 8-minute draft: 13 min 38 s for one title (load 13.2 s, compute 13 min 25 s, 419 → 72 tokens at 0.1 tok/s against a normal 2.9–5.5), ~3 cores busy, 1.9 GB resident. Not a runaway (72 tokens) and not the load: generation starved of memory. |
| **Mobile: card insets 14 dp, not 16** | v0.30.4 | ✅ Not a bug; the checklist was wrong (corrected 2026-09-29). `mx-4` is 14 dp because NativeWind's 1rem is 14 px, and the screen title sits at the same 14 dp, so cards and titles line up. The flush-left note body is still unconfirmed (seen once). | The Notes and Search cards sit 14 dp from the edge; the checklist asked for 16. An editable note's body once sat flush left (seen once, not re-checked). |
| **Phone test run: a tap opened a WhatsApp chat** | test process | ⚪ Process fix | 2026-09-29 13:57: a scripted tap landed on a WhatsApp heads-up notification that appeared at that moment and opened a chat (~20 s on screen; nothing typed or sent; its messages were probably marked read). Phone runs now wait for any heads-up to clear and refuse to tap while another app is in front. |
| **Small ones** | various | ✅ Fixed (v0.31.1): the rail's `aria-current`, the pairing code, the pills rule in `apps/desktop/CLAUDE.md`, the three checklist steps (§ v0.9's now passes), and "(note)" vs "New note" (`UNTITLED_LABEL`, shared). The "grey buttons" were never disabled-looking at rest: the screenshot caught them mid-fade after a theme switch (`transition-all`, 150 ms); reproduced at +40 ms, and theme switches are now instant. A second grey was real: Settings' Apply buttons (Maximum devices, Port, Snapshots to keep, import tag keys) sat disabled at half opacity beside every untouched field, with the saved value shown only as placeholder text; the field now holds the value and Apply stays hidden until it changes (`ApplyButton`, 2026-09-29). | Grey secondary buttons on AI models read as disabled (they aren't). The rail marks the active screen only by colour (no `aria-current`). Lowering the device cap while a pairing code is showing leaves the code up. Untitled notes are "(note)" on the phone and "New note" on the desktop. `apps/desktop/CLAUDE.md` says neither Inbox pill may animate, but the phone pill's glyph pulses while syncing by design. `user_test.md` § v0.30.8 asks for a Delete-key shortcut that doesn't exist; § v0.8.5's "back-date and relaunch → purged" no longer holds (the purge is a job queued about once a day); § v0.9's "the same query back-to-back isn't duplicated" fails (see the Search history row). |

## 2026-09-30 phone run: v0.31.1, v0.31.2 and v0.31.7 on a test APK

The "phone check pending" rows above, worked through on a test APK built 2026-09-30 02:14 from
the branch, paired to the TesseractTest desktop (`mobile_test.md` § v0.31.1 Run 2, § v0.31.2 and
§ v0.31.7 Run 1). **Passed on the phone:** the recorder toast, the idle-queue notification and
wake lock, the sync dot's target, a retrying row's reason, "N more queued", the Timeline past
100 and its filter reset, Back on sheets, notifications denied, the desktop's title winning,
the sync sheet's single count, the Whisper window (10 s and 15 s windows, 14.9 s of compute
for a 5 s memo against 46.3 s on the full window), and all three Search boxes. Not run: a fresh
pairing and a re-pair (both need the user to scan a QR). Found:

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **Mobile: offline, a sync still takes ~150 s to fail and lists four failures** | v0.19.3 / v0.31.1 | ✅ Fixed (v0.31.8: routes A, B, D and E of `docs/plans/v0.31.8-offline-sync-fails-fast.md`), checked on the phone 2026-09-30 evening: ~12 s and one line offline, ~10 s with the desktop quit, back by itself in 16–19 s (`mobile_test.md` § v0.31.8) | Airplane mode on (the Tailscale VPN stays up), one note: "Syncing…" 11:12:43 → 11:15:13, and Last error reads "desktop unreachable …" for the pull, plus "also: push …; tags: …; collections: …". The run's first request is the "running" sync report (`api/sync.ts:155`); `request()` returns the `cached` Tailscale URL before it looks at the v0.31.1 walk cache (`api/client.ts:185` vs `:191`), and sync requests have no timeout (only `remoteSearch` sets `timeoutMs`), so it hangs until the OS gives up, and its error is swallowed (`api/sync-report.ts:32`). Only then does one walk (~8 s) set the 10 s mark and the rest fail at once, each adding a line. Fix proposed: a default ~10 s timeout on every `request()` except uploads, downloads and callers with their own `signal`; then stop the run at the first "desktop unreachable" so Last error has one line. |
| **Mobile: Whisper's 10 s window can loop on a short memo** | v0.31.2 | ✅ Answered (v0.31.10, ADR-0049): a short-window transcript is a draft the desktop replaces, and the phone's filter drops a 2+ word segment that repeats any earlier one. Checked on the phone 2026-09-30 evening (`mobile_test.md` § v0.31.10). A draft can still be wrong until the desktop has been reached, and stays wrong in Phone mode (ADR-0050). Was: reproduced on the PC | A 6.5 s shared TTS clip: "Short chair test. Pick up the dry cleaning on Friday. Short chair test." with "2 repeats dropped". At `audio_ctx` 512 the same model on the PC gives five segments (A B A A A); `dropRepeatedSegments` drops a repeat of the previous segment or of the whole text so far, so the A B A survives. Full window and 768 are clean; 384 loops, 448/576/640 clean; eight other 5–6.5 s clips clean at 512, so it is rare. `logprob_thold` -0.5 fixed this clip and changed none of the others (needs one more line in `patches/whisper.rn@0.7.4.patch`); dropping any segment of 3+ words that repeats an earlier one needs no native change. Also seen: a 7 s memo gained a trailing "Please." (the PC adds a different junk word at 512; full window clean), and a 6 s memo "Queue growth test. Water the fern." became "I'm going to go." on the phone, not reproduced on the PC from the synced m4a at any window (the phone read its own WAV). |
| **Mobile: every memo bubble still holds an idle ExoPlayer** | v0.31.1 | ✅ Fixed (v0.31.9: one shared player, `docs/plans/v0.31.9-one-memo-player.md`), checked on the phone 2026-09-30 evening: 0 players and 0 sessions before a play, 1 after (`mobile_test.md` § v0.31.9). Also found then: one MediaSession per player (33 open; Android caps an app at 100) | `useAudioPlayer(null)` (`ui/audio-player.tsx:31`) still creates a native player per bubble: 32 `ExoPlayer:Playb` threads with nothing played. The decoders and AudioTracks the fix was for are gone (0 AudioTrack threads, 3 codec threads; Play creates one). Mounting the player only on the first Play would remove the threads too. |
| **Mobile: the mic-permission toast is cut off** | v0.31.1 | ✅ Fixed in code (v0.31.12: a 50-character sentence); phone check pending | Android's toast shows two lines: "Tesseract needs the microphone to record. Allow it in the phone's Set…", so the instruction loses its end. A shorter sentence fits. |
| **Mobile: the first draft after installing ran at 0.1 tok/s again** | v0.21 / v0.26 | ⚪ Measured again (same as "drafting ran at 0.1 tokens/s" above) | First drafting step after the new APK: load 5.4 s, compute 4 min 37 s, 324 → 32 tokens at 0.1 tok/s; the next four ran at 3.0–6.3 tok/s. `molding.ts` loads Qwen3 with llama.rn's defaults (mmap on, mlock off), so the weights page in during compute; a cold page cache plus memory pressure fits, but 0.1 tok/s looks like thrashing rather than one read. |

## 2026-09-30 evening run: v0.31.8 to v0.31.11 on a test APK and the test desktop

The four phases were worked through on a test APK built 18:58 from commit 2d03129, paired to the
TesseractTest desktop rebuilt from the same commit (`mobile_test.md` and `user_test.md` § v0.31.8
to § v0.31.11). All of their boxes passed except "the draft never comes back", which was only
checked with a scripted phone against the desktop. Not run: a fresh pairing and a re-pair (both
need the user to scan a QR), and the boxes that need the phone's models deleted. Found:

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **Mobile Diagnostics: a short-window memo's "audio" seconds are wrong** | v0.21.2 / v0.31.2 | ✅ Fixed in code (v0.31.12: `audioSecondsOf`); phone check pending | A 7 s memo's line read "11s audio (0.79× realtime) … 10s window". `audioSeconds` is the last segment's Whisper timestamp (`ai/transcription.ts`), and reduced windows return wrong timestamps (research note, 2026-09-30). The window is chosen from the WAV's real length, so only the line is wrong. Fix: report `wavDuration(wavPath)` when it is known. |
| **Mobile: a shared voice note has no length in Desktop mode** | v0.31.11 | ✅ Fixed in code (v0.31.12: the desktop fills a NULL `duration_ms` when it decodes the audio); phone check pending | Its bubble shows "—" where the duration goes. A shared note's duration is set by the phone's `decode` step, which Desktop mode skips. Fix: read the length when the share is drained (the native side already opens the file), or take the desktop's `duration_ms` on the pull. |
| **The desktop's transcript is not always clean either** | v0.28 / v0.31.10 | ⚪ Observed | "Desktop mode check. Return the library books on Tuesday." (recorded through the PC's speakers) came back from the desktop's full window as "desktop mode chat return library books on Tuesday": lower case, no punctuation, one word misheard. The scripted clips and the other memos that evening were punctuated and right. One sample; watch for it on real speech. |
| **Test process: a memo played on the phone pauses the user's music** | test process | ⚪ Process note | Playing a memo takes audio focus, so Spotify paused during the latency checks, and a call was in progress once. Say so before any playback check, and stop at once if the user is on a call (added to `docs/ops/paired-test-runs.md`). |
| **Mobile: the Rename sheet is hidden behind the keyboard** | v0.16.1 / v0.24 | ✅ Fixed in code (v0.31.12: `Sheet`'s `keyboardAware`); phone check pending | Found 2026-09-30 20:18 (Browse → long-press a row → Rename): when its field is focused the keyboard covers the whole sheet, so the text being typed, Save and Cancel are out of sight; Back hides the keyboard and they return. The sheet needs to rise with the keyboard (only the Stream handles it today). |
| **Mobile: a large attachment can never upload** | v0.11 / v0.31 | ✅ Fixed in code (v0.31.12: `uploadAttachment` streams the file with expo-file-system's `File.upload`; downloads go straight to disk too); phone check pending | Found 2026-09-30 21:17: a 150 MB video shared into the app stays "Uploading" and every sync ends "Sync failed": "Call to function 'FileSystemFile.bytes' has been rejected → java.lang.OutOfMemoryError: Failed to allocate a 149762992 byte allocation … growth limit 268435456". `api/sync.ts` reads the whole file into memory (`new File(path).arrayBuffer()`) before `PUT /attachments`; Android's heap limit for the app is 256 MB. The share sheet accepts up to 200 MB, so files from roughly 90 MB up are accepted and can never be sent, and the failed row retries every minute. Not caused by v0.31.8's time limits (file transfers have none). Fix: send the file from disk without loading it. |
| **Mobile: after a lost recorder state the mic never records again** | v0.19.2 / audio-studio 3.2.1 | ✅ Fixed in code (v0.31.12, `lib/recorder-recovery.ts`); phone check pending | Seen by the user on the real app (release 0.14.2), 2026-09-30: tapping the mic gave "Recording is already in progress" (audio-studio's native `ALREADY_RECORDING`) and nothing recorded, with the error drawn inside the composer (the old inline error, a toast since v0.31.1). The native recorder is one object for the whole process and keeps recording when the Stream's React tree is rebuilt (the recording service keeps the process alive after Android destroys the Activity), while `useAudioRecorder` mounts idle and never asks. Now: a mic tap, or the recorder mounting, checks the native status; an orphan is stopped and, if it holds at least 1 s of audio, saved as a normal memo with the toast "An earlier recording was still running. It's saved.", then the new recording starts. |

## 2026-10-01 run: v0.31.12 and v0.31.13 on a test APK, pairing by QR

A test APK built 2026-09-30 23:52 from commit 40ef8fc, paired to the TesseractTest desktop
(`mobile_test.md` § v0.31.13, § v0.31.12, § v0.31.1, § v0.30.3). Attach passed all five boxes; a
fresh pairing, a re-pair and a re-pair after "Forget on this phone only" passed with the user
scanning. Found:

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **Mobile: an offline sync never ends** | v0.31.8 | 🟠 Contained (v0.31.14, checked on a phone 2026-10-01) and a likely cause fixed in code (v0.31.15, see the next row); not seen again | 11:17 with the test desktop quit (Tailscale up, nothing listening): a note captured, then the header read "Syncing…" for 4+ min, and Settings → Disconnect → Sync first sat on "Syncing with your desktop…" for 4+ min. Both cleared within 13 s of the desktop starting, and the note reached it. On 2026-09-30 an APK with v0.31.8–11 failed the same case in ~10 s. Reading the code at 40ef8fc (a subagent, 2026-10-01) found no await that can last that long: a walk is ~8 s (3 s probe, 5 s mDNS), the first `DesktopUnreachableError` ends the run, the hold is 10 s. Its first guess, an older JS bundle, is ruled out: the same install shows v0.31.13's Attach button. A repeat at 13:09 (desktop quit, note captured) failed in ~14 s, so the trigger is something else that 11:17 had (a re-pair 5 min before). |
| **Mobile: mDNS rediscovery has never worked on Android** | v0.11 (D5) | ✅ Fixed in code (v0.31.14: the permission in the manifest and `app.config.ts`, a test on both); phone check pending | logcat, every few seconds during an offline walk: `MulticastLock under-locked multicastLock` from `NsdServiceImpl.stop`. No manifest declares `CHANGE_WIFI_MULTICAST_STATE`, so `acquire()` throws `SecurityException` in `scan` but the lock object is kept; every later `release()` throws, and discovery never starts. Each offline walk still waits its full 5 s. Fix: declare the permission (manifest plus a config plugin, and a `scripts/lib` test). |
| **Mobile: concurrent requests each walk the transports** | v0.11 / v0.31.1 | ✅ Fixed in code (v0.31.14: `createSharedWalk`, one `Zeroconf` for the app); phone check pending | `resolveBaseUrl` has no shared walk: every caller that arrives during a walk starts its own probe and `Zeroconf` scan, and the Stream's 4 s media query calls once per media item (`Promise.all`). The scans share one native module, so one walk's `stop()` ends another's scan. `finish` calls `removeAllListeners()`, which leaves the instance's 7 device listeners behind. Fix: one walk in flight, joined by later callers; `removeDeviceListeners()` in `finish`. |
| **Mobile: a slow download froze every Expo native call** | v0.31.12 | ✅ Fixed (v0.31.15); on the phone 2026-10-02, 87 downloads after a full pull with a sync's `load pairing` at 36 ms, on a fast link (the slow case not reproduced) | Seen 2026-10-01 19:45 in the v0.31.14 trace: a sync's `start` → `check cached route` took 42 s (30 ms normally) while photo downloads crawled after a fresh pull. expo-file-system 56's `File.downloadFileAsync` with no `signal` and no `onProgress` copies the response body with `input.copyTo(output)` on `expo.modules.AsyncFunctionQueue`, the single thread every Expo async call shares (`FileSystemDownload.kt`), so SecureStore (`loadPairing`), file moves and the rest waited behind it. The most likely cause of the 4-minute "Syncing…" at 11:17: the re-pair five minutes before had left the Stream fetching photos and memos. Fix: pass a `signal`, which moves the copy to `Dispatchers.IO` (`streamWithProgress`); trace mark `load pairing`. |
| **Mobile: a fresh pull's downloads never finished on a slow link** | v0.31.12 | ✅ Fixed (v0.31.15: two at a time, `lib/limiter.ts`); 87 of 87 finished on the phone 2026-10-02, fast link | After pairing with the test Vault again (≈250 Objects), every photo and memo on screen asked at once; each read stalled past the native 10 s limit ("SocketTimeoutException: timeout", 18–36 s) and the bubbles stayed "Photo (downloading…)". The link was slow that evening (a 190 MB upload took 3 min). |
| **Desktop: opening another Vault while the server runs can fail to rebind** | v0.30.2 | ⚪ Observed (test tooling only) | 2026-10-02 09:03: `choose_vault` onto a Vault whose mirror has Phone sync on, then `update_settings` with the same port, failed `failed to bind 100.102.140.112:7415: Only one usage of each socket address … (os error 10048)`. The switch itself took and the server answered for the new Vault. Only the test scripts open a Vault on a running app (FirstRun does it once, with no server running); look again if Settings ever gains "open another Vault". |

## 2026-10-02 run: every open desktop box, on the test desktop

A Claude subagent over the TesseractTest desktop's debug port (`user_test.md` § "Run log,
2026-10-02"). 23 of 53 open boxes ran: 13 passed, 9 partly, 1 failed. Found:

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **A note opened from a Custom Canvas has no Back** | v0.17 | ✅ Fixed (v0.31.16: Notes draws Back when it was pushed onto the stack); browser mock checked, test desktop pending | The breadcrumb walks depth 3 → 2 → Inbox, and a drawing's back button returns to its canvas, but "Open in editor" on a canvas note lands on Notes (rail Notes lit) with no Back control; Alt+Left and Escape do nothing. Same on 2026-09-29. The v0.17 box asks for Back to return to that canvas. |
| **A drag out of a box once didn't un-file the card** | v0.19.4 | ⚪ Observed, not reproduced | The first mouse drag of "Silverstone corners" out of a user box gave no toast, `filed_by_user` stayed 1 and the box grew sideways, as if the drop landed inside the frame. A retry after leaving and re-entering the Inbox un-filed it ("Removed from box · Sync manages it again"). Cause not found. |
| **Sync files into a user's box and re-flows its hand-filed cards** | v0.4 / ADR-0024 | ⚪ Deliberate (the user, 2026-10-02: "yes of course it should") | The three hand-filed "Keep" notes kept their Collection and the box its origin, but Sync filed two recipe notes into that box, which grew from 480×360 to 1068×382 and moved the Keep cards to slots 3–5. A user's box takes Sync's members like any other, and ADR-0024 gives a hand-filed card's position to the box. |
| **AI tags still often unrelated** | v0.19.6 | 🟡 Partly fixed in code (v0.31.18; the row "A third of the AI tags are unrelated" above) | Seen again: a piano note got guitar-practice, a chess link openai and hackerhut, a telescope page bst-study. |

## 2026-10-02 phone run: every open box from v0.18.1 on, on a test APK

A Claude subagent over ADB on the v0.31.15 test APK, paired to the TesseractTest desktop
(`mobile_test.md` § "Run log, 2026-10-02"). 74 of 111 open boxes passed, 4 failed. Found:

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **A desktop's fetched link title, and a photo's caption, never reach the phone** | v0.18.1 / v0.24.11 | ✅ Fixed in code (v0.31.17); phone check pending: `apply_preview` and `apply_title_summary` (every type) bump `synced_at` | `link_preview::apply_preview` (`link_preview.rs:566`) runs `UPDATE objects SET ai_title = ?1` with no watermark bump. The pull cursor is `MAX(modified_at, synced_at)`, and the phone had already pulled past the capture's `modified_at`, so no reply bubble appears until something else (filing, an edit) bumps the row. Filing two test notes made their replies appear at once. Same for an image's caption (`synced_at = 0` on 3 of 20 phone images, 3 of 12 bookmarks, 6 of 32 notes, 6 of 6 videos). The memo-title path had the same bug and bumps (`apply_title_summary`). |
| **A comment cleared on the phone comes back** | v0.18.2 | ✅ Fixed in code (v0.31.17); phone check pending: the phone keeps a NULL row until the push and sends `comment: ''`, which the desktop already stored as NULL | The phone sends `comment` only when non-empty (`api/sync.ts:338`) and the desktop COALESCEs, by design (test `v0_18_2_bookmark_comment_round_trips_and_is_never_blanked_by_a_push`), so a phone can never blank a comment. The push still bumps the desktop row's `modified_at`, and the next pull writes the desktop's comment back. Clearing it needs an explicit "cleared" on the wire. |
| **Mobile: the note editor's formatting toolbar never shows** | v0.20.7 / tentap | ✅ Fixed in code (v0.31.17); phone check pending. Cause: the toolbar's `KeyboardAvoidingView` had no `behavior` on Android, and edge-to-edge never shrinks the window, so it sat under the keyboard. The body has an inset now; the handle's teal was the theme's missing `colorAccent` | With the keyboard up and the editor focused, `<Toolbar editor={editor} />` (`app/note/[id].tsx`) did not appear in two tries. The editor body also sits at x=0 with no inset, and its caret handle is stock teal, not `--primary`. Cause not looked into. |
| **Mobile: Timeline and the Notes list don't refresh while the app runs** | v0.24 | ✅ Fixed in code (v0.31.17); phone check pending: tab screens read once on mount and nothing invalidated them; every local list is read again after each sync run and on tab focus (`lib/local-refresh.ts`) | At 16:17 Timeline still read "Today 40" with nothing after 10:26; after a force-stop and relaunch, "Today 47". A desktop-made note showed in Search but not in Notes. A rename from Timeline's own sheet does update its row. |
| **Mobile: Browse doesn't refresh after a Collection delete or merge** | v0.20.2 | ✅ Fixed in code (v0.31.17); phone check pending (the same refresh) | After two good syncs Browse still listed both deleted test folders and Unfiled 126; a relaunch showed the right data (Unfiled 127). New Collections did appear without a relaunch. |
| **Mobile: Android Back from a Browse folder lands on the Stream** | v0.20.8 | ✅ Fixed in code (v0.31.17); phone check pending: the folder is screen state, so Back reached the tab navigator (`firstRoute`); a `BackHandler` while a folder is open | Seen twice (Wiki 0929, App Ideas); the screen's own back button returns to Browse. |
| **Mobile: keyword search doesn't match a bookmark's comment** | v0.18.2 / v0.24.3 | ✅ Fixed in code (v0.31.17); phone check pending: mobile migration 13 indexes comments (`fts_bookmark_comments`) | "chk1002" found the three notes, not the bookmark whose comment holds it. |
| **Mobile: a memo stopped by rapid taps under-reports its length** | v0.19.2 | ✅ Fixed in code (v0.31.17); phone check pending: saved with the m4a's own length. The likely cause (not proven) is audio-studio's stop: the WAV stops first, then a 2 s thread join, then the m4a | Four stop taps in one go: one memo, no error, but `duration_ms` 4460 for a 6.40 s file (ffprobe). Two ordinary stops matched within 0.1 s. |
| **Mobile: selected text in the composer is cream on cream** | v0.19.2 | ✅ Fixed in code (v0.31.17); phone check pending: the highlight is `primary` at 30% in every text field | The selection highlight and the text are both `--primary`-ish; hard to read. |
| **Desktop: a saved number sat out of line in Settings** | v0.31.1 | ✅ Fixed (v0.31.17, browser mock checked) | The user's report, 2026-10-03: Maximum devices sat left of the row's edge. The hidden Apply keeps its space so the field doesn't jump, and it came after the field. It now comes first. |

## 2026-10-03 tag test: v0.31.18 on the TesseractTest copy

Rebuild AI tags run twice on the test desktop built from this branch (`user_test.md` § v0.31.18);
40 Objects judged by hand before and after (labels and scripts: the job's `tmp\tagtest\`).

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **Rebuild AI tags re-tagged only 40 Objects** | v0.19.6 | ✅ Fixed (v0.31.18, checked on the test desktop) | It stripped every AI tag (996 rows), then ran the Sync pass with its 40-Object cap: 28 Objects came back tagged and the rest of the Vault had none. The code's own note said "may need a second press", but a second press strips again first. `TagScope::Vault` is now uncapped: the next press tagged 224 of 315 in 19 min. |
| **A tag whose name is a word in the note passes the margin** | v0.31.18 | 🔴 Open | The 20 test notes all start with "v0315chk", and the hand tags `v0315chk keep`, `v0315chk-manual` and `v0315chk rust by hand` (Collection Tags and one manual tag) went onto nearly every one of them: 42 of 59 rows unrelated. Measuring against the Object's mean doesn't help when the overlap is literal. A test artefact here, but a real Vault has words like that too (a project name in many titles). |
| **The cap fills with weak existing tags before a good new one** | v0.31.18 | 🔴 Open | Existing picks are applied first and use the budget of 3, so the one new tag the model may mint never lands. Rebuild also sweeps tags no Object uses any more, so the specific tags the old pass had minted (`pancake-recipe`, `daad-scholarship`, `innovation-networks`) are gone, and their Objects got only general ones back: the nine recipes got no food tag; "DAAD Germany scholarship for masters" (5 words) got `remote-jobs, job-board, openai`. |
| **Short notes still get unrelated tags** | v0.31.18 | 🟡 Known, deferred | "I'm going to go to the next episode" got `openai`; the DAAD note above. The plan's change 6 (a minimum input) and change 5 (tag from the body) are for this. |
| **An Object left under 2 AI tags is asked about again on every Sync** | v0.21.3 / v0.31.18 | 🔴 Open | After the rebuild 147 Objects are candidates (67 with no AI tag). Each Sync takes the 40 most recently changed and asks the model again (~5½ min for 40 on this machine), so the same Objects come round every time and older ones are never reached. Older than this phase, but the margin and the cap leave many more Objects under 2. Needs a record of "the AI already tried this version". |

## 2026-10-04 desktop run: v0.31.16, .17, .19, .21, .22 on the test desktop

A Claude subagent over CDP on the TesseractTest desktop built from the PR 33 merge, with a
scripted phone for the HTTP routes (`user_test.md` § v0.31.16–22). 21 boxes: 15 passed, 3 partly,
1 failed, 2 not runnable here. Found:

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **The smoke script expected 204 from the mode PUT** | v0.31.22 | ✅ Fixed in the script (v0.31.24); re-run 2026-10-04, every step passed | v0.31.22 made `PUT /settings/transcription-mode` answer 200 with the winner, and `scripts/api-smoke.ps1` still threw `expected 204, got 200`. It now expects 200 and checks the answer's `mode`. The 37 steps before it passed. |
| **Back from a note opened inside a Collection lands on the Folders root** | v0.31.16 / v0.20 | ✅ Fixed (v0.31.24: the route keeps a `FoldersView`); checked on the test desktop 2026-10-04 | The stack entry is `{ kind: "folders" }` (`App.tsx`) with no selection, and `Folders.tsx` keeps the open Collection in `useState`, which resets when Back remounts the screen. Search and the Folders root are right. |
| **A silently dropped upload leaves its `.part` file** | v0.31.21 | ✅ Fixed in code (v0.31.24: a 60 s idle limit per chunk, and stale `.part` files swept when phone sync starts); checked on the test desktop 2026-10-04: 408 and the `.part` gone at 60 s, a 5-minute-old `.part` swept | A connection that closes cleans up at once. One that just stops sending (what a phone going into airplane mode looks like) kept a 40 MB `.part` for 183 s until the client closed: the server has no read timeout or TCP keepalive (`server/mod.rs`), the body read waits for ever (`handlers.rs`), and nothing sweeps stale `*.part` files at startup, so one can be left for good. |
| **A reused connection across a server rebind got 503 "phone sync is off"** | v0.30.2 / v0.31.19 | ✅ Fixed in code (v0.31.24: the refusal says the server restarted and carries `x-tesseract-restarted`; the phone resends once); desktop half checked 2026-10-04, the phone's resend needs a test APK | Right after the local-Wi-Fi switch moved the listener, with sync on; a fresh connection answered correctly. |
| **A new or pasted card could land inside a box and be filed there** | v0.18.3 / v0.31.1 | ✅ Fixed (v0.31.24, checked on the test desktop) | The user's report, 2026-10-04: "it gets pasted on a particular coordinate". Every create starts at the view's centre (or (100, 100) when the canvas isn't ready) and `freeSpot` stepped around cards only, so over a box the card landed in its frame and `fileIfInsideBox` filed it. "+ Note" did the same. `freeSpot` now keeps a gap from every box, like the Rust `arrival_spot`. |

## 2026-10-04 re-tag run: v0.31.23 on the test desktop

A Claude session over CDP on the TesseractTest desktop built from the v0.31.23 merge
(`user_test.md` § v0.31.23), comparing read-only snapshots of the test Vault's tags around each
step. 10 boxes: 9 passed first time; Cancel failed twice and passed after v0.31.25.

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **Cancel didn't stop the run** | v0.31.23 | ✅ Fixed (v0.31.25, checked on the test desktop) | Cancel at 5 of 40 said "the other 35 keep their tags", and 7 more Objects were re-tagged over the next seconds. `jobs::drain_retags` read up to 16 jobs at once and ran each one without looking again, so the rows Cancel deleted were still in its hands. It now reads the next job before each one (`retag::next_retag`). |
| **Cancel's toast gave the previous run's count** | v0.31.23 | ✅ Fixed (v0.31.25; cargo test, the desktop showed the bug) | Cancel before the first job of a 40-Object run finished said "5 Objects re-tagged; the other 40 keep their tags". `cancel_retag_core` counted `done` after the delete, when the cancelled run had no rows left, so it read the run before. It counts first now. |
| **The first estimate is about twice the real time** | v0.31.23 | 🟡 Known | With no run behind it the dialog uses 3.6 s per Object (the v0.31.18 measurement, taken under the old Sync-locked rebuild): 225 Objects "about 14 min" took 5 min 48 s. After one run it uses that run's timing (1.45 s), which matched. |
| **A relaunched run waits about 80 s before it carries on** | v0.31.23 | 🟡 Known | After quitting at 40% the bar came back at 41% at once but stood still for about 80 s, then moved. The background loop's first passes after launch run the other work first and load the model. Not wrong, but it looks stuck. |
| **Sync re-asks Objects the run has just re-tagged** | v0.21.3 / v0.31.18 | 🔴 Open (the 2026-10-03 tag test's issue (c)) | A Sync mid-run tagged 14 Objects the run had finished seconds before, because they came out with fewer than 2 AI tags; the Sync after the run tagged 13 more. Each re-ask can add or change a tag the run just chose. |
| **A note about sourdough got `v0322chk-pdf` and `v0322chk-memo`** | v0.31.18 | 🔴 Open (the tag test's issue (a)) | The test note's text began "v03123chk", a near-twin of the test Vault's `v0322chk …` tag names; its only fitting tag was `sourdough-starter`. A test artefact, but the same thing happens with any word shared by a tag name and a note. |

## 2026-10-04 v0.31.24 desktop checks

The TesseractTest desktop over CDP, with a fake phone (`v0325chk-phone`, revoked after) for the
HTTP boxes (`user_test.md` § v0.31.24): all five desktop boxes pass. One behaviour noticed:

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **The rail's Folders doesn't leave an open Collection** | v0.20 / v0.31.24 | ✅ Fixed (v0.31.25, the user chose the start page; checked on the test desktop) | With a Collection open, clicking Folders in the rail leaves it open; from any other screen the rail opens the start page. The route is reset, but the screen isn't remounted, so its selection stays. The same before v0.31.24 (the selection was already kept in `useState`). `apps/desktop/CLAUDE.md` named the in-screen Folders tab as the way back to the start page. The rail and Alt+3 now remount the screen (`foldersKey`). |

## 2026-10-04 tag test: v0.31.26 on the TesseractTest copy

*Everything* re-tag (288 Objects, 9 min) on the test desktop built with v0.31.26, against a copy
taken just before (`tmp\tagtest\base1004.db`, v0.31.23 code). The 40 sample Objects of
2026-10-03 (`sample40.json`) judged blind by a Claude subagent, both versions, R related / W weak /
U unrelated (`tmp\tagtest\judged.json`).

| | Before (v0.31.23) | After (v0.31.26) | Target |
|---|---|---|---|
| Real notes S0–S19: unrelated | 10 of 43 (23%) | 5 of 41 (12%) | under 10% |
| Real notes: related kept | — | 10 of 16 (62%), plus 7 new related | 80% |
| Test notes S20–S39: unrelated | 36 of 53 (68%) | 26 of 55 (47%) | — |
| New tag names minted by the run | — | 110 (34 good, 36 one-off, 40 junk) | — |
| Second Sync with nothing edited | 50–53 s, 13–15 tagged | 3.5 s, 0 tagged | 0 asked |

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **A tag sharing only one word with the note still passes** | v0.31.26 | 🔴 Open (user decision) | The word-match rule needs *every* word of the tag in the note, so `v0315chk-guacamole` on the butter-chicken note (shared word: the test code), `v0315chk keep` (no "keep" in the note) and `v03123chk-baseline-sync` on the edited sourdough note were judged unmasked and passed. 26 of the 55 test-note tags carry the test code. |
| **New tags multiply** | v0.31.26 | 🔴 Open (user decision) | Allowing a second new tag (and taking one place for a new one) minted 110 names; 40 judged junk (test codes, `screenshot-analysis` ×12, `duplicate-notes`, `renamed`), 36 used once. A new tag is never gated: it has no embedding when it is made. v0.15 Part C's worry, measured. |
| **The higher margin dropped some good tags** | v0.31.26 | 🟡 Known | Of 16 related tags before, 6 are gone: `takyon` on "for Takyon:" (a short note, so a word match needs 0.14), `tauri`, `transferability-predictor`, `hackerhut`, `license-optimization-tool`, `bang-feature`. 7 new related tags came in. |
| **Sync re-asks the same notes** | v0.21.3 / v0.31.18 | ✅ Fixed (v0.31.26) | After the run every tagged Object carries its seen hash; two Syncs took 12.8 s (1 tagged) and 3.5 s (0); editing a note made the next Sync ask it again (21.6 s). |

## 2026-10-05 real-Vault simulation: partial word matches, 1M vs 1S

Asked by the user before choosing how to treat a tag that shares some of its words with a note.
A read-only copy of the real Vault (`D:\Tesseract Vault`, 68 live notes, 74 tags; `tmp\realtest\`),
its stored embeddings, the app's own embedding model (re-embedded tag names matched the stored
vectors exactly), and the gate simulated on 180 tag-on-note pairs hand-labelled 2026-09-29
(89 related, 34 weak, 57 unrelated). Script: `tmp\realtest\sim.ts`.

| Rule (margin 0.10) | Related kept | Unrelated kept | Unrelated among kept |
|---|---|---|---|
| As built (whole-name matches only) | 52 of 89 | 7 of 57 | 10.1% |
| 1S: a partial match needs 0.14 | 47 | 4 | 6.8% |
| 1M: hide words in 5+ notes | 43 | 5 | 8.8% |
| 1M: hide words in 10+ notes | 52 | 7 | 10.1% (only "and", "the"… are that common) |

At margin 0.09: as built 56 R / 10 U (12.5%), 1S 52 R / 7 U (9.9%), 1M(5) 47 R / 8 U (11.8%).

- **1M hurts the real Vault.** Its common words are the user's project names (`tesseract` in 6 notes,
  `hackerhut` 5, `mobile` 8, `feature` 7), and those are real topics: hiding them dropped
  `tesseract-feature-request` / `tesseract-feature-issue` and `hackerhut-event` from notes about
  exactly that (labelled R). The test copy's `v0315chk` code is the case it was meant for, and it
  doesn't occur in real notes.
- **1S trades a few related tags for fewer unrelated ones**: it dropped 3 unrelated
  (`content-strategy` on the pitch-deck note, `tesseract-spelling-mistakes`, `idea-submission`) and
  5 related ones scoring 0.10–0.14 (`resume-strategy`, `cpu-comparison`, `feature-idea` on "for
  Takyon:", `keyboard-overlay-issue`, `mobile-apps`).
- **Every rule keeps only 50–60% of related tags at 0.10** (65 of 89 at 0.08). The margin gate passes
  13 of the user's own 59 tags, so it is far stricter than the user's own tagging.

## 2026-10-05 tag test: v0.31.26 final (one new tag, close names reused, 1S, margin 0.09)

*Everything* re-tag (286 Objects, 8 min) on the test desktop built from f0d47c6; the same 40 sample
Objects, before (`base1004.db`) and after (`after1005.db`), judged blind by a second Claude subagent
(`tmp\tagtest\judged2.json`). The two judges differ: the "before" set's real notes were 23% unrelated
to the first and 28% to the second, so compare within one judge.

| Second judge | Before | After | Target |
|---|---|---|---|
| Real notes: unrelated | 12 of 43 (28%) | 6 of 34 (18%) | under 10% |
| Real notes: related kept | — | 7 of 15, plus 9 new related | 80% |
| Test notes: unrelated | 37 of 53 (70%) | 8 of 34 (24%) | — |
| AI tags in the Vault | 725 on 281 Objects | 551 on 261 Objects | — |
| New tag names | — | 96: 32 good, 27 one-off, 37 junk (25 of the junk are test codes) | — |

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **Sub-tags of a project land on the project's other notes** | v0.14 D8 / v0.31.26 | 🔴 Open | 4 of the 6 unrelated tags on real notes: `hackerhut-event-poster` on three HackerHut notes that aren't posters, `hackerhut-logo` on an event note. They share the Collection, so the box's hint offers them and the note's embedding sits near them. The other two: `idea-submission` on "Ideas - Solutions", `prompt-engineering` on the BRPL conference note. |
| **The target is not met on real notes** | v0.31.26 | 🟡 Known | 18% (second judge) or about 12% (first judge, on the first build) against under 10%; 34–43 tags per sample, so one or two tags move it by 3–5 points. |
| **Test notes improved most** | v0.31.26 | ✅ | 70% → 24% unrelated: the Collection-name tags (`v0315chk keep`, `v0315chk-manual`, `v0315chk rust by hand`) no longer land on recipes; dish tags now carry the test code but name the dish. |

## 2026-10-05 release 0.15.0

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **The Mac `.dmg` never reached the release page** | v0.30.5-era release.yml | ✅ Fixed in the workflow (v0.31.28); 0.15.0's attached by hand | The Mac job succeeded and uploaded `desktop-dmg-mac`, but from two folders, so the artifact kept a `dmg/` folder ("the least common ancestor is …/bundle"), and publish's `files: dist/*` uploads files only. 0.14.0 shipped the same way. |
| **No Mac auto-update** | same | ✅ Fixed in config (v0.31.28) | `tauri.macos.conf.json` built `dmg` only; the updater `.app.tar.gz` comes from the `app` target, so `latest.json` never had a `darwin-aarch64` entry. |
| **The OTA update fails** | release.yml publish-ota | ✅ Closed by removal (v0.32.2) | `eas update`: "You're currently using the bare workflow, where runtime version policies are not supported. You must set your runtime version manually." The release itself is unaffected (the job is last and non-blocking). Needs a fixed `runtimeVersion` in the mobile app config, kept in step with `EXPO_RUNTIME_VERSION`. 2026-10-17: not fixed but removed. v0.32.2 uninstalled `expo-updates` and deleted the `publish-ota` job (ADR-0018 amended). |
| **The main checkout's packages can lag main** | — | ✅ Worked around | Release preflight failed on the phone typecheck (`audioCtx` not in `TranscribeFileOptions`) because the main checkout still had whisper.rn 0.6.0 after PR #32 moved to 0.7.4 + patch. `bun install --frozen-lockfile` in the main checkout fixed it. The handoff called this error "worktree-only"; it is stale `node_modules`. |
| **release.ts's "uncommitted changes" message drops the first letter** | — | 🟡 Cosmetic | It printed `pps/desktop/package.json` for `apps/desktop/package.json` when a previous run had left the bump uncommitted. |

## 2026-10-06 desktop run: v0.31.17, .19, .21, .22 leftovers

A Claude subagent over CDP on the TesseractTest desktop built from f0d47c6, with a fake device
(`v1006chk-phone`, revoked after) for the HTTP routes (`user_test.md` § v0.31.17–22). Every
v0.31.17 box was already ticked. Of the five open boxes: 3 passed (the unplugged-drive save,
simulated by removing a `subst` letter; a cancelled upload, both closed and silent; the smoke
script), 1 partly (the search gate: desktop half passes, the phone's refusal needs the phone),
1 not run (v0.31.22 "The phone stops trying" is the phone's own screen). No new bugs. One thing
seen once:

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **A stalled upload's `.part` looked gone at 14 s, not 60 s** | v0.31.24 | 🟡 Not reproduced; likely the check script | In the first of two silent-client runs the check script's listing stopped showing the `.part` 14 s after the client went silent, though the server only answered 408 at 60.0 s. That script dropped any file it couldn't `stat`, so it would also hide a file Windows still lists but can't open (e.g. delete-pending, or held by a scanner). The second run printed `stat` errors instead: the `.part` was there, readable, until 60.2 s. Nothing in the server removes a live upload's file early (`sweep_stale_parts` needs 120 s of no writes and runs only when the server binds). |

## 2026-10-08 phone run

First phone run of release 0.15.0 (test APK over 0.14.2), partial: `mobile_test.md` § "Run log,
2026-10-08".

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **The note editor's toolbar is a white strip in dark mode** | v0.30-era editor | ✅ Fixed (v0.31.29); checked on a test APK 2026-10-12, dark and light, link bar too | Only `toolbarBody` was themed. tentap 1.0.1's `defaultToolbarTheme` paints `toolbarButton` and `iconWrapper` white, and `mergeThemes` keeps whatever ours leaves out, so each button kept a white box and the cream icons nearly vanished. |
| **A note's title opens scrolled to its end** | — | ✅ Fixed differently in v0.31.34 (the title is two lines of text, "…", until tapped); checked on a test APK 2026-10-12 (late), dark and light | Android puts a one-line `EditText`'s caret at the end of its text and scrolls to it, even unfocused: "v1008chk editor note…" showed as "8chk editor note…". | **2026-10-12 (test APK from `a25ba52`, which has v0.31.29):** still opens at the end, on two notes, in dark and light: "if i create a note inside a custom canvas…" showed "nvas it should stay scoped to that custom c", and "everything is not being properly synced up…" showed "ed up with respect to the inbox/folder view". `setSelection(0, 0)` on load is not taking effect, or something scrolls the field afterwards. `mobile_test.md` § v0.31.29.
| **Two shared memos sat at "Queued for transcription" for about 2 minutes** | v0.26 queue | 🟡 Open, cause unknown; trace added (v0.31.29) | Shared 01:51:40 (one about 3 min long) while another memo transcribed; that memo finished drafting about 01:53:50, the next ran at about 01:56:00. The drain re-reads the queue each pass, so a running drain should have taken them at once. Possibly the 3-minute memo was decoding and transcribing all along and the screen didn't show it as working; the log had no pipeline lines to tell. Look at the `pipeline:` lines on the next run. 2026-10-12: the `pipeline:` lines do reach logcat (`drain: start`, `pass: nothing workable now`, `drain: end`, `trigger: already running`), but nothing was queued during the run, so no step lines were seen and the gap was not reproduced. 2026-10-12 (late): step lines with times seen for one recorded memo (`transcribe …: done after 459099 ms`, `mold …: failed after 239055 ms`); two memos at once still not tried. |
| **A phone run stops when the screen times out** | test method | 🟡 Method | A script may not wake the phone, and `uiautomator dump` isn't input. The next run needs a long screen timeout set by the user, or a harmless input every few minutes. |

## v0.21.5 — Generative calls two at a time (built 2026-10-08)

| Issue | Status | Detail / resolution |
|---|---|---|
| **Too many slots spill VRAM silently** | 🔍 Needs GUI verification | On Windows the NVIDIA driver moves what doesn't fit in VRAM to system RAM instead of failing, so an `-np`/`-c` pair the card can't hold gives a working app that runs several times slower, with no error anywhere. `-np 2` / `-c 8192` adds about 0.6 GB of KV cache over the old `-c 4096` (Qwen3-8B, f16, ~147 KB a token). Check: `user_test.md` § v0.21.5 (peak under 7.0 GB, "Shared GPU memory" flat). If 4 slots are ever wanted, `--cache-type-k q8_0 --cache-type-v q8_0` halves the cache. |
| **The plan's premise about the server's default was out of date** | ✅ (doc) | The plan says llama-server defaults to one slot. The test desktop's build (b10068, `571d0d540`) defaults `-np` to auto (`--help`: "-1 = auto"; 4 slots in llama.cpp's server, from memory, not measured) with one *unified* KV cache when no `-np` is given, so the old `-c 4096` was one pool shared by those slots. With an explicit `-np` the cache is not unified and each slot gets `-c / -np`, which is what `SLOT_CTX × GENERATIVE_PARALLEL` assumes. The client's lock was what kept calls one at a time. The downloader takes the newest release, so another install may run an older or newer build. |
| **Rebuild AI tags is not faster** | ⚪ Deferred | Re-tag jobs (v0.31.23) run one Object each through `drain_retags`, which reads the next job fresh before each one so Cancel stops it (v0.31.25). Running two at once means two jobs in flight past a Cancel; not decided, so they stay one at a time. The plan's step 4 ("time Rebuild AI tags") no longer measures this phase; `user_test.md` § v0.21.5 times a Sync instead. |
| **Answers are written in the order they arrive** | ⚪ By design (plan D9) | A tag minted by one candidate was already invisible to the others' prompts (it has no embedding until the next pass), so the order changes nothing a later candidate is shown. Collection naming re-reads the names when it writes, so two new Collections named alike still get "(2)". |
| **The tag pass is 1.28× faster, not 1.5×** | ✅ Accepted by the user 2026-10-12 (merged as is) | `user_test.md` § v0.21.5 box 2: 30 candidates, the same database each time, two Syncs per build. 0.15.0 52.5 / 50.2 s, this build 39.5 / 40.6 s: 78% against the box's 70%. Both include ~6 s of loading the 8B model. Not measured: tokens per second per slot (llama-server's timings reach only the 8-line error tail), so whether the two slots decode more slowly than one, or the remaining serial work (the model load, the embedder, gating each answer) caps it, is not known. The user accepted 1.28× on 2026-10-12: no VRAM is left for a third slot (peak 7.6 of 8 GB). |
| **The generative server holds ~0.44 GB more shared GPU memory** | 🔍 Open (2026-10-11 run) | Windows' per-process counter: the 8B `llama-server` uses 1.06–1.10 GB "Shared" with `-np 2 -c 8192`, 0.65 GB on 0.15.0, while dedicated is close (4.82–4.93 vs 4.73–4.80 GB). The same with ~1.2 GB of VRAM free, so probably host buffers for the second slot rather than the driver moving VRAM out, but the counter can't tell. Runs were faster, not slower. A llama-server log at startup (buffer sizes per device) would settle it. |
| **A trashed Object still gets the title its call was making** | ⚪ Minor (2026-10-11 run) | Trashing a note whose `title_summary` call is in flight: the call finishes and `apply_title_summary` writes the title to the trashed Object, job `done`. Harmless (restoring it shows the title); the drain goes on. Unchanged from 0.15.0 in kind, since a claimed batch was never re-read. |
| **A pasted article with one link in it becomes a Bookmark** | 🟡 Open question (found in the 2026-10-11 run, not this phase) | `parseLinkCapture` (v0.31.1): text with exactly one URL is a link capture. A 14,000-character pasted document with one URL became a Bookmark named by that URL, with the other 13,474 characters as its comment. Nothing is lost, but it gets no AI title or summary (Bookmarks get none). Whether long text should stay a Note is for the user. |

## v0.31.30 — A Tag in Browse opens its Objects; tag changes reach the phone (both apps)

| Issue | Status | Detail / resolution |
|---|---|---|
| **Tapping a Tag in Browse did nothing** | ✅ Fixed (v0.31.30), not checked on a phone | The row was a deliberately inert `View` (v0.24) on the belief that the phone had no tag membership. It has had it since v0.15 Part A2: the pull carries each Object's tags and `upsertFromServer` writes them into `object_tags`. A tap now opens the Tag's live Objects, newest edit first, and each Tag row shows its count, both from the desktop's own queries (`db/tagSql.ts` mirrors `list_tag_members_core` and `list_tags_with_counts`). |
| **A tag the desktop adds or removes later can miss the phone** | ✅ Fixed (v0.31.30, ADR-0053), not checked on a device | *Fix: every function that writes `object_tags` now moves `synced_at` for the Objects whose links changed (`touch_tag_links` / `touch_tag_members`), and a scan test fails on a writer without it; migration 0022 gives every live Object with a tag or an opt-out one more pull, so links already stale on paired phones are repaired on their next sync. The user chose the repair over leaving it (2026-10-11).* Was: no desktop tag-link writer moves a pull clock: Sync's AI tag pass (`apply_tag_picks` → `insert_ai_tag`, `sync/mod.rs`), the re-tag jobs (v0.31.23), a hand-added or removed tag (`add_tag_core`, `remove_tag_core`) and a tag merge (`insights::actions::merge_tags`). Filing stamps and removes its Collection Tag inside the write that moves `synced_at`, so that one is covered. A tag change therefore reaches the phone only when something else re-stamps the Object. Sync re-stamps every Object whose Collection it manages on each run, before its tag pass, so those catch up one Sync run late. **A pinned Object, or one you filed yourself, is never re-stamped by Sync**: its tag changes reach the phone only when its text is next edited or it is moved. ADR-0028 says "anything else the phone renders → `synced_at`", and the phone renders tags (the memo bubble since v0.30.6, Browse's Tags since v0.31.30), so these writers miss that rule. The `replaceTags` comment in `db/queries.ts` already noted "the desktop does not bump `objects.modified_at` when it re-tags". |
| A Tag merged on the desktop loses Objects on the phone | ✅ Fixed (v0.31.30), same fix | `merge_tags` now moves the watermark of every Object carrying the loser, before the loser's links go, so the phone re-pulls them with the survivor. Was: `merge_tags` re-points the loser's links at the survivor without touching any Object, and the loser leaves `GET /tags`, so the phone's stale-delete cascades the loser's links away and doesn't learn the survivor's new ones. Sync-managed Objects come back at the next Sync run; pinned and hand-filed ones stay out of both Tags' lists until edited. |
| A Tag's count can be 0 on the phone | ⚪ Expected | The count is the live Objects carrying it on this phone: a Tag whose Objects are all trashed, not yet pulled, or caught by the rows above reads 0 and opens to "Nothing on this phone carries this Tag". The desktop lists zero-count Tags too. |
| An Object whose last tag went before v0.31.30 can stay stale | 🟡 Known, small | Migration 0022 finds Objects by a tag or an opt-out row. One whose every tag was removed before the upgrade by something other than a hand removal (a re-tag or a phone draft that ended with no tag) has neither, and keeps its old links on the phone until it changes again. A tag deleted from the vocabulary is not affected: the phone drops its links when it leaves `GET /tags`. |
| A tag change makes the phone re-pull the Object | ⚪ Deliberate (ADR-0053) | Each changed Object rides the next pull once; a Rebuild of every AI tag or a merge of a big tag re-pulls those rows once. ADR-0028 D3: re-pulling a row costs nothing, skipping one is the bug. |
| The desktop's Tags tab extras are not on the phone | ⚪ Deliberate | Sort by count, the "Less used" fold (v0.31.1), rename, delete, merge and multi-select stay desktop-only. The phone shows what is listed and what a tap opens, not the Tag management. |

## v0.31.31 — The memo view's extras: edit, search marks, tap a line (both apps)

Found in the 2026-10-12 pre-release run for 0.16.0 (test desktop and test APK built from main
`a25ba52`; `user_test.md` § v0.31.31).

| Issue | Status | Detail / resolution |
|---|---|---|
| **A long memo transcribed with timestamps on is different and worse** | 🔴 Release blocker; fix in v0.31.33 (the user chose: the desktop transcribes with timestamps off, then queues `segment_memo`) | Since v0.31.31 the desktop's `transcribe` asks `whisper-server` for `verbose_json` with `no_timestamps=false`, on every memo. On the 28:30 memo (the test desktop's own `whisper-server`, its flags `-l en -nt -mc 0`): **14,938 characters in 462 segments with timestamps on, 10,460 with them off** (v0.28 measured 10,514). No repeated tail, but garbled quoted fragments ("You can say, "I" "Sign" "Redness"", "Ajsharaj, he is a messier"). The timings run skipped the same memo at 63% word match, and a 2:28 memo at 86%. Every long memo the desktop transcribes on a v0.31.31 build would get the worse text. Short memos are not visibly affected: 13 of 15 matched ≥ 90%. Per-request `no_timestamps` itself works (34 timed segments vs 5 untimed blocks on the 2:28 memo). |
| **A `whisper-server` outlives a crashed or killed app** | 🟡 Minor | The startup sweep (`lib.rs`, `models_host::supervisor::sweep_orphans`) is only called with the llama-server path, so an orphaned `whisper-server` is never reaped. 2026-10-12: the test desktop was killed mid timings run; after the restart the old `whisper-server` (its parent gone) was still running beside the new one, holding the Whisper model's VRAM until killed by hand. `docs/ops/paired-test-runs.md` says the sweep kills `whisper-server` too; the code doesn't. A normal Quit kills it (`shutdown_model_servers`). |
| **A skipped memo's reason isn't shown anywhere** | ⚪ Minor | A timing job that skips ("the re-run heard different words (63% the same, 90% needed)…") is marked `done` with the reason in `last_error`. Background work lists errors only for failed jobs, so the reason is visible only in the database. The end toast gives the count and a general reason. |
| A memo's header and its player give different lengths | ⚪ Minor, older | "Building a physical alarm system…": the header says 1:29 (`duration_ms` 88,640) and the player 1:31 (the file). |

## v0.31.32 — The phone's last `elevation` glows (mobile)

| Bug | Phase | Status | Notes |
|---|---|---|---|
| **Six more views glowed with `elevation`, not `boxShadow`** | v0.30.10 (left open there) | ✅ Fixed in code (v0.31.32); phone check pending (`mobile_test.md` § v0.31.32) | The search field's focus glow, the Timeline node, pairing's scan frame and waiting disc, the segmented control's indicator, the tab bar's indicator and a floating `Surface`. All now `boxShadow` (`glow()` / the new `castShadow()` in `lib/color.ts`), the way Send was fixed in v0.30.10; the iOS `shadow*` props are gone with `elevation`. Blur is twice the old `shadowRadius`, alpha is the old `shadowOpacity`. **Android's elevation drew at its own faint alphas, so these will look stronger than before**: tune the alphas on the device. |
| **The rule was only written down** | v0.30.10 | ✅ Fixed (v0.31.32) | `scripts/lib/mobile-no-elevation.test.ts` fails on any `elevation:` or `shadow*:` style key in `apps/mobile/src`. A variant prop (`<Surface elevation="floating">`) is not a style key and passes. A real exception takes `// elevation-ok: <why>`; there are none. |
| **The glows on a phone** | v0.31.32 | ✅ Checked on a test APK 2026-10-12 (5 of 9 boxes) | The search field's focus glow, Timeline nodes, the segmented indicator (Browse, Settings → Theme, Search), the tab bar's chip, Send and the sync dot all glow round in dark and light, no square at any corner when zoomed. Not seen: pairing's scan frame, its waiting disc and the floating `Surface` (only on the pairing screen; it needs a Disconnect and a new QR scan), and the recording strip. The strengths look right; none needed lowering. 2026-10-13: the pairing scan frame passes in dark and light; the waiting disc and the floating card pass in light. Still not seen: the disc in dark (approved before a screenshot), the card's dark shadow (can't be seen against the black screen) and the recording strip in dark (needs a recording). |

## 2026-10-12 pre-release run for 0.16.0 (test desktop and test APK from main `a25ba52`)

`user_test.md` and `mobile_test.md` § "Run log, 2026-10-12". Phase findings are under v0.31.29 (the 2026-10-08 table), v0.31.31 and v0.31.32.

| Issue | Status | Detail |
|---|---|---|
| **The test desktop exited on its own** | 🔍 Open, cause unknown | The TesseractTest `desktop.exe` (started 21:13 after a deliberate restart, PID 35800) was gone when next used at 22:17. Its last confirmed activity was a phone sync at 21:34:15, and the phone's next attempt (22:16) found nothing listening. No Windows Application-log event names `desktop.exe` in that hour, and the exe was unchanged. Its window had been brought to the front for the QR scan and had `closeToTray` off, so a close by hand (the window's X quits) would explain it; so would a crash that leaves no event. Another agent was working in the same checkout at the time but runs no installer, and the real app (PID 13700) was untouched. Restarted from the same exe; it ran to the end of the run. If it happens again, look at the WebView2 crash folder and the app's stderr. |
| **The 28:30 memo never gets timings** | ⚪ Expected, follow-up for the user | 2026-10-12 (late), v0.31.33 build: its automatic timing job and a run's job both skipped it, "the re-run heard different words (63% the same, 90% needed)". The transcript is fine (byte-identical to the pre-v0.31.31 text); only the timing pass (timestamps on) hears it differently. A long desktop memo keeps no tappable lines unless the threshold or the alignment changes (a decision). |
| **A `segment_memo` job stays `pending` while Whisper runs** | ⚪ Minor, observation | Polled every 50 ms through a 24 s timing job: `pending` → `done`, never `running`. So Background work can't show it as in progress, and `idx_sync_jobs_dedup` (pending only) treats the in-flight job as waiting. Not checked in the code whether this is by design. |
| **Tapping the title while its full-title box is open also starts editing** | ⚪ Minor (v0.31.34) | The box hides, as `mobile_test.md` § v0.31.34 says, but the same tap opens the title field and the keyboard. |
| **An empty new note is kept** | ⚪ Minor, likely older | Notes → New → Back left a note with no title or body: "New note" in Notes, "(empty)" in Stream, a row on the desktop. The editor itself says "Untitled". Not checked on an older build. |
| **The phone's mold step failed on a 2:44 memo of TV audio** | ⚪ Minor | `mold …: failed after 239055 ms: No JSON object found in mold output`, after a phone transcription of 459 s (2.8× the memo's length). The desktop titled it ("The Blade's dangerous power…"). |
| **The phone gate can't stop a recording** | 🟡 Method | While the test app records, its own notification updates every second, so the gate ("no notification in the last ~12 s") refuses every input, Finish included. A 2:44 recording of a TV in the room resulted (stopped after a manual check of the foreground and the other apps' notification times). The gate should ignore the test app's own notification; the run's permission check refused changing the gate, so the user has to decide it. Also: a chained script must stop when a dump fails (a playing memo stops `uiautomator`), or later taps land on the wrong screen. 2026-10-13: the 2:44 memo was deleted with the user's yes (desktop trash, then Delete now; the phone dropped it on the next sync; `mobile_test.md` § "Run log, 2026-10-13"). Agent runs now never start a recording. |
| **The phone's status bar icons are white in light mode** | 🔍 Open (seen 2026-10-12, not a phase of this run) | With the phone switched to light (`cmd uimode night no`), the clock and status icons over the test app stayed white on the app's light background, nearly invisible, and stayed so after a cold start of the app in light mode. Not checked on the real app or on an earlier build, and not checked whether a phone switched to light from its own settings does the same. Seen again 2026-12-01 with only the test app's own theme set to Light (History screens, `tmp/device-run/theme-light-all-20261201e.png`): nothing in the app sets the status bar style, so Android picks the icon colour from the phone's own mode. |

### v0.31.31 → v0.31.33: timestamps on the desktop's transcript request degraded it (fixed)

Found 2026-10-12 on the test desktop. v0.31.31 asked whisper-server for `verbose_json` with
`no_timestamps=false` on every desktop transcription, to store the segments with the words. On
the 28:30 memo the transcript grew from 10,460 to 14,938 characters, the extra being junk quoted
fragments, and the timing run then skipped that memo at 63% of words in common. The quality
`whisper_args` documents (`-mc 0`) was measured with timestamps off, and nothing measured the
change before it shipped in a build. Fixed in v0.31.33 (ADR-0054 amended 2026-10-12): the
transcript request is the pre-v0.31.31 one again, pinned by a test, and timings come from a
`segment_memo` job queued after each successful desktop transcript. Lesson: a request option that
"only adds metadata" to a model call can change the model's output; measure it on the memo the
flags were measured on.

Still open: whether the second pass on long memos ever reaches 90%. 2026-10-12 (late): it doesn't
on the 28:30 memo (63%, twice, after a clean timestamps-off transcript), so long desktop memos
keep no timings. Not a transcript regression; a possible follow-up
is a looser threshold or chunked alignment, which would need the user's decision.

### whisper.rn dropped text after a stray byte (fixed in the patch, 2026-12-05)

Found in the one-tap AI setup phone lab. IIT Madras's Hindi fine-tune of Whisper small
(`wrn:whisper-hindi-small-q5_1`) came back empty on every short Hindi clip. whisper.cpp had
decoded the words; its first token was a lone UTF-8 continuation byte, and Hermes'
`jsi::String::createFromUtf8` (LLVM `ConvertUTF8toUTF16`, errors ignored) keeps only what it
converted before the first ill-formed byte. A stock model hit it too: whisper small's 41 s Hindi
clip lost its last word. Fixed in `patches/whisper.rn@0.7.4.patch` (`readSegments` repairs each
segment; reviewed by GPT-6.2 Astra, native tests in the uncommitted scratch folder `tmp/whisperrn-utf8/harness/`); checked on
the phone with the lab: IIT Madras's Hindi clips are no longer empty, and whisper small's
transcripts are byte-identical except that word coming back. Not yet seen on a real memo. Lesson:
a native string handed to JS must be valid UTF-8, or Hermes truncates it without an error.

## v0.34 — The note editor behaves like Obsidian (desktop)

| Issue | Status | Detail |
|---|---|---|
| **An upper-case lettered or Roman list draws lower-case markers** | ⚪ Minor, open | Found by the v0.34 review (2026-11-17). A markdown note imported with `A.` or `I.` markers keeps `type="A"` / `type="I"` on its list, but `editor.css`'s `ol[type="a"]` and `ol[type="i"]` rules match it too: Chromium compares `type` without case. The CSS `s` flag that would make the match case-sensitive is ignored by Chromium (tried; the rules were dropped and every lettered list fell back to numbers). A fix would put the case in a separate attribute when the list is drawn (an `orderedList` `renderHTML` override in all three editor setups). The stored list is unchanged, so the right markers come back in markdown. |
| **`c.`, `d.`, `i.`, `l.`, `m.`, `v.`, `x.` don't start a lettered list** | ⚪ By design | The markdown codec reads a list starting with one of those letters as Roman numerals, so a lettered list started there came back renumbered after a save and reload, and its next save corrupted the markers (v0.34 review, 2026-11-17). `a. ` and the other letters still start one; continuing a list with Enter is unaffected. |

## v0.36 — The desktop hears phone edits (desktop)

| Issue | Status | Detail |
|---|---|---|
| **Search results don't refresh after a phone edit** | ✅ Fixed (round 5) | Search keeps its results in its own state. Since round 5 `objects-changed` reaches it (`onObjectsChanged`): each shown result the phone changed is re-read in place (order, picks and board positions kept) and one moved to the Trash drops out. The ranking isn't re-run; run the search again for that. |
| **An open Canvas text card doesn't follow a phone edit** | ⚪ Minor, open (data loss fixed in review round 1) | The independent review (P3-3) found this was worse than a display glitch: the focused card autosaved its mount-time text plus the typing over the phone's, silently. Since fix round 1 the card's saves carry a base like the Notes editor's (`update_object(…, base)`), so Rust refuses that write; the phone's text goes into History, the card closes showing it, and a toast holds the card's typing behind **Keep mine** until it is closed. Since fix round 2 (ADR-0055 Amendment 4) the card's typing is recorded as a draft version ("Unsaved typing") **before** the toast shows, so closing or swiping the toast loses nothing, and the card closes at once (no second toast); since round 3, if History can't take it, it goes to the clipboard and the toast can't be closed. A markdown note isn't edited inline any more (round 3). Still open: the card doesn't reload *while* you type in it (no strip). |
| **A phone edit during a restore's final desktop save can be overwritten** | ✅ Fixed (review round 1) | The restore's final save carries the editor's base, so a phone push that landed first makes Rust refuse it (`note-changed-elsewhere`): the restore stops ("Couldn't restore this version… Your text is unchanged"), the draft stays in the editor, and the strip offers the phone's text, already checkpointed. Playwright `v0_36 a phone edit arriving mid-restore…`. |
| **A desktop autosave could still save older text in the gap before the refetch** | ✅ Fixed (review round 1, P2-1) | Until the Notes list refetch landed, a pending 600 ms autosave saved the editor's older text over the phone's. Note saves now name their base (SHA-256 of the stored body they were typed on); Rust refuses one when the phone (`content_source = 'phone'`) has changed the body since, and the editor turns the refusal into the strip. A refused save from an editor that is already gone (leaving the note) checkpoints the phone's text and saves the typing over it (round 3, ADR-0055 Amendment 5a; round 2 kept it as a Desktop version instead). Desktop-to-desktop overwrites (another editor, a Canvas card) were not refused until fix round 16, which made the check a full compare-and-swap. |
| **Leaving after a refused autosave lost the typing** | ✅ Fixed (re-check rounds 2–4) | Once an autosave had been refused, the held save was spent, so leaving the note saved nothing. Leaving with the strip up and typing unsaved now makes one synchronous call (`keep_desktop_typing`): the phone's text becomes a Phone version and the typing is saved over it (ADR-0055 Amendment 5a); unsaved typing with no held save is saved on leaving (re-check 2 R2); a refused save that settles after leaving can't overwrite the newer typing (R3). If Rust can't take it, it goes to the clipboard with a toast that stays. The 2026-11-19 device run found the reopened note still showed the phone's text (the caches weren't updated after that call): round 4 seeds them with the typing at once and with Rust's row when it answers. Closing the window or quitting: see the next row. |
| **A title or pin change raised "Changed on your phone"** | ✅ Fixed (re-check round 2, N2) | A PATCH stamps a new `modifiedAt`, so the round-1 echo rule saw a new row with the same body. A body equal to the editor's base is now no news. |
| **`crypto.subtle` in the installed app** | ✅ Moot (round 3) | The base hash is now always the plain synchronous SHA-256 (re-check 2 R1: an async digest delayed a save flushed on unload), so it needs no secure context. |
| **Typing just before ✕ (or tray Quit) was lost** | ✅ Fixed (fix round 4), predates v0.36 | Device run 2026-11-19: a word typed 11 ms or 300 ms before ✕ (close-to-tray off) was gone after relaunch; 1.5 s was kept (the 600 ms autosave had run). With the strip up, the typing was lost and the phone's text kept. The close let the window go at once and the editor's last save rode `beforeunload`, its IPC racing the process exit; tray Quit (`app.exit(0)`) warned the page not at all. The same close code is at `4c55085`, so it predates v0.36 (read from the code; no pre-v0.36 build was run). Now Rust holds every close, the editors save (or keep the typing over the phone's change) and the close finishes on their answer or after 2.5 s (`close.rs`, `lib/closeFlush.ts`). The Drawing editor doesn't join in. |
| **"Database is locked" on a card save during the device run** | ⚪ Seen once, cause not established | The desktop's connection already waited 5 s for another process's lock (rusqlite's default; now explicit and tested), and in WAL a reader doesn't block the writer, so this is unexplained. Seen only while a test script read the Vault every 3 s from another process (read-only bun:sqlite); the reader's WAL/-shm handling is the likely trigger, a test-tool artefact. The card's typing still reached History. No change to the journal mode (WAL; backups use the backup API). |
| **Round 5: an older queued save, Keep mine, failed keeps and refused reads** | ✅ Fixed (round 5) | From the 2026-11-21 Terra review and re-check: (1) a save queued behind one in flight could land after the typing a leave or close kept and overwrite it — keeping now drops queued saves (`SaveTracker.invalidateQueued`, they skip on their turn) and a close waits for the one already sent; (2) Keep mine adopted whatever was stored after its checkpoint, so a second phone edit landing then was overwritten unseen — it now reads the row first, offers a newer phone text instead of writing, and saves against the text it chose about, so a later phone edit refuses the save and reopens the strip; (3) a failed close-to-tray keep looked like a success and marked the typing saved — the keep now reports failure, the strip and the unsaved typing stay, only the kept snapshot is marked saved, and a failed keep is kept as a draft version, then the clipboard; (4) a save refused after the editor had gone lost the typing if the stored row couldn't be read — the unmounted branch now keeps the captured text before any read; (5) a phone row ignored while a restore ran stayed ignored if the restore failed before unmounting the editor — the restore's busy state is observable and the editor looks again when it ends. Desktop-to-desktop overwrites were still not refused in Rust (two editors of one note) until fix round 16 (full compare-and-swap). |
| **Closing: Quit could become Hide, typing during the hold, double ✕, startup, tray Open** | ✅ Fixed (round 5) | From the round-4 review: a ✕ (Hide) after a slow tray Quit replaced it, so the app hid — a second close now joins the waiting one and the stronger mode wins (Quit > Close > Hide); editors are read-only while a close is held (typing then was lost) and editable again after a hide; a second close runs the flushers once; until `App.tsx` listens, a close goes at once instead of waiting 2.5 s (`close_listener_ready`); tray Open or a second launch during a pending hide cancels it. |
| **Hiding to the tray with the strip up** | ✅ Decided (ADR-0055 Amendment 6, round 5) | The typing is kept as the note (the phone's text checkpointed first, as on leaving); when the window is shown again a toast "Your typing was kept over the phone's change" stays until closed and offers **Use phone's version instead**, which restores the phone's text from History (the restore keeps the typing as a version). |
| **Round 6: the hide toast, close locks, Search refresh, the coalescer** | ✅ Fixed (round 6) | From the 2026-11-21 Terra review of round 5: **Use phone's version instead** restored directly while the editor could still save older typing over it — it now goes through the History panel's editor-aware restore (save first or refuse, nothing in flight lands after, remount), and its message mentions History only when the replaced text was kept; tray Open during a hide's save could swallow the toast — an entry recorded while the window is visible is shown at once; a hung or failed flush (or a failed restart) left editors read-only — `closeFlush` owns the lock and always releases it (overlapping runs, such as the updater's flush beside a ✕, unlock only when the last one ends); a phone Sync's broad event was lost when coalesced with identified ones — a broad flag survives; Search dropped results on any read error — it now drops only confirmed missing or trashed ones and reports a failed refresh; the toast could name an older phone body — `keep_desktop_typing` returns the exact version it recorded. |
| **Round 7: one restore engine, owned editor locks, blank phone bodies, Search ordering** | ✅ Fixed (round 7) | From the 2026-11-21 Terra review of round 6 and the user's decision ("one restore engine, two buttons"): **Use phone's version instead** restored directly when the note wasn't the one open in Notes, so a Canvas card's typing or a save sent as the note was left could land after it, and the note could be opened mid-restore on the old text — the History panel and the toast now share one engine (`lib/noteRestore.ts`) that sets restore-busy, locks and saves every open editor of the note (Notes editor and cards, `lib/noteEditors.ts`), takes them away, waits for every tracked body write (`lib/noteWrites.ts`), restores, seeds the caches, then remounts; a close's unlock could make an editor editable while a restore still waited for its save — editor locks now have owners (`lib/editorLock.ts`); a failed restart during a hide's flush lost its release — remembered and applied when the last run ends; a phone that cleared the note got no hide toast — `keep_desktop_typing` records the blank body as its own version; the toast was lost when the note was left before the keep returned — recorded on success regardless; Search refreshes could apply out of order or to a newer search — per-object refresh numbers and the search generation; any error containing "not found" dropped a result — only Rust's exact `"not found"` does. |
| **Round 8: a hung restore, the History claim** | ✅ Fixed (round 8) | From the 2026-11-21 Terra review of round 7: a save, write, read or restore command that never answered left the busy layer, navigation block and editor lock up for good — every wait of the restore engine is now bounded: a save still running aborts the restore before it is issued (nothing old written over that save; the note, if already closed, stays closed until the save lands, then reopens on it); a restore command that doesn't answer is checked by re-reading the row, and otherwise the app is released while that note waits for the late answer; `settleNoteWrites` rejects instead of returning silently; the markdown link drain no longer holds the restore. The success message's "your typing is in History" now comes from `restore_note_version`'s own answer (`replacedVersionId`), not a read taken before. |
| **Round 9: what a timed-out restore did is asked, not guessed** | ✅ Fixed (round 9) | From the 2026-11-21 Terra review of round 8: a timed-out restore was "confirmed" by a re-read showing the version's text — which the note could already hold before the command ran, so the user could type and the late command then wrote the old text over it; and a lost answer (restore or tracked save) held the note closed for the session. Every restore and tracked content write now carries an op id; Rust records running/done/failed (`note_ops.rs`), `cancel_note_op` stops one that hasn't started (a command arriving later with that id writes nothing), and `note_op_status` reports. The engine releases only on an authoritative state: cancelled or failed (nothing written), done (answer adopted); running or no answer keeps only that note held while it asks again. A restart empties the registry and ends every command in flight. |
| **Round 10: failing or slow saves during a restore; op registry narrowed** | ✅ Fixed (round 10) | From the in-scope parts of the 2026-11-21 Terra review of round 9: a left Notes editor's or closed Canvas card's save that failed (disk error) dropped its typing, and a restore could go ahead over it — the typing is now kept as unsaved typing in History (else the clipboard), and a Rust write of the note that fails while a restore waits refuses the restore; a note whose save outlived the restore's wait reopened from the caches, which a card's save never updates — it is re-read once the save answers. The op registry is now used by restores only (saves always answer, plan § Failure model): `opId` removed from `update_object`/`keep_desktop_typing`, `note_op_status` removed; entries asked about don't expire, and at most 1024 are kept. |
| **Round 11: quitting over a slow or failing save; typing during Load phone's version** | ✅ Fixed (round 11) | From the 2026-11-22 Terra review of round 10: a close or quit gave saves ~1.8 s (Rust forced it at 2.5 s) and ignored a failed save, so a slow or failing disk could lose the last typing on exit — now a close/quit/updater restart waits for every Notes editor and Canvas card save (and for left notes' saves and drafts), shows "Saving your notes before quitting…", and on a failure or after ~10 s asks Try again / Copy text and quit / Don't quit (the user's decision of 2026-11-22); Rust no longer forces an acknowledged close. Typing while "Load phone's version" waited on a slow checkpoint was replaced and marked clean unseen — the editor is read-only from the confirmation until the phone's text is in. The op registry's cap could drop a restore result the engine was still asking for, or a cancel fence — it no longer drops either. |
| **Round 12: quit races and text held outside editors** | ✅ Fixed (round 12) | From the 2026-11-22 Terra review of round 11: Copy text and quit missed a Canvas card's save still running, and a left note whose save, draft and clipboard all failed let the quit report success — every save now holds its text (`lib/unsaved.ts`) until it is safe, and a quit asks while anything is held; a hide's completion could carry out a close just upgraded to Quit — `finish_close` now names the mode; the updater's restart and a window quit could each strand the other's question — one coordinator, one question, every request answered; ✕-to-quit used a second exit path (window destroy) — now `app.exit(0)`; restores that answered normally were never cap-evictable — acknowledged now. |
| **Round 13: closes run one at a time; rescued texts kept together** | ✅ Fixed (round 13) | From the 2026-11-22 Terra review of round 12 and the user's decision ("closes run one at a time"): joining and upgrading overlapping closes left gaps — a ✕ upgraded to Quit could leave Rust waiting forever, a hide's fallback could carry out an upgraded quit, a late updater join missed its restart. Rust now runs one close at a time and queues the rest (`close::CloseQueue`); each starts fresh with its own seq after the previous one has ended, and is moot once the app exits; every answer is keyed by seq and a stale one is ignored. Two clipboard rescues overwrote each other — a clipboard-only text now stays held and every clipboard write carries every such text, labelled per note. A refused Canvas card save could rescue an older text than the card held — its hold takes the newest text. Try again could freeze the question during a slow History write — retries run beside the bounded wait. The updater installed (and, on Windows, exited) before any editor saved — it now downloads, queues the restart, and installs only after the saves. |
| **Round 14: overlapping clipboard rescues, the Windows update's model servers, a late hide** | ✅ Fixed (round 14) | From the 2026-11-22 Terra review of round 13: two rescue clipboard writes could finish out of order, leaving an older, smaller text over the combined one (even over the quit's copy) — every rescue write now goes through one coordinator, one at a time, each computing its text when it runs, and nothing after the quit's copy can shrink it. On Windows the updater's `install()` exits inside the plugin, skipping `RunEvent::Exit`, so a loaded model server outlived the update — `prepare_update_install` stops them first. A hide decided just before tray Open could still hide the window after it was shown — the hide is now checked against a show count on the main thread. Real Windows install and the show/hide interleaving on a desktop are not yet checked. |
| **Round 15: a failed older card save over a newer one; the card toast's clipboard claim** | ✅ Fixed (round 15) | From the 2026-11-22 Terra review of round 14: a Canvas card save that failed after a newer one was queued re-armed its older text; the newer save landed, and the next blur or unmount sent the older text on the newer base, overwriting it. A failed save is now re-armed only when nothing newer was queued or typed. The Notes editor was checked: its re-arm re-reads the live editor, so it has no stale snapshot. The card's conflict toast said "on the clipboard" even when the clipboard failed; it now says where the typing is and, when nowhere, offers Copy typing. |
| **Round 16: a card refused after closing, two restores of one note, a hidden quit prompt, desktop-to-desktop overwrites** | ✅ Fixed (round 16) | From the 2026-11-22 full-pass reviews (A2, B, C). (B) A Canvas card refused after it had closed kept only the refused snapshot, and its queued newer text was dropped — the card now keeps its newest queued snapshot apart from the editor and the refusal keeps that. (B) A second restore of a note (the Amendment 6 toast) could start while a timed-out History restore still held it, and the first one's end reopened the note under the second — a held note now refuses a restore ("a restore of this note is still running"), and holds are counted. (C) Tray Quit while the window was hidden waited, and asked, inside the hidden window — a quit still saving after ~1 s, or asking, now brings the window back and focuses it (`reveal_for_close`, fenced like tray Open). (A2) A Canvas card's stale queued save could replace typing a Notes editor had just kept over a phone edit, with no copy — `update_object`'s base check is now a full compare-and-swap whoever wrote the body, so two desktop editors of one note can no longer overwrite each other; the refused editor shows its strip, or the card keeps its typing in History. The strip still says "Changed on your phone" when the other writer was a desktop editor (wording only; History labels the version Desktop). |
| **Round 17: a Notes save refused after leaving kept older text** | ✅ Fixed (round 17) | From the 2026-11-22 Terra re-check of round 16 (a ripple of the full compare-and-swap): a Notes save A in flight, B queued behind it, another writer changed the body, the user left the note, and A was refused — the keep used A's text and B's own refusal was dropped, so B was lost. The editor now keeps its newest snapshot apart from the editor; the refusal drops the queued saves and keeps that one. Both editors were swept for any other refusal or keep that used an older snapshot than the newest one held; none found. |
| **Round 18: a timed-out hide's keep resumed late over newer text** | ✅ Fixed (round 18) | From the 2026-11-22 Terra re-check of round 17: a hide whose close keep waited for a slow save outlived the hide's budget; the user reopened the window, left the note (that leave kept B), reopened it and saved C; when the slow save answered, the old close keep resumed and sent B with `keep_desktop_typing` over C (C stayed only in History). The close keep now owns a token and rechecks after its wait — owner, mounted, no keep done meanwhile — else writes nothing; the whole keep is a tracked write. The other async writers (Keep mine, Load phone's version, card saves) go through the compare-and-swap, so a stale one is refused; the other keeps send synchronously. |
| **Round 19: typing after a running keep was skipped** | ✅ Fixed (round 19) | From the 2026-11-22 Terra re-check of round 18: "typing kept" was one yes/no flag per Notes editor. With a hide's keep of A still running (a slow write past the hide's budget), the user came back, typed B and left or quit: both saw the flag and skipped, and quit's Copy text found nothing — B was lost. The flag is now revision coverage: a keep covers the text it sent and nothing typed after; anything newer is kept again (after the running keep — keeps of one note are chained so the newer lands last), reported to quit, and rescued as unsaved typing if every keep fails. The Canvas card has no equivalent flag (`refused` closes the card; its newest text goes with the refusal, round 16). |
| **Round 20: a queued keep could replace a newer save from a reopened editor** | ✅ Fixed (round 20) | From the 2026-11-22 Terra re-check of round 19: a keep chained behind a slow earlier keep could land after the note was reopened and C saved, and `keep_desktop_typing` overwrote C unconditionally (C only in History); the earlier keep's late answer also seeded older text into the caches. Now (1) the keep is a compare-and-swap: it names the bodies it may replace and is refused otherwise, the typing becoming a draft ("Unsaved typing"); (2) a note whose left editor or closed card still has writes in flight stays closed ("Still saving this note…") until they settle; (3) only the newest write's answer seeds the caches. Behaviour changes, intended: a second phone edit before a keep now wins (the typing goes to History, no "kept" toast); a keep after an unmounted refusal whose read fails becomes a draft instead of a blind overwrite; reopening a note right after leaving it with a slow disk shows "Still saving this note…" until the writes land. |
| **Round 21: an unseen phone body authorised after a refusal; cache and hold edges; blank drafts** | ✅ Fixed (round 21) | From the 2026-11-22 Terra re-check of round 20: the keep after a save refused with the editor gone read the current body and authorised it — overwriting a phone edit the user never saw (against ADR-0055 Amendment 7). It now authorises only bodies the editor showed, so such typing goes to History and the phone's text stays. Also: a write hold could release after 50 waves of writes (now waits for all); a closed card's saved row wasn't seeded before its hold released (now seeded, numbered); a refused keep's late re-read and title/pin answers could seed an older body (now guarded); refused typing that cleared the note wasn't recorded though the app said it was in History (blank drafts are recorded now). |
| **Round 22: a card's Keep mine authorised an unseen body; cache seeding edges** | ✅ Fixed (round 22) | From the 2026-11-22 Terra re-check of round 21: the card's Keep mine read the current body and saved over it, even a phone edit the card never showed (against Amendment 7). It is now bound to the body read when the save was refused; if the note changed since, nothing is written and the toast asks again about the newer body. Also: a title/pin answer could create a partial object cache entry (now merges into existing entries only); a newer failed write stopped an older successful answer from seeding (failed writes no longer count). |
| **Phone writes still overwrite by timestamp, not by base (v0.37)** | ⚪ Open — planned as v0.37 | The phone's upsert and PATCH send the whole note and a timestamp, not the body they were based on; a phone edit with a later timestamp replaces a desktop body the phone never saw (History usually, not always, has a copy). v0.36 makes only the **desktop's** body writers conditional (based saves, conditional keeps); it does not claim every body writer is. The fix — the phone sends its base and asks before overwriting — is the user-decided v0.37 (`docs/plans/v0.37-phone-asks-before-overwriting.md`). Found again by the round-20 re-check (P2-2). |
| **Exits that don't save open editors first** | ⚪ Open | The updater's restart now runs the editors' flush first (round 5; before round 13 it only did so after `downloadAndInstall`, which on Windows ends the process itself, so the flush never ran there). Not covered: Windows log-off/shutdown (no window close reaches `close::request`) and macOS Cmd+Q / Dock Quit on the `.dmg` build. In those, the last ~600 ms of typing can be lost, as before v0.36. **✅ macOS fixed 2026-12-25** (`macos.rs` answers `applicationShouldTerminate:`): typing and then quitting at once kept every character by ⌘Q, by the Dock's quit event and from the menu bar. Log-out and shutdown on a Mac take the same path but were not tried. **Windows log-off/shutdown is still open.** |
| **The Drawing editor's last strokes on close** | ⚪ Open — planned in v0.39 (Part 4) → ✅ Fixed in v0.39 (built 2026-12-08, not merged; device checks pending) | The Drawing editor registers no close flusher (`registerCloseFlush`), so its last 600 ms of strokes can be lost on ✕ or Quit, as before v0.36. |
| **Drafts duplicated the phone's text in History** | ✅ Fixed (round 3, ADR-0055 Amendment 5b) | A draft was the newest version, so the next checkpoint re-recorded the phone's text and the draft restarted the 5-minute window. Drafts are now marked (`object_versions.is_draft`) and skipped by both, and History labels them "Unsaved typing". |
| **The editor's echo rule and timestamp order** | ✅ Fixed (review round 1, P1-1/P1-2) | The first build ignored any body the editor had ever seen (a phone restore back to it was missed) and dropped rows with a smaller `modifiedAt` (a skewed phone's edits were missed). Now only saves in flight, rows the editor took as its basis (body *and* `modifiedAt`), or the editor's own current text are ignored, and no timestamps are compared across writers; `seedObject` cancels refetches already in flight instead. |
| **Out of scope by decision: lost WebView↔Rust messages, WebView reload mid-restore** | ⚪ Accepted (the user, 2026-11-21) | Round-9 review findings P2-1..P2-4 (`tmp/v0.36-review-r9.md`), as reviewed, need one of these: a reply or request lost between the window and Rust in the same process, or the window reloading while a restore or save is still running in Rust. Then a note can stay closed until restart (a save whose answer never comes holds it), or (reload case) a delayed restore can replace an edit made after the reload. Not guarded against; see the v0.36 plan § Failure model. Their in-scope variants — a save that fails, or answers slowly, during a restore — are fixed in round 10 (row below). |
| **Conflict choices are made without seeing the phone's text** | ⚪ Accepted for v0.36 (the user, 2026-11-22) | Round-22 review (`tmp/v0.36-review-r22.md` P2-1..P2-3, P3-1). The "Changed on your phone" strip and the Canvas card's toast don't show the phone's words, so **Keep mine** / **Load phone's version** / the card's Keep mine act on text the user hasn't read; a History restore or **Use phone's version instead** replaces whatever is stored when it runs, including a phone edit that landed after the click. In every case the replaced text is checkpointed to History first, so nothing is lost. A closed card's successful save can also stay unseeded while a newer save is still pending (P3-1; the next refetch shows it). Later phase: show a preview of the phone's text in the strip/toast and make restore refuse if the note changed after the click. |

## 2026-11-22 — Pairing over local Wi-Fi advertised the WSL address (desktop, fixed in the working tree)

| Issue | Status | Detail |
|---|---|---|
| **The pairing QR's `lanAddr` was the WSL virtual switch** | ✅ Fixed (not yet in a build) | Found when a second Android phone (not on Tailscale) couldn't pair even with "Allow sync over local Wi-Fi" on: scanning showed nothing on either device. `server::detect_lan_addr` took the first private IPv4 in Windows' adapter order, and on this PC that is `vEthernet (WSL (Hyper-V firewall))`, 172.30.128.1, listed before Ethernet (192.168.1.4) and Wi-Fi (192.168.1.2). It now uses the address of the route to the internet (a UDP `connect`, no packet sent), falling back to a ranked pick that skips virtual switches (`pick_lan_addr`, test `v0_36_lan_addr_skips_the_wsl_switch_and_prefers_192_168`). The same address feeds mDNS discovery. Real release 0.16.1 still has the bug: until a build carries the fix, a phone off Tailscale can't pair with this PC. |

## 2026-12-05 — WhatsApp voice notes shared to the phone never reach the desktop

| Issue | Status | Detail |
|---|---|---|
| **Every upload of a shared WhatsApp voice note got a 400** | ✅ Fixed in code (test `v0_36_1_content_type_parameters_never_reach_the_file_name`); desktop check pending | Seen on the real phone: four `.opus` notes shared from WhatsApp, Last error `attachment 01a242a5-…: Error: API error 400` on every sync. WhatsApp labels them `audio/ogg; codecs=opus`. The phone strips the parameters to classify the file (`objectTypeForMime`) but stores and sends the raw type; the desktop's `ext_for_mime` fell through to the subtype, `ogg; codecs=opus` became the file extension, and `attachment_dest`'s path check refused it. `put_attachment` now drops the parameters (`bare_mime`) before the path check and stores the bare type. The phone retries on its own: the next sync after the fixed desktop runs uploads them, no new APK needed. |
| **The phone's Last error hides the desktop's reason** | ⚪ Minor, open | `String(e)` on an `ApiError` prints only `API error 400`; the desktop's JSON body (`invalid attachment id or content type`) was dropped, which turned a one-line diagnosis into a code hunt. |
| **The desktop can't decode Opus** | 🔍 Open, needs a decision | `ai::audio` uses symphonia with `isomp4` + `aac` only, and symphonia 0.5 has no Opus decoder. Once uploaded, a shared WhatsApp note's desktop `transcribe` job will fail: in `both` mode the phone's draft transcript stays (`finish_transcribe_job` releases the hold on failure); in `desktop` mode the note gets no transcript at all. Playback in the desktop app should work (WebView2 plays Ogg Opus), not checked. |

## 2026-12-06 — A drawing's embedding fails for good (desktop, release 0.17.0)

| Issue | Status | Detail |
|---|---|---|
| **Drawings are embedded, indexed and summarised from their scene JSON** | ⚪ Open — planned as v0.39 → ✅ Fixed in v0.39 (built 2026-12-08, not merged; device checks pending) | Settings → Background work on the real desktop: `Text embeddings · Clevani Hero Flow · embedding failed: llama-server /v1/embeddings returned 500 Internal Server Error: … input (2646 tokens) is too large to process. increase the physical batch size (current batch size: 2048)`. `embed_input_for` passes a drawing's `content` (the Excalidraw element array, 17,578 characters here, erased strokes included) through like an image caption. The 4000-character cut assumes ~2 characters per token; coordinates tokenise at ~1.5, so the job fails all 3 attempts and Retry can't help. The other 5 drawings embed, but from coordinates: their search text and AI summaries describe "specific coordinates and styling properties". Plan: `docs/plans/v0.39-drawings-are-read-not-their-coordinates.md`, ADR-0057. |
| **A photo dropped into a drawing is lost on reload** | ⚪ Open — planned in v0.39 (Part 3) → ✅ Fixed in v0.39 (built 2026-12-08, not merged; device checks pending) (the Aetrix photo stays lost) | The Drawing editor saves only Excalidraw's `elements`; the photo data (`files`) is never stored, so the `image` element reopens as an empty placeholder. The real Vault's "Aetrix" has one; that photo can't be recovered. |

## v0.39 — Drawings are read, not their coordinates (desktop)

| Issue | Status | Detail |
|---|---|---|
| **Imported drawing images shift colour in dark mode** | 🔴 Open, waiting for a stable Excalidraw npm release containing the fix | Reproduced with imported PNG and SVG images in TesseractTest on WebView2. Tesseract currently resolves Excalidraw `0.18.1`. Excalidraw merged the rendering fix upstream. Once it ships in a stable `@excalidraw/excalidraw` release, update the dependency and migrate the thumbnail and caption exports if the release uses `exportScene`. On the test desktop, verify that imported images retain their colours across themes and that thumbnails and caption pictures still render. [Upstream issue #10373](https://github.com/excalidraw/excalidraw/issues/10373) · [Merged fix #10578](https://github.com/excalidraw/excalidraw/pull/10578) |
| **A photo can be stored but never placed** | ⚪ Minor, open (fix round 5) | A photo is stored first, then placed (ADR-0057, decision of 2026-12-08). If placing doesn't follow the store — "Quit without saving" or a crash in the seconds between the two, or a placing that throws (it says "Couldn't add photo") — the photo's attachment row and file stay with the drawing with no element pointing at it. It is removed only when the drawing is purged from the Trash. It costs disk only: the fingerprint, picture, reading, search and phone count only referenced photos, and since fix round 5 the editor reads only the photos its scene refers to (live or erased). A cleanup would have to run at startup only, before any editor or left editor's saver exists, deleting photo rows no element of the drawing's stored `content` refers to; never in the periodic purge, where a left editor's unsaved scene can still refer to one (`tmp/v0.39-review-r4.md`). |
| **A photo dropped from Explorer never reached the Drawing editor** | ✅ Fixed in code (fix round 5); test-desktop check pending | `tauri.conf.json` has `dragDropEnabled: true`, which the Canvas import needs, so on Windows an OS file drop arrives only as Tauri's `onDragDropEvent`; the editor listened only for HTML drops (so did Excalidraw's own drop before v0.39). The editor now listens on the WebviewWindow and reads each image through `read_dropped_photo`. Only the browser mock has run it (a faked `tauri://drag-drop` event); `user_test.md` § v0.39 check 7 must be done on the test desktop. |
| **An `.excalidraw` file dropped from Explorer isn't opened** | ⚪ Minor, open | With `dragDropEnabled` on, Excalidraw never sees an OS drop, so a scene or library file dropped from Explorer is named in the "Not added" toast instead. PNGs and SVGs exported with their scene do load. |
| **A drawing image dropped on a drawing replaces its scene** | ⚪ Accepted (Excalidraw's behaviour) → superseded by the user's decision of 2026-12-09 (fix round 6) | As Excalidraw's own load does; Undo brings the old shapes back. Since fix round 5 the old photos stay loaded, so they no longer show as placeholders after Undo. **Fix round 6:** round 5 made this reachable from Explorer, and drawings have no version history, so the user decided (plan § Decisions, 2026-12-09): when the open drawing has live shapes, the editor asks "Replace this drawing?" — Replace / Add as photo (stored first, like any photo) / Cancel. An empty drawing is replaced without asking. Explorer and HTML drops both ask (`sceneDropNeedsAsking`, `sceneDropStep`). |
| **Insights "Merge" failed on two drawings and moved a drawing's photos away** | ✅ Fixed (fix round 6, test `v0_39_merge_objects_leaves_drawing_picture_and_photos_with_the_loser`) | Review r5 F1. `merge_objects` moved every attachment of the loser, so two rendered drawings hit migration 0026's unique indexes (`UNIQUE constraint failed: attachments.object_id`) and could never be merged, and a drawing merged into a note lost its photos (empty placeholders after a restore from the Trash). A drawing's picture and photo rows now stay with the loser, so they come back on restore and go on purge. |

## 2026-12-11 — A re-chosen setting value keeps its old time (desktop, transcription mode and incomplete threshold; open)

Found by the v0.37.1 re-check review (`tmp/review-v0.37.1-recheck.md`, limit 2), present since
v0.31.22. `vault::setting_change_wins` refuses a change whose value equals the stored one, so a
phone that chooses A, then B, then A again offline has its final A acknowledged with the old
time; another phone's delayed older choice of B then wins. Needs two paired phones and a delayed
choice; the result is a visible, correctable setting, no data loss. The Hindi script setting was
moved to the newer-time-is-stored rule in v0.37.1 fix round 1 (`hindi_script_update`); the
transcription mode and `partialAcceptAfter` should follow it.

## 2026-12-13 — Learned spellings: what round 6 left open (v0.37.1; open, by design)

From the round-3 review (`tmp/review-v0.37.1-round3.md`), recorded rather than fixed:

- **A word re-learned with a different spelling still drops an original on an older echo
  (S-2 remainder, and R2-1).** `represents` now accepts, word by word, the Devanagari, the
  spelling with or without the current learned spellings, and the romanizer before round 5's
  loanwords. A word's *earlier* learned spelling is not kept, so a memo shown with "cupon" and
  echoed by a peer that knows nothing of originals, after the word was re-learned as "coupon",
  is read as new words and its original is dropped (its words survive). The same holds for a
  future `ROMANIZER_REVISION` beyond the forms listed. Fix if it matters: keep a
  `previous_latin` per word.
- **A learned spelling is per word, so homographs share it (N-1 remainder).** "पूजा" kept as
  "Pooja" (a name) also spells "पूजा" (worship); a name at the start of a memo is offered in lower
  case ("pooja"), because the opening capital can't be told from the user's. Inherent to a
  word → spelling map; the question shows the spelling before anything is kept.
- **The learning classifier misses some real spelling fixes.** On its cases, 11 of 50 spelling
  fixes are not offered (English loanwords the loanword layer gets wrong in another way, a
  renamed place like Gurgaon, a vowel-length-only fix like laal → lal, a final schwa like fikra
  → fikr). Nothing is learned for them; the user's edit still stands in that memo.

## 2026-12-13 — Learned spellings after round 7 (v0.37.1; updates the entry above)

The review of rounds 4–6 (`tmp/review-v0.37.1-rounds4-6.md`) found two more ways an echo erased
an original and that learning or deleting a spelling still respelled existing memos; round 7
fixed both (pinned spellings per memo; an echo of words the device already has keeps the
original). What stays open:

- **An echo of words neither device still has.** If a memo's words changed on this device
  after the peer last saw them, and the peer then echoes its older words spelled with a
  spelling the memo's original never pinned, the echo is read as new words and the original
  goes (the words survive). Needs an older peer plus a later edit here; the user's kept edit
  and the current transcript are both recognised.
- **Memos transcribed in rounds 3–6** carry no pinned spellings; the one full re-derive after
  this update (`ROMANIZER_REVISION` 4) spells them with none. Test builds only.
- **The Hindi common-word guard costs some recall**: an English loanword that is also common in
  Hindi subtitles and is not trusted, marked or long stays phonetic (dev recall 97.0 → 95.1 %,
  held out 87.5 → 85.9 %); "नर्सरी" now reads "narsari". Growing the trusted list fixes such
  words one by one.
- **Phone timings unmeasured (review N-5):** the learning alignment and the first loanword
  lookup were measured on the desktop's Bun only (the lookup's index about 160 ms once; a
  2,500-word edit changed at both ends about 106 ms); Hermes on a phone is slower and was not
  measured.

## 2026-12-13 — Originals after round 8 (v0.37.1; updates the two entries above)

Round 8 (`tmp/review-v0.37.1-round7.md`) settled the echo question by the user's principle: a
peer never deletes an original; words that don't match it keep it, marked stale
(`transcript_original_stale`). The round-7 open item "an echo of words neither device still has"
no longer loses anything: such an echo marks the original stale and the memo shows the echoed
words. What stays open:

- **A stale mark is sticky.** Once marked, only an original a peer carries or this device's own
  new transcript clears it; the same words coming back later do not. A stale memo shows the words
  it was sent and stops following the Hindi script setting until it is transcribed again. By
  design (no comparison decides that words are "back").
- **Possible false stale on timings.** ~~Lines added to words that had none marked the original
  stale.~~ Fixed in round 9: a timing fill keeps it current and times an untimed original. Still
  stale: other times on lines this device already had (that is how a re-transcription with the
  same words looks).
- **Round-6 and round-7 test builds** still delete their own copy of an original on words they
  don't recognise (their code). A round-8 device keeps its copy and serves it again only once a
  later original arrives. Test builds only; release 0.17.0 knows nothing of originals.
- **The desktop's own Latin-only re-transcription** stores no original (its own new transcript,
  not a peer's): the phone keeps its older original, marked stale.
- **The Hindi common-word guard's rule** (trusted, ॉ/ॅ, or five strong consonants) is still the
  user's call; round 8 kept it and moved the ॉ words whose sound-alike was wrong to the curated
  table (कॉलर, हॉस्टल, स्क्रॉल, डॉन, कॉम, वॉल्ट, फॉक्स, क्लॉस, स्ट्रॉस, वॉन). Other marked words
  in the frequency list (72 still matched through the exception) were read through and left.
- **The phone's stale note** was not seen on a phone (no ADB run this round); the desktop's was
  rendered by the visual suite.

## 2026-12-13 — Originals after round 9 (v0.37.1; updates the entry above)

Round 9 (`tmp/review-v0.37.1-round8.md`) closed the paths the write audit found: a type change, a
peer `PATCH`, a timing fill, an equal-version explicit original, the Incomplete mark beside a
retained original, and a phone's first sync. What stays open:

- **Lines spread by proportion.** ~~An untimed original that takes a peer's lines gets its words
  spread over them in proportion to each line's word count; exact when the counts agree, off by a
  word near a line break when a loanword phrase ("चैट जीपीटी" → "ChatGPT") changes the count.~~
  Fixed in round 10: lines are matched to the words they show (entry below).
- **A note that was a voice memo** keeps the memo's transcript columns on the row, unused. If it
  later arrives as a voice memo again, its words decide (current or stale) as for any push.
  Round 10: the note's own body no longer counts as an echo of the transcript (entry below).
- **A stale mark without an original** (a phone that never had one) is shown and pushed but
  explains an original kept on the desktop only.
- **Mixed versions** (traced from the old source by the reviewer, not run): a round-8 or round-9
  phone pushing a stale original to a round-6/7 desktop build can still lose that desktop's copy
  on new words, and round 7 can restore old timings on matching words. Test builds only. Since
  round 10 a round-10 build refuses every build before it (ADR-0059); this remains only between
  two pre-round-10 test builds.

## 2026-12-14 — Sync protocol gate and originals after round 10 (v0.37.1; updates the entry above)

Round 10 (`tmp/review-v0.37.1-round9.md`, then the review of round 10's first pass) made sync
require the same sync protocol on both sides (ADR-0059) and fixed every finding of both reviews:

| Issue | Status |
|---|---|
| Round-9 review 1: an obsolete push's kept-edit recovery replaced the saved original | ✅ Fixed (needs a words version at least the stored one) |
| Round-9 review 2: a memo returning from a note re-derived the old original over the note's words | ✅ Fixed, both platforms (the note's body is no echo) |
| Round-9 review 3: a timing fill around a loanword phrase lost every time | ✅ Fixed, both platforms (lines matched to the words they show; else untimed) |
| Round-9 review 4: a stale original hid a new Incomplete transcript | ✅ Fixed (only a current original is compared) |
| Round-10 review 1: a late `/health` answer reopened the phone's gate | ✅ Fixed (the answer is bound to its route and send order) |
| Round-10 review 2: a phone hand edit's words and kept edit were two writes | ✅ Fixed (one statement) |
| Round-10 review 3: an unversioned phone edit replaced a newer desktop edit | ✅ Fixed (the desktop's words stay; the phone's become a Note) |
| Round-10 review 4: the desktop showed a paused phone as "sync failed" | ✅ Fixed (paused, amber, the whole sentence) |
| Round-10 review 5: nothing told users to update both apps | ✅ Fixed in `release.yml` (no release has been made with it yet) |

All of the above are proven by automated tests only. What stays open:

- **Every released pair pauses.** A 0.17.0 (or older) phone or desktop paired with a round-10
  build stops syncing until both are updated. Nothing is lost on either side, but an older phone
  can only say "API error 426"; the desktop's Settings → Phone sync and Inbox pill are where the
  explanation is. The release page now says to update both; no release carrying it exists yet.
- **An edit that waited across the update becomes a Note when it competes.** A hand edit made on a
  0.17.0 (or older) phone and not yet pushed goes out with no words version after the update. If
  the desktop holds a different hand edit of the same memo, the memo keeps the desktop's words and
  the phone's words arrive as a Note titled "Phone edit not applied: <memo title>". The user
  approved preventing the loss; a Note is this round's reversible choice (the user copies the words
  back and deletes it) and can be revisited. The case where the phone's edit really was newer
  therefore needs a manual step. A Note the user deletes is not made again for the same words.
- **Not checked on a device.** The gate is tested through real HTTP requests against the
  production gate function, the phone's pure rules and source scans; no released build, test APK
  or TesseractTest desktop has been run against it, and neither app's paused UI has been rendered
  (`mobile_test.md` / `user_test.md` § v0.37.1 round 10).
- **Same protocol number, different commits.** Test builds on protocol 1 built from different
  commits are not told apart; the number protects released pairs only if every data-affecting wire
  change raises it.
- **Older-peer compatibility code stays** (ADR-0059 decision 7) until the gate is proven on
  devices; it is now reachable only between builds on the same protocol, plus the unversioned
  edit above.

## 2026-12-14 — After the recheck of round 10 (v0.37.1 round 11; updates the entry above)

The recheck of round 10 (GPT-6.2 Sol) reproduced eight problems; round 11 fixed each, every one
first reproduced by a test that failed:

| Issue | Status |
|---|---|
| 1: a sync reply erased a hand edit saved while it was applied (and an interrupted run could leave an acknowledged memo unreconciled) | ✅ Fixed (guarded row write; the kept transcript applied and acknowledged in one transaction for the sent revision) |
| 2: a late `/health` answer from the previous Vault reinstalled its route and token after re-pairing | ✅ Fixed (route, probe side effects, settings sends and unpairing bound to the pairing credential) |
| 3: a refused unversioned edit still moved the transcript clock and cleared the view | ✅ Fixed (both kept) |
| 4: a phone edit carrying the same original without lines erased the desktop's new timings | ✅ Fixed, both platforms |
| 5: the kept-edit Note's retry key was its mutable title and body, shared across memos | ✅ Fixed (a receipt, desktop migration 0033) |
| 6: a returning memo's kept edit counted as an echo of the old original | ✅ Fixed, both platforms |
| 7: the desktop's own timing pass could still cut "ChatGPT" across two lines | ✅ Fixed (lines joined wherever an original's lines are shown; romanizer revision 5) |
| 8: the release notice was missing from a hand-published release and said each device names the update | ✅ Fixed (one notice for both paths; says an older phone only shows "API error 426") |

Still open (in addition to the entry above, which stands):

- **Not checked on a device.** All of round 11 is proven by automated tests only
  (`mobile_test.md` / `user_test.md` § v0.37.1 round 11). The re-pairing fix runs the production
  API client with fetch, SecureStore and the native modules replaced, not on a phone.
- **Other local writes than a transcript edit** (a rename, a pin, a note's body) still use a bare
  op-sqlite `execute`, which can run inside a sync's open transaction. The guarded row write keeps
  any of them from being overwritten (its flag is set before the write is checked), but if that
  sync transaction then failed and rolled back, such a write would be rolled back with it. Only
  the transcript edit was moved into its own transaction this round.
- **A Note the user deleted for good is not made again**, by design (the receipt outlives it);
  the refused words are then gone from the desktop unless the phone still shows them.

## 2026-12-14 — After the review of round 11 (v0.37.1 round 12; updates the entries above)

The review of round 11 (GPT-6.2 Sol) reproduced eight more problems; round 12 fixed each, every
one first reproduced by a test that failed:

| Issue | Status |
|---|---|
| 1: a rename, note body, bookmark comment or learned spelling saved during a sync joined the sync's open transaction and was undone when it failed; a pull landing between a note body and its push flag left the desktop's body marked as the phone's edit | ✅ Fixed (every write outside a transaction queues as its own; multi-statement saves commit with their revision). This closes round 11's open item on other local writes |
| 2: a sync run that crossed a re-pair (Start fresh or not) wrote the old Vault's notes and cursor into the new Vault's database, replayed a restart retry under the new credential, and an old pairing-metadata read could write the previous token back | ✅ Fixed (each run's requests and writes bound to its pairing credential and Vault; answers after a re-pair refused; pairing-store changes take turns) |
| 3: a kept-transcript answer re-created a row the phone had removed | ✅ Fixed (needs the row pending at the sent revision) |
| 4: an unversioned repeat of the stored hand edit moved the words' version, so another phone's genuine edit was refused | ✅ Fixed (the version stays, both write paths) |
| 5: a memo returning from a note kept the note's body (the old memo's `transcript_by = 'user'` survived the type change) | ✅ Fixed (transcript kept only memo to memo; a note's body pushed over a memo is taken too; the phone's pull takes the served owner the same way) |
| 6: a write could reach a desktop rolled back to 0.17.0 at the same address and token | ✅ Fixed (a write, and a synced setting's send, re-reads `/health` unless read within 1 s; fails closed) |
| 7: a phrase cut across three or more lines lost timed playback; the same original with `segments: []` erased stored lines | ✅ Fixed, both platforms (romanizer revision 5 hash updated; it had not shipped) |
| 8: `bun run release --local` and releases-master mode A published without the paired-update notice | ✅ Fixed (`writeReleaseNotes`, the printed command and the doc pass `--notes-file`) |

Still open (in addition to the entries above, which stand):

- **Not checked on a device.** All of round 12 is proven by automated tests only
  (`mobile_test.md` / `user_test.md` § v0.37.1 round 12). The write queue and the Vault binding run
  the real phone SQL on an op-sqlite emulator (one bun:sqlite connection with op-sqlite's
  transaction queue), not op-sqlite on Android.
- **Reads during a sync see its uncommitted rows.** Only writes are queued; a screen that reads
  while a sync transaction is open can show a pulled row that a failing sync then rolls back. The
  next read shows the truth; nothing is written from such a read without its own transaction.
- **One second of trust after a protocol check.** A write leans on a `/health` read made within
  `WRITE_COMPAT_FRESH_MS` (1 s). A desktop replaced by a build without the sync protocol inside
  that second would take the write; replacing a desktop takes far longer.
- **An extra `/health` per write burst.** A push of many rows reads `/health` about once a second;
  on a slow link the first sync after "Bring the unsent" takes somewhat longer.


## 2026-12-16 — After the device run's fixes (v0.37.1 round 13)

The device run of 2026-12-16 (`tmp/syncgate/device-checks/REPORT.md`) found five failures; round 13
fixed four and explained the fifth's observation:

| Issue | Status |
|---|---|
| F1: `scripts/api-smoke.ps1` sent no sync-protocol header and stopped at 426 | ✅ Fixed (reads the number and header from `sync-protocol.ts`); not yet run against a desktop |
| F2: a plain Hindi memo with English + Hindi chosen was transcribed as Urdu, in Arabic script, and never romanized | ✅ Fixed (desktop: detection limited to the memo's languages; phone: decoded again in Hindi) |
| F3: English words the recognizer spelled loosely stayed Hindi-looking ("klain", "set ap", "rikwarments", "chaat GPT") | ✅ Fixed for these by the near match and the phrase tables (the AI clean-up half is a separate branch) |
| F4: a bookmark comment was lost on Back while typing | ✅ Fixed ("Save this comment?" before leaving) |
| N1: Apply in Offline transcription started no download | Not a bug: "Transcribed by" was Desktop, which downloads nothing by design. The status now says so and how to start it |
| F5: Hinglish lines not tappable | Not changed; re-check after "Memo timings" has run (the timing pass now uses Hindi for these memos) |

Still open:

- **Not checked on a device.** Round 13 is proven by automated tests only (`mobile_test.md` /
  `user_test.md` § v0.37.1 round 13). The desktop's detection request was checked by hand against
  the test desktop's whisper-server build with the real memo; the full job was not run.
- **The phone pays a second pass.** whisper.rn cannot limit detection to the memo's languages, so a
  memo Whisper hears as Urdu is transcribed twice on the phone. A transcribe.cpp model with no
  language hint (Nemotron, hint mode `none`) cannot be told the language at all: if it ever wrote
  Arabic script, the memo would stay that way.
- **Detection reads the first 30 seconds.** A long memo that opens in English and turns to Hindi is
  decoded in English, as Whisper's own `auto` did.
- **The near match can still reach a rare Hindi word.** It never changes a word in the common-Hindi
  list (12,035 words), and changes no word of the Hindi gold sets. Run over the common list with
  that guard off, it would have changed 15 words, 7 of them Hindi (करें "current", इंसान
  "innocent", अर्जुन "urgent"); a rarer Hindi word that sounds like a common English word can be
  changed the same way. A wrong spelling can be fixed by hand and learned.
- **"क्लेश" reads as "clash".** The phonetic match (layer 4, since round 5) already did this; round
  13 did not change it.
- **Device-run side observations not addressed:** the stale `voice_memo_recording` notification
  (N2) and the desktop summary written from the pre-edit transcript (N4).

## 2026-12-21 — Two general sync gaps found while reviewing the desktop-failure field (v0.37.2; B1 open, B3 fixed)

Found by the independent review of the v0.37.2 desktop-failure addition
(`tmp/review/desktop-failure-REVIEW.md`, B1 and B3). Both predate it and affect more than the new
field. B1 was fixed only for the new field's writes (the general gap stays open, below). B3 was
fixed in general in v0.37.2, at the user's decision (rounds 3 and 4, below).

- **A pull-clock write in a pull's own millisecond can be skipped (B1).** `GET /objects` answers
  with `serverTime` = the wall clock T, read under the database lock
  (`server::handlers::list_objects_page`), and the phone's next pull asks for rows strictly above T.
  `commands::objects::next_watermark` returns `max(now, max watermark + 1)`. A write landing in
  that same millisecond after the lock is released, while every stored watermark is below T, gets
  exactly T, and no later pull sees it until the row changes again. This applies to every
  `next_watermark` writer (`touch_tag_links`, `touch_tag_members`, `fill_missing_duration`,
  `write_desktop_transcript`'s same-words branch, the filing writers) and to every
  `modified_at = now` write. v0.37.2 floors only the desktop-failure field's writes and migration
  0035 at `now + 1` (`next_watermark_after`, tested with a fixed clock). The general fix is to make
  `next_watermark` itself `max(now + 1, max + 1)` (or to record each page's issued `serverTime`
  and allocate above it), and to treat `modified_at = now` writes the same way. **Status:** open.
- **An abandoned pull run can write over a newer run's rows (B3).** The watchdog
  (`watchForStall`, `api/sync.ts`) gives up on a stalled run and lets the next trigger start
  another, but the abandoned run may still finish. Its row writes (`upsertFromServer`, guarded only
  by `needs_push = 0`) carry no run generation. If it resumes after its successor has committed a
  newer value and moved the cursor past it, the older value wins and nothing re-pulls the row.
  This holds for every pulled column, not only `desktop_transcribe_error`. The cursor guard runs
  after the row writes. A general fix guards pull stores against superseded generations inside
  the serialized write, or orders them by a server watermark stored per row. **Status:** ✅ fixed
  in v0.37.2 (review round 3, the user's decision of 2026-12-21). A sync run's pairing binding
  (`bindToPairing`) also checks that the run is still the current one (`isRunCurrent`), inside
  every serialized write after any gate wait, and refuses with `SyncRunSupersededError`. The
  abandoned run then stores no row, acknowledgement or cursor, and its push and upload loops stop
  before the next send. Real-SQLite tests in `scripts/lib/superseded-sync-run.test.ts` cover the
  transcription-failure field and a title, also under op-sqlite's transaction queue (round 4).
  Round 4 (re-review) carries the run through everything else the run starts: its requests and
  uploads are checked at dispatch, after every wait (`request`/`uploadAttachment`'s `owner`); its
  `/health` probes (the cached-route check, a walk it starts, a write's protocol re-read) adopt
  the desktop's settings, name, Vault id and LAN address only while it is current (checked again
  in each setting store's `learn` and in the pairing store's turn); its Last-error writes are
  checked inside their queued transaction (`db/syncStatusSql.ts`); and the push loop ends at the
  first supersession instead of carrying on. Jest tests in `api/client-bound.test.ts`. A request
  already on the wire is not recalled, and the user's own setting changes and History's one-note
  push belong to no run. Round 5 (third review) closes the late answers: a superseded run's 401
  no longer unpairs (rechecked inside the pairing store's turn), its late errors drop no route and
  record no 426, a probe-started setting send stops (no dispatch, no late acknowledgement) once its
  owners are gone while a user's joined send still goes, and a remint a superseded run's walk saw
  converges at the next current check (the route keeps the stored Vault id until then). The
  reviewer's three orderings are committed Jest regressions. Not checked on a device (the
  `mobile_test.md` row uses the test app's page hold).
  Round 6 (fourth review): the setting send's late reply and a user joining a run's send loop are
  tested; a replaced run starts no walk after reading the pairing, and a current caller keeps
  walking afresh past walks of replaced runs; no 426 or conflict is taken from a run replaced while
  the body was read. **Still open (older than this work):** until the next current check adopts a
  remint that only a replaced run's walk saw (about one run interval at most), a 401 that carries
  the reminted `X-Vault-Id` is read as "another Vault answered" (route dropped, no unpair) rather
  than as a revocation — the same as for any phone that has not yet seen a remint (v0.30.2). The
  next current check, or the next walk, adopts the remint and then reads a real revocation as one.

## 2026-12-22 — The microphone stayed on behind Android's crash dialog (v0.37.2; fixed and checked on a phone)

- **What happened.** On the 2026-12-21 device run a resumed recording was ended with
  `adb shell am crash`, 30 s after a first crash. The part kept growing to 304,660 ms: the
  microphone went on for five minutes, until Android's crash dialog timed out.
- **Why.** Android's uncaught-exception handler (`RuntimeInit.KillApplicationHandler`) reports the
  crash with a call that returns only when the crash dialog is gone, and kills the process after
  that. The dialog times out after five minutes and shows only when an app crashes again within
  about two minutes (or with a developer option), which is why the first crash of that run ended
  at once. audio-studio records on its own thread in the same process, and nothing stops it.
  An ordinary uncaught exception takes the same path as `am crash`, so this was never limited to
  the simulated crash.
- **Status:** fixed in v0.37.2 (`RecorderCrashStop.kt`; the rules are in ADR-0058, 2026-12-22, and
  `apps/mobile/CLAUDE.md`). Device run 2026-12-22: the mic closed 97 ms after a crash with the dialog
  up, and was still closed a minute later. Not run: a recents swipe during the dialog and a fatal
  JS error (`mobile_test.md` § v0.37.2, the crash rows).
- **Not covered.** A crash in C++ code never reaches the handler; Android ends the process for it,
  so the microphone should stop with it (not checked). While Android's "isn't responding" dialog
  is up the app is hung, not crashed, and a recording goes on until the user picks Close or the
  app recovers.

## 2026-12-22 — A deleted memo's audio could stay on the phone (v0.37.2; fixed, not yet checked on a phone)

- **What happened.** On the 2026-12-22 device run a memo whose transcription had failed for good
  was permanently deleted on the desktop. The phone removed the memo, but its WAV stayed in
  `files/memos`, also after a relaunch.
- **Why.** The phone keeps two files for a memo: the attachment's, and the WAV kept for
  transcription (`wav_path`), which a finished transcription releases. A tombstone listed only the
  attachments' files, so a memo deleted before its transcription finished left the WAV.
- **Fix.** `applyTombstone` lists both (`DELETED_OBJECT_FILES_SQL`, `db/wavRelease.ts`), never a
  file another memo uses. Pairing with another Vault already removed both.
- **Audio left behind by earlier versions** (the user's decision, 2026-12-22): removed once, at the
  first launch of this version (`db/orphanAudio.ts`). A file goes only when a Deletion Marker
  shows its memo was deleted; one nothing refers to and no marker explains is kept, because it may
  be a recording that never became a memo. Pairing with another Vault clears the markers, so
  audio left from before a switch stays.

## v0.40 (2026-12-23) — Whisper could not load its model from a folder named in another script (fixed 2026-12-24)

- **What happened.** When the AI folder's path has letters outside Windows' own code page, for example a
  Windows user name written in Devanagari on an English Windows, `whisper-server.exe` did not find its
  model. The desktop then transcribed nothing, in any language, and only the job's error said so.
  Found with a copy of the shipped server in a folder of that kind; no user has reported it.
- **Why.** The program reads its arguments in the code page, which turns such letters into "?".
  `llama-server.exe` is fine, and our own `speech-server` was fixed in v0.40 (a manifest that sets UTF-8,
  Windows 10 1903 and later).
- **Fix.** `whisper-server` is started in the model's folder and is given only the file name
  (`LlamaServer::started_in`). Checked with the shipped server and model in a folder named in Devanagari:
  the full path failed, the file name alone transcribed an English clip.
- **A model file whose own name is in another script** still cannot be read. Only a file put there by hand can have
  one; the memo's error now names the file and says to rename it.

## v0.40.4 — PDFs and videos never opened from the desktop app

**Fixed 2026-12-25; not yet seen in the real app.**

- **What happened.** Double-clicking a PDF or a video on the Inbox or a Canvas did nothing, with no message.
- **Why.** `capabilities/default.json` allowed the opener plugin's `open_path` without naming a path, and the plugin then refuses
  every file ("Not allowed to open path", read in the test app). The refusal was never shown.
- **Fix.** `open_attachment(object_id)` in Rust: documents and media only, inside the Vault only. The UI's `open_path` permission is
  gone, and a file that can't open says why in a toast.
- **Left:** a `.mov`, `.mkv` or `.avi` video the phone sent before v0.40.4 is stored as `.quicktime`, `.x-matroska` or `.x-msvideo`,
  which no Windows program opens; the app says it doesn't open this kind of file. New ones get the usual ending.

## macOS port (2026-12-25) — what is known on a Mac

Seen on a MacBook Air (Apple M5, 16 GB, macOS 27.2.1), development build. The checks are in `user_test.md` § "macOS port",
the plan is `docs/plans/macos-port.md`.

| Issue | Status | Detail |
|---|---|---|
| **⌘Q, Dock → Quit and the menu bar's Quit save first** | ✅ Fixed | See § v0.36 "Exits that don't save open editors first". Log-out and shutdown not tried. |
| **Two searches in one millisecond came back in either order** | ✅ Fixed | Search history was sorted by time alone. A fast Mac saves two within a millisecond, so which came first was chance, on Windows too. Now sorted by time and then id; the new test fails without it. |
| **The image model didn't load on a Mac** | ✅ Fixed, seen in the app | On the processor, ONNX Runtime 1.24 failed on the 16-bit SigLIP2 model: one optimisation (`SimplifiedLayerNormFusion`) looks for a part an earlier one renamed. It is off on macOS only (`models_host/mod.rs`, which records cosine 0.99999 against the unoptimised model on 60 pictures). The test needs the downloaded model, so it is `#[ignore]`d and CI doesn't run it. |
| **Tests written for Windows** | ✅ Fixed | One read `close.rs`'s source and expected the Windows form; one with a `D:\` path is now `#[cfg(windows)]`. |
| **`bun test` ran whisper.cpp's own tests** | ✅ Fixed | Its sources were unpacked under `src-tauri/target`, which `bun test apps/desktop/src` also matches. They are in `tmp/whisper-server-macos` now. |
| **No Hindi model on a Mac** | ⚪ By plan | The SraVaani engine is built for Windows only (v0.40). The Mac doesn't offer it, and Whisper writes Hindi memos there. |
| **Dialogs look stuck open while the window is on another Space** | ⚪ Not a bug | WebKit pauses the closing animation while the window isn't visible. Bring it to the front before judging. |
| **A new note doesn't take the cursor** | 🟡 Open, both systems | Seen on the Mac, but the code is shared and Windows does the same. |
| **Nothing for a Mac to update to** | 🔴 Open | v0.17.0's `latest.json` has no Mac entry, and a release published from Windows can't make one. Mac files come only from CI. "Check for updates" now says "The latest release has no version for this system yet." instead of showing the plugin's error. |
| **macOS may ask for permissions again after every update** | 🔍 Not checked | It recognises an app by its signature, and an ad-hoc one changes with every build. Install two builds in a row and write down what it asks (plan step 5.3). |
| **A development build leaves folders called just `desktop`** | ⚪ Cosmetic | `~/Library/Caches/desktop` and `~/Library/WebKit/desktop`, because the bare program is called `desktop`. Another program's could be called the same, so `scripts/uninstall-macos.sh` mentions them and leaves them. |
| **The uninstaller could remove what isn't Tesseract's** | ✅ Fixed (v0.48.1) | Any app called Tesseract, every model in an AI folder the user chose, `~/.cargo`, bun and Homebrew packages from before, git-ignored files in the checkout (a signing key), and it offered to remove `~/.ssh/id_ed25519`. Now it checks the app's identifier, removes models by file name, asks about build tools only with `--tools`, names ignored files and wants the word DELETE for them, and never touches an SSH key. `scripts/lib/uninstall-macos.test.ts` runs it on invented home folders. |

All five models work on the Mac, in the development build and in the installed app. Memory and speed: `docs/ops/models.md`, the Mac
table. Two things seen there that aren't about the Mac:

- **An empty drawing gets an invented title and summary** ("Reflections on the drawing process"), because the model is given only the
  word "Drawing".
- **Two words went missing 29 s into a 40 s memo** ("Also remind"), where Whisper passes from one 30-second window to the next.

## iPhone trial (2026-12-25) — what does not work there

A build for your own phone (`docs/ops/run.md` § "iPhone"), not a release. The first four rows are known from the code. It
ran on a real iPhone on 2026-12-25. The checks are in `mobile_test.md` § "iPhone trial (macOS port)".

| Issue | Status | Detail |
|---|---|---|
| **No speech models on the phone** | ⚪ By plan | Their native module is Android-only and answers "not available". The desktop always transcribes an iPhone's memos, whatever the Vault's setting says. |
| **Sharing from other apps into Tesseract** | ⚪ By plan | Android-only. Tesseract isn't in the iPhone's share sheet. |
| **Attaching files** | ⚪ By plan | Photos only, from the photo picker. PDFs, videos and sound files are Android-only. |
| **Work while the app is closed** | ⚪ By plan | The background service is Android-only. Open the app to sync. |
| **The app stops opening after 7 days** | ⚪ Apple's limit | For a free Apple ID. Install it again from Xcode without deleting the app, since deleting it deletes its notes. |
| **The app was stopped at launch** | ✅ Fixed (commit `4d9dbe6`), seen on a real iPhone | The iOS 27 SDK needs the UIScene life cycle and Expo 56 doesn't use it. `plugins/withIosSceneLifecycle.ts` adds it; remove the plugin with Expo SDK 58. |
| **Every query failed: "no such module: fts5"** | ✅ Fixed (commit `8c8b8f8`), seen on a real iPhone | op-sqlite read its settings from the repo's `package.json`, not the app's. `plugins/withIosPodTargets.ts` turns FTS5 on. |
| **Recording a memo stops the app on the simulator** | ⚪ Simulator only | Apple's simulated microphone times out and aborts any program that opens it (this Mac, Xcode 27.3). Recording works on a real iPhone. |
| **Everything else** | 🔍 Not checked on a phone | Seen on the simulator: `mobile_test.md` § "iPhone trial (macOS port)". |
