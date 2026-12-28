# Tesseract Build Plan

A phased, dependency-ordered roadmap. Each phase ends with something you can actually open and use — no phase should leave you with only half-wired plumbing. Check items off as you go; this file is the tracker.

Reference: domain terms are defined in [`CONTEXT.md`](./CONTEXT.md); architectural decisions are in [`docs/adr/`](./docs/adr/); detailed per-version build plans live in [`docs/plans/`](./docs/plans/), one per version, v0.1 through v1.0.

Every built phase from v0.1 on has phase-prefixed automated unit tests (`bun run test`, 1001 as of v0.30.10; see CLAUDE.md § Testing) covering its non-GUI/non-model logic — v0.11/v0.12's mobile coverage is pure-logic seams only (DB/API/sync engine/model-touching AI code are manual-verification-only, see `docs/records/mobile_test.md`). v1.0 remains fully manual-verification-only (doesn't exist yet).

---

## v0.1 — Foundations

**Goal:** empty scaffolds that can create and read one Object, on desktop only.

- [x] Tauri + React/TypeScript project scaffold
- [x] SQLite schema: base Object table (tags, backlinks placeholder, AI summary, AI title, created/modified, source, attachments, relationships placeholder) + per-type extension tables (Task, Contact, Project) per ADR-0004
- [x] `sqlite-vec` extension wired in (unused until v0.4, but schema should account for embedding columns now)
- [x] Rust core: basic Tauri commands for Object CRUD against local SQLite
- [x] Minimal UI: a blank screen that can create a plain-text Note Object and list existing Objects

**Exit criteria:** you can create, view, and delete a Note-type Object, persisted in local SQLite, from the desktop app.

---

## v0.2 — Note-taking (Apple Notes replica, desktop)

**Goal:** the note editor is genuinely usable day-to-day, standalone, before Canvas or AI exist.

- [x] Rich text editor (block-based: formatting, checklists, tables, inline images/attachments as inert Note content per ADR-0001 — not independent Objects)
- [x] Note list/folder navigation (flat for now — real Folder view comes in v0.8)
- [x] Pin/unpin, delete, basic note metadata (created/modified shown in UI)
- [x] Inline image paste → stored as Note content, OCR/caption deferred to v0.5 (content indexed later, not blocking now)

**Exit criteria:** you'd actually use this instead of Apple Notes for daily note-taking on desktop.

---

## v0.3 — Infinite Canvas + Inbox

**Goal:** capture anything spatially; Sync doesn't exist yet, so organization is manual.

- [x] Embed/fork Excalidraw into the Tauri shell
- [x] Canvas Objects: place Notes, Images, PDFs, Bookmarks, Drawings directly on a Canvas as first-class Objects (ADR-0001)
- [x] Inbox = the default Canvas every new capture lands on
- [x] Manual bordered-box + label creation on Canvas (this becomes a manually-defined Collection, per `CONTEXT.md` — Sync will later automate this, not replace it)
- [x] Manual Object → box assignment (drag into a box sets Primary Collection; dragging pins it, ADR-0002)

**Exit criteria:** you can dump things into the Inbox and manually arrange them into labeled boxes; manual placement already behaves like it will after Sync exists (pinned, sticky).

---

## v0.4 — Sync: the algorithmic core

**Goal:** the Sync button works, using only embeddings + classical ML — no generative model yet (ADR-0008).

- [x] Stand up EmbeddingGemma via local inference (bundled `llama-server --embedding` subprocess) for text embeddings — SigLIP2/image slot built in v0.7.5 (deferred through v0.5/v0.7 per D4, see KNOWN_ISSUES)
- [x] Store embeddings via `sqlite-vec`
- [x] Clustering pass: assign unpinned Objects to existing Collections by centroid similarity; discover new clusters via density-based clustering (hand-rolled DBSCAN) over unassigned Objects
- [x] Sync button: runs the above, draws/updates Canvas boxes for the result
- [x] Respect Pinning (ADR-0002) — pinned Objects are never touched by Sync

**Exit criteria:** clicking Sync organizes a messy Inbox into labeled boxes by similarity alone (labels can be placeholder/generic — naming clusters is v0.5). Pinned items never move.

---

## v0.5 — Generative AI layer

**Goal:** the results of Sync actually read as intelligent, not just clustered.

- [x] Stand up Qwen3 (bigger desktop variant) via `llama-server` subprocess (ADR-0008, ADR-0010) — Qwen3-8B Q4_K_M, JSON-schema-constrained outputs
- [x] Cluster naming: newly-discovered clusters get a real label ("Formula 1") instead of a placeholder
- [x] AI-generated titles + summaries for Objects lacking one
- [x] Tag suggestion, grounded by retrieval over the existing tag vocabulary (avoid near-duplicate tags)
- [x] Image captioning via Moondream2/SmolVLM2; document LFM2/alternate models as swappable fallbacks per the model-slot design (ADR-0008) — SmolVLM2 default + Moondream2 fallback in the slot registry
- [ ] Two-tier text extraction: native OCR first, small-VLM fallback for handwriting/complex layouts — **partial: VLM tier only** (caption prompt extracts legible text); native `Windows.Media.Ocr` tier-1 deferred, **conditionally revisited in v1.0 §5.4** (built only if the VLM path proves too slow at real scale — see `docs/plans/v1.0-polish.md`). Mobile ML Kit unchanged (v0.11+).
- [x] Settings screen: per-model-slot download button (embedding/generative/captioning/transcription) — manual, not automatic, since these are multi-GB files (transcription shown as disabled placeholder)

**Exit criteria:** Sync produces real Collection names and every Object gets a sensible AI title/summary/tags without manual input.

---

## v0.6 — Relationships & Knowledge Graph

**Goal:** objects can be explicitly linked, per ADR-0005 (two mechanisms this phase; connector arrows deferred, see ADR-0005 "Revision (v0.6)").

- [x] Wikilink syntax inside Notes → typed `relatedTo` edge + auto backlink
- [ ] ~~Connector arrows drawn on Canvas → same edge type~~ — **deferred**, see ADR-0005 "Revision (v0.6)" and `docs/plans/v0.6-relationships.md`
- [x] Explicit "link to..." picker → same edge type
- [x] Typed relationships: `relatedTo`, `partOf`, `blocks`, `duplicateOf`, `mentions`
- [x] Backlinks panel/view on an Object's detail view

**Exit criteria:** both linking mechanisms built this phase produce the same underlying graph edge, and backlinks show up automatically on the linked-to Object.

---

## v0.7 — Insights

**Goal:** the "continuously improving" layer, fully separate from Sync's mutation path (ADR-0003).

- [x] Background job: duplicate/near-duplicate detection via embedding similarity (`duplicateOf` candidates) — text space; image space now live too (SigLIP2 shipped in v0.7.5, see KNOWN_ISSUES)
- [x] Background job: relationship suggestions via embedding proximity + graph co-occurrence
- [x] Background job: tag-duplicate detection (near-duplicate tag names/embeddings)
- [x] Insight feed UI with approve/dismiss actions — approving creates the real Relationship, merges tags, or merges/tags Objects; dismissing discards
- [x] Guarantee: Insights never mutates an Object directly, only via explicit user approval

**Exit criteria:** you get real "you already have six notes about McLaren" / "these two are duplicates" suggestions, and nothing changes until you approve one.

---

## v0.8 — Filing System (Folder/Tag view)

**Goal:** the Obsidian-like navigation view, as a second rendering of the same Collections.

- [x] Folder/subfolder tree view, generated from Collections (not a separate hierarchy — `CONTEXT.md`)
- [x] Tag browser/filter
- [x] Confirm Canvas box, Folder view, and Tag view all reflect the same underlying Collection membership live (edit in one, see it in the other)
- [x] Tag maintenance: rename, and merge (manual multi-select, or approving a tag-duplicate Insight from v0.7)
- [x] Collection maintenance: merge, delete — with auto-cleanup of empty AI-created Collections only (never auto-delete a user-created one)

**Exit criteria:** Folder view and Canvas view never disagree about where something lives.

---

## v0.8.5 — Trash

**Goal:** deletion is recoverable, per ADR-0014.

- [x] Delete action is soft: sets a deletion marker, excluded from every normal view (Canvas/Folder/Timeline/Search)
- [x] Trash view: shows deleted Objects with days remaining before permanent removal (15-day window)
- [x] Restore action: plain undo, syncs like any other edit
- [x] Opportunistic purge job (same cadence as Sync jobs): hard-deletes Objects past the 15-day window, removes attachment files from disk, writes a tombstone
- [x] Mobile sync pulls tombstones alongside changed Objects, so a purged Object doesn't silently reappear — **deferred out of this phase and delivered in v0.11**, which is why it stayed unticked for eight phases: no mobile app or sync API existed until v0.10/v0.11, so v0.8.5 shipped the desktop-side tombstone rows alone. `GET /tombstones?since=` plus mobile's step-5 pull (`apps/mobile/src/api/client.ts`, `api/sync.ts`) close it, and `api/attachments.ts` drops the cached files too. Ticked 2026-09-15 by the plan/ADR audit (see docs/records/KNOWN_ISSUES.md)

**Exit criteria:** deleting something is never a moment of panic — you have 15 days to change your mind, and a device that was offline during a purge doesn't resurrect the deleted Object.

---

## v0.9 — Search & Timeline

**Goal:** the unified search surface (ADR-0006) and the peer Timeline view.

- [x] Hybrid search: vector similarity (via existing embeddings) + keyword (BM25), no generative synthesis (per your call — results only, no AI summary)
- [x] Timeline view: Today/Yesterday/This Week/year-buckets, combinable with Tag/Collection/Object-Type filters
- [x] Time-bounded Search queries reuse Timeline's filter engine
- [x] Search Results board: dashed-border, ephemeral, interactive; **revised 2026-07-10** — "File as Collection" replaces "save as Saved Search": results are pinned into a real, Sync-eligible Collection instead of a second persistence mechanism (ADR-0006 "Revision", grilled against the user's actual desired UX)

**Exit criteria:** "F1 notes since 2024" works as both a Timeline filter and a Search query, and produces a genuinely disposable results view unless explicitly filed into a Collection.

---

## v0.10 — Desktop backend/infra

**Goal:** the plumbing that lets a phone eventually talk to this Vault (ADR-0009).

- [x] Local REST/JSON API surface on the Rust core (the contract mobile will call)
- [x] Job-queue table in SQLite: pending embedding/classification/molding jobs, drained opportunistically whenever the app is running (not a rigid cron) — the table has run since v0.4 (flagged there); this phase added the `GET /health` `pendingJobs` count + a Settings queue-inspector row (D6)
- [x] External SSD connect-detection + manual backup-trigger button
- [x] Tailscale integration as primary transport; direct LAN discovery as fallback when both devices share trusted WiFi

**Exit criteria:** the desktop app exposes everything a mobile client will need, and backup is one click away whenever the external drive is plugged in.

---

## v0.11 — Mobile: Capture Stream & core views

**Goal:** a working Android app, reusing Diktafone's proven on-device model integration (ADR-0011).

- [x] Expo project scaffold with custom dev client (reuse `llama.rn`, `whisper.rn`, `@siteed/audio-studio` from Diktafone; drop Convex/Clerk — local SQLite instead)
- [x] Local SQLite store (`op-sqlite`) mirroring the desktop schema
- [x] Sync client: calls the v0.10 API over Tailscale/LAN
- [x] Capture Stream: input bar (text + voice) + permanent scrollback, bubble-rendered Objects filtered to stream-of-origin (ADR "Capture Stream is a view, not a model")
- [x] Mobile Note editor, Folder/Tag view, Timeline view, and a separate (non-chat) Search screen — Tag view is vocabulary-only this phase, see KNOWN_ISSUES §v0.11

**Exit criteria:** you can capture a note or photo on the phone, see it in the Capture Stream, and have it show up on desktop after the next sync.

---

## v0.12 — Voice Memo pipeline end-to-end

**Goal:** the specific mobile feature that started this whole project.

- [x] Recording flow via `@siteed/audio-studio` (already built in v0.11; v0.12 wires its `wavPath` through to the pipeline)
- [x] On-device transcription via `whisper.rn` (large-v3-turbo, quantized)
- [x] Transcript molded into a structured Voice Memo Object (title, summary, tags) — on-device via `llama.rn`/Qwen3-1.7B for an immediate draft, refined by the bigger desktop Qwen3 on next Sync
- [x] Voice Memo appears in Capture Stream with an AI reply bubble showing its filed state

**Exit criteria:** recording a voice memo on your phone produces a usable, titled, tagged, filed Object with no manual steps. **Code complete, hardware-unverified** — no Android device attached in this environment (same standing caveat as v0.11); see docs/records/KNOWN_ISSUES.md §v0.12 and `docs/plans/v0.12-voice-memo-pipeline.md` §8 for the verification script to run on-device.

---

> **UI overhaul (post-v0.12, interstitial — same pattern as v0.7.5):** full desktop visual overhaul landed ahead of v1.0's polish phase — theme token layer + Dark/Light/System toggle (config.json `theme`), shadcn/ui + Tailwind v4 primitives, bundled Geist fonts, lucide icons replacing all emoji. Code complete + tests green, GUI-unverified — see docs/records/KNOWN_ISSUES.md § "UI overhaul" and `docs/records/user_test.md`'s matching section.

> **Release tooling (post-v0.12, interstitial):** repo-wide version unified (`scripts/bump-version.ts`, one `vX.Y.Z` tag releases both apps), local build scripts (`bun run release`) produce a Windows NSIS installer + signed Android release APK, and `.github/workflows/ci.yml`/`release.yml` are written (dormant until the repo is pushed to GitHub). See `docs/adr/0015-release-and-distribution.md` and `docs/ops/git-release.md`. v1.0 §5.5's packaged-build verification checklist remains the acceptance gate — this only lands the tooling to produce those builds.

> **Auto-update (post-release, interstitial):** both apps now self-update from the GitHub Release instead of a manual uninstall/reinstall — desktop via the Tauri updater plugin (signed `latest.json`), mobile via EAS Update OTA for JS changes + a GitHub-API APK check for native changes, plus a manual "Check for updates" in both Settings screens. Code complete + typecheck/tests green; the mobile OTA/APK path is CI/device-verified only, so the **next release cut is its acceptance gate**. See `docs/adr/0018-auto-update.md`, `docs/plans/auto-update.md`, and docs/records/KNOWN_ISSUES.md § "Auto-update". Needs 3 GitHub secrets set first (`docs/ops/git-release.md`).

## v0.13 — Markdown Notes & Obsidian Import

**Goal:** Notes can be stored and edited as markdown, and a real Obsidian vault can be imported wholesale — folders, tags, wikilinks, and images intact — without the user manually rebuilding it.

- [x] `content_format` column (ADR-0016): per-Note choice of `'tiptap'` | `'markdown'`, fixed at creation
- [x] Markdown Notes edit through the existing Tiptap editor via a load/save codec (Obsidian-style live preview) — not a separate plain-text editor
- [x] Note creation UX offers tiptap vs markdown; existing Notes unaffected
- [x] `import_obsidian_vault`: one-time bulk import of an external Obsidian vault — folders → flat path-named Collections, `tags:`/inline `#tags`, `[[wikilinks]]`, image embeds → attachments — as a single transaction with progress reporting
- [x] Imported Notes land unpinned; `import_placement` Insight (one per imported Collection per batch) drives review — approve pins, dismiss leaves unpinned but reviewed
- [x] Sync blocks with an explicit warning while `import_placement` Insights are pending; declining cancels the Sync run
- [x] Mobile shows a read-only banner for markdown Notes (no markdown editor there this phase)

**Exit criteria:** you can import a real Obsidian vault and every note opens formatted and editable, with tags/folders/links/images intact; running Sync while placements are unreviewed warns you first instead of silently reorganizing imported content.

> **Boxes ticked 2026-09-15 by the plan/ADR audit, not by new work.** All seven shipped with the phase and have been in the tree since; the checkboxes were simply never marked. Verified in code: `content_format` (`apps/mobile/src/db/migrations.ts` M4 and the desktop `objects` table), `src/lib/markdown.ts` + `markdown.test.ts`, `Notes.tsx`'s new-note format menu, `src-tauri/src/obsidian/mod.rs`'s `import_obsidian_vault`, the `import_placement` insight kind in `queries.ts`/`Insights.tsx`, `sync::check_unreviewed_imports` behind `Board.tsx`'s `unreviewedImports` dialog, and `app/note/[id].tsx`'s `isMarkdown` read-only gate. It sits below the verification waterline (release 0.9.0) and was daily-driven, which is not the same as being worked through in `docs/records/user_test.md`.

---

## v0.14 — Grounded Categorization

**Goal:** stop Obsidian imports and AI tagging from producing incoherent, per-note guesses — frontmatter grouping keys map to tags/relationships, loose vault images become real Objects, and both the sync tag pass and image captioning ground on Collection/filename context instead of guessing in isolation.

- [x] Frontmatter key → tag mapping on import (`importTagKeys` setting, default `group`/`project`/`area`/`category`/`topic`) + a mapped wikilink value also creates a `partOf` relationship when it resolves
- [x] Loose (unreferenced) vault images import as `image` Objects in their folder's Collection — captioned + embedded like any other image
- [x] Tag provenance migration: `object_tags.source` (`'user'`\|`'import'`\|`'ai'`), covering every existing tag write site
- [x] Sync's per-note tag pass grounded on the note's Primary Collection's dominant existing tags (all syncs, not just post-import)
- [x] Image captioning grounded on the image's filename/title as a hint (all images, not just imported ones)
- [x] Per-Collection "Re-tag with AI" action: strips `'ai'`-sourced tags, sweeps orphaned tags/embeddings, re-runs the grounded tag pass scoped to that Collection
- [x] Tests: frontmatter mapped-key parsing, provenance CHECK/default, import mapping/partOf/loose-image, sync strip + dominant-tags SQL, provenance write-site coverage, settings roundtrip

**Exit criteria:** an Obsidian vault using frontmatter grouping keys (not just `tags:`) imports with coherent tags and relationships intact, loose images land as real Objects instead of being silently skipped, and both AI tagging and captioning visibly reflect the Collection/filename context they're grounded in — verified via a per-Collection "Re-tag with AI" pass that measurably improves on the ungrounded result.

---

> **v0.14.5 — Configurable AI storage location (post-v0.14, interstitial — same pattern as the UI overhaul):** all AI artifacts (models/, the llama-server binary) used to hang unconditionally off `app_data_dir()` (`C:\Users\<user>\AppData\Roaming\...`), multi-GB on the C: drive with no way to move them. `VaultConfig.aiDataDir` (`None` = old behavior) now overrides the root via a single `vault::ai_root` helper every AI path resolves through. First-run gained a second step ("Where should AI models go?" — Default / Inside the Vault / Custom folder); Settings' AI models section gained a "Change…"/"Reset to default" control (`set_ai_data_dir`) that shuts down every running AI host (Windows file locks), preflights disk space, and moves `models/`+`bin/` (rename fast path, copy+delete fallback) before writing the config — failure leaves the old files in place and doesn't touch the config. Tests: old-config-deserializes-to-`None`, `move_ai_tree` temp-dir cases (`v0_14_5_*`). Code complete + typecheck/lint/tests green, **GUI-unverified** — see docs/records/KNOWN_ISSUES.md and `docs/records/user_test.md`.

> **v0.15 — Sync Reliability + Image Preview + Tag Quality (post-v0.14.5, interstitial — same pattern as v0.14.5):** three user-reported bugs. (1) Mobile sync threw a persistent Foreign key constraint failed error on every retry — `runSyncInner` pulled objects before pulling+replacing Collections/tags, so an object referencing a not-yet-local Collection (or a wholesale `DELETE FROM collections`/`tags` while objects still referenced rows) violated the FK; fixed by reordering the pull (tags + Collections before objects) and rewriting `replaceCollections`/`replaceTags` as upsert + targeted-stale-delete (pre-clearing `primary_collection_id` before dropping a stale Collection, mirroring desktop's v0.8.5 discipline), plus a defensive null-out in `upsertFromServer` for the remaining same-page race. (2) `GET /objects` never carried tags or task/contact extension data, so a desktop-tagged note arrived tagless on the phone (closes the v0.11 "no bulk object_tags pull" gap) — `list_since_core` now attaches each object's tags (always present, empty if untagged, so removals reconcile too) and `extTask`/`extContact` via batched joins; mobile's `upsertFromServer` reconciles the corresponding local tables. (3) Desktop image previews (Board/lightbox/inline Note images) never rendered — `resolve_attachment` did a single `vault.join(stored)`, yielding mixed path separators on Windows that could mismatch the asset-protocol scope glob; fixed with component-wise path joining (old absolute-path rows still resolve, regression-tested), plus logging `vault.rs`'s previously-silent scope-registration failure. Also tightened the AI tag-suggestion rubric (`SUGGEST_TAGS_SYSTEM`/`SUGGEST_TAGS_SCHEMA`) to stop minting one-off junk tags, mirrored lighter in mobile's mold prompt, and added an orphaned-tag sweep after mobile-draft tag replacement. Code complete + typecheck/lint/tests green, **GUI-unverified** — see docs/records/KNOWN_ISSUES.md § "v0.15" and `docs/records/mobile_test.md`'s new sync-reliability section.

> **v0.15.1 — Repo-wide lint script + mobile Appearance toggle (post-v0.15, interstitial — same pattern as v0.14.5/v0.15):** two follow-ups. (1) "Definition of done" requires `bun run lint`, but only `apps/mobile` had one — desktop, `packages/shared`, and Rust had zero lint tooling. Added `eslint`+`typescript-eslint` at the root, new flat `eslint.config.js` for `apps/desktop` (ts-eslint recommended + `eslint-plugin-react-hooks`, scoped to just `rules-of-hooks`/`exhaustive-deps` since v7 of that plugin's own recommended set is React-Compiler-specific and irrelevant here) and `packages/shared` (ts-eslint recommended), composed via `bun run lint`/`lint:ts`/`lint:rust` (root `package.json`, mirroring the existing `typecheck` filter pattern) plus `cargo clippy -D warnings` for the Rust core. Fixed everything the new linters surfaced: two mis-named non-hook functions in `FirstRun.tsx` that tripped `rules-of-hooks` purely on their `use*` name (`useDefaultVault`/`useVaultAiFolder` → `pickDefaultVault`/`pickVaultAiFolder`), three ternary-as-statement toggle idioms rewritten as `if`/`else` (`Folders.tsx`×2, `Search.tsx`), four `useMemo`-wrapped derived-array fixes for genuine `exhaustive-deps` staleness (`Board.tsx`, `Folders.tsx`, `Notes.tsx`, `Timeline.tsx`), a stale `eslint-disable` comment removed, a `react/display-name` fix on mobile's tab-icon factory, an unescaped-apostrophe fix, and 8 real `cargo clippy` findings (a `.truncate` on file `OpenOptions`, a `transmute` missing type annotations, `manual_range_contains`, `single_match`→`if let`, `sort_by`→`sort_by_key`, `map_or`→`is_none_or`). Two deliberate config-level rule adjustments, each with an inline reason comment (never scattered): an `argsIgnorePattern`/`varsIgnorePattern: '^_'` override for `@typescript-eslint/no-unused-vars` (matches tsc's own underscore-means-intentionally-unused convention already used repo-wide), and `#![allow(clippy::type_complexity)]` crate-wide (SQL row-mapping code legitimately returns nested tuple types; a one-off `type` alias per query wouldn't clarify anything). Mobile's own pre-existing `expo lint` also gained one narrow override (`react-hooks/set-state-in-effect` off for `use-color-scheme.web.ts` — Expo's stock hydration-guard idiom, plus web isn't a shipped platform, ADR-0011). CI (`ci.yml`) and the release preflight (`release.yml`) both gained a `bun run lint`/`lint:ts` step after typecheck, and `cargo clippy -D warnings` after `cargo test` in their respective Rust jobs. (2) Mobile Settings lacked the light/dark/system control desktop has, even though the theme *controller* (`theme-preference.tsx`) was already fully built — added a new "Appearance" section to `settings.tsx` (above "Voice memo models"): a 3-way System/Light/Dark segmented pill control following the existing `ModelRow` pill idiom (`bg-primary`/`bg-muted`), wired straight to `useThemePreference()`, icons via `useTokens()`/`useIconMuted()` (zero hardcoded hex, ADR-0017). Code complete + `bun run lint`/`typecheck`/`test` all green (297 tests, unchanged), **GUI-unverified** — see `docs/records/mobile_test.md`'s new "Appearance toggle" section.

> **v0.15.2 — CI + release workflow speed (post-v0.15.1, interstitial — CI/infra only, no app code):** measured baseline CI 5m27s (typecheck alone 4m52s, sequential desktop-then-mobile) and release 51m57s (build-mobile's gradle assembleRelease 39m06s dominant, its `.cxx` cache always missing; build-desktop redundantly re-ran `cargo test --lib`+clippy already covered by CI; preflight redundantly re-ran typecheck+tests, ~9m21s). Fixes, no behavior change to what's checked: (1) `ci.yml`'s single `ts` job split into parallel `ts-desktop`/`ts-mobile`, each with its own bun-install cache; (2) desktop's and `packages/shared`'s `tsconfig.json` gained `incremental`+explicit `tsBuildInfoFile` (mobile already had this) and both jobs cache the `.tsbuildinfo` files keyed on `bun.lock`+tsconfig hash+`github.sha` with a no-sha `restore-keys` fallback — confirmed locally a warm buildinfo still catches a deliberately introduced type error (incremental doesn't mask errors) and cuts a full `bun run typecheck` from ~2m41s cold to ~3s warm; (3) `release.yml`'s `build-desktop` dropped its duplicate `cargo test --lib`+clippy (both already gated by `preflight` waiting on CI's rust job for the same commit) and gained a bun-install cache; (4) `preflight` now polls the GitHub Checks API for `ci.yml` runs on `github.sha` (via `lewagon/wait-on-check-action`, pinned) instead of re-running typecheck/lint/test inline, falling back to running them inline only when no CI run exists for that SHA (e.g. a tag pushed on an old commit) — the wait path is the normal case since tag+commit push together; (5) `ci.yml`'s rust job and `build-desktop` share a `rust-cache` `shared-key` (`rust-desktop`) so a tag build restores what `main` already warmed (GitHub scopes caches to default-branch-visible only — a tag-only cache never helps the next tag); (6) `build-mobile`'s `.cxx` cache was diagnosed as pointing at the wrong directory the whole time — it cached `apps/mobile/android/app/.cxx` (the app module, which has no native code) instead of where llama.rn/whisper.rn actually write NDK/CMake intermediates (`node_modules/{llama.rn,whisper.rn}/android/.cxx`), and was ordered before `bun install` (before `node_modules` even existed) — fixed paths, moved after install, added a `restore-keys` fallback. ccache evaluated for the same job and skipped: llama.rn/whisper.rn hardcode their CMake args inside their own vendored `build.gradle`, with no env/gradle.properties hook to inject `CMAKE_CXX_COMPILER_LAUNCHER` short of patching those files, which was out of scope. `bun run typecheck`/`lint`/`test` all green locally (297 tests, unchanged); both workflow YAMLs pass `actionlint` clean. Real timing only lands on the next push/tag — see docs/records/KNOWN_ISSUES.md § "v0.15.2".

> **v0.15.3 — Collection-box auto-grow + auto-file on create (post-v0.15.2, interstitial — same pattern as v0.15.1/v0.15.2):** two related Board gaps. (1) `materialize` only ever sized a Collection's Canvas box the moment it was first created — every later member added by drag, Move-to/File-as, Sync filing, mobile push, or import approval kept the box at its original stored size, so members silently overflowed the visible box (flagged as a candidate v0.5 polish back in the v0.4 plan, and listed as an open row in `docs/plans/v1.0-polish.md`). New shared `pub(crate) fn ensure_box_fits` (`commands/canvas.rs`) grows a box's `w`/`h` to fit its current members — grid-capacity floor (member count vs. columns derived from the box's own width, matching `place_object_in_box_core`'s derivation) and a position-bounding floor (covers pinned/dragged members sitting near an edge) — grow-only, `x`/`y` never touched (ADR-0002/D10 still holds: only the user repositions a box). Wired into every member-add path: Board drag (`assign_to_collection_core`), Move-to/File-as (`place_object_in_box_core`, grown *before* the slot is computed so the new slot always fits), Sync's `materialize` existing-box branch, a mobile push landing on an object already filed into a box (`upsert_object_core`, checked post-upsert since the wire type carries no membership field), and import-placement approval (`apply_import_placement`, safety net). Grid/box metrics (`CELL_W`/`CELL_H`/`BOX_PAD`, now also `HEADER`) unified into `sync/config.rs` as the single source of truth. (2) **Auto-file on create**: pasting an image, creating a note/drawing/bookmark, or dropping a file whose spawn point lands inside a box now files it into that Collection (pinned, same as a drag) — Board.tsx's drag hit-test was extracted into a shared `hitTestBox`/`fileIfInsideBox` reused by every creation path; fixed a `boxPos` seed-once bug found along the way (box bounds now re-sync from every `collections` refetch, not just once, so a server-side auto-grow is actually visible without a drag). Tests: 7 new `v0_15_3_*` (`cargo test --lib`: 191/191). Code complete + typecheck/lint/tests green, **GUI-unverified** — see docs/records/KNOWN_ISSUES.md § "v0.15.3" and `docs/records/user_test.md`'s matching section.

> **v0.16 — Keyboard shortcuts, global paste-to-Inbox & undo (post-v0.15.3, interstitial — same pattern as v0.14.5/v0.15.x):** the app was mouse-only apart from two hardcoded, screen-local key handlers (App.tsx's `Ctrl+K` search, Notes.tsx's `Ctrl+N`), neither rebindable and the latter dead unless the Notes screen happened to be mounted. Three parts. (1) **A real keymap**: one registry of 15 named actions with default bindings (`src/lib/shortcuts.ts`), dispatched by a single global `keydown` listener (`src/lib/use-shortcuts.ts`) mounted once in App.tsx — nav `Ctrl+1..6`, `Ctrl+,` Settings, `Ctrl+K` search, `Ctrl+N` new note (navigates to Notes *and* creates one), `Ctrl+Shift+N/B/L` drawing/box/bookmark, `Ctrl+/` cheat sheet. Bindings are user-rebindable and persist as an **overrides-only** map in `config.json` (`VaultConfig.shortcuts`, D1 — absent rows fall back to the shipped default, so a later release can improve a default without every config having pinned the old one); new Settings → **Keyboard** page rebinds by capture with conflict detection, reserved-combo rejection, per-row and global reset. Dispatch is suppressed under an open Radix modal, and per-action `allowInEditable` keeps `Ctrl+Z`/`Ctrl+V` from fighting tiptap's own history/paste inside a note (D6). (2) **Global paste-to-Inbox**: Board's `window` `paste` listener moved up to App.tsx so `Ctrl+V` works from *every* screen (toast + "View" action when off-Board), with the Board still owning placement when it's live — viewport-centre spawn + v0.15.3's `fileIfInsideBox` auto-filing — via a small `registerBoardActions` bridge (`src/lib/board-actions.ts`, same module-singleton reasoning as the undo stack). Paste logic itself extracted to `src/lib/inbox-paste.ts` and gained the case it used to drop silently: **plain non-URL text now becomes a Note** instead of being ignored. `paste.inbox` is deliberately **not** rebindable (D3) — clipboard contents only reach the page through the native `paste` event, and routing it through `navigator.clipboard.read()` to honour an arbitrary combo is permission-gated and doesn't reliably yield images in WebView2. (3) **Undo** (`Ctrl+Z`, `src/lib/undo.ts`): a session-scoped, **route-tagged** stack (cap 50, D4 — `Ctrl+Z` on the Notes screen won't silently reverse a Board card move) covering paste, every create path, card move, card move-into-box, box move, delete-to-Trash. No new Rust commands and no schema change: every inverse is an existing command that already pairs with its forward op (`update_object_position`, `assign_to_collection`, `delete_object` ↔ `restore_object` per ADR-0014, `delete_collection`), and a failing inverse still consumes its entry so `Ctrl+Z` can't wedge. Persisted/cross-restart undo was explicitly rejected as out of scope — Trash's 15-day window already covers "I deleted something last week", and a durable undo log would need a new table plus a schema amendment. Tests: 24 new TS (`v0_16 …` — combo encoding incl. caps-lock/layout safety via `e.code`, modifier ordering, override merge/round-trip, unknown-id tolerance, fixed-action guard, conflict + reserved-combo rejection, registry duplicate checks; undo LIFO/route-scoping/cap/throwing-inverse) + 3 new Rust (`v0_16_*` — old-config-deserializes-to-empty-map, patch empty-vs-absent, config file round-trip). `cargo test --lib` 194/194, `bun test` 73/73, jest 72/72; typecheck + lint green. **GUI-unverified** — see docs/records/KNOWN_ISSUES.md § "v0.16" and `docs/records/user_test.md`'s matching section. Plan: `docs/plans/v0.16-keyboard-shortcuts.md`.

> **macOS (Apple Silicon) desktop build (post-v0.16, interstitial — CI/infra only, no app code):** the desktop app now also builds for aarch64 macOS, added as a third, best-effort target in `release.yml` (a `continue-on-error` `build-desktop-mac` job on `macos-latest`) alongside the Windows installer + Android APK. It's **CI-only** (Tauri can't cross-compile macOS from the Windows host, and there's no local Mac — no WSL2-style escape hatch this time), **ad-hoc-signed only** (no Apple Developer Program membership, so no notarization — downloaded builds hit Gatekeeper's "can't verify" block, worked around per-install with right-click → Open), and reuses the existing Tauri updater secrets (no new GitHub secret; `latest.json` gains a `darwin-aarch64` key). Tauri v2 per-platform config overrides (`tauri.macos.conf.json` = `dmg`, `tauri.windows.conf.json` = `nsis` preserving ADR-0015's choice) pin each host's bundle target. There is **no way to verify any of this locally or in CI-local** — the first tagged release is the acceptance gate. See `docs/adr/0019-macos-apple-silicon-ci-build.md`, docs/records/KNOWN_ISSUES.md § "macOS (Apple Silicon)", and `docs/ops/git-release.md`.

> **v0.16.1 — Voice memo titles, duration & audio playback (post-v0.16, interstitial — same pattern as v0.15.x):** every voice memo displayed as "Voice memo (0:12)" forever, even though v0.12's on-device mold step and the desktop's `title_summary` job had both already written a real title. Cause: mobile's `onVoiceMemoRecorded` wrote that duration string into `objects.title`, and `title` is the **user-owned** field that beats the AI-owned `ai_title` in every display fallback chain (`objectLabel`, each screen's `titleFor`, mobile's `title || aiTitle || label`) — so the placeholder permanently masked the generated title, and also leaked into the enrichment prompt's own input (`embed_input_for` prefixes `title`). No new title-generation code was needed; the fix is (1) **capture `title: null`** so the chain falls through to `ai_title`, plus a data migration on both sides that clears the legacy placeholder from existing rows — desktop `0005_voice_memo_title.sql` (`user_version` 4 → 5), mobile `MIGRATION_5` — scoped by a narrow `GLOB 'Voice memo ([0-9]*:[0-9][0-9])'` + `type = 'voice_memo'` so a memo the user genuinely named that keeps its title. Legacy rows that never got an `ai_title` are picked up by `enqueue_backlog`'s existing every-start scan. (2) **Rename, everywhere the fix makes it necessary** — with `title` no longer set at capture, overriding an AI title needed a UI: desktop Inbox card context-menu → **Rename** (`TextPromptDialog`, new opt-in `allowEmpty` prop so clearing the box stores NULL and *drops* the override rather than being rejected), mobile long-press on a Timeline row or a Browse → folder member (new `components/ui/rename-title-dialog.tsx`, the app's first RN `Modal` — `Alert.prompt` is iOS-only). Both seed the field with the currently-displayed title, so renaming an AI-titled memo means editing that title, not retyping it. Mobile writes through `patchLocalObject` (local-first, `needs_push=1`, pushed on the next sync) — the same path the note editor's title field already used. The duration string is simply dropped, not relocated: there is no duration column, and the Stream bubble already renders per-memo state. (3) **Duration became a real field.** The placeholder had been the only place a memo's length was ever shown, and deleting it exposed that `v0.11-mobile.md` D6's bubble spec ("duration + pending-transcript state") had never actually been built. New `objects.duration_ms` (desktop `0006_duration.sql`, `user_version` 5 → 6; mobile `MIGRATION_6`), on `TesseractObject` + `IncomingObject`, written by the phone at capture from `useMemoRecorder`'s `durationMs` and pushed with the row. It sits beside v0.12's mobile-local `pending_pipeline`/`wav_path`/`draft_tags` but is deliberately **in** the push allowlist — mobile-authored is not the same as mobile-local. Both upserts `COALESCE` rather than overwrite, so an older client (or any push that doesn't re-send it) can't blank a stored length; not backfilled, since the recording that knew the length is gone. Rendered via a single shared `formatDuration` (`packages/shared/src/duration.ts` — same "one implementation or it drifts" reasoning as `tokens.ts`) on the desktop card meta row + Inspector header, and the mobile Stream bubble + Timeline row. (4) **Audio playback, both apps** — the AAC copy `useMemoRecorder` has produced since v0.11 ("the kept, listenable copy") was being pushed to the desktop Vault all along, and nothing in either app could play it: desktop double-click fell through to `openPath` (OS default player), mobile had no affordance at all. Desktop gets an `<audio controls>` section in the Inspector via `convertFileSrc` (the asset protocol image previews already use); mobile gets `components/ui/audio-player.tsx` (expo-audio's `useAudioPlayer`/`useAudioPlayerStatus` — the dependency was already there for mic permissions) in the voice-memo bubble, fed by the same lazily-downloaded primary attachment path images use (`CaptureBody`'s `imageUri` prop renamed `attachmentUri`, and the Stream's download list widened from images to images + voice memos). Tests: 2 new Rust (`v0_16_1_migration_clears_only_placeholder_voice_memo_titles`, `v0_16_1_upsert_stores_duration_and_never_clears_it`) + 5 new shared-package TS (`v0_16_1 formatDuration` — padding, rounding, the hours threshold, null-for-unrenderable). `cargo test --lib` 196/196, `bun test` 78/78, jest 72/72; typecheck + lint green. **GUI-unverified** — see docs/records/KNOWN_ISSUES.md § "v0.16.1", `docs/records/user_test.md` and `docs/records/mobile_test.md`'s matching sections.

---

## v0.17 — Custom Canvas

**Goal:** a project or topic gets its own named board — a Custom Canvas, itself an Object sitting on the Inbox — whose contents stay real Objects (searchable, taggable, in the graph) instead of an opaque blob, and which **Sync never touches**.

- [x] `<CanvasSurface>` extraction (Commit A): `Board.tsx` 965 → 610 lines, with pan/zoom/drag, `ObjectCard`, the card context menu and file-drop moved into reusable components; `board.css` 200 → 48 lines split into `canvas-surface.css` / `object-card.css` / `ctx-menu.css`. Zero new features by design — a second surface reuses the Inbox's, rather than forking it
- [x] Viewport math extracted to `src/lib/canvasView.ts` (`clientToWorld`/`worldToClient`/`zoomAtCursor`/`hitTestBox`) + unit tests (Commit B) — previously trapped in a component closure and untestable
- [x] Migration `0007_custom_canvas.sql` (`user_version` 6 → 7): `objects` rebuilt **without** the `type` CHECK (removed, not widened — ADR-0004 Revision), `canvases.kind` → `('inbox','custom')`, new `object_ext_canvas`, `'fetch_link_preview'` pre-declared in `sync_jobs.job_type`
- [x] Migration runner hardened for table rebuilds: FK enforcement off *outside* the transaction + a `foreign_key_check` gate before commit — `DROP TABLE` fires `ON DELETE CASCADE`s and `defer_foreign_keys` does not stop it (docs/records/KNOWN_ISSUES.md § v0.17)
- [x] Mobile mirrors both rebuilds (`MIGRATION_7`) — must ship in the **same release**, or the phone's next pull hits a constraint failure and wedges its sync loop
- [x] Shared types: `ObjectType` gains `'custom_canvas'`; `Canvas`, `CanvasCrumb`, `CustomCanvasView`, `CanvasPreview` added
- [x] Rust commands: `create_custom_canvas` / `get_custom_canvas` (server-computed breadcrumb) / `rename_custom_canvas` / `canvas_previews` (batched, never stored) / `set_task_status`
- [x] `screens/CustomCanvas.tsx` + its own toolbar (Note / Todo / Image / PDF / Bookmark / Canvas), paste and drag-drop, reusing `import_files_to_vault` and `create_canvas_object` unchanged
- [x] Nav stack + breadcrumbs in `App.tsx` (`Inbox / Marathon / Week 4`), replacing the flat route union — also fixes drawing "Back" always dumping you on the Inbox
- [x] Children are real Objects: note (inline Tiptap card), standalone todo (`task` + `object_ext_task` — its first UI ever), image, PDF, bookmark
- [x] Live Custom Canvas card preview on the Inbox (cover image or type-icon grid + `n items`), derived at query time
- [x] Sync/auto-file scoping: no automatic process reads a Custom Canvas child's geometry or writes its `canvas_x/y`, `canvas_id` or `primary_collection_id` (Insights stays unscoped — it only suggests)
- [x] Nesting to depth 2 with the `＋ Canvas` button disabled at the cap; rename; recursive delete-to-Trash and restore (dialog states the child count), plus a `canvases` cleanup on purge so a hard-deleted host leaves no orphan
- [ ] **(b, v0.17.1)** SVG ink overlay — pen / eraser / connector arrows, persisted via `save_canvas_scene`; a card→card arrow writes a `relationships` row (ADR-0021, reserved)
- [x] **(c, v0.17.2)** Static link-preview cards with locally cached thumbnails via the pre-declared `fetch_link_preview` job — **ADR-0022 written**. `link_preview.rs` (no HTML-parser dep: og tags live in `<head>`, so it caps the read at 64KB and scans `<meta>`), the job phase beside `extract_text` (network, no model), `BookmarkCard`, a per-card "Fetch / Refresh preview" menu entry, and `config.json`'s `fetchLinkPreviews` switch (default on, gates the **drain** so jobs queued while off run when it's turned on). No migration — `0007` pre-declared the job type for exactly this. og:title → `ai_title` (never `title`: that would mask a rename, the v0.16.1 bug). 8 new Rust tests

**Exit criteria:** `＋ Canvas` on the Inbox creates a named board that opens full-screen with pan/zoom identical in feel to the Inbox; notes, todos, bookmarks, pasted images and dropped files created there are real Objects reachable from Ctrl+K, Timeline, Folders, Tags and the Inspector graph; running Sync with children on that canvas moves **zero** of them and grows **no** Inbox box; back-navigation returns to the Inbox and the Inbox behaves exactly as it did before the `<CanvasSurface>` refactor.

Sub-phase (a) is **code complete** (`bun run typecheck`/`lint`/`test` green) and **entirely GUI-unverified** — nothing in v0.17 has been clicked through, and the Inbox regression sweep that the refactor's whole ship-it-alone strategy depends on has not been run. See docs/records/KNOWN_ISSUES.md § v0.17, `docs/records/user_test.md` § v0.17 and `docs/records/mobile_test.md` § v0.17. Plan: `docs/plans/v0.17-custom-canvas.md`.

---

## v0.18 — Memo View (desktop)

**Goal:** a Voice Memo becomes readable on the desktop. Its transcript has been in `objects.content` since v0.12 — written on-device by the phone's whisper pass and pushed — and no desktop surface ever displayed it: `snippetFor` returns `""` for anything that isn't a note, so even the card was blank, and double-clicking a memo fell through to `openPath` and left the app for the OS default audio player.

*(Numbered v0.18 rather than v0.17.x because v0.17.1 / v0.17.2 are already claimed by Custom Canvas's unbuilt sub-phases (b) and (c). No schema or API change — this is a read-side phase over data that already syncs.)*

- [x] `screens/MemoView.tsx` — a Voice Memo's own screen: player, AI summary, full transcript one `<p>` per block, "Copy" for the whole transcript, Inspector toggle, Back
- [x] `components/AudioPlayer.tsx` + `audio-player.css` — one transport for the whole app: scrub bar, ±10s, 1×/1.25×/1.5×/2×, position/total. Replaces v0.16.1's bare `<audio controls>` in the Inspector, so the two can't drift (same reasoning as shared `formatDuration`)
- [x] `lib/tiptap.ts` exports `contentBlocks` (the flattening `summarize` already did privately) + 3 unit tests — `summarize` now calls it rather than walking the doc a second way
- [x] Route `{ kind: "memo"; memoId }` on v0.17's nav stack — pushes, so Back returns to whichever surface you opened the memo from
- [x] Every open-an-Object path routes a `voice_memo` here: Inbox and Custom Canvas double-click + card context menu ("Open memo"), Timeline row, Search result, Folders/Tags member, Ctrl+K popup
- [x] Editable transcript — *built in v0.31.31 (desktop), see that section; the other two below are still open there.* Deferred deliberately, not forgotten. `content` is the embedding/FTS input and the enrichment pass's input, and NoteEditor's autosave would additionally run `deriveTitle` over it (a memo's `source` is `capture_stream`, not `import`) and overwrite the memo's title with its first transcript line 600ms after opening. It needs a save path of its own, not a prop
- [ ] Transcript search-hit highlighting (needs the matched span from `run_search`, which the API doesn't return today)
- [ ] Word-level timestamps → tap-a-line-to-seek. `whisper.rn` can emit them; nothing stores them, so it's a mobile pipeline + schema change, not a UI one

**Exit criteria:** double-clicking a voice memo anywhere on the desktop opens a screen that plays the recording and shows its whole transcript; Back returns to the surface it was opened from; a memo whose audio hasn't synced yet, and one that has no transcript yet, each say so instead of rendering an empty panel.

**Code complete** (`typecheck`/`lint` green; cargo 221 / bun 88 / jest 79 pass) and **GUI-unverified** — see docs/records/KNOWN_ISSUES.md § v0.18 and `docs/records/user_test.md` § v0.18. Plan: `docs/plans/v0.18-memo-view.md`.

A whole-app adversarial pass ran after the suite was green (docs/records/KNOWN_ISSUES.md § "v0.18 — post-implementation stress test"). Three fixes landed out of it, only one of them in v0.18's own code:

- [x] `PUT /attachments/:id` path traversal — client-supplied `id` and `Content-Type` subtype both reached `vault.join` unvalidated; arbitrary file write outside the Vault for anyone holding the API token. Allowlisted via `is_safe_component` + regression test
- [x] `["attachments"]` was invalidated by nothing in the app — stale audio/inline images until a window blur/focus. Added to `invalidateObjectViews` **and** given the 15s poll (a mobile push fires no local mutation to invalidate on)
- [x] `put_with_id_core` missing `create_dir_all`, unlike its two siblings

---

## v0.18.1 — Link capture (mobile, and desktop parity)

**Goal:** a link you send yourself is a Bookmark, on both devices, with whatever you said about it kept.

Mobile's Capture Stream had no URL detection at all — `onSendText` created `type: 'note'` unconditionally, so every link became a Note whose body was a URL string, invisible to the Bookmark card and to v0.17.2's preview fetch. Desktop *had* detection, but its rule was `/^https?:\/\/\S+$/`: a link with any words around it ("see this <url>") fell through to a Note there too.

- [x] `packages/shared/src/link-capture.ts` — `parseLinkCapture(text)` → `{ url, comment }` or null. Shared for the same reason `duration.ts` is: the two apps must not disagree about what a link message *is*. 10 unit tests
- [x] The comment goes to **`objects.title`** (user-owned), the URL to `content`. A card then reads *your* words → the fetched `ai_title` (v0.17.2) → the raw URL, so a comment and a link preview compose instead of fighting
- [x] Mobile `onSendText` branches to `type: 'bookmark'`; desktop `inbox-paste.ts` uses the same parser (its local regex deleted)
- [x] Mobile bookmark detail view: read-only URL + **Open link**. It previously fell through the "any non-JSON string is plain text" branch and handed the URL to tentap as **editable prose** — a papercut while links were desktop-only, the default outcome once the phone starts making them
- [x] Composes with v0.17.2 for free: a link pushed from the phone arrives with no `ai_title`, so the desktop's `enqueue_enrichment` queues `fetch_link_preview` — send a link from the phone, it comes back with a title and cached thumbnail

**Deliberately not done:** a distinct comment *field*. That needs `object_ext_bookmark` (+ desktop migration 0008 + mobile MIGRATION_8 in the same release), which is the same cost that deferred `og:description` in v0.17.2 — and `title` renders correctly today in the mobile bubble, the desktop card, search, and Timeline. Graduating later is a data move, not a redesign. See docs/records/KNOWN_ISSUES.md § v0.18.1.

**Exit criteria:** sending `great thread https://…` from the phone produces a Bookmark whose card reads "great thread" over the URL, which opens in the browser from both apps and picks up a preview on the next desktop sync; sending prose still produces a Note.

**Code complete** (`typecheck`/`lint` green; cargo 229 / bun 98 / jest 79) and **GUI-unverified on both apps** — see docs/records/KNOWN_ISSUES.md § v0.18.1, `docs/records/user_test.md` § v0.18.1, `docs/records/mobile_test.md` § v0.18.1.

---

## v0.18.2 — Bookmark comments (both apps) + mobile keyboard fix

**Goal (correction):** v0.18.1 stored a link's comment in `objects.title`. That was wrong — a comment is an *observation about* the link, not its name, and the two have to coexist and be shown side by side. This gives it a real field on both apps.

- [x] Migration `0008_bookmark_comment.sql` (`user_version` 7 → 8) + mobile `MIGRATION_8` in the **same release**. `object_ext_bookmark(object_id PK → objects ON DELETE CASCADE, comment)`, following the `object_ext_task`/`_contact`/`_canvas` pattern — Trash-purge and restore work with no new code
- [x] **Cheap, unlike 0007:** it only CREATEs a table. No rebuild ⇒ none of that migration's rowid/FTS/trigger/cascade landmines. A future `og:description` is one `ALTER TABLE … ADD COLUMN` here, which is exactly why it is a table and not a column on `objects`
- [x] `BookmarkExt`/`extBookmark` on the shared type; `IncomingObject.comment` on the push, COALESCE-don't-clobber like `duration_ms`
- [x] Attached on **every** read path that renders a bookmark — `fetch_one`, `list_canvas_objects_core`, `list_since_core` — not sync-pull-only. That narrowing is precisely the bug v0.17's stress test found (a task checkbox that could never draw ticked)
- [x] Desktop: comment on the card (left rule, own colour) + an editable box in the Inspector, saved on blur. Mobile: same on the Stream bubble and the link detail screen
- [x] `title` goes back to null at capture, so v0.17.2's fetched og:title fills `ai_title` and the display chain is `title ?? aiTitle ?? url` **plus** a separate comment — they compose instead of competing
- [x] **Mobile keyboard fix (separate bug):** the Stream had no keyboard handling at all, so the input bar — and with it the camera/photo/mic buttons — sat under the keyboard. It used to work by accident via Android's `adjustResize`; Expo SDK 54+ enforces edge-to-edge, where the window no longer resizes. Now an explicit `KeyboardAvoidingView` with the tab-bar height as its offset

**Exit criteria:** a link sent from either app keeps your remark in its own field, visible beside the link on the card/bubble and editable on both; renaming the link does not touch the comment and fetching a preview does not either; typing in the Stream keeps the input bar and its attach buttons above the keyboard.

**Code complete** (`typecheck`/`lint` green; cargo 231 / bun 98 / jest 82) and **GUI-unverified on both apps**, with no Android device attached — see docs/records/KNOWN_ISSUES.md § v0.18.2.

---

## v1.0 — Polish & stabilization

**Goal:** daily-driver quality.

- [ ] Swap-test the documented fallback models (Moondream2/LFM2/etc.) against the defaults; confirm the model-slot abstraction actually makes swapping painless
- [ ] Performance pass given the 16GB RAM constraint — confirm batch jobs load/unload models rather than staying resident
- [ ] Backup/restore drill: actually restore from the external SSD once, end to end
- [ ] Revisit anything marked "flag" above (e.g. desktop OCR story)
- [x] iOS feasibility re-check (still far-future, per ADR-0011 — not scoped for v1.0) — feasibility re-checked 2026-07-20, plan parked at `docs/plans/ios-eas-lane.md` (deferred: Android not soak-tested, no Mac for on-device debugging, single friend-tester utility vs. $99 + attention cost)

**Exit criteria:** this is your actual daily note-taking, canvas, and voice-memo tool — no more parallel use of Apple Notes/Obsidian/Excalidraw needed.

---

## v0.18.3 — Paste dedupe + no-stack card placement

**Goal:** two reported papercuts on the same surface. Ctrl+V on a link you already
have made another copy of it, every time you pressed it; and every create path
spawned at one point, so new cards buried the ones already there.

- [x] **Spiral placement** (`apps/desktop/src/lib/spawn.ts`, pure + unit-tested): a
  create/paste starts at the viewport centre and, if a card is already there, walks
  outward on a card-sized grid to the nearest free slot. Nearest-first (axes before
  diagonals), so a card still lands where you're looking; self-healing, because the
  occupied set is recomputed per spawn — drag a pile apart and the next card drops
  into the hole
- [x] `useSpawnPoint` remembers the last 10 seconds of spawn points, because `cards`
  comes from a React-Query cache that only catches up after the create round-trips —
  without it three fast Ctrl+V presses each see the same "empty" board and pick the
  same slot, which is the bug wearing a hat
- [x] Wired through **every** create path on both canvases (note, drawing, todo, file
  picker, bookmark, nested canvas, paste) plus the off-canvas fallbacks in `App.tsx`
  and `Notes.tsx`, which were `100 + Math.random()*120` — a 120px box for 240×160
  cards, i.e. "random" that overlapped every time. **Box creation is deliberately
  unchanged**: a Collection box is a 480×360 container you place, not a card
- [x] **Link dedupe on paste:** `linkKey`/`sameLink` in `packages/shared` (beside
  `parseLinkCapture` — the phone will want the same answer), folding scheme,
  `www.`, case, default port, trailing slash and `#fragment`. The query string is
  **not** folded: `?v=abc` is a YouTube video's identity and `?page=2` is a different
  page, and wrongly merging two links loses data silently while keeping two is
  visible and one drag from fixed
- [x] Scope is **the canvas, not the vault** (two canvases are two workspaces; a
  reference link belongs on both), read live rather than from the screen's cache so a
  card the phone just pushed still counts
- [x] A duplicate paste creates nothing, pans to the existing card and pulses it
  (`CanvasSurface.revealCard`) — "nothing happened" would read as broken
- [x] A duplicate paste that carries **new words** updates the existing Bookmark's
  `object_ext_bookmark.comment` (undoable), which is the one thing re-pasting a link
  you already have can usefully mean
- [x] The duplicate branch **must not** push the delete-undo every other paste
  pushes: `result.id` is a card the user has had for weeks, and Ctrl+Z after a
  refused paste soft-deleting it is exactly the silent loss undo exists to prevent

**Deliberately not done:** image/note dedupe (a pasted image needs a content hash;
identical prose pasted twice is plausible intent), dedupe on the phone's capture
(shared `sameLink` is ready for it), and dedupe in the manual Add-bookmark dialog —
typing a URL by hand is an explicit act.

**Exit criteria:** three Ctrl+N presses give three visible cards; pasting the same
link twice gives one card and a toast that points at it; pasting it again with a
remark annotates that card; Ctrl+Z after a refused paste never removes anything.

**Code complete** (`typecheck`/`lint` green; cargo 231 / bun 108 / jest 82) and
**GUI-unverified** — see docs/records/KNOWN_ISSUES.md § v0.18.3, `docs/records/user_test.md` § v0.18.3.

---

## v0.18.4 — Collection boxes shrink when members leave

**Goal:** the missing inverse of v0.15.3's auto-grow. `ensure_box_fits` was grow-only
and ran on every member-**add** path; nothing at all ran on removal, and
`assign_to_collection_core` didn't even read which Collection an Object was leaving.
So a box that had held twelve cards stayed twelve-cards big after you emptied it.

- [x] `compact_box` (`commands/canvas.rs`), the mirror of `ensure_box_fits`: re-pack a
  box around what is *left* in it
- [x] **Re-grids the remaining unpinned members first** (user's call), so holes left by
  the removed cards close and the box can genuinely shrink rather than just trim. Only
  unpinned ones move — dragging a card into a box always pins it (ADR-0002/D7), so in a
  hand-filed box this step is a no-op and nothing moves under you
- [x] Columns derived from the box's own current width, then narrowed to the member
  count (`capacity.min(n)`) — that is what lets a box lose **width**, not just height.
  Same derivation as `ensure_box_fits`'s `cols`, so a remove-then-add pair can't
  oscillate
- [x] Floor of `MIN_BOX_W`×`MIN_BOX_H` (480×360, `sync/config.rs`) — an emptied box
  reads as a fresh empty box and stays a drop target. Must stay in step with
  `Board.tsx`'s `BOX_W`/`BOX_H`
- [x] `x`/`y` still never move (D10), and it stays Inbox-scoped (v0.17 §7.2/D14): a
  Custom Canvas child sharing the Collection is neither re-gridded into the box nor
  allowed to hold it open
- [x] Called from every removal path: `assign_to_collection_core` (which now reads the
  **previous** membership — drag-out, Move-to, File-as all route through it) and
  `delete_object_core` (trash, deduped across a recursive canvas delete)
- [x] `restore_object_core` grows the box back via `ensure_box_fits`, so Restore and
  Ctrl+Z on a delete don't drop a card into a box too small to hold it
- [x] `ensure_box_fits` refactored onto the two helpers it now shares with
  `compact_box` (`box_bounds`, `member_extent`) — the grow and shrink paths must agree
  on what "a member sticks out this far" means
- [x] Board's `onCardMoved` invalidates on a membership change: the Collections query
  has no poll of its own, so the re-pack was landing in SQLite and never reaching the
  screen

**Deliberately not done:** compaction inside Sync's `materialize` (it already re-grids
and grows every box it touches on the same pass), and any change to who may resize a
box — there is still no manual resize handle, which is exactly why auto-shrink is safe
here.

**Exit criteria:** drag 6 of 8 cards out of a box and it re-packs to one row of two;
empty it completely and it becomes a 480×360 empty box; a card you hand-placed in a
corner keeps both its position and the box's size; trash a member and Ctrl+Z, and the
box is back where it was.

**Code complete** (`typecheck`/`lint`/`clippy` green; cargo 242 / bun 108 / jest 82)
and **GUI-unverified** — see docs/records/KNOWN_ISSUES.md § v0.18.4, `docs/records/user_test.md` § v0.18.4.

---

## v0.19 — A box owns its layout (ADR-0023)

**Goal:** v0.18.4's auto-shrink didn't work in the app, and the reason was conceptual,
not a bug in the arithmetic. Both it and v0.15.3's auto-grow read `objects.pinned` as
"the user owns this card's position" — but `pinned` means "Sync must not re-file this
Object" (ADR-0002/D7), and **every** card dropped into a box is pinned. A hand-filled
box was therefore full of cards it was forbidden to arrange: dropping one in left it
wherever the pointer released, and removing one re-packed nothing.

- [x] **Migration 0009** (`user_version` 8 → 9): `objects.box_placed`. A plain
  `ALTER TABLE … ADD COLUMN`, so none of 0007's rebuild hazards apply. Desktop-only —
  a box is an Inbox rendering (D14), mobile has no canvas, and this never crosses the
  sync payload, so unlike v0.18.2's `comment` there is no matching mobile migration
- [x] **The split (ADR-0023):** `pinned` = membership (unchanged), `box_placed` =
  position inside the box. A dropped card is `pinned = 1, box_placed = 0` — yours by
  membership, the box's by layout, which is the combination one flag couldn't express
- [x] Dragging a card to a spot **inside the box it already belongs to** sets
  `box_placed = 1`; the box then sizes around it and never moves it again. Inferred in
  `update_object_position` rather than passed in by the caller, so every surface that
  moves a card gets the rule for free. Leaving the box clears the claim
- [x] **`compact_box` now runs on add as well as remove** — a box that can only grow is
  a high-water mark, not a container. Same call, same rules, both directions
- [x] **`grid_shape(n)`:** the column/row split whose resulting **box** is closest to
  square, brute-forced over every column count (a box holds tens of cards, so exact
  beats a `sqrt` approximation with edge cases). Cells are 300×200, so "square" is not
  "equal rows and columns": 2 cards stack (480×488) rather than sitting side by side
  (648×360). The box is sized to the grid, not the grid fitted to the box — that
  inversion is what lets a box lose **width**
- [x] **A box claims a card by overlap, not by its centre** (`hitTestBoxByOverlap`,
  `BOX_CLAIM_FRACTION = 1/8`). A card three-quarters inside a box that refused to file
  read as the box being broken. Used by the drag path and the create/paste path, so
  "drag onto a box" and "create over a box" agree about the same spot
- [x] `ensure_box_fits` survives as the **grow-only** path for callers that must not
  re-arrange: mobile push, import approval, Insight actions, Sync's `materialize`
- [x] 20 new/updated tests (cargo 251, bun 114): `grid_shape` is checked
  exhaustively — for every count up to 40, no other column split is squarer

**Deliberately not done:** unifying Sync's `materialize` with `grid_shape` (it keeps
its own fixed 4-column layout and grow-only sizing), and any manual box resize handle —
there still isn't one, which is exactly what makes automatic sizing safe.

**Migration note:** existing boxes **re-flow once**. 0009 backfills `box_placed = 0`
for every row; backfilling `1` to preserve appearances would reproduce this bug
permanently for every box that exists today. No card leaves its box and nothing is
deleted — see docs/records/KNOWN_ISSUES.md § v0.19.

**Exit criteria:** drop a card into a box and it snaps into the grid while the box
re-shapes around it; drag it to a corner of that box and it stays there through every
later add and removal; a box tends toward square rather than into a strip; a card an
eighth inside a box files into it.

**Code complete** (`typecheck`/`lint`/`clippy` green; cargo 251 / bun 114 / jest 82)
and **GUI-unverified** — see docs/records/KNOWN_ISSUES.md § v0.19, `docs/records/user_test.md` § v0.19.

---

## v0.19.1 — Box layout, corrected (ADR-0023 revised)

**Goal:** v0.19 shipped a box that laid itself out, and the user rejected two of its
three rules on sight. This keeps the split that was right and replaces the rest.

**What was wrong:**
- **A drag froze a card forever.** v0.19 marked a card "placed" whenever a drag ended
  inside its own box. Dragging is how you move a card, not how you make a permanent,
  invisible decision about it. *"only when i pin a card should this happen inside a
  container"*
- **The box was much bigger than its cards.** Sizing used Sync's 300×200 canvas cell
  for a 240×~110 card, and floored at 480×360 — so a box holding one note was sized
  for four and roughly 40% of it was dead space
- **The square rule produced odd shapes.** Two cards stacked vertically; a box's
  proportions changed every time the count did

**What it does now:**

- [x] **Pinning is the only hold.** `box_placed` is written by `set_pinned` and nothing
  else. A plain drag inside a box makes no claim — it only grows the box if the card
  now sticks out (grow-only, so nothing else moves). The next layout pass returns an
  unpinned card to the grid
- [x] **One control, honest labels.** For a card in a box the menu reads "Pin in place
  (keep this spot)" / "Un-pin (let the box arrange it)", and the pin glyph on the card
  reads `boxPlaced` — every filed card is `pinned` (membership), so showing that would
  put a pin on every card in every box and mean nothing
- [x] **Rows, not squares:** cards fill a row up to `MAX_COLS` (4) and wrap. Width is
  predictable instead of oscillating with the count
- [x] **The box hugs its cards:** real `CARD_W` (240) + `CARD_GAP` (20), per-type
  `nominal_card_h` (image 250, bookmark 220, drawing/canvas 200, note 120, task 100),
  rows as tall as their tallest card. Floor is one card's footprint (288×208, was
  480×360). `CELL_W`/`CELL_H` now apply only to loose Objects on open canvas
- [x] **One layout engine.** Sync's `materialize` no longer grids boxes itself — it
  calls `layout_box` like everything else, closing the "two layout engines on the same
  boxes" item from KNOWN_ISSUES § v0.19. It keeps its cursor for *placing* a new box,
  which is a different question from how big the box is
- [x] `place_object_in_box_core` (Move-to / File-as) is now one `layout_box` call
  instead of its own slot arithmetic — the third engine, quietly retired
- [x] `ensure_box_fits` survives as the deliberately conservative path: grow-only,
  moves nothing, for events the user didn't perform on the canvas (mobile push, import
  approval, Insight actions, a plain drag)
- [x] 20 layout tests rewritten around the new engine; the six that encoded the old
  cell arithmetic updated rather than deleted. cargo 248 / bun 114 / jest 82

**Deliberately not done:** measuring real card heights (the client knows them, the
server doesn't — `nominal_card_h` rounds up per type instead), and any manual box
resize handle.

**Exit criteria:** a box is visibly the size of what it holds; dropping a card in
tidies the box without freezing anything; dragging a card inside a box changes nothing
permanent; pinning a card holds it exactly where it is and the box works around it;
Sync leaves boxes in the same shape a drag-and-drop would.

**Code complete** (`typecheck`/`lint`/`clippy` green; cargo 248 / bun 114 / jest 82)
and **GUI-unverified** — see docs/records/KNOWN_ISSUES.md § v0.19.1, `docs/records/user_test.md` § v0.19.1.

---

## v0.19.2 — Mobile composer + a pausable recorder

**Goal:** three things the user hit on the phone's Stream, all in the capture bar.

- [x] **The keyboard gap.** `keyboardVerticalOffset` on the Stream's
  `KeyboardAvoidingView` was `TAB_BAR_HEIGHT`; it is now 0. KAV's padding reduces to
  `keyboardHeight - tabBar + offset`, and its `frame` is the view's own onLayout box —
  already excluding the tab bar — so any non-zero offset was surplus, showing up as a
  tab-bar-sized black band between the composer and the keyboard. The algebra is
  written out at the call site so the sign doesn't get flipped back
- [x] **The clipped caret.** The pill is now a wrapper `View`; the `TextInput` inside
  carries no vertical padding, `includeFontPadding: false` and an explicit
  `lineHeight`. Android draws the caret over the full line box *including* font
  padding, so `py-2` on a multiline input made a caret taller than the pill's inner
  height. `minHeight: 44` / `maxHeight: 120` replace `max-h-24`
- [x] **Composer colors.** The bar is `bg-card`, not `bg-background`: in the dark theme
  `--border` is `#201e18` on a `#111111` ground, a divider you cannot see, so the
  composer read as an unbounded continuation of the list. The pill takes
  `border-input` (`#484848`) — the one token in the palette meant to outline a field —
  and the caret/selection take `--primary` instead of Android's stock teal
- [x] **Pause/resume while recording.** The bar becomes a transport for the duration of
  a capture: discard (X), elapsed time, a live level meter off the amplitudes the
  recorder was already producing, pause/resume, stop. `useMemoRecorder` had `pause`,
  `resume` and `cancel` since v0.11 with nothing wired to them
- [x] **The `isRecording` trap.** audio-studio's reducer sets
  `{isPaused: true, isRecording: false}` on pause, so the old `recorder.isRecording`
  test would have dropped back to the idle mic button mid-pause and started a *second*
  recording. The strip keys off `isRecording || isPaused`
- [x] `stop` and `cancel` un-pause before finalising — stopping straight from a paused
  recorder isn't a transition audio-studio documents
- [x] **Finalisation is de-duped** (fix, after device testing). A double-tap on stop
  threw *"FileSystemFile.move ... Destination already exists"* and lost the memo:
  audio-studio de-dupes the native stop and hands both callers the identical `rec`,
  but nothing de-duped the file moves that follow. `finalizeRef` in `useMemoRecorder`
  now makes a second caller join the first; `moveOnce` treats "destination exists,
  source gone" as success; and the strip disables + dims while writing to disk

**Scope:** `apps/mobile` only. No schema change, no migration, no desktop change, no
new dependency. Search and Browse have the same untested keyboard question and were
deliberately left alone (`docs/records/mobile_test.md` § v0.19.2 asks about them).

**Exit criteria:** the composer sits directly on the keyboard with no band between
them; the caret is visibly inset in the pill and on-palette; the composer reads as a
distinct surface in the dark theme; a recording can be paused, resumed and finished as
one memo, and discarded without creating an Object.

**Code complete** (`typecheck`/`lint` green; jest 82) and **GUI-unverified** — no
Android device has been attached in any environment since v0.11. See docs/records/KNOWN_ISSUES.md
§ v0.19.2, `docs/records/mobile_test.md` § v0.19.2.

---

## v0.19.3 — Sync status as a dot

**Goal:** the Stream carried a permanently-parked red banner ("Sync failed — tap for
details") in a full row under the header. A strip that is always there stops being
read, and it spent a row of the capture surface on one word.

- [x] **A dot beside the title**, not a banner. `components/stream/SyncStatusDot.tsx`,
  slotted into `TabHeader`'s new `accessory` prop. The banner row is gone
- [x] **Five states, four colors:** blue `syncing` · red `failed` · amber `pending`
  (queued, last run was clean) · green `ok` · grey `never`. Amber is the state the
  request didn't name — a green dot while twelve captures sit unsent would be a lie
- [x] **`--info` joins the palette** (`packages/shared/src/tokens.ts`, both themes,
  `bun run tokens` regenerated). The warm-taupe palette had nothing that reads as
  "working, wait"; `warn` and `success` already mean something else. Desktop has no
  consumer yet, but the token is generated for both apps
- [x] **The blue dot breathes, the others don't.** At 10px a static blue dot is
  indistinguishable from a static green one; motion is what "in progress" means
- [x] **"Syncing now" is observable at all.** `runSync` already coalesced overlapping
  triggers into one promise but nothing could see it. `subscribeSyncActivity` +
  `isSyncing` (a `useSyncExternalStore` pair, `hooks/use-sync-activity.ts`) — a
  subscription, not a poll, because most runs finish well inside the status query's
  4s refetch and would otherwise never show as blue
- [x] **Tap opens the detail sheet:** last attempt as "3m ago", how many items are
  waiting **split into notes vs files** (`countPendingBreakdown` — a large attachment
  on a slow link and a broken connection look identical when summed), the last error
  verbatim and selectable, and a **Sync now** button
- [x] `deriveSyncHealth` is pure and unit-tested (9 new cases, jest 82 → 91) — the
  precedence is the part with actual judgement in it: `syncing` outranks a stale
  failure, and an error outranks the backlog it caused

**Exit criteria:** the Stream's header row is the only chrome above the list; the dot
tells you the state at a glance and the sheet answers "why" without leaving the tab.

**Code complete** (`typecheck`/`lint` green; `tokens:check` ok; jest 91 / bun 114) and
**GUI-unverified** — see docs/records/KNOWN_ISSUES.md § v0.19.3, `docs/records/mobile_test.md` § v0.19.3.

## v0.19.4 — Filing is not pinning (ADR-0024)

The reported bug: *"if the user moves any object in the main inbox canvas it will
never be added to sync ever again... this renders the 'pin here' completely useless."*

Root cause: `objects.pinned` answered two different questions with one bit — "who
chose this Object's Collection?" and "may Sync look at this Object at all?" — and
every manual gesture wrote it. So no one could claim a Collection without also banning
the AI, and the explicit Pin control asserted nothing that hadn't already happened by
accident.

- [x] **`pinned` now means one thing: the user pressed Pin.** `set_pinned` is its only
  writer, in the whole codebase. It excludes the Object from Sync entirely — re-filing,
  re-layout and tag suggestions
- [x] **`objects.filed_by_user` (migration 0010)** carries the membership claim. Set by
  every filing path (canvas drop, Folder move, File as Collection, Import Review
  approval); blocks re-filing and **nothing else** — the Object still feeds centroids,
  still gets tag suggestions, still gets arranged by its box
- [x] **Dragging a card out of a box returns it to Sync.** `filed_by_user` follows the
  membership exactly, so clearing a Collection releases the card instead of stranding
  it `pinned = 1` with nowhere to live. This is the headline fix
- [x] **Tag edits no longer pin.** Curating tags was opting Objects out of AI filing
  forever, warned only by a toast reading "Tag added · pinned"
- [x] **`object_tag_optouts` (migration 0010)** replaces the pin that protected a
  deleted tag: `remove_tag` records the (object, tag) pair and `sync::insert_ai_tag` —
  now the single write path for every `source='ai'` tag — skips it. Re-adding by hand
  lifts it. Without this, deleting a tag would just invite the next pass to re-add it
- [x] **The mobile-draft tag wipe is scoped to `source <> 'user'`.** v0.12 D5's
  unscoped `DELETE FROM object_tags` was only safe because tagging used to pin; it
  would now destroy tags typed by hand onto a voice memo
- [x] **Approving an Import Review files rather than pins** — an imported batch is
  exactly the population that wants tag suggestions
- [x] **Two off switches for tag suggestions on filed Objects**, ANDed and both
  defaulting on: `VaultConfig.suggest_tags_for_filed` (Settings) and
  `collections.suggest_tags` (Folder right-click → "Stop suggesting tags here")
- [x] **Migration 0010 backfills `pinned = box_placed`.** Since ADR-0023 `box_placed`
  has had exactly one writer, so it is the only durable record of an *explicit* human
  pin — filed cards keep their box and rejoin Sync, tag-pinned and stranded Objects
  are freed
- [x] Docs: ADR-0024 written; CONTEXT.md gains **Filing** and **Tag opt-out** and
  rewrites **Pinning**; IMPLEMENTATION_PLAN.md schema amended

**Exit criteria:** filing, tagging and moving an Object are all reversible and none of
them costs you Sync; Pin is the only thing that does, and it is the only thing that
claims to.

**Code complete** (`typecheck`/`lint`/clippy green; cargo 258 / bun 114 / jest 91) and
**GUI-unverified** — see docs/records/KNOWN_ISSUES.md § v0.19.4, `docs/records/user_test.md` § v0.19.4.

---

## v0.19.5 — The silent drain (ADR-0025)

*Reported as "sync isn't creating containers, and this note never got tagged". It
wasn't the clustering. Sync had been structurally blind to two thirds of the vault
for ten days, and every layer under it was returning `Ok`.*

What the vault actually contained on 2026-07-29: 21 Objects, **7** text embeddings —
all of them from the original 07-19 import — and 15 `embed_text` jobs `pending` since.
`algorithmic_pass` INNER JOINs `object_embeddings_text`, so those 14 Objects were not
merely unclustered; they were absent from the query. `suggest_tags_pass_scoped` joins
the same table, which is the whole of the "untagged note" half of the report.

Underneath: **twelve orphaned `llama-server.exe` processes**, one per app launch since
07-25, the oldest still holding `127.0.0.1:51737`. Every launch after it spawned a
child that could not bind, then asked `/health`, then believed the orphan.

- [x] **`INSERT OR REPLACE` never worked on a `vec0` table — the actual blocker.**
  sqlite-vec does not honour SQLite's conflict-resolution clause, so the statement
  behaves as a plain `INSERT` and fails with `UNIQUE constraint failed ... primary
  key`. **Re-embedding an Object that already had an embedding has therefore never
  succeeded, in any release since v0.4.** Edit a note → the D9 hash guard enqueues a
  fresh `embed_text` job → that job sits at the head of the claim queue → its write
  fails → `?` aborted the whole drain. All three vec0 writers (text, image, tag) now
  delete-then-insert via `write_vec_row`
- [x] **One job's failure is that job's failure.** The per-row writes in the embed
  phase were `?`, so a single un-writable embedding left the other 14 jobs in the
  batch unmarked *and* skipped phases 1b–5 entirely — which is why 12 `title_summary`,
  1 `caption`, 1 `embed_image`, 1 `insight_scan` and 1 `purge_trash` job had also been
  stuck since 07-19. Failures now mark that job and continue; a `seen` set stops the
  re-claim loop that the old abort was accidentally preventing
- [x] **`models_host::supervisor::LlamaServer`** — one supervisor for all three model
  slots (embedding/generative/captioning), replacing three copies of the same unsafe
  `ensure_started`. ADR-0025's three rules: never spawn onto a port we could not bind
  (`pick_port` falls back to ephemeral), a health `200` counts only while `try_wait()`
  says our own child is alive, and every kill is bounded
- [x] **Startup orphan sweep** — `sweep_orphans` reaps leftover llama-servers by exact
  executable path. `kill_on_drop` misses a crash or a force-quit; ten days of that is
  where twelve processes came from
- [x] **`jobs::FlagGuard`** — the `draining` flag now releases on every exit path
  including panic and cancellation. It used to be cleared on the line *after* the
  drain, so one wedged pass disabled all background work for the rest of the session
  and made every later Sync a sub-second no-op
- [x] **A drain timeout** (`DRAIN_TIMEOUT_MS`, 10 min) as a backstop; cancelled jobs
  stay `pending` and retry
- [x] **`SyncSummary.awaiting_embedding`** — the count of Inbox Objects the pass could
  not see. Without it, `embedded: 0 · 0 loose · 0 new` reads identically to a clean
  idle vault, which is exactly how this hid. Shown in the Board's toast when non-zero
- [x] **Voice Memo transcripts are flattened before embedding.** Since v0.18 a memo's
  `content` is phone-written Tiptap JSON; `embed_input_for` was passing it raw, so the
  embedder saw `{"type":"doc","content":[...]}` instead of the words

**Exit criteria:** an Object can be re-embedded; one bad job cannot starve the queue
or the phases behind it; an orphaned model process cannot take a slot out of service;
a drain that dies cannot disable the next one; and a Sync that couldn't see your cards
says so. Verified: cargo 267 / bun 114 / jest 91, typecheck + lint + clippy green.

**Not verified:** the end-to-end recovery on the real vault — the 15 stuck jobs
draining, embeddings appearing, and a Collection forming out of the tesseract memos.
That needs the app relaunched against `D:\Tesseract Vault`. See `docs/records/user_test.md`
§ v0.19.5.

---

## v0.19.6 — Similarity that means something

*Reported as "everything is suddenly getting the same hackerhut tags irrespective of it
being a note, a link or a voice memo, and none of it is even related to the hackerhut
box — the tesseract box isn't even being made". v0.19.5 unblocked the pipeline; this is
what the pipeline turned out to be saying once it could speak.*

Both halves of that report are one measurement. With all 21 Objects finally embedded,
the **raw** pairwise cosine distribution over the real Vault is median **0.467**, p75
**0.542** — EmbeddingGemma puts a large common-mode component in every vector, so two
documents with nothing to do with each other still score ~0.47. The four Tesseract
Objects that should have formed a box scored **0.525–0.714**: real signal, sitting
*inside* the noise band. No threshold can separate those two populations, which is why
`DBSCAN_EPS = 0.35` found nothing and `ASSIGN_THRESHOLD = 0.60` was one job-hunting
bookmark (0.635 against a project centroid) away from filing it into the wrong box.

- [x] **Mean-centred similarity** (`sync::mean_center`) — subtract the corpus mean from
  every vector and renormalise, once per pass, before centroids/assignment/DBSCAN all
  read it. The classic "all-but-the-top" preprocessing step. Measured on the same 21
  Objects: unrelated pairs drop to median **−0.106**, p75 **0.040**; the Tesseract group
  holds **0.250–0.508**. The signal didn't get stronger — the floor got removed
- [x] **Both constants re-measured in the new space, not converted** — `ASSIGN_THRESHOLD`
  0.60 → **0.35** (centred, the HackerHut Collection's real members sit at +0.577..+0.723
  and every outsider is *negative*, worst −0.219: ~0.55 of margin on both sides) and
  `DBSCAN_EPS` 0.35 → **0.70**. The eps value is a swept optimum with its failure modes
  bracketing it: at 0.65 the target group under-clusters to 3 of 4 members, at 0.75 a
  junk cluster appears (`Goal Setting` + `Power Rangers` + `Remote Job Sites`). 0.70 was
  the only value that recovered the whole real group and produced nothing else
- [x] **The tag shortlist is now actually short** (`tag_shortlist_len`) — `TAG_TOP_K = 15`
  against a 20-tag vocabulary handed the model **75% of every tag in the Vault** under
  the heading "Existing tags nearest to this note", which necessarily included every tag
  of the one big Collection. That is the whole of "everything is getting the same
  hackerhut tags": a bookmark called *Creative Problem-Solving Demo* came back tagged
  `hh-essentials, social-network, hackerhut`. The list is now capped at `TAG_TOP_K` **and**
  at a third of the vocabulary (`TAG_SHORTLIST_DIVISOR`), whichever is tighter
- [x] **A relevance floor under the shortlist** (`TAG_MIN_SIM = 0.45`) — a cap alone still
  hands over the top 6 of 20 no matter how unrelated they are. An Object whose nearest
  tag is below the floor now gets an **empty** shortlist, which is the correct answer for
  something unlike anything filed so far. Deliberately raw cosine, not centred: it
  compares a *document* embedding against a *tag-name* embedding, and a mean computed
  over documents does not apply to the other population
- [x] **`strip_ai_tags_core(conn, scope)` generalised to the whole Vault**, plus a
  `retag_vault` command and a **"Rebuild AI tags"** card in Settings → Job queue. The
  forward fix does not repair existing damage: `TAG_SPARSE_THRESHOLD = 2` means an Object
  left carrying two wrong tags is excluded from re-tagging **forever**. `source='user'`
  and `source='import'` rows are never touched at either scope
- [x] Four `v0_19_6_*` tests: centring widens the margin between a real group and the
  baseline, centring survives a one-Object and a zero-Object corpus without NaNs, the
  shortlist is always a minority of the vocabulary, and the strip targets the Vault

**Exit criteria:** the four Tesseract Objects form a Collection on a plain Sync, and an
unrelated bookmark stops being handed the vocabulary of the largest box.

**Not verified:** any of it, on the real Vault. Every number above comes from read-only
probes run against `D:\Tesseract Vault` — the arithmetic is measured, the *outcome*
(a box appearing, better tags coming back from the generative model) is not. See
`docs/records/user_test.md` § v0.19.6. Suite: cargo 271 / bun 114 / jest 91, typecheck + lint + clippy
green.

**Expected side effect, not a regression:** `hackerhut_logo.png` scores only **+0.144**
against the HackerHut centroid once centred, under the 0.35 threshold, so the next Sync
will unfile it. Drag it back in once — that sets `filed_by_user` and it sticks
permanently (ADR-0024).

**Deferred with the measurement kept:** `docs/plans/tags-as-a-clustering-signal.md` —
using user Tags as a clustering signal, which CONTEXT.md's definition of a Collection has
implied the whole time. Deferred because the Vault has nine user tags and all nine are on
exactly one Object: it would have produced zero Collections and could not have fixed
this.

---

## v0.19.7 — Launch at startup, and staying alive (Windows first, ADR-0026)

*Plan: `docs/plans/launch-at-startup.md`. Not a convenience feature — since v0.10 the
desktop app **is** the backend (ADR-0009), and the REST server the phone syncs against
only exists while this process does. v0.19.3 built a status dot to make that backlog
visible; this phase attacks the two things that cause it.*

They are genuinely two, and either alone is undone by the other: **"I never opened
it"** (→ launch at login) and **"I closed the window at lunch"** (→ close to tray).
Autostart alone is undone by the first ✕, which is most days.

- [x] **A tray icon, built in this phase and not a later one** (D1) — Open and Quit
  in the menu, left-click restores. Every other decision here degrades without it:
  close-to-tray with no icon is an unkillable invisible process. **The tray is built
  before anything decides whether to show a window**, and `tray_ok` disarms *both*
  ways of withholding one: ✕ quits as usual, and a `--minimized` login launch shows
  the window anyway. (The first cut only guarded ✕ — a start-hidden launch with a
  failed tray would have left a process the user could not see, reach or quit, which
  is precisely what D1 exists to prevent. Caught in the post-build audit.)
- [x] **The tray menu can Run Sync** — added after the phase, on the same premise as
  the rest of it: if the app is useful with no window, a Sync you can only reach from
  the Board is a reason to open one. Reported by OS notification when the window is
  hidden and by a toast when it isn't, never both (`TraySyncResult.notified`), and it
  emits `tray-sync-finished` **either way** so an open Board doesn't keep rendering
  the pre-Sync canvas — every other Sync entry point invalidates the query cache from
  its own caller, and this one has none. The import-review gate (v0.13 D9) needs a
  dialog the tray can't show, so that error redirects to the window rather than
  silently overriding
- [x] **`close_to_tray`, default off** (D2) — ✕ hides the window; the REST server, the
  job drain and the model slots keep running. Off means the behaviour only ever
  appears because someone asked for it
- [x] **A one-time OS notification the first time ✕ hides** (D4) — it must be an OS
  notification, not a `toast()`: the window is already gone. Windows parks a new tray
  icon behind the overflow chevron, so without this, close-to-tray is
  indistinguishable from the app having vanished. Fires once, ever
  (`close_to_tray_notice_shown`)
- [x] **The tray's Quit is the same exit path as today's** (D5) — `app.exit(0)`, not a
  second teardown route. v0.19.5 exists because leaked `llama-server` processes
  accumulated one per launch
- [x] **The choice is asked once, at whichever moment comes first** (D2b, both
  halves) — a switch beside the Vault folder picker at first run, **and** a dialog the
  first time Phone sync is enabled. `close_to_tray_prompt_shown` guarantees exactly
  one of them ever fires; FirstRun sets it whichever way the switch was left, because
  the question was asked and "no" is an answer. Still ships off unless chosen — this
  changes *where the question is asked*, not what happens if it isn't answered. The
  second half exists because at first run `server_enabled` is still false, so "keep
  running so your phone can sync" describes a feature the user hasn't set up yet;
  enabling Phone sync is the moment that sentence becomes true. Declining (including
  Esc) records the answer, so "Not now" never means "ask me on every toggle"
- [x] **`tauri-plugin-autostart` v2**, `MacosLauncher::LaunchAgent`, `--minimized` arg
  (D6/D15), plus `autostart:default` in `capabilities/default.json` — without the
  grant the frontend calls fail at *runtime*, not at build, so there is a test for it
- [x] **Launch-at-startup is NOT a config field. The OS is the source of truth**
  (D7, **ADR-0026**) — Task Manager → Startup apps and System Settings → Login Items
  both flip it behind the app's back with no event to observe, so a mirrored bool
  would confidently display the wrong state. Settings re-reads `isEnabled()` on every
  mount. `close_to_tray`/`start_minimized` *are* config fields (D8): nothing outside
  Tesseract can change what ✕ does
- [x] **`start_minimized`** (D9/D10) — labelled "Start hidden in the tray", visible
  but disabled with a reason when autostart is off. `--minimized` only says the launch
  came from login; this preference decides whether the window is actually withheld
- [x] **Dev builds never register autostart** (D11) — the switch is disabled with a
  reason, and the startup self-heal is a no-op under `debug_assertions`. Otherwise a
  Run key points at `target\debug\desktop.exe` and outlives an uninstall of the real
  app
- [x] **Startup self-heal of the recorded path** (D12) — ADR-0018's updater replaces
  the binary; a per-user → per-machine install leaves a Run key pointing at nothing,
  and it fails *silently at boot*. Re-registers only when already enabled, so it can
  never re-enable what the user turned off
- [x] **`tauri-plugin-single-instance`** (D13) — registered first in the builder
  chain. Autostart makes "one from login, one double-clicked" routine, and two
  processes on one SQLite file each run `sweep_orphans` and kill the other's model
  subprocesses. The second instance focuses the first window and exits
- [x] **NSIS uninstall hook** (D14) — deletes both the `Run` value and its
  `StartupApproved` companion. Without it, uninstalling with autostart on leaves an
  error dialog at every login on a machine that no longer has the app
- [x] **`close_to_tray` is a Windows-only switch** (D17, revised at build time) — on
  macOS an app surviving its last window closing *is* the platform default, so the
  switch would be explaining the OS to its own users. The Rust side stays
  platform-agnostic; only the UI knows. Phase 3 decides what macOS does instead

**Corrected from the plan:** §6's 🔴 top risk said `auto-launch` reads the Run key only
and so could report "on" while Windows silently refused to launch. **It doesn't** —
0.5.0 ANDs the Run key against the `StartupApproved` flag and `enable()` writes the
approving value, so a Task Manager disable reads as off. The probe the plan declined
to build is not needed. Risk table amended in place.

**Exit criteria:** the app starts with the machine and stays running, there is always
an obvious way to bring the window back and an obvious way to actually quit, and the
switch reflects the real OS state including changes made outside the app.

**Phase 3 (macOS) is not in this release** and its arm is compiled but unverified
(D16) — an unsigned/un-notarized `.app` in a LaunchAgent is stopped by Gatekeeper at
login, which is ADR-0019 territory.

**Code complete** and **GUI-unverified** — none of this has been clicked, and the tray,
the notification, the reboot behaviour and the uninstall hook are all things only a
real install can settle. See docs/records/KNOWN_ISSUES.md § v0.19.7, `docs/records/user_test.md` § v0.19.7.

## v0.19.8 — A Canvas opens on its own content

*No plan file — a one-behaviour correction to `CanvasSurface` (v0.17 Commit A/B),
reported from use: the Inbox opened at the same coordinate and the same zoom every
time, regardless of where the cards actually were.*

- [x] **Arriving at a Canvas fits the view to everything on it** — every card and every
  Collection box on screen at once, centred, zoomed out as far as needed. The old
  behaviour was a hardcoded `{ x: 0, y: 0, zoom: 1 }` per mount, i.e. the **world
  origin** — which is a meaningful place only until the first card is dragged or Sync
  lays a box out. It fired on app launch, on every rail click back to the Inbox, and on
  every remount, which is why it read as "it snaps back"
- [x] **`fitView` / `contentBounds` are pure and unit-tested** (`lib/canvasView.ts`,
  `v0_19_8` tests) — bounds over cards *and* boxes, centred, `FIT_PADDING` on whichever
  axis binds, clamped to the surface's zoom range rather than escaping it, null for an
  empty canvas so the caller keeps the view it has
- [x] **It never zooms *in* past 1:1** — fitting out to show everything is the point;
  fitting in would blow one card up to fill the window. `maxZoom` is an opt-in override
- [x] **Card sizes are measured, not assumed** — `offsetWidth/offsetHeight` per rendered
  card (layout px, which the world's `scale()` doesn't affect), because a bookmark card
  with a thumbnail is several times a task's height. `data-card-id` is how a measured
  element maps back to its card
- [x] **The fit waits ~120ms for the load to settle** — cards and boxes come from two
  independent queries, so fitting to whichever landed first would frame half the canvas.
  Each arrival inside the window restarts the timer
- [x] **A resize re-fits, but only while the view is untouched** — the second-display /
  window-resize case. `viewAdjusted` is set by wheel-zoom, panning, `setView` and
  `revealCard`, and any of them retires the auto-fit for that mount: a deliberate look
  at one corner must survive a resize
- [x] **`fitToContent()` on `CanvasSurfaceHandle`**, and `autoFit` (default true) to opt
  out. Both Canvas screens get this from the shared surface — the Custom Canvas had the
  identical bug and needed no change of its own

**Exit criteria:** opening the Inbox — cold launch, rail click, or after a display
change — shows all of its cards, and nothing you deliberately panned or zoomed to is
taken away from you.

**GUI-unverified.** The arithmetic is unit-tested; that a real Inbox frames itself
correctly is `docs/records/user_test.md` § v0.19.8.

## v0.20 — The Folder view's front door (Quick Open)

*Plan: [`docs/plans/v0.20-folder-front-door.md`](docs/plans/v0.20-folder-front-door.md). Prompted by
a reference screenshot of a knowledge-base sidebar — a cascading tree with guide lines and counts,
and a main pane that leads with folder cards.*

- [x] **A root state: the Folder view now opens on "what have I got?"** — `Selection` gains
  `{ kind: "root" }` and it is the default. Since v0.8 the screen opened on `Unfiled`, so the
  first thing you ever saw was a list of the Objects you had **not** organised, and nothing in
  the app answered "what Collections do I have?". The root pane is the **Quick Open shelf and a
  Recent list** — deliberately *not* a grid of every Collection, because that is the sidebar
  tree's job and a second copy of it made the shelf the smaller half of a screen saying the same
  thing twice (D15). Unfiled is still the second row of the tree and still a drop target — only
  the default moved
- [x] **Only our own context menus open, anywhere** — `lib/native-menu.ts` cancels every
  `contextmenu` in the WebView (bubble phase: a capture-phase listener marks the event
  `defaultPrevented` before Radix's `composeEventHandlers` sees it, which silently disables every
  Radix menu in the app). `components/TextContextMenu.tsx` replaces the editing half for text
  fields and the note editor — Cut / Copy / Paste / Select all, with **Paste offered only when the
  clipboard actually holds text**, which is why `tauri-plugin-clipboard-manager` is now a
  dependency. The Notes sidebar gained the row menu it never had. **Spellcheck suggestions are
  gone and cannot be rebuilt in JS** — see KNOWN_ISSUES
- [x] **Quick Open: a user-ordered shelf of Collections** (`collections.quick_open_rank`,
  migration 0011) — right-click any folder, in the tree or as a card, to put it on the shelf;
  drag the cards to order it. `NULL` = not on the shelf, otherwise a **dense** 0-based position
- [x] **It is called Quick Open, not "Favourite", and that is a decision** (D2) — ADR-0024
  exists because Pinning and Filing were one flag and shouldn't have been. A fourth claim-word
  beside Pinning / Filing / Tag opt-out would read like a fifth thing Sync has to respect. Quick
  Open is about **access**: it says nothing to Sync, and it is scoped to a **Collection** where
  all three of those are scoped to an **Object**. New CONTEXT.md term, with `_Avoid_: Favourite,
  starred, pinned folder`
- [x] **Density is an invariant with one writer** (D5) — `densify_quick_open` is called by
  remove, by `delete_collection_core` **and** by `merge_collections_core`. Both of those
  `DELETE FROM collections`, which takes the rank with the row and leaves the survivors sparse.
  Nothing *looks* broken, because the `ORDER BY` still sorts — which is exactly why the tests
  assert rank **values** read straight off the column, not rendered order
- [x] **Reorder can't be a membership back door** (D6) — `reorder_quick_open` ignores ids that
  aren't already on the shelf, so a stale frontend list can't resurrect a deleted Collection;
  and a shelf member missing from a truncated payload keeps its membership rather than being
  silently dropped. Adding something already present is a no-op, so a double-click on the menu
  item can't quietly reorder the shelf (D7)
- [x] **Cards show what's inside, not just how many** — `list_collections_with_counts_core`
  gained a per-Collection `GROUP BY objects.type` beside its existing tag histogram, under the
  same `deleted_at IS NULL` guard, so `typeCounts` always sums to `memberCount`. Rendered with
  the same `TypeIcon`+count chip a Custom Canvas preview uses; `CanvasTypeCount` was renamed to
  a shared `TypeCount` rather than adding a second identical struct (D11)
- [x] **`row_to_collection`'s three callers consolidated onto `COLLECTION_COLS`** (D12) — the
  helper reads by **index**, so a caller that spells its own column list and forgets the new one
  fails at *runtime* with `InvalidColumnIndex`, not at compile time. There is now one place to
  add the eleventh column
- [x] **Two drags land on one card, kept apart by two mimes** (D9) — a Collection card is
  simultaneously a reorder source and a drop target for filing an Object. Shelf drags carry
  `application/x-tesseract-collection-id`; every filing target reads
  `application/x-tesseract-object-id` and finds it empty
- [x] **Sidebar chrome** — a client-side name filter (no query, no round trip), a collapse
  toggle that relocates into the content header, ＋ for a new folder, and CSS guide lines on
  the existing nested-row markup
- [x] **The tree stays flat, deliberately** (D1) — the reference's third level
  (`General Knowledge → Onboarding → Subfolder 1`) is folder-in-folder, which `CONTEXT.md`
  ("a Folder and a bordered Canvas box are both renderings of a **Collection**, not separate
  hierarchies"), v0.8 D1 and `IMPLEMENTATION_PLAN.md` all forbid. The guide lines are a
  legibility device over a flat tree, not a claim of nesting — CONTEXT.md now says so in its
  Relationships list so this isn't re-derived
- [x] **Mobile is not mirrored** (D13) — unlike v0.17's `objects` rebuild there is no shared
  table here; `apps/mobile/src/db/` has no `collections` at all

**Exit criteria:** the Folder view opens on a list of what you have, the folders you use are one
click away in an order you chose, that order survives a relaunch and a delete, and a card tells
you what kind of thing is inside it.

**Code complete** and **GUI-unverified.** `bun run test` is green (cargo 296 / bun 122 / jest 91,
nine new `v0_20_` tests) and typecheck / lint / `tokens:check` all pass — but that settles the
rank arithmetic and the type histogram, not the screen. Nothing here has been clicked. See
`docs/records/KNOWN_ISSUES.md` § v0.20, `docs/records/user_test.md` § v0.20.

## v0.20.1 — A deleted capture leaves a mark (mobile)

Deleting on the desktop used to erase the phone's record of the capture too. Every mobile list
filters `deleted_at IS NULL` and the tombstone step runs `DELETE FROM objects`, so a trashed or
purged capture vanished from the Capture Stream on the next pull with no marker of any kind —
indistinguishable, on the one surface where the phone is often the only witness, from a
recording that failed or a sync that dropped something.

- [x] **A Deletion Marker sits where the bubble was** (ADR-0027) — the Object Type's icon and
  "Deleted on desktop", in the capture's original chronological position, day separator included
- [x] **Trash and purge read differently** — a trashed capture adds "In Trash — restore on
  desktop" (ADR-0014's 15-day window, stated only while it is actually open); a purged one drops
  that line, because promising a restore for something that no longer exists is worse than saying
  nothing
- [x] **A restore on the desktop needs no mobile code** — `deleted_at = NULL` bumps `modified_at`,
  the row rides the next `?since=` pull, the marker becomes a live bubble again
- [x] **The marker survives the purge** (D4) — migration 9's mobile-only `stream_tombstones`
  `(object_id, type, created_at, purged_at)`, written in the tombstone sync step *immediately
  before* `hardDeleteObject`, since desktop's tombstone payload carries only the id and the purge
  time. **No FK to `objects`, deliberately**: `PRAGMA foreign_keys` is ON, so a cascade would
  delete the marker with the row it exists to outlive, and a non-cascading reference would abort
  the hard delete and wedge step 5 of every later sync. Asserted in `migrations.test.ts`
- [x] **A marker holds nothing of the Object** (D3) — no title, no transcript, no thumbnail, no
  tap target. Enforced at the query, not in the component: the two deleted-capture queries select
  `(id, type, created_at)` and `listCaptureStream` keeps its `deleted_at IS NULL` filter, so the
  renderer is never handed content it could leak. A purged Object's words must not outlive it on
  the phone
- [x] **Capture Stream only** (D1) — Timeline, Notes, Search and Browse still omit deleted Objects
  entirely. The argument is a scrollback's continuity and it does not transfer to a surface you
  use to *find* things
- [x] **Mobile now has one Object-Type icon map** — `TYPE_META` moved out of `timeline.tsx` into
  `lib/object-display.ts`, matching desktop's `TypeIcon.tsx` rule. The marker needed the glyphs
  the rest of the app already uses, which is exactly when a second private copy would have appeared
- [x] **The merge is a pure, tested seam** — `lib/stream-entries.ts` folds the three queries into
  one newest-first list (deletions sort by *original* capture time, not purge time; purged beats
  trashed beats live on an id collision; the limit applies after the merge)

**Exit criteria:** a capture deleted on the laptop leaves a visible, dated "Deleted on desktop"
mark on the phone instead of a silent hole — enough to know something was there and what kind of
thing it was, and never enough to try to get it back from the phone.

**Code complete** and **device-unverified.** `bun run test` is green (cargo 296 / bun 122 /
jest 108, eleven new `v0_20_1` tests) and typecheck / lint pass — but that settles the merge
ordering and the migration's SQL, not the screen. No Android device has been attached since v0.11,
so nothing here has been seen rendering. This does **not** tick v0.8.5's open mobile-tombstone box:
that box wants an end-to-end check on real hardware, and the marker is now part of what it must
confirm. See `docs/records/KNOWN_ISSUES.md` § v0.20.1, `docs/records/mobile_test.md` § v0.20.1.

---

## v0.20.2 — The pull cursor stops being the edit clock (ADR-0028)

Reported as "the numbers don't match, and the content in the folders too": the phone's Folder
view and the desktop's disagreed about how many Objects each Collection held, and about which
ones, and no amount of re-syncing fixed it.

- [x] **Filing now reaches the phone at all** — `GET /objects?since=` filtered on `modified_at`,
  the *content* clock. Filing is not a content edit, so none of the four writers of
  `primary_collection_id` bumped it (`assign_to_collection_core`, Sync's apply loop,
  `merge_collections_core`, `delete_collection_core`) and every one of them was right not to.
  The row therefore never re-entered the pull window: the phone kept whatever membership that
  Object had the last time somebody edited its **text**, and every Sync run on the desktop
  widened the gap. Not a race and not repairable by re-syncing — the rows were invisible to the
  cursor by construction
- [x] **A second clock, not a bumped first one** — migration 0012 adds `objects.synced_at`
  ("mobile-visible state changed, content didn't") and the pull watermark becomes
  `MAX(modified_at, synced_at)`. Bumping `modified_at` on a filing was the four-line fix and was
  rejected: `commands/objects.rs` orders the Timeline, Notes list, Recent shelf and Search by
  `modified_at DESC`, so a Sync pass filing dozens of Objects would reshuffle and re-date all
  four surfaces on every run
- [x] **The watermark is an expression, deliberately** — filtering `MAX(modified_at, synced_at)`
  means every one of the ~20 existing `modified_at` write sites keeps working untouched. A
  maintained third column would need all of them updated, and the one that got missed would be
  invisible until a user noticed their phone was weeks stale — which is the exact failure being
  fixed. Backed by `idx_objects_sync_watermark`, an expression index whose text must match
  `commands::objects::SYNC_WATERMARK` character-for-character
- [x] **Migration 0012 backfills nothing, on purpose** — `MAX(modified_at, 0)` is exactly
  `modified_at`, so no existing row's watermark moves and no phone re-downloads the Vault on
  upgrade. Asserted in `db/mod.rs`
- [x] **A latent row-loss bug in the pull, closed on the way past** — the cursor is now a
  composite `(watermark, id)` pair (`sinceId`/`nextCursorId`). Paging with an exclusive `>` on a
  timestamp alone silently dropped the remainder of any group of rows sharing one value when a
  page boundary landed inside it; a bulk Obsidian import stamps hundreds of rows with one
  `modified_at`, so this has been reachable since v0.10. An absent `sinceId` keeps `since`
  strictly exclusive, which is what every stored cursor means and what keeps an older phone
  build behaving identically
- [x] **Filing watermarks strictly increase** — `next_watermark` is `max(now_ms(), current_max + 1)`,
  not `now_ms()`, so a Sync pass filing forty Objects inside one millisecond can't create the
  tie above. It can lead wall clock during a burst, which is the safe direction: the phone's
  durable cursor is `serverTime`, so those rows ride one extra pull and upsert idempotently
- [x] **The desktop Folder view shows images as images** — `ContentRow` draws a 28px thumbnail
  for an `image` Object instead of the type glyph, on the Folders tab, the Tags tab and the
  Recent shelf (all three render the same row). New optional `TesseractObject.thumbnailPath`,
  populated only by the three list paths that render it — the `tags`/`extTask` precedent — and
  filtered to `mime_type LIKE 'image/%'` so a PDF can never land in an `<img>`
- [ ] **Mobile folder-view thumbnails** — deliberately out of scope. The phone only downloads
  attachment bytes from the Capture Stream, so this needs a new lazy-download pass with its own
  offline and Wi-Fi-only (v0.12 D2) behaviour. It is not what makes the counts wrong

**Exit criteria:** a Collection's contents and count read the same on both devices, and keep
reading the same after a Sync run.

**Code complete** and **device-unverified.** `bun run test` is green (cargo 302 / bun 122 /
jest 108, six new `v0_20_2` tests) and typecheck / lint / clippy pass. That settles the cursor
arithmetic and the migration's shape, not the two screens. **Already-drifted rows do not repair
themselves** — the repair is one Sync run on the desktop; see `docs/records/KNOWN_ISSUES.md` § v0.20.2,
`docs/records/user_test.md` § v0.20.2, `docs/records/mobile_test.md` § v0.20.2.

---

## v0.20.3 — An Object too long to embed (2026-08-01)

*Reported as "there is a failing embed text job on desktop, it keeps on failing". It did, and it
always would have: nothing in the pipeline bounded either end of the text it handed the
embedder. Diagnosed against the live Vault and reproduced against the real
embeddinggemma-300M — the errors quoted here are the model's, not a guess.*

- [x] **`-c` was never the limit — the physical batch was.** The embedding slot spawned with
  `-c 2048` and left `-b`/`-ub` at llama.cpp's default **512**. A pooled embedding model is
  non-causal, so the whole sequence has to sit in one physical batch, and anything longer comes
  back `500 input (N tokens) is too large to process. increase the physical batch size (current
  batch size: 512)`. Three quarters of the context we were asking for was unreachable, and
  **any Object over ~2000 characters could never be embedded** — a long note, a PDF's extracted
  text, a long transcript. Both flags now come from one `EMBED_UBATCH` constant so they cannot
  drift apart again
- [x] **A hard character cap at the one choke point** — `EMBED_MAX_CHARS` (4000) is applied in
  `TextEmbedder::embed_with_prefix`, which every embedding call in the app passes through,
  including `embed_query`. Deliberately **not** in `jobs::embed_input_for`: that same string is
  also written to `objects.content_text` for FTS5 (v0.9 D1), so capping there would quietly
  shorten the *search* index to the embedder's limit. A tail that doesn't fit is dropped, not
  chunked-and-averaged — one Object is one vector everywhere in this codebase, and
  mean-of-chunks is a different retrieval model, not a bigger ceiling
- [x] **The caption that caused it is now bounded too** — `CAPTION_PROMPT` asks for "1-2 factual
  sentences" and nothing enforced it, because llama-server's `n_predict` defaults to unbounded.
  A screenshot in the live Vault came back as **21,493 characters: the same sentence 168 times**,
  the model having generated until its 4096-token context filled. That caption became the
  Object's embed input. `caption()` now sends `max_tokens: 256`; `complete_json` deliberately
  sends none, because a grammar-constrained response cut mid-object is invalid JSON — a bounded
  overrun would become a parse error
- [x] **The error carries the model's own words now** — the 500 handler formatted only the status
  code and discarded the body, which is the entire reason a permanently-failing job needed a
  database dig instead of one log line
- [x] **Not a new failure mode, a newly-*reached* one** — the guard rails from v0.19.5 all worked
  exactly as designed: the job failed alone, marked itself failed, and the other phases ran. The
  vault's next-largest Object is 1,021 characters, so this one image was the first thing ever to
  cross the line

**Exit criteria:** Settings → Job queue → Retry failed clears the failed `embed_text` job and it
stays cleared, a note longer than 2000 characters embeds, and no caption is ever tens of
thousands of characters again.

**Code complete.** `cargo test --lib` is green (306, three new `v0_20_3` tests) and clippy adds no
warning in the touched files. The TypeScript half of the gate — `bun run typecheck`, `bun run
lint`, `bun test`, `jest` — did not run in the worktree (no `node_modules` there). It **has**
**since been run from the main checkout (2026-08-01): green — cargo 330 / bun 130 / jest 108, 0 failed.**

The *mechanism*, though, is verified end to end rather than by suite alone: the
failing input was replayed against a live embeddinggemma-300M before the fix (500, `3983 tokens`)
and after (HTTP 200, one 768-dim vector; a full 16-item batch containing it also 200; 8000
uncapped characters, which used to fail, now 200). What is **not** verified is the app doing it —
no Tesseract build has been launched, and the caption cap has not been watched producing a real
caption. See `docs/records/KNOWN_ISSUES.md` § v0.20.3, `docs/records/user_test.md` § v0.20.3.

## v0.20.4 — A new card lands where the work is (ADR-0029)

Reported as "when I add a new card, or when it comes via the mobile sync stream, it always gets
attached to the origin location". Both halves were the same constant.

- [x] **The two placements nobody aims at stop using the canvas corner** — `ensure_inbox`'s
  backfill grid (every Capture Stream arrival) and `inbox-paste.ts`'s `defaultSpot` (Ctrl+N from
  the Notes screen, the global paste handler) both started from `(100, 100)`. A Canvas is
  unbounded, so its content migrates away from that corner within days: on this Vault the live
  content sits at y 560–1710 with boxes spanning x 18–1086, and every phone capture was
  materialising several hundred pixels above all of it. New rule is `spawn_anchor` — a fresh row
  under the live content, left-aligned with it, measured over every card **and** every box
- [x] **Placement can no longer imply filing** — the spiral avoided cards and knew nothing about
  Collection **box rects**, so an unaimed card could land inside a box it is not a member of and
  read as filed while `primary_collection_id` was NULL. `free_spot_avoiding` takes the box rects
  as blocked area. The Board's own creates are deliberately untouched: there, landing in a box is
  aimed, and `fileIfInsideBox` makes it true (v0.15.3)
- [x] **One brain, not two** — the anchor lives only in Rust and the UI reaches it through the new
  `next_spawn_spot` command, so a create from the Notes screen and an arrival from the phone
  return the same coordinates. `lib/spawn.ts`'s viewport spiral is unchanged and still owns
  case 1 (a Canvas screen, where the viewport is better information than any anchor)
- [x] **The Board's own create paths were already correct** and are not part of this fix —
  `useSpawnPoint` has spawned at the viewport centre since v0.18.3

**Exit criteria:** a note made with Ctrl+N from another screen, and a capture pushed from the
phone, both appear on the Board next to the existing work — in frame after the auto-fit, never
overlapping a card, and never inside a Collection box they don't belong to.

**Code complete** and **GUI-unverified.** `cargo test --lib` is green (311, five new `v0_20_4`
tests) and clippy is clean. The TypeScript half — `api.ts`'s `nextSpawnSpot` and the rewritten
`defaultSpot` — was written in a worktree with no `node_modules`, so it went untypechecked
there; **typecheck, lint and `bun run test` have since run green from the main checkout (2026-08-01)**. See
`docs/records/KNOWN_ISSUES.md` § v0.20.4 and `docs/records/user_test.md` § v0.20.4.
## v0.20.5 — A failed job says why, and says it unprompted (ADR-0030)

*The follow-on from v0.20.3, and the more important half. That phase fixed one bug;
this one is about the fact that the bug was invisible for days. Prompted by the
observation that the only thing standing between that failure and never noticing it
was the user happening to open a Settings sub-screen and read a table.*

- [x] **A failure cannot be recorded without a reason** — `jobs::mark` takes
  `Result<(), String>` instead of `ok: bool`, so there is no way to spell "this
  failed" that doesn't carry the text. Every failure site already *had* the error:
  eight of them read `Err(_) => mark(conn, &job_id, false)` and dropped it. Recovering
  what llama-server had already told us cost a database dig and a replay against a
  live model
- [x] **One writer, not three** — `insights/mod.rs` and `trash.rs` each carried their
  own copy of the attempts/`failed` SQL. Both now route through `jobs::mark`, so the
  reason cannot be recorded in two places and forgotten in the third. Same shape as
  `write_vec_row` (ADR-0025) and `densify_quick_open` (v0.20)
- [x] **`sync_jobs.last_error` + `last_failed_at`** (migration 0013), capped at
  `ERROR_MAX_CHARS` — the cap is the direct lesson of v0.20.3, where unbounded model
  text reached somewhere that assumed it was short. No backfill: a job that failed
  before this version reads "reason not recorded", which is true
- [x] **Cleared by success, and only by success** — it deliberately survives the move
  back to `pending` that "Retry failed" and the launch auto-retry perform. Wiping it
  there blanks the badge and leaves the Job queue describing a job it can no longer
  explain, which is the whole thing being fixed. There is a test
- [x] **A badge on the Settings rail entry** — `--warn`, not `--primary`: the same
  shape as the Insights badge but not the same meaning, since that one counts
  suggestions waiting for you and this one means something is broken. Ungated by
  design
- [x] **A notification when a drain leaves new failures behind**, gated on the new
  `notifyJobFailures` config field (default **on** — shipping it off would preserve
  the exact silence being fixed). Follows `tray::report_sync`'s contract exactly: OS
  notification when the window is hidden, in-app toast when it is visible, **never
  both**, with a `notified` flag in the payload because a hidden window still runs its
  webview and would otherwise leave a stale toast waiting
- [x] **The count is new failures from that pass, never the running total** — a total
  re-announces the same dead job every drain, which teaches you to ignore the channel
- [x] **Settings → Job queue lists what failed and why**, with the Object's name and
  the time. The existing table is `GROUP BY job_type, status` and structurally cannot
  say more than `embed_text | failed | 1`
- [x] **The Inspector says so on the Object itself** — this matters more than it
  sounds: an Object with no embedding is absent from Sync's `INNER JOIN` entirely, so
  it silently gets no tags and joins no Collection while looking perfectly normal
- [x] **Failed jobs are retried once per launch** (D3) — argued against and then
  adopted, because the objection ("re-running doomed work hides the symptom") holds
  only while nothing can see the symptom. With the reason recorded and the badge
  present, a job that fails again is loud. Once per Vault open, **never on a timer**

**Exit criteria:** a job that fails for good produces a badge you can't miss and a
sentence saying why, from the Job queue and from the Object's own Inspector; and the
next v0.20.3 is diagnosed by reading one line rather than by copying the Vault out.

**Code complete**, GUI-unverified, and this phase is *entirely* GUI. `cargo test --lib`
is green (316, five new `v0_20_5` tests) and clippy adds no warning in the touched
files — but that settles the `mark`/retry/cap arithmetic and nothing else. The
TypeScript gate did not run in the worktree (`typecheck`, `lint`, `bun test`, `jest`):
it has no `node_modules`. **It has since run green from the main checkout (2026-08-01)**,
so the frontend here — the badge, the toast, the two Settings cards, the Inspector row —
is compiler-checked, though still never clicked. Do not read that as GUI verification of
any of it. See `docs/records/KNOWN_ISSUES.md` § v0.20.5, `docs/records/user_test.md` § v0.20.5.
## v0.20.6 — A Collection stamps its name as a Tag (ADR-0031)

Reported as capture: new cards could not be caught by the same Tag filter that catches
everything already labelled by hand, even though the filing decision that says what the thing
is had already been made.

- [x] **Filing writes a Collection Tag** — CONTEXT.md defines a Collection as "usually defined
  by one or more shared Tags", but the schema recorded membership as a foreign key and wrote no
  Tag anywhere. Tags and Collections are separate axes in every filtering surface (`FilterBar`'s
  two chips on Search and Timeline, the Folders **Tags** tab, all of mobile), so a note dragged
  into the "Formula 1" box was a Collection member and invisible to every Tag-shaped query.
  Filing now stamps the Collection's name via `commands::tags::apply_collection_tag`
- [x] **The stamp is an ordinary tag, and that is the design** — a plain `object_tags` row with
  `source = 'user'`, no new column and no marker. Indistinguishable from a hand-typed Tag the
  instant it exists, which is what lets rename, merge, delete, strip, opt-out, the Tags tab and
  the mobile pull keep working with no knowledge of the feature
- [x] **Sync has to ask; the user does not** — the four gestures CONTEXT.md lists under
  **Filing** (canvas drop, Folders move, File as Collection, Import Review approve) stamp
  outright. Sync's own filing raises a `collection_tag` **Insight** instead. Not caution — a
  loop: a Collection is defined by its shared Tags, so Sync writing the name it just chose back
  as a Tag would let the next pass read its own guess as evidence for the grouping that produced
  it, and the more wrong a cluster was the more confidently it would describe itself
- [x] **A Tag opt-out outranks a filing, and a filing does not lift it** — deliberately unlike
  `add_tag_core`. Typing a Tag is a statement about that Tag ("I changed my mind"); dragging a
  card is a statement about where the Object lives, and inferring a vocabulary reversal from it
  would resurrect a deleted Tag on every move. Remove the Tag once and no future filing re-adds it
- [x] **Leaving a Collection keeps the Tag** — `filed_by_user` follows membership exactly
  (ADR-0024) and vocabulary deliberately does not. A silent Tag deletion on a drag is data loss
  the user cannot see, and the drag cannot tell a Collection Tag from an identically-named one
  they typed, because by design nothing can. A card moved A → B carries both names
- [x] **Dismissing the Insight writes opt-outs, not just a status flip** — this kind batches one
  card per Collection and its `dedupe_key` carries a digest of the *object set*, so the moment
  Sync files one more Object the key changes and a naive dismissal would re-ask about everything
  just declined. One `object_tag_optouts` row per pair shown makes it durable and scoped; the
  button reads "Never for these" because it survives being taken literally
- [x] **Migration 0013 backfills the existing Vault** — every Object with a
  `primary_collection_id` gains its Collection's name as a Tag, honouring opt-outs and skipping
  trashed rows. Not scoped to `filed_by_user = 1`: it reconciles state that already exists, and
  every membership standing at upgrade has survived every Sync pass since it was made
- [x] **The backfill bumps `synced_at`, one distinct value per row** — Tags ride the pull
  (`list_since_core` attaches them), so a backfill moving no clock would be invisible to the
  phone forever, which is the exact failure ADR-0028 describes. Distinct rather than shared
  because a phone build sending no `sinceId` still pages on a strictly-exclusive `since`
- [x] **`insights.kind` rebuilt a second time** (0003 was the first) to admit `collection_tag`.
  SQLite cannot ALTER a CHECK; `insights` is the one table where copy/drop/rename is safe
- [ ] **Renaming a Collection does not rename or re-stamp its Tag** — deliberately out of scope,
  and a real rough edge. Coupling them would let a Collection rename silently mutate a Tag other
  Objects carry for unrelated reasons, and a rename colliding with an existing Tag would merge
  across Objects that were never in that Collection. See `docs/records/KNOWN_ISSUES.md` § v0.20.6

**Exit criteria:** filing a card into a box makes it findable by that Collection's name in
FilterBar's **Tag** chip on both Search and Timeline, and on the Folders **Tags** tab; Sync
filing produces a card in Insights rather than a silent tag write.

**Code complete** and **GUI-unverified.** Full gate green — cargo 330 (fourteen new `v0_20_6`)
/ bun 130, clippy clean, tsc clean on `packages/shared`, `apps/desktop` and `apps/mobile`,
eslint clean on desktop and shared. That settles the migration's shape, the opt-out precedence
and the detector's exclusions — not one click of the Insights card, not one drag, and no
backfilled tag has been seen rendering. See `docs/records/KNOWN_ISSUES.md` § v0.20.6 and `docs/records/user_test.md`
§ v0.20.6.

## v0.20.7 — Tapping a photo on the phone opens it

Reported as capture: images "are not opening" in the mobile Capture Stream. Not a rendering
bug — the thumbnail was the whole feature. `CaptureBubble` rendered `<Attachment imageUri=… />`
with no `onPress`, and `Attachment` only wraps its body in a `Pressable` when it is given one,
so a tap did nothing at all. The desktop has had `components/ImageLightbox.tsx` since v0.15.

- [x] **A full-screen viewer exists** — `src/app/image/[id].tsx`, pushed from the image bubble.
  Pinch to zoom, drag to pan while zoomed, double-tap to toggle 2.5×, single tap or Back to
  dismiss
- [x] **Routed by Object id, not by file URI** — matching `/note/[id]`. The local path is a
  `file://` URI that would have to survive percent-encoding through the router, and the bytes may
  not be on the device when the tap happens. The screen resolves it through the same
  `ensureAttachmentDownloaded` the Stream uses, so re-opening a photo whose download failed
  retries it, and an undownloaded photo gets a placeholder instead of a blank screen
- [x] **The pan/zoom arithmetic is a pure, tested seam** — `src/lib/image-zoom.ts`
  (`clampScale` / `fitContain` / `maxOffset` / `clampOffset`), split out for the same reason
  `moldParse.ts` was split out of `molding.ts`: the screen imports gesture-handler and reanimated,
  which jest cannot load here. Bounds are computed against the **letterboxed** draw size, not the
  container — a portrait photo in a landscape window must not slide sideways into empty space
- [x] **Panning needs no `enabled` flag** — at 1× the clamp's bounds are zero on both axes, so
  dragging an unzoomed photo is already a no-op. One less piece of state to keep in step with the
  scale
- [x] **`GestureHandlerRootView` now wraps the app** — react-native-gesture-handler was a
  dependency with no root view anywhere, which makes `GestureDetector` inert on Android. It wraps
  everything in `app/_layout.tsx` rather than the one screen so a second gesture surface doesn't
  have to rediscover this
- [ ] **No share / save-to-camera-roll and no swipe between photos** — deliberately out of scope;
  both need a dependency this app doesn't carry. See `docs/records/KNOWN_ISSUES.md` § v0.20.7

**Exit criteria:** tapping an image bubble in the Capture Stream opens the photo full-screen,
pinch and double-tap zoom it, and Back returns to the Stream at its previous scroll position.

**Code complete** and **GUI-unverified.** Full gate green — cargo 330 / bun 130 / jest 119
(eleven new `v0_20_7`), tsc clean and eslint clean on `apps/mobile` (0 errors; the 13 warnings
are all pre-existing). That settles the clamp arithmetic and nothing else: no gesture has been
made on a device, and no Android device has been attached in any environment since v0.11. See
`docs/records/mobile_test.md` § v0.20.7.

## v0.20.8 — Everything opens on the phone

Reported as capture, immediately after v0.20.7: notes, images and voice memos could not be
opened from **Browse** or **Search**, and a Search result showed a bare title and nothing else.
Same root cause as v0.20.7 and a wider one — `isOpenable` in `lib/object-display.ts` returned
true for **`note` and `custom_canvas` only**, and Browse, Search and Timeline each gated their
tap on it. Every other type's row looked pressable and was inert, on all three screens.

- [x] **`openRouteFor(type, id)` replaces `isOpenable`** — a `Record<ObjectType, …>` that returns
  a route for **every** type, so a 16th Object Type fails the typecheck rather than quietly
  becoming inert again. This is mobile's one-function version of the desktop's "opening an Object
  is decided in six places" rule; the same defect bit three screens because the gate was shared
  but the fan-out never existed
- [x] **A Voice Memo has a screen** — `src/app/memo/[id].tsx`: the kept AAC copy through the
  existing `AudioPlayer`, plus the transcript read-only. It is not routed to `/note/[id]` on
  purpose: that screen's `unsupportedContentReasons` reads a transcript as ordinary prose and
  hands it to tentap as **editable** content, which is the mistake v0.18.1 fixed for Bookmarks.
  Read-only because the desktop's transcript isn't editable either (KNOWN_ISSUES § v0.18)
- [x] **An image routes to v0.20.7's viewer** from Browse, Search and Timeline, not just from the
  Capture Stream
- [x] **PDF / video / drawing open to a read-only detail with an "open on desktop" banner** —
  gated *first* in `/note/[id]` (`hasNoMobileViewer`), for the same reason the canvas branch is:
  their content is a binary file, and `unsupportedContentReasons` would call it plain text and
  hand it to the editor. A screen naming the Object beats a tap that does nothing
- [x] **Browse and Search rows show what the Object is** — new `components/ui/object-row.tsx`:
  tinted type icon, title, and an AI-summary/body snippet, falling back to the type label (and a
  memo's duration) when there is no preview. Both screens rendered a single unadorned line, so a
  photo, a memo and a note were three identical strings and an untitled Object read as the
  literal `(image)`. The Timeline already looked like this; the three surfaces now agree
- [x] **Timeline's "other types are non-navigable for now" (v0.11) no longer holds** — it went
  through the same gate and is fixed by the same change

**Exit criteria:** from Browse, Search and Timeline, tapping any row opens something — a photo
full-screen, a memo with a player and its transcript, a bookmark with its link and comment, a
note in the editor, and everything else as a named read-only detail.

**Code complete** and **GUI-unverified.** Full gate green — cargo 330 / bun 130 / jest 129 (ten
new `v0_20_8`), tsc clean and eslint clean on `apps/mobile` (0 errors; the 13 warnings are all
pre-existing). That settles the routing table's totality and nothing else: no row has been
tapped. See `docs/records/mobile_test.md` § v0.20.8.

## v0.21 — Pairing is a device, not a secret (ADR-0032)

Raised as a question rather than a bug: *"can two or more people scan the desktop QR and both
connect to the same instance?"* Yes — and worse than the question assumed. `config.json`'s
`api_token` was one shared string, `auth_middleware` compared it by equality, and `pairing_info`
put **that string itself inside the QR**. So the server had no notion of a device at all, and
*seeing* the pairing screen — a photo, a screenshot, a screen share, a glance across a desk —
granted access that never expired and could only be revoked by cutting off every phone at once.

- [x] **The QR carries a Pairing Code, never a token** — 16 random bytes, in `AppState` and never
  on disk, valid 120s, single-use, dead after 5 wrong attempts. `PairingCode::blocked_by` is the
  single statement of that policy and `claim` is defined in terms of it; a separate `is_valid`
  predicate beside a separate set of checks inside `claim` is two copies of one rule, and the copy
  that drifts is the one that lets a dead code through
- [x] **`POST /pair` blocks until a human approves it** — the app's first and only unauthenticated
  route. It long-polls on a `oneshot` for up to 90s rather than pairing a `/pair/status` companion
  with a second piece of pending state. Exactly one pending request at a time (D7), which is also
  what stops a held connection from being a resource-exhaustion vector on an unauthenticated
  route, and its own 4KB body limit rather than the 210MB attachment one
- [x] **Approving raises the window first** — v0.19.7 (ADR-0026) let the app outlive its window, so
  `show_main_window` runs *before* the event. The dialog also asks `pending_pairing` on mount: a
  webview that reloaded would miss the emit and leave a phone waiting the full timeout with
  nothing on screen anywhere. Deny is what Esc, the overlay and the ✕ all do — the safe answer has
  to be the one you get by doing nothing
- [x] **A device is a row** (migration 0015, schema 14 → 15) — name, platform, `token_hash`
  (sha256; the plaintext is returned once and never stored), `last_seen_at`, `revoked_at`.
  Revocation is a tombstone, not a delete, so the list can still explain a phone that stopped
  syncing. Every auth lookup carries `revoked_at IS NULL`
- [x] **Settings lists devices, with per-device Revoke** — plus `maxDevices` (default 2, checked
  *before* the prompt is raised, because you must never ask someone to approve something that then
  gets refused) and a "Show pairing code" button with a live countdown. The QR is no longer
  permanently on screen; it is requested, and it goes stale
- [x] **`last_seen_at` is throttled to once a minute per device** — the middleware runs on every
  request and a sync run is many requests; unthrottled it would put the db lock on the hot path of
  every page of every pull. It is approximate by design and must never be rendered as a precise
  timestamp
- [x] **The local-network fallback is a switch now, default on** — off binds the Tailscale address
  alone and skips mDNS, so the port is not present on the LAN *at all*, which is a stronger
  statement than "present and refusing". Off with no Tailscale address is a refusal to start with a
  message naming both remedies, never a silent fall back onto the cleartext path just opted out of
- [x] **Every paired phone stops syncing on upgrade, and is told why** — `api_token` leaves
  `VaultConfig`, deliberately with no grandfathered device row: an unnamed legacy entry in a list
  whose entire purpose is knowing what is connected defeats the feature on day one
- [x] **The phone finally has an un-paired surface** — `clearPairing` had been exported since v0.11
  and **called from nowhere**; a 401 became a generic `ApiError` every screen swallowed; and
  `probeHealth` returned `false` for any non-ok response, so a revoked phone reported *"desktop
  unreachable (tried Tailscale, LAN, and mDNS rediscovery)"* and sent the user to debug a network
  that was working perfectly. Now a 401 clears the pairing, a `useSyncExternalStore` pair wakes
  `PairingGate` mid-session, and the pairing screen explains itself
- [x] **Each pairing failure gets its own sentence** — `pairFailureMessage` in the no-native-imports
  `lib/pairing-payload.ts`, so the wording is unit-testable. The old screen rendered `String(e)`
  for everything, which is how "your laptop declined this" and "your Wi-Fi is down" ended up
  indistinguishable
- [x] **`scripts/api-smoke.ps1` pairs itself now** — there is no shared token left to read out of
  `config.json`, so it claims a code and waits for Approve exactly as a phone does, which makes it
  the only automated exercise of `POST /pair` (the Rust suite deliberately skips the axum layer).
  It asserts the single-use and bad-code refusals too, and leaves a device row named `api-smoke` to
  revoke. Reading the code needed it shown as selectable text beside the QR — same screen, same
  120s, same single use, so no new exposure, and without it the route had no scripted coverage
- [ ] **The LAN fallback is still unencrypted while it is on** — deliberately out of scope. Per-device
  revocable tokens shrink the blast radius and the switch makes the exposure visible and stoppable;
  neither encrypts anything, and hashing the tokens protects the database, not the wire. **v0.22 /
  ADR-0033** (planned in `docs/plans/v0.22-encrypted-transport.md`) takes the per-Vault self-signed cert with its fingerprint pinned out-of-band through
  the pairing QR — which is the right trust channel and is available precisely *because* of this
  release. See `docs/records/KNOWN_ISSUES.md` § v0.21

**Exit criteria:** a photographed QR pairs nothing two minutes later; a valid scan raises an
Approve/Deny naming the phone and grants nothing until Approve; a second phone scanning the same
fresh QR is told it was already used; Settings lists every device with its last-seen and revoking
one leaves the others syncing; pairing past the cap is refused with a message naming the list;
the existing phone stops syncing and says why, with a route back to pairing; and turning off the
Wi-Fi fallback makes the port unreachable from another machine on the same network while Tailscale
sync keeps working.

**Code complete** and **GUI- and network-unverified.** Full gate green — cargo 350 / bun 130 /
jest 122 (twenty-one new `v0_21_` Rust tests, fourteen new `v0_21` jest), tsc clean, eslint clean,
`cargo clippy --lib -D warnings` clean. That settles the code policy, the migration and the
wording, and it settles **none** of the seven manual steps: no QR has been scanned, no dialog has
been approved, no device has been revoked mid-sync, and no second machine has been pointed at the
port with the fallback off. See `docs/records/user_test.md` § v0.21 and `docs/records/mobile_test.md` § v0.21.


## The pull stops paying per statement (2026-08-05, no version — performance)

No bug report — found auditing the codebase for tightening. `upsertFromServer`
(`db/queries.ts`) wrote each pulled Object with **~10 separate auto-commit statements**:
the `needs_push` read, the collection-exists guard, the row upsert, the tag delete, **two
per tag** (`SELECT 1 FROM tags` then `INSERT OR IGNORE`), and the ext rows. A page carries
up to 500 Objects (`handlers.rs` clamps `limit`, the client asks for 500), so a first sync
of a two-thousand-Object Vault was on the order of twenty thousand sequential awaits — and
twenty thousand commits, because mobile had never set a journal mode.

- [x] **Mobile sets `journal_mode = WAL` and `synchronous = NORMAL`** (`db/index.ts`) —
  desktop has set WAL since v0.1 (`db/mod.rs`), mobile never did. Confirmed from op-sqlite's
  build inputs rather than assumed: `SQLITE_DEFAULT_JOURNAL_MODE` is defined in none of
  `android/CMakeLists.txt`, `op-sqlite.podspec` or our own `sqliteFlags`, so the compiled-in
  defaults applied — `DELETE` + `synchronous = FULL`, a rollback journal created, fsynced and
  deleted around every auto-commit. This is the multiplier on everything below, and it
  converts the existing file once, on the first launch after this release. The second pragma
  is **not** redundant: op-sqlite compiles `SQLITE_DEFAULT_WAL_SYNCHRONOUS=1` only under its
  `performanceMode` toggle, which this app does not enable
- [x] **`upsertFromServer` is one transaction per Object** — the write set is unchanged;
  only the commit count is. Deliberately **per-Object, not per-page**: the pull tolerates
  partial failure by design so the cursor can always advance, and a page-wide transaction
  would roll back 499 good rows for one bad one — reintroducing the wedge that granularity
  exists to prevent (ADR-0028's neighbourhood; KNOWN_ISSUES § "Mobile sync wedged
  permanently on a re-created tag id")
- [x] **The tag-existence check is read once per pull, not once per tag** — new
  `loadKnownTagIds` (`db/queries.ts`), called in `runSyncInner` step 4 after `replaceTags`
  has landed the vocabulary. Nothing between that point and the end of the pull creates a
  tag, so a snapshot is exactly as accurate as the per-tag `SELECT` it replaces. The
  predicate itself is load-bearing and stays: `INSERT OR IGNORE` does **not** suppress a
  foreign-key violation, so linking to a tag id the phone hasn't got throws out of the pull
  before the cursor commits. `knownTagIds` is optional — the 409-conflict callers run
  before the vocabulary is pulled and keep the per-tag `SELECT`
- [x] **The tombstone loop was left alone on purpose** — two statements per tombstone, with
  `deleteCachedAttachmentFiles`' filesystem work between them. Wrapping those would hold a
  write lock across file I/O, and the ordering is load-bearing (ADR-0027)
- [x] **Rust tightening, hand-picked from `clippy::pedantic`** — `explicit_iter_loop`,
  `cast_lossless` (`x as i64` → `i64::from(x)`), `manual_let_else`,
  `duration_suboptimal_units`, `inconsistent_struct_constructor`,
  `unnecessary_debug_formatting`, plus ten `map(…).unwrap_or(bool)` → `is_some_and` /
  `is_none_or` applied by hand. **`redundant_closure_for_method_calls` and
  `single_match_else` were tried and reverted** — the first turns `|r| r.ok()` into
  `std::result::Result::ok`, the second turns a `match` with a substantial arm into a
  squashed one-line `if let … else`. Both are noisier than what they replace, which is why
  they are pedantic-only. The crate is **not** rustfmt-formatted (`cargo fmt --check`
  reports 677 hunks against hand-formatting), so never run `cargo fmt` to tidy up after an
  autofix — fix the formatting by hand or don't apply the lint

**Exit criteria:** a sync that pulls a large Vault onto the phone completes materially
faster, and every row, tag and ext row lands exactly as before.

**Code complete** and **device-unverified.** Full gate green — cargo 351 / bun 130 /
jest 143, tsc clean, eslint clean (0 errors; the 13 `apps/mobile` warnings are all
pre-existing), `cargo clippy --lib -D warnings` clean. That settles that the Rust rewrites
compile and behave and that nothing in the typed surface moved. It settles **nothing** about
the mobile half: `db/queries.ts` imports op-sqlite and is outside the jest suite by policy,
no Android device has been attached since v0.11, and **no timing has been measured** — the
claim above is an argument from statement counts, not a benchmark. See `docs/records/mobile_test.md`
§ "The pull stops paying per statement".


## The linter can see promises now (2026-08-06, no version — tooling + fixes)

`apps/desktop` and `packages/shared` linted with `tseslint.configs.recommended` — the
**non**-type-checked set, which cannot see a promise at all. So nothing in the repo had
ever checked that an async call was awaited, or that a value crossing an `any` boundary
was what the caller assumed. Upgrading to `recommendedTypeChecked` surfaced 57 errors
across the two packages; 30 were real and are fixed, the rest were the rule disagreeing
with an idiom and are configured off with the reason recorded at the config site.

- [x] **Both configs upgraded** to `recommendedTypeChecked` with
  `parserOptions.projectService`, plus a `**/*.js` override extending
  `disableTypeChecked` — the config file itself is outside any TS program and would
  otherwise error on the rules it turns on
- [x] **Five floating promises fixed.** The one that mattered: `DrawingEditor`'s
  `api.getObject(...).then(...)` had no `catch`, so a failed load left `initial` null
  forever and the screen sat on its loading state saying nothing. It now surfaces a
  toast. The other four were `qc.invalidateQueries` / `refetchSlots` calls missing the
  `void` the rest of the file already used
- [x] **An unhandled-rejection path in `App.tsx`** — the global `paste` listener
  registered an `async` function directly, so any rejection escaping its try/catch became
  unhandled. Wrapped so the discard is explicit
- [x] **Four `${e}` on an `unknown` catch binding** → `${String(e)}`, matching the
  convention already used elsewhere. A non-`Error` throw rendered `[object Object]`
- [x] **The drag-drop payload is typed** — `use-file-drop.ts` read `event.payload as any`
  with `?.` guards standing in for narrowing. Tauri ships `DragDropEvent` as a
  discriminated union, so narrowing on `type === 'drop'` is what makes `paths` and
  `position` exist; a field Tauri renamed would now fail the typecheck instead of reading
  `undefined` and importing nothing
- [x] **Nine callback props were method shorthand** (`onClose(): void`), which TS checks
  **bivariantly** even under `strict` — a handler taking a narrower argument than the
  caller passes would compile and fail at runtime. Now arrow-property types, so
  `strictFunctionTypes` applies. `CanvasSurfaceProps` and `ImageLightbox`; nothing was
  relying on the looser check
- [x] **`tokenString` in `markdown.ts`** — `@tiptap/core`'s `MarkdownToken` declares
  `[key: string]: any`, so `token.href ?? ""` returned `""` for a missing href and passed
  a number or an object straight through for a malformed one. One narrowing accessor now
  makes the `string | undefined` honest
- [x] **`Object.entries` → keyed indexing in `tokens.ts`** — `Palette` has no index
  signature, so `entries` widened every token to `any` and `toHex` was taking an untyped
  argument. `bun run tokens:check` confirms the generated CSS is byte-identical
- [x] **Four dead type assertions removed**, one `async` with nothing to await dropped
  from `vite.config.ts`
- [x] **Configured off, with reasons at the config site:** `no-misused-promises` for JSX
  **attributes only** (`onClick={async …}` is the app's idiom and React discards the
  return; `arguments`/`returns`/`variables` stay on, and that is what caught the
  `addEventListener` above). **File-scoped** unsafe-family disables on `ObjectCard.tsx` and
  `DrawingEditor.tsx` — Excalidraw's scene is a genuine untyped boundary and typing it
  means vendoring its element union, which ADR-0010 exists to avoid. One line-scoped
  `await-thenable` disable in `undo.test.ts`, where bun:test types a `.rejects` matcher as
  returning `void` and dropping the `await` would make the test assert nothing

- [x] **`apps/mobile` too, and it found the worst bug of the batch.** Four promise rules
  enabled **by name** — `eslint-config-expo` already registers the `@typescript-eslint`
  plugin, so spreading `recommendedTypeChecked` fails with "Cannot redefine plugin". Six
  errors, of which the first matters: **`pairing-gate.tsx` hung the app's first screen
  forever.** `loadPairing()` reads SecureStore, which throws on Android when the keystore
  is unreadable (a restored backup, a re-encrypted device); unhandled, that rejection
  skipped `setChecked(true)` and left the gate on its spinner with no error and no way out
  but a reinstall. `setChecked` now runs in a `finally`, and an unreadable store resolves
  as **not paired** — routing to `/pairing`, a screen that can fix it, rather than handing
  back a UI whose every request 401s. No test could have caught this: that file imports
  native modules and is outside jest by policy
- [x] **Four more on mobile** — two unhandled rejections in `theme-preference.tsx` (a
  failed read now keeps the `system` default, a failed write costs the preference at next
  launch and nothing this session), an `await` on `File.delete()` in `pipeline.ts` which is
  `(): void` and was awaiting `undefined`, and a `require-await` disable on `embeddings.ts`'
  deliberate M5 stub
- [x] **One suspected bug found and deliberately NOT fixed** — `audio-player.tsx`'s
  `player.seekTo(0)` is async while `player.play()` is not, so replay may start before the
  seek lands, which could be the very dead button that branch exists to fix. Awaiting it
  retimes playback on a path never exercised on a device, so it is flagged in the code and
  in `docs/records/mobile_test.md` as a hardware question. `void` keeps the shipped behaviour exactly

**Exit criteria:** `bun run lint` green with type-aware rules on across all three packages,
and no behaviour change except `DrawingEditor`'s new failure toast and `pairing-gate`'s
no-longer-infinite spinner.

**Code complete** and **GUI-unverified.** Full gate green — cargo 351 / bun 130 / jest 143,
tsc clean, `bun run lint` clean across desktop/shared/mobile (mobile's 13 warnings are
pre-existing and untouched — its `expo lint` is a separate config and was **not** upgraded),
`tokens:check` clean. Note for CI: `bun run lint` now builds a TS program in all three
packages, so `ci.yml`'s lint step is slower than it was.

**The `pairing-gate` fix is the one to actually verify**, and it is above the verification
waterline twice over — it is v0.21 code, and it is today's. `docs/records/mobile_test.md` § this section
step 1 is the script.

## v0.21.2 — The pipeline says where the time went (2026-08-10, mobile performance)

A 90-second English memo took **5-10 minutes** to transcribe and get its draft onto the
Canvas, reported from real hardware. Nothing in `apps/mobile` had ever been timed, so the
first job is measurement, not tuning — the four serial costs (whisper load, whisper
encode, llama load, llama decode) have completely different fixes and a single wall-clock
number cannot tell them apart.

**Both stages run on the CPU on Android and there is no lever that changes that.**
`whisper.rn` documents `useGpu` as iOS-only, and `llama.rn` documents `n_gpu_layers` the
same way. `molding.ts`'s `n_gpu_layers: 0` is therefore not a missed optimisation. Model
tier, quantisation and thread count are the whole toolkit.

- [x] **`ai/pipelineTimings.ts`** — pure, no native imports, so the ring buffer, the
  duration formatting and the realtime factor stay in the jest suite (`moldParse.ts`'s
  split from `molding.ts`, done again). Load and compute are **separate fields** on
  purpose: load is driven by quant size and by D3's load-per-task/release-after
  discipline, compute by model tier and thread count, and they get fixed in opposite
  directions
- [x] **`ai/timingLog.ts`** — the AsyncStorage-backed store the pure module feeds.
  Persisted because the numbers are read *after* a slow run, and a run that takes minutes
  is exactly the one Android is most likely to kill first. Writes are fire-and-forget; a
  lost diagnostics record must never fail a pipeline step
- [x] **Settings → Pipeline timings** shows the last 40 steps and the last memo's
  both-steps total. In the app rather than logcat because the build that feels slow is an
  untethered release APK, and a `console.log` you can only read over USB measures the
  debug build instead
- [x] **The mold step reports `sawThinkBlock` and `hitPredictLimit`.** `/no_think` is
  Qwen3's **soft** switch and `molding.ts` passes a raw ChatML `prompt`, not `messages`,
  so llama.rn's `enable_thinking` never applies and nothing enforces it. A leaked
  reasoning block spends the entire `n_predict` budget on text `parseMold` then strips —
  invisible until now
- [x] **Summary spec cut from 1-3 sentences to 1-2** (`prompts/moldPrompt.ts`). Every
  generated token is decoded serially at single-digit tokens/second, so summary length is
  a direct wall-clock cost; the recorded `predictedTokens` makes the saving measurable
  rather than assumed
- [x] **A sync now runs after the pipeline, not only before it.** The pre-pipeline sync
  stays — it puts the audio on the desktop before minutes of inference the phone might
  not survive, and a sub-megabyte upload costs nothing against that. What was missing was
  the second one: the transcript, title, summary and tags sat locally until
  `use-sync-trigger.ts`'s 60s tick, adding up to a minute to an already slow run for free

- [x] **The desktop's title prompt catches up with the phone's** (`ai/prompts.rs`,
  `TITLE_SUMMARY_SYSTEM` v1 → v2). The phone's titles have been better in daily use, and
  the cause was not model size: mobile's `moldPrompt.ts` carries a rubric, an explicit
  anti-generic rule and a worked example, and the desktop's prompt was three lines with
  none of them — an **8B** losing to a **1.7B** on the same task. Since `jobs/mod.rs:378`
  re-enqueues every `mobile_draft` Object for this prompt, the desktop pass was
  overwriting the better title with the worse one on every Sync. The rubric is ported and
  generalised from voice memos to every Object Type, because `embed_input_for` feeds this
  job a Note body, a transcript, a caption or a bookmark's text indiscriminately. A test
  pins the worked example against `TITLE_SUMMARY_SCHEMA`, so a field added to the schema
  can't leave the example teaching a shape the model is no longer constrained to
- [x] **Summary length deliberately diverges between the two apps** — desktop stays at 1-3
  sentences, mobile drops to 1-2. Mobile shortened it to buy decode time on a phone CPU;
  the desktop slot runs an 8B on a GPU where length is nearly free

**Exit criteria (not met — this is instrumentation, not the fix):** record one 90s memo on
real hardware and read the four numbers. The candidate fixes are already identified and
deliberately **not** applied yet, because applying them blind is how you learn nothing:
the Qwen3-1.7B **Q8_0 → Q4_K_M** swap (one commented-out URL in `modelManager.ts`,
~2× decode and half the load), a smaller Whisper tier (`large-v3-turbo` cuts the decoder,
not the encoder, so English-only work pays for a full large-v3 encoder), and keep-awake /
an Android foreground service so the OS stops throttling the process to little cores.

**The larger follow-up is planned, not built:** `docs/plans/v0.23-mobile-draft-is-a-title.md`
takes the phone's drafting stage down to a **title only** on a ~0.4GB model, on the grounds
that the desktop overwrites the summary (`jobs/mod.rs:378`) and *deletes and replaces* the
tags (`sync/mod.rs:892`) on the next Sync — roughly 90% of the phone's generated tokens
have a lifetime of one Sync. It reserves **ADR-0034** and needs the timings above first.

## v0.21.3 — A tag you wrote stops freezing the Object (2026-08-10)

`TAG_SPARSE_THRESHOLD = 2` counted **every** `object_tags` row regardless of `source`, so
one tag you typed plus one the AI wrote totalled two and excluded that Object from tag
suggestion **permanently** — and `sync/mod.rs` said so in two doc comments without anyone
noticing it applied to hand-applied tags too. An imported note carrying two of its own
Obsidian tags was excluded on arrival, before the AI had ever looked at it.

The threshold was being read as *"does this have enough tags?"*. Its actual job is
*"has the AI already had a go at this?"* — and under the first reading, tagging something
yourself made the AI **less** likely to ever tag it, which is backwards: a hand-applied
tag is evidence an Object matters, not evidence it is finished.

- [x] **The sparse count is `source = 'ai'` only.** `'user'` and `'import'` rows are now
  uncountable as well as undeletable, which makes this agree with `strip_ai_tags_core` —
  the two halves of one idea had disagreed about which rows the AI owns since v0.14
- [x] **The model is shown the tags an Object already carries.** It was blind to them, so
  it spent picks re-suggesting tags that `insert_ai_tag`'s `INSERT OR IGNORE` then
  silently discarded — and it could not tag *around* a human's choice, which is the whole
  point of letting a user-tagged Object back in. `SUGGEST_TAGS_SYSTEM` gained the matching
  rule; the payload gained a `Tags already on this note` line
- [x] **The 5-tag cap is budgeted against the Object's total**, not against this pass's
  applications (`MAX_TAGS_PER_OBJECT`, new constant mirroring the prompt's "at most 5 tags
  total"). Without it, someone who had tagged a note four times by hand could be handed a
  full five more — the growth the first bullet enables. A budget of zero is *full*, not
  frozen: deleting a tag makes room on the next pass
- [x] **A mobile draft's doomed tags don't count.** `TagCandidate::surviving_tags()` — the
  `mobile_draft` branch deletes every `source <> 'user'` row *before* applying, so those
  must be shown to neither the model nor the budget
- [x] **The eligibility predicate is now testable.** `TAG_CANDIDATE_FROM_WHERE` is shared
  by the real query and the tests, so the two can't drift; it was inline in an `async fn`
  needing an `AppHandle`, which is why the most behaviour-carrying SQL in Sync had no
  coverage at all. 8 tests (`v0_21_3_`)

**Not fixed by this, and not automatic:** Objects already frozen under the old rule stay
frozen only if they carry 2+ **AI** tags — anything held back by user or import tags
becomes a candidate on the next Sync with no action needed. Settings → Job queue → "Strip
and rebuild AI tags" remains the escape hatch for the genuinely AI-tagged ones.

**Unverified:** no Sync has been run against a real Vault with this change. The tests
settle the predicate and the arithmetic; whether the model actually uses the
`Tags already on this note` line well is a judgement only real output settles.

## v0.21.4 — A tag you wrote files the Object (2026-08-10)

Classification read **one** input: the 768-d text embedding. Your own tags were invisible to
it, so a note tagged `f1` with an `F1` Collection sitting right there was assigned by cosine
similarity like anything else. This is the inverse of ADR-0031 ("a Collection stamps its
name as a Tag when it takes an Object") and closes that loop in the other direction.

- [x] **`sync::tag_filing_target`** — a `source <> 'ai'` tag whose name matches a Collection
  name files the Object there, ahead of centroid similarity. Matching runs both sides
  through `normalize_tag`, which is what makes it round-trip: ADR-0031's stamp kebab-cases
  `Project Ideas` into `project-ideas`, so an exact-string match would have failed against
  the app's own writes
- [x] **`'ai'` tags are excluded.** The tag suggester must never decide where things live —
  that would be the AI filing by the back door, which ADR-0024 keeps separate from pinning
  for exactly this reason. `'user'` and `'import'` both count: an Obsidian tag is your
  vocabulary too
- [x] **Several matching tags break the tie on similarity** — of the Collections your tags
  name, the Object goes to whichever it actually sits closest to, in the same centred space
  as the rest of the pass (v0.19.6). A Collection with no members has no centroid and so no
  score; it can still win, but only unopposed, with ties resolving on the lower id (uuidv7
  ⇒ the older Collection) so a pass is reproducible
- [x] **It never sets `filed_by_user`.** The rule is re-derived every pass, so deleting the
  tag returns the Object to ordinary assignment — and it cannot fight a drag, because a
  dragged card never reaches that loop (`membership_is_users`). A drag outranks a tag
- [x] **Un-filing now drops that Collection's stamp** (`tags::remove_collection_tag`, wired
  into `assign_to_collection_core`'s `None` branch). **This amends ADR-0031**, which said
  leaving keeps the tag on the grounds that vocabulary is a separate axis from membership.
  That stopped being tenable the moment a tag caused filing: the stamp from a drag-in
  re-filed the Object on the next Sync, so dragging a card *out* of a box did nothing at
  all, and v0.19.4's "leaving a box hands the card back to Sync" quietly stopped being
  true. It was the failing test that caught it. A move A → B still keeps **both** stamps —
  that is the half of ADR-0031 that stands
- [x] 7 tests (`v0_21_4_`), including end-to-end through `algorithmic_pass`: the tag wins
  over a strictly closer centroid, deleting it hands the Object back to similarity, and an
  `'ai'` tag files nothing

**Known residual, deliberately not widened:** an Object moved A → B → out keeps A's stamp
and will be re-filed into A. Reaching it needs a move-then-remove sequence, and the fix —
"remove every Collection-name stamp on un-file" — would delete vocabulary for Collections
the user never said anything about. Recorded at the call site.

**Wants an ADR (0035 is free).** The ownership rule this establishes — *a tag you wrote
outranks similarity; a drag outranks a tag; the AI's tags never file* — is a three-way
precedence order that ADR-0024 and ADR-0031 each describe one edge of. Not yet written.
**0035 is still reserved for it** — v0.24 below deliberately took 0036 rather than
closing the gap.

**Unverified:** no Sync has run against a real Vault with any of this.

---

## v0.24 — One warm light (mobile UI overhaul, ADR-0036)

A complete visual overhaul of `apps/mobile`. The palette is unchanged and ADR-0017 is
intact — what was missing was composition, not colour. The dark theme's ground was
already `#111111` with `#191919` cards; every surface on it was a flat fill with a
uniform border, which on a near-black ground reads as a hole rather than an object.

Anchored on three references the user pinned (a finance app, a fitness tracker, a
brain-health app). Their structure was taken — top-anchored bloom, slab surfaces with a
lit top edge, ~20px radii, grouped card stacks, big display type against tracked
overlines — and their hue was not. Cream light on near-black reads as candlelight;
their blue and pink read as chrome, and would have needed an ADR superseding 0017.

**IA is untouched by design.** Same five tabs, same routes, same `openRouteFor` fan-out,
same behaviour. This is a new visual world over the existing app, not a redesign of it.

### Foundations
- [x] **Six additive tokens** in `packages/shared/src/tokens.ts` — `surface-raised`,
  `surface-floating`, `hairline-top`, `hairline-bottom`, `bloom`, `glow-primary`.
  Desktop regenerates them as unused CSS vars; nothing on that side changes
- [x] **Ten new primitives** in `components/ui/` — `text` (the type scale replacing ~120
  ad-hoc class strings across 21 files), `surface`, `bloom`, `pressable-surface`,
  `group`, `segmented`, `sheet`, `button`, `screen-header`, `tab-plate`
- [x] **Switzer bundled** (Fontshare/FFL, four static weights, 250KB). `global.css`
  overrides `.font-medium`/`.font-semibold`/`.font-bold` to switch the font FAMILY —
  RN resolves a weight by family name and does not synthesise one, so without those
  three rules every heading in the app renders at 400, silently
- [x] **Four native deps** — `expo-linear-gradient`, `react-native-svg`,
  `@gorhom/bottom-sheet`, `expo-blur`. Blur is behind `BLUR_ENABLED` in `surface.tsx`
- [x] **~8 dead components deleted**, closing KNOWN_ISSUES' "Dead Diktafone leftovers
  still hold a third palette". Three hardcoded hexes removed with them

### Screens
- [x] Tab bar → opaque plate + inset pill + spring indicator. `TAB_BAR_HEIGHT` stays 58
  so no screen's bottom padding and no keyboard algebra moves
- [x] Stream — bloom, hero header, 20px bubbles with a lit edge, floating composer,
  cream send button, springing level meter
- [x] Timeline — the spine is an SVG gradient thread; nodes glow in their type tint
- [x] Browse, Search, Notes, Settings, note/memo/image detail, Pairing
- [x] Both `<Modal animationType="fade">` dialogs → one `Sheet` (`BottomSheetModal`,
  provider in `app/_layout.tsx`)

### Fixes found on the way (not cosmetic)
- [x] **`src/tw/index.tsx`'s TS2590 suppressions could never all be correct.** The
  complexity budget is global, so which wrapper tripped it moved when the new deps
  landed, and suppressing it there flipped it straight back. One loosely-typed seam now
- [x] **Search and Browse get keyboard handling for the first time** — both were
  documented as "presumed broken the same way the Stream was before v0.18.2"
- [x] **Notes drops its private `NoteRow`** for the shared `ObjectRow` — it was the
  fourth row idiom in an app whose CLAUDE.md forbids a fourth
- [x] **Browse's Tag rows stop pretending to be buttons.** Never navigable, but styled
  identically to folder rows, so they read as broken. Now visibly non-navigational
- [x] **`EmptyState` forwards `style`** — VirtualizedList passes an inverted list's
  counter-transform through that prop, so swallowing it renders upside down
- [x] **`lib/cn.ts`** (clsx + tailwind-merge, both already declared deps imported
  nowhere). Without it a caller's `className` can silently lose to the variant it means
  to override, since conflicts resolve by stylesheet order, not attribute order

### Exit criteria
- [x] `bun run tokens:check` clean; typecheck clean both apps; lint 0 errors (13
  pre-existing warnings, unchanged); 671 tests pass
- [x] `bunx expo export --platform android` bundles without error — every import
  resolves and the react-native-css pipeline runs over the new CSS
- [ ] **Install the APK on real hardware and work `docs/records/mobile_test.md` § v0.24 section by
  section.** Nothing here has rendered on a device. *2026-09-24: no longer true of rendering —
  v0.24 has run on the phone since release 0.8.0/0.9.0 and runs there today in 0.12.3. The
  section-by-section pass is still undone, which is why this stays open.*
- [x] **Confirm the four new native deps survive a prebuild** — this is the first build
  containing any of them. *Settled by every APK since release 0.8.0; ticked 2026-09-24.*
- [x] **Decide the tab bar.** Seen on hardware, pill-on-plate read as a floating slab
  of near-black on near-black, so v0.24.1 took the recorded "docked, rebuilt"
  fallback — contained entirely within `tab-plate.tsx`, exactly as designed
- [ ] **Judge blur on the device.** If it janks, flip `BLUR_ENABLED` to `false`

**Unverified, and the ambiguity is the risk:** this lands on top of v0.21, which has
also never been on hardware. A failure on the device could be the redesign or the phase
underneath it. Worth installing a build of plain `main` first to get a baseline.

### v0.24.x — fixes from looking at it on the phone

v0.24.1 and v0.24.2 are not a phase; they are what a screen looks like once it exists.
Recorded here because the code comments alone were starting to be the only record.

- [x] **v0.24.1** — the animations-on crash, the collapsed Timeline, colour collisions,
  and the tab bar's "docked, rebuilt" swap (see the exit criterion above)
- [x] **v0.24.2 — three centring defects, two root causes.** All three were reported as
  "off centre", and none of them was a spacing value that needed nudging:
  - The **focused tab's** icon+label sat left of and below its own indicator.
    `tab-plate.tsx` measured the indicator's geometry on the *padded* row while the tab
    items divided the *content* row — two boxes, one arithmetic. They share an unpadded
    parent now, so the indicator's slot and the item's slot are the same division of the
    same width.
  - The **Stream's Settings button** and **Notes' "New" button** sat high against their
    titles, by different amounts. `screen-header.tsx` aligned the row's two sides by
    their bottom edges and then lifted the actions 4px — a fudge, not a rule, and one
    whose error scales with the title's line height. The eyebrow moved out of the left
    column so the title and the actions can simply share a centre line.
  - **Notes was the only tab root not rendering its title at `display` scale**, so the
    title changed size when you moved between tabs. It is `hero` like the other four.
- [ ] **None of v0.24.2 has been seen on the device** — the reasoning is geometric and
  the two apps' layout engines agree with it, but that is not the same as looking.

## v0.24.3 — Semantic search stops returning the whole vault (desktop)

Typing anything into Search returned every Object in the vault. Not a ranking problem —
the vector half of `run_search` had **no relevance predicate at all**:

```sql
ORDER BY vec_distance_cosine(e.embedding, ?1) LIMIT ?2   -- ?2 = POOL_SIZE = 100
```

That is a sort of the corpus, not a search. On a 34-Object vault `LIMIT 100` never bites,
so every embedded Object entered the RRF fuse for every query; the keyword hits floated to
the top (two lists score them) and the other ~32 trailed behind in cosine order. Shipped
this way since v0.9 and invisible for as long, because the results were never *wrong* — the
right answer was always first, with the whole vault stapled underneath it.

- [x] **`VECTOR_MAX_DISTANCE` (0.60 cosine distance) — the ceiling that was missing.**
  Explicitly an estimate, not a swept optimum: `ASSIGN_THRESHOLD`, `DBSCAN_EPS` and
  `TAG_MIN_SIM` were all measured in v0.19.6 but **none transfer**, because they compare
  mean-centred document↔document pairs and this compares raw query↔document
- [x] **`POOL_SIZE` documented as not a relevance mechanism.** A vault over 100 Objects
  would have masked the symptom while fixing nothing
- [x] **`vector_search` extracted from `run_search`** — it had lived inline in an `async`
  command needing an `AppHandle`, which is why it had no tests while `keyword_search` and
  `tag_search` had them from day one
- [x] **Retrieval split from relevance** (`vector_search` ranks unfiltered,
  `apply_distance_ceiling` excludes) so a dev-build log can print the distances a
  too-tight threshold just rejected. A sweep that only sees its survivors is unsweepable
- [x] **`TESSERACT_SEARCH_MAX_DISTANCE`** env override, `#[cfg(debug_assertions)]`-gated so
  it cannot become shadow config in a release (ADR-0026)
- [x] 5 tests (`v0_24_3_`), incl. one pinning that a literal match survives a ceiling that
  rejects every vector — a mis-tuned threshold must cost recall, never return nothing
- [x] Full Rust suite 377 pass; `lint:rust` clean
- [x] **Swept on the real Vault (2026-08-14, 36 Objects, all embedded) — `0.55`.**
  Three bands, not two: ~0.29 exact, ~0.49–0.53 related, ~0.57+ tangential. Two queries
  with *differently placed* gaps — `mobile app tags and folders` (0.532→0.572) and
  `things I want to fix in Tesseract` (0.460→0.563) — both bracket 0.55, which is what
  makes it a threshold and not a fit to one query.
- [x] **`debug_label_distances` — the dev log names each Object beside its distance.**
  Added because the first sweep produced **0.47, which was wrong**, and wrong for a
  reason worth keeping: it read distances with no titles, so `app`'s 0.488 nearest
  neighbour looked like proof that nothing matched. It was *Cluly for mobile.* — the
  relevant band, thrown away as noise. At 0.47 the query `mobile app tags and folders`
  kept **1 of 4** genuinely relevant Objects. A distance without a title is
  unfalsifiable; a re-sweep must read names.
- [x] **Recorded: a bare category word is a bad semantic query.** `application` returns a
  0.035 spread across its top 8 (everything equidistant — the query vector sits near the
  corpus centroid); `mobile app tags and folders` returns 0.288→0.532 over the same
  Objects. Semantic search rewards a description; the keyword half is the right tool for
  a word the notes literally contain. This is an argument for keeping all three systems
  in the fuse, not for tuning one of them harder.

### Exit criteria
- [x] **Sweep `TESSERACT_SEARCH_MAX_DISTANCE`** and record the vault — done above.
  Re-run if the Vault's character changes, and **read titles, not numbers**
- [x] **Decide the space question — downgraded, not closed.** *Decided 2026-09-29 (v0.31.1):
  raw space stays. Re-swept on two Vaults (192 and 63 embedded Objects, 24 queries with
  titles read): real matches still sit well clear (0.18–0.49 for the right answers), and the
  one thing the narrow gap broke — gibberish reaching near-empty bookmarks at 0.41 — is
  handled by comparing against an empty query (`NULL_QUERY_MARGIN`), not by centring.*
  Search compares in **raw**
  vector space; `mean_center` is never called here. The sweep shows raw space *does*
  separate on this Vault: 0.29–0.45 for real matches against a 0.488 noise floor is a
  usable gap, so the prefixes (`QUERY_PREFIX`/`DOC_PREFIX`) are doing their job and this
  is no longer urgent. It stays open because the gap is **narrow** — converted to
  similarity that is 0.55–0.71 signal against 0.512 noise, which is the same compression
  `sync/config.rs:10` measured for raw document↔document pairs before v0.19.6 centred
  them. Worth revisiting if recall disappoints on a larger vault. Centring is still not
  obviously right: it subtracts the wrong vector across populations (the reason
  `TAG_MIN_SIM` stays raw). Measure before changing anything
## v0.25 — Remote semantic search on the phone (ADR-0037)

Planned in full in `docs/plans/v0.25-remote-semantic-search.md`. **Built 2026-08-15;
nothing verified beyond the suite.**

The phone can find an Object that *spells* what you typed and not one that *means*
it — `searchObjects` is FTS5 and there is no vector half. Putting the embedder on the
phone is exactly what v0.23 is removing, so semantic search executes on the desktop:
the phone sends a **query string**, receives **ranked ids**, and renders them from its
own local rows. Payload is a few hundred bytes and carries no Object content.

- [x] `GET /search?q=` on the desktop's axum API — authenticated, `revoked_at IS NULL`.
  It sits inside `server/mod.rs`'s `authenticated()` router, so it inherits the clause
  by construction rather than by remembering it
- [x] `run_search_core` extracted from the Tauri command so the route runs **the same**
  fuse. A second ranker on the HTTP side would make the phone the surface where two
  implementations disagree, with no way to tell that from a transport fault
- [x] Keyword / Semantic `Segmented` control on the phone's Search screen; Keyword is
  the default (D8) and both modes share a 400ms debounce
- [x] Rows resolved from local SQLite; an unsynced id is skipped, never blank-rendered
- [x] Desktop unreachable → local FTS + a visible notice. Never a hang. Four distinct
  sentences (cleartext / unreachable / failed / desktop-ran-keyword), because each one
  implies a different thing to do about it
- [x] Refused (not warned) over the cleartext LAN fallback until v0.22 lands ADR-0033.
  **Enforced on both sides**: the phone refuses before composing the request (reading
  `lanFallbackEnabled` off `/health`, which is what keeps the query off the wire), the
  desktop 403s (which is what stops the policy being enforced only by the party that
  benefits from skipping it). A missing flag reads as `true` — the gate fails closed
- [x] Local FTS gains prefix matching — `meet` finds `meeting`. Cheap, offline, and
  it improves the fallback the line above makes load-bearing
- [x] `bun run typecheck && bun run lint` clean; `bun run test` green (380 cargo /
  130 bun / 179 jest). New pure seams tested: `remote_search_mode`,
  `clamp_remote_limit`, `remote_search_allowed`, `orderByIds`, `ftsMatchQuery`
- [x] `scripts/api-smoke.ps1` extended with `/search` — 401 unauthenticated, 401 wrong
  token, 403 while the fallback is on, and the 200 path when it is off
- [ ] **`docs/records/mobile_test.md` § v0.25 worked through on real hardware.** Nothing above is
  settled by the suite: the route, the transport, the id resolution and the fallback
  are all untested layers by standing policy, and this lands on top of three phases
  that have never met a device either. §1 of that section proves the route with `curl`
  **before** the phone is involved, precisely because a failure is otherwise ambiguous
  four ways

### Still open from v0.24.3
The threshold sweep is done (`VECTOR_MAX_DISTANCE = 0.55`, read against titles). The
raw-vs-centred question stays open and downgraded — **if remote search on the phone
feels low-recall, that is the first thing to look at, not the threshold.**

## v0.24.4 — The first frame is ours (2026-08-15, mobile)

Sits after v0.25 in this file because it was written after it, not because it comes
after it — it belongs to the v0.24 visual series, which by v0.24.1's own note "is not
a phase; it is what a screen looks like once it exists."

**The launch screen had never been touched.** It was Expo's scaffold default and had
been shipping in every APK since v0.11: a `#FFFFFF` ground, `values-night/colors.xml`
an empty `<resources/>`, and `splashscreen_logo.png` the starter template's chevron.
So the first thing a user saw was a white flash carrying somebody else's logo, before
a `#111111` app. Three separate defects, one cause — nobody had looked.

Underneath it, `Theme.App.SplashScreen` was still the **pre-Android-12** form: parented
to `AppTheme` with a single `android:windowBackground`. Android 12 replaced that with a
system splash driven by `windowSplashScreen*` attributes and ignores `windowBackground`
entirely, so on any modern phone none of the configuration above was even being read —
the system drew the launcher icon on a default ground instead. And with no
`postSplashScreenTheme`, the activity never left the splash theme, leaving a splash
drawable as the window background behind every screen for the whole session.

### The native half — four hand-edited files
- [x] **`res/values/styles.xml`** — `Theme.App.SplashScreen` reparented to androidx's
  `Theme.SplashScreen` (from `androidx.core:core-splashscreen`, pulled in transitively
  by expo-splash-screen) with `windowSplashScreenBackground`,
  `windowSplashScreenAnimatedIcon`, `postSplashScreenTheme` and
  `android:windowSplashScreenBehavior`. This is the shape expo-splash-screen's config
  plugin emits, and core-splashscreen backports it below API 31, so there is no longer
  a legacy path to maintain alongside it
- [x] **`res/values/colors.xml` + `values-night/colors.xml`** — `splashscreen_background`
  is the `background` token in each theme (`#f9f9f9` / `#111111`). The night file had
  been an empty `<resources/>`, which is the whole of the white-flash bug
- [x] **`MainActivity.kt`** — `SplashScreenManager.registerOnActivity(this)` before
  `super.onCreate`, and `setTheme(R.style.AppTheme)` commented out. Both are required:
  switching themes before `installSplashScreen()` takes the splash attributes off the
  activity, which is precisely the state this project was in
- [x] **`res/drawable{,-night}/splashscreen_logo.xml`** — the Tesseract mark as a vector
  drawable in each theme's `primary`, authored from
  `packages/shared/assets/logo-3cube-mono.svg`. Two text files replaced five stock PNGs
  (deleted); the vector is crisp at every density and a palette change is a one-line edit
- [x] **`app.config.ts` gained the matching `expo-splash-screen` plugin entry.** It does
  not configure the build we ship — `android/` is committed and hand-patched — it exists
  so a future `expo prebuild --clean` regenerates this splash instead of restoring the
  placeholder. Third instance of that trap class, alongside the ABI pin and the release
  signing block; `docs/ops/git-release.md`'s Gotchas now lists all three

### The JS half — `components/splash.tsx`
The native splash can draw a ground and a mark and nothing else. This mounts over the
app, reproduces that frame exactly, and adds what the system splash cannot.
- [x] **The hand-off is an equality, not an approximation.** `ui/tesseract-mark.tsx`'s
  viewBox is the mark's own bounding box, so `MARK_DP` (160) is its rendered height; the
  vector drawable scales the identical 355-unit box into the same 160dp on the 288dp
  canvas Android hands a splash icon. Break that and the mark jumps at hand-off —
  **nothing will fail to build**, so `docs/records/mobile_test.md` checks it by eye
- [x] **`hideAsync` moved to the overlay's own `onLayout`**, from an effect keyed on
  fonts. The native splash is now dismissed only once its replacement is on screen
- [x] The warm bloom rises behind the mark, the wordmark fades in under it as `overline`
  (ADR-0036's hierarchy: the mark is the large thing, so the name must not compete)
- [x] **A wordmark is held back until Switzer is registered.** On font *error* the splash
  simply never shows one — better than a frame of Roboto on the launch screen
- [x] **A minimum hold**, so a warm start shows a launch screen instead of a flicker

### Reduce motion
- [x] **With the setting on, the splash does not animate at all** — a still frame that
  holds and cuts. Reanimated collapses every `withTiming` to its final value on its own
  (`ReduceMotion.System`), so a "keep the fades, they're only cross-dissolves" design
  would not have survived contact with the library; a device with animations off cuts
  between activities anyway, so matching the platform is the right answer
- [x] **`FADE_MS.reduced` is 0, and that is a bug fix rather than a tuning value.** With
  a non-zero fade that never runs, the overlay's opacity jumps to 0 while the component
  stays mounted — an invisible view swallowing taps
- [x] **The hold is shortened** (620ms → 380ms). With nothing arriving on screen, the
  longer hold reads as a stall rather than as a launch screen
- [x] **Nothing waits on an animation callback.** Every path off the splash is a JS
  timer, plus a 6s unconditional backstop. With animations disabled an animation is
  exactly the thing that might not run, and a splash that cannot leave is a dead app
  with no error message — the same call `_layout.tsx` already makes for a font error

### Fixed on the way
- [x] **A forced theme no longer flips in front of the user.** The Light/Dark/System
  preference is read from AsyncStorage asynchronously, so anyone who forced a theme
  against their OS launched in the wrong one for a few frames. `lib/theme-preference.tsx`
  now publishes a hydration signal (`useThemeHydrated`, a module store like
  `pairing-store` — the provider is rendered *by* the component that has to read it) and
  the splash waits on it, so the flip happens behind the splash. It has its own 1200ms
  watchdog: `.finally` covers a rejected read but not a promise that never settles
- [x] **`_layout.tsx` stopped returning `null` until ready.** That kept the bare native
  splash up, and once readiness included the theme it would have deadlocked outright —
  the provider that performs the read is inside the tree that was not being rendered.
  The providers mount immediately now; only the navigator waits, and it still mounts
  together with `PairingGate` because a `<Redirect>` needs a navigator to redirect within
- [x] **`res/drawable/ic_launcher_background.xml`** — dead resource (the adaptive icon
  uses `@mipmap/ic_launcher_background`; the splash plugin overwrites this path as an
  upstream quirk), but still compiled, and its `<bitmap>` item could not hold a vector

### Verification
- [x] `bunx expo export --platform android` clean, `bunx expo config --type prebuild`
  resolves the plugin, typecheck and lint clean, 179 mobile tests pass
- [x] Both themes rendered offline from the same geometry the app uses, to check
  composition — **a picture of the intent, not of the app**
- [x] **Nothing here has been on a device**, and it is below none of the waterline: it
  touches the Android manifest theme chain and `MainActivity.onCreate`, so the first
  build is the test. A wrong `Theme.App.SplashScreen` parent or a missing
  `registerOnActivity` fails at *launch*, not at compile. See `docs/records/mobile_test.md` § v0.24.4.
  *Ticked 2026-09-24: the launch risk is settled. Release 0.9.0 carried this and launched on
  the phone, and every release since has too. The checklist's by-eye items are still unworked.*

## v0.24.5 — The splash assembles (2026-08-15, mobile)

> **⚠️ The visual half of this section was reverted by v0.24.6 (below) and never shipped
> as an APK.** Every item about the layer split, the assembly, the bloom height, the
> breath and the shortened hold is **no longer true of the code** — `ui/tesseract-mark.tsx`
> draws the whole mark again and the drawables carry all four paths. What survives is the
> cost half: the three background jobs off the launch path, and pointer events released at
> fade start. Read v0.24.6 for why, and don't re-derive the split.

**Amended v0.24.4, which shipped in release 0.9.0.** Two of that section's claims were
made false here: the native drawables no longer carried the whole mark, and "the mark
does not jump at hand-off" stopped being the check — the hand-off became where the
animation began. **v0.24.6 put both back.**

v0.24.4 fixed a launch screen that was Expo's scaffold default. This is the pass that
asks whether the result belongs to the app it opens, and whether it costs anything.

### The gesture
The mark is a hypercube projection: nested cubes plus the edges between them. A system
splash cannot animate, and a JS splash cannot fade in a mark the system has already
drawn without un-drawing it first. So the two were split along the shape's own seams.

- [x] **The native drawables draw stage one only** — outer hexagon and middle cube.
  That is still the complete logo, so a launch that never reaches JS shows a finished
  thing rather than a fragment
- [x] **`components/splash.tsx` completes the projection over it** — the innermost cube
  settles in from 0.82 scale, then the web of connecting edges lights up, then the name.
  Objects first, then what relates them, which is both the shape's logic and the
  product's
- [x] **`ui/tesseract-mark.tsx` became layer-addressable.** `NATIVE_LAYERS` /
  `ASSEMBLED_LAYERS` name the split in TS; the drawables are the other half of the same
  decision. **They can disagree silently** — a layer that pops at hand-off, or one that
  never arrives — so `docs/records/mobile_test.md` checks it by eye
- [x] **The bloom rises with it**, and reaches the mark for the first time: `Bloom`'s
  default 0.42 height is anchored for screens whose content is at the top, and at
  centre-screen the ramp finished *above* the mark, leaving it in flat unlit ground
  looking pasted on. 0.62 puts it in the lower falloff — lit from above, ground still
  going dark below, which is the premise `ui/surface.tsx`'s lit top edge is built on.
  Still one light, same component, same off-centre `cx`
- [x] **A slow breath after the mark completes**, delayed past the assembly so it only
  ever begins on a cold start — the case where you sit looking at a finished frame
- [x] **The wordmark is `text-primary` dimmed to 0.55, not `text-muted-foreground`.**
  muted-foreground is a neutral grey (#b4b4b4 dark); neutral grey under a cream mark
  inside a warm bloom would be the only cold pixel on the screen

### Cost, which was the other half of the question
- [x] **Three background jobs came off the launch path** — `runPipelineQueue`
  (on-device Whisper/Qwen inference), `useSyncTrigger`'s first sync, and
  `checkOtaSilently`. All three fired on root mount, against font loading, the theme
  read, the first screen's queries and the splash's own timers. None has a deadline.
  They now wait for `splashDone`, which is ceilinged by the splash's 6s backstop.
  **The symptom was never a stuttery animation** — reanimated runs the splash on the UI
  thread, so a blocked JS thread could not touch the fade. It delayed `setLit` and the
  hold timer: the splash *left late*, indistinguishable from a slow launch
- [x] **The hold came down 620→500ms**, set to just outrun the assembly and nothing
  else. It is bounded and self-cancelling by construction: the timer runs from mount
  and the exit needs `ready && held`, so on a cold start it has already elapsed by the
  time it is consulted and costs zero. It is only ever spent on a warm start
- [x] **Pointer events released the moment the fade starts.** The app underneath is live
  by then; holding them meant a screen that looked ready and ignored you
- [x] **Everything is opacity or transform on the UI thread; every SVG is drawn once.**
  Three 160dp SVG views plus one gradient, stacked so animating the inner cube does not
  re-rasterise the hexagon around it. No new dependency — react-native-svg was already
  on every screen via `ui/bloom.tsx`
- [x] **Measured:** Android bundle unchanged at 7.5MB (the two new modules are ~6.4KB of
  non-comment source). The v0.24.4 asset swap remains a **168KB APK reduction** — five
  stock PNGs at 176,350 bytes replaced by two vector drawables at 7,834

### Reduce motion
- [x] **Unchanged in policy, cheaper in practice: the mark now renders as ONE
  `TesseractMark` instead of three stacked layers.** Nothing is animating, so the split
  has no purpose and costs three views. The rest stands — no animation at all, a
  shortened hold, `FADE_MS.reduced` of 0 so the overlay cannot outlive a fade it never
  ran, and no exit path that waits on an animation callback
- [x] The breath is gated on `reduceMotion` explicitly rather than left to
  `ReduceMotion.System` — an infinite `withRepeat` is where trusting the library is
  least safe, the same reason `SyncStatusDot`'s pulse branches

### Verification
- [x] `bunx expo export --platform android` clean, typecheck and lint clean, 179 mobile
  tests pass, the design detector reports nothing
- [x] The four-frame sequence rendered offline from the same geometry the app uses, to
  confirm the native frame reads as a finished logo on its own — **a picture of the
  intent, not of the app**
- [ ] **Still nothing on a device.** The layer split makes the hand-off newly visible:
  if `NATIVE_LAYERS` and the drawables disagree, the failure is a pop at the exact
  moment the eye is on the mark. See `docs/records/mobile_test.md` § v0.24.5

## v0.24.6 — The splash stops assembling (2026-08-15, mobile)

**Reverts v0.24.5's visual half. Keeps its cost half.** v0.24.5 never reached a phone, so
this un-does a design that got exactly one pair of eyes on a local build, which is the
cheapest place for it to fail. (This line used to add "release 0.9.1 was a desktop
installer only". That is unverified — 0.9.1's artifacts are archived in
`releases/v0.8.2-v0.9.1.7z` and were never opened, and the later releases it was inferred
from, 0.9.2 and 0.9.3, both did build APKs.)

### Why it lost
The layer split was internally coherent and wrong about the medium. The native frame is
on screen long enough to be *read as the logo*, not as a first act. So the launch
presented a bare cube-in-a-hexagon, held it, and then sprouted an inner cube and a web
of edges — which reads as a logo finishing loading, not as a logo assembling. A splash
gets about 400ms of attention and a gesture that needs a second to make sense has
nowhere to happen. "Build it inward, connections last" is a good story about the mark
and a bad thing to watch.

Nothing here is a defect report against v0.24.5's engineering. The animation was cheap,
correct, UI-thread-driven and accessible. It was simply worse to look at than the still
frame it replaced, and the still frame is free.

- [x] **The native drawables carry the complete mark again** — web, outer hexagon,
  middle cube, inner cube. All four files (`assets/splash/` ×2 and the
  `res/drawable{,-night}/` ×2 they are copied to) restored to their v0.24.4 content
- [x] **`ui/tesseract-mark.tsx` is whole-mark-only again.** `MarkLayer`, `LAYERS`,
  `MARK_STACK`, `NATIVE_LAYERS`, `ASSEMBLED_LAYERS` and the `layers` prop are gone —
  with the split reverted they had no caller, and a layer-addressable mark left lying
  around is an invitation to re-derive the decision. **The two-file contract it enforced
  is gone with it:** the drawables and the TS mark are once again the same shape, so
  there is nothing to disagree about
- [x] **`components/splash.tsx` restored to v0.24.4** — one `TesseractMark`, the bloom
  rising behind it, the wordmark under it, and a hand-off whose job is to be invisible.
  Hold back to 620/380ms, fade back to 300ms, bloom back to `Bloom`'s default height,
  no breath, wordmark back to plain `variant="overline"`
- [x] **The header comment now records why, not just what.** The revert is only durable
  if the next pass reads the argument against the split before rebuilding it

### The wordmark was racing the splash's exit (found while reverting)
- [x] **A real bug in the v0.24.4 design, not in v0.24.5's.** The wordmark waits for
  `fontsLoaded`; `_layout.tsx`'s `ready` is `(fontsLoaded || fontError) && themeHydrated`.
  So on any launch where the four Switzer faces settle last — the normal cold start —
  `fontsLoaded` flipping true started the wordmark's 340ms fade-IN at the same instant it
  started the 300ms fade-OUT. The two opacities multiply: the name ghosted in at roughly
  a third of full and died with the overlay. **It was never properly visible on the
  launch it was written for**, and every improvement to launch speed made it worse
- [x] **Fixed with a floor, not a delay.** `WORD_DWELL_MS` (fade + a 140ms beat at full
  opacity) measured from the wordmark's *arrival*; the hold still runs from mount, so on
  a launch where fonts were ready early this has long since elapsed and costs zero
- [x] **The new gate carries its own escape.** `fontsLoaded` false while `ready` is true
  means `_layout.tsx` saw a font error and there will be no wordmark — waiting anyway
  would park every font-error launch on the 6s backstop, which is the one failure this
  file refuses. The exit now has three gates and each has an out; `SAFETY_MS` still sits
  under all three
- [ ] **The native splash phase still has no wordmark, and that is unchanged.** The
  drawable draws the mark only. Putting type in it means converting Switzer glyphs to
  paths and risking Android's 192dp icon mask clipping anything below the 160dp mark —
  open question, not a regression

### Kept from v0.24.5 (none of it is visual)
- [x] **The three background jobs stay off the launch path.** `runPipelineQueue`,
  `useSyncTrigger` and `checkOtaSilently` still gate on `splashDone` (`app/_layout.tsx`,
  `api/use-sync-trigger.ts`). This was the genuinely valuable half of v0.24.5 and it is
  independent of what the splash draws
- [x] **Pointer events are still released the moment the fade starts.** Behaviour, not
  appearance — the app underneath is live by then

### Verification
- [x] `bun run --filter=@tesseract/mobile typecheck` clean
- [x] `bun run --filter=@tesseract/mobile lint` clean — 0 errors (13 pre-existing
  warnings, none in the touched files)
- [x] 179 mobile jest tests pass. Note what that is worth here: the splash has no unit
  test and cannot have a useful one, so a green suite means only that nothing else broke
- [x] No remaining references to the removed layer API anywhere in `apps/mobile`
- [ ] **Nothing on a device.** An APK carrying this now exists — releases 0.9.2 and 0.9.3
  each built one — so the blocker is no longer the build, it is that nobody has installed
  it. The check is by eye and it is one question: does the mark hold perfectly still
  across the hand-off from the system splash to the JS one? See `docs/records/mobile_test.md` § v0.24.6.
  *2026-09-24: it is installed now (release 0.12.3 is on the phone and launches), but nothing
  records anyone watching the hand-off, so the one question is still open.*

---

## v0.24.7 — A card's height stops being a guess (2026-08-15, desktop)

**User-reported, with a screenshot: "why are cards still flowing out of their container
boxes?"** An image card at the bottom of a HACKERHUT box hung past the box's bottom
edge. Fourth pass over box layout (v0.18.4, v0.19, v0.19.1, this) and the first one
that is arithmetic rather than a judgement call — which is the only reason a green
suite means anything here.

### The cause
`nominal_card_h` (`commands/canvas.rs`) is how tall a box believes a card is, and it is
the only height the layout ever gets — a real card's height is content-driven and the
DOM that knows it is in another process. v0.19.1 wrote one number per Object Type by
eye and, correcting for "the box is way bigger than its cards", rounded them **toward**
the cards. An image card is `max-height: 260` of picture plus a ~25px type row; it was
budgeted 250.

Under-estimating is not symmetrical with over-estimating. `layout_box` uses the same
number twice — for the row cursor *and*, via `measure_members`, for the box's own
height — so a low figure does not merely let one card overlap the row below it. It makes
the box itself too short, and the last row hangs out of the bottom with nothing left to
catch it. `ensure_box_fits`, the grow-only path, reads the same constant and so cannot
rescue it either. There was no code path anywhere in the app that knew a card's real
height.

- [x] **Every nominal is now an upper bound derived from the stylesheet that draws it**,
  not an estimate. A bound exists for all of them because every element on a card is
  either `max-height`-capped or line-clamped — nothing on a card is unbounded
- [x] **The arithmetic lives with the constants** in `sync/config.rs`: `KIND_ROW_H`
  (the type row every card carries, whatever its body), `BODY_TITLE_H`,
  `BODY_SNIPPET_H`, `NOMINAL_NOTE_H`. Text at the browser's `normal` line-height is
  costed at ~1.35× its font size, since `global.css` deliberately sets none
- [x] **Each arm of `nominal_card_h` cites the file that draws it** — `object-card.css`
  for image and drawing, `BookmarkCard.tsx` for bookmark, `CanvasCardBody.tsx` for
  custom canvas. Nothing in the build ties Rust to CSS, so the citation is the contract
- [x] **The corrections, in both directions.** image 250 → 287 · bookmark 220 → 285 ·
  custom_canvas 200 → 250 (its `n items` footer is *on top of* the type row, not
  instead of it) · note 120 → 137 · canvas_drawing 200 → 177 · everything else
  (pdf, video, voice_memo, task, contact, …) 100–150 → 84, because `.card-body` renders
  their title and nothing else — `snippetFor` returns "" for every type but note
- [x] **`MIN_BOX_H` stops being a second copy of the note height.** It is
  `HEADER + 2·BOX_PAD + NOMINAL_NOTE_H`, since the floor is defined as "room for one
  note". The same literal `120.0` previously lived in two files and had to agree
- [x] **No schema change, no migration, no ADR.** ADR-0023's decision is untouched —
  this corrects the constants its "nominal heights are a fiction" consequence named,
  and that consequence is now bounded rather than open-ended. Recorded as a Revision on
  the ADR

### Verification
- [x] `bun run lint:rust` (clippy `-D warnings`) clean; `bun run typecheck` clean both apps
- [x] **690 tests pass** — cargo 381 (+1) / bun 130 / jest 179
- [x] **The new test is proven non-vacuous.** `v0_24_7_a_card_never_hangs_out_of_the_
  bottom_of_its_box` spells the real card heights out from the CSS instead of reading
  `config`, precisely because every existing test was written in terms of
  `nominal_card_h` and therefore agreed with it. Re-pointed at v0.19.1's image budget it
  fails with *"an image card (285px from y=221) must fit inside a box 495 tall"*; with
  the CSS-derived bound it passes. That check was run, not assumed
- [x] **Not seen in the app.** A box only re-lays out on a membership change or a Sync
  pass, so existing boxes keep their too-short height until something touches them.
  See `docs/records/user_test.md` § v0.24.7 — the check is the screenshot that started this.
  *Seen 2026-09-28 on the TesseractTest desktop (`user_test.md` run log, v0.24.9 / v0.24.7):
  every box contains its cards: PASS.*

---

## v0.24.8 — Browse's folders become a grid (2026-08-15, mobile)

**User-reported, with two screenshots: the phone's Browse screen beside Spotify's
Library.** "Instead of all the cards appearing as a list can we have them appear as
cards/folders, in some manner similar to the desktop folder view implementation but also
how spotify does it." Four Collections filled a fifth of the screen as four
near-identical rows — glyph, name, count pill, chevron — and the rest was empty ground.

The desktop settled what a Collection card is in v0.20 D16: a **drawn folder**, a back
tab plus a front body, with the name beneath it and type-count chips where a file manager
prints "5 files". This brings that card to the phone as a two-column grid. Planned in
`docs/plans/v0.24.8-mobile-browse-grid.md`.

### What it is

- [x] **`components/ui/collection-tile.tsx`** — the folder tile. Drawn art at
  `aspectRatio: 4/3` (tab `46%×26%` in `border`, body inset `13%` in `secondary`), the
  origin glyph inside it, the name at two lines, then the type chips
- [x] **The tab is `border` and the body is `secondary`, same as the desktop's CSS** —
  `border` is darker than `secondary` in *both* palettes, so the tab reads as behind the
  body either way. The tokens are shared, so the two apps' folders are literally the
  same colours
- [x] **The body carries the lit top edge** (ADR-0036) rather than being a `Surface`:
  `Surface`'s gradient ring is a padded container and would fight the absolutely
  positioned tab. Same idiom as `object-row.tsx`'s tint disc
- [x] **Unfiled is a tile, first in the grid**, with the in-tray glyph. Not a
  `ListHeaderComponent` — that spans both columns and would hang a full-width row above
  the grid. It is dropped only when there is nothing anywhere, so a fresh Vault gets the
  empty state instead of one lone "Unfiled, 0"
- [x] **The Folders tab finally has an empty state.** It previously drew an empty card
  and no words

### The two decisions that are not styling

- [x] **The art is drawn, never a photo.** A mosaic of member images was the reference and
  was rejected on what the phone can actually do: `thumbnailPath` is a desktop filesystem
  path and never reaches the phone at all (`list_since_core` doesn't attach it), so photo
  art would mean lazily downloading full-size **originals** through `GET /attachments/:id`,
  one per tile. A drawn folder needs no bytes and can never be blank, stale or spinning
- [x] **Tile width is measured, never `flex: 1`.** `flex: 1` inside `columnWrapperStyle`
  stretches a lone tile in the last row to full width — and an odd number of Collections
  is the common case, so the bug would be visible almost always

### The chips, and why they are the risky part

- [x] **No new endpoint and no sync change.** The phone already replicates `objects`, so
  the type histogram is one more local `GROUP BY`. It could not have come over the wire:
  `GET /collections` returns a bare `Collection`, and `CollectionSummary`/`typeCounts`
  exist only behind the desktop's Tauri IPC
- [x] **One query for the whole screen**, not one per folder, with
  `COALESCE(primary_collection_id, '')` folding Unfiled into the same pass
- [x] **The grouping is a pure seam, `db/collectionCounts.ts`** — `db/queries.ts` imports
  `@op-engineering/op-sqlite` and is unreachable from jest, so the arithmetic lives where
  the suite can see it. Same split as `searchQuery.ts` and `moldParse.ts`
- [x] **The sort order is a cross-app contract.** Rust's
  `list_collections_with_counts_core` ends `ORDER BY COUNT(*) DESC, o.type`; the phone
  sorts identically in `groupTypeCounts`. Nothing in the build ties the two together, so
  a folder showing different chips on each device would look like a sync bug and be a
  sort bug. The test pins it
- [x] **No total-object count on the tile** (desktop D16's reasoning: the chips sum to it
  by construction, both guarded by `deleted_at IS NULL`). The cost is stated rather than
  hidden — the desktop parks the total in a `title` tooltip and **a phone has no hover**,
  so here it survives only in the accessibility label

### Untouched on purpose

- [x] **The Tags tab is unchanged.** Its rows are inert deliberately (v0.24 stopped them
  pretending to be buttons); tiles would undo that
- [x] **The drill-in is unchanged** — still local state rather than a `/collection/[id]`
  route. That is a real gap, and fixing it here would smuggle a navigation change into a
  layout phase
- [x] **No migration, no ADR.** Nothing is settled that ADR-0036 and v0.20 D16 do not
  already settle; `0038` stays the next free number

### Verification

- [x] `bun run --filter=@tesseract/mobile typecheck` clean
- [x] `bun run --filter=@tesseract/mobile lint` clean — 0 errors (13 pre-existing
  warnings, none in the touched files)
- [x] **188 mobile jest tests pass** (179 + 9 new in `db/collectionCounts.test.ts`)
- [x] **The sort test is proven non-vacuous.** Dropping the type tie-break from
  `groupTypeCounts` and re-running fails with `task` and `bookmark` transposed — the
  fixture is ordered so a stable sort alone cannot pass it. That was run, not assumed
- [ ] **Nothing on a device.** Every test here is arithmetic; the grid, the drawn folder,
  the odd-tile case and both themes are eye checks, and none of them can happen until an
  APK is built. See `docs/records/mobile_test.md` § v0.24.8. *2026-09-24: an APK carrying this
  is installed (release 0.12.3); the eye checks are still unworked.*

---

## v0.24.9 — A box you arrange yourself (2026-08-17, desktop)

**Why v0.24.7 looked like it had not shipped.** The card-height correction went out in
release 0.9.3 and changed nothing on screen, because `layout_box` runs on membership
changes and never on launch — so every existing box kept the old engine's stored
height. Confirmed against the real Vault before writing any of this: HackerHut was
still rows at +64/+204/+474/+614 and `canvas_box_h = 888`, byte for byte the old
engine's output, in an app that already had the fix compiled in.

Then two things the user asked for on the back of it, and one defect found while
building them.

### The measurement that settled v0.24.7
Read off the attachment files rather than guessed from the screenshot:

| image | intrinsic | renders | card |
|---|---|---|---|
| F\*CK NETWORKING | 1080×1350 | 260 (the `max-height` cap) | **285** |
| (Tesseract box) | 1080×2392 | 260 | **285** |
| hackerhut_logo | 1135×1135 | 240 | 265 |
| (App Ideas) | 1080×499 | 111 | 136 |

HackerHut's last row had 274px. The portrait card needed 285 — an 11px overhang, and
the reason it looked intermittent is that only portrait sources hit the cap.

### The one-time pass
- [x] **`db::open` lays every box out once**, keyed off the `user_version` the file
  arrived with (`< 16`). Not a migration on purpose: `layout_box` is Rust, and
  re-deriving its arithmetic in SQL is how two layout engines start disagreeing —
  the failure ADR-0023's "one layout engine" section exists to prevent
- [x] **It never fails the open.** A box that will not lay out is cosmetic; refusing to
  start over one would turn it into a Vault the user cannot reach. Logs and continues
- [x] **It respects the lock**, which is free on the launch it first runs (0016 defaults
  every row unlocked) and correct if it is ever reached for again

### A box gets a right-click menu (it never had one)
- [x] **`components/BoxContextMenu.tsx`.** Right-clicking a box used to open the Rename
  dialog outright — the one thing on the canvas whose right-click was a single action
  rather than a menu. Rename is the first entry, so the old gesture still lands where
  it always did
- [x] **Tidy up now** — `relayout_collection`, the manual layout pass. Worth having even
  unlocked: a box whose cards changed height sits wrong until something touches it
- [x] **Lock / Unlock arrangement** — `set_collection_layout_locked`
- [x] **No Delete.** Merge and delete stay in the Folders screen, which is where the
  member count and the merge target are visible. Deleting a box from a canvas showing
  neither is the more dangerous half of the same action with less information
- [x] Hand-rolled + `useMenuFit`, matching `CardContextMenu` — a Radix trigger fights
  the surface's own hit-testing (KNOWN_ISSUES § UI overhaul)

### Locking (ADR-0038, migration 0016)
- [x] **`collections.layout_locked`, and it is deliberately not called `pinned`.**
  CONTEXT.md reserves Pinning for Objects and for claims **Sync** must respect; this
  one's audience is `layout_box`. ADR-0024 exists because two claims once shared one
  flag — `objects.pinned` and `objects.box_placed` already sit close enough
- [x] **Locked stops the arrange step and nothing the user does.** New members are still
  accepted (it falls through to the grow-only `ensure_box_fits`), a card dragged inside
  it now *stays* — which is also the answer to v0.19.1's snap-back complaint — the box
  still moves, and **Tidy up runs straight through the lock**, because a click now
  outranks a preference set earlier and a lock with no way back is a trap
- [x] **The box label carries a lock glyph.** Locking is invisible by construction;
  without a mark, "why isn't this one tidying?" has no answer on screen
- [x] **CONTEXT.md defines Locking**, with its own _Avoid_ line, and the invariants list
  gains it as the second Collection-scoped claim Sync ignores

### Moving a box moves what is in it
- [x] **Found while building the above, and it predates all of it.** A box and its
  members are separate rows in absolute coordinates, and only the box's row moved — so
  dragging a box slid the frame off its own cards. An unlocked box's next layout pass
  hid it; a box with pinned cards, or a locked one, just left them behind
- [x] **`update_collection_bounds_core` translates every member by the corner's delta**,
  in one transaction with the bounds write — a half-moved box has nothing to repair it
- [x] **Held cards travel too.** A pinned card claims a spot *inside the box*
  (ADR-0023), not on the canvas; carrying the box out from under it breaks exactly what
  pinning protects
- [x] **Inbox-scoped** through `box_members`, so a Custom Canvas child filed here is not
  dragged around by a box on another board (D14). **A pure resize translates nothing**

### Verification
- [x] `bun run lint:rust` (clippy `-D warnings`) clean; `bun run typecheck` clean;
  `bun run lint:ts` clean (13 pre-existing mobile warnings, none in touched files)
- [x] **747 tests pass on the merged tree** — cargo 389 (+8) / bun 130 / jest 228. The
  jest half is v0.24.10's, merged from `99f1910` before this landed; the +8 are the Rust
  tests this version adds
- [x] **The 8 new tests were proven non-vacuous.** Neutering the lock check and the
  member translation fails **5** of them; the 3 that still pass are the negative
  controls (a resize carries nothing, a Custom Canvas child is untouched, a
  Collection with no box is not counted), which is what they should do
- [x] **Nothing seen in the app.** Everything here is judged by watching a box move.
  See `docs/records/user_test.md` § v0.24.9 — and note the first step is the one that finally
  settles v0.24.7 as well. *Seen 2026-09-28 on the TesseractTest desktop: the box menu,
  flipping near the bottom, Tidy up, Lock/Unlock with Sync leaving a locked box alone, a box
  drag carrying its cards: PASS. The one FAIL (Ctrl+Z after a box move left the frame behind)
  was fixed and re-checked in v0.31.1.*

---

## v0.24.10 — The Timeline can be asked a question (2026-08-17, mobile)

**User-requested.** "In the mobile timeline view i want to add a filter by date/month/range
of dates etc setup — the button should come the same way the settings button comes on the
stream view, but i'm not sure if i want it to navigate to a new page or not." The Timeline
read the newest 100 Objects and rendered all of them; finding March meant scrolling past
everything since. Planned in `docs/plans/v0.24.10-mobile-timeline-date-filter.md`.

Three decisions were settled with the user first: **a sheet rather than a route**, **a
hand-drawn calendar rather than a native date-picker dependency**, and **the filter resets
when you leave the tab**.

### What it is

- [x] **A funnel `IconButton` in `ScreenHeader`'s `right` slot** — the same slot, the same
  component and the same 36px backed circle as the Stream's Settings gear. That slot already
  existed and the Timeline was passing nothing into it, so the affordance cost no plumbing
- [x] **`components/timeline/FilterSheet.tsx`** — five preset pills (All / Today / This week
  / This month / Last 30 days) over a month calendar with `‹ ›` paging, on the existing
  `ui/sheet.tsx`. No new route, no second header, no back handling
- [x] **`lib/timeline-filter.ts`** — every date calculation in the feature, importing
  nothing, so jest can reach all of it. Same split as `moldParse.ts`, `searchQuery.ts` and
  `collectionCounts.ts`
- [x] **An active filter shows as a chip under the header**, the header glyph goes cream and
  filled, and the ✕ beside the chip clears without reopening the sheet

### The decisions that are not styling

- [x] **A sheet, not a route (D1).** A filter modifies the list you are looking at, so the
  list stays on screen while you choose. A pushed screen hides the thing the choice is about
  and makes undoing a wrong pick cost a back-navigation
- [x] **No `@react-native-community/datetimepicker` (D2).** It has **no range mode** — one
  date per invocation, so a range would be two OS dialogs stacked over the sheet — it is
  drawn by Android in the system font and accent, which is what ADR-0036 exists to prevent,
  and it ships native code, which would make the next APK the first place a linking problem
  could surface on a mobile side that already has three unseen changes on it
- [x] **The filter is a WHERE clause, never a `.filter()` on the result.** `PAGE_SIZE` caps
  the read at 100 rows, so filtering afterwards answers "which of the newest 100 Objects are
  from March?" and renders March as empty on any Vault with 100 newer captures — silent,
  correct-looking, and worse the more the Vault is used
- [x] **A half-open `DateRange` and an inclusive `DaySpan` are different types**, with one
  conversion between them. The half-open form includes 23:59:59.999 of the final day with no
  `endOfDay` anywhere; the inclusive form is what tapping the 8th and the 14th produces
- [x] **Day arithmetic goes through `Date(y, m, d + n)`, never `+ 86_400_000`** — a day
  either side of a DST boundary is 23 or 25 hours, so fixed-ms stepping loses or duplicates a
  day twice a year. (`bucketTimeline` predates this and still steps in ms; new code does not
  copy it)
- [x] **The `week` preset agrees with `bucketTimeline`'s "This Week" bucket, and a test pins
  it.** They render on the same screen, one inside the other — a disagreement would put a
  month-name header inside a This-week filter with no way to tell which half was lying
- [x] **The calendar is always six rows.** The sheet is `enableDynamicSizing`, so a grid
  whose height follows the month makes the sheet jump on every page — and paging is the one
  thing you do repeatedly in it
- [x] **Presets apply and close on one tap; a range needs Apply.** The sheet closes exactly
  when the choice is complete, and a preset is complete when tapped
- [x] **The filtered empty state does not claim the Vault is empty** — "Nothing in this
  range", not "Nothing captured yet"
- [x] **Future days are dimmed and inert**, because a range ending in the future can only be
  empty, and an accidental empty result is indistinguishable from a sync failure
- [x] **The filter resets on leaving the tab (D3)** — screen-local state, the rule Browse's
  drill-in already follows

### Untouched on purpose

- [x] **The desktop's Timeline.** Different screen, its own question
- [x] **Type / tag / Collection filtering.** The ask was dates
- [x] **Pagination.** The screen has never had any, filtered or not — see Risks in the plan
- [x] **No dependency, no migration, no ADR.** Nothing here is settled that ADR-0036 does
  not already settle, so no ADR number is claimed — this branch deliberately took v0.24.10
  rather than v0.24.9, because a parallel desktop change had already claimed that number
  and ADR-0038 while this was in a worktree

### Verification

- [x] `bunx tsc --noEmit` in `apps/mobile` — clean
- [x] `bunx expo lint` — 0 errors (13 pre-existing warnings, none in the touched files)
- [x] **228 mobile jest tests pass** (188 + 40 new in `src/lib/timeline-filter.test.ts`)
- [x] **The `bucketTimeline` cross-check is proven non-vacuous** — changing the `week`
  preset's start from `addDays(today, -6)` to `-7` fails three tests, including both
  agreement tests. Run, not assumed
- [ ] **Nothing on a device.** Every test here is arithmetic; the grid, the band across a
  week, the chip, the sheet's height while paging and both themes are eye checks, and none
  can happen until an APK is built. See `docs/records/mobile_test.md` § v0.24.10. *2026-09-24:
  an APK carrying this is installed (release 0.12.3); the eye checks are still unworked.*

## v0.24.11 — The security pass (2026-08-22, desktop)

**Assessment-driven, not user-requested.** A white-box review of the monorepo
(`strix_runs/tesseract_2f14/`, summarised in `docs/ops/security_findings.md`) returned 20 findings:
3 application-level and 17 dependency CVEs. All three application findings were traced to
source and confirmed before any code moved; each is fixed here, one at a time, with its own
gate. **Desktop only — no mobile change, no migration.** Settles **ADR-0039**.

Four decisions were taken with the user first: **flip the LAN-fallback default and defer
token expiry**, **a wide address blocklist with a Settings opt-out**, **follow redirects
manually rather than refusing them**, and **runtime dependency CVEs first, dev tooling
second**.

### The cleartext LAN fallback stops being the shipped default (vuln-0018)

- [x] `default_allow_lan_fallback()` returns **false**. A fresh Vault binds the Tailscale
  address alone, or refuses to start Phone sync and says so — `choose_bind`'s existing
  message already names both ways out, and is unchanged
- [x] **No upgrade is affected, and that is checkable rather than hoped for.**
  `write_config` serialises every field, so every `config.json` the app has ever written
  carries an explicit `allowLanFallback`, and `#[serde(default)]` fires only for a missing
  one. `v0_24_11_lan_fallback_is_off_by_default_but_a_written_value_wins` asserts both
  halves — the new default *and* that a written `true` still wins
- [x] **ADR-0032's D14 rationale is retired, not quietly contradicted.** It read
  "defaulting it off would break every working setup on upgrade"; that was wrong on its own
  terms. The ADR now says so in Consequences
- [x] **`FirstRun.tsx` says what the switch costs**, in the same idiom as the close-to-tray
  row — Phone sync is off, Tailscale is the encrypted path, the Wi-Fi fallback sends notes
  and the device token in the clear
- [x] The Settings warning the assessment asked for **already existed** (`Settings.tsx`,
  since v0.21) and was left alone. A second one is noise

**Token expiry is deferred on purpose**, and ADR-0032 § Consequences now carries the note
for whoever builds it: `devices` has no expiry column, so a captured token is valid until
revoked by hand; bounding that needs a migration *plus* renewal on the phone, and the
renewal half has two failure modes to design around (a desktop off longer than the TTL
strands the phone; a racing renewal writes a stale token and locks it out silently — the
`PairingGate` shape). ADR-0033's encrypted transport removes the threat it defends against,
which is why it is sequenced first.

### A preview stops being fetched from anywhere the desktop can reach (vuln-0019, ADR-0039)

`fetch_preview`'s entire guard was `url.starts_with("http://")`. A paired device can write
`objects.content` verbatim, so it could aim this machine at `127.0.0.1`, the router, a NAS
or `169.254.169.254` and read the page title back out of `ai_title`.

- [x] **`is_forbidden_preview_target`** — loopback, unspecified, RFC1918, link-local,
  unique-local, multicast, broadcast, CGNAT `100.64/10`, and the two notations that write an
  IPv4 address inside an IPv6 one. Pure, and spelled out address by address in its test
- [x] **`preview_host_of` parses instead of prefix-matching.** `http://2130706433/`,
  `http://0x7f000001/`, `http://0177.0.0.1/` and `http://[::ffff:127.0.0.1]/` are all
  loopback and all four passed the old check; `Url` folds them to what they denote first
- [x] **Hostnames are resolved and *every* returned address is checked** — which is what
  closes the wildcard-DNS family (`127.0.0.1.nip.io` and relatives). Resolved with
  `tokio::net::lookup_host`, **not** `std::net::ToSocketAddrs`: the assessment's own patch
  used the latter, which is blocking DNS inside an `async fn`
- [x] **Redirects are followed by hand, five hops, validating each.**
  `Policy::none()` on the client plus `fetch_and_follow`. Refusing redirects outright (what
  the report proposed) would silently kill previews for every site that does `http`→`https`
  or bare→`www`, which is most of them
- [x] **The `og:image` hop goes through the same guard.** Its target comes out of the
  fetched page, so it is exactly as untrusted as the URL we were handed
- [x] **`allow_private_link_previews`** (config + `SettingsPatch` + a nested Settings row,
  default off) is the way back for a self-hosted bookmark. It relaxes the **address** check
  only — the http(s) allowlist is not a setting

### `POST /pair` gets a per-source throttle (vuln-0020)

- [x] **`pair_rate_limit`**, layered on the public router alone. `MAX_CODE_ATTEMPTS` caps
  wrong guesses *per code* and codes regenerate without limit, so five junk requests killed
  whichever QR was on screen, forever, on repeat — from the network or from any web page,
  since nothing validates `Origin` or `Host`
- [x] **Burst 20 per 60s per source address.** A phone sends one request per pairing
  attempt; `scripts/api-smoke.ps1` sends one. Deliberately *not* on the authenticated
  router, where a sync run is many requests per second by design
- [x] **The arithmetic is a pure seam** (`spend_pair_budget`, `prune_pair_budgets`) because
  the axum surface here is untested by policy. Four tests: burst exhaustion, refill only
  when the window closes, no accrual while idle, per-address independence, and that pruning
  keeps an address still inside its window

### Dependency CVEs — 13 of 17 cleared, and two assumptions were wrong

- [x] **Runtime first** (`overrides` in root `package.json`): mermaid `11.16.0 → 11.17.0`,
  dompurify `3.4.11 → 3.4.14`, nanoid `3.3.3 → 3.3.18`, postcss `8.5.16 → 8.5.26`. mermaid
  and dompurify ship inside the desktop bundle through `@excalidraw/excalidraw`, and
  dompurify is a sanitiser — GHSA-55q2 is a bypass of the thing whose whole job is being the
  boundary. **12 CVEs**
- [x] **js-yaml `4.3.0`/`3.15.0 → 4.3.1`** — 1 more. The report's one-block fix was called
  unsafe here on the grounds that v3→v4 removed `safeLoad`; **checking the consumer
  disproved that**: `@istanbuljs/load-nyc-config` calls `.load()`, which exists in both.
  Verified under `jest --coverage`, which is the only path that reaches it
- [ ] **brace-expansion stays pinned, and this one is the reverse.** It looked like the
  safer of the two and is not: v1 is `module.exports = expandTop`, a bare function, while v5
  exports a **named** `expand`. minimatch v3 does `var expand = require('brace-expansion')`
  then `expand(pattern)`, so forcing v5 gives `expand is not a function` at runtime — in
  eslint's and jest's globbing, where nothing would typecheck it first. 2 CVEs unfixed, both
  dev-only
- [ ] **image-size `1.2.1` has no published fix** (vuln-0009/0010). It arrives through
  metro/expo; tracked in `docs/records/KNOWN_ISSUES.md`, not fixed

### Untouched on purpose

- **The §4 hardening watchlist** — `"csp": null`, `opener` permission scoping, IPC path
  validation, download hash pinning, mobile `allowBackup`/OTA signing. Real, and its own
  phase; folding it in here would have made four verified changes into one unverified one
- **`retry_failed_on_launch` still re-arms refused preview jobs.** Harmless now — a refused
  job re-runs the same check — but the amplifier is unchanged and ADR-0039 says so
- **DNS is resolved twice** (once by the guard, once by reqwest at connect). The rebinding
  gap that leaves is stated in ADR-0039 rather than closed; closing it needs a pinned
  custom resolver

### Verification

`typecheck` / `lint:ts` / `lint:rust` / `tokens:check` all green. **cargo 400 (+11) / bun
130 / jest 228** — 758 total, every count re-run rather than carried forward. The desktop
frontend bundles (`vite build`), which is what confirms the mermaid/dompurify overrides
didn't break the drawing feature's chunks.

**Nothing here has been seen running.** The suite settles the address arithmetic, the
budget arithmetic and the fact that the guard is *wired* rather than merely present
(`v0_24_11_fetch_preview_refuses_a_private_target_without_touching_the_network` fails with
a connection error instead of a refusal if `fetch_preview` ever stops calling it). It
cannot settle the one regression that matters — whether a real redirecting bookmark still
gets its title and thumbnail — because no test in this repo may make a network request.
`docs/records/user_test.md` § v0.24.11 is the only thing that closes it.

## v0.24.12 — One mark, one generator (both apps)

Extends ADR-0017's "one palette, generated" to the mark itself. **ADR-0040.** The
green is gone from every live surface; nothing here has been seen running.

### The mark stops existing in seven places

- [x] **`brand/` is a new workspace** — `geometry.ts` (path data, stroke widths, the
  optical-sizing rule), `build.ts`, `README.md`. `bun run brand` regenerates; `bun run
  brand:check` fails on stale output, same shape as `bun run tokens`
- [x] **Colour comes from `packages/shared/src/tokens.ts`**, not a local `tokens.json`
  — takyon carries one because its palette is unlocked and this one is not (ADR-0017).
  That is why the build step is `bun` and not `node`
- [x] **`packages/shared/src/mark.ts` is generated** and exported from the package
  index; `tesseract-mark.tsx` holds no path data any more
- [x] **The `MARK_DP` / `0.4507` hazard is closed by construction.** Both halves are
  emitted from `MARK_DP` and `MARK_DP / BOX.h`. The three renderings still exist —
  react-native-svg cannot read a vector drawable and the native splash runs before
  React — but they cannot disagree about the shape
- [x] **47 generated files**, every one carrying a do-not-edit header where the format
  allows one

### No green anywhere

- [x] **Plate is `DARK.background` `#111111`, glyph is a warm four-stop gradient**
  (`MARK_GRADIENT` in `tokens.ts`) whose midpoint is exactly `DARK.primary`. The icon
  takes the dark frame on **both** themes because a taskbar button and a launcher tile
  cannot follow one
- [x] **Warm, not the pre-existing cold silver** — ADR-0036 makes one warm light the
  premise of both apps, and a grey mark would be the only element not lit by it
- [x] **`#7C9082` removed from `app.json`, `values/colors.xml`, `logo-3cube-bg.svg` and
  every raster.** It was inherited from the Diktafone fork and appears in no palette;
  ADR-0017 removed it from mobile's UI in v0.24 and never reached the icons
- [x] **The gradient is icon-only.** Tray (one flat colour by format), Android
  monochrome (a stencil — only alpha survives) and the splash drawables (must equal
  `tokens.primary`, or the hand-off flashes) all stay flat

### Optical sizing, because a wireframe does not downscale

- [x] **Each layer is floored in device pixels** (`MIN_PX`); a tier decides only the
  canvas fraction and which layers exist. Below 32px the web and inner cube are dropped
- [x] **Fixed per-tier stroke constants were the first cut and are rejected** — they
  were not monotonic and nothing checked it: a hand-tuned 32–63px recipe carried the
  web while the 64–127px one above it dropped it, so a 64px icon rendered with visibly
  *less* of the mark than the 48px one beside it. Caught by looking at a contact sheet,
  which is not a mechanism; deriving from a floor makes it unwriteable
- [x] **Every raster is authored at its own size**, never downscaled — including each
  ICO frame and each tray polarity

### The tray, which did not exist

- [x] **Two polarities**, `tray-{dark,light}.{png,ico}`, embedded via `include_bytes!`
  because the tray is built first in `setup`
- [x] **`SystemUsesLightTheme`, not `AppsUseLightTheme` and not `config.json`'s
  `theme`.** Windows lets those disagree ("Choose your mode: Custom") and the
  notification area follows the system one; `config.json`'s theme is a claim about this
  Vault's UI, not this machine's shell (ADR-0026)
- [x] **A thread blocked on `RegNotifyChangeKeyValue`, not a timer** — this process is
  long-lived by design since v0.19.7, so a poll runs for the life of the machine to
  catch an event that happens a handful of times
- [x] **Falls back to the window icon if the PNG will not decode.** A wrong-shaped tray
  icon is cosmetic; a tray that failed to build is an unkillable invisible process
- [x] `tauri`'s **`image-png`** feature enabled — `Image::from_bytes` has no decoder
  without it. `decode_rgba` stays on the `image` crate, whose coverage is wider

### The favicon that had been a 404 since the project was scaffolded

- [x] **`apps/desktop/public/` now exists.** `index.html` had asked for `/icon.png` with
  no public directory in the app, so the WebView showed Vite's default mark for the
  whole life of the project. SVG first, PNG fallback

### Android's launcher layers are re-pointed, not replaced

- [x] `mipmap-anydpi-v26/ic_launcher{,_round}.xml` now name `@color/iconBackground`,
  `@drawable/ic_launcher_fg` (PNG) and `@drawable/ic_launcher_monochrome` (vector)
- [x] **Foreground is a raster and monochrome is a vector, deliberately.** A vector
  drawable can carry a gradient stroke (`aapt:attr`, API 24+), but one an OEM's renderer
  declines leaves an invisible icon at runtime with nothing failing at build time
- [ ] **The stale green webps cannot be removed.** `android:icon="@mipmap/ic_launcher"`
  needs a non-v26 fallback to resolve against, so **API 24–25 still shows green**.
  Android 7.x only; tracked in `docs/records/KNOWN_ISSUES.md`

### Verification

`typecheck` / `lint:ts` / `lint:rust` / `tokens:check` / `brand:check` all green, and
`brand` is now inside `typecheck` and `lint:ts` — that seam is what catches a generator
interpolating a field that does not exist, which happened once during this phase and
produced `outer: undefined` in a generated module. **cargo 403 (+3) / bun 130 / jest
228** — 761 total. `apps/desktop` also builds (`vite build`), which is what confirms
`public/` reaches `dist/`.

**Nothing here has been seen running, and the suite cannot help.** Three Rust tests pin
that both tray polarities exist, decode, and are different files — the third would catch
a palette edit that made them the same colour, which is silent otherwise. Nothing in the
repo can look at a taskbar, a launcher tile or a splash hand-off. `docs/records/user_test.md` §
v0.24.12 and `docs/records/mobile_test.md` § v0.24.12 are the only things that close this.

## v0.24.13 — the titlebar is not a launcher (desktop)

A same-day follow-up to v0.24.12, found by looking at the app rather than at a
contact sheet. **ADR-0040 amended.** Nothing mobile changed.

### The window icon splits off from the app icon

- [x] **`icons/window-icon.png` is plateless; `icon.ico` keeps its plate.** Windows
  draws the *window* icon in the titlebar, the taskbar button while the app runs, and
  Alt-Tab; the installer, Explorer, the Start tile and the uninstall entry use the
  bundle. v0.24.12 gave all of them the same plated raster
- [x] **The plate is right where the icon is an object among other objects** — a Start
  tile, a launcher, a downloads folder — and wrong in the app's own chrome, where a
  near-black rounded square 16px tall on a `#f9f9f9` titlebar reads as a hole punched
  in the window frame
- [x] **Set from Rust** (`tray::apply_window_icon`, called from `lib.rs` **before**
  `win.show()` — swapping after is a visible flicker on cold start). It cannot be done
  in `tauri.conf.json`: **Tauri v2's `WindowConfig` has no `icon` field**, which was
  checked against the generated schema rather than assumed
- [x] **Decode failure logs and falls back to the bundled icon.** The wrong look is a
  far better outcome than a window that does not appear

### A second gradient ramp, and why that is not duplication

- [x] **`MARK_GRADIENT_BARE`** — the same warm hues shifted down. `MARK_GRADIENT` runs
  from near-white to a mid tan and is only legible because every stop has `#111111`
  under it; on transparency its light half is simply not drawn, and on a light titlebar
  the top-left third of the mark disappears
- [x] **One fixed asset, not a theme-swapped pair like the tray** — a single image
  serves both the titlebar (which follows the *app* theme) and the taskbar button
  (which follows the *system* theme), and Windows lets those disagree
- [x] **The cold silver of the pre-v0.24.12 icons was considered and rejected.** It is
  what "the same as previous versions" literally meant, but a rendered comparison
  showed it washed out on a light titlebar — its `#fbfbfc` end vanishes into
  `#f9f9f9`. The old icons had this problem; matching them would have inherited it
- [x] **Android is untouched.** An adaptive icon's background layer is mandatory and a
  transparent one renders as a solid square anyway, so there is nothing to remove

### Verification

`typecheck` / `lint` / `brand:check` / `tokens:check` green. **cargo 404 (+1).** The
brand typecheck earned its place again: `type Ramp = typeof MARK_GRADIENT` compiled
until a second ramp existed, then failed with *"Type `"#e8c9a8"` is not assignable to
type `"#fff6ea"`"* — the `as const` objects have string *literal* stop types. Fixed
with a structural interface.

The new test asserts the window icon decodes **and is not byte-identical to
`32x32.png`** — re-pointing the generator at the plated raster would otherwise put the
black square back silently.

**A mock of the titlebar at 1:1 was rendered and looked at**; the app itself has not
been launched with this build. `docs/records/user_test.md` § v0.24.13 is what settles it, and step 4
is the one that catches the split having been applied too widely.

## v0.27 — The desktop stops guessing whether the phone is synced

A pill in the bottom-right of the Inbox answers "is my phone synced?" without a trip to
Settings — and answers it from the phone's own account of itself. **Migration 0017**
(schema 16 → 17), **ADR-0042**, two new authenticated routes, one new Tauri command, one
new mobile trigger. Both apps.

Prompted by "there's no proper location in the desktop app for me to see if the mobile is
synced up or not", and then, on being shown what the desktop actually knew, "but that
isn't the best way to get the information about the sync?" — which was correct, and is
why this is a phase rather than a pill.

### What the desktop knew, and why it was not enough

- [x] **`devices.last_seen_at` witnesses that the phone *spoke*, never what it said.** It
  is written from `auth_middleware`, throttled to once a minute, and a pull, a push, an
  attachment upload and a bare `/health` probe are the same event to it
- [x] **It cannot see the phone's queue at all.** `objects.needs_push` lives on the phone,
  and an unsent capture in a pocket is exactly what a person means by "not synced"
- [x] **And there was no channel to ask through.** Every exchange is the phone's idea —
  launch, foreground, a 60s interval. A desktop "Sync now" could only set a flag the
  phone would read on its next sync, which is the moment it would have synced anyway

### The phone reports itself

- [x] **`POST /devices/me/sync-report`** carrying `{ pendingObjects, pendingAttachments,
  status }`, stored on the `devices` row by migration 0017
- [x] **Sent at the start of a run as well as the end.** That is the only way "syncing
  right now" can exist on the desktop — the phone is the only party that knows a run
  began, and a report sent only on completion cannot tell in-flight from long-finished
- [x] **`status` is stored and rendered verbatim**, clamped to 500 chars. Mobile calls
  that string the only diagnostic the device has. The clamp — and the floor that stops
  a negative pending count reading as an all-clear — live in `record_sync_report`, not
  in the handler, because the axum layer is untested by policy and a rule written there
  is a rule with no test
- [x] **All four columns nullable, no backfill.** NULL means *has told us nothing* — a
  third state, distinct from a failure. A backfill of `0 pending, 'ok'` would tell the
  user every phone ever paired is synced
- [x] **Best-effort on the phone**, on both the success and the throw path. A reporting
  feature must never be able to break syncing, and a desktop older than v0.27 404s here

### The phone holds a channel, and that is what "connected" means

- [x] **`GET /devices/me/commands`** blocks ~25s and returns a possibly-empty command list.
  While parked, that device is connected — the only exact presence signal in the system,
  and it refreshes `last_seen_at` for free on its way through the auth middleware
- [x] **A blocking GET, not SSE and not a WebSocket.** It rides whatever HTTP client
  exists, so **v0.22/ADR-0033's native pinned-HTTPS module will carry it unchanged**; RN has
  no `EventSource`, and a WebSocket would need a second pinning path of its own. (**That
  module does not exist yet** — v0.22 is planned and unbuilt, and `apps/mobile/modules/`
  holds only v0.26's `pipeline-service`. The claim is about what v0.22 will not have to
  redo, not about something already in the tree; flagged 2026-09-15 by the plan/ADR audit
  because the same sentence in `CLAUDE.md` read as though the module were already there.)
- [x] **Registration is RAII**, with a sequence number so a late `Drop` cannot evict the
  replacement registration of a phone that already reconnected. A ghost connection is the
  failure that makes "Sync now" lie
- [x] **One parked request per device** — a second displaces the first. Bounds the
  resource with no rate limiter, mirroring `pending_pair`'s refuse-rather-than-queue
- [x] **Revoking drops the channel**, same rule as every auth lookup filtering
  `revoked_at IS NULL`
- [x] **Foreground-only, and the UI says so.** Android suspends the JS thread, so the
  desktop's "Sync now" works only while the phone's app is open — `request_device_sync`
  refuses with `device is not connected` and the button is disabled with the reason beside it

### The pill

- [x] **`components/DeviceSyncPill.tsx`**, bottom-right of the Inbox via `CanvasSurface`'s
  `chrome` slot — outside the pan/zoom transform, inside `.board`. Inbox-only, the same
  rule boxes and the Sync button follow (v0.17 D14)
- [x] **A noun, where the toolbar's button is a verb.** Phone glyph, device name, a state,
  on `--card` in the opposite corner. **No `RefreshCw`, no `animate-spin`** — the toolbar's
  Sync is the local clustering pass and has nothing to do with the phone
- [x] **Mobile's five states, plus a staleness override** — `info` syncing · `destructive`
  failed · `warn` waiting · `success` clean · `muted-foreground` never/unpaired/off. A
  report over an hour old from a disconnected phone drops to `warn` whatever it said,
  because a stale all-clear is worse than no claim. It never softens a reported failure
- [x] **`--info` gets its first desktop consumer**, four phases after it was added for
  mobile's dot. `tokens.ts`'s "desktop has no consumer yet" comment corrected
- [x] **Only `syncing` animates.** A static blue glyph is a static green glyph at a
  glance — the same reason mobile's dot pulses in exactly one state. Honours
  `prefers-reduced-motion`
- [x] **The popover carries the phone's own error verbatim**, a per-device Sync now, and a
  link straight to Settings → Phone sync (the route gained an optional `page`)
- [x] **One vocabulary at last.** `lib/device-link.ts` owns every device-time string on the
  desktop and words them exactly as the phone does. `Settings.tsx`'s `lastSeenLabel` is
  **deleted** — it rendered `last_seen_at` as "syncing now" under two minutes, which is
  the desktop inferring a sync state from a timestamp that cannot carry one

### Verification

`typecheck` / `lint` / `tokens:check` / `brand:check` all green, and `vite build`
passes. **cargo 417 (+13) / bun 145 (+15) / jest 235 (+7)** — 797 total.

**`scripts/api-smoke.ps1` covers both new routes**, which matters more here than the
unit count: the axum layer is untested by policy, so that script is the only automated
thing that ever calls them. It checks 401 without a token on both, a 413 past the
route's own 4KB limit, and — the one that earns its place — that
`GET /devices/me/commands` **blocks for 20s or more** before returning empty. A fast
empty answer would mean it is not parking, which would turn the presence signal into a
lie and "Sync now" into a button that does nothing.

### Found by auditing the phase against itself

- [x] **The mobile channel could run two loops at once — and it is now the one thing
  here with a test that proves it.** Backgrounding aborts the parked request, but the
  rejection lands a microtask later, so a fast background→foreground toggle let the old
  run see the flag already flipped back and continue beside the new one. A boolean
  cannot express "am I still the current run?"; it is a **generation counter**. The rule
  was lifted out of the hook into `lib/command-loop.ts` (the `moldParse.ts` split) so
  jest can reach it, and the test was **proven non-vacuous by reverting the guard**:
  against the boolean it reports **9** concurrent runs across eight toggles, not 2
- [x] **That test is the first `async` test the mobile suite has ever run.**
  `@babel/runtime` was unresolvable from `apps/mobile`, so `async`/`await` in a test
  *or in anything it imports* failed the whole file at import — a standing hole that
  silently excluded every asynchronous seam in an app whose hard parts are all
  asynchronous. Fixed with a dev-only dependency, pinned to the 7.29.7 already in the
  tree
- [x] **Stopping the server did not clear the presence map.** Aborting the accept loop
  does not cancel the per-connection tasks hyper already spawned, so a phone parked
  when Phone sync was switched off stayed "connected" for up to 25s. `server::stop`
  clears it
- [x] **The channel looped every 15s on an unpaired phone.** It now reads the same
  pairing store `PairingGate` watches and simply does not start — and stops for good
  when a revoke clears the store, instead of retrying for the life of the app
- [x] **A negative pending count would have read as an all-clear.** `pending > 0` is
  what paints amber, so `-5` was quieter than the truth. Floored — and floored in
  `record_sync_report` rather than the handler, **beside the status clamp**, because
  the axum layer is untested by policy and a rule written there is a rule with no test
- [x] **The pill flashed "No phone paired" on every Board mount**, before the devices
  query resolved. A wrong *and* alarming sentence, which is how a status indicator
  teaches you to distrust it. It renders nothing until both answers are in
- [x] **The `device-presence` / `device-report` listeners moved to `App.tsx`.** They
  were inside the pill, so Settings — which renders the same states from the same
  cache — went stale whenever the Inbox was not mounted

**Nothing here has been seen running, and the suite cannot settle it.** The Rust tests
pin the presence guard's release semantics (including the late-`Drop` case), the 500-char
clamp on a character boundary, and that migration 0017 leaves an existing device's
credential alone and its report NULL. The bun tests pin the precedence order, the
staleness override applying to an all-clear but not to a failure, and the multi-device
aggregate. **Every exit criterion of this phase is two devices talking to each other**,
which nothing in this repo can observe — `docs/records/user_test.md` § v0.27 and `docs/records/mobile_test.md` §
v0.27 are the only things that close it, and step 3 (the phone on a network with no route
to the desktop) is the one that proves the error path is real rather than present.

## v0.27.1 — the release has one door (2026-09-14, repo)

No product change and no migration. The CI and release machinery was brought into
step with takyon's, which had drifted ahead of this repo's after being forked from
it. Two counters unchanged; nothing here ships in a build by itself.

### One command, two flows

- [x] **`bun run release --local | --git <version>`** replaces the split between
  `release-all.ts` and a page of hand-run git commands. `--local` builds here and
  publishes nothing; `--git` bumps, preflights, commits, pushes, waits and tags.
  **No default mode** — a command that can push must never run because someone
  forgot a flag
- [x] **`--git` waits for a CI run to exist on the commit before pushing the tag.**
  Pushing both together can land the tag first, and release.yml now refuses a tag
  whose commit never ran CI (below), so the old "push them together" advice was a
  race that would start failing the day the refusal landed
- [x] **Its refusals all fire before anything is written**: `gh` not logged in, not
  on `main`, `main` behind `origin/main`, changes outside the version files, tag
  already present locally or on the remote
- [x] **`--local` no longer tries to build the APK on Windows.** `release-all.ts`
  ran `assembleRelease` unconditionally, on the one host where it is *known
  impossible* (CMake object-path limit, lightningcss — `docs/ops/git-release.md`). It is now
  platform-defaulted with `--android` / `--no-android` overrides, so the same
  command is correct inside WSL2, where `local-release.ps1` already invokes it
- [x] **`release-all.ts` forwards rather than disappears** — the old name is written
  into `docs/ops/releases-master.md`, `docs/ops/local_release.md` and older ROADMAP sections

### The gate stops lying by omission

- [x] **release.yml refuses a tag whose commit never ran CI.** It used to fall back
  to running checks inline, and that fallback could only ever run the Linux-able
  layer — not `cargo test` (Windows-only, `ort`'s directml feature), not the mobile
  build. It reported a release as checked while the entire Rust core went untested
- [x] **The wait no longer deadlocks on its own siblings.** With no `ignore-checks`,
  preflight waited for every check on the ref — including `build-desktop`,
  `build-mobile` and `publish`, which `needs:` preflight. They are listed now, and
  the reason they must be is the second one: a failed tag leaves them `skipped` on
  that commit, and a skipped check is not a success, so every later tag on it would
  have refused forever
- [x] **`cargo clippy` is its own CI job.** It ran as the step after `cargo test` in
  one job, and a step after a failed one never runs — a red test hid the lint
  entirely. They now run side by side with a cache key each, because a cache is
  written once per key and two jobs saving under one lose the race
- [x] **`tokens:check` and `brand:check` joined CI** (the `generated` job), along
  with `brand`'s own typecheck and lint, which no CI job had ever run. CLAUDE.md has
  asked for both checks before a release since v0.24.12; nothing enforced it. Stale
  generated output compiles perfectly and ships the wrong colour
- [x] **The Rust toolchain is pinned** — `rust-toolchain.toml` and both workflows'
  `dtolnay/rust-toolchain@` refs at **1.96.1**, which is the exact build `stable`
  already resolved to here (`31fca3adb`), so nothing compiles differently. Clippy
  runs with `-D warnings`, which is what made `@stable` a standing hazard: a lint
  that did not exist yesterday is not a regression in this repo
- [x] **`cargo fmt --check` was deliberately left out** — the tree is not formatted
  and reformatting it is its own change. Said out loud in `rust-toolchain.toml`
  rather than left as a gap someone rediscovers
- [x] **A daily schedule and `workflow_dispatch`**, for what breaks with no commit
  behind it, plus a concurrency group that cancels superseded PR runs and never
  cancels a push on `main` — a cancelled run there would leave that commit
  permanently untaggable
- [x] **Every job has a timeout** (GitHub's default is six hours) and every job an
  explicit `name:`, which is what preflight's filter and `ignore-checks` match on

### Checksums, and what they are not

- [x] **`SHA256SUMS.txt`, `SHA256SUMS-android.txt`, `SHA256SUMS-macos.txt`** are
  written by both flows, in `sha256sum` format (two spaces) so `sha256sum -c`
  verifies a download directly. Three names, not one, because `merge-multiple`
  flattens every artifact into one directory before publishing
- [x] **This is a different question from the `.sig`.** The signature says the bytes
  were signed by this project's key; the sum says the bytes that arrived are the
  bytes that were built — and the sum is the one a person can check by hand. It is
  **not** a reproducibility claim: Rust release builds are not bit-identical


### Two follow-ups, same phase

- [x] **The desktop lint had been red on CI since 2026-08-25** and nothing in this
  repo could see it: four consecutive failed runs on `main`, all at
  `bun run --filter=@tesseract/desktop lint`, all invisible because CI was never
  read. `recommendedTypeChecked` reported ~890 errors across the nine `src/**/*.test.ts`
  files, every `describe`, `test` and `expect` an unresolved type. **`tsc -p
  tsconfig.json` passed on the same checkout, on a cold buildinfo cache** (run
  34820484034 logs "Cache not found", so nothing was skipped) — so the two tools
  disagree about the same files in the same tree, and a passing typecheck is **not**
  evidence that bun's types resolve. `src/vite-env.d.ts` now names them with a
  triple-slash reference, which is additive; `"types": ["bun"]` in the tsconfig —
  the answer `packages/shared` uses and the first thing to reach for — switches
  automatic inclusion off and would take @types/react with it
- [x] **Reproduced and verified on Linux, not guessed at.** WSL2 Ubuntu 24.04, the
  runner's image family, `bun install --frozen-lockfile`, A/B on the one line:
  with the reference eslint exits 0; without it, **890 problems / 889 errors** —
  the CI failure to the digit; without it with a cold buildinfo, tsc still exits 0.
  The cause is the install layout rather than the dependency: on Linux bun
  **symlinks** `apps/desktop/node_modules/@types/bun` into `node_modules/.bun/…`,
  on Windows it copies, which is why every local run was green and every CI run red
- [x] **Action versions moved up**: checkout v4 → **v7**, cache v4 → **v6**,
  upload-artifact v4 → **v7**, download-artifact v4 → **v8**, action-gh-release
  v2 → **v3** — the set takyon already runs green. The prompt was GitHub
  annotating the run: the v4 actions target Node 20, which is deprecated and now
  force-run on Node 24. **`setup-java` and `setup-gradle` deliberately stay at
  v4**: takyon has no Android job, so no newer major has been seen working here,
  and bumping them blind would put an unrelated failure inside a release build

### `--all`, the third door

- [x] **`bun run release --all <version>`** is `docs/ops/releases-master.md`'s mode D as one
  command: `--git` with a full **signed** local build wedged between the push and
  the tag. Bump, preflight, commit, push `main`, then `scripts/local-release.ps1`
  (signed installer here, signed APK out of WSL2, `latest.json`), and only if that
  succeeds, wait for CI and push the tag
- [x] **Neither position in that sequence is a preference.** The local build runs
  *after* the push because the WSL half fetches `origin/main` into its own
  long-lived checkout and refuses if the version there is not the one being built
  (exit 11) — an unpushed bump fails it every time. It runs *before* the tag
  because pushing the tag starts a publish, and a rehearsal after that is a
  post-mortem
- [x] **Its two extra refusals fire before `gh auth`, ahead of every other check**:
  Windows host, and `scripts/release.secrets.ps1` present. They have to be first —
  the expensive half runs after a push, so discovering a missing secrets file then
  would strand a bump on `main` with no release behind it. Verified by running
  `--all 0.9.6` in a checkout without the secrets file: it refused with git
  untouched
- [x] **It does not build macOS and nothing local can.** Tauri cannot
  cross-compile to macOS from Windows and there is no Mac in this project, so the
  `.dmg` comes only from CI's `build-desktop-mac` — best-effort, and unable to
  block the release in either direction. `--all` means both *local* platforms plus
  everything CI builds, which is the honest reading of the word here
- [x] **A failed local build leaves a bump on `main` and no tag**, so nothing
  published; the failure prints both ways forward (rerun the local half, or skip it
  and tag the commit already pushed). It also recomputes
  `SHA256SUMS-android.txt` on the Windows side, because the WSL half copies the APK
  back but not its checksum file — without that a local `--all` and a CI release
  would put different file sets in `releases/v<version>/`
- [x] **`--all` inherits every one of `--git`'s refusals** rather than being a
  softer alias: no `--skip-preflight`, no `--allow-debug-signing`, no
  `--android`/`--no-android`. 2 new bun tests, and the "exactly one mode" test now
  covers all three pairings

### The first `--all` run, and what it cost

- [x] **`--all`'s first real run died in the local build, and the bug was one
  word**: `release.ts` spawned `powershell` (Windows PowerShell 5.1) rather than
  `pwsh` (7). 5.1 reads a `.ps1` with no byte-order mark as **ANSI**, so the em
  dashes inside `local-release.ps1`'s own error strings decoded to mojibake and the
  file stopped parsing — three errors, the first *"The string is missing the
  terminator: '"*, none of them within thirty lines of anything wrong. Parsed the
  same file under both to be sure: **5.1 → 3 errors, 7.6.5 → 0**
- [x] **The design held even though the code did not.** The failure landed exactly
  where the ordering intended: bump committed and pushed to `main`, **no tag**,
  nothing published, both recovery paths printed. That is the whole reason the
  rehearsal sits before the tag
- [x] **Fixed in three places, because one of them was the instance and two were
  the class**: `release.ts` pins `pwsh`; a `Bun.which("pwsh")` check joins the
  other `--all` prerequisites, ahead of `gh auth`, so a missing shell refuses
  *before* the push rather than one step after it; and **all four `scripts/*.ps1`
  gained a BOM** — `api-smoke.ps1` (73 non-ASCII bytes),
  `fetch-llama-server.ps1` and `release.secrets.example.ps1` had the identical
  trap waiting, and `api-smoke.ps1` is the only automated exercise the axum layer
  ever gets
- [x] **Two tests, and the first was proven non-vacuous** by stripping the BOM
  from `api-smoke.ps1` and watching it fail: every `.ps1` containing a non-ASCII
  byte must carry a BOM, and `release.ts` must spawn `pwsh` and never bare
  `powershell`. Both scripts now parse under 5.1 *and* 7, though `--all` still
  pins 7

### `scripts/` joins the typecheck, one release too late

- [x] **`release --all 0.10.1` built everything and then crashed on
  `ReferenceError: writeChecksum is not defined`** — the function was called in
  `localRehearsal` and never added to the import list. bun strips types at
  runtime, so nothing complained until that line actually executed, which happens
  **after** the 20-40 minute local build and one step before the tag. The
  artefacts were all correct; only the tag was missing
- [x] **The cause was a gap this phase opened and then declined to close.**
  `tsconfig.scripts.json` was written during the original port, found to need
  `typescript` and `@types/bun` as root devDependencies, and deleted rather than
  touch the lockfile — with the gap recorded as a known omission. Two releases
  later it cost a full `--all` run. A typechecker sees `TS2304: Cannot find name
  'writeChecksum'` in seconds, and **that was verified by deleting the import
  again and watching it fail**
- [x] **`bun run typecheck:scripts` now exists** and is part of the root
  `typecheck`, so it gates preflight and CI alike. It runs `tsc` out of the
  desktop workspace and points `typeRoots` at that workspace's `@types`: the root
  `node_modules` holds only eslint and typescript-eslint, so automatic inclusion
  from the repo root finds nothing at all. Ugly, deliberate, and documented in the
  file — **it needs no new dependency and no lockfile change**, which is what made
  it possible to add without another install
- [x] **The cleaner shape is takyon's** — `typescript` and `@types/bun` in the
  root devDependencies and plain automatic inclusion. Worth switching to the next
  time the root grows real dependencies; `typeRoots` goes away in the same edit
- [x] **Second time `--all` failed after the push and before the tag, and both
  times that was the design working.** Bump committed and pushed, no tag, nothing
  published, artefacts intact on disk — recoverable with two commands. The ordering
  is the only reason neither failure cost a published release
### Verification

`typecheck`, `lint`, `tokens:check`, `brand:check` green; the suite green at **cargo
417 / bun 152 / jest 235**. **7 new bun tests** (`scripts/lib/release-utils.test.ts`)
over the argument parser, the checksum format and the platform default, and `scripts`
was added to the bun test scope in three places (`test:ts`, `run-tests.ts`, ci.yml)
because it was outside the suite entirely — the same hole `packages/shared` had
before v0.24.12.

The `BUMP_COMMIT_FILES` test is the one that earns its place and it was **proven
non-vacuous**: it reads `bump-version.ts` and asserts the two lists are equal in both
directions, and removing `apps/mobile/app.json` from the array fails it. A file the
bump writes and the commit list forgets is staged by neither, which ships a version
the files only partly agree on.

**What none of this settles is whether the workflows run.** A workflow is verified by
GitHub executing it, and nothing in this repo can do that: the next push to `main` is
ci.yml's first real test, and the next `--git` release is release.yml's. The two
highest-risk edits are the `ignore-checks` list (a name that does not match a job's
`name:` exactly puts the deadlock back) and the refusal path, which by construction
only fires on a tag pushed onto a commit CI never saw.

## v0.26 — The transcription queue outlives the screen (2026-09-15, mobile + one desktop line)

A voice memo gets transcribed whether or not anyone is looking at the phone. **Migration
10**, **ADR-0041**, the repo's **first hand-written native module**, and one new route.
`apps/mobile` almost entirely, plus `titleFor`'s voice-memo arm on the desktop. Numbered
below v0.27 and landed after it — the counter records which phase a change belongs to,
not what merged first.

Prompted by "if I record multiple voice recordings back to back, they never get
transcribed… I get gibberish in the actual desktop view and even on the mobile, and the
transcription isn't visible to me" — reported against a Vault holding four untranscribed
memos, three of them recorded inside the same 65-second window.

### The premise had to be corrected first

- [x] **Memos are not sent anywhere to be transcribed.** It runs on the phone:
  `whisper.rn` + `ggml-large-v3-turbo-q5_0.bin` (574 MB, CPU-only on Android — `useGpu`
  is iOS-only), then Qwen3-1.7B for the mold. `ai/slots.rs` registers four slots and none
  of them is audio; the audio uploads to the desktop as a stored file and nothing more.
  "Send them sequentially to be transcribed" is not a thing that can be fixed
- [x] **Three separate faults stack, and none is a regression.** All three have been true
  since v0.12 and only become visible when more than one memo is queued at once

### Fault 1 — the drain was foreground-only JS

- [x] **Android suspends the JS thread on lock, mid-whisper.** Progress is persisted
  *between* stages and never *within* one, so the next foreground restarted that memo
  from zero. One memo finishes inside a phone session; four cannot — which is why the
  report says back-to-back specifically
- [x] **An Android foreground service** (`modules/pipeline-service/`, Kotlin + a TS
  wrapper), `dataSync`, `stopWithTask="false"`, `IMPORTANCE_LOW` channel `transcription`,
  a Stop action that reaches JS, and a `PARTIAL_WAKE_LOCK`
- [x] **Not `expo-background-task`** — WorkManager is deferred, ~15-minute granular and
  killed on a time budget, the worst possible fit for minutes of continuous CPU. **Not
  `expo-keep-awake`**, which covers only the case that already worked
- [x] **No headless JS.** Android does not freeze a process holding a foreground service,
  so the ordinary `runPipelineQueue` keeps running on the ordinary thread. A second JS
  context would mean a second op-sqlite connection to the same file and a re-entrancy
  problem the module-level `running` flag cannot see
- [x] **The wake lock has a 2-hour ceiling**, releases in `onDestroy`, and the service is
  stopped in the drain's `finally`. `START_NOT_STICKY`, because a service restarted after
  a process kill would hold a lock over a queue that no longer exists
- [x] **One heavy model at a time, unchanged.** The service changes *when* the queue runs,
  never how many things run at once (ADR-0009 D5)
- [x] `plugins/withPipelineService.ts` + the `app.config.ts` entry, alongside the
  hand-patched `android/` manifest — both halves, so a `prebuild --clean` regenerates
  what is already there instead of silently dropping it

### Fault 2 — failures were silent and burnt three retries in a second

- [x] **`pipeline.ts`'s bare `catch {}` is gone.** `pipeline_error` records why (ADR-0030
  applied to mobile by citation, not re-derivation), shown on the queue row **and** on
  the Stream bubble
- [x] **Cleared by success and only by success.** Not by a retry, not by "Retry all
  failed" — or the screen blanks at the moment the user is trying to read it
- [x] **`nextRetryDelayMs`: 30 s, then 2 min.** `listPendingPipeline` skips a row inside
  its backoff window, and the drain sleeps until the earliest wake rather than handing
  the work back to "whenever the app is next opened"
- [x] **A missing WAV fails once, terminally, and says so.** whisper.rn needs 16 kHz PCM
  and there is no m4a decoder on the phone, so the surviving compressed copy is useless
  as input and three attempts on it would be theatre

### Fault 3 — a memo with no transcript could never be named

- [x] **Desktop `titleFor` gains a `voice_memo` arm**, matched to `MemoView.tsx`'s
  `title ?? aiTitle ?? "Voice memo"`. It used to fall through to
  `fileName(attachmentPath)`, and an upload is stored as `attachments/{uuidv7}.m4a` —
  that filename is the reported "gibberish", and the card and the detail view were
  disagreeing about the same row
- [x] **`enqueue_enrichment`'s `has_content` gate is deliberately not loosened.** It is
  correct that the laptop cannot title a memo it has no transcript for

### The queue becomes something you can see

- [x] **`/transcription-queue`**, a route rather than a sheet: drag-to-reorder inside
  `ui/sheet.tsx` fights the sheet's own pan gesture, and the row needs the width for a
  stage, an attempt count and an error string at once
- [x] **Default order unchanged.** `pipeline_priority` is NULL everywhere, so
  `COALESCE(pipeline_priority, created_at) ASC` is exactly today's oldest-first — the
  Capture Stream's own order, which is why shortest-first was offered and declined
- [x] **A pinned priority is in the same units (epoch ms)**, so a dragged row can land
  anywhere in that order including *below* rows nothing has touched. Pinned-rows-as-a-block
  could not express "send the 28-minute memo to the bottom", which is the actual ask
- [x] **`lib/queue-reorder.ts` is a pure module** and the only part of the feature the
  suite can reach; the gesture and the row live in the screen, which it cannot
- [x] **Drag is hand-rolled** on `Gesture.Pan` over fixed-height rows — no new npm
  dependency stacked on top of the native module this phase already adds — with **Move
  to top / Move to bottom** beside it, so reordering has a non-gesture path
- [x] **Two entry points, both asked for**: a Settings section under the Voice memo models
  block, and a second header dot on the Capture Stream that renders nothing while the
  queue is empty. A dot, not a second bloom (ADR-0036: one per screen)
- [x] **Live without a poll** — `isPipelineRunning` / `subscribePipelineActivity` as a
  `useSyncExternalStore` pair, the same shape as `sync.ts`'s `isSyncing`. A 4-second
  refetch would miss most short stages entirely

### Migration 10

- [x] Four nullable `ALTER TABLE objects ADD COLUMN` — `pipeline_error TEXT`,
  `pipeline_next_at`, `pipeline_started_at`, `pipeline_priority`. No backfill, no index,
  no rebuild
- [x] **Local-only, and never in the push allowlist.** `api/sync.ts`'s `IncomingObject`
  literal *is* that allowlist; these four join `wav_path` / `pending_pipeline` /
  `draft_tags` outside it. Under ADR-0028's test they move neither clock
- [x] **Mobile-only, with no desktop twin**, like `stream_tombstones`
- [x] A pre-migration row shows **"reason not recorded"**, never "no reason"

### Verification

`typecheck` and `lint` green; the suite green at **cargo 417 / bun 163 / jest 260**.
**25 new jest tests** — `lib/queue-reorder.test.ts`, `ai/pipelineStage.test.ts`'s
`v0_26` block, and `db/migrations.test.ts`'s MIGRATION_10 block, which also takes over
the "is now the highest" assertion from the v0_20_1 block so that exactly one describe
makes that claim — plus **7 new bun tests**,
`scripts/lib/pipeline-service-manifest.test.ts`, pinning the committed
`AndroidManifest.xml` against `plugins/withPipelineService.ts` and both against the
Kotlin class names, `expo-module.config.json` and the JS lookup string. That file sits
in `scripts/` rather than `apps/mobile/src/` because it reads files off disk and
`apps/mobile` has no node types resolvable — `node:fs` there is a typecheck error whose
only fix is a `bun install` a worktree must not do.

**Proven non-vacuous, all four groups.** Relaxing `moveToIndex`'s midpoint guard from
`hi - lo > 1` to `> 0` fails the two respace tests; flattening `nextRetryDelayMs` to
1 ms / 2 ms fails both the schedule test and the "more than a second across three
attempts" one; merging two of migration 10's `ADD COLUMN`s into a single array entry
fails the one-statement-per-entry test; and flipping `android:stopWithTask` in the
plugin alone, or deleting the `<service>` from the manifest, or dropping the plugin
entry from `app.config.ts`, each fail the manifest test. Every break was reverted and
the suite re-run.

**That manifest test's own first draft was vacuous, and trying the break is what found
it.** `toContain("return START_NOT_STICKY")` still passed with the flag flipped to
sticky, because `onStartCommand` returns in two places and the ACTION_STOP branch went
on satisfying it. It asserts the absence of the sticky form plus an occurrence count
now. A test agreeing with the code by construction is this repo's recurring failure —
writing the break is the only thing that has ever caught it.

**What none of that settles is whether any of this works.** The suite covers reorder
arithmetic, the backoff schedule and the migration's column list, and nothing else.
Every load-bearing claim here is about a phone with its screen off, and there is no
emulator in CI. `docs/records/mobile_test.md` § v0.26 and `docs/records/user_test.md` § v0.26 are the only things
that close it, and they need a real APK.

**Two of the native unknowns were closed by running Gradle rather than reasoning about
them.** `./gradlew projects` lists `:pipeline-service`, so autolinking does find
`./modules` with no registration anywhere, and
`./gradlew :pipeline-service:compileDebugKotlin` is BUILD SUCCESSFUL with no warnings
from these sources. What is still open is **runtime** — whether the module registers
under the name JS asks for, and whether Android grants the service — which only a
launch settles, and the APK it lands in already carries four other versions nobody has
run.

---

## Docs audit and reorganization (2026-09-15, repo — no version, no code)

A full audit of `docs/plans/` and `docs/adr/` against the code at `7e8a9b8`, plus the docs
cleanup it turned up. **No product change, no migration, no test change.**

### What the audit found

- [x] **Four numbered phases are planned in full and have no code**: v0.17.1 (the ink
  overlay, ADR-0021), v0.21.5 (generative concurrency), v0.22 (encrypted transport,
  ADR-0033) and v0.23 (a mobile draft is a title, ADR-0034). Each was checked in the
  source rather than read off a checkbox — `ai/chat.rs` still passes no `-np`,
  `app.config.ts` still sets `usesCleartextTraffic: true`, `modelManager.ts` still loads
  Qwen3-1.7B-Q8_0, and `CanvasSurface.tsx`'s ink slot is still empty
- [x] **Three standalone plans are part-built** and their own status headers disagreed with
  their bodies. Tailwind consolidation said "phases 4–6 outstanding" while its §5 marked
  Phase 4 done the same day; phases **5–7** are the real remainder, and Phase 6 is gated on
  a GUI pass nobody has run. `launch-at-startup.md` phase 3 (macOS) is unstarted.
  `v1.0-polish.md` lists two ADR debts that were paid elsewhere — the tray landed in
  v0.19.7 and got its glyph in v0.24.12, packaged builds landed via ADR-0015/0018
- [x] **Three phases were built and never ticked.** v0.13's seven boxes (all seven verified
  in code, from `content_format` through `import_obsidian_vault` to the mobile read-only
  gate), v0.8.5's mobile tombstone pull (deferred out of that phase, delivered in v0.11),
  and `v0.16-keyboard-shortcuts.md`, whose header still read "planned → in progress" for a
  feature that has shipped since the v0.16 interstitial
- [x] **`WHATS_LEFT.md` is the standing answer**, so the next session does not repeat
  this. It names the file and symbol that would exist if each open item were built

### ADR-0035 exists, a month late

- [x] **Written** — *a tag you wrote outranks similarity; a drag outranks a tag*. v0.21.4
  built the rule in August and the section above it in this file says outright "**Wants an
  ADR (0035 is free)**". It also carries v0.21.4's **amendment to ADR-0031** (un-filing
  drops that Collection's stamp), which had lived only in this file — an amendment to a
  settled decision recorded nowhere but a build log is exactly the drift ADRs exist to stop
- [x] **Three numbers remain reserved**, all for unbuilt work: 0021, 0033, 0034. Next free
  is **0043**
- [x] **ADRs 0001–0017 gained a `Status` line and a numbered title.** They predate the
  shape every ADR from 0018 on follows. Their bodies were not touched — rewriting them into
  Context/Decision/Consequences would mean inventing rationale nobody recorded

### The root holds five markdown files now (six from 2026-09-17)

- [x] **Twelve moved, none changed.** `docs/records/` takes the working records
  (`KNOWN_ISSUES.md`, `user_test.md`, `mobile_test.md`, `Errors_Test.md`) and `docs/ops/`
  takes the operational docs (`releases-master.md`, `release-flow.md`, `git-release.md`,
  `local_release.md`, `run.md`, `models.md`, `tests_plan.md`, `security_findings.md`).
  `README.md`, `CLAUDE.md`, `CONTEXT.md`, `ROADMAP.md` and `IMPLEMENTATION_PLAN.md` stay
- [x] **~540 references rewritten** across 99 files, `git mv` so history follows. The only
  functional one is `run-tests.ts`'s `ERRORS_FILE`; the rest are prose and comments. Full
  paths rather than bare filenames, because this repo is read by agents that will try to
  open what a sentence names
- [x] **The first pass missed seven of them, and the cause is worth keeping.** The rewrite
  was scoped by extension — `.md`, `.ts`, `.tsx`, `.rs`, `.yml`, `.json`, `.ps1`, `.kt`,
  `.html`, `.css` — which silently excluded every file that carries prose in some *other*
  format: `.gitignore`, `android/app/build.gradle`, `android/gradle.properties`,
  `res/values/styles.xml`, and a comment inside `db/migrations/0009_box_placement.sql`.
  Found by listing what the filter had skipped rather than by trusting it. An
  extension allowlist is a decision about which files may contain a broken link
- [x] **Every relative markdown link in the repo re-verified** — all 400-odd targets
  resolve. `docs/ops/` and `docs/records/` needed `../` prefixes their root-relative form
  did not, and one pre-existing break in **ADR-0040** turned up on the way
  (`0036-one-warm-light.md`, missing the rest of the filename)
- [x] **`docs/README.md` is new** — the index of the five-directory tree, and where to start
  for each of the five questions people actually arrive with

### What was stale enough to be misleading

- [x] **`CLAUDE.md`'s "In flight right now" described a tree four releases out of date.**
  It listed v0.24.11, v0.24.12, v0.24.13, v0.26, v0.27 and v0.27.1 as "uncommitted
  working-tree state"; all six are committed and all six are inside published release
  0.11.0. Rewritten
- [x] **"Nothing since 0.9.0 is published" was false.** `v0.10.1` and `v0.11.0` are tags on
  `origin` with GitHub Releases, from 2026-09-14 and 2026-09-15 — the desktop updater is
  live again. Corrected in `CLAUDE.md`, `docs/digest/state.md` and `docs/digest/releasing.md`
- [x] **"No APK contains v0.24.8 / v0.24.10" was false**, and this is the one that changes
  what to do next: `releases/v0.11.0/Tesseract_0.11.0_android.apk` is published and carries
  **six** unrun mobile phases at once
- [x] **v0.27.1's one open claim is closed.** ci.yml and release.yml both ran green on the
  `v0.11.0` push (runs `34919254699` and `34919475583`). A workflow is verified by GitHub
  executing it, and GitHub has now executed both
- [x] **One sentence read as though v0.22 were built** — § v0.27's "v0.22/ADR-0033's native
  pinned-HTTPS module carries it unchanged". `apps/mobile/modules/` holds only v0.26's
  `pipeline-service`. Marked inline as a claim about future work
- [x] **`docs/digest/` refreshed**: `state.md` rewritten against 0.11.0, `decisions.md`
  extended to 39 ADRs, `history.md` extended through v0.26, `doc-map.md` re-pointed at the
  new tree, plus the two corrected release facts
- [x] **A second sweep found six more wrong numbers**, all of them the kind that compiles
  clean: this file's header still said the release version was **0.9.3**; `CLAUDE.md` said
  `allowLanFallback` was **on by default** when v0.24.11 flipped it off; `architecture.md`
  said **21 tables** (22 — `object_ext_bookmark` was missing), **16 migrations** (17, since
  v0.27's `0017_device_sync_report`) and listed neither of v0.27's two routes; and both
  `CLAUDE.md` and `traps.md` said `bun run brand` writes **47** files, which was the
  v0.24.12 count — `brand:check` prints **48**, v0.24.13's `window-icon.png` being the
  48th. Also corrected the "a green suite has certified a wrong feature **three** times"
  line, which then listed four
- [x] **`traps.md` gained v0.26's manifest trap** — the foreground service is declared in
  both the committed `AndroidManifest.xml` and `plugins/withPipelineService.ts`, which is
  the two-copies-of-one-fact shape that `MARK_DP`/`0.4507` already cost this repo once
- [x] `glossary.md` and `open-issues.md` were not re-read in the second pass — they were in
  the third, below

### A third pass, because "is that everything?" was a fair question

The first two passes fixed what a sweep surfaces. Reading the remaining files end to end
found ten more, and the pattern in them is worth naming: **every one is a sentence that was
true when written and was never revisited when the thing it described changed.**

- [x] **`docs/ops/releases-master.md` — the canonical version-counter doc — still said the
  release version was 0.9.5 and the working-tree version v0.24.12.** It also carried the
  "newest published Release is `v0.9.0`, three releases behind" bullet. Brought to 0.11.0
  and v0.26, with 0.10.0, 0.10.1 and 0.11.0 added to its release table
- [x] **`v0.9.5` and `v0.10.0` have no git tag at all**, which several docs implied they did
  by listing them among "tagged locally, never pushed". Checked against `git tag -l`: the
  local-only tags are `v0.8.1`, `v0.8.3`, `v0.9.1`–`v0.9.4`; 0.9.5 has artifacts and no tag;
  0.10.0 has a pushed bump commit, no tag and no `releases/` directory
- [x] **`KNOWN_ISSUES.md` headed six sections "in no release yet"** — v0.24.9, v0.24.11,
  v0.24.12, v0.24.13, v0.27 and v0.26, every one of which is now in a build
- [x] **"The API token is compared with `==`" had been open since v0.18, for code v0.21
  deleted.** There is no single API token: `auth_middleware` goes through
  `pairing::device_for_token`, a `token_hash` lookup filtered by `revoked_at IS NULL`
  (`pairing.rs:319`). Marked resolved in `KNOWN_ISSUES.md`, removed from `open-issues.md`,
  and noted in `security_findings.md`
- [x] **`docs/ops/models.md` said "no Android device has run any of it"** about the mobile
  transcription and molding models. Both have run since release 0.7.0 — v0.21.2 exists
  *because* a 90-second memo took 5-10 minutes on a real phone, which is a measurement, not
  an estimate. Corrected, and the two planned changes that touch those slots (v0.23,
  v0.21.5) are now named there
- [x] **`IMPLEMENTATION_PLAN.md` still said "mobile uses system fonts"** — false since
  v0.24, and `CLAUDE.md` has carried a standing warning that this line is false *wherever it
  survives*. It survived in the canonical plan, in **ADR-0017**, and in the Tailwind plan.
  ADR-0017 gained a **Revisions** section rather than an edit to its decision text, because
  what changed is the example, not the rule
- [x] **`docs/digest/glossary.md` was missing three terms `CONTEXT.md` already had** —
  **Transcription Queue** (v0.26) and **Sync Report** / **Connected** (v0.27)
- [x] **`docs/ops/run.md`, the "just tell me the command" doc, listed no `lint`, no
  `tokens:check`, no `brand:check` and no release command.** All four added, with what
  `test:ts`'s three-directory scope means and why the API smoke script matters
- [x] **`docs/ops/git-release.md` still described the release as "bump → commit → tag →
  push".** release.yml now *refuses* a tag whose commit never ran CI, so that shape is
  rejected — waiting for the run is the whole point of `bun run release --git`
- [x] **`docs/digest/open-issues.md` was missing everything v0.24.11 left open** — token
  expiry, the double DNS resolution, the two unfixable CVE pairs, and §4's untouched
  hardening watchlist (`"csp": null` with ~100 IPC commands exposed). Added, plus a section
  for accepted limits that read as bugs: v0.27's "Sync now" needing the phone's app open, a
  locked box's cards overlapping, a failed transcription leaving the automatic queue

### Verification

`typecheck`, `lint`, `tokens:check`, `brand:check` and the full suite green — unchanged at
**cargo 417 / bun 163 / jest 260**, because nothing in this pass is executable.

**What none of that settles:** a docs pass is verified by someone reading the docs. The
suite cannot see a broken link or a sentence that is true of a tree four releases ago. What
it *can* see is `run-tests.ts` finding `docs/records/Errors_Test.md`, which is the only
moved path any code depends on — and this run found it. Every relative markdown link in the
repo was checked mechanically and all of them resolve; nothing checks whether a sentence is
still true, which is why this took three passes and why the third one found ten things.

**The one file left deliberately alone** is `docs/records/KNOWN_ISSUES.md`'s body — 1,500
lines of per-version history, append-only by convention. Only its six stale section headers
and the one wrong status row were touched. The same goes for `user_test.md` and
`mobile_test.md`: their unticked boxes are the project's real backlog and ticking one from a
desk is exactly the failure this repo keeps writing down.

---

## `WHATS_LEFT.md` moves to the root (2026-09-17, repo — no code)

- [x] **`docs/plans/OPEN.md` becomes `WHATS_LEFT.md` at the repo root**, by `git mv` so the
  history follows. It sat in `docs/plans/` for two days on the reasoning that the root
  should stay at five files; it answers the question a session actually opens with, so it
  earns a root slot the way `ROADMAP.md` does. The root is six markdown files now, and
  `CLAUDE.md`, `README.md`, `docs/README.md` and three digest pages say so
- [x] **Restructured around the question rather than around the audit.** A one-screen table
  up front (4 planned-and-unbuilt · 3 partially built · 2 parked by decision · 6 open pieces
  inside shipped phases · 3 reserved ADR numbers), then a section per pile, with the
  **partially built** ones broken down phase by phase — which is the part the old shape
  buried
- [x] **Every "not built" claim re-checked against the code at `fea3ae3`**, not carried
  forward from 2026-09-15: `ai/chat.rs` still has no `-np`, `app.config.ts:44` still sets
  `usesCleartextTraffic: true`, `apps/mobile/modules/` still holds only `pipeline-service`,
  `modelManager.ts` still loads `Qwen3-1.7B-Q8_0.gguf`, `ctx-menu.css` is still 43 lines,
  `global.css` still has no `--text-*` scale, 51 inline `fontSize:` sites remain, and there
  is still no `Media.Ocr` reference anywhere in `src-tauri`
- [x] **Two things the old file did not say.** A **"if you want the cheapest one"** call —
  v0.21.5, which needs no migration, no ADR, no dependency and no UI — and the note that
  everything outstanding in the Tailwind plan is blocked on a click-through, not on code
- [x] **v0.24.11's four open security items are listed there now** rather than only in
  `KNOWN_ISSUES.md` § v0.24.11: no token expiry, the double DNS resolution, the two
  unfixable CVE pairs, and §4's untouched hardening watchlist

### Verification

`typecheck`, `lint`, `tokens:check`, `brand:check` and the suite green at **cargo 417 / bun
163 / jest 260** — unchanged, because nothing here is executable. Every relative markdown
link in the repo re-checked mechanically: all resolve, and no reference to the old
`docs/plans/OPEN.md` path survives except the one sentence recording the move.

## v0.28 — The desktop transcribes what the phone cannot (2026-09-17, desktop + one mobile line)

**Built, gates green, unverified on real audio.** Planned in
`docs/plans/v0.28-the-desktop-transcribes-what-the-phone-cannot.md`, decided in ADR-0043
(the ownership rule) and ADR-0044 (the audio slot).

Prompted by a live-Vault report: four voice memos (8 Sept, and three on 14 Sept) show
"Transcription pending…" on the phone and do not appear in `/transcription-queue`, while their
audio plays on both devices. Not a v0.26 regression — all three causes predate it. A memo
restored by sync arrives with no `pending_pipeline` and no `wav_path` (`upsertFromServerInTx`
excludes the mobile-local pipeline columns on purpose), so nothing enqueues it; the phone has no
AAC decoder, so it could not transcribe it even if something did; and the Stream's label is
computed from empty `content`, never from the queue. This recurs on **every reinstall**, which a
CI-signed APK replacing a locally-signed one forces.

- [x] `Slot::Audio` — fifth slot, large-v3-turbo Q5_0 at the URL `modelManager.ts:17` already uses
- [x] `download_whisper_server`, mirroring `download_llama_server`
- [x] `symphonia` m4a → 16 kHz mono f32 decoder, a **pure function over bytes** so it is testable
- [x] `transcribe` `job_type` in `sync_jobs`; on success writes `content` and enqueues enrichment
- [x] Backlog enqueue, guarded by an **age window** (the desktop cannot see `wav_path`, so
      "no content + has audio" alone would collide with a phone mid-transcribe)
- [x] Settings row for the fifth slot
- [x] `CaptureBubble` stops printing "Transcription pending…" for a row nothing owns — **done in
      this branch, ahead of the rest of the phase, because it is three lines and independent**

- [x] **Migration `0018_transcribe_job.sql`**, which the plan said would not be needed.
      `sync_jobs.job_type` has a CHECK constraint and `transcribe` was not in it — and
      `insert_job` is an `INSERT OR IGNORE`, which **swallows a CHECK violation exactly as
      quietly as the duplicate it was written for**. The enqueue counted the right memos,
      returned success and wrote nothing. `LATEST_VERSION` → 18
- [x] **Three assumptions in ADR-0044 corrected against the live API and binary** before any
      code was written: whisper.cpp's `/releases/latest` carries **zero assets** (the Windows
      builds are on nightly `b####` tags), there is **no Vulkan build** (cuBLAS on NVIDIA,
      CPU otherwise), and `symphonia` is **MPL-2.0** with `isomp4`/`aac` as opt-in features.
      Downloading the zip confirmed `whisper-server.exe` is in it, that nine per-microarch
      `ggml-cpu-*.dll` variants must all be extracted, and that `--convert` needs ffmpeg —
      which is what makes the in-process decoder mandatory rather than merely tidy
- [x] Suite **840 → 873** (cargo 417→447, bun 163→166, jest 260 unchanged). Non-vacuity
      proven by breaking four things and watching the right tests fail: an identity
      resample (3 fail), a zero abandonment window (the phone-collision guard fails),
      `transcribe` removed from the CHECK (the row-presence assert fails), and **dropping
      `"aac"` from symphonia's cargo features** (exactly the 3 container tests fail, the
      other 27 pass)
- [x] **Two committed AAC-LC fixtures (13 KB + 17 KB), added 2026-09-21** — the phase
      first shipped eight `ai::audio` tests that never ran symphonia's demuxer at all,
      because every one of them built its own `Vec<f32>`. Deleting a cargo feature the
      decoder cannot work without left the whole suite green
- [x] **The decoder checked against the real Vault**, since a generated tone cannot prove
      Android compatibility: all six measured memos decode at exactly their `ffprobe`
      duration (the 28:30 one included, 1710.400 s in 3.6 s), and one matched an ffmpeg
      reference decode on **100% of 409,600 samples within ±1 LSB**, SNR 65.3 dB. Numbers
      in `user_test.md` § v0.28. Also established there: **every memo is already 16 kHz
      mono**, so the resample and downmix paths never run in production at all

- [x] **`whisper-server` ran on the 28:30 memo, 2026-09-21** — outside the app, with the
      binary the picker resolves to (`b5130` cuBLAS 12.4), the model the registry
      declares and the flags `ai::transcribe` passes. Ready in **1.1 s** on the `/`
      probe, confirming `ReadyProbe` was necessary — the old `/health` poll would have
      burned the full 180 s against a healthy server. whisper logged our WAV back as
      `27366400 samples, 1710.4 sec`, matching the decoder exactly. **12.3 s for 28:30**,
      reply `{"text": …}`, 10,514 characters
- [x] **A defect in our own flags, found by that run and fixed** — the original config
      hit a Whisper repetition loop, losing ~40 s of speech to *"I am telling you. I am
      telling you. … Thank you."* and inventing a sign-off. Transcribing the last two
      minutes in isolation returned real, different words, which is what proved content
      was being destroyed. **`-mc 0`** fixes it: 8,124 → 10,514 characters, duplicate
      5-grams 9.6% → 1.0%, 30.3 s → 12.3 s. Pinned by
      `v0_28_the_spawn_flags_are_the_ones_that_were_measured`
- [x] **Two size errors corrected** — the runtime is **674 MB** on an NVIDIA machine, not
      the ~8 MB claimed (that is the CPU zip; the cuBLAS one carries the CUDA runtime), so
      enabling transcription is a ~1.25 GB download. The Settings card stated no size at
      all and now states it

- [x] **The app did it, 2026-09-21 — exit criteria 3, 5 (its v0.28 half), 6 and 7.** A dev
      build against a SQLite online-backup copy of the live Vault (real DB untouched,
      separate bundle identifier, `serverEnabled: false`). Migration 0018 ran on a real
      10.2 MB database carrying **519 existing job rows**, 17 → 18. The predicate enqueued
      **exactly the four** stranded memos and left the 9 the phone had done alone. All four
      transcribed — `done=4, failed=0, attempts=0` — memos with content 9 → 13, the 28:30
      producing the same 10,514 characters as the standalone run. `title_summary` and
      `embed_text` then had exactly 4 pending each, so `has_content` passed by being
      satisfied. Both failure paths name the right half: runtime missing → *"the
      transcription runtime is not installed"*, model missing → *"the transcription model
      is not downloaded"*. **None of it was driven by a click** — vault-open enqueues and
      `lib.rs`'s 20 s loop drains

**Not verified:** criterion 1 (the Settings slot rendering), criterion 4 (the transcript
reaching the phone) and criterion 8 (`CaptureBubble` on the phone) — all three need eyes on
a window or a device. **Title *generation* is also unsettled**: the four `title_summary`
jobs failed because the v0.12 generative slot crashed (0xc0000005) while the real app held
the GPU — unrelated to this phase, and worth a re-run with the real app closed.

**Found, not fixed:** `retry_failed_on_launch` aborts wholesale on a UNIQUE collision so it
retries nothing. Pre-existing v0.20.5 bug, surfaced by this run; `KNOWN_ISSUES.md` § v0.28.

**Open, deliberately:** the phone still carries the unlimited-context default the desktop
just abandoned, so a long memo transcribed *on the phone* still degenerates. v0.28 is
desktop-only by scope; see `KNOWN_ISSUES.md` § v0.28.

## v0.29 — The hand-off (planned 2026-09-17, mobile + desktop)

**Nothing here is built.** Planned in `docs/plans/v0.29-the-handoff.md`. Depends on v0.28 —
there is nothing to hand a memo to until the desktop has an audio slot.

Replaces v0.28's age-window heuristic with ADR-0043's explicit one-owner state, and gives
`/transcription-queue` the surface asked for: what is running now, a pause, and a per-memo
hand-off to the desktop.

- [ ] Hand-off as a `pending_pipeline` value (no migration) — `listPendingPipeline` excludes it
- [ ] The one field of pipeline state that crosses the wire, with the allowlist comment saying why
- [ ] **Now transcribing** section, from `pipeline_started_at` (present since v0.26's migration 10)
- [ ] Pause via `whisper.rn`'s `stop()` — no attempt increment, no `:failed`, no `pipeline_error`
- [ ] Row action to hand over, and to take back before the desktop starts
- [ ] Reclaim timeout, so a hand-off to a wiped laptop cannot strand a memo forever
- [ ] Desktop honours an explicit claim ahead of the heuristic; the window demotes to a fallback
- [ ] "Transcribing on the desktop" in `CaptureBubble`
---

## Visual tests and screenshots (2026-09-19, working tree)

Ported from `takyon/apps/desktop/tests/visual` — one Playwright project, a mocked Tauri
seam, one screenshot per surface — plus a mobile half that repo has no equivalent of.

- [x] **`apps/desktop/src/mock/` — the browser-side Tauri bridge.** `tauri.ts` shims
  `window.__TAURI_INTERNALS__` rather than `lib/api.ts`: thirteen files here import
  `@tauri-apps/api` directly and five official plugins sit on top of it, so takyon's
  one-seam mock has nothing to attach to. Every command in `lib/api.ts` has an entry,
  plus `plugin:event|*`, dialog, opener, autostart, clipboard, updater and process.
  Installed from `main.tsx` behind `if (!("__TAURI_INTERNALS__" in window))` — a
  **runtime** check, not a build flag, so the browser build and the Tauri build stay
  one bundle and a passing visual test is a test of shipped code
- [x] **`vault.ts` — the fixture Vault.** A loose card and a filed one, a locked box and
  an unlocked one, every Object Type with its own card body, a Custom Canvas with
  children, a Trash holding a canvas, one Insight of each of the five kinds, a phone
  connected and a phone revoked. Every timestamp is an absolute constant and the specs
  pin the page clock to the same value, so no baseline is a picture of the day it was
  taken
- [x] **33 desktop screenshots**, one per surface and per second state worth having: the
  Inbox (dark, light, empty), the Inspector, both canvas context menus, the pairing
  request, Notes list / TipTap / markdown, Folders root / Collection / Tags, Timeline
  (full and empty), Insights, Trash, the Ctrl+K popup, the Search board, the shortcuts
  sheet, a Custom Canvas, the drawing editor, a Voice Memo, First run, and all eight
  Settings panes including the pairing QR
- [x] **Two assertions besides pixels.** `unhandledCommands(page)` is empty — an
  unrouted command resolves `null` and photographs as a deliberate empty state, so this
  is the only thing keeping the mock in step with `lib/api.ts` — and the rail reaches
  every surface, because a screen that throws on mount leaves a blank pane that every
  later shot would record as intentional
- [x] **`bun run tour` records a walkthrough** (`tour.spec.ts`, gated on `TOUR=1`) for
  what a still cannot carry: the Inspector sliding in, the canvas framing itself
- [x] **`scripts/mobile-screens.ts` + `bun run screens:mobile`.** Drives the installed
  APK over ADB: deep links where a route has one, taps resolved from a live
  `uiautomator dump` where it does not, never a hardcoded coordinate. 14 shots — Stream,
  composer, Notes, a note, Browse, Timeline, all four Search states, Settings ×2,
  transcription queue, pairing — and `--video` records an mp4 tour
- [x] **Search is captured as two machines.** Keyword runs on the phone's FTS5 with a
  word that is literally in the Vault; semantic sends the query to the desktop with a
  phrase that is not, because a query whose words appear in the text proves nothing
  about which engine answered it
- [x] **`visual` job in ci.yml** (Windows, for the rasterisation reason takyon's carries),
  uploading the shots as an artifact on success as well as failure — generating them is
  the job. No mobile job: there is no emulator here and never has been
- [x] **`bun test` scope narrowed to `apps/desktop/src`** in all three places that declare
  it, because `apps/desktop/tests/` now holds specs that import `@playwright/test`.
  `tsconfig.test.json` covers them for `typecheck`, and `eslint.config.js` says the same
  thing again because `projectService` resolves to the nearest tsconfig and would
  otherwise parse-error on every file under `tests/`
- [x] **Both sets land in `screenshots/` at the repo root** — `desktop/` and `mobile/` —
  rather than inside either app: they are artifacts of the project, not source, and the
  mobile set has no app directory it could sensibly live under. The directory is
  gitignored whole, and `docs/ops/visual-tests.md` says
  what that costs: with no committed baseline `toHaveScreenshot` writes instead of
  comparing, so the desktop job is a generator plus a smoke test rather than a
  cross-machine regression gate. Committing `screenshots/` is the one change that would
  make it one — the config, the CI job and the diff budget are already written for it

### What this does not settle

**Nothing about the Rust.** Fixture data always renders beautifully; a screen that draws
perfectly from a mock proves the component tree, not the Vault behind it. The same
exposure takyon's config states, and the reason `docs/records/user_test.md` still exists.

**Nothing about the mobile build.** The 14 mobile shots are a photograph of release
0.11.0 running on a real phone, which is the first record in this repo of any build above
0.9.0 being looked at — but looking is not the `docs/records/mobile_test.md` checklist,
and the six unrun sections (v0.24.5, v0.24.6, v0.24.8, v0.24.10, v0.24.12, v0.26) stay
unrun. The waterline has not moved.

### Verification

`typecheck`, `lint` and the suite green at cargo 417 / bun 163 / jest 260 — unchanged, as
nothing here is in the shipped suite. (Those counts are this work's own tree, which did not
yet carry v0.28's 31 cargo and 3 bun; merged with v0.28 the suite is 448 / 166 / 260.) `bun run test:visual` passes 33 and skips the tour.
The 14 mobile shots and both tour recordings were taken on an A059P running 0.11.0.

**Correction, 2026-09-21 (PR #18).** "Passes 33" is true of the *second* run of a working
copy and of no other. The baselines are gitignored, and Playwright's default
`--update-snapshots=missing` writes an absent snapshot and then fails the test to announce
it — so the first run of any fresh checkout fails all 32 `toHaveScreenshot` tests, every
time. A CI runner is always a fresh checkout, so the job was red the first time it ever ran,
which was this PR: the commit that added it (`cd5fa79`) never had a CI run of its own. The
job now runs `bunx playwright test --update-snapshots=all`, which writes and passes; local
runs keep the default, where a second run still compares against the first. Nothing is
suppressed by this — with no baseline on disk there was never a comparison to lose, and what
CI checks is unchanged: that all 33 surfaces mount and photograph.

## v0.28.1 — two servers, one directory (2026-09-22, desktop)

**Fixes a bug released in 0.12.0.** Found from a live Vault, not from the suite: four
`embed_text` jobs failed within five minutes of the audio slot downloading, and the Job queue
blamed a port conflict that had not happened.

- [x] **Each server downloads into its own directory.** `bin/llama` and `bin/whisper`, where
  they were both `bin/`. llama.cpp and whisper.cpp each ship `ggml.dll`, `ggml-base.dll`,
  `llama.dll` and nine `ggml-cpu-*.dll` from different ggml commits, and both extractors keep
  every `.dll` in the archive, so the second slot to download replaced the first one's core
  libraries. Windows resolves a DLL from the loading executable's directory first, which is
  what makes separate directories the whole fix.
- [x] **The old flat directory is read-only now, and distrusted when it holds both binaries.**
  An install that only ever fetched llama still works from where it is; one that fetched both
  is not decidably repairable from the file names, so neither server is served from it.
- [x] **Extraction runs through a staging directory.** Writing each file straight into the
  destination meant one locked or failed file left two builds side by side, and the only
  post-check was that the executable existed, which a stale one satisfies.
- [x] **The supervisor stopped guessing.** `… may be held by another process` was appended to
  every early exit, and it is the one cause `pick_port` had already ruled out. `stderr` was
  also `Stdio::null()`, so the child's real explanation was thrown away — diagnosing this meant
  running `llama-server.exe` by hand with the app's own arguments to see
  `failed to initialize the context: Unsupported ctx type`. The last 8 stderr lines now travel
  with the error, drained concurrently so a chatty server cannot block on a full pipe.

### Verification

`typecheck`, `lint`, `tokens:check`, `brand:check` green; suite **453 cargo / 166 bun / 260
jest**, the 5 new cargo tests proven non-vacuous and separably so. `cargo clippy --lib` clean.

**Not verified in the app, and the gap is the point of the phase.** The tests settle the
layout and the swap. Nothing has watched either server start from its new directory, and the
machine that reported this still holds the poisoned flat `bin/`. The check is: re-download both
slots, then retry the four failed embedding jobs and watch them succeed.

## v0.28.2 — the retry that retried nothing (2026-09-22, desktop)

**Fixes bugs released in 0.12.0/0.12.1.** Found from a live Vault, and the diagnosis came
from that Vault's own database rather than from reasoning about the code.

- [x] **"Retry failed jobs" now retries.** `idx_sync_jobs_dedup` is a *partial* unique index
  on `(object_id, job_type) WHERE status = 'pending'`, so a failed job and a pending job for
  the same object coexist legally — and `retry_failed`'s blanket UPDATE, moving the failed
  row *into* that predicate, collided with the twin and rolled back entirely. Zero jobs
  retried on every press, and `retry_failed_on_launch` silently dead the same way. Both
  statements now run in one transaction, twin deleted first, and the **failed** row is the
  survivor because it carries `last_error` (ADR-0030).
- [x] **The failure is no longer invisible.** The button had `try/finally` and no `catch`.
  It reports the retried count, and the error.
- [x] **"Download all defaults" describes what it will fetch.** It read
  `(0 + server · 0 MB)` on a Vault whose models were all present and whose runtimes were
  both missing — zero things, zero megabytes, on the control the error banner below it points
  at. Runtimes are counted, whisper-server is named, and a size prints only when known.

### Verification

`typecheck`, `lint`, `tokens:check`, `brand:check` green; suite **457 cargo / 166 bun / 260
jest**. The four new cargo tests were proven non-vacuous: restoring the shipped one-line
UPDATE fails exactly the two that encode the collision.

**Not verified in the app**, and it cannot be on the reporting machine: v0.28.1's directory
split refuses that Vault's poisoned flat `bin/` until both runtimes are re-downloaded, so no
job there can drain whether or not retry works. The check is to re-download, retry, and watch
the eight stranded jobs move.

## v0.28.3 — the llama picker asked the wrong endpoint (2026-09-22, desktop)

**Found by testing v0.28.2 on a dev build**, not by the suite: "Download all defaults" left
`bin/whisper` with 23 files and `bin/llama` empty, and the missing-runtime banner never
cleared.

- [x] **`download_llama_server` walks `/releases` instead of asking `/releases/latest`.**
  GitHub's `latest` is the newest *non-prerelease*, and llama.cpp now ships semver releases
  carrying no Windows build at all — on 2026-09-22 that was `v0.4.1`, one asset, nothing for
  Windows, while `b11099` below it had 33. The download failed on its first lookup for every
  user, on every version with this code, after creating an empty `bin/llama` on the way.
- [x] **`scripts/fetch-llama-server.ps1` fixed identically.** It is the fallback the error
  banner points at, so both routes out of the failure were broken the same way.
- [x] **The rule written down.** `pick_whisper_asset`'s doc comment predicted this exact
  failure in v0.28 and named `download_llama_server` as the caller that had it — the aside
  was written and the older caller left alone. A fix against one vendor's release habits
  is not a fix until every caller sharing the habit is changed.

### Verification

Suite **461 cargo / 166 bun / 260 jest**; clippy clean. The four new tests are pinned to the
API's real shape that day and proven non-vacuous by three distinct mutations: considering
only the first release fails the walking tests, dropping the `-x64` anchors fails the arm64
guard, and adding a CUDA backend to the wanted list fails the one keeping the `cudart-`
runtime archive out.

Checked against the **live API**: it selects `b11099`'s `llama-b11099-bin-win-vulkan-x64.zip`
and that URL returns `HTTP 200`. **Not verified end to end** — nothing has watched the
download finish, the banner clear, and the eight stranded jobs drain.

## v0.28.3 (cont.) — the local release grows the two halves it was missing (2026-09-22, repo)

Prompted by cutting 0.12.2 by hand and finding `bun run release --local` could neither sign
nor build an APK — the two things `local-release.ps1` existed to do.

- [x] **It signs.** `loadSigningEnv` reads `TAURI_SIGNING_PRIVATE_KEY` from the environment
  (CI's source) or dot-sources `release.secrets.ps1`, and the check runs *before* the build
  rather than surfacing sixty seconds after a successful compile.
- [x] **It writes the `.sig` and `latest.json`.** `release-desktop.ts` copied neither, which
  was invisible while it could not sign — `local_release.md` §2 even says so in a heading.
  Without `latest.json` nothing can update (ADR-0018).
- [x] **`--android` on Windows builds in WSL2.** The orchestration moved to
  `scripts/local-android.ps1`, called by both `local-release.ps1` and `release.ts`. One
  implementation, two entry points. Still opt-in on Windows — now on cost (20-40 min vs
  ~80s), not on impossibility.
- [x] **`--local` refuses a version.** It used to ignore one: `--local 0.12.3` built 0.12.2.
  `docs/ops/run.md` documented that wrong form, and is corrected.

### Verification

Suite **461 cargo / 167 bun / 260 jest**; typecheck, lint, tokens, brand green. Both
PowerShell scripts parse. The new arg tests are non-vacuous: removing the stray-version
guard fails the refusal test, and making Android default-on on Windows fails the opt-in test.
`bun run release --local 0.12.3` was run and now errors with both working alternatives.

**The WSL path itself is unverified** — no APK has been built through either entry point
since the extraction. That is a 20-40 minute run ending in an `apksigner` check.
*2026-09-24: it has run twice since. Releases 0.12.3 (2026-09-22) and 0.12.4 (2026-09-23) are
local cuts with an APK each in `releases/`, and 0.12.3's is the build on the real phone. What
is still not recorded is the `apksigner` output.*

## v0.30 — An empty feed says why it is empty (2026-09-22, desktop)

Built from `docs/plans/v0.30-an-empty-feed-says-why.md`, and **ADR-0045 is written**. Not a
phase by v0.24.8's test: no migration, no schema change, no new route, no new Tauri command.
It moves a readout and deletes one of its two homes.

- [x] **A Background work panel beside the Insights feed.** The empty-state sentence ("No
  suggestions right now…") had two readings and the screen could not tell you which applied:
  nothing to suggest, or nothing processed yet. It now names its own cause in D5's precedence
  order — failures first, then work in flight, then genuinely idle, which is the only state
  where "hit Refresh" was ever real advice and the only one that still offers it.
- [x] **The Job queue left Settings entirely.** `QueueInspectorSection` is deleted, along with
  the `"queue"` member of the `SettingsPage` union and its sidebar entry — seven panes now,
  not eight. `JobQueueView` is unchanged and rendered by `BackgroundWorkPanel`.
- [x] **"Strip and rebuild AI tags" stayed in Settings**, under AI models (D4), and **so did
  the failure-notification switch**, which the plan did not mention: it is a preference about
  an interruption, and a preference is exactly what Settings is for. Both are photographed by
  a new `settings-ai-models-bottom.png`, because they sit past the fold of a pane that is
  otherwise model rows and no viewport shot contained them.
- [x] **One rail badge, not two of the same shape.** Amber with the failure count, primary
  with the pending-suggestion count, never a sum. The gear badge is gone and `App.tsx`'s
  comment conceding it borrowed "the Insights badge's shape but not its meaning" with it.
- [x] **A work pill beside the sync pill**, Inbox-only through `CanvasSurface`'s `chrome`
  slot. The two share a `.board-pill` shape and a new `.board-pill-dock` positions both —
  a flex row rather than a computed `right:` offset, because both pills have variable width
  and a renamed device would have slid one under the other. It shows **both** counts where
  both exist ("3 in progress · 1 failed"), which is not a softening of D5 but its clearest
  form: D5 forbids *adding* the two into one meaningless number, and a pill has room the
  14px rail badge does not — so where the badge must pick one by precedence, this picks
  neither. "In progress" covers `running` + `pending` deliberately; a queued job is
  outstanding work, and the panel on Insights is the surface with room to separate them.
- [x] **Sync now refreshes the queue readouts.** Found by asking whether the pill reacts to
  pressing Sync: it did not. `run_sync` is the app's biggest producer *and* consumer of
  `sync_jobs` — step 1 drains every pending job inside the call, step 10 enqueues an
  `insight_scan` that outlives it — but neither `doSync` nor the `tray-sync-finished`
  handler invalidated the queue keys, so the Sync toast could say "3 still waiting to be
  embedded" while the pill beside it showed nothing for up to a full 5s poll. A new
  `invalidateQueueViews` is called from both, and from `doSync`'s `finally` rather than its
  success path, because the queue has moved whether the pass succeeded, failed partway or
  was refused by the import gate. Deliberately **not** folded into `invalidateObjectViews`:
  that fires on every pin toggle and rename, which never touch `sync_jobs`.
- [x] **Every deep link that named the deleted page was repointed**, including one in Rust.
  The failed-jobs toast (which never carried a `page` value at all — it landed on Appearance
  and left you to find the queue), the Inspector's "Background work failed" footer, and
  `jobs/mod.rs`'s OS notification body. The plan scoped this to `apps/desktop/src`; the
  notification was changed anyway, because directing a user to a screen that does not exist
  is the same defect the phase is about.

### Verification

`typecheck`, `lint` (0 errors), `tokens:check`, `brand:check` green; `cargo clippy --lib`
clean. Suite **461 cargo / 169 bun / 260 jest**, all passing — **and it has almost nothing to
say about this phase**, which is D8 working as intended: no new data path means no new unit
test. Do not read that green as evidence for anything below.

**What is actually settled is visual, and it was looked at.** `bun run test:visual` now
photographs **37** surfaces (was 33): `settings-job-queue.png` is gone, and
`insights-empty-with-queue.png`, `insights-three-columns.png` and
`settings-ai-models-bottom.png` are new. Read against the shots:

- The empty feed with a non-empty queue **says why**, and the panel beside it carries the
  reason and the retry. This is the phase's entire reason to exist and it is the first thing
  that was checked.
- **D2's risk did not bite.** Three columns at 1100px with a `RelationshipCard` open leaves
  the feed ~432px, and it stays usable — both Object previews, the tag chips, the type select
  and the Link button all fit. The cost is truncated Object titles. The plan's fallback
  (hide the aside while the Inspector is open) was **not** needed and was not applied.
- **D7 holds**: with the queue idle the work pill renders nothing and the Inbox is exactly
  v0.27's layout.
- **All four pill states are photographed**, which is what closes the exit criterion:
  both counts (`board-inbox.png`), in-flight with nothing broken (`board-work-in-flight.png`,
  added for this — the state a healthy Vault is in most of the time and the only one no
  other shot reached), idle (`board-empty.png`), and the panel's own failed zone. The
  in-flight shot doubles as the evidence for **D5's primary branch**: no failures, so the
  rail badge is primary carrying the suggestion count rather than amber.

**Light mode was photographed for the first time, because it was broken.**
`board-inbox-light.png` had been a picture of the **dark** UI since the day it was added:
the `theme` fixture writes the `tesseract-theme` localStorage key, which is only the
no-flash mirror, while `App.tsx:124` re-applies `config.json` the moment `get_settings`
resolves — and `mock/vault.ts` hardcoded `theme: "dark"`. `mock/tauri.ts` now seeds its
settings from that same key, which is what a real Vault looks like. **Nothing caught it
because the baselines are gitignored, so a wrong-theme shot is a pass forever**; the light
test therefore now *asserts* — no `.dark` on `<html>`, `--background` lightness above 0.5,
and the rail's computed background equal to `body`'s — before it photographs. A second light
shot covers Insights and the Background work panel, which is where this phase put new colour
(`--warn` on the failed zone and the pill border, `--primary` on the badge, `--card` on a
panel that now sits against `--background`). Both read correctly. **The general rule: in a
suite whose baselines are gitignored, anything that must be true needs an `expect`, not a
picture.**

**Two fixture bugs were found by looking, and neither was a product bug.** `mock/vault.ts`
used `caption_image` and `summarize` as job types — **neither is a legal value** in migration
0018's CHECK — so the panel rendered them through `jobLabel`'s unknown-type fallback and
printed raw identifiers beside properly-labelled neighbours. The fallback was doing its job;
the fixture described a queue the database would reject. And `surfaces.spec.ts`'s "empty
Vault" emptied `failed_jobs` but not `queue_summary`, so an empty Vault claimed three jobs in
progress. **A fixture drifting from its own CHECK constraint is invisible until something
photographs it.**

**One real defect the panel exposed, fixed here:** `JobQueueView`'s failed row put the job
type, the Object title and the timestamp on one flex line. That was fine on a full-width
Settings page and left the title as `W…` in a 280px panel — the one thing that says *which*
image failed was the part that gave way. The title now has its own line.

**Not verified in the app.** Everything above is the browser mock against fixture data, which
`docs/ops/visual-tests.md` is explicit cannot catch a bug where the UI is right and the Rust
behind it is wrong. Six things need a human in a real Vault, and they are listed in
`docs/records/user_test.md` § v0.30 — the retry actually retrying from the new panel, the
badge going amber and back, the toast landing on Insights, and "Strip and rebuild AI tags"
still running from its new home.

## v0.30.1 — the transcription queue row renders its row

**Found by looking at the phone.** `/transcription-queue` drew each queued memo as an
empty card with a drag handle and nothing else: no title, no "Queued for transcription",
no capture time, no actions button, and no gap between one card and the next. The queue
was working — two memos were waiting and the header said so — but the one screen whose
job is to say *what* is waiting said nothing at all.

- [x] **`className` on a raw component, for the second time.** `components/ui/surface.tsx`
      handed the caller's `className` to a `LinearGradient` imported straight from
      `expo-linear-gradient`. `metro.config.js` sets `globalClassNamePolyfill: false`
      ("We add className support manually via src/tw wrappers"), so that class list was
      dropped with no error, no warning and no style — the identical trap that cost the
      Stream's composer two releases in v0.19.4. It is `Surface`'s **default** branch:
      `sunken` and `edgeless` both render a `@/tw` View and were always fine, which is why
      this survived every screen built on top of it. `LinearGradient` is now a `@/tw`
      wrapper like the other nine.
- [x] **Five callers were losing classes, not one.** Browse, Notes and Search each pass
      `mx-4 mb-3 mt-1` to the card that wraps their list, and the memo screen passes
      `mb-6`; all four have been drawing flush to the screen edge since v0.24. They gain
      the gutters their authors wrote. The fifth was the queue row, where the dropped
      classes were the entire layout.
- [x] **The row's layout moved inside the surface.** `Surface`'s `className` styles its
      OUTER box — the children render in the fill view two levels down — so
      `flex-row items-center px-3` on the `Surface` laid out nothing even once it was
      delivered. With the children back in a column, `flex-1` on the text block is
      `flex-basis: 0` on the **height**, so the title, status and reason measured zero and
      were clipped by the fill view's `overflow: hidden`. That is the same arithmetic
      `tw/animated.tsx` already records from the Timeline's cards. The row is now
      `<Surface fill><View className="flex-1 flex-row items-center px-3">`, which is what
      `group.tsx` and the Timeline card have always done, and `SurfaceProps.className` now
      says so in its doc comment.
- [x] **The trap is enforced instead of documented** — `scripts/lib/mobile-classname-registry.test.ts`,
      9 bun tests. It walks every `.tsx` under `apps/mobile/src`, resolves each tag that
      carries a `className` of its own back to its import, and fails if that import is a
      third-party module. **Proven non-vacuous**: restoring the one shipped import line
      fails it, and the failure names `surface.tsx: <LinearGradient> from
      'expo-linear-gradient'` and nothing else. Its scope is deliberately narrow — a local
      component may take a `className` and forward it, so only raw modules are judged.
      **A first draft flagged all five of the app's lists and the rename dialog**, because
      a `renderItem={({ item }) => <View className="…" />}` puts a correct `className`
      inside a `FlatList`'s attribute list, and because a `//` comment containing "the
      Stream's composer" opened a string that never closed. Both false positives are now
      pinned as tests of their own: a checker that cries wolf gets deleted.

**Suite: 899** (461 cargo / **178 bun** / 260 jest), up 9, all of them the new file.

**Not verified on the phone.** No APK has been built from this branch. Everything above is
the root cause read off `metro.config.js`, the repo's own two recorded instances of the
same trap, and a typecheck and lint that pass — which is exactly the kind of evidence
`docs/ops/visual-tests.md` says cannot settle a layout. The mobile suite has no renderer
(`jest-expo` with no `@testing-library/react-native`, and adding one is a `bun install` a
worktree must not do), so nothing here has drawn a pixel. `docs/records/mobile_test.md`
§ v0.30.1 holds the checks.

*2026-09-24: an APK carrying this now exists (release 0.12.4, `releases/v0.12.4/`), but the
phone runs 0.12.3 and nothing records 0.12.4 being installed, so the paragraph above still
holds.*

## v0.30.2 — The Vault survives a reinstall, and "keep running" means running (2026-09-23, desktop)

**Reported, not found:** reinstalling asked where the Vault was, and the first-run
"keep in tray" switch did not make the app start at login.

- [x] **The Vault's location outlives the app-data directory (ADR-0046).** `config.json`
      was the only copy of the Vault's path *and* its `vaultId`, and it lives in the one
      directory the NSIS uninstaller's "Delete the application data" box removes. The
      installer pre-selects "Uninstall before installing" on an upgrade, so one tick sent
      the user to FirstRun, and picking the same folder again minted a new `vaultId` that
      orphaned every paired phone. Seen on the live machine: both app-data dirs recreated
      at 18:54, the Vault on `D:` untouched. Now `write_config` also writes
      `{vault}\tesseract.config.json` (a mirror) and
      `%APPDATA%\com.v3sper.tesseract.vault\location.json` (a pointer, a sibling of the
      deleted dir). `init_from_config` rebuilds a missing `config.json` from the two, and
      refreshes both on every launch so an older config gains them without a settings
      change.
- [x] **FirstRun on an existing Vault adopts it.** `choose_vault` reads the mirror before
      minting anything. An explicit AI folder overrides the mirror's. "Default" does not,
      because that would cost a multi-GB re-download.
- [x] **A manual reinstall keeps launch-at-login (ADR-0026 amended).** Tauri's uninstaller
      deletes the Run value on every non-update uninstall, and the installer pre-selects
      "Uninstall before installing" on an upgrade, so every manual upgrade switched
      autostart off. Now `NSIS_HOOK_PREUNINSTALL` records, just before that delete, whether
      the entry was *effectively* on (`Run` present and not disabled in Task Manager,
      `auto-launch`'s rule). The record is a one-shot `autostart-on-reinstall` marker beside
      the Vault pointer. `tray::restore_autostart_after_reinstall` consumes it on the next
      release launch, re-registering only if it is under 7 days old and the OS says off.
      **`scripts/test-installer-hooks.ps1`** compiles the shipped macros with Tauri's
      `makensis` and runs five cases against a scratch `HKCU` key. It is the first time
      NSIS code in this repo has been executed by anything but a real install, and it is
      proven non-vacuous: breaking the Task Manager check fails exactly that case. **Not
      covered:** the first upgrade onto v0.30.2, which runs the old uninstaller.
      **Correction:** this bullet first read "Updates no longer switch launch-at-login off",
      claiming the POSTUNINSTALL hook ran on the updater's `/UPDATE` path. It never did.
      Tauri's installer skips the uninstaller under `/UPDATE`. The `$UpdateMode <> 1` guard
      stays, matching the template, but fixed nothing observable.
- [x] **FirstRun's switch is "Keep Tesseract always running".** On, it registers launch at
      login (`plugin-autostart`'s `enable`, before `choose_vault`, so a failure is shown on
      the switch rather than lost when FirstRun unmounts), and sets `closeToTray` and
      `startMinimized`. Never registers in a dev build (v0.19.7 D11). Settings → Staying
      open keeps the three as separate switches.

**Second report, same release: "phone sync gets disabled on every update."** Nothing in
the code writes `serverEnabled = false`; the switch only ever read "off" because the
config holding it had been deleted (above). Tracing why the phone then stayed
disconnected found three more faults, all fixed here:

- [x] **Phone sync that fails to start now retries, and says so.** `init_from_config` ran
      `let _ = server::start()` once. At login (the launch autostart makes) Tailscale often
      has no address yet, `choose_bind` refuses, the error was dropped, and Phone sync sat
      "on" with nothing listening until the user toggled it. `server::keep_trying` retries
      on 2 / 5 / 10 / 30 s then every minute, re-reads `serverEnabled` each pass, and is
      single-flight through an RAII-released `server_retrying` flag. The last error is kept
      in `AppState.server_error` and exposed by the new `server_status` command plus a
      `server-status` event. The Inbox pill gains a `down` state ("Phone sync can't
      start", destructive tone, the reason in its popover) and Settings shows the reason
      under the switch.
- [x] **Settings' Phone sync switch no longer lies when the start fails.** `update_settings`
      writes `serverEnabled: true` before it binds, so a failed start left the config on.
      `enable()` had no `catch`, so the settings query was never refetched and the switch
      snapped back to off, then "turned itself on" at the next launch. It now toasts the
      reason and refetches, and the retry loop takes over.
- [x] **A phone no longer deletes its credential because a different Vault refused it.**
      Any 401 made the phone call `clearPairing()`, with no recovery short of re-pairing.
      After a config wipe, FirstRun's "Use default" opens a new, empty Vault whose
      `devices` table knows nobody, so every paired phone threw away a token the real
      Vault still honoured. Every 401 now carries `x-tesseract-vault-id`
      (`VAULT_ID_HEADER`, shared contract + Rust, pinned equal by a test). The phone keeps
      its pairing when the refusing Vault is not the one it paired with, and adopts a
      re-minted `vaultId` whenever its token is accepted, so a later real revocation is
      still recognised. A desktop too old to send the header keeps the old behaviour.

- [x] **The gray screen after every QR scan (mobile), found by running on a real phone.**
      `PairingGate` swapped the root navigator for a `<Redirect>` while it still believed
      "unpaired". It learned about `savePairing` by an asynchronous re-read, and
      `pairing.tsx` had already navigated to the tabs, so the navigator remounted with
      nothing to draw (Android's `#303030` window) until a restart. The same swap dropped a
      revoked phone's "no longer paired" banner. The store now publishes a synchronous
      snapshot, and the gate never unmounts the navigator: it redirects through
      `router.replace` once the root navigator is ready. 12 jest tests, proven non-vacuous.
      On the phone: Stream right after a scan, and the banner after a revoke with the app
      open (`KNOWN_ISSUES.md` and `mobile_test.md` § v0.30.2).

**Suite: 928** (**471 cargo** / **182 bun** / **275 jest**), up 29. Before the gray-screen fix it was up 17: five in
`vault::tests::v0_30_2_*`, three in `tray` (the hook guard, the hand-off folder parity, the
7-day window), `server`'s backoff table and header parity, four in `device-link.test.ts` and
three in `pairing-payload.test.ts`, plus the 11 checks of `scripts/test-installer-hooks.ps1`,
which sits outside `bun run test` (it needs Tauri's NSIS and writes to `HKCU`).
**Non-vacuous:** making recovery ignore the mirror fails exactly
`v0_30_2_a_deleted_config_is_rebuilt_from_the_pointer_and_the_mirror`, and breaking the hook's
Task Manager check fails exactly the harness's disabled case. The others were not
mutation-checked.

**Desktop: run on an installed build, 2026-09-23. Phone: not run.** A release installer of
this branch, under a test identity (`TesseractTest`) so the real install and Vault were never
touched, was installed, uninstalled, wiped and reinstalled, with its real UI driven over
WebView2's debug port. **83 checks passed on the final build**; the method and every caveat
are in `docs/records/user_test.md` § v0.30.2 run 1. The run found and fixed two things the
suite could not see:

- [x] **`choose_vault` adopted Phone sync without starting it.** The switch read on and
      nothing listened until the next launch. It now calls `server::keep_trying`
      (`KNOWN_ISSUES.md` § v0.30.2).
- [x] **The pill and Settings ran an unpunctuated OS error into the next sentence.**
      `device-link.ts`'s `withStop`, with a test.

It also surfaced one open item that needs a decision: **Tauri's installer kills any
`desktop.exe` by name**, which closed the real Tesseract during the run (`KNOWN_ISSUES.md`
§ v0.30.2). Still unrun: the installer's own pages, an upgrade *from* 0.12.4, a real logout,
Task Manager's UI, and everything in `mobile_test.md` § v0.30.2, since no phone was
connected. `scripts/api-smoke.ps1` gained `-HostName`, because with the LAN fallback off
(the default) the server is not on `localhost`.

## v0.30.3 — Disconnect from either side (2026-09-24, desktop + mobile)

Plan: `docs/plans/v0.30.3-disconnect-from-either-side.md`. Asked for as *"a disconnect
pc/phone button on both the Desktop app settings section and the mobile settings
section"*. Every decision in the plan's table is the user's.

- [x] **Desktop: Disconnect on every phone, always visible; Rename stays hover-only.**
      "Revoke" is renamed **Disconnect** and no longer hides until hover. **Disconnect all
      phones** appears under the list only with 2+ live phones, backed by one Rust statement
      (`revoke_all_devices`, cargo-tested) rather than a frontend loop.
- [x] **Phone: Settings → Desktop → Disconnect from desktop.** Asks the desktop to revoke it
      (`DELETE /devices/me`, the caller only), then forgets its token. The pairing screen
      says "Disconnected from your desktop", not the revoked sentence. Unsynced changes are
      named first, with **Sync first**. If the desktop can't be told, the phone explains and
      offers **Forget on this phone only**, warning that the desktop keeps listing it and
      counting it toward the limit. `disconnectOutcome` treats a 401 as done, since the
      desktop had already revoked it.
- [x] **The device list is capped at the device limit (user's rule).** Live phones always
      show; disconnected ones fill the leftover room newest first; the rest fade out.
      CONTEXT.md's **Device** entry records the change.
- [x] **Found while verifying: no confirmation in the desktop app ever stopped anything.**
      `tauri-plugin-dialog` makes `window.confirm` async, so all nine
      `if (!window.confirm(…)) return` guards were no-ops in the real app, including Trash's
      permanent delete. Replaced by `lib/confirm.ts`, with a static test that bans the
      pattern (`KNOWN_ISSUES.md` § v0.30.3).
- [x] **Found while testing the queue's notification: the app never asked for notification
      permission.** On Android 13+ that is a runtime permission, so v0.26's "Transcribing"
      notification never appeared on any shipped build. It is now asked on the first mic
      press (and every press while denied) and on the Whisper download (the user's rule),
      and Settings → Transcription queue offers **Allow** while it is off. `lib/notifications.ts`.
- [x] **The recording notification was blank and outlived the recording.** It was
      audio-studio's own service card, which the library only takes down when
      `showNotification` is set. `useMemoRecorder` now sets it, with a title, whenever the
      permission is granted. The denied case still leaks the service invisibly (open,
      `KNOWN_ISSUES.md` § v0.30.3). Both notification items were **verified on the test
      phone** the same day (`mobile_test.md` § v0.30.3, Notifications).
- [x] **Two Stream-bubble fixes found in the same run, both seen on the phone.** A memo
      waiting only on Qwen3 said "Tap to set up transcription"; it now says **Transcribed ·
      Drafting model missing, tap to download** (`missingModelLabel`). And a 3-second
      memo's duration drew as "0:0": Android gave the text a box one pixel narrower than it
      needs, so the last digit wrapped out of sight. The duration now has a width floor
      from Switzer's own metrics (`lib/digit-width.ts`). The dead audio-studio 3.2.0 patch
      was deleted at the user's request (`KNOWN_ISSUES.md` § v0.30.3).

**Suite: 944** (**472 cargo** / **188 bun** / **284 jest**), up 16 on v0.30.2: one cargo
(`revoke_all`), six bun (the dialog ban ×2, the list cap ×4), nine jest (the unpair reason,
`disconnectOutcome`, the failure wording). **Measured at the end: 955**
(**473 cargo** / **188 bun** / **294 jest**, `bun run test` green). That is the notification work's
three jest (`lib/notifications.test.ts`), the bubble fixes' five (`missingModelLabel` ×2,
`digitRunMinWidth` ×3), plus three the 944 figure missed: it was one cargo and two jest short.

**Verification** is in `docs/records/user_test.md` and `mobile_test.md` § v0.30.3.

## v0.30.4 — Settings says less, and both apps line up (2026-09-24, desktop + mobile)

Asked for as *"the settings pages on desktop and mobile are too cluttered, there's too much
random text in there"*, plus a UI-consistency pass on both apps and one known bug: *"in the
mobile stream section the camera and gallery buttons/icons are off center … (they are
shifted down)"*. Audited first (desktop from the browser mock, mobile from the phone over
ADB), then fixed against the user's four decisions: **cut copy aggressively**, **move the
mobile pipeline timings to their own Diagnostics screen**, **replace Appearance with a
General pane**, and **do all four UI fix groups**.

- [x] **Desktop Settings is one row pattern.** `SettingsGroup` + `SettingRow`
      (`components/settings-ui.tsx`): label and at most one line of hint left, control right.
      It replaced four different switch layouts. No page carries a description except
      Keyboard's "Click a shortcut to change it." About has a `PageHeader` like every other pane.
- [x] **General replaces Appearance.** Theme, link previews (+ the private-network
      qualifier), tag suggestions for hand-filed objects, and **Startup & tray**, moved out of
      Phone sync. The close-to-tray prompt now points at Settings → General.
- [x] **AI models:** plain slot names (Search & linking, Titles & tags, Image captions,
      Similar images, Transcription); "Download recommended (464 MB)"; the "N enrichment jobs
      pending" readout removed (the last queue readout left in Settings after v0.30); the
      missing-llama-server banner gets its own **Download engine** button instead of naming
      `scripts/fetch-llama-server.ps1`, which an installed user does not have; "Rebuild AI
      tags" drops its "worth doing once after upgrading to v0.19.6" line, a working-tree
      version no user ever saw.
- [x] **Phone sync:** device rows read "Android · disconnected Jul 15" (was
      "android · revoked 7/15/2026, 12:00:00 PM", with the UI verb already Disconnect); the
      QR's addresses and code sit in a collapsed **Connection details**, and the firewall line
      shows only while local-network sync is on; the Tailscale walkthrough is two one-line steps
      and no longer nested inside the Port card.
- [x] **Bug: the Tailscale row said "Not detected" on a connected machine** until "Show pairing
      code" was pressed, because it read the address off the pairing response. New Rust command
      `tailscale_addr` (`spawn_blocking`, its own command because the Inbox pill polls
      `server_status` for the life of the app).
- [x] **Backup:** sizes rounded ("398.640625 MB" was `fmtMb` printing a fractional MB);
      snapshot names shown as local dates, not raw UTC stamps; "Snapshots to keep" inside the
      card; the result is a toast.
- [x] **Keyboard:** labels lose their brackets ("Go to Inbox", "New box", "Undo"); reset icons
      appear only on a changed shortcut; Reset all only when something changed.
- [x] **Desktop consistency:** Timeline and Insights titles match Settings' (20px semibold,
      were 18px regular); Trash's title is semibold.
- [x] **Bug: list titles cut mid-word with no ellipsis** ("…the foregroun") in Timeline,
      Folders, Notes and Search. `summarize` sliced at 80 characters, so CSS's ellipsis never
      applied. Now `capWithEllipsis` (2 bun tests).
- [x] **Bug: a markdown note's title showed its raw `## `** in Timeline, Folders, Search, Trash
      and the Ctrl+K popup. Five local `titleFor` copies called `summarize(o.content)` without
      `contentFormat`, so markdown was parsed as Tiptap JSON.
- [x] **Bug: the Notes list drew pin and trash on every row.** Its `row-actions` class had no
      rule behind it anywhere; the buttons now reveal on hover, focus or selection.
- [x] **Mobile: the camera and gallery buttons sat below the text field's centre.** Measured
      on the phone: 14px (about 6dp) low, the mic 7px. The row is `items-end` (so controls
      follow the field as it grows) and the boxes were different heights: `h-9` is **31.5dp**
      here, because NativeWind resolves 1rem to 14px, against a 44dp field and a 38dp disc.
      Every composer control now fills a 44dp slot (`COMPOSER_H`).
- [x] **Mobile: every round icon button was 31.5dp**, 16dp under Android's 48dp minimum
      (back, Settings gear, Timeline filter, image viewer, queue row menu, recording controls).
      Sizes are written in px now and `hitSlopFor(size)` pads the hit area to 48dp;
      `sm`/`md` `Button`s get vertical padding the same way.
- [x] **Mobile: the Send button cast a square shadow.** `elevation` on a `rounded-full` view;
      the glow now sits on the drawn disc with a numeric radius.
      **v0.30.10: this didn't fix it; the phone still showed the square.**
- [x] **Mobile Settings:** no footnotes except the one reporting a problem (a build that
      cannot transcribe in the background); models read "Transcription" / "Titles & summaries"
      with "Installed · Whisper · 574 MB" (1834 MB is now 1.8 GB); Delete is a quiet ghost
      button instead of two red pills; the queue is one tappable row; About has **Check for
      updates** and a **Diagnostics** row.
- [x] **Mobile: pipeline timings moved to `app/diagnostics.tsx`** (Settings → About →
      Diagnostics), unchanged apart from the footnote.
- [x] **Mobile queue screen:** no "On this phone" eyebrow (the phrase appeared three times);
      Run now / Retry all failed appear only when there is something to run or retry; the
      empty state said **"Hold the mic"**, but the mic starts on a tap.
- [x] **Mobile consistency:** Search's empty state is no longer framed by a full-height empty
      card; a memo's title wraps to three lines on its own screen instead of being cut to one;
      the note screen's empty header row (a blank title line under "NOTE") is gone.
- [x] **Recheck pass (same day), what the first pass missed:** mobile Settings → **Desktop**
      was never touched: now one row with Disconnect on the right, and shorter sheet and
      can't-reach copy (the pinned phrases kept, `pairing-route.test.ts` green); three more small
      mobile targets (the Stream's queue dot, the Timeline filter chip, `Segmented`); desktop
      Phone sync's switch had no explanation left while off; "Reset" on the model folder became
      "Use default"; the engine Download buttons could be double-clicked before the first
      progress event; the Rust error said "transcription runtime" for a row now called "engine";
      "Download all defaults" survived in `run.md`, `models.md`, `resources/bin/README.md` and
      the release checklist; **`tour.spec.ts` still clicked a "Job queue" pane deleted in
      v0.30**; and `screens:mobile` gained a Diagnostics shot. The impeccable detector's one hit
      (`Kbd`'s `border-b-2`) is the key's drawn bottom edge and stays.
- [x] **Already fixed, not by this phase:** the Notes and Search cards running edge to edge,
      and the memo player crowding "TRANSCRIPT", were both `Surface` dropping its `className`,
      fixed in v0.30.1. The phone audited was on release 0.12.3, which predates it.

**Suite: 957, measured** (**473 cargo** / **190 bun** / **294 jest**, `bun run test` green), up 2
bun on v0.30.3 (`v0_30_4 summarize` ×2, the first proven failing against the bare slice before
the fix). The mobile `className` registry test passed over the new files. None of it can see
whether a control is centred, which is the phone's job.

**Verification** is in `docs/records/user_test.md` and `mobile_test.md` § v0.30.4. Desktop was
checked in the browser mock (every Settings pane in both themes, plus Notes, Timeline,
Folders, Insights and Trash); **nothing on mobile has been seen running**, because the APK
builds only in WSL.

## v0.30.5 — release builds start warm (2026-09-25, repo)

Asked for as *"this takes upwards of 35mins to run the android release setup always, how
can we reduce the time? (git version, local is somehow faster on wsl)"*. The answer was not
the build. **Every release built the APK from nothing, because no cache the Android job set
up could ever be read.** GitHub scopes a cache to the ref that saved it, a tag reads only the
default branch's caches and its own, and `release.yml` runs only on tags while nothing on
`main` built Android. v0.12.1's log: "Gradle User Home cache not found", "Cache not found for
input keys: android-cxx-…", 1077 of 1240 tasks executed, 38m50s. Local WSL is faster because
its clone keeps `~/.gradle` and the CMake output between releases, on 16 cores.

- [x] **One definition of the Android build.** `.github/actions/android-apk/action.yml`, a
      composite action taking `save-caches`. `release.yml`'s `build-mobile` keeps only the
      checkout, keystore, rename, hash and upload around it. One file rather than two copies,
      because a warm-up that drifts from the real build fills a cache the release cannot use.
- [x] **`android-cache.yml` warms it on `main`.** It runs on a push to `main` whose head
      commit starts `Release v` (case-insensitive), or by hand. It runs next to the release
      it belongs to and warms the *next* one. Not on every push, because the repo is private
      and minutes are metered. No keystore: the release build type falls back to debug
      signing, which touches only packaging.
- [x] **Its check can't stall a release.** It lands on the commit a release tags, so it is in
      preflight's `ignore-checks`. Unlisted, every release would wait out a whole Android
      build, and a cancelled warm-up would refuse the tag.
- [x] **ccache for the C++ half** (~14 of the 38 minutes), through
      `CMAKE_C/CXX_COMPILER_LAUNCHER` in the environment. v0.15.2 skipped ccache for want of a
      hook without patching llama.rn and whisper.rn; CMake 3.17+ reads those variables on a
      first configure. It replaces the `.cxx` cache, which never restored.
- [x] **setup-gradle entries are shared across the two jobs.** Its restore looks only at
      entries from the same job id, so `GRADLE_BUILD_ACTION_CACHE_KEY_JOB` is fixed, and both
      jobs are also called `build-mobile`.
- [x] **Tag runs restore and never save.** Every bun cache in `release.yml` is
      `actions/cache/restore`, and the macOS Rust cache gained `save-if: false` (v0.13.1 had
      saved 971 MB that no later tag could read). A re-run of a failed tag loses its own warm
      copy; that is the one reader a tag-scoped save ever had.
- [x] **Not done: an NDK cache.** The log shows NDK 27.1 and 27.0 already on the runner image,
      each "install" finishing in milliseconds.
- [x] **A static test**, `scripts/lib/release-workflow-caches.test.ts` (5 bun): `release.yml`
      saves no cache, the action saves only when asked, and `ignore-checks` equals exactly the
      jobs that can land on a release commit. **Proven non-vacuous, five ways**: dropping the
      warm job from `ignore-checks`, turning the macOS bun cache back into a saving one,
      removing its `save-if: false`, passing `save-caches: "true"` from `release.yml`, and
      dropping the `if:` from the action's ccache save each fail exactly the test for that rule.

### Verification

`actionlint` 1.7.12 is clean on all three workflows, and it does read the composite action's
inputs: a misspelt `save-caches` fails it. `typecheck:scripts` is green. **Bun 195** (190 + 5,
measured); cargo and jest are untouched by this diff and were not re-run.

**None of this has run on GitHub**, and there is no way to run it locally. Three things settle
it, in order:

1. The first release after this merges builds cold, as before, and its `android-cache` run
   saves the caches. Check that run's **"ccache statistics"** step: a large number of calls
   means the environment variables reached CMake; **zero calls means they did not**, and the
   C++ half still compiles from scratch.
2. The second release's `build-mobile` log should show the Gradle home **restored**, a ccache
   **hit rate near 100%**, and most tasks `FROM-CACHE`.
3. Its Gradle step time against 38m50s. The estimate was 12–15 minutes. It is an estimate.

## v0.30.6 — A memo shows its transcript at once, and stops drafting what the desktop titled (2026-09-25, mobile)

Asked for after a memo sat on "Drafting title & tags…" beside a "Tesseract AI" reply that
already carried its title: *"why does the memo show drafting still? the title has come in the
reply and the desktop also has the transcription and title?"*, and then *"shouldn't the body of
the transcription be visible right away?"*

**The cause is a race, and it is by design half of the time.** `applyTranscript` marks the
memo for push the moment Whisper finishes, so the desktop has the transcript within a sync and
titles it in seconds on the GPU; the title comes back on the next pull and the reply bubble
draws it. Meanwhile the phone's own draft of the same title (Qwen3 1.7B, CPU-only, 30–60 s by
this phone's Diagnostics) is still queued or running. The desktop's title wins either way
(v0.12 D5, and `commands/objects.rs`'s push guard refuses a draft over it), so from that moment
the phone's drafting step is wasted work. The live Vault confirmed it for the memo in the
report: desktop title, `ai_enriched_by = 'desktop'`, desktop tags.

- [x] **The transcript shows as soon as Whisper finishes.** The bubble swapped the player and
      the transcript out for a status line for the whole drafting step. The status is now one
      line *under* the memo (`Transcribing…`, `Drafting title & tags…`, a tappable failure or
      missing-model line), and the Stream's 4 s refetch picks the text up.
- [x] **A drafting step the desktop has already titled ends.** `DRAFT_SUPERSEDED`
      (`apps/mobile/src/db/pipelineSql.ts`) keeps such rows out of every queue read, the runner
      clears them (`supersedeDesktopTitledDrafts`) on every pass, and the bubble and the queue
      screen treat them as done. A transcription step is never ended this way: a desktop title
      does not give the phone a transcript.
- [x] **A draft that finishes late no longer replaces the desktop's title on the phone.**
      `applyMoldResult` wrote its draft unconditionally; the desktop refused it, and since
      nothing changed on the desktop the phone never pulled the real title back. It now keeps a
      desktop title and only clears the stage (`APPLY_MOLD_SQL`).
- [x] **The bubble's tags follow whoever titled the memo.** The phone's draft tags live in a
      phone-only column a pull never touches, so a desktop-enriched memo kept showing "test,
      memo" while the Vault said "custom-canvas-notes, voice-memo". A desktop-enriched memo now
      shows the Vault's tags (`SYNCED_TAG_NAMES_COL`); a phone draft keeps its own, with the
      draft dot; a memo nothing has enriched shows none, as before.

**The NULL trap, pinned.** `ai_enriched_by` is NULL on every fresh memo, and
`NOT (… AND ai_enriched_by = 'desktop')` is NULL for those rows, which would have dropped every
new memo from the queue silently. The predicate uses `IS 'desktop'`, and
`scripts/lib/draft-superseded.test.ts` runs all three statements against bun's SQLite: swapping
`IS` back to `=` fails it, and so does removing the title guard from `APPLY_MOLD_SQL`.

**Tests: 15 new** — 10 jest (`lib/memo-bubble.test.ts`, the bubble's decisions, proven failing
against both the old hide-the-transcript rule and a disabled supersede check) and 5 bun
(`draft-superseded.test.ts`). **Suite: 977** (**473 cargo** / **200 bun** / **304 jest**) after merging v0.30.5: bun and
jest measured green on the merged tree, cargo carried because neither phase touches Rust.

**Not checked on a phone.** The reproduction is: record a short memo with the desktop awake and
watch the bubble. `mobile_test.md` § v0.30.6.

## v0.30.7 — A canvas opens readable (2026-09-25, desktop)

*Numbered after v0.30.5 and v0.30.6, which were on other branches when this was built.*

Asked for with two screenshots of the Inbox: in a normal window *"the card titles, container
names etc are not readable"*, and in fullscreen they are. v0.19.8 fits every card and box on
screen when a canvas opens, however small that makes them; a spread-out Vault in a laptop
window came out near half size, with 13 px titles drawn at about 6 px. The user's choices:

- [x] **Settings → General → Canvas: "When a canvas opens" — Readable / Fit all**, with a
      **Readable zoom** list (50–100%). **Readable is the default, at 75%.** Readable still
      fits everything when it can; when that would go below the chosen zoom it stops there,
      **centred on the content** (the user's change: the recommendation was the top-left), and
      the edges run off screen. Fit all is v0.19.8 unchanged. Config: `canvasOpenMode`,
      `canvasReadableZoom` (`vault.rs`, `IMPLEMENTATION_PLAN.md`); an unknown mode is refused,
      the zoom is clamped to 0.2–1.
- [x] **Both the Inbox and every Custom Canvas follow it**, since they share `CanvasSurface`.
      Changing the setting re-frames an open canvas only while its view is still the automatic
      one.
- [x] **A zoom pill, bottom-left, shown only while part of the canvas is off screen** (asked
      for as "only visible in certain cases"; this is the reading of that). It shows the zoom
      and offers **Fit all** (everything on screen, ignoring the floor, and kept through a
      resize) and **100%**. It never animates, like the two status pills bottom-right, and it
      updates through a small store rather than React state, so panning doesn't re-render the
      cards.
- [x] **Found while checking it in the mock:** the pill never appeared. StrictMode runs an
      effect's cleanup on a live mount, and the cleanup cancelled the pending animation frame
      without clearing its handle, so every later update thought one was already queued.
- [x] **Recheck against the ask:** the arrival fit waited for the settings to load, so a
      settings *error* would have left every canvas at the world origin, unfitted. A failed
      load now counts as ready, with no floor (`useCanvasOpenZoom`). `bun run test:visual`
      passes 37/37 on this branch (1 skipped: the tour, `TOUR=1` only). **Open, for the user:**
      box names are 11px uppercase, so at the 75% default they draw at about 8px, the smallest
      text on the canvas, against 10.5px for card titles.

**Measured in the mock, 900×560 window:** plain fit 59%, readable 75% with the pill; Fit all
59% and the pill hides; wheel in and it returns; 100% lands on exactly 100%. At 1600×1000 the
content fits at 100% and nothing changes.

**Tests: 8 new** — 6 bun (`canvasView.test.ts`: the floor, centring at the floor, no change
when everything fits, never past 1:1, `contentInView`, `zoomTo`; switching the floor off fails
3 of them) and 2 cargo (`vault.rs`: an old config opens readable at 75%, the clamp).
**Suite: 985, measured after merging v0.30.5 and v0.30.6** (**475 cargo** / **206 bun** / **304 jest**, `bun run test` green);
965 on the branch alone.

**Verification** is `user_test.md` § v0.30.7. Checked in the browser mock only.

## v0.30.8 — "Are you sure?" looks like the app (2026-09-25, desktop)

Asked for with a screenshot: moving a card to Trash showed Windows' own grey message box
("Tesseract", a yellow triangle, *Move to Trash* / *Cancel*) over the dark Inbox, and the
user wanted it *"stylized as per my application"*. Since v0.30.3, `lib/confirm.ts` has
called `tauri-plugin-dialog`'s `confirm()`, and that is a native Win32 box: system font,
light theme, none of the app's colours.

- [x] **`confirmAction()` draws in the app.** `lib/confirm.ts` now only queues the question;
      `components/ConfirmDialog.tsx`, mounted once (in `main.tsx` since v0.30.9), draws it with the shadcn
      `AlertDialog` that `TrashCanvasDialog` and Folders' delete already use. The call became
      `{ title, description?, okLabel, danger? }`: the native box put question and
      consequence on one line, so now the question is the heading and the consequence the
      line under it. The nine call sites keep their words; only that split and curly quotes
      around names changed.
- [x] **Red only where it can't be undone** (`danger`): Delete forever, Empty Trash, deleting
      a model, Disconnect and Disconnect all. Move to Trash and moving the AI models folder
      keep the primary button.
- [x] **Keyboard:** Escape and Cancel answer no. A recoverable action holds the focus, so
      Enter confirms, as the native box's default button did; a `danger` one leaves the focus
      on Cancel. Global shortcuts were already off under any open Radix modal
      (`use-shortcuts.ts`'s `modalOpen`). The native box got that for free by being
      OS-modal; a spec now checks that a second Delete under the dialog doesn't queue a
      second question.
- [x] **Fails safe:** a question asked while one is open waits its turn; one asked with no
      `ConfirmDialog` mounted answers no and logs an error, rather than hanging or running
      the action. Radix fires its close after the action's click, so an answer is keyed to
      its own question, or that close would answer the next queued one with "no".
- [x] **Found while checking it:** with no description, Radix's default `aria-describedby`
      names an element that doesn't exist. It is dropped in that case; the light-theme spec
      checks it and fails without the fix.
- [x] **The folder pickers stay native** (`open`, from the same plugin). An OS file picker is
      the right thing there.

- [x] **Found in the review: a Custom Canvas trashed a card without asking.** v0.3 D8 says a
      card leaves a canvas only after a question, and the Inbox asks; `CustomCanvas.tsx`'s card
      menu called `doTrash` directly. It now asks the same question. Not inside `doTrash`,
      which also runs after `TrashCanvasDialog` has already asked about a canvas.
- [x] **The mock no longer answers `plugin:dialog|message`, `ask` or `confirm`**, so a call
      that comes back lands in `unhandledCommands` and fails the specs that check it.

**Tests: 6 new bun.** `lib/confirm.test.ts` (4): no dialog mounted answers no; questions are
answered in order; the close Radix fires after the action's click doesn't answer the next
question; the dialog hears every change. Breaking the no-dialog guard or the identity check
turns its test red. The first races a 500 ms timer, because a promise that never settles hangs
`bun test` instead of failing it. `no-window-dialogs.test.ts` (2): `apps/desktop/src` never
imports the plugin's `confirm`/`ask`/`message`, named, renamed or as a namespace, and the
checker's own cases, with `open`/`save` allowed. With the old `confirm.ts` dropped back into
`src/`, the scan reports `lib\zz-old-confirm.ts:1: confirm`. **4 new visual specs**
(`tests/visual/confirm.spec.ts`, 2 new screenshots) that also assert behaviour through the
mock: Escape and Cancel run no `purge_object_now` and Delete forever runs one; Enter moves one
card to Trash; a Custom Canvas card asks first (red on the old code); Cancel from the Notes
list's Radix menu deletes nothing and leaves the page clickable. **Suite: 991** (475 cargo /
**212 bun** / 304 jest); only the bun suite ran on this branch, since nothing Rust or mobile
changed. `test:visual`: 41 passed, 1 skipped (the tour).

**Not done, found in the same review** (each is its own piece of work):

- The Windows **title bar** follows the Windows theme, not the app's: nothing calls
  `getCurrentWindow().setTheme()`. It would also need `core:window:allow-set-theme` in
  `capabilities/default.json`.
- **109 `title=` tooltips** across `apps/desktop/src` are drawn by the WebView in the system
  style; `components/ui/tooltip.tsx` exists and is used nowhere. *Built in v0.30.9.*
- **Excalidraw** calls `window.confirm` (adding shapes from a library link) and `window.alert`
  (a failed library publish). Both are the dialog plugin's native box, and the confirm
  is the always-true async kind v0.30.3 found. The scan in `no-window-dialogs.test.ts` covers
  only our own source.
- `capabilities/default.json` still grants `dialog:default` (message, ask, confirm, open,
  save); the app now needs only `dialog:allow-open`.
- **Mobile:** the update check (`apps/mobile/src/lib/updates.ts`) uses `Alert.alert`, Android's
  native dialog. Every delete on the phone is already in-app.

**Verification** is `user_test.md` § v0.30.8. Checked in the browser mock only; WebView2 has
never drawn it.

## v0.30.9 — Tooltips look like the app (2026-09-25, desktop)

Picked from v0.30.8's "Not done" list. About 80 elements say what they do through `title=`,
and the WebView drew every one as Windows' system tooltip. The user's choices: **one global
layer** rather than a Radix `<Tooltip>` at every site (with the per-site option written into
the ADR as the way back), **mouse only**, and **below the element after 500 ms, the rail to
the right**. [ADR-0047](docs/adr/0047-tooltips-are-drawn-by-one-layer.md).

- [x] **`components/TooltipLayer.tsx` draws every `title`.** While the mouse rests on a titled
      element it lifts the title off, so the system tooltip never gets its turn, and shows
      the app's bubble; the title goes back when the mouse leaves. No call site changed. An
      icon button gets the title as `aria-label` while it is lifted, so it keeps its name.
- [x] **Placement** is `lib/tooltipPosition.ts` (`placeTip`): below and centred, flips above
      near the bottom edge, slides back inside the window at the sides, and the arrow stays
      over the element. `data-tip-side` on an element or any ancestor picks another side;
      the rail's `<nav>` says `right`. It re-places every frame while shown, so it follows a
      canvas that moves under a still mouse.
- [x] **Timing:** 500 ms before the first, none when moving straight to a neighbour (within
      300 ms). A click, a key, a scroll or the window losing focus hides it until the mouse
      moves to something else, as the system tooltip does.
- [x] **Found while checking it: the drawing editor had no tooltips.** `App.tsx` returns early
      for Loading, First run and the drawing editor, so anything mounted inside App doesn't
      exist there. `TooltipLayer` and v0.30.8's `ConfirmDialog` both moved to `main.tsx`,
      beside `<App />`. Excalidraw's toolbar uses `title`, so it now gets the app's tooltip
      too.
- [x] **Checked on purpose:** disabled buttons (the zoom pill's "Zoom to 100%" at 100%) still
      fire pointer events in Chromium, so they get the app's tooltip, not the system one.
      `title=""` still opts an element out of its parent's tooltip.

**Tests: 7 new bun** (`lib/tooltipPosition.test.ts`: below and centred, the flip above, no
room either side, sliding in at the right edge, the rail to the right, flipping left, a bubble
wider than the window). Forcing the preferred side turns both flip tests red. **5 new visual
specs** (`tests/visual/tooltip.spec.ts`, 2 new screenshots): the title is off the element
while the mouse rests on it, with `aria-label` for an icon button and none for a button with
text; nothing before 500 ms; a neighbour opens at once; leaving restores everything; above the
sync pill; a click hides it; the rail opens right and centred; and the drawing editor's
Excalidraw toolbar. Removing the `aria-label` step or the skip delay turns the first spec red;
the drawing-editor spec failed while the layer was mounted inside App. **Suite: 998** (475
cargo / **219 bun** / 304 jest); only the bun suite ran on this branch. `test:visual`: 46
passed, 1 skipped (the tour).

**Verification** is `user_test.md` § v0.30.9. Checked in the browser mock only. Headless
Chromium never draws a system tooltip, so "Windows' box doesn't appear" is checked by its
precondition (no `title` under the mouse), not by looking. That needs the real app.

## v0.30.10 — Send's glow is round on the phone (2026-09-26, mobile)

The user's screenshot of the composer (four lines typed, dark mode) showed a pale square
behind the Send disc, on a build that already had v0.30.4's fix: camera, gallery and Send sat
on one centre line, which only v0.30.4's 44dp slots produce. Zoomed and contrast-stretched,
the glow was a rounded square with a hard square cut out at the disc's 38dp bounds. That is
Android's elevation shadow cast from a **rectangular outline** (Android skips the shadow under
an opaque view, and the skipped area follows the outline). v0.30.4 moved the shadow onto a
view with a numeric radius; that was not the cause.

- [x] **Every glow on a round or pill-shaped view is now a `boxShadow`**, built by the new
      `glow(hex, alpha, blur)` in `lib/color.ts`. RN draws a box shadow itself
      (`OutsetBoxShadowDrawable`, Android 9+) from the border radius the view has when it
      draws, so no outline is involved. On Android it replaces `elevation`, the only one of
      the old five shadow props that drew anything. Changed: the Send disc (20px,
      `glow-primary` at 40%), the recording strip (24px at 30%, none while paused) and the
      sync dot (12px at 90% of its health colour). Blur is twice the old iOS `shadowRadius`.
- [x] **Why the outline stayed a rectangle is not pinned down.** RN 0.85's
      `CompositeBackgroundDrawable.getOutline` does build a round path from `borderRadius`.
      But `BackgroundStyleApplicator.setBorderRadius` edits the drawable in place and never
      calls `invalidateOutline()`, and the Send disc is the Mic disc's native view with new
      props (same component in the same slot, so React reuses it). Either could leave Android
      holding an old rectangle; neither was proven without a phone. `boxShadow` doesn't read
      the outline, so it doesn't matter which.
- [x] `apps/mobile/CLAUDE.md`'s rule "put the shadow on a view with a numeric radius" was
      wrong. It now says a glow is `glow()`, never `elevation`.
- [ ] **Not changed: six other `elevation` uses** — the search field, the Timeline, pairing
      (two), `segmented.tsx`, `surface.tsx` and `tab-plate.tsx`. Same mechanism. Look at
      each on the phone before converting it.

**Tests: 3 new jest** (`lib/color.test.ts`, `v0_30_10 glow`): the string's format, replacing
the alpha a token already carries, and throwing on an `oklch()` colour. Dropping `px` from
`glow` turns two red. **Suite: 1001** (475 cargo / 219 bun / **307 jest**); only jest and
`bun test scripts` (47) ran on this branch. Mobile typecheck clean; lint has 0 errors (its 13
warnings are older, none in these files).

**Verification** is `mobile_test.md` § v0.30.10. **Nothing has run on a phone.** The glow is
also brighter than before: elevation drew the colour at Android's faint shadow alphas, and
`boxShadow` draws it at the alpha given. Tune the numbers on the device.

## v0.30.11 — Backup sees a USB SSD (2026-09-28, desktop)

The user's screenshot: Settings → Backup said "No external drive connected." with a SanDisk
Extreme SSD plugged in over USB. `list_removable_drives` kept only volumes where `sysinfo`'s
`is_removable()` is true, and on Windows that is only `GetDriveTypeW == DRIVE_REMOVABLE`
(sysinfo 0.32.1, `windows/disk.rs:241`): USB sticks and card readers. A USB SSD or hard drive
reports `DRIVE_FIXED`, like an internal disk. So the drive ADR-0009 was written for, "the
external SSD", has never appeared in the picker, and "Back up now" was unreachable for it.

- [x] **A volume also counts when its disk sits on an external bus** (`backup.rs`,
      `on_external_bus`): USB, FireWire, SD or MMC, read with `IOCTL_STORAGE_QUERY_PROPERTY`
      on `\\.\E:`. Opening the volume with no access rights needs no admin. Folder mount
      points and anything that won't answer are skipped. Internal NVMe and SATA drives stay
      out, so the internal `D:` data drive doesn't show.
- [x] The `windows` crate gains the `Win32_Security`, `Win32_Storage_FileSystem`,
      `Win32_System_IO` and `Win32_System_Ioctl` features (same 0.61 copy Tauri already
      builds).
- [ ] **Not changed: a Thunderbolt NVMe enclosure** reports `BusTypeNvme`, the same as an
      internal SSD, so it still won't show. Telling them apart needs the removal policy, not
      the bus.
- [x] **A drive on the Vault's own disk is never a backup target.** A backup there is lost
      with the Vault. The user's choice (2026-09-28): refuse it in Rust, not only in the UI.
      `DriveInfo.holdsVault` (`holds_vault`) is true when the drive has the Vault's letter, or
      another letter on the same physical disk (`IOCTL_STORAGE_GET_DEVICE_NUMBER`), so `E:`
      and `F:` on one USB SSD count as one. The Vault's path is resolved through junctions
      first; a network share is never matched and never touches the network (it cost 10 s
      per call before `letter_holding` checked for a letter first). Settings leaves such a
      drive out of the picker; if it was the only one, the row says "Only the drive holding
      your Vault is connected." `backup_now` refuses it whatever calls it.
- [x] **Snapshot names show as dates.** `chrono_stamp` wrote `yyyy-MM-dd-HHmm` (UTC) while
      Settings' `fmtSnapshot` parsed only `YYYY-MM-DDTHH-MM-SS`, so every row showed its raw
      UTC name. Rust now writes `YYYY-MM-DDTHH-MM-SS` (`stamp_from_ms`), so two backups in
      one minute no longer share a folder. The parser moved to `lib/backup.ts` and reads
      both shapes, because snapshots already on a drive keep their old names. Pruning still
      sorts them right: on the same day `-` sorts before `T`, and every old name is older.
- [x] Found on the way: the drive picker kept a drive selected after it was unplugged. It
      now falls back to the first drive offered.

**Tests: 5 new cargo** (`backup.rs`, `v0_30_11_`): the system drive answers the real bus
IOCTL with a non-external bus; which bus numbers count; the real disk-number IOCTL answers
and a Vault on a drive is held by it, a network share by none; another partition of the
Vault's disk counts; and the snapshot stamp. Changing the bus device path to `\\.\C:\`, the
disk-number IOCTL code, `same_disk`'s `||` to `&&`, or the stamp back to the old shape each
turns its test red. **4 new bun** (`lib/backup.test.ts`); dropping the old-shape fallback
turns two red. **4 new visual specs** (`tests/visual/backup.spec.ts`, no screenshots): dates
in both shapes, the Vault's drive alone, the Vault's drive beside another, and no drive. The
mock gained an old-shape snapshot and `holdsVault`. **Suite: 1010** (**480 cargo** / **223
bun** / 307 jest), all passing. Clippy, typecheck and lint clean (mobile lint's 13 warnings
are older). The 9 `settings.spec.ts` screenshot comparisons fail on this machine against
local reference images from before v0.30 (the Keyboard diff still shows "Appearance" and
"Job queue"); regenerate them with `--update-snapshots`.

**Verification** is `user_test.md` § v0.30.11. A throwaway test on the user's machine
(removed after) printed `E:\` on bus 7 (USB) and `C:\`, `D:\` on bus 17 (NVMe); disk numbers
0, 1 and 2 for `C:`, `D:`, `E:`; `holds_vault` false for the real Vault (`D:\Tesseract
Vault`) against `E:\`, true for a Vault on `E:`; and a stamp of `2026-09-28T05-50-15`.
`list_removable_drives()` returned `E:\` "Extreme SSD". The Vault-drive hint was read off the
browser mock. **Not run in the app:** the picker, "Back up now", the refusal and the
snapshot list on that drive.

## v0.30.12 — The local release finds its installer (2026-09-28, repo)

Cutting 0.14.2 locally: preflight passed (1010/1010), `tauri build` made and signed the
installer, and then `release-desktop.ts` stopped with "Expected Tesseract_0.14.2_x64-setup.exe
in ...\src-tauri\target\release\bundle\nsis". This machine now sets `CARGO_TARGET_DIR`
(`D:\cargo-target`) for the user, so Cargo built there. Both local scripts hardcoded
`src-tauri\target`. The Android half never started.

- [x] **`nsisBundleDir()`** (`scripts/lib/release-utils.ts`) reads `CARGO_TARGET_DIR`, an
      absolute one as is and a relative one from `src-tauri` (where Tauri runs Cargo), and
      falls back to `src-tauri/target`. `release-desktop.ts` uses it; `local-release.ps1`
      spells the same rule in PowerShell. `release.yml` is unchanged: CI sets nothing.

**Tests: 3 new bun** (`scripts/lib/release-utils.test.ts`, `v0_30_12`): no variable, an
absolute one, a relative one. Hardcoding `src-tauri/target` again turns two red. **Suite:
1013** (480 cargo / **226 bun** / 307 jest). `local-release.ps1` parses and keeps its BOM;
it was not run.

## v0.31 — Share to Tesseract (2026-09-28, mobile)

**Built and run on the phone, paired** (a test build over ADB, unpaired first, then paired to
a test desktop; see "On the phone" and "Paired run" below). Plan:
`docs/plans/v0.31-share-to-tesseract.md`; decision:
ADR-0048. Android only; iOS stays parked, but the spool format is what a Share Extension will
write to.

Tesseract appears in Android's share sheet. A native sheet (no React Native) slides up over the
source app with a preview, a comment for links, Save and Cancel. Links, text, images, PDFs,
videos and audio each become an existing Object Type. By default a headless task sends the item
to the desktop in seconds; Settings → "Shared from other apps" switches to "Next open".

- [x] Spike: headless JS on RN 0.85 bridgeless with expo-router's entry. **It works** (on the
      phone, 2026-09-28): with the app killed, Save started React Native with no Activity and
      the JS task began 1.6 s later; with the process alive, 37 ms later. It found one real bug
      (below).
- [x] **Found on the phone and fixed: the task never ended.** JS finished in 32 ms, but the
      service and its `PARTIAL_WAKE_LOCK` stayed for minutes: RN 0.85 Android registers no
      `HeadlessJsTaskSupport` module, so JS's `notifyTaskFinished` reaches nothing, and Android
      froze the process 9 s later, before React Native's 60 s timeout could run. The task now
      calls `finishShareTask()` in a `finally`, which ends the task on the service's own
      context and stops the service (`ShareDrainTaskService.finishFromJs`). A `scripts/lib`
      test pins the call. **Checked on the phone** (rebuilt test APK, 14:40): cold, the task
      finished and the service stopped 2 ms after the JS ended; warm, 19 ms; `dumpsys power`
      showed no `HeadlessJsTaskService` wake lock and no `ShareDrainTaskService` afterwards.
- [x] `modules/share-intent/` with `ShareActivity` and the `SEND` / `SEND_MULTIPLE` filters in
      its own manifest (merged into the app's with no config plugin; checked on Windows)
- [x] The sheet (`ShareActivity.kt`, `ShareItem.kt`): preview rows with photo thumbnails, a
      comment field for links, Save / Cancel / Open in Tesseract, scrim, slide in/out, dark mode,
      Switzer from the app's own font files, padding for the nav bar and the keyboard
- [x] `gen-tokens.ts` writes `res/values{,-night}/tesseract_tokens.xml`; `tokens:check` covers
      them; `androidColor` puts alpha first, as Android reads it
- [x] Spool at `share-inbox/<uuid>/`, bytes copied while the URI grant is live, 200 MB cap
      (refused in the sheet, never spooled)
- [x] `lib/share-classify.ts` and `lib/share-drain.ts`, idempotent on the object id;
      `createCapture` takes `createdAt`, so a share is dated when it was shared
- [x] Pipeline `decode` stage for shared audio (`AudioDecoder.kt`, MediaCodec → 16 kHz mono
      WAV) and `applyDecodedAudio`; every step label asks `needsWhisper`. A WhatsApp-style
      `.opus`, an `.m4a`, an `.mp3` and a 3-minute `.m4a` all decoded and transcribed word
      for word on the phone (paired run).
- [x] Headless drain-and-sync task (`ShareDrainTaskService`, `lib/share-task.ts`, new
      `index.ts` entry); Settings row, default "Right away"; every sync trigger drains first
- [x] `tesseract://share/<id>` route: drains, then the Stream (the plan said the detail route;
      changed, see KNOWN_ISSUES § v0.31)
- [x] The Stream labels a PDF or video capture ("PDF" / "Video" above the file name)
- [x] `mobile_test.md` § v0.31 worked through on the phone (all but one line: a single photo's
      "Copying…" state was never caught on screen)

**On the phone** (2026-09-28, Nothing Phone (3a) Pro, Android 16; test build
`com.v3sper.tesseract.test`, unpaired, driven over ADB with the phone otherwise idle):

- Tesseract is offered for `text/plain`, `image/*`, `application/pdf`, `video/*`, `audio/*`,
  `application/ogg` and multi-item images and videos; not for `.zip`, `.docx` or multi-item text
  (`cmd package query-activities`).
- A link shared cold drew its sheet over X in ~180 ms from process start (94 ms to `onCreate`,
  84 ms to the first frame); warm, 30–65 ms. Dark, Switzer, cream Save on the warm button, scrim
  over the app beneath. With the note field focused the sheet sat above the keyboard.
- Save → headless task → `drain: 1 saved`, cold and warm; the sync then stopped at "not
  paired", as it must on an unpaired build.
- A real photo shared from Google Photos (the chooser, not `am start`): file name, 323 KB and a
  thumbnail the right way up; Save drained it with its attachment; focus went straight back to
  Photos.
- "Open in Tesseract" saved without starting the task, opened the app, and the share route
  drained it (`drain: 1 saved`). The app then showed pairing, as unpaired.
- Opening the app right after a background run launched normally (no stuck splash).
- An unreadable URI (`am start` cannot grant MediaStore) showed "Couldn't read this file." in
  red with Save disabled; Cancel closed the sheet.
- **Not checked:** anything that needs pairing or Whisper (reaching the desktop, "Next open",
  the Stream bubbles, a voice note's decode and transcript), multi-item shares, a PDF or video,
  the 200 MB refusal, light mode and Recents.

**Tests: 23 new jest** (`share-classify.test.ts` 19, plus two `decode` cases each in
`pipelineStage.test.ts` and `memo-bubble.test.ts`), **11 new bun** (`android-tokens.test.ts`,
`share-manifest.test.ts`). Breaking the capture date, the path check, the comment order,
`needsWhisper`, `androidColor`'s alpha move, the manifest (a `*/*`) and the task's finish call
each turned tests red. **Suite: 1047** (480 cargo / 237 bun / 330 jest), all passing. Typecheck and lint clean (mobile
lint's 13 warnings are older). The module's Kotlin compiles, and Metro bundles the new entry,
on Windows; the APK itself only builds in WSL.

**Also:** mobile jest now resolves `@babel/runtime` for `packages/shared` code
(`moduleDirectories`), because `share-classify.ts` is the first tested file that imports the
shared package's runtime code rather than its types.

**Paired run** (2026-09-28, later the same day): the same test app paired to a TesseractTest
desktop (a copy of the real Vault, new identity, port 7415), Whisper and Qwen3 on the phone.
Everything in `mobile_test.md` § v0.31 passed, most of it through real apps (Chrome's Share,
the system Files app's multi-select), after four fixes, each re-checked on a rebuilt APK:

- [x] **A Chrome share became a "Photo" of the page's thumbnail.** Chrome sends the URL as
      text plus a `ClipData` thumbnail; `ShareItem.parse` fell back to ClipData whenever there
      was no `EXTRA_STREAM`. ClipData now counts only when there is no text.
- [x] **With the desktop off, the headless task held its wake lock for minutes** (frozen
      mid-sync). The task now waits for its sync at most 6 s (`withDeadline`,
      `SHARE_SYNC_DEADLINE_MS`), then ends; the share syncs next time. Seen after: task end at
      6031 ms, no wake lock.
- [x] **A black strip behind the gesture bar.** `navigationBarColor` alone did nothing; the
      legacy `Theme.Translucent` parent never set `windowDrawsSystemBarBackgrounds`. The theme
      and `ShareActivity` now set it; the sheet colour reaches the bottom edge in both themes.
- [x] **A shared voice note could fail for good as "no longer on this device"** when "Open in
      Tesseract" started the pipeline while the drain was between inserting the capture and
      its attachment. The drain now creates the capture unqueued and queues it last
      (`QUEUE_SHARED_CAPTURE_SQL`). Four notes shared the same way afterwards all queued.

Also seen: 890 ms from Save (app killed) to the desktop; three photos, a PDF, a video, the
200 MB refusal, light mode, Recents, Next open (dated at share time), Open in Tesseract, and a
launch mid-task all as specified. A 3-minute memo takes about 8–9 minutes to transcribe on
this phone and kept going with the app swiped away. **Tests added: 8** (`deadline.test.ts` 4,
`share-manifest.test.ts` +1, `scripts/lib/share-drain-queue.test.ts` 3), each proven red.
**Suite: 1055** (480 cargo / 241 bun / 334 jest), all passing; typecheck and lint clean.
The same run worked through most of the older desktop and phone checklists; results are
dated run logs at the end of `user_test.md` and `mobile_test.md`, and the bugs found are in
`KNOWN_ISSUES.md` § "2026-09-28 test run: older phases".

## v0.31.1 — Fixes from the 2026-09-28 test run (2026-09-29, desktop + mobile)

**Built; checked live on both apps.** The bugs the v0.31 paired run found in older
phases (`KNOWN_ISSUES.md` § "2026-09-28 test run: older phases"), fixed. No plan file: each is a
fix to an existing phase, recorded there and here. Desktop fixes were checked on a rebuilt
TesseractTest desktop over its debug port (`user_test.md` § v0.31.1), the phone fixes on a
test APK over ADB (`mobile_test.md` § v0.31.1: 6 of 7 lines; a fresh pairing needs a camera).

Rust core:

- [x] **A title can be cleared.** `ObjectPatch.title` is a double option (`models.rs`), so
      `null` clears it and a missing field leaves it; the phone's `PATCH` body too. Checked
      through the real IPC call.
- [x] **Jobs on a trashed Object don't count.** `LIVE_JOB_SQL` (`jobs/mod.rs`) keeps them out
      of the pending and failed counts, the queue summary and the failed list, and "Retry
      failed" skips them.
- [x] **A manual "Fetch preview" that worked closes the failed automatic job**
      (`jobs::settle_jobs`).
- [x] **YouTube previews.** The page is read up to `</head>`, capped at 2 MB (`MAX_HTML`); the
      title sat at byte 708,858. Checked: a youtu.be link got its real title.
- [x] **Search history holds one row per query**, case-insensitive, newest first; the list
      also collapses older repeats.
- [x] **"*phone rings*" is not speech.** `ai::transcribe::is_speech` fails a memo whose
      transcript is only `*…*`, `[…]` or `(…)` with "no speech found"; mirrored on the phone.
- [x] **One pending "Tag from Collection" card per Collection**: the card for the current set
      replaces the older pending ones. Checked: 3, 3 and 2 cards became 1 each after a scan.
- [x] **"Phone sync off" reaches a connected phone.** `server::stop_guard` answers every request
      on a stopped server's kept-alive connection with 503 + `Connection: close`
      (`SERVER_GENERATION`). Tested with a real socket and keep-alive client; not re-checked
      with the phone.
- [x] **A wikilink's name is part of the note's search text** (`jobs::collect_text`). Checked:
      the probe note now reads "…links to Hypercube - Wikipedia and done.".
- [x] **"Retry failed" survives a job that failed twice** (`jobs::retry_failed`): the older
      failed duplicates are dropped before the move back to `pending`. Before, the move broke
      the pending-unique index and rolled back, so nothing was retried and each launch added
      a failed row (76 for 16 jobs). Found on 2026-09-29; the next launch collapsed them.
- [x] **Quitting stops the model servers** (`lib.rs::shutdown_model_servers` on
      `RunEvent::Exit`). Nothing handled that event, and `process::exit` skips
      `kill_on_drop`, so a loaded model outlived "Quit Tesseract" until the next launch's
      sweep. Found and checked with the real tray menu on 2026-09-29.
- [x] **Unaimed arrivals fill a row** (`commands::canvas::arrival_spot`): the lowest row of
      cards, left to right, when it sits clear below every box; `GRID_COLS` wide, then a new
      row under it. Before, each one-at-a-time arrival landed a row lower (a column). Checked:
      three Ctrl+N notes from the Notes screen landed side by side.

Desktop UI:

- [x] `titleFor` is one function (`lib/objectTitle.ts`) instead of six copies; a Bookmark shows
      `title ?? aiTitle ?? URL`, an untitled memo is "Voice memo" everywhere, and the Inspector
      header falls back to it instead of "Untitled". A test fails on a second copy.
- [x] Search: arriving with a query doesn't open Recent searches over the results; ✕ returns to
      "Search the Vault"; a late reply can't land after ✕ or a newer search.
- [x] The Bookmark dialog puts `https://` in front of a bare domain and refuses what can't be a
      web page (`bookmarkUrl` in `packages/shared/src/link-capture.ts`, inline error in
      `TextPromptDialog`'s new `validate`).
- [x] An error boundary (`components/ErrorBoundary.tsx`) around the screen area, keyed by the
      route so the rail still works, and one around the whole app. Checked by forcing it.
- [x] Undoing a box move puts the frame back (`CanvasSurface`'s new `setBoxBounds`).
- [x] The titlebar follows the app's theme: `setTheme` with the *resolved* theme on every
      change, re-sent on the window's next focus (a theme set while the window is hidden
      doesn't repaint the bar). Needs `core:window:allow-set-theme`.
- [x] The rail marks the open screen with `aria-current="page"`.
- [x] A pairing code on screen goes away when the device limit is reached.
- [x] **The Inbox opens on content, not on the gap** (`lib/canvasView.ts`): when the readable
      floor stops the fit short, it centres on the window-sized part of the content that shows
      the most of it. Checked: 23 cards and 3 boxes in view on the test Vault, where it used to
      open on empty canvas.
- [x] **A theme switch is instant.** Buttons (`transition-all`) faded between the two themes'
      colours for 150 ms while text flipped at once, and a screenshot caught them looking
      disabled; the run's "grey buttons on AI models" note was that, not a steady state.
      `lib/theme.ts` sets `.theme-switching` (no transitions) for the frame the theme flips.
      Checked: 40 ms after Dark or System, the buttons already have their final colours.
- [x] **No greyed-out Apply beside an untouched setting.** Maximum devices, Port, Snapshots to
      keep and the import tag keys showed a disabled Apply at half opacity, and their saved
      value only as grey placeholder text, so each row looked switched off. The field now
      holds the saved value and `ApplyButton` (`components/settings-ui.tsx`) stays hidden,
      keeping its space, until `draftChanged` (`lib/settingsDraft.ts`) sees a new value.
- [x] **Folders → Tags lists a tag's members again.** `list_tag_members` joined `object_tags`,
      whose own `source` column made the bare `COLS` ambiguous, so every tag read "Nothing
      here." Now an `EXISTS` (`list_tag_members_core`). Checked: #hackerhut lists its 15.
- [x] **＋ Box lands clear of other boxes and cards** (`freeBoxSpot` in `lib/spawn.ts`); it used
      to go to the view centre, inside App Ideas' frame, and a card dropped in it was filed
      into App Ideas. Checked: a new box overlapped none of 13 boxes and 135 cards.
- [x] **`[[` searches titles with spaces** (`allowSpaces` on the wikilink Suggestion). Checked:
      "[[Wiki t" lists "Wiki target renamed 0929".
- [x] **A nested canvas's toolbar stays clickable**: when the breadcrumb would reach the centred
      toolbar, the toolbar drops a row. Checked at 1100 px, two levels deep.
- [x] The drawing editor's back button says "Back" (it returns to wherever it was opened from).
- [x] **Sync reaches new phone memos.** The tag pass capped its candidates at 40 with no order,
      so the same first 40 rows (mostly Objects the model declines to tag) filled every Sync
      and new memos stayed `mobile_draft` with their draft tags. Now drafts first, then newest
      (`TAG_CANDIDATE_ORDER_LIMIT`). Checked: one Sync flipped 8 test-phone memos to `desktop`.
- [x] **Ctrl+K opens a canvas note on its canvas**, centred and flashed, with the breadcrumb
      (`canvas_host_object`, the canvas route's `focusId`). Checked: "carb load" → Marathon.
- [x] **Retyping a wikilink's link keeps one link**: the retyped edge becomes hand-set and a chip
      adds an edge only where none exists. Checked: Related to → Part of, edit, still one.
- [x] **"Rebuild AI tags" stays "Rebuilding…"** after leaving Settings (`lib/retagRun.ts`).
- [x] A Folders list that fails to load says so, with Try again (was "Nothing here.").
- [x] **Little-used tags fold away.** Tags on 3 Objects or fewer sit under a "Less used ›"
      header below the rest, like t3code's "Recents" (`lib/tagGroups.ts`); open or shut is
      remembered. Not while searching. Checked: 54 tags → 18 plus "Less used 36", opens to
      all 54, stays open across a reload.
- [x] **An untitled Object has one name on both apps** (`UNTITLED_LABEL` in
      `packages/shared/src/untitled.ts`): "New note", "Voice memo", "PDF", "Image"… The phone
      said "(note)", its raw type in brackets; the desktop said "image"/"pdf" for most types.
      Also the Inspector's relationship rows and wikilink chips, which said "Untitled".

Mobile (checked on the test phone, 2026-09-29):

- [x] **Folder membership lost on a first sync is re-pulled.** On the test phone every folder
      held only what the desktop had touched since the pairing (the desktop's watermarks
      matched the phone's counts exactly): a pulled row whose Collection wasn't on the phone
      yet was stored Unfiled and never sent again. `upsertFromServer` now reports a dropped
      Collection or tag link, the pull remembers that page's start (`tesseract.repullFrom`,
      `lib/pull-cursor.ts`) and starts there next time. `MIGRATION_11` clears the cursor once so
      affected phones re-pull the Vault. No schema or API change.
- [x] Theme "System" is `Appearance.setColorScheme('unspecified')`; the one-shot flag that
      swallowed the next dark-mode change is gone.
- [x] A failed model download says the connection dropped (`ai/downloadError.ts`) instead of
      Expo's native rejection text.
- [x] Diagnostics' "<think> LEAKED" fires only for a think block with something in it
      (`leakedThinking`).
- [x] The phone's transcription step fails an annotation-only transcript (`ai/speech.ts`).

Mobile, from the 2026-09-29 phone run (in code and unit-tested; not yet on a phone):

- [x] **Every queue step has a deadline** (`stepDeadlineMs`/`withDeadline`, `ai/pipelineStage.ts`):
      drafting 20 min, Whisper 10 min + 4× the audio (an hour if unknown), capped at 100 min.
      A step that hits it fails with a reason and ends the drain, which stops the service. The
      test phone held the "Transcribing" notification and wake lock 80+ min over a Whisper
      promise that never settled; the cause of the lost promise is not proven.
- [x] **"Waiting to upload" counts a photo or memo once** (`db/pendingSql.ts`): two notes and a
      photo read "3 items · 2 notes · 1 file" on the sheet, and the desktop's popover sums to 3.
- [x] Recorder errors are toasts (`lib/toast.ts`); the mic message no longer sits in the composer.
- [x] The sync dot takes its own tap: the dots' facing slop is 3 dp each (`SLOP_TOWARD_QUEUE`).
- [x] Offline, a sync run walks the transports once, not once per item (`lib/reachability.ts`).
- [x] A retrying row keeps its reason and names its attempt (`lib/queue-row-state.ts`).
- [x] A memo recorded mid-drain relabels the notification's "N more queued".
- [x] The Timeline pages past 100 (`nextTimelineCursor`, `useInfiniteQuery`).
- [x] A new pairing syncs at once (`justPaired`), so a re-pair doesn't show the old "Sync failed".
- [x] audio-studio's recording service is stopped after a recording that had no notification
      (`stopRecordingService` in `modules/pipeline-service`).
- [x] A memo bubble's player loads its file on the first Play, not on mount (24 prepared players
      were alive in one process on the test phone).
- [x] Android's Back closes an open sheet instead of leaving the screen or the app (`Sheet`).
- [x] The Timeline's date filter resets on leaving the tab (the tab screen stays mounted).
- [x] **A desktop title is no longer replaced by the phone's draft** (desktop, `apply_title_summary`):
      a voice memo the desktop titles before the phone drafts is marked `'desktop'` and its
      `synced_at` bumped, so the upsert keeps it and the phone pulls it and stops drafting.

Desktop, second round (checked on the test desktop, 2026-09-29):

- [x] **"Download recommended" counts the engines and Stop ends the batch** (`lib/modelDownloads.ts`):
      "Download recommended (up to 1.2 GB)"; "Stop all" and a row's own Stop both stopped the
      batch before the model started; a stopped download no longer counts as running.
- [x] **Search needs a query that means something** (`NULL_QUERY_MARGIN`): the vector half is kept
      only when its best result is 0.065 nearer the query than an empty query is (first set at 0.08, which lost loose paraphrases like "Funding to study abroad"; lowered the same day). Swept on the
      test Vault and a copy of the real one; gibberish now gets "No matches", real queries as before.
- [x] **Bookmarks are embedded by their name, not their URL** (`embed_input_for`): the page title in
      `ai_title` counts when the user hasn't renamed it. That was why Sync boxed "Goal Setting and
      Discipline" with "Power Rangers"; `DBSCAN_EPS` re-checked on the real Vault and kept at 0.70.
- [x] **Launch at login observed, short of a reboot:** the registered `--minimized` command shows no
      window, the server answers, a second launch shows the first, a Task Manager disable reads
      off, and switching off removes the Run value.
- [x] Three latent "two copies must agree" risks guarded by tests: the pull's watermark index (by
      query plan), the spawn spiral's constants (TS vs Rust), the Insights digest's value.
- [x] **A bookmark that is only its URL gets no AI tags** (`TAG_CANDIDATE_FROM_WHERE`; checked on the
      rebuilt test desktop, `user_test.md` § v0.31.1): no name of
      the user's, no page title from the preview and no comment means it is not a tag candidate,
      so the model is never asked to tag a bare URL (an empty 404 page got five tags). The tag
      model now also reads a bookmark's comment (`TAG_CANDIDATE_BODY`).

Docs: `apps/desktop/CLAUDE.md` (the fit's centring, the pills rule: the sync pill's glyph pulses
by design), `apps/desktop/src-tauri/CLAUDE.md` (`arrival_spot`), `IMPLEMENTATION_PLAN.md`
(the re-pull and `MIGRATION_11`), `user_test.md` (§ v0.8.5's purge step needs the daily job
cleared; § v0.30.8's Delete-key step doesn't apply).

**Left open, on purpose:** Sync's `DBSCAN_EPS` and search's distance ceiling need a re-tune on
real data (v0.19.6 / v0.24.3); the ~55 s floor per transcription; AI output quality on thin
input.

**Tests: 83 new** (32 cargo, 27 bun, 24 jest), each proven red by breaking the code it covers.
**Suite: 1138** (512 cargo / 268 bun / 358 jest), all passing; typecheck, lint and clippy clean.

## v0.31.2 — The phone's Whisper encodes only what a short memo needs (2026-09-29, mobile)

**Built; not yet on a phone.** Whisper encodes a full 30-second window however short the
memo, so a 3-second memo cost the phone ~55 s of CPU, about as much as a 30-second one.
whisper.cpp's `audio_ctx` shrinks the window, but no whisper.rn release passes it to Whisper.
The problem, the measurements and the rule: `docs/research/voice-transcription/WHISPER_WINDOW_RESEARCH.md`. No plan
file: a bounded fix, decided with the user in the session and recorded here.

- [x] **whisper.rn 0.6.0 → 0.7.4**, pinned exactly (the patch is per version). Same
      `initWhisper` / `transcribe` / `release`, same Android build (compiled from source), still
      `wsp_`-prefixed ggml beside llama.rn. It also fixes whisper.rn#333: 0.6.0 pointed
      `params.language` at a string that no longer existed by the time the task ran, so
      `language: 'en'` was read from freed memory.
- [x] **`patches/whisper.rn@0.7.4.patch`** (root `package.json` `patchedDependencies`, the only
      place bun reads it): Whisper's `createTranscribeConfig` reads `audioCtx`, plus the
      option type. `.gitattributes` keeps `patches/*.patch` LF.
- [x] **The window follows the memo's length** (`ai/whisperWindow.ts`): the WAV header gives the
      length exactly (`wavDurationSeconds`: the `data` chunk over the `fmt ` byte rate); up to
      9 s uses 512 (10.24 s of window), up to 14 s uses 768 (15.36 s), anything longer or
      unreadable the full window. Fixed sizes, because "length × 50 + padding" repeated or
      garbled sentences in testing.
- [x] **A segment that repeats the one before it is dropped** (`dropRepeatedSegments`), the one
      failure shape a short window showed; the transcript is rebuilt only when one was dropped.
- [x] Settings → Pipeline timings names the window and any dropped repeats ("10s window ·
      1 repeat dropped"), so before/after records can be told apart.
- [x] **Checked on the phone** (`mobile_test.md` § v0.31.2, 2026-09-30): short memos transcribe word for
      word in about a quarter of the time; long memos unchanged. *5 s memo: 14.9 s of compute
      on the 10 s window against 46.3 s on the full one; 11 s memo kept its last words on the
      15 s window. One box fails: the 10 s window can loop on a short clip and the repeat
      filter only drops neighbours (KNOWN_ISSUES § "2026-09-30 phone run").*
- [x] **Long memos: the last, partly empty window on its own — measured, not built.** On the
      user's real memos it saved 1.5% net and made 2 of 5 slower (a head cut mid-speech took two
      windows; words garbled at the cut; a 0.3 s tail invented "thank you").
- [x] **The repeat guard also drops the whole transcript said again** as one extra segment,
      the shape the one real-memo repeat had.
- [ ] **Proposed, not built: cut long memos at real pauses into pieces of ≤ 29.5 s.** Whisper
      advances only 15–24 s per 30 s window on real speech (a 90 s memo costs 6 windows);
      pause-aligned pieces were ~1.5× faster on 4 of 5 real memos. See the research note.

**Tests: 17 new** (15 jest, 2 bun: `scripts/lib/whisper-patch.test.ts` keeps the patch registered
for the pinned version), each proven red by breaking the rule it covers.
**Suite: 1155** (512 cargo / 270 bun / 373 jest), all passing. The phone app's typecheck needs
whisper.rn 0.7.4 installed (the build script runs it); against 0.6.0 it fails on `audioCtx`.

## v0.31.3 — A bookmark is tagged from what its page said (2026-09-30, desktop)

**Built; unit-tested, live check next.** Plan: `docs/plans/v0.31.3-bookmark-page-details.md`
(approved by the user 2026-09-29). v0.31.1's "URL-only bookmarks get no AI tags" floor stays; this
fixes the three weaknesses the user's "is this the best way?" exposed: tagging depended on whether
the preview had finished when Sync was pressed, a comment was read by the tag model but not
embedded, and a page title is thin evidence.

- [x] **A bookmark waits for its preview.** While link previews are on, a bookmark whose
      `fetch_link_preview` job is pending or running is not a tag candidate
      (`TAG_CANDIDATE_FROM_WHERE`, a third bound flag). With previews off it is judged on what it has.
- [x] **The page's description is kept** (`og:description` → `twitter:description` →
      `<meta name="description">`, capped at 600 chars) in `object_ext_bookmark.page_description`
      (migration 0019). A refresh that finds none keeps it, like the thumbnail.
- [x] **Embedded, searchable and tagged with the description and comment.** `embed_input_for`
      appends both when present (byte-identical input otherwise, so no mass re-embed at launch);
      saving or clearing a comment re-embeds; `TAG_CANDIDATE_BODY` adds the description, then the
      comment.
- [x] **An error page is a failed preview, not a name** (`error_page_title`: a leading 4xx/5xx or
      a first segment like "Page Not Found", "Access denied", "Just a moment…"); the job fails
      naming the title.
- [x] **The row rule:** a row lives while a comment or a description does; "has a comment" is
      `comment IS NOT NULL`; the batched reader skips description-only rows, so the canvas and the
      phone's pull are unchanged. `object_ext_bookmark` is now in `IMPLEMENTATION_PLAN.md`'s schema
      (it never was).
- [x] **Checked on the test desktop** (`user_test.md` § v0.31.3, 2026-09-30): descriptions stored
      and searchable, the error page failed naming its title, a comment re-embedded a dead link and
      made it a candidate. Not reproducible live: a preview still pending when the tag pass runs
      (unit-tested). The tags the model then picked were mostly unrelated (1 of 5 fit on the talk
      page): v0.31.4's problem, not this phase's.

Out, noted in the plan: back-filling descriptions for bookmarks saved before this (it re-sends
every saved URL; ask first), showing the description on the card, sending it to the phone.

**Tests: 7 new** (cargo), each proven red by breaking the rule it covers.
**Suite: 1162** (519 cargo / 270 bun / 373 jest), all passing.

## v0.31.7 — Three small search fixes (2026-09-30, desktop + mobile)

**Built; desktop checked live, phone not yet.** Plan: `docs/plans/v0.31.7-search-small-fixes.md`
(approved by the user 2026-09-30; built before v0.31.4–v0.31.6, whose numbers stay reserved for
their plans).

- [x] **A word matches as a prefix in the desktop's keyword half** (`sanitize_fts_query`): `"meet"*`,
      for words whose last run of letters/digits is 3+ long (so `c++` isn't `c*`). Also changes
      Ctrl+K. Checked: "meet" → the 2 notes the phone's keyword mode finds (was 0).
- [x] **A sentence matches whole tags only** (`tag_search_sentence`): with two or more words, a
      tag matches when every word of the tag starts with a query word; stopwords and one-letter
      words don't count. One word stays a prefix search (`app` → `app ideas`). Checked: "mobile app
      tags and folders" → 5 results, no study PDFs (was 19, PDFs at ranks 3–8). Differs from the
      plan's "stopwords + 3-letter minimum": that alone left `app` → `app ideas`, which is what put
      the PDFs there.
- [x] **The phone says "No matches" only after the search for the current text finished**
      (`searchEmptyState`); while pending, Semantic shows the desktop spinner and Keyword nothing.
- [x] **Checked on the phone** (`mobile_test.md` § v0.31.7, 2026-09-30): no "No matches"
      frame before results in either mode (screen recording at 10 fps), a real miss still says
      so, Semantic "meet" = Keyword "meet".

Gibberish still finds nothing and "funding to study abroad" still finds the DAAD note (checked).

**Tests: 6 new** (2 cargo, 4 jest), each proven red by breaking the rule it covers.
**Suite: 1168** (521 cargo / 270 bun / 377 jest), all passing.

## v0.31.8 — An offline sync fails fast, once (2026-09-30, mobile)

**Built; jest-tested; phone not yet.** Plan: `docs/plans/v0.31.8-offline-sync-fails-fast.md`
(routes A, B, D and E chosen by the user 2026-09-30, after the phone run found v0.31.1's offline
fix still took ~150 s and listed four failures).

- [x] **A. Every request has a limit** (`requestTimeoutMs`): 10 s by default, 30 s for an Object
      page and the tombstone list, none for file transfers and the command channel. A timeout
      reads "no answer from the desktop within 10 s".
- [x] **B. The cached address is checked at the start of each run** (`checkCachedRoute`, 3 s
      `/health`), so a run never starts by waiting on an address that died.
- [x] **D. "Desktop unreachable" ends the run** (`DesktopUnreachableError`): one line in Last
      error; unpushed rows go out on the next run; no failure report sent to a desktop that
      isn't there.
- [x] **E. The desktop coming back starts a sync** (`onDesktopReachableAgain`): usually within
      the command channel's 15 s reconnect, instead of up to 60 s.
- [x] **Checked on the phone** (`mobile_test.md` § v0.31.8, 2026-09-30 evening): offline fails in
      ~12 s with one error (was ~150 s and four); ~10 s with the desktop quit; back online it
      syncs by itself in 16–19 s; a 51 s memo and shared clips still upload. Not run: a large
      video and a first full pull.

**Tests: 5 new** (jest), each proven red by breaking the helper it covers.
**Suite: 1173** (521 cargo / 270 bun / 382 jest), all passing (cargo not re-run: no Rust
change).
## v0.31.9 — One memo player for the whole app (2026-09-30, mobile)

**Built; jest-tested; phone not yet.** Plan: `docs/plans/v0.31.9-one-memo-player.md` (design
chosen by the user 2026-09-30 after the phone run found 32 idle ExoPlayers and 33 media sessions
on a Stream where nothing had played).

- [x] **One player for every memo control** (`components/ui/memo-player.ts`): created on the first
      touch of Play, never released; bubbles and the memo screen read its state per memo id.
- [x] **Warm-up on finger-down**: `onPressIn` loads the memo when nothing is playing, so most of
      the start happens before the finger lifts.
- [x] **Going back to a paused memo resumes it**; at most 3 paused memos keep their place
      (`KEPT_POSITIONS_MAX`), a finished one replays from the start.
- [x] **Replay from the end awaits the seek** before playing; **a recording pauses playback**.
- [x] **Checked on the phone** (`mobile_test.md` § v0.31.9, 2026-09-30 evening): 0 players and 0
      media sessions before any Play (34 and 33 before), 1 after; resume and the cap of three;
      one memo at a time, playing on through scrolling and into the memo screen; Play faster
      (~115–130 ms against ~165 ms); scrolling no jankier (0.86% against 1.19% janky frames).

**Tests: 6 new** (jest), each proven red by breaking the rule it covers.
**Suite: 1179** (521 cargo / 270 bun / 388 jest), all passing (cargo not re-run: no Rust change).
## v0.31.10 — The desktop finalises a short memo's transcript (2026-09-30, desktop + mobile)

**Built; tested; not yet on a phone.** Plan:
`docs/plans/v0.31.10-desktop-finalises-short-transcripts.md`; decision:
[ADR-0049](docs/adr/0049-the-phone-drafts-the-desktop-finalises.md) (amends ADR-0043). Chosen by
the user 2026-09-30 after the phone run and a 70-clip measurement found the 10 s window bad on 7
of 57 short clips and the full window on none, with no phone-only fix that kept the speed.

- [x] **`transcript_by`** on both apps (desktop migration 0020, phone migration 12) and on the
      push and pull: `'mobile_draft'`, `'desktop'`, `'user'` (reserved), or NULL.
- [x] **The phone marks a short-window transcript as a draft** (`isDraftWindow`), recorded memos
      and shared voice notes alike, and shows a small "Draft" label in the Stream and on the
      memo screen until the desktop's arrives.
- [x] **The any-earlier repeat filter**: `dropRepeatedSegments` also drops a 2+ word segment
      that repeats any earlier one (the 2026-09-30 "Short chair test." echo).
- [x] **The desktop transcribes a draft memo once its audio arrives** (`queue_desktop_transcript`,
      from the push and from `PUT /attachments`), writes `transcript_by = 'desktop'`
      (`write_desktop_transcript`: `modified_at` past the phone's clock when the words changed,
      `synced_at` when they didn't; never over `'user'`).
- [x] **A later draft push never brings the draft back** (the upsert's `KEEP_TRANSCRIPT` guard,
      outside the LWW `WHERE`), and the phone stores the desktop's kept row from the push reply.
- [x] **Title, tags and embedding wait for the desktop's transcript**, and run from the draft if
      the desktop can't transcribe (no audio slot, the engine not starting, a failure):
      `finish_transcribe_job`.
- [x] **Diagnostics records how many words the desktop changed** ("desktop transcript · 3 words
      changed" / "· unchanged").
- [x] **Checked on the phone and the test desktop** (`mobile_test.md` / `user_test.md` §
      v0.31.10, 2026-09-30 evening): a draft at +11 s with its label, the desktop's transcript
      and title by +57 s, "desktop transcript · 2 words changed" in Diagnostics; the echo clip's
      draft is clean; a 51 s memo is not a draft; desktop off then on. "The draft never comes
      back" was checked with a scripted phone only.

**Tests: 33 new** (9 cargo, 24 jest), each proven red by breaking the code it covers.
**Suite: 1212** (530 cargo / 270 bun / 412 jest), all passing.
## v0.31.11 — Who transcribes a phone memo is a setting (2026-09-30, desktop + mobile)

**Built; tested; the desktop's setting seen in the browser mock; not yet on a phone or in the
app.** Plan: `docs/plans/v0.31.11-transcription-mode.md`; decision:
[ADR-0050](docs/adr/0050-who-transcribes-a-phone-memo-is-a-setting.md) (three setups asked for by
the user 2026-09-30; amends ADR-0043).

- [x] **`transcriptionMode`** in `config.json` (`both` default, `phone`, `desktop`; unknown reads
      as `both`), on `GET /health`, and settable by the phone: `PUT /settings/transcription-mode`
      (204 / 400), which emits `settings-changed` so an open Settings pane follows.
- [x] **Desktop Settings → AI models → Voice memos**: "Phone memos are transcribed by", a Select
      with a hint that follows the value.
- [x] **Phone Settings → Voice memo models**: "Transcribed by" Phone / Both / Desktop; a change
      made offline applies at once, stays pending and is sent at the next contact, where it wins
      (`reconcile`); otherwise the phone adopts the desktop's value from `/health`.
- [x] **`desktop` mode**: the phone runs no transcribe, decode or title step, marks the memo
      `transcript_by = 'desktop_pending'`, drops the WAV (unless it is the only audio), and the
      bubble reads "Waiting for the desktop to transcribe"; the desktop transcribes it once its
      audio arrives (`queue_desktop_transcript`).
- [x] **`phone` mode**: the phone's transcript is final, short window included (no draft mark, no
      "Draft" label, no desktop job).
- [x] **`both`**: v0.31.10, unchanged.
- [x] **Checked on the phone and the test desktop** (`mobile_test.md` / `user_test.md` §
      v0.31.11, 2026-09-30 evening), including `scripts/api-smoke.ps1`'s four new steps against a
      running desktop: phone → desktop in 0.5 s and into an open Settings pane, desktop → phone in
      36 s; all three modes with recorded and shared memos; a change made offline; a memo keeping
      its own decision.

**Tests: 54 new** (12 cargo, 3 bun, 39 jest), each proven red by breaking the code it covers.
**Suite: 1266** (542 cargo / 273 bun / 451 jest), all passing.
## v0.31.12 — Fixes from the 2026-09-30 evening run (2026-09-30, mobile + desktop)

**Built; tested; not yet on a phone.** Plan: `docs/plans/v0.31.12-evening-run-fixes.md`. The
evening run of v0.31.8–11 found five things; the user asked for the Rename sheet by name.

- [x] **The Rename sheet rises with the keyboard** (`Sheet`'s `keyboardAware`, `adjustPan`;
      Back hides the keyboard first). Only the Rename sheet holds a text field.
- [x] **Diagnostics reports a memo's real length** (`audioSecondsOf`: the WAV's length, not
      Whisper's last timestamp).
- [x] **A shared voice note gets its length in Desktop mode**: the desktop writes the decoded
      length over a NULL `duration_ms` (`fill_missing_duration`, `synced_at`), the pull takes it.
- [x] **The mic-permission toast fits two lines** ("Allow the microphone in Settings → Apps to
      record."), and a test caps fixed toasts at 70 characters.
- [x] **An attachment is sent and fetched from disk, never through memory**
      (`uploadAttachment` / `downloadAttachment`, expo-file-system's `File.upload` and
      `File.downloadFileAsync`). A 150 MB shared video failed every sync with
      `OutOfMemoryError`; files from roughly 90 MB up to the 200 MB share limit could never be
      sent. The desktop's route accepts 210 MiB.
- [x] **An orphaned recording is recovered** (added after the first phone run, from a
      screenshot of the real app: "Recording is already in progress" and a mic that never
      records again): a mic tap or the recorder mounting checks audio-studio's native status;
      an orphan is stopped and saved as a memo if it holds ≥ 1 s, with a toast, then the new
      recording starts (`lib/recorder-recovery.ts`).
- [x] **Checked on the phone** (`mobile_test.md` § v0.31.12, 2026-09-30 22:34–22:58, APK from
      commit 1a589e1): Rename above the keyboard and Back; "7s audio"; a Desktop-mode shared
      note's length; the whole mic toast; the stuck 150 MB video, a 190 MB one, a photo and a
      memo uploaded exactly; a download plays; a cut mid-upload recovers. Not yet: the orphaned
      recording (needs the next APK), a revoked phone with an upload queued (needs a re-pair),
      the other sheets.

**Tests: 36 new** (2 cargo, 34 jest), each proven red by breaking the code it covers.
**Suite: 1302** (544 cargo / 273 bun / 485 jest), all passing.
## v0.31.13 — Attach files from the composer (2026-09-30, mobile)

**Built; checked on a test phone 2026-10-01** (the Kotlin compiled in the WSL build). Plan:
`docs/plans/v0.31.13-attach-files.md` (decided with the user the same evening).

- [x] **The gallery button is "Attach"** (a paperclip): Android's file picker for images, PDFs,
      videos and audio, several at once (`pickFiles`, `FilePick.kt`).
- [x] **A pick is spooled like a share** (`SpoolCopy`, shared with `ShareActivity`) and drained
      at once, so each file becomes the Object a share makes; audio is decoded and transcribed.
- [x] **Skipped files are named in a toast** (over 200 MB, unsupported, failed); cancel does
      nothing.
- [x] **Checked on the phone** (`mobile_test.md` § v0.31.13): all five boxes; the "unsupported"
      refusal can't be reached from DocumentsUI, which greys such files out.

**Tests: 16 new** (jest), each proven red by breaking the code it covers.
**Suite: 1318** (544 cargo / 273 bun / 501 jest), all passing.

## v0.31.14 — An offline sync can't hold the sync slot (2026-10-01, mobile)

**Built; phone check pending** (needs a test APK). Plan: `docs/plans/v0.31.14-sync-cannot-hang.md`
(asked for by the user after the 2026-10-01 run: "find out the issue and fix please (any adjacent
bugs too)"). The 4-minute hang's cause is still unknown; this ends any such run and logs where.

- [x] **A run with no progress for 90 s is abandoned** (outside file transfers): Last error says
      "sync stopped: … (at <step>)", the slot frees, and the abandoned run writes neither the
      cursor nor Last error (`lib/sync-watchdog.ts`, `api/sync.ts`).
- [x] **Disconnect's Sync first waits at most 30 s.**
- [x] **Every sync step, walk and failed request is logged to logcat** (`api/sync-trace.ts`,
      `sync:` lines under `adb logcat -s TesseractShare`).
- [x] **One walk at a time**: requests that arrive during a walk join it (`createSharedWalk`).
- [x] **One `Zeroconf` for the app**, its scan guarded and its listener removed after each scan.
- [x] **mDNS can scan**: `CHANGE_WIFI_MULTICAST_STATE` in the manifest and `app.config.ts`.
- [ ] **Checked on the phone** (`mobile_test.md` § v0.31.14).

**Tests: 10 new** (7 jest, 3 bun), each proven red by breaking the code it covers.
**Suite: 1328** (544 cargo / 276 bun / 508 jest), all passing.

## v0.31.15 — Disconnect warns about work in progress; another Vault asks first (2026-10-01, both apps)

**Built; phone and desktop checks pending.** Plan: `docs/plans/v0.31.15-disconnect-warns-and-vault-switch.md`;
ADR-0051. Asked for by the user the same day; decided in two AskUserQuestions.

- [x] **The phone's Disconnect warns** while a sync, a transcription or a file download runs, and
      its button reads "Disconnect anyway" (`lib/disconnect-guard.ts`).
- [x] **The desktop's Disconnect warns** when the phone's last report says it is syncing (under
      2 minutes old) or has items waiting (`lib/disconnect-warning.ts`); Wait / Disconnect anyway.
- [x] **The phone records its notes' Vault** (`sync_meta` `tesseract.dataVaultId`) and adopts it
      on the next sync if it never had one.
- [x] **Pairing with another Vault asks first**, before the code is claimed: bring the unsent
      captures, or start fresh, or cancel (`lib/vault-switch.ts`, `db/vaultSwitchSql.ts`).
- [x] **Badges read 99+ past 99** (the user saw "508" on Insights): `formatBadgeCount` in
      `packages/shared`, on the desktop's rail badge (the exact count is its tooltip) and the
      phone's queue dot.
- [x] **The Vault question's buttons sit side by side, centred** (the user's ask).
- [x] **A download no longer blocks every Expo call** (a `signal` moves its copy off the shared
      native thread; the likely cause of the 4-minute hang) and downloads run two at a time.
- [x] **Checked on the phone** (`mobile_test.md` § v0.31.15) and the desktop (`user_test.md`
      § v0.31.15), 2026-10-01/02: every box (Cancel re-asks at once while the QR is in view);
      the download fix was checked on a fast link only.

**Tests: 27 new** (9 jest, 18 bun) plus 3 Playwright specs, each proven red.
**Suite: 1355** (544 cargo / 294 bun / 517 jest), all passing.

## v0.31.16 — A note opened from somewhere has a Back (2026-10-02, desktop)

**Built; checked in the browser mock, test desktop pending a rebuild.** Plan:
`docs/plans/v0.31.16-back-from-a-note.md`. The v0.17 Back-nav box failed on the test desktop on
2026-09-29 and 2026-10-02; the user asked for the fix.

- [x] **Notes has a Back when something opened it** (a canvas, Folders, Search, the Timeline):
      it pops the navigation stack. From the rail it has none.
- [ ] **Checked on the test desktop** (`user_test.md` § v0.31.16).

**Tests: 2 Playwright specs** (`tests/visual/back.spec.ts`), the first proven red.
**Suite: 1355** (544 cargo / 294 bun / 517 jest), unchanged.

## v0.31.17 — Fixes from the 2026-10-02 check run (2026-10-03, both apps)

**Built; phone and test desktop checks pending.** Plan:
`docs/plans/v0.31.17-fixes-from-the-2026-10-02-run.md`. The user asked for every issue the run
found to be fixed; Claude and three subagents.

- [x] **Desktop-written titles reach the phone**: a fetched link title, a photo's caption title
      and a note's title bump `synced_at`.
- [x] **A comment cleared on the phone stays cleared** (an empty `comment` on the push).
- [x] **The note editor's toolbar sits above the keyboard**; the editor text is inset; caret and
      handles follow `primary` (Android theme accent).
- [x] **Selected text is readable** in every text field (`textSelectionColors`).
- [x] **A memo's length is its m4a's** (`mvhd`), not the recorder's WAV count.
- [x] **Timeline, Notes and Browse refresh** after each sync run and on tab focus.
- [x] **Android Back in a Browse folder** returns to the grid.
- [x] **Phone keyword search finds a bookmark's comment** (mobile migration 13).
- [x] **A saved number sits flush right in Settings** (the user's report).
- [ ] **Checked on a test phone** (`mobile_test.md` § v0.31.17) and the test desktop
      (`user_test.md` § v0.31.17).

**Tests: 57 new** (35 jest, 22 bun) plus 1 Playwright spec, each fix's test proven red.
**Suite: 1412** (544 cargo / 316 bun / 552 jest), all passing.

## v0.31.18 — AI tags that fit the Object (2026-10-03, desktop)

**Built; test desktop check pending.** Plan: `docs/plans/v0.31.4-tags-that-fit.md` (written as
v0.31.4, a provisional number). On a copy of the real Vault a third of AI tags were unrelated.
The user chose changes 1–4, a margin of 0.08, at most 3 AI tags, and to run Rebuild AI tags on
the real Vault later by hand.

- [x] **A picked tag must fit the Object** clearly better than its average tag
      (`gate_existing_picks`, margin 0.08), wherever the model got the name.
- [x] **At most 3 AI tags per Object** (`MAX_AI_TAGS_PER_OBJECT`), under the total of 5; prompt
      and schema say 3.
- [x] **A Collection's hint is the tags people chose**, and none under 3 members.
- [x] **One tag however it's spelled** ("app ideas" finds `app-ideas`).
- [x] **Rebuild AI tags re-tags the whole Vault** (`TagScope::Vault`); it re-tagged only 40
      Objects and a second press stripped those again. Found by the test below.
- [ ] **Checked on the test desktop**: tried 2026-10-03, criterion not met. Unrelated AI tags 38%
      → 17% on 20 real-Vault Objects (target under 10%), 65% of related kept (target 80%); three
      new issues (`KNOWN_ISSUES.md` § "2026-10-03 tag test").
- [ ] Later: tag from what was written (with v0.31.5), a minimum input (only if short notes stay
      noisy), Rebuild AI tags on the real Vault (the user).

**Tests: 5 new** (cargo), each proven red. **Suite after merging PR 33: 1458** (557 cargo / 331
bun / 570 jest).

## v0.31.19 — Five fixes from the v0.31 branch review (2026-10-01, both apps)

**Built; no phone or desktop check yet.** Plan: `docs/plans/v0.31.19-review-fixes.md`. A review of
the branch returned four P1 and two P2 findings plus three smaller ones; five are fixed here, two
are the user's decisions (one is v0.31.20, one is open), and two were argued down in the plan.
No schema or API change.

- [x] **A stale run can't mark an unsent edit as synced**: the clear names the version that was
      pushed (`db/pushSql.ts`, `WHERE id = ? AND modified_at = ?`), so an edit made while the push
      was out keeps its flag and goes out next run.
- [x] **The pull writes its repair point before its cursor** (`commitPullPoint` in
      `lib/pull-cursor.ts`), so a death between the two statements re-pulls a superset instead of
      losing a page's dropped Collection and tag links for good.
- [x] **One lock for every config read-modify-write** (`mutate_config` in `vault.rs`): the
      Settings screen and the phone's `PUT /settings/transcription-mode` can no longer revert each
      other's fields. The patch's application is the testable `apply_settings_patch`.
- [x] **`config.json` and the Vault pointer are written atomically** (temp file, flush, rename):
      a torn config reads as "no vault", which means FirstRun and a new `vaultId`.
- [x] **A route check refreshes the route's facts** (`afterRouteCheck` in `lib/reachability.ts`):
      the desktop's cleartext-fallback switch now reaches the phone mid-session, so D6 can refuse
      a semantic search before the query leaves instead of trusting a flag from session start.
- [x] **A multi-file share is capped** by count and by bytes (`ShareItem.MAX_ITEMS`,
      `MAX_TOTAL_BYTES`, `capBatch`), with the overflow explained in the sheet rather than dropped.
- [x] **The batch cap is enforced in bytes actually read** (`SpoolCopy`'s `budgetLeft`), because
      a provider may declare no size, **and the Attach button is capped the same way** — an
      uncapped `FilePick` was the way round every cap on the sheet.
- [x] **A file's push clear names the path it read** (`CLEAR_ATTACHMENT_PUSH_SQL`), and a Vault
      switch sends `file_path` back to `local_path`: an upload in flight across the switch can no
      longer clear the flag the switch set and leave the file on the old Vault only.
- [ ] **Checked on the phone** (`mobile_test.md` § v0.31.19) and the desktop (`user_test.md`
      § v0.31.19).

**Tests: 22 new** (4 cargo, 11 bun, 7 jest), each proven red by breaking the code it covers.

## v0.31.21 — The desktop streams an attachment upload to disk (2026-10-03, desktop)

**Built; no check yet.** Plan: `docs/plans/v0.31.21-streamed-attachment-upload.md`. Closes the
v0.10 §7 revisit item, which v0.31.13's Attach button made due. API behaviour change recorded in
`IMPLEMENTATION_PLAN.md`; no schema change.

- [x] **`PUT /attachments/:id` streams the body to disk**, into a uniquely named `.part` file
      beside its destination, renamed over it once whole — constant memory, and no truncated file
      that the `attachments` row calls complete.
- [x] **The ~210 MB cap is counted while reading** (`server::MAX_ATTACHMENT_BYTES`), because
      `DefaultBodyLimit` does not see a raw `Body`; past it, 413.
- [x] **A bad id or Content-Type is 400 before a byte is read** (`attachment_dest`, where v0.18's
      traversal check now lives).
- [x] **`put_with_id_core` retired**: `attachment_dest` + `record_attachment`, the two halves the
      route uses in its order.
- [x] **`api-smoke.ps1` covers the route**: a real file up and back, and a traversal id refused.
      It was listed as "not covered here" since v0.10.
- [ ] **Checked on the desktop** (`user_test.md` § v0.31.21).

**Tests: 3 new** (cargo), including one that fails if the cap is counted per chunk instead of
across the body.

## v0.31.22 — The newer transcription-mode change wins (2026-10-03, both apps)

**Built; no check yet.** Plan: `docs/plans/v0.31.22-newest-mode-wins.md`. **Amends ADR-0050**
(dated 2026-10-03), whose conflict rule assumed a pending phone change was the latest thing the
user did. Decided by the user from the branch review; schema and API change in
`IMPLEMENTATION_PLAN.md`, no migration on either app.

- [x] **`config.json` records when the mode was chosen** (`transcriptionModeChangedAt`), stamped
      by whichever side chose it, and `/health` serves it.
- [x] **`PUT /settings/transcription-mode` carries `changedAt` and answers with the value that
      won** (200 `{mode, changedAt}`, was 204), so a phone whose change lost adopts it instead of
      re-sending it on every probe.
- [x] **Newer wins, a tie goes to the phone, and the value already stored is never a write**
      (`vault::mode_change_wins`, `lib/transcription-mode.ts`'s `reconcile` and `afterSend`).
- [x] **Older builds still work**: a phone that sends no `changedAt` gets the arrival time
      stamped for it; a desktop that sends no time reads as 0 and loses to any stamped change.
- [ ] **Checked on the phone** (`mobile_test.md` § v0.31.22) and the desktop (`user_test.md`
      § v0.31.22).

**Tests: 7 new** (1 cargo, 6 jest), each proven red by breaking the comparison it rests on.
**Suite: 1382** (552 cargo / 302 bun / 528 jest), all passing.

## v0.31.20 — A memo's transcription mode is fixed when it is captured (2026-10-03, mobile)

**Built; no phone check yet.** Plan: `docs/plans/v0.31.20-mode-at-capture.md`. The user's decision
from the branch review: make the code match [ADR-0050](docs/adr/0050-who-transcribes-a-phone-memo-is-a-setting.md)
line 31 rather than amend it. Mobile-local schema change (`MIGRATION_14`) recorded in
`IMPLEMENTATION_PLAN.md`; no desktop or API change.

- [x] **`transcription_mode_at_capture`**, written by both capture paths (the recorder and the
      share drain) from the mode in force at the time.
- [x] **The transcribe step decides from the memo, not the setting**: `transcriptByAfterPhone`
      takes `row.modeAtCapture`, so a switch to `phone` while memos wait in the queue no longer
      turns all of them into final phone text the desktop will never correct.
- [x] **A row from before the column reads as `both`** — an unnecessary desktop re-transcribe
      rather than permanently accepting degraded text.
- [x] **Never pushed**: the column stays out of `api/sync.ts`'s allowlist, and a source scan
      (`scripts/lib/mode-at-capture.test.ts`) keeps all of the above honest, because
      `ai/pipeline.ts` has native imports jest cannot load.
- [ ] **Checked on the phone** (`mobile_test.md` § v0.31.20).

**Tests: 9 new** (4 bun, 5 jest), each proven red by breaking the code it covers.
**Suite: 1391** (552 cargo / 306 bun / 533 jest), all passing.

## v0.31.23 — Re-tag what you choose, in the background (2026-10-04, desktop)

**Built; test desktop check pending.** Plan: `docs/plans/v0.31.23-retag-what-you-choose.md`,
decided by the user 2026-10-04. Rebuild AI tags stripped every AI tag, then held Sync's lock for
the whole Vault (about an hour for 1,000 Objects at 3.6 s each) with nothing on screen and no way
to stop. No migration: `suggest_tags` has been a legal job type since migration 0007. New Tauri
commands and the meaning of a `suggest_tags` row are in `IMPLEMENTATION_PLAN.md` § v0.31.23.

- [x] **One background job per Object** (`sync/retag.rs`, `jobs::drain_retags`). A job replaces
      that Object's AI tags in the step that writes the new ones, so stopping part-way, or a model
      error, leaves every Object not yet re-tagged as it was. A failure keeps its reason.
- [x] **Sync stays usable**: the jobs never run under `sync_running`, a Sync waits for the job in
      hand (up to 15 s), and Sync's tag pass skips an Object with a re-tag job waiting.
- [x] **A filling, percentage bar** with Cancel ("Re-tagging · 40%", `components/ui/progress.tsx`,
      shadcn-style on the download bar's tokens), in Settings → AI models → Rebuild AI tags and
      Insights → Background work. Counted from the run's jobs, so it survives a restart. Cancel
      doesn't ask. At the end it shows 100%, goes, and a toast says how many were re-tagged. The
      Inbox pill only counts the jobs.
- [x] **Choosing what**: Rebuild AI tags opens a dialog (Everything, Created in the last N days,
      The last N changed, One Collection) with the count and estimate ("212 Objects · about 13
      min", refined from the last run's timing). Search and Timeline get "Re-tag these" over their
      ticked rows (Timeline gains a checkbox per row) and say how many first; a card's menu gets
      "Re-tag", with no dialog. Folders' per-Collection "Re-tag with AI" is the same job.
- [x] **Never touched**: pinned Objects, Objects in a Collection that takes no tag suggestions,
      tags you added or imported, Collection Tags, opt-outs. They get no job.
- [x] Also: `drain_captions` no longer unloads the generative model when nothing waits to be
      captioned (it reloaded on every drain of a run).
- [x] **Checked on the test desktop** (`user_test.md` § v0.31.23), 2026-10-04: 10 of 10 boxes,
      Cancel only after the two fixes in v0.31.25.

**Tests: 14 new** (10 cargo, 4 bun) plus 7 Playwright specs (`tests/visual/retag.spec.ts`), each
proven red by breaking the code it covers. 5 cargo and 2 bun tests of the removed code went with it
(`strip_ai_tags_core`, the old rebuild flag). **Suite: 1465** (562 cargo / 333 bun / 570 jest), all
passing.

## v0.31.24 — Fixes from the 2026-10-04 desktop run (2026-10-04, both apps)

**Built; test desktop and phone checks pending.** Found by the desktop run of v0.31.16–22
(`KNOWN_ISSUES.md` § "2026-10-04 desktop run"); the user asked for the fixes. No schema change.

- [x] **Back from a note opened inside a Collection returns to that Collection**: the Folders
      route keeps what was open (`FoldersView`), so Back no longer remounts on the root.
- [x] **A stalled upload gives up**: no chunk for `UPLOAD_IDLE_SECS` (60 s) ends it with a 408
      and removes its `.part`; starting phone sync removes `.part` files untouched for 2 min.
- [x] **A connection left over from a restart is told the truth**: "phone sync restarted …"
      with `x-tesseract-restarted: 1` (not "phone sync is off"), and the phone sends such a
      request once more (`lib/restart-retry.ts`).
- [x] The smoke script expects v0.31.22's 200 from the mode PUT.
- [x] **A new or pasted card never lands inside a box** (the user's report): the canvas's spot
      finder (`freeSpot`) now steps out of every Collection box, as the Rust one always did, so
      "+ Note" and Ctrl+V stop filing cards into the box under the view's centre. Checked on the
      test desktop: three pastes, none inside any of 30 boxes.
- [ ] **Checked** on the test desktop and a test APK (`user_test.md` § v0.31.24). Desktop: all six
      boxes pass, 2026-10-04. The phone's resend after a restart refusal: pending.

**Tests: 11 new** (5 cargo, 4 bun, 2 jest) plus 2 Playwright specs, each proven red.
**Suite: 1468** (561 cargo / 335 bun / 572 jest), all passing.

## v0.31.25 — Cancel stops a re-tag run; the Folders rail (2026-10-04, desktop)

**Built and checked on the test desktop.** Found by the test desktop run of v0.31.23
(`KNOWN_ISSUES.md` § "2026-10-04 re-tag run", "2026-10-04 v0.31.24 desktop checks"). No schema or API change; what `cancel_retag`'s
`done` means is now stated in `IMPLEMENTATION_PLAN.md` § v0.31.23.

- [x] **Cancel stops the drain**: it read up to 16 re-tag jobs at a time and ran them all, so
      Objects Cancel had just promised would keep their tags were re-tagged anyway (7 after a
      Cancel at 5 of 40). It now reads the next job from the table before each one
      (`retag::next_retag`).
- [x] **Cancel's toast counts its own run**: `cancel_retag_core` counted the done jobs after
      deleting the waiting ones, so a run with nothing done yet reported the previous run's.
- [x] **The rail's Folders opens the start page** even while a Collection is open there (the user's
      choice, 2026-10-04): the rail and Alt+3 mount Folders afresh (`App.tsx`'s `foldersKey`);
      Back from something opened in a Collection still returns to it.
- [x] **Checked** on the test desktop (`user_test.md` § v0.31.23, Cancel; § v0.31.25).

**Tests: 4 new** (cargo) plus 1 Playwright spec, each proven red by breaking the code it covers.
**Suite: 1479** (570 cargo / 337 bun / 572 jest), all passing.

## v0.31.26 — AI tags: asked once, room for the exact tag, a word isn't proof (2026-10-04, desktop)

**Built; test desktop check pending.** Plan: `docs/plans/v0.31.26-ai-tags-asked-once.md`, decided
by the user 2026-10-04 ("1A, 2C, 3A mixed with 3B"); ADR-0052. Follows the 2026-10-03 tag test
(17% of AI tags unrelated, target under 10%) and the 2026-10-04 re-tag run (a Sync re-tagged 14
Objects the run had just finished). One desktop migration (0021); no API change, the phone is
unaffected. Schema and rules in `IMPLEMENTATION_PLAN.md` § v0.31.26.

- [x] **Asked once per version of the note** (1A): `objects.ai_tags_seen_hash` (migration 0021,
      nullable, no backfill) holds the `embedded_hash` the tag pass last asked the model about,
      written by `apply_tag_picks` whenever the model answered (none picked included), never on
      a model error. Sync's pass skips an Object while the two are equal (`TAG_SKIP_SEEN`, in
      Sync's tail; a phone draft always qualifies); an edit re-embeds it and it is asked again.
      Re-tag jobs ignore the column and write it.
- [x] **A higher bar for existing tags** (2C): `TAG_OBJECT_MARGIN` 0.08 → 0.10 (0.09 since 2026-10-05), and a "new" name
      an embedded tag already has is an existing pick, gated like the rest (`split_new_names`).
- [x] **Room for the exact tag** (2C): `split_tag_budget` keeps one of the three places for a
      new tag, two when fewer than two existing picks passed; the schema's `new.maxItems` 1 → 2
      and the prompt says "at most 1 new tag, or 2 when none of the existing tags fit" (v4).
      The second new tag was reversed on 2026-10-05 (below).
- [x] **A word in the note isn't proof** (3A, 3B): a pick whose name's words (3+ characters) all
      appear as whole words in the note is judged on the note re-embedded without them
      (`word_match`, `word_match_gates`); with fewer than 8 words left, or if that embedding
      fails, it needs the margin + 0.04 instead (`TAG_MASK_MIN_WORDS`,
      `TAG_LITERAL_EXTRA_MARGIN`).
- [x] **A partial word match needs more too** (2026-10-05, the user's "1S" after the real-Vault
      simulation, `KNOWN_ISSUES.md` § "2026-10-05 real-Vault simulation"): a tag sharing some but not
      all of its words with the note needs the margin + 0.04 (`WordMatch::Partial`), unmasked. 1 new
      test, proven red; 2 boundary tests moved with the 0.09 margin.
- [ ] **Checked** on the test desktop (the tag test, plan exit criteria). 2026-10-04: partly.
      Asked-once works (a second Sync 3.5 s, 0 tagged, was 53 s). Real notes 23% → 12%
      unrelated (target under 10%), related kept 10 of 16 plus 7 new; 110 new tag names, 40 junk.
      Two open issues for the user: `KNOWN_ISSUES.md` § "2026-10-04 tag test".
- [x] **Amendment, 2026-10-05: one new tag again** (the user's choice after the tag test, "2C,
      both"; plan § Amendment, ADR-0052's amendment): `MAX_NEW_TAGS` and the schema's
      `new.maxItems` back to 1, the prompt back to v3's "at most 1 new tag". `split_tag_budget`
      still keeps one place for it, whatever the existing picks.
- [x] **Amendment: a new name close to an existing tag reuses it.** The pass embeds the proposed
      name the way tag names are embedded; at `TAG_NEW_REUSE_SIM` (0.85) or more from its nearest
      embedded tag it becomes an existing pick of that tag, word-checked and gated like the rest
      (`nearest_reusable_tag`, `reuse_near_names`). A failed embedding keeps it new. 0.85 was
      measured on the test copy's 281 tags: `tempo-run-fuel-management` → `running-fuel-management`
      0.853 merges, `tesseract-mobile-edit` / `tesseract-browse-view-mobile` 0.844 stays apart;
      replayed, the 2026-10-04 run would have minted 95 names, not 110 (the constant's doc).
- [x] **Amendment re-run** on the test desktop, 2026-10-05, with 1S and 0.09 (`KNOWN_ISSUES.md`
      § "2026-10-05 tag test"): 96 new names (37 junk, 25 of them test codes); real notes 28% → 18%
      unrelated by the second judge, test notes 70% → 24%. Target still not met; see the open issue
      there (a project's sub-tags landing on its other notes).

**Tests: 11 new** (cargo; one replaces v0.15's "new.maxItems is 1"), each proven red by breaking
the code it covers. **Suite: 1489** (580 cargo / 337 bun / 572 jest), all passing.
Amendment: **3 new** cargo tests, and 4 changed (the prompt test now asserts 1 new tag, renamed
`v0_31_26_suggest_tags_allows_one_new_tag_again`; `split_tag_budget`'s cases, `apply_tag_picks`'
place for the new tag and `split_new_names` now expect one new tag), each proven red.
**Suite: 1493** (584 cargo / 337 bun / 572 jest), all passing.

## v0.31.28 — The Mac build reaches the release (2026-10-05, CI)

**Built; checks only on the next tagged release.** Found when release 0.15.0 (and, looking back,
0.14.0) was published with no Mac `.dmg` and no Mac entry in `latest.json`, though the Mac job
succeeded. `docs/ops/releases-master.md` § 0.15.0.

- [x] **publish flattens `dist/` first**: the Mac job uploads files from two folders, so its
      artifact keeps them as `dmg/` and `macos/`, and `files: dist/*` takes files only. A
      "Flatten the artifacts" step now moves every file up before `latest.json` and the upload.
- [x] **The Mac build makes the `app` bundle too** (`tauri.macos.conf.json` targets `app`, `dmg`):
      `createUpdaterArtifacts` builds the updater `.app.tar.gz` + `.sig` from it, and with `dmg`
      alone none was built, so a Mac install could never auto-update.
- [x] 0.15.0's `.dmg` attached by hand (`gh release upload`, checksum matched CI's).
- [ ] **Checked** on the next tagged release: the `.dmg`, the `.app.tar.gz` (+ `.sig`) and
      `latest.json`'s `darwin-aarch64` entry are all on the release page.

**Tests: 2 new** (bun, `scripts/lib/release-mac-assets.test.ts`), each proven red by breaking the
workflow or the config it reads. **Suite: 1495** (584 cargo / 339 bun / 572 jest), all passing.

## v0.31.29 — Fixes from the 2026-10-08 phone run (phone)

**Built; needs a phone build to check.** From the first phone run of release 0.15.0 (a test APK
upgraded over 0.14.2; partial, `mobile_test.md` § "Run log, 2026-10-08").
`KNOWN_ISSUES.md` § "2026-10-08 phone run".

- [x] **The note editor's toolbar follows the theme on every surface.** Only its body was themed;
      tentap paints each button and icon box white by default, so in dark mode the bar was a
      white strip with near-invisible icons. The theme moved to `apps/mobile/src/lib/editor-theme.ts`
      and now sets the buttons, icon boxes and the link bar too. A test walks tentap's own
      default theme, so a colour a later tentap adds fails the suite, not the phone.
- [x] **A note's title opens at its start.** Android scrolled the one-line field to its caret,
      at the end, so a long title showed its last words cut on the left. `setSelection(0, 0)`
      when the note loads and on blur (the `tw` `TextInput` now declares `ref`).
- [x] **The transcription queue logs to logcat** (`pipeline:` lines beside `sync:`): each
      drain's start and end, each pass's choice, waits, skips, and each step's time and outcome.
      Two shared memos sat at "Queued for transcription" for about 2 minutes in the run and
      nothing in the log could say why.
- [ ] **Checked on a phone**: `mobile_test.md` § v0.31.29.

**Tests: 6 new** (bun, `scripts/lib/mobile-editor-theme.test.ts`), proven red by putting back
the body-only theme. **Suite: 1501** (584 cargo / 345 bun / 572 jest), all passing.

## v0.21.5 — AI title, naming and tag calls run two at a time (2026-10-08, desktop)

**Built; run on the test desktop 2026-10-11; merged 2026-10-12.** Plan: `docs/plans/v0.21.5-generative-concurrency.md`
(D1–D10 followed, differences below). No schema, config, API or UI change; the phone is
unaffected. Built after v0.31.28, so it ships in the next release whatever its number.

- [x] **Two slots, twice the context** (D1–D3): `ai::chat::chat_args` (a pure function now) gives
      the generative server `-np 2 -c 8192` from `GENERATIVE_PARALLEL = 2` and `SLOT_CTX = 4096`;
      the captioning server keeps `-c 4096` and no `-np`. Checked against the test desktop's
      llama-server (b10068) `--help`: with `-np` given, the KV cache is per slot (`-c / -np`); with
      none, `-np` is auto with one unified cache. The plan assumed a default of one slot
      (`KNOWN_ISSUES.md` § v0.21.5).
- [x] **One stream for every model call** (D4, D7): `ai::chat::generative_stream` runs
      `GENERATIVE_PARALLEL` calls at once (`buffer_unordered`) and yields each answer as it lands.
- [x] **`drain_title_summary`** (D5, D8, D10): the claim of 4 is unchanged; its calls go through
      the stream under one generative guard, and each answer is marked with its own `Ok`/`Err`.
- [x] **Sync's tag pass** (`suggest_tags_pass_scoped`): every prompt is built first from the
      vocabulary as loaded (D9), the calls run two at a time, and each answer goes through the same
      gating and `apply_tag_picks` as before (the phone draft's replace is already inside
      `apply_tag_picks` since v0.31.23, so step 3's "wrinkle" was gone).
- [x] **Collection naming** (step 4): the sample reads hoisted into one lock; converted. The
      "(2)" collision check now re-reads the names when it writes, so a sibling named in the same
      batch still counts.
- [x] **Different from the plan:** answers are written as they land (database lock per answer,
      never across an await) rather than collected and written in one pass after the batch. Same
      failure isolation (D8), and a drain or Sync cut short loses only the two calls in flight,
      not the tag pass's whole batch of up to 40.
- [ ] **Not parallel: Rebuild AI tags.** Re-tag jobs (v0.31.23) call the tag pass for one Object
      each and `drain_retags` reads the next job fresh before each (v0.31.25, so Cancel stops it).
      Two at a time would need a decision about Cancel; left for the user.
- [ ] **Checked on real hardware** (`user_test.md` § v0.21.5): `/slots` shows two slots of 4096,
      a ≥ 20-candidate tag pass at most 70% of release 0.15.0's time, peak VRAM under 7.0 GB with
      no shared-memory spill, a 12,000-character note still titled, captioning unchanged. The
      throughput floor (criterion 4) can't be read in the app: llama-server's timing output goes
      only to the 8-line error tail.
      **Run 2026-10-11 on the TesseractTest desktop: 5 pass, 1 fail, 1 partial.** The tag pass
      was 1.28× faster (78% of 0.15.0's time, box said 70%); the user accepted that and merged
      on 2026-10-12. Memory partial: the server uses ~0.44 GB more shared memory than 0.15.0
      (`KNOWN_ISSUES.md` § v0.21.5).

**Tests: 3 new** (cargo: the argv arithmetic; the stream's limit and failure isolation; a scan that
each of the three passes calls through the stream and takes no guard per item), each proven red by
breaking the code it covers. **Suite: 1498** (587 cargo / 339 bun / 572 jest), all passing.

## v0.31.30 — A Tag in Browse opens its Objects; tag changes reach the phone (2026-10-11, both apps)

**Built; needs a phone build and a desktop build to check.** From `KNOWN_ISSUES.md` "Tapping a
Tag in Browse still does nothing" (v0.20.8). The phone has had every Object's tag links since
v0.15 Part A2 (the pull writes `object_tags`); only the reads were missing. Building them showed
the links went stale on the phone, because no desktop tag writer moved a pull clock; the user
chose to fix that and repair what was already stale (ADR-0053, migration 0022). No API change,
no phone schema change.

- [x] **A tap on a Tag opens its Objects**, newest edit first, the list the desktop shows for a
      selected Tag (`list_tag_members_core`): live Objects only. Same screen as a Collection's
      (eyebrow "Tag", the shared `ObjectRow`, `openRouteFor`, long-press rename); Android's Back
      and the header's back button return to the Tags list.
- [x] **Each Tag row shows its count** of live Objects, by name, as the desktop's
      `list_tags_with_counts`, with a chevron; the "Filtering by Tag lives on the desktop"
      footnote is gone. Both reads are `apps/mobile/src/db/tagSql.ts`.
- [x] An open Tag's list is read again after a sync and on tab focus (`['tagMembers']` in
      `LOCAL_LIST_QUERY_KEYS`).
- [x] **Tag links the desktop changes reach the phone** (ADR-0053): every function that inserts
      or deletes `object_tags` rows moves `synced_at` for the Objects whose links changed
      (`commands::objects::touch_tag_links` / `touch_tag_members`): Sync's tag pass and the
      re-tag jobs (`insert_ai_tag`, `apply_tag_picks`, and a phone draft's flip to `'desktop'`),
      a tag added or removed by hand, a Collection Tag stamped or removed, a tag deleted or
      merged (a rename into an existing name too), an Object merge, a phone draft's tags and the
      Obsidian import. Before, a pinned or hand-filed Object kept its old tags on the phone for
      good, and Sync-managed ones arrived a Sync run late.
- [x] **Links already stale are repaired once** (migration 0022): every live Object with a tag or
      an opt-out gets a unique watermark above every other and at or above now, so each paired
      phone re-pulls them on its next sync, whatever build it runs. ADR-0028 gets a dated note.
- [x] **Checked on a phone and the test desktop**: `mobile_test.md` and `user_test.md` § v0.31.30.
      2026-10-12, test APK and test desktop from main `a25ba52`: all 18 boxes pass (12 phone, 6
      desktop), migration 0022 included.

**Tests: 10 new**, each proven red by breaking the code it covers. 4 bun
(`scripts/lib/tag-members-sql.test.ts`, the phone's real schema in SQLite), red under five breaks
of `tagSql.ts` (trashed kept, oldest first, trashed counted, an inner join dropping a Tag with no
links, ordered by count); the existing refresh-keys scan went red with `['tagMembers']` removed.
6 cargo: a scan of the crate that fails on a tag-link writer without the bump (red with the bump
taken out of `remove_tag_core`, `upsert_object_core` and `merge_tags`), a table of eleven writer
cases with no-change controls (red without `remove_tag_core`'s or `merge_tags`'s bump), the tag
pass (red without the replace step's or the draft flip's bump), a pushed draft riding the next
pull (red without its bump), and migration 0022 on a crafted Vault and on 5000 tagged Objects (red
with one shared value, without the opt-out clause, and without the clock).
**Suite: 1511** (590 cargo / 349 bun / 572 jest) with v0.31.29's tests; this branch, without
them, ran 590 cargo, 343 bun and 572 jest, all passing.

## v0.31.31 — The memo view's extras: edit, search marks, tap a line (2026-10-11, both apps)

**Built; checked by tests and the desktop browser mock only — not on the test desktop, not on a
phone.** The three extras v0.18 postponed (`docs/plans/v0.18-memo-view.md` § 7). Built in a worktree
(branch `v0.31.31-memo-view-extras`) by a subagent. The first pass (2026-10-09) built the desktop
edit and stopped on the rest with options; the user decided them (2026-10-11): 1a yes, 1b yes,
2a–2c as recommended, 3a–3e and 3g as recommended, 3f changed (older memos do get timings, by a
run the user starts). ADR-0054. **Merge after `v0.31.30-phone-tag-browse`**: that branch's desktop
migration is 0022, this one's is 0023 (`IMPLEMENTATION_PLAN.md` § v0.31.31).

### 1. Edit a memo's transcript (both apps)

- [x] **Desktop: `set_memo_transcript`** — one paragraph per non-empty line, `transcript_by =
      'user'`, `modified_at` newer than any phone push, **never the title**; the same words write
      nothing; pending `transcribe`/`segment_memo` jobs dropped; search text and embedding at once.
      Memo View: Edit / Save / Cancel, an "Edited" mark, Escape cancels, Ctrl+Enter saves.
- [x] **Phone (1a): Edit on `/memo/[id]`** — a text box, Save / Cancel, "Edited" mark;
      `EDIT_TRANSCRIPT_SQL` writes the words, `'user'`, never the title, and queues the push,
      which now carries `transcriptBy: 'user'`.
- [x] **An edit re-makes the AI title and summary (1b)** on either app's edit: the desktop queues
      `title_summary` (never `title`); tags follow the new embedding at the next Sync, as before.
- [x] **Nothing automatic writes over a `'user'` transcript** (ADR-0049) on either device: the
      desktop's transcribe job and push guard (already), the phone's transcribe step
      (`APPLY_TRANSCRIPT_SQL`), and a push answer carrying the user's row is taken back.
- [ ] **Checked** on the test desktop (`user_test.md` § v0.31.31) and a test APK
      (`mobile_test.md` § v0.31.31).

### 2. Highlight the search match (desktop)

- [x] `run_search` returns `keywordMatches`: per result the keyword half found, the words FTS5
      matched (`match_terms`, the prefix rule included). Meaning- or tag-only hits get none.
- [x] Opened from the Search screen, the Memo View marks those words (`markTerms`, accent- and
      case-blind) and scrolls to the first. Opened from anywhere else: no marks.
- [ ] **Checked** on the test desktop.

### 3. Tap a transcript line to jump the audio there (both apps, ADR-0054)

- [x] **Timings stored with the transcript** — `objects.transcript_segments` (JSON
      `[{startMs, endMs, text}]`; desktop migration 0023, phone `MIGRATION_15`), written by
      whichever device made the transcript (desktop: `verbose_json` with timestamps on for the
      request; phone: whisper.rn's kept segments, clamped to the audio), synced beside it under
      the same guard, cleared by an edit.
- [x] **Desktop Memo View:** one line per segment when they are exactly the transcript's words; a
      click plays from its start; the line playing is lit.
- [x] **Phone memo screen:** the same, through the app's one memo player (`playMemoFrom`).
- [x] **Older memos (3f): Settings → AI models → Memo timings → Find timings…** shows how many
      memos, how much audio and about how long; Start queues one `segment_memo` job each (a run
      like a re-tag run: bar and Cancel there and in Insights → Background work, survives a
      restart, never automatic). Each job re-runs Whisper on the stored audio for the timings
      only; the transcript never changes; kept only if ≥ 90% of the words match in order
      (`MIN_SIMILARITY`, pinned by a test), else skipped with the reason. The phone gets them by
      the pull.
- [ ] **Checked** on the test desktop (a run over the test Vault's memos; the 28:30 memo
      transcribed again with timestamps on) and a test APK.

**Known, not decided here:** the desktop now decodes with timestamps on for every transcription
(`no_timestamps=false` per request; the measured `-mc 0` result was with them off) — unmeasured on
the long memo, a box in `user_test.md`. The run's estimate assumes 10× realtime, slower than the
one desktop measurement.

**Tests: 44 new** (18 cargo, 17 bun, 9 jest), counted against v0.31.28's 584 / 339 / 572. Cargo:
the desktop edit 5, push segments / phone edit / re-title 3, `verbose_json` 2, search terms 2, memo
timings 5, migration 0023 1. Bun: shared `transcript.test.ts` 10 (the first pass's desktop edit
tests moved here), `memoTimingsRun` 3, the phone's SQL 4. Jest: segments 5, push 2, `MIGRATION_15`
2 (+1 changed: `pushedTranscriptBy` now sends `'user'`; `MIGRATION_14` is no longer the highest).
Every one proven red by breaking the code it covers, files restored and touched. Playwright: 6
specs in `memo.spec.ts`; Save, lines, search marks and the timings run each proven red; the whole
visual suite passes. **Suite: 1539** (602 cargo / 356 bun / 581 jest), all passing.

## v0.31.32 — The phone's last glows are drawn round (2026-10-09, mobile)

**Built; nothing has run on a phone.** v0.30.10 turned the Send disc, the recording strip and the
sync dot from `elevation` into `boxShadow` and left six other views for later
(`KNOWN_ISSUES.md` § v0.30.10). Same mechanism: Android draws `elevation` from the view's outline,
which stayed a rectangle on the phone, so any of them could show a pale square. This phase
converts the rest and makes the rule a failing test.

- [x] **Search field focus glow** (`(tabs)/search.tsx`): `elevation: 6` plus `shadow*` (radius 12)
      is `glow(glow-primary, 0.28, 24)` while focused, none otherwise.
- [x] **Timeline node** (`(tabs)/timeline.tsx`): `elevation: 6` (radius 8) is
      `glow(tint, 0.55, 16)`.
- [x] **Pairing** (`app/pairing.tsx`): the scan frame's `elevation: 10` (radius 18) is
      `glow(glow-primary, 0.55, 36)`; the waiting disc's `elevation: 10` (radius 20) is
      `glow(glow-primary, 0.5, 40)`.
- [x] **Segmented control indicator** (`ui/segmented.tsx`): `elevation: 4` (offset 2, radius 6,
      `hairline-bottom` at 0.6) is `castShadow(hairline-bottom, 0.6, 12, 2)`.
- [x] **Tab bar indicator** (`ui/tab-plate.tsx`): `elevation: 4` (radius 10, 0.22) is
      `glow(glow-primary, 0.22, 20)`. It was on the v0.30.10 list but not on the task's, and had
      the same `elevation`.
- [x] **Floating `Surface`** (`ui/surface.tsx`, `shadowFor`): `elevation: 12` (offset 6, radius 16)
      is `castShadow(…, 32, 6)`, dark `hairline-bottom` at 0.5, light `glow-primary` at 0.14.
- [x] **`castShadow(hex, factor, blur, offsetY)`** in `lib/color.ts`: a downward `boxShadow` that
      *scales* the token's own alpha. `glow` replaces it, which would turn `hairline-bottom`
      (black at 10% light / 40% dark) into a flat colour and lose the fainter light shadow.
- [x] **`<Surface elevation="…">`** is a variant name, not a style, and stays. Surface's comment no
      longer says "`elevation` is set only on floating".
- [x] **The rule is a test** (`scripts/lib/mobile-no-elevation.test.ts`): no `elevation:` or
      `shadow{Color,Offset,Opacity,Radius}:` style key in `apps/mobile/src` (comments, variant
      props, types and defaults are not matched; `// elevation-ok: <why>` is the escape, unused).
      Lone `shadow*` keys are included because they draw nothing on Android once `elevation` is gone.
- [x] `apps/mobile/CLAUDE.md`'s glow rule now names the test and `castShadow`.
- [ ] **Checked on a phone**, light and dark: `mobile_test.md` § v0.31.32, one box per site. The
      glows are stronger than the faint Android `elevation` they replace (it drew at Android's own
      alphas); expect to tune alphas on the device.

**Tests: 8 new** (5 bun in `scripts/lib/mobile-no-elevation.test.ts`: the detector's cases, and the
scan over `apps/mobile/src`; 3 jest in `lib/color.test.ts`, `v0_31_32 castShadow`). The scan was
proven red by putting `elevation: 4` back in `segmented.tsx` (it names the file and line).
**Suite: 1503** (584 cargo / 344 bun / 575 jest), all passing; the cargo count is from the base
commit, Rust untouched. Mobile and the other typechecks clean; lint 0 errors (13 older warnings).

## v0.31.33 — Desktop transcripts with timestamps off; timings from a second pass (2026-10-12, desktop)

**Built; not run on the test desktop.** Found 2026-10-12 on the test desktop (release blocker):
v0.31.31 made every desktop transcription ask whisper-server for `verbose_json` with
`no_timestamps=false`. On the 28:30 memo the transcript grew from 10,460 to 14,938 characters
of junk quoted fragments, and the Settings timing run then skipped it at 63% of words in common.
The `-mc 0` quality was measured with timestamps off. The user chose fix A: the transcript goes
back to the pre-v0.31.31 request, and timings come from a second pass. ADR-0054 has a dated
amendment (2026-10-12).

- [x] **The transcript request is the pre-v0.31.31 one** (`ai::transcribe::inference_fields(false)`:
      `response_format=json`, `temperature=0.0`, no `no_timestamps`, so the spawn flag `-nt`
      holds; identical to commit 89a5fc6). `Transcriber::transcribe` returns the plain text again.
      `Transcriber::transcribe_timed` (`verbose_json`, timestamps on) is used only by the
      `segment_memo` job.
- [x] **New desktop words leave no timings** (`jobs::write_desktop_transcript`, replacing
      `write_desktop_transcript_timed`): changed words set `transcript_segments` to NULL (a phone
      draft's timings timed other words); the same words keep theirs.
- [x] **One timing job after each successful desktop transcript** (`finish_transcribe_job` →
      `memo_timings::enqueue_after_transcript`): the same `segment_memo` job as the Settings run,
      so the stored words never change, timings are kept only at 90% match, otherwise a skip with
      its reason. Only for a memo a run would cover (`ELIGIBLE_FROM_WHERE`): none for `'user'`, none
      when the memo kept its timings, none after a failed transcription; one waiting per memo
      (`idx_sync_jobs_dedup`).
- [x] **Automatic jobs are no run's** (migration 0024, `sync_jobs.auto`): the Settings bar neither
      shows one as a run nor counts it, Cancel leaves it (it is that memo's only way to its
      timings), and a run started while one waits adopts it so the run counts what its preview
      counted. `current_run_start`, `progress_core` and `cancel_core` filter `auto = 0`; the drain,
      the background loop's short pause and `wait_for_retag_to_yield` go by `jobs_waiting`.
- [x] **The timing phase runs after titles and captions** (phase 1d → 5b, before re-tags), so the
      second Whisper pass never holds a new memo's title back. It costs a reload of the audio slot
      when timing jobs wait. Like re-tags it is skipped by a Sync's drain and stops at the next job
      once a Sync starts.
- [x] Docs: ADR-0054 amendment, `IMPLEMENTATION_PLAN.md` (`sync_jobs.auto`, the
      `transcript_segments` note, a v0.31.33 section), `apps/desktop/src-tauri/CLAUDE.md` (new
      rule), `docs/digest/decisions.md`, `WHATS_LEFT.md` (row, and ADR count fixed to 0054 / next
      0055).
- [ ] **Checked on the test desktop** (`user_test.md` § v0.31.33). 2026-10-12 (late): 6 of 9 pass
      (migration 0024 23 → 24; the 28:30 memo's transcript byte-identical to its pre-v0.31.31
      text), Sync partly, a short memo and Cancel during a run not reached.

**Tests:** 6 new cargo tests, each proven red by breaking the code it covers (files restored and
touched): `v0_31_33_the_transcript_request_has_timestamps_off_as_before_v0_31_31` (request →
`verbose_json`), `v0_31_33_a_desktop_transcript_queues_exactly_one_timing_job` (no enqueue),
`v0_31_33_no_timing_job_for_a_user_transcript` (`'user'` filter dropped),
`v0_31_33_new_desktop_words_leave_no_timings_until_the_job_finds_them` (segments kept on new
words), `v0_31_33_an_auto_job_is_no_runs_and_cancel_leaves_it` (`auto = 0` dropped from the run
start), `v0_31_33_migration_0024_marks_no_existing_job_auto` (default 1). One v0.31.31 test changed:
`v0_31_31_a_push_carries_segments_with_its_transcript` now writes the desktop transcript untimed,
asserts the draft's timings are gone, and adds the job's timings with `memo_timings::apply`.
Suite: 617 Rust (611 + 6), 371 bun, all passing; typecheck and lint (clippy `-D warnings`) clean.
Jest not run (no mobile change).

**Not checked:** anything in the app. Whether the 28:30 memo's transcript is back near 10,460
characters, and what its timing job does (the 63% suggests a skip); that a short memo's lines
become tappable a drain after its words arrive.


## v0.31.34 — A long note title fits in two lines on the phone (2026-10-12, mobile)

**Built; needs a phone build to check.** Reported by the user during the 0.16.0 pre-release
check: a long note title ran off the right edge of the note editor. The user chose the design.

- [x] **The title shows as at most two lines, ending in "…"** (`app/note/[id].tsx`): plain
      text, not a field, until it is tapped. An Android text field can't ellipsize, which is
      why the field exists only while editing.
- [x] **Tap to edit:** the field appears with the keyboard and wraps while you type; Enter
      closes the keyboard (title only; the body keeps Enter for new lines) and a pasted line
      break becomes a space. Leaving the field saves and goes back to two lines.
- [x] **Long press shows the whole title** in a small box under it; tapping the box, or the
      title, hides it.
- [x] v0.31.29's `setSelection(0, 0)` workaround is gone (it failed on the 2026-10-12 phone run: a long title still opened at its end): the title no longer is a one-line
      field when not being edited, so there is nothing to scroll.
- [ ] **Checked on a phone**: `mobile_test.md` § v0.31.34. 2026-10-12 (late): 6 of 7 pass; pasting
      a line break not run (it would overwrite the user's clipboard).

No new tests (native text layout; jest can't render it). Mobile typecheck, lint and `test:ts`
pass.

## v0.31.35 — A timed transcript reads as one paragraph (2026-10-12, both apps)

**Built; desktop checked in the browser mock, phone needs a build.** The user found v0.31.31's
one-block-per-segment transcript "disjointed and cut off at random points in the paragraph".

- [x] **Desktop Memo View:** the timed sentences are inline spans in one paragraph
      (`data-testid="memo-lines"`), each still a button (click or Enter/Space plays from its
      start, `title` "Play from m:ss"), the one playing lit with `bg-accent-subtle`
      (`box-decoration-clone`, so a lit sentence that wraps stays lit on both lines). The six
      `memo.spec.ts` Playwright specs pass unchanged.
- [x] **Phone memo screen:** one `Text` holding a nested `Text` per sentence, each with
      `onPress` (plays from there) and the lit one on `tokens.secondary`.
- [x] **Checked on a phone**: `mobile_test.md` § v0.31.35. 2026-10-12 (late), test APK and test
      desktop from `a25ba52` + the working tree: all 3 phone boxes pass (a desktop-timed and a
      phone-timed memo, light and dark), and the desktop look passes (`user_test.md` § "Run log,
      2026-10-12 (late)").

## v0.31.36 — A double-click in the Tags tab opens images and links (2026-10-15, desktop)

**Built; checked in the browser mock, not on the test desktop.** In Folders → Tags, a
double-click on a note, drawing, Custom Canvas or Voice Memo already opened it; an image or a
bookmark only opened the Inspector. The user asked for the Inbox's behaviour.

- [x] **An image opens in the preview** (`ImageLightbox`, the one the Inbox uses), from the row's
      `thumbnailPath`: the image attachment's absolute path (`attach_thumbnails`). This screen's
      rows carry no `attachmentPath`.
- [x] **A bookmark opens in the default browser** (`openUrl` from `@tauri-apps/plugin-opener`,
      as `Board.tsx`'s `openObject`); a failure is a toast.
- [x] **Everything else is unchanged:** notes, drawings, Custom Canvases and memos open as before;
      a text Object, or an image with no file, still opens the Inspector.
- [ ] **Checked on the test desktop:** `user_test.md` § v0.31.36.

Checked by hand in the browser mock: image → the preview (Escape closes it), bookmark →
`plugin:opener|open_url` called with its URL, note → the editor, memo → the memo page, and Back
returns to the tag. No automated test was added. Suite: 371 bun, all passing; typecheck and
eslint clean (no Rust or mobile change, so cargo and jest were not run).

## v0.31.37 — Re-tag checkboxes only when you choose (2026-10-15, desktop)

**Built; checked in the browser mock, not on the test desktop.** The user asked why Timeline
looked "like a checklist": v0.31.23's "Re-tag N results" put a ticked checkbox on every row,
always. The user chose a selection mode, on both Timeline and Search; Search's Board view keeps
its card ticks, since they choose what File as Collection files.

- [x] **Timeline:** no checkboxes by default; the header has one **Re-tag…** button. It shows a
      ticked checkbox on every row and swaps the header to **Cancel** and **Re-tag N results**.
      While choosing, a click on a row ticks it instead of opening it. Cancel, or a re-tag that
      starts, leaves the mode; entering it again ticks every row.
- [x] **Search, List view:** no checkboxes, and no Re-tag or File as Collection, by default; a
      **Select** button shows the checkboxes, both actions and **Done**. While choosing, a click
      on a row ticks it. Filing, a re-tag that starts, Done and clearing the search leave the
      mode. "N selected" shows only while choosing.
- [x] **Search, Board view:** unchanged (card ticks and both actions always shown).
- [x] **`useRetagObjects` resolves `true` once jobs are queued** and `false` when nothing started
      (cancelled at the confirm, nothing eligible, or an error), so a screen stays in its mode
      when you back out. The card menu's Re-tag ignores the result.
- [ ] **Checked on the test desktop:** `user_test.md` § v0.31.37.

`retag.spec.ts`: the Timeline and Search specs now check no checkboxes until Re-tag…/Select,
and selection mode ending after a run; two new specs (Timeline Cancel starts nothing; Search's
Board view keeps its ticks without Select). The "no checkboxes until asked" checks were proven
red by forcing the checkboxes on. Visual suite 74/74. Suite: 371 bun, all passing; typecheck and
eslint clean (no Rust or mobile change, so cargo and jest were not run).

## v0.31.38 — A local release copies the APK's checksum back (2026-10-15, release scripts)

**Built; in no build yet.** The first build to use it is the next local release. Releasing
0.16.1 locally, `bun run release:android` wrote the APK and `SHA256SUMS-android.txt` into the
WSL checkout, but `local-android.ps1` copied only the APK back to Windows. The log said the
checksum was "recorded in releases/v0.16.1/SHA256SUMS-android.txt" and `release.ts` listed it
as an artifact, yet the Windows `releases\v0.16.1\` had no such file; it was copied by hand.

- [x] **The WSL script copies `SHA256SUMS-android.txt` back** beside the APK, and
      `local-android.ps1` fails if it did not land, as it already did for the APK. Both entry
      points get it: `bun run release --local --android` and `local-release.ps1`.
- [x] **`release --all` is unchanged:** it already recomputed the checksum from the APK after
      `local-release.ps1`; that is now a same-content rewrite, kept, and its comment updated.
- [x] **No `user_test.md` section:** a release-script change, with nothing to check in the app.

`scripts/lib/local-android-checksum.test.ts` reads `local-android.ps1` and checks the WSL block
copies the checksum to `__RELEASE_DIR_WIN__` and the PowerShell side checks it landed; proven
red against the old script (2 fail), green after restoring the fix. Suite: 373 bun, all
passing; typecheck:scripts and eslint clean; cargo and jest not run (no Rust or mobile change).

## v0.32.2 — The phone takes updates only as a signed APK (2026-10-17, mobile and releases)

**Built on `v0.32.2-remove-ota`; release APK and phone checks pending.** OTA JavaScript bundles
had no publisher signature. ADR-0018 now keeps only the signed APK path on the phone.

- [x] **The updater is gone:** `expo-updates` and its unused dependencies are out of the package
      and lockfile, and the app config and committed Android manifest no longer contain OTA
      configuration.
- [x] **Launch and Settings use the APK path only:** there is no silent update check at launch.
      Settings compares the installed version with the latest GitHub release and offers its APK.
      That check can't see releases while the repo is private (`KNOWN_ISSUES.md`, 2026-10-17);
      the user merged with it open, and the fix is the self-hosted release endpoint.
- [x] **Release machinery no longer publishes OTA:** `release.yml` has no `publish-ota` job or
      preflight ignore entry; `bun run bump` changes seven files and leaves the manifest alone.
- [x] **The removal has a rule test:** six checks in `scripts/lib/no-ota-updates.test.ts` guard
      the dependency, imports, native manifest, app config, and publish commands in workflows,
      scripts and `package.json` scripts; each was proven red by restoring the forbidden item in
      a scratch check.
- [ ] **Build and check the release APK:** verify the merged manifest and APK contain no
      `expo.modules.updates` module or asset. Then work `mobile_test.md` § v0.32.2 on a phone:
      the test app over an older test build (pairing and data), and a release-signed APK over a
      release-signed 0.16.1.

Suite: 617 cargo, 379 bun, 584 jest; all passing. Typecheck and lint pass (13 existing mobile
lint warnings). The signed release APK and device behavior are unverified in this branch.

## v0.32.1 — The phone's data stays out of Android backups (2026-10-18, mobile)

**Built on `v0.32.1-no-android-auto-backup`; test APK and phone checks pending.** Android
Auto Backup could copy the phone's private storage, including the unencrypted `tesseract.db`,
memos, attachments and the share spool, to Google Drive, encrypted to the user's Google account
rather than to the paired devices (`docs/ops/security_findings.md` § 4). Plan:
`docs/plans/v0.32.1-no-android-auto-backup.md`.

- [x] **Backup is off:** `android.allowBackup: false` in `app.config.ts` and
      `android:allowBackup="false"` in the committed manifest.
- [x] **Device-to-device transfer is off too (Android 12+):** the manifest points
      `android:dataExtractionRules` at `res/xml/data_extraction_rules.xml`, whose
      `<cloud-backup>` and `<device-transfer>` sections exclude the whole of `root`, `file`,
      `database`, `sharedpref`, `external` and `device_root`, with no `<include>`.
- [x] **A prebuild keeps it:** `plugins/withNoBackup.ts`, registered in `app.config.ts`, writes
      the same rules file and attribute; `expo config --type introspect` shows both on the
      generated manifest without writing any file.
- [x] **The rule has a test:** `scripts/lib/no-android-backup.test.ts` (9 tests) checks the
      config, the committed manifest and every build-type manifest, the rules file's sections and
      domains, the committed file against the plugin's text, the plugin's registration, and the
      plugin's two mods run against a scratch folder. Every assertion was proven red by breaking
      what it guards, then restored and touched.
- [x] **`security_findings.md`** marks the backup item fixed in v0.32.1.
- [ ] **Build a test APK and work `mobile_test.md` § v0.32.1:** the merged manifest's two
      attributes, `ALLOW_BACKUP` gone from `dumpsys package`, `bmgr backupnow` refused, the app
      opening and syncing as before.

Suite: 617 cargo, 388 bun (9 new), 584 jest; all passing. Typecheck and lint pass (the 13
existing mobile lint warnings, none in the new files). No APK was built and nothing ran on a
phone.

## v0.33 — Importing a file doesn't hold the database while it copies (2026-10-19, desktop)

**Merged to main 2026-10-20 (from `v0.33-import-without-db-lock`), ahead of the unmerged
v0.32 iroh branch; test desktop checks pending.** When that branch takes main, its docs conflict
with this section and three other files; keep both sides (the plan's "Merging with v0.32" note
lists them). Dropping or picking a
file onto a canvas ran `import_files_to_vault` on the main thread and held `AppState.db` across
the copy of every file, so a 200 MB import froze the window and every phone request (found
2026-10-17 in the WebView2 hang diagnosis; not that hang's cause). Plan:
`docs/plans/v0.33-import-without-db-lock.md`.

- [x] **The copy runs with no lock:** `stage_imports` copies each accepted file to
      `attachments/<id>.<uuid>.part`, checking the final name with `is_safe_component` first; a
      failed copy removes every `.part` the import wrote and names the file in the error.
- [x] **The rows are one short transaction:** `record_imports` inserts each Object and its
      `attachments` row and renames its `.part` into place before the commit; any failure (insert,
      rename, commit) rolls back and removes every file the import placed. Still all or nothing,
      now for the files too (the old code left earlier files' copies behind).
- [x] **The command is async**, running `import_files_into` on `spawn_blocking`; no guard is
      held across an await. The frontend call is unchanged.
- [x] **From the two independent reviews** (CC_Alt Opus high, then Codex GPT-6-Sol high): the
      Trash's orphan sweep (`trash::sweep_orphans`) skips a `.part` under a day old, since it can
      now run mid-copy; the copy writes a new file instead of `std::fs::copy`, which on Windows
      also copies the source's modified time and read-only bit, so an old or read-only photo's
      `.part` no longer looks abandoned; an import whose Custom Canvas was trashed during the
      copy fails and leaves nothing.
- [x] **Other copies under the lock looked at:** the Obsidian import still copies under it
      (new `WHATS_LEFT.md` row, Build? `?`); paste's small `fs::write`, the backup and the folder
      move are fine as they are (plan § "Other copies under the lock").
- [x] **8 cargo tests (`v0_33_…`)**: bytes identical and no `.part` left; a failed copy and a
      failed insert each leave no Object, row or file; the lock is free while a copy is stalled;
      a `.part` is dated now, even from a read-only source; a trashed canvas gets nothing; the
      orphan sweep keeps a fresh `.part`. Each proven red by breaking what it guards, then restored and touched.
- [ ] **Work `user_test.md` § v0.33 on the test desktop:** a 200 MB import while the test phone
      syncs, the window and the phone staying responsive, nothing left after a failed import.

Suite: 625 cargo (8 new), 388 bun, 584 jest; all passing. Typecheck and lint pass (the 13
existing mobile lint warnings). Nothing was run on the test desktop.

## v0.34 — UI polish overhaul (2026-11-04, desktop; shared colours reach mobile)

_Phase numbers v0.34 and v0.35 were given twice: this section and the next are the UI polish
branches (PR #48 and PR #49); the note editor and version history below are the other v0.34 and
v0.35 (PR #53). Their test names (`v0_34`, `v0_35`) share prefixes, so `cargo test --lib v0_35_`
or `bun test -t v0_35` runs both._

**On branch `t3/ui-polish-overhaul`; checked in a browser against the mocked Tauri bridge, not yet
on the test desktop or a phone.** One type scale, one weight system, one radius scale, one icon
weight, one selected state, and a calmer palette in both themes. No feature changes. Plan:
`docs/plans/v0.34-ui-polish-overhaul.md`.

- [x] **Type and weight:** `text-sm` is 13px through `global.css`'s `@theme`; weights are by role
      and per theme (`--font-weight-medium` 530 in light, 470 in dark), because light text on a
      dark ground reads a step heavier. Uppercase tracked labels are gone.
- [x] **Palette:** softer foreground, clearer surface steps, warm neutrals in place of the brown
      fills, softer shadows and scrim. `DARK.background` and both `primary` values are unchanged,
      so the brand assets are too.
- [x] **Controls:** quieter buttons, one segmented control, one selected state, one icon stroke,
      native radios and checkboxes drawn from the palette, a capsule toolbar in the editor.
- [x] **Screens:** a fitted canvas opens clear of the toolbar; note rows keep their full title
      until hovered; Quick Open cards say what's inside in words; Insights has one card level;
      Search's bulk actions sit with the result count; first run has one column and the real mark.
- [x] **7 new tests (`v0_34`):** `fitView`'s top inset, proven red by removing it;
      `objectTypeLabel` and `objectTypeCount`; `shortDate`. `tests/visual/light.spec.ts` adds five
      light-theme screens.
- [x] **2 new visual checks (`v0_34`), both seen failing first:** an overlapped box keeps its name
      visible; a Search card fits a two-line title and snippet (it was losing half a pixel from each).
- [x] **Three independent code reviews (Codex GPT-6 Sol, high):** no blockers. 7 of 8 minor findings
      fixed. The eighth said the new Search height check can't fail, but it was seen failing.
- [ ] **Work `user_test.md` § v0.34 on the test desktop.**
- [ ] **Work `mobile_test.md` § v0.34 on a test APK:** the shared colours changed.

Suite: 625 cargo, 395 bun (7 new), 584 jest; all passing. Typecheck and lint pass. Nothing was run
on the test desktop or a phone.

## v0.35 — Mobile UI polish (built, stacked on v0.34; invented data on a real phone, real-Vault checks pending)

The same independent review process as v0.34, for the phone, keeping its current feel. It ran the full
nine rounds. No reviewer reached the 9/10 target. On the same screens, the last round's five reviewers
averaged 8.1 for this work and 7.0 for main. Plan and decisions: `docs/plans/v0.35-mobile-ui-polish.md`.

- [x] **Test build with an invented Vault** (`mock/ui-fixture.ts`): acts only inside the test app's own
      storage, seeds only a blank database with no pairing, in one transaction, and every `fetch` fails.
      Only `EXPO_PUBLIC_UI_FIXTURE=1` turns it on, `scripts/lib/mobile-ui-fixture.test.ts` fails if a
      release path sets it, and a normal bundle was checked to hold none of it. Run on the real phone.
- [x] **`screens:mobile --fixture`:** the phone safety gate before every input, and the status bar
      cropped before anything is written to disk. It refuses video, and typed text can't run a command.
      Run on the real phone.
- [x] **`scripts/build-ui-fixture-apk.sh`:** builds queued APKs in WSL, and stops unless the test
      application id applied. Run.
- [x] Capture "before" from main's code and colours.
- [x] One palette assigned by role (ADR-0036's 2026-11-06 amendment), and a red for text, `danger-text`.
- [x] Nine review rounds of fixes: Notes, the note body's font, Stream, Browse's folders, Search, Settings,
      Timeline and Diagnostics. The bloom is now dark only.
- [x] Independent code review. Seven of its eight findings are fixed or answered. One is rejected:
      restoring `wm dismiss-keyguard` would break `paired-test-runs.md`'s rule 3.
- [ ] `docs/records/mobile_test.md` § v0.35, with a real Vault.

Suite: 625 cargo, 407 bun (6 new since round 8), 610 jest (4 new since round 8); all passing. Typecheck
and lint pass (the 13 existing mobile warnings).

## v0.34 — The note editor behaves like Obsidian (2026-11-17, desktop)

**In progress on `t3/markdown-notes-history`.** The user's report of 2026-11-17: heading `#`s
vanish for good, list bullets are invisible, tables are hard to make, right-click inside a note
shows an empty bar, images have no edge and Backspace can delete them. Kept on Tiptap with an
Obsidian-style live preview (the user's choice over CodeMirror). Plan:
`docs/plans/v0.34-obsidian-style-note-editor.md`.

- [x] **Heading and quote markers come back on the active line**; Backspace at a heading's start lowers its level.
- [x] **Visible list markers** by depth; `- `, `1. `, `a. ` start lists; Tab / Shift-Tab indent.
- [x] **Tables:** `| a | b |` + Enter makes one; add/remove rows and columns; Tab between cells.
- [x] **Right-click menu works inside a note**, with table actions inside a table.
- [x] **Images have a visible frame**; Backspace selects an image before deleting it.
- [ ] **Work `user_test.md` § v0.34 on the test desktop.**

Review fixes (Codex GPT-6.1 Terra xhigh review, 2026-11-17): `| a | b |` converts only plain text; Roman-numeral letters no longer start a lettered list; right-click Copy/Cut includes wikilinks as `[[label]]`; upper-case list markers left as a known issue (`KNOWN_ISSUES.md` § v0.34).

Suite: 414 bun (17 new: 13 in `editor/livePreview.test.ts`, 4 in `lib/markdown.test.ts`), plus 11
new Playwright checks in `tests/visual/editor.spec.ts` (typing in the browser mock, light and
dark); cargo and jest not re-run for this phase (no Rust or mobile change). Each new test was
seen red against a broken copy of what it guards, except three markdown tests (lettered and
nested lists) that guard Tiptap's own codec: `lib/markdown.ts` needed no change. Typecheck passes; lint passes for every v0.34
file (the desktop lint run currently stops on the v0.35 sibling's `noteHistory.test.ts`). The
empty right-click bar was `useMenuFit` (`lib/menuPosition.ts`) reusing a fit measured from the
removed previous menu (`maxHeight: 0`). Nothing was run on the test desktop.

## v0.35 — Note version history (2026-11-17, desktop and mobile)

**In progress on `t3/markdown-notes-history`.** Every Note keeps earlier versions: one per 5
minutes of editing plus one when you leave it; how long they are kept is a Settings choice
(ADR-0055). Desktop reads and restores; the phone reads while paired. Plan:
`docs/plans/v0.35-note-version-history.md`.

- [x] **`object_versions` table** (migration 0025) and recording from every Note writer, Sync included.
- [x] **Checkpoint on leaving a Note**; **restore** that can't be overwritten by the editor's last save.
- [x] **Retention setting** `versionHistoryDays` with the daily prune and thinning.
- [x] **Desktop History panel**: list, read-only preview, restore.
- [x] **HTTP routes** `GET /objects/:id/versions` and `/versions/:versionId`.
- [x] **Phone History screen**; offline says why. **Phone restore** (`POST …/versions/:versionId/restore`) and the cleartext-link block like `/search` (the user's decisions, 2026-11-17, ADR-0055 amendment).
- [x] **Pending link-reconcile list** (Amendment 3, 2026-11-18): markdown restores and phone edits of
  markdown Notes queue the Note in Rust; the desktop drains it with the editor's parser on startup,
  every minute, on `note-versions-changed`, on a phone sync report and on Sync.
- [ ] **Work `user_test.md` and `mobile_test.md` § v0.35** on the test desktop and APK.

Desktop suite: 664 cargo (39 `v0_35_`: 36 in `commands/versions.rs`, 2 in `vault.rs`, 1 in
`trash.rs`), 429 bun (24 `v0_35`: 19 in `lib/noteHistory.test.ts`, 5 in `lib/noteSave.test.ts`),
14 Playwright checks in `tests/visual/history.spec.ts` (panel, read-only preview, empty state,
restore through the in-app confirm, the Settings row in light and dark; plus three against the real
editor: locking an untouched editor saves nothing, a failed final save keeps the draft while the
note can't be switched, a slow save restores the same note; and a phone restore refreshing an open
panel through `note-versions-changed`; a New note landing during a restore or its confirm dialog;
the desktop reconciling a phone-restored markdown note's wikilinks; an autosave reconciling against the
body it saved), all 25 history and editor specs
passing; jest 646 (the mobile half's). Two independent reviews (`tmp/v0.35-review.md`,
`tmp/v0.35-recheck.md`) found 2 + 2 P1 and 4 + 1 desktop P2 defects, all fixed the same session:
the editor is locked (without an update event) and saved before a restore takes it, a restore is
bound to its Note and nothing can switch the note until the editor is back, every Note content write
and its version share one savepoint, the remounted editor reads the Object the restore returned, an
open History panel refreshes after saves and polls for phone versions, a checkpoint keeps the
phone's label (`objects.content_source`, migration 0025), and a restore reconciles the Note's
wikilink edges (Tiptap in Rust; markdown with the editor's own parser). Each new test was seen red
against a broken copy of what it guards (41 Rust breaks, 28 TypeScript/Playwright breaks over six
rounds). Desktop side of the 2026-11-17 amendment: `POST /objects/:id/versions/:versionId/restore`
(LWW 409, 410 in the Trash, the phone recorded as the restored body's writer) and all three history
routes refused with `lan-fallback-is-cleartext` while `allowLanFallback` is on, covered by a
real-request test of the whole phone path. The auth test sends real requests (no token, wrong scheme, unknown and revoked tokens);
the `api-smoke.ps1` step has still not run against a live desktop. Typecheck and lint pass. Nothing
was run on the test desktop.

## v0.36 — The desktop hears phone edits (2026-11-18, desktop)

**Built on `t3/markdown-notes-history` (2026-11-18), not yet checked on the test desktop.** Found
in the v0.35 device run: with the desktop window in front, a phone edit never reached the Notes
screen (no event; the Notes list never polls; an open note loads once), and the next desktop
keystroke saved older text over it. Predates v0.35. The user chose the full fix on 2026-11-18.
Plan: `docs/plans/v0.36-desktop-hears-phone-edits.md`.

- [x] **Rust emits `objects-changed`** (changed ids) after every phone write; nothing on a no-op.
  One helper, `server::announce`: the write runs between two fingerprints of each named Object
  under the database guard, and the event goes out after the guard drops, with only the ids that
  changed. Routes: `POST /objects`, `PATCH /objects/:id`, tag add/remove, `PUT /attachments/:id`,
  the version restore, insight approval; `POST /sync/run` sends `ids: []` when Sync changed
  anything.
- [x] **Every desktop screen refreshes** the Object queries holding those ids (`App.tsx` →
  `lib/objectsChanged.ts`), whether or not the window has focus. Not Search's results (held by the
  screen; run the search again).
- [x] **An open note follows the phone:** reloads in place when clean (scroll and cursor kept);
  "Changed on your phone" strip when you have unsaved typing, with autosave held and the phone's
  text checkpointed to History first (`lib/phoneEdits.ts`). Nothing reloads mid-restore. The
  Canvas text card (`InlineNoteCard`) does not share the editor's load path and does not reload
  while open; since review round 1 its save over a phone edit is refused and offered back
  through a "Keep mine" toast.
- [ ] **Work `user_test.md` § v0.36** on the test desktop and test APK.

Review fixes, round 1 (independent Opus review, `tmp/v0.36-review.md`: 2 P1, 4 P2, 5 P3, all
fixed 2026-11-19): the editor's echo rule no longer trusts a body it saw before (a phone restore
back to it was missed) nor compares timestamps across writers (a skewed phone was missed);
`seedObject` cancels refetches in flight instead. **Note saves now name their base**
(`update_object(id, patch, base)`, SHA-256 of the stored body): Rust refuses one written over a
body the phone changed since (`note-changed-elsewhere`), the editor turns that into the strip,
and the Canvas text card into a toast with Keep mine — so the desktop can no longer save older
text over a phone edit, even before the refetch, and a restore's final save can't either. A reload
is not an undo step and is checkpointed; events are coalesced (200 ms) and each list refreshed
once; the phone's insight dismissal refreshes Insights (`insights-changed`); a write that commits
then fails still announces; an embed-only Sync announces nothing; the route scans are CRLF-safe.

Re-check fixes, round 2 (`tmp/v0.36-recheck.md`: 1 P1, 3 P2, 4 P3, all fixed 2026-11-19, with the
user's decisions of that day: ADR-0055 Amendment 4 and the plan's "Decisions added 2026-11-19"):
leaving a note after a refused autosave no longer loses the typing — it becomes a Desktop version
(new Tauri command `record_draft_version`), the note keeps the phone's text, and a failure puts it
on the clipboard; a title or pin change no longer raises the strip; the Canvas card records its
typing in History before its toast and closes at once (one toast); the restore's refusal reads in
plain words; the last CRLF-fragile scan is fixed; the base hash has a plain SHA-256 fallback. New:
a clean reload shows "Updated from your phone" (Show history opens the panel) and the changed text
glows like T3 Code's quoted-text highlight (CSS Custom Highlight API, `var(--primary)`, two pulses
and a fade over 3 s, no pulse with reduced motion, cleared by typing or a click).

Re-check fixes, round 3 (`tmp/v0.36-recheck2.md`: 2 P2, 7 P3, all fixed 2026-11-19, with ADR-0055
Amendments 4 and 5): **leaving the Notes editor with the strip up now keeps the desktop typing** —
one synchronous call (`keep_desktop_typing`) checkpoints the phone's text as a Phone version and
saves the typing over it (Amendment 5a; round 2 kept the phone's text instead); draft versions are
marked (`object_versions.is_draft`, still migration 0025) and skipped by the duplicate check and the
5-minute window, and History labels them "Unsaved typing" (desktop; the phone gets `isDraft` but
doesn't show it). The base hash is synchronous, so a save flushed on unload leaves in the same task
as before v0.36; a cleared strip re-arms the save; a late refused save can't overwrite newer typing
kept on leave; the card's failure path goes to the clipboard with a toast that can't be closed; a
markdown note isn't edited inline; Show history opens the changed note; the glow uses a
`StaticRange` and any doc change (a Toolbar button too) ends it.

Device-run fixes, round 4 (the 2026-11-19 run on the test desktop and phone: 13 pass, 4 fail, 5
not run; `tmp/device-run/report.md` § "v0.36 run"): leaving with the strip up saved the typing but
the reopened note showed the phone's cached text — the caches now take the typing at once and
Rust's row when it answers; typing just before ✕ or tray Quit was lost (the close raced the last
save; the same close code is at `4c55085`, so this predates v0.36) — every close is now held in
Rust (`close.rs`), the editors save (or keep the typing over the phone's change) and the close
finishes on their answer or after 2.5 s; the one "database is locked" came from the tester's
reader process, not a missing timeout (rusqlite already waits 5 s; now explicit and tested). The
four failed rows stay unticked until re-run.

Fix round 5 (2026-11-21: the round-4 close review, a Terra review and a re-check of the current
tree, and ADR-0055 Amendment 6): a save queued behind one in flight can no longer overwrite typing a
leave or close kept; Keep mine reads the stored row before its checkpoint, so a second phone edit
is offered, not overwritten; a failed keep leaves the strip and the unsaved typing (and keeps them
as a draft, then the clipboard); a refused save after leaving keeps the typing even if the row
can't be read; an editor looks again at a phone edit it ignored during a failed restore; Search
results follow phone edits in place. Closing: a ✕ after a slow Quit no longer turns it into a hide
(the stronger mode wins), editors are read-only while a close is held, a double ✕ saves once, a ✕
during startup closes at once, tray Open cancels a pending hide, the updater's restart saves first.
Hiding with the strip up keeps the typing and, when the window is back, offers **Use phone's
version instead** (Amendment 6).

Fix round 6 (2026-11-21, Terra review of round 5): **Use phone's version instead** now restores
through the History panel's editor-aware order (typing saved first or the restore refused, nothing
in flight lands after) and restores exactly the version the hide's keep recorded; its toast also
appears when the window is opened before the keep finishes; close locks are owned by the close
coordinator and always released (hung or failed flush, failed restart); a phone Sync's broad
refresh survives coalescing; Search keeps results it merely failed to re-read.

Fix round 7 (2026-11-21, Terra review of round 6 and the user's decision "one restore engine, two
buttons"): the History panel and the hide toast share one restore engine that locks, saves and takes
away every open editor of the note (Notes editor and Canvas text cards), waits for every save still
in flight, and keeps the note from opening until the restore is done; editor locks have owners, so a
close can't give back an editor a restore holds; a failed restart during a hide releases the editors
when the hide ends; a phone that cleared the note still gets the hide toast; the toast survives
leaving the note before the keep returns; Search applies only the newest refresh, never to a newer
search, and drops a result only on Rust's exact "not found".

Fix round 8 (2026-11-21, Terra review of round 7): a restore can't hang the app — every wait is
bounded; a save still running aborts the restore before it is issued (the typing stays, nothing old
is written over it), and a restore command that doesn't answer is checked against the row, then the
app is released while only that note waits for the answer. The success message's History claim now
comes from `restore_note_version`'s own answer.

Fix round 9 (2026-11-21, Terra review of round 8): what a timed-out restore did is asked of Rust,
never guessed from a re-read. Restores and content writes carry an op id; Rust records whether each
ran (`note_ops.rs`, new commands `note_op_status` and `cancel_note_op`), a cancelled restore can
never run later, and a lost answer is recovered from that record.

Fix round 10 (2026-11-21, in-scope parts of the Terra review of round 9; lost WebView↔Rust messages
and a WebView reload mid-restore are out of scope by the user's decision, plan § Failure model): a
left note's or closed card's save that fails keeps its typing as unsaved typing in History (else the
clipboard), and a restore that sees a save of its note fail is refused; a note whose save outlived
the restore's wait reopens on the saved row. The op registry is now for restores only (saves always
answer): `opId` dropped from saves, `note_op_status` removed; asked-about entries don't expire, and
the registry is capped.

Fix round 11 (2026-11-22, Terra review of round 10 and the user's decision "quitting waits for saves,
with a way out"): a close, quit or updater restart waits for every note and Canvas card save
("Saving your notes before quitting…") and, if one fails or takes over ~10 s, asks Try again / Copy
text and quit / Don't quit; Rust no longer forces an acknowledged close. The editor is read-only while
"Load phone's version" finishes. The op registry's cap never drops a result still being asked for or
a cancel fence.

Fix round 12 (2026-11-22, Terra review of round 11): every save holds its text until it is safe, so
Copy text and quit takes a card save still running and a quit asks while a left note's text couldn't
be kept anywhere; `finish_close` names the mode, so a hide can't carry out a quit; the updater's restart
and a window quit share one wait and one question; ✕-to-quit exits through `app.exit(0)`.

Fix round 13 (2026-11-22, Terra review of round 12 and the user's decision "closes run one at a
time"): Rust runs one close at a time (hide, quit, ✕-to-quit, the updater's restart) and queues the
rest; each starts fresh with its own seq, wait and question once the previous one has ended, and is
moot once the app exits. The round-12 joining, mode upgrades and "strongest finisher" are gone. Every
text that needs rescuing goes to the clipboard in one write, labelled per note, and a clipboard-only
text stays held; a refused Canvas card save rescues the newest typing; Try again no longer freezes
the question. The updater downloads first, queues its restart, and installs only after the saves.

Fix round 14 (2026-11-22, Terra review of round 13): every rescue clipboard write goes through one
coordinator, one at a time, each computing its text when it runs, so a slow clipboard command can't
land over the combined copy; on Windows the update stops the model servers before the installer ends
the process (`prepare_update_install`); a hide decided just before tray Open no longer hides the window
after it was shown.

Fix round 15 (2026-11-22, Terra review of round 14): a Canvas card's failed save is re-armed only when
nothing newer was queued or typed, so it can't come back over a newer save; the card's conflict toast
says where the typing really is and offers Copy typing when History and the clipboard both failed.

Fix round 16 (2026-11-22, full-pass reviews A2, B, C): `update_object`'s base check is a full
compare-and-swap, so two desktop editors of one note can't overwrite each other (a stale Canvas save
no longer erases typing kept on leaving Notes); a card refused after closing keeps its newest queued
text; a held note refuses a second restore and holds are counted; a quit from the tray while the
window is hidden brings the window back when it has to wait or ask.

Fix round 17 (2026-11-22, Terra re-check of round 16): a Notes save refused after leaving the note
keeps the newest queued text (and drops the saves queued behind it), not the refused save's older
text.

Fix round 18 (2026-11-22, Terra re-check of round 17): a close keep that waited past a hide's budget
rechecks ownership after the wait and writes nothing if the note was left (and kept) or the editor
is gone; the whole keep is a tracked write.

Fix round 19 (2026-11-22, Terra re-check of round 18): the Notes editor's "typing kept" flag became
revision coverage, so typing after a keep that is still running is kept again when leaving or
quitting (after that keep, which is chained), reported to quit, and rescued if every keep fails.

Fix round 20 (2026-11-22, Terra re-check of round 19): `keep_desktop_typing` is conditional — it
names the bodies it may replace and is refused otherwise (the typing becomes a draft); a note whose
left editor or closed card still has writes in flight stays closed until they settle; only the
newest write's answer seeds the caches.

Fix round 21 (2026-11-22, Terra re-check of round 20): the keep after a refused save authorises only
bodies the editor showed (an unseen phone edit stays; the typing goes to History), blank drafts are
recorded, write holds wait for every write, and cache seeding is guarded on more paths. The phone's
timestamp-ordered writes stay for v0.37.

Fix round 22 (2026-11-22, Terra re-check of round 21): a card's Keep mine replaces only the body it
offered (a newer one makes it ask again); partial answers no longer create cache entries; a failed
newer write no longer blocks an older success from seeding. Suite after round 22: 715 cargo, 519 bun,
690 jest, 137/137 Playwright (110 in phone-edits).

Suite (round 21): 715 cargo, 517 bun (87 `v0_36`, incl. `lib/writeHold.test.ts`), 690 jest, and 109 Playwright
checks in `tests/visual/phone-edits.spec.ts` (136/136 with the editor and history specs, after round 21).

Round 20: 715 cargo (47 `v0_36_`, 9 in `commands/versions.rs`), 516 bun (86 `v0_36`, 3 in
`lib/noteHistory.test.ts`), 690 jest, and 106 Playwright checks in `tests/visual/phone-edits.spec.ts`
(133/133 with the editor and history specs, after round 20). Per-file detail below is as of round 19.

Before round 20: 714 cargo (46 `v0_36_`: 10 in `server/announce.rs`, 5 in `commands/objects.rs`, 8 in
`commands/versions.rs`, 13 in `close.rs`, 8 in `note_ops.rs`, 1 in `db/mod.rs`, 1 in `lib.rs`), 515 bun
(85 `v0_36`: 19 in `lib/phoneEdits.test.ts`, 5 in `lib/phoneGlow.test.ts`, 6 in
`lib/objectsChanged.test.ts`, 7 in `lib/closeFlush.test.ts`, 4 in `lib/noteSave.test.ts`, 2 in
`lib/noteHistory.test.ts`, 2 in `lib/editorLock.test.ts`, 13 in `lib/noteRestore.test.ts`, 24 in
`lib/quitFlow.test.ts`, 3 in `lib/updater.test.ts`), 690 jest (no mobile change), and 104 Playwright
checks in `tests/visual/phone-edits.spec.ts` (131/131 with the editor and history specs, after round
19).

Before round 16: 711 cargo (43 `v0_36_`: 10 in `server/announce.rs`, 3 in `commands/objects.rs`, 8 in
`commands/versions.rs`, 12 in `close.rs`, 8 in `note_ops.rs`, 1 in `db/mod.rs`, 1 in `lib.rs`), 511 bun
(81 `v0_36`: 19 in `lib/phoneEdits.test.ts`, 5 in `lib/phoneGlow.test.ts`, 6 in
`lib/objectsChanged.test.ts`, 7 in `lib/closeFlush.test.ts`, 4 in `lib/noteSave.test.ts`, 2 in
`lib/noteHistory.test.ts`, 2 in `lib/editorLock.test.ts`, 11 in `lib/noteRestore.test.ts`, 22 in
`lib/quitFlow.test.ts`, 3 in `lib/updater.test.ts`), 690 jest (no mobile change), and 88 Playwright
checks in `tests/visual/phone-edits.spec.ts` (117/117 with the editor and history specs; 90 in
phone-edits after round 15). Each new test was seen
red against a broken copy: 9 breaks in the first round, 21 in review round 1, 16 in round 2, 15 in
round 3, 8 in round 4, 16 in round 5, 9 in round 6, 13 in round 7, 10 in round 8, 9 in round 9, 7 in
round 10, 10 in round 11, 8 in round 12, 12 in round 13, 7 in round 14, 2 in round 15, 12 in round 16, 2 in round 17, 3 in round 18, 3 in round 19, 4 in round 20, 4 in round 21, 3 in round 22. Typecheck and lint pass. The round-5 to round-22 fixes
haven't been on the test desktop yet.

Fix round 23 (2026-12-01, the Codex review of `a3a6f8d..2d83bfe` and ADR-0055 Amendment 8):
**a phone copy of a note in the desktop's Trash becomes a note of its own** at the next sync, like
one whose note was purged (the phone has no Trash screen, so it was out of reach); the missing
note's link to an untitled kept note reads "Open “New note”", not "[object Object]". **A title on
its own counts** (the user's decision): a named note with no text has history, and a rename alone
is a version, from the desktop or a phone push; restoring a version that differs only in its title
restores the title. New rows in `user_test.md` § v0.36 and `mobile_test.md` § v0.35.
Its independent review (Terra xhigh, `tmp/v0.36-review-r23.md`: 0 P1, 0 P2, 3 P3, all fixed the same day): a
rename now makes its writer the note's latest writer, so a rename recorded later is labelled by who
renamed it; restoring the version a titled note with no body already shows writes nothing; the phone
says "This version has a title but no text." instead of "This version is empty."
Device runs (2026-12-01, test desktop and test APK; Terra, then Sonnet; `tmp/device-run/report.md` §§
"Round 23"): 32 more rows ticked across `user_test.md` and `mobile_test.md`, no new failure in this
round's changes. Two defects found and fixed the same day: a phone version shown as plain text lost
its wikilinks' words ("see   end"; now `[[label]]`, `versionBody`), and on the desktop Bold with only
a caret left the "Updated from your phone" glow on (it ended on text changes only; now on stored-mark
changes too). The light-mode status bar (white icons on a light screen) is the known open
`KNOWN_ISSUES.md` row from 2026-10-12, app-wide, not this branch's.
Independent review of the whole round (GPT-6.2 Sol high, `tmp/v0.36-review-r24-sol.md`: 0 P1, 0 P2,
5 P3, all fixed 2026-12-05): keeping desktop typing over a named note the phone cleared no longer
records the cleared note twice; a desktop patch that repeats the title is not a rename (a deferred
phone rename keeps its Phone label); the phone treats an empty rich-text body like an empty one
("This version has a title but no text."); the autosave Playwright test checks the body stored when
the reconcile arrives (it had hooked the old `reconcile_wikilinks` command, which failed CI); the
phone rename row names the 5-minute window.

## v0.36.1 — WhatsApp voice notes reach the desktop; Third-party licences (2026-12-05, desktop)

**Built on branch `t3/investigate-attachment-sync-error`; not merged; test desktop and phone
checks pending.** Found on the real phone: four voice notes shared from WhatsApp, and the
desktop's phone card showing `attachment 01a242a5-…: Error: API error 400` on every sync.
WhatsApp labels them `audio/ogg; codecs=opus`; the desktop turned `ogg; codecs=opus` into the
file extension and its path check refused it. Behind that, the desktop's decoder (symphonia 0.5,
AAC only) could not decode Opus at all. Plan: `docs/plans/v0.36.1-whatsapp-voice-notes.md`;
ADR-0056.

- [x] **The upload keeps only the bare type** (`attachments::upload_mime`): parameters dropped,
      lowercased, empty → `application/octet-stream`, and `application/ogg` stored as
      `audio/ogg` (every desktop audio query filters `audio/%`). `IMPLEMENTATION_PLAN.md`
      amended. The notes stuck on a phone go through on the next sync; no new APK.
- [x] **The desktop decodes Ogg Opus with libopus** (`ai/audio.rs`): symphonia's `ogg` feature
      plus `symphonia-adapter-libopus =0.2.9` (bundled libopus 1.6.1, built with CMake) in a
      codec registry beside symphonia's own AAC decoder. Mono and stereo; other channel
      mappings refused by name; OpusHead output gain applied; no exact gapless trim (the
      output feeds Whisper). Desktop builds need CMake (`CMAKE` → Visual Studio's
      `cmake.exe`, `docs/ops/run.md` § 0).
- [x] **Settings → About → Third-party licences**: `scripts/third-party-notices.ts` writes
      `THIRD_PARTY_NOTICES.txt`/`.json` from the shipped crate graph (per target), production
      npm packages (no `@types/*`), libopus (from its bundled `COPYING`), ONNX Runtime 1.24.2
      (pinned LICENSE and ThirdPartyNotices from Microsoft's PyPI wheel) and the bundled fonts
      (Geist, Geist Mono, Excalidraw's Assistant; pinned OFL texts). The generator runs after
      the frontend build and fails on an unlisted font in `dist/` or anything but the README in
      `resources/bin/`. Bundled only through
      `tauri.bundle.conf.json` (also used by `release.yml` and `release-desktop.ts`); a
      `--no-bundle` test build shows why the list is missing. The approach follows Takyon's;
      the list and the UI are Tesseract's.
- [x] **From the independent reviews:** Codex GPT-6.1 Terra xhigh on the upload and decoder
      (the `application/ogg` alias came from it); the Codex review of the licences stopped at
      the account's spend cap, and CC_Alt Opus high reviewed them instead (no blocking
      findings; its 8 were fixed: fonts listed, `@types/*` dropped, an open row's focus ring,
      broader wiring tests, the `resources/bin/` guard, a visible skip, the toast asserted, a
      compile-time `cfg`).
- [x] **Tests (`v0_36_1_…`)**: cargo — the upload type, the `application/ogg` transcript queue,
      Opus decode (WhatsApp-style mono, stereo with a dead channel, no extension hint, a
      truncated file, gain, refused layouts, AAC unchanged), the notices command; TS — the
      generator (edges, features, libopus, ONNX Runtime per target and version, release
      wiring) and the view's helpers; Playwright — the list and its error state, light and
      dark. Each proven red by breaking what it guards.
- [x] **A WhatsApp-style speech fixture** (`whatsapp-style-speech.opus`): Windows
      text-to-speech, encoded by ffmpeg with WhatsApp's settings, chosen by the user over
      committing a real note; decodes at ffmpeg's length and level.
- [ ] **Work `user_test.md` / `mobile_test.md` § v0.36.1** on the test desktop and phone, and
      check the list in a real installer build.

Suite: 638 cargo, 420 bun, 584 jest; all passing. Typecheck and lint pass (the 13 existing
mobile lint warnings). Nothing was run on the test desktop or a phone.

## v0.37.1 — Hindi transcripts in Latin letters, Devanagari on request (2026-12-10, desktop and mobile)

**Built on branch `v0.37.1-hindi-latin-script` (from `cda24595`); not merged; test desktop and
phone checks pending.** The user's decision of 2026-12-10 (ADR-0060 amended): a Hindi transcript
is shown in the app's script, Latin for now (natural Hinglish), with a synced switch to
Devanagari; the recognizer's text is kept and the shown transcript derived from it. Plan:
`docs/plans/v0.37.1-hindi-latin-script.md` (its § Build report has the romanizer comparison,
scores and the decisions made while building).

- [x] **A rule-based romanizer shared by both apps**: one table
      (`packages/shared/romanize/hi-latin.json`), a TypeScript copy (`hindi-script.ts`) and a
      Rust copy (`ai::romanize`), pinned equal by `romanize-parity.json`. 95.0 % word accuracy
      on 110 held-out gold sentences (FLEURS 88.5 %; letter by letter 53.7 %). IndicXlit was
      considered and not taken (a fairseq runtime neither app has; not run on this set).
- [x] **The recognizer's text is kept** (`objects.transcript_original`, desktop 0028, phone 18)
      and the shown transcript derived from it on both devices; a toggle re-derives each
      device's own copy without moving any clock; a hand edit freezes the memo.
- [x] **One synced setting** (`hindiScript`, `/health`, `PUT /settings/hindi-script`), on the
      desktop's Settings → AI models → Voice memos and the phone's Settings.
- [ ] **Work `user_test.md` / `mobile_test.md` § v0.37.1** on the test desktop and phone.

## v0.39 — Drawings are read from their picture, not from their coordinates (2026-12-07, desktop)

**Being built on branch `t3/embedding-input-exceeds-batch-size`; not merged; test desktop checks
pending.** Found on the real desktop: one drawing's embedding failed for good (`input (2646
tokens) is too large to process`) because a drawing's Excalidraw scene JSON was its embedding,
search and summary input. Plan: `docs/plans/v0.39-drawings-are-read-not-their-coordinates.md`;
ADR-0057.

- [x] **Part 1:** a drawing's typed text, not its JSON, is its input; drawing summaries re-run
      once; an oversized embed input shrinks and retries instead of failing.
- [x] **Part 2:** the drawing's picture is rendered when the editor is left (and at startup),
      read by the captioning model (words, then what it shows), re-read only when its shape
      fingerprint changes; the reading is shown read-only in the Drawing editor.
- [x] **Part 3:** photos in a drawing are saved as attachments and loaded back. Since
      2026-12-08 (user's decision after review round 3) a photo is stored first, then placed:
      Tesseract handles drop (from Explorer through Tauri's drop event), paste and an "Add
      photo" button, so a photo is never on the canvas without its file.
- [x] **Part 4:** the Drawing editor joins the close flush, so the last strokes survive a quit.
- [x] Independent review: six fix rounds (Astra high reviewed rounds 0–3, Opus high round 4,
      Sonnet xhigh round 5; round 6 fixed Insights Merge on drawings and added the user's
      "Replace this drawing?" question). Reports in `tmp/v0.39-review-*.md` (gitignored).
- [ ] `user_test.md` § v0.39 worked through on the test desktop (fresh Vault copy: earlier
      drafts of migration 0026 aren't repaired).

**Suite:** cargo 804, bun 668, jest 758; 257 Playwright specs (browser mock).

## v0.37.2 — Phone or Desktop: the Both transcription mode is retired (2026-12-11, desktop and mobile)

**Built on branch `v0.37.2-phone-or-desktop` (from `c0f133a2`, the head of
`v0.37.1-hindi-latin-script`); not merged; test desktop and phone checks pending.** The user's
decision of 2026-12-11 (ADR-0061, superseding ADR-0049 and ADR-0050's `both` for new memos):
who transcribes a phone memo is Phone or Desktop; everyone on Both moves to Phone. Plan:
`docs/plans/v0.37.2-phone-or-desktop.md` (its § Build report has the inventory, what stays for
back-compat and the decisions to confirm).

- [x] **Two modes on both apps**: `TRANSCRIPTION_MODES = ['phone', 'desktop']`, the desktop's
      `TranscriptionMode` enum, both Settings controls (two options, one-line hint each).
      Default Phone.
- [x] **Both → Phone, once, on each side**, keeping the mode's timestamp: the desktop's
      `config.json` (`migrate_retired_both_mode` at launch), the phone's stored setting (written
      back on first read) and queued Both-mode memos (phone `MIGRATION_23`).
- [x] **Back-compat**: a new desktop still finalises older phones' drafts, accepts their
      `PUT "both"` as `phone` and never serves `both`; a new phone reads an older desktop's
      `both` as Phone. Drafts already made stay drafts until the desktop replaces them.
- [x] **The phone's draft writer is gone** (`transcriptByAfterPhone`, `isDraftWindow`), and with
      it v0.37's hand-off of uncovered Both-mode memos (`HAND_TO_DESKTOP_SQL`): uncovered memos
      wait on the phone. Every incomplete transcript takes the Incomplete mark.
- [ ] **Work `user_test.md` / `mobile_test.md` § v0.37.2** on the test desktop and phone.
- [x] **The phone learns that the desktop gave up on a memo** (device run 2026-12-21, "Server
      failure"): desktop migration 0035 adds `objects.desktop_transcribe_error` (the newest
      `transcribe` job's reason while it has failed for good, refreshed with the job queue, served
      as `desktopTranscribeError`); phone `MIGRATION_24` stores it; the bubble and the memo screen say "The desktop couldn't
      transcribe this memo." (or the wrong-script message) and where to retry it on the desktop
      instead of waiting for ever. No phone retry (no route for one), no protocol bump.
- [x] **Review round 2** (`tmp/review/desktop-failure-REVIEW.md`): one rule for the field
      (`desktop_pending` only, any pending job wins, latest failure), job settlement and the field
      in one savepoint, a pull-clock floor strictly above now, an index for the lookup, trashed
      memos backfilled, the push answer applied on the phone, retry hints by failure kind, the open
      memo screen re-read after sync. Open: two general sync gaps (KNOWN_ISSUES 2026-12-21) and
      migration 24's replay cost.
- [ ] **Work the "Desktop failure reaches the phone" rows** in `user_test.md` / `mobile_test.md`
      § v0.37.2.

- [x] **Fix round (review of 2026-12-11)**: an uncovered memo offers "Add <language> in AI
      setup" (opens setup with it picked); stale comments, the API smoke step for `both`,
      ADR-0058's note and the wire-type comment.

**Suite:** cargo 796, bun 839, jest 1123 (2758); desktop visual 223 passed, 1 skipped.
**Suite (after the desktop-failure addition, 2026-12-21):** cargo 943, bun 1147, jest 1248 (3338).
**Suite (after its review round 2):** cargo 948, bun 1153, jest 1252 (3353).
- [x] **Round 3** (the user's decisions of 2026-12-21): the desktop re-sends memos it still gave up
      on at each launch (`restamp_failed_waiting_memos`), replacing migration 24's pull rewind; and
      a sync run the stall watch abandoned writes nothing more, for every pulled field (ADR-0059
      amendment 3, `SyncRunSupersededError`).
**Suite (after round 3):** cargo 949, bun 1158, jest 1252 (3359).
- [x] **Round 4** (re-review): a superseded run's requests, uploads, probe adoptions and status
      writes stop too; desktop edit / transcript / settlement atomic with the phone's reason.
**Suite (after round 4):** cargo 950, bun 1163, jest 1261 (3374).
- [x] **Round 5** (third review): a superseded run's late 401, errors and probe-started setting
      sends have no effect; shared-walk remints converge; test-app page hold for the device check.
**Suite (after round 5):** cargo 950, bun 1163, jest 1271 (3384).
- [x] **Round 6** (fourth review, code approved): two setting-send tests, a debuggable test-APK
      step for the page-hold check, walk and body-read nits.
**Suite (after round 6):** cargo 950, bun 1163, jest 1274 (3387).
- [x] **A crash ends the recording at once** (device run 2026-12-21, "Prolonged microphone capture"):
      `RecorderCrashStop.kt` closes the recorder before Android's crash handler, whose dialog kept
      the process and the microphone alive for up to five minutes (ADR-0058, 2026-12-22).
- [x] **The crash rows** in `mobile_test.md` § v0.37.2, device run 2026-12-22: the mic closed about
      0.1 s after a crash with the dialog up. Not run: the recents swipe and a fatal JS error.
- [x] **A permanently deleted memo takes its transcription WAV with it** (`DELETED_OBJECT_FILES_SQL`),
      left-overs of earlier deletes are removed once (`db/orphanAudio.ts`, by Deletion Marker only),
      and **an unchanged `tesseract.config.json` is not rewritten at launch** (D4967).
- [x] **Hindi heard as English** (ADR-0060, 2026-12-22; plan § "Hindi heard as English"): when
      Whisper is under 0.9 sure of English, the desktop also decodes the memo's first 30 s in its
      other language and uses the clearly more confident one. Hindi decoded as English: 7 → 1 of 418
      FLEURS clips, 41 → 10 of 418 three-second ones; no English clip of 1,477 moved. Desktop only:
      the phone's engines report no probabilities or confidence.
- [x] **Misheard ChatGPT** ("चैट जीपीडी") is written as ChatGPT.
- [ ] **Work the "Hindi heard as English" rows** in `user_test.md` § v0.37.2.
**Suite (after Hindi heard as English and the audio clean-up, 2026-12-22):** cargo 964, bun 1184, jest 1274 (3422).
**Suite (after the crash fix, 2026-12-22):** cargo 950, bun 1170, jest 1274 (3394).

## v0.40 — Hindi memos by a model made for Hindi (2026-12-22 → 24, desktop and phone)

SraVaani 1.5 writes Hindi and mixed memos; Whisper keeps every other language on the desktop and
still decides which one a memo is in. People choose the languages they speak and an AI level, and the
app picks the models. Plan: `docs/plans/v0.40-hindi-model-on-the-desktop.md`; ADR-0062.

- [x] **The engine ships with the desktop app** (`speech-server`, two builds: AVX2 and any 64-bit PC),
      built by `scripts/build-speech-server.ts` and `release.yml`. A 30 s memo takes 0.85 s, or 1.47 s
      without AVX2.
- [x] **Languages choose the models** (first run and Settings, `ai/speech_models.rs`); the Hindi model is
      a normal download (540 MB). Every failure of the engine falls back to Whisper.
- [x] **Long memos are cut into pieces** at quiet places, on both apps: 30 s or less stays whole, anything
      longer becomes pieces of at most 20 s.
- [x] **AI level** Fast, Balanced (default) or Accurate: numbers as digits, names and months spelled
      properly, full stops, and at Accurate a clean-up by the local model. The words as heard are kept.
- [x] **Stream shows a few lines of a memo** with "Read more" (phone).
- [x] **Whisper works from a folder named in another script** (`KNOWN_ISSUES.md` § v0.40).
- [x] **A pause to think is never a full stop**: SraVaani writes no punctuation, so both apps add only the full stops
      the grammar on both sides supports, plus "I", names and first capitals. Most ends in a long memo stay unmarked.
- [ ] **One AI level on both apps**: Fast, Balanced and Accurate say which model writes a memo and how much it is tidied, and
      a memo follows the device that wrote it. At Accurate "umm", repeats and corrected words go, and the desktop's AI
      model adds full stops at real pauses, to the phone's memos and to Whisper's too. Built and tested on the PC, not
      tried on devices.
- [x] **Setup names no model** on the phone, and every "Keep current" is remembered.
- [x] **One interrupted recording at a time**, and no new one beside it (phone).
- [x] **One text scale and one spacing rhythm on the desktop** (rem), a smallest window of 800 x 500 with panels that
      step aside, and a Back in the Folders header.
- [x] Three independent reviews; every finding fixed but one, accepted: the engine can stay
      after quitting during a long memo.
- [x] A fourth review (2026-12-24): a corrected or repeated word takes its own full stop or comma along, "1 for no, 2 for yes" is no
      correction, Whisper's Hindi stays as written below Accurate, a phone's clean version the desktop lacks is taken, and a
      recording that can never be finished no longer blocks the mic (its audio stays).
- [x] **The phone picks SraVaani 1.5 when Hindi is chosen**, alone or with English (measured on the Nothing
      Phone (3a) Pro, 2026-12-24). Phones that load the engine for older processors keep what they had until it is
      measured there. Not tried through the app's own setup yet.
- [x] The phone says when a better or newer model is available (`modelOffer.ts`), on AI setup and in Settings,
      wherever setup itself would choose that model. Not seen on a phone yet.
- [ ] Work `user_test.md` and `mobile_test.md` § v0.40. Not checked yet: a clean install, the GitHub
      build of the engine, a real PC without AVX2, first run in the real app.

**Suite (2026-12-24, after the fourth review):** cargo 1046, bun 1311, jest 1341 (3698).

## v0.40.4 — Desktop polish after trying v0.40 (2026-12-25, desktop)

What the user found while trying the v0.40 test build. No plan file: each item is small. v0.40.3 (calmer, taller cards) stays separate.

- [x] **Cards stand clear of their box**: a box is a tray darker than the canvas, a card is lighter with its own edge (tokens
      `box-fill`, `canvas-card`, `canvas-card-border`), in both themes.
- [x] **Drawings show on dark cards**: the preview is flipped the way Excalidraw flips its own dark canvas. Black strokes were invisible.
- [x] **One tooltip at a time**: a titled element inside another showed ours and Windows' together. Tooltips are softer, with no arrow
      (ADR-0047, changed).
- [x] **Folders say what they hold**: name, then an icon and a count per kind (`FolderTip.tsx`). A folder card shows it only when it left
      something out.
- [x] **Sync's icon is Orbit**, as decided for the Graph (v0.42).
- [x] **Timeline**: a preview line, pictures and folder on each row, a heading per day with its true count that stays at the top, and a
      calendar of dots at the window's edge for every day since the first item, with a break between years (`timeline_entries`,
      `components/TimelineCalendar.tsx`). After the user's first try: a jump scrolls there instead of teleporting (`lib/glide.ts`) and
      settles with a slight bounce, the calendar no longer springs back, a day's hover card looks like a folder's, opening a row rings its day, and Back returns to
      the same rows.
- [x] **PDFs and videos open** from the Inbox, Canvases and the Timeline (Search and Folders show them in the Inspector): the opener plugin's permission named no path, so it refused every file and
      nothing said so (`open_attachment`: documents and media inside the Vault only).
- [x] **Insights is a list and one quiet pair**: every suggestion by name on the left, one on the right as two joined cards, answers as plain
      words (`components/insights/`). The earlier feed of cards, and a first try with rows and counts, read like chores to the user.
- [x] **Failures by reason**, in plain words, with the original text one click away (`lib/failureReasons.ts`), behind "7 didn't finish"
      on Insights. The Inbox's failed pill opens it directly.
- [x] **Back on a note** is in the corner of the pane. It was indented with the text, which left a gap beside it in a wide window.
- [x] **Toggles** have a little depth. **A date range** in Search and the Timeline includes its last day.
- [ ] Work `user_test.md` § v0.40.4: seen in the browser mock only.

## v0.42 — Explore the Vault as a graph (desktop, built on the Graph branch)

[Plan and interaction model](docs/plans/v0.42-vault-graph.md) · [Native checks](docs/records/user_test.md#v042--vault-graph-desktop)

- [x] Open Graph from the sidebar (since v0.42.1 only while it is the main view) or start from the current Object in the Inspector.
- [x] Read live Objects, Collections, Canvas hosts and Relationships in one read-only snapshot.
      Reuse Object IDs for search, the detail panel and navigation.
- [x] Orbit the whole Vault, switch between Overview, Collections and Relationships, and
      unfold a selected point into a curved fan. Auto-rotate is optional and honors reduced motion.
- [x] Follow, create and remove Relationships. Graph gestures leave Placement and Filing intact.
- [x] Exercise an isolated Windows Vault with 253 Objects, including a nested Custom Canvas,
      an unlinked Note, an empty Collection and a 100-member Collection.
- [ ] Check motion and legibility with a representative personal Vault copy. Profile sustained
      rotation and large focused groups on target hardware before release.

## v0.42.1 — Graph or Inbox as the main view (2026-12-24, desktop, on the Graph branch)

[Decisions and rules](docs/plans/v0.42-vault-graph.md#v0421--graph-or-inbox-as-the-main-view) · [Native checks](docs/records/user_test.md#v0421--graph-or-inbox-as-the-main-view-desktop)

- [x] Settings → General → Main view (`mainView`): the app opens on it, it is first in the
      sidebar and takes Alt+1. The other one has no sidebar entry. Default Inbox.
- [x] With the Graph as main, Ctrl+N opens the create bar on every screen, and the Graph's
      header has New and Sync. With the Inbox as main nothing changes.
- [x] One new thing is selected in the Graph. Several files are lit together and listed under
      "Just added". Escape goes back to the view from before.
- [x] After trying it: one header row without the repeated "Graph" and "Vault", New as a **+**,
      Lucide's `Orbit` for Sync everywhere, and the phone sync pill on the Graph.
- [x] One search. The popup lists Collections and, on the Graph, moves to the result; the Graph's
      own finder is gone.
- [ ] `user_test.md` § v0.42.1 worked through in a TesseractTest build.

- [x] Independent review (GPT-6.2 Sol medium): seven findings, five fixed. Left as they are: no
      **Show** when adding on an open Canvas, where the card is already in view, and Details
      staying shut in a narrow window, as for any other selection.

**Suite:** cargo 814, bun 736, jest 784, all passing; 306 Playwright specs (browser mock).
Typecheck and lint pass. A TesseractTest build kept the setting across a restart, opened on the
Graph, selected a new Bookmark, Box and Canvas, lit three images picked in the real file picker,
undid them with Ctrl+Z and ran Sync (no models installed there).

## v0.42.2 — Large Vaults drawn by the graphics card (2026-12-25, desktop, on the Graph branch)

[What changed and the measurements](docs/plans/v0.42-vault-graph.md#v0422--large-vaults-drawn-by-the-graphics-card-2026-12-25)

- [x] WebGL2 for the lines and points of a Vault over 400 points or 800 lines, with the 2D
      painter as the fallback. No new dependency.
- [x] 10,000 Objects in one fan: a frame costs 0.8 to 1.3 ms, from 9.5 to 16 ms. 240 fps in a
      TesseractTest build with 10,000 real Notes.
- [x] A fan of more than 700 lines draws them fainter, so it stays a gradient (the user's choice).
- [x] Independent review (GPT-6.3 Astra): three P2 and five P3, all fixed. A card that can't hold the
      picture is let go of and asked again later, at most three times a visit.
- [x] Rebased onto v0.40, v0.40.4 and v0.43 (2026-12-25): the Graph uses their text and spacing steps,
      opens PDFs and videos through `open_attachment`, and Search lists Collections in `QuickSearch`.
- [ ] `user_test.md` § v0.42.2: sleep and wake, a computer without a strong graphics card, a Mac.

**Suite (2026-12-25, on v0.43):** cargo 1064, bun 1485, jest 1341 (3890); 451 Playwright specs
(browser mock).

## v0.43 — Desktop onboarding (2026-12-25, desktop)

First run is one flow: Welcome, a tour with live demos, the choices, the folders, and an animated way
into the app. Plan: `docs/plans/v0.43-desktop-onboarding.md`. Built on `v0.40.4-desktop-polish`, before
the Graph (v0.42) was under it.

- [x] **Welcome and the way in**: the logo builds itself from its smallest cube, and folds back into it before the
      app opens (`components/onboarding/`). Nothing of the app shows until it ends; a click or a key skips it.
- [x] **The tour**: Capture, Voice memos and Search, each playing once and then free to try. Again from Settings → About.
- [x] **How do you talk?**: languages, and the AI level as a slider with a sample memo beside it.
- [x] **Let's set up shop**: the AI models go inside the Vault by default, and the download is a switch with its size,
      worked out before the Vault exists (`ai_setup_estimate`). The pop-up after setup is gone.
- [x] **A folder that already is a Vault keeps its settings** unless a question was answered (`inspect_vault`,
      ADR-0046 amended). Before, first run replaced its languages with English.
- [x] **Models inside a Vault are found after the Vault moves.** The mirror named the old place.
- [x] **Fixes from the review** (GPT-6.2 Sol, 14 findings, all fixed): the folder is read again just before setup, a folder
      that is slow or can't be read holds Continue and says so, no download when the languages weren't saved, starting at
      login follows the switch both ways, and `vault_status` no longer says yes when the config could not be written.
- [x] **Board or Map** ("How do you like to work?") and the tour's **Graph** part (v0.43.1, once v0.42 was under it). The answer goes
      through `choose_vault`, because the app opens on the setting as soon as the Vault exists. The tour draws the app's own Graph.
- [ ] Work `user_test.md` § v0.43: seen in the browser mock only.

**Suite (2026-12-25):** cargo 1065, bun 1487, browser 453 (with v0.42 and v0.43.1), jest not run (no phone change).

## v0.44 — Ties on the Inbox (2026-12-26, desktop)

Click a card or a box and see what it is tied to. Decision: ADR-0063. Commands, payload and migration:
`IMPLEMENTATION_PLAN.md` § v0.44. Branch `Nishant/macDev`.

- [x] **Lines and a panel** for the card or box that was clicked, at most five lines at once; nothing at rest. A line
      shows direction, strength and a word for the kind, and goes around boxes that have nothing to do with it.
- [x] **Found ties show at once and wait for ✓ or ✕**, one by one or all of them, each answer with one Undo. "Show ties"
      turns the lines off on this computer; a "?" beside the lock explains them.
- [x] **Stored as before**: a pending Insight, then a Relationship. Migration 0036 keeps strength, direction, kind and
      reason; `inbox_ties`, `approve_ties`, `remove_ties` and `restore_ties` (`insights/ties.rs`).
- [x] **Zoomed-out boxes have larger names**, in steps, the same size for boxes of the same kind.
- [ ] **The engine that finds these ties is not in the app.** The app's own scan still makes suggestions, without strength,
      kind or reason.
- [ ] Work `user_test.md` § v0.44: the screen was seen in the browser mock only.

**Suite (2026-12-26):** cargo 1079, bun 1531, jest 1353; browser specs run for the Inbox, canvas, ties and Insights only
(73), not the whole set.

## v0.45 — Sync sorts by several clues (2026-12-27, desktop)

The first version of the smart organiser, now what the Sync button does. Decision: ADR-0064. Schema and arithmetic:
`IMPLEMENTATION_PLAN.md` § v0.45. Branch `Nishant/macDev`.

- [x] **Groups** from two readings of each note, a map of 152 everyday topics and shared names (`sync/grouping.rs`, `sync/readings.rs`).
      Migration 0037 keeps the second reading. DBSCAN is the fallback.
- [x] **Names**: the topic at once, then the generative model's, asked for what most of the notes are about.
- [x] **New boxes don't overlap, and a box that grows pushes its neighbours aside.**
- [x] **Zoomed-out names** are closer to one size and stay inside their tile; a tile too low for its count goes without.
- [x] **Seen in the real app** on a Mac: 112 invented notes, about 100 filed in 15 boxes in about 3 seconds; the third Sync changed nothing.
- [ ] Boxes inside boxes: Sync doesn't make them.
- [ ] Work `user_test.md` § v0.45, on real notes too.

**Suite (2026-12-27):** cargo 1094, bun 1531, jest 1353; browser specs for the board, onboarding, ties and Insights only: 89 pass,
`onboarding.spec.ts:214` fails as it did before.

## v0.46 — Checked groups, projects and their parts (2026-12-27, desktop)

A note in the wrong box is worse than a loose one. Decision: ADR-0065. Schema and arithmetic: `IMPLEMENTATION_PLAN.md` § v0.46.
Branch `Nishant/macDev`; `backup/before-project-boxes` (local) is the state before it.

- [x] **Temporary groups, checks, auditor**, until nothing moves; only then does the Canvas change (`sync/grouping.rs`). On six
      practice sets the share of boxed notes in the wrong box went from 0.43 to 0.24, and from 0.41 to 0.31 on the three nobody
      tuned for. The price: about 6 notes in 10 get a box instead of 9.
- [x] **Projects** (`sync/projects.rs`, migration 0038): a note that names one goes to its box; from six notes up the box holds a
      box for each part.
- [x] **The generative model works less and rests between calls on a Mac**: one call at a time.
- [x] **Fixed:** once every note of a Sync-made box was in the Trash, every later Sync failed.
- [x] **Seen in the real app** on a Mac, on a copy of 16 real notes and on 112 invented ones.
- [ ] Projects and parts for boxes the user made, and parts for a group that is not a project.
- [ ] Work `user_test.md` § v0.46.

**Suite (2026-12-27):** cargo 1113, bun 1532, jest 1353; browser specs for the board, ties and main view only (41).

## v0.47 — The organiser sorts when something happens (2026-12-27, desktop)

Nothing about the boxes is fixed in advance any more. Decision: ADR-0066. Schema and arithmetic: `IMPLEMENTATION_PLAN.md` § v0.47.
Branch `Nishant/macDev`; `backup/before-keyword-bank` (local) is the state before it.

- [x] **Events** (`sync/events.rs`, migration 0040): filing, tagging, pinning or deleting a note, a note being ready, or a box
      forming starts a sort a minute later. Off until switched on in Settings → General → Organising.
- [x] **The generative model reads each note once, in the background**, and writes nothing (`sync/minds.rs`, migration 0039).
- [x] **Groups are voted on by 18 groupings of two kinds**, and a group's own keywords count (`sync/grouping.rs`). On three hidden
      sets 0.27–0.29 of the boxed notes are in the wrong box; v0.46 had 0.31.
- [x] **The boxes inside a box come from the notes**, not from a list of nine (`sync/parts.rs`, `grouping::inside`).
- [x] **Lines** between notes of different boxes, and from a note that moved to the box it left (`sync/links.rs`).
- [x] **Seen in the real app** on a Mac, on copies: 16 real notes sorted from nothing (14 boxed, all right; Tesseract holds Reel
      Development and Smart Organization), 112 invented ones, and a box taken apart that was put right 85 s later without a click.
- [ ] A box inside a box inside a box (Tesseract, Marketing, Reels). One level only.
- [ ] A bank of heading words that learns by itself.
- [ ] Work `user_test.md` § v0.47.

**Suite (2026-12-27):** cargo 1123, bun 1532, jest 1353, lint and typecheck clean; the browser specs were not run (no test browser
on this Mac), so the new Settings row was not looked at.

## v0.48 — One click for the notes the organiser isn't sure about (2026-12-28, desktop)

After IBM's SwiftFile. Decision: ADR-0067. Schema and arithmetic: `IMPLEMENTATION_PLAN.md` § v0.48. Branch `Nishant/macDev`;
`backup/before-box-choices` (local) is the state before it.

- [x] **A sort files only what it is sure of** (`grouping::only_sure`).
- [x] **Boxes to choose from** for every other loose note, one to five, with the boxes inside them (`sync/choices.rs`). In the
      Inbox: click the card, or the "to file" pill to go through them one by one. Keys 1 to 5 work too.
- [x] **Every answer counts for the next note.** In a test the right box was offered 0.86 of the time after 10 answers and 0.96
      after 100.
- [x] **"Leave loose"** is remembered (migration 0041).
- [x] The browser specs run in any Chromium on the machine (`TESSERACT_TEST_BROWSER`).
- [x] Run in a test build on copies of two Vaults (the panel itself was seen in the browser mock only). 16 notes, 3 boxes: the
      same boxes as v0.47, nothing asked. 112 invented notes: 51 filed by itself, 9 of them wrong (v0.47: 68 and 15). All 61 loose
      notes had something to offer, 3.2 boxes on average; of the 43 whose box existed, 37 were offered it, 22 of them first.
- [ ] Work `user_test.md` § v0.48.

Suite: cargo 1130 (1 ignored), bun 1532, jest 1353, typecheck and lint clean; six deliberate breaks of the Rust each failed a
new test. Browser specs: 457 passed, 12 failed. Ten of those fail the same way on the commit before (`editor.spec.ts` 73, 103,
147 and 205 in both themes, `onboarding.spec.ts:214`, `phone-edits.spec.ts:2724`), `tour.spec.ts` wants Playwright's ffmpeg,
and `board-inspector.png` differed because the click now opens the new panel.

## v0.48.1 — Three bugs from the branch review (2026-12-28, desktop, iPhone, Mac script)

Branch `Nishant/macDev`; `backup/before-review-fixes` (local) is the state before it.

- [x] **An iPhone memo could lose its only audio.** The app dies between a recording's two rows, an update adds the hand-over to the
      desktop (`ai/desktopHandoff.ts`), and that deleted the WAV because no attachment named it yet. Such a memo now waits until the
      recorder has written the row, and `releaseWav` never deletes the WAV of a memo with no attachment, on Android either.
- [x] **Clicking a tied card could crash the Inbox**, on Windows too: two overlapping cards gave a line with one point
      (`lib/tieRoute.ts`). So did a box tied to the box around it, seen from far out, with nothing overlapping. Such a tie has its row
      in the panel and no line.
- [x] **The Mac uninstaller removes only what is Tesseract's** and never offers an SSH key (`KNOWN_ISSUES.md` § macOS port).
- [ ] The 13 smaller findings of the same review.
- [ ] Work `user_test.md` § v0.48.1. The iPhone fix was not run on an iPhone.

Suite: cargo 1130 (1 ignored), bun 1543, jest 1353, typecheck and lint clean; browser specs for ties, the board and the main view
only. Each new test was seen to fail on the code before.

## v0.49 — One card for a whole group of notes (2026-12-28, desktop)

Decision: ADR-0068. Schema, commands and arithmetic: `IMPLEMENTATION_PLAN.md` § v0.49. Branch `Nishant/macDev`.

- [x] **A second way of finding groups** (`grouping::Reading::proposals`). It proposes and never files by itself. Until the
      generative model has read any note, the engine's own votes propose instead.
- [x] **The first sort starts from those groups.** In the test it files 49 to 52 notes in 100 instead of 32 to 35, and more of
      them are wrong (18 to 27 in 100 instead of 12 to 24).
- [x] **Cards** for every box a sort makes from now on and for every group of loose notes that is no box yet (`sync/cards.rs`,
      migration 0042). The most doubtful note comes first. Boxes from before v0.49 are not asked about.
- [x] **Yes, no and undo** (`sync/answers.rs`). What the user unticked or refused is remembered by cards, choices and sorts.
- [ ] Measured on invented notes only. The tests on notes people wrote may change the group finder.
- [ ] The cards in the Inbox.
- [ ] Work `user_test.md` § v0.49. Nothing here has been run in the app yet.

Suite: cargo 1164 (1 ignored), bun 1557, typecheck and lint clean. 34 new Rust tests; 81 deliberate breaks of the code each made at least one of
them fail.
