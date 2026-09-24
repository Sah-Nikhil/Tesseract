# Per-phase unit tests + docs/records/Errors_Test.md failure log

> **Status:** the original design doc below (§1-§4, "Execution order," "Verification") was written and executed for **v0.1–v0.10** and is now historical — that infrastructure (`test_support.rs`, `scripts/run-tests.ts`, the `docs/records/Errors_Test.md` format, the phase-prefix convention) is exactly what's running today, unchanged in shape. **v0.11 and v0.12 later added their own tests on top of it** (mobile `jest`/`jest-expo`, wired into the same `run-tests.ts` runner) without a fresh design session like this one — they just followed the conventions already established here. §3's per-phase list has been extended below to keep this doc an accurate map; nothing else in the original plan needed to change to support them. Total **at v0.12**: **85 Rust + 12 desktop `bun test` + 39 mobile `jest` = 136 tests** (the post-v0.12 UI overhaul added 2 `vault.rs` serde tests for the config `theme` field, name-prefixed `ui_theme_...` → attributed `unphased` by the runner, which is fine — they're interstitial, not a numbered phase). v1.0 still doesn't exist, so it's still N/A.
>
> **That count is a v0.12 snapshot and is not maintained here.** At v0.21 it was **351 Rust + 130 desktop `bun test` + 143 mobile `jest` = 624**; at v0.26 (2026-09-15) it was 417 cargo + 163 bun + 260 jest = 840; at **v0.30.4 (2026-09-24) it is 473 cargo + 190 bun + 294 jest = 957**. The bun half now also covers `packages/shared` and `scripts` (v0.27.1), including static checks over whole directories (`scripts/lib/*.test.ts`). `bun run test` prints the live figure; each `ROADMAP.md` section records the count as of that version. Don't read any number above as current — the shape of the infrastructure is what this doc still documents accurately.
>
> **One thing about that shape *has* changed since this was written, and it matters.** The bun half no longer runs over `apps/desktop` alone: it runs from the repo root over **`apps/desktop`, `packages/shared` and `scripts`**. Each of the latter two was silently outside the suite until it was named — `packages/shared` until v0.24.12, `scripts` until v0.27.1, which is one release *after* a missing import in `scripts/` cost a full `release --all` run. The list is written down in three places (`test:ts`, `run-tests.ts`, ci.yml's `bun test` step) and they must stay equal; any one left behind puts a directory back outside the suite with nothing failing.

## Context

*(as of when this was written — v0.1-v0.10 test-infra rollout)* Tesseract was built through v0.10 but had only 5 automated tests (Rust, in `db/mod.rs` + `search/mod.rs`). Each `docs/plans/v*.md` has a manual §8 verification script — nothing automated. User wanted unit tests mapped to each version phase so they or an AI agent can run them, plus a repo-root `docs/records/Errors_Test.md` that gets appended on every failed test for later triage.

Constraints from exploration:
- All 13 Rust modules in `apps/desktop/src-tauri/src/lib.rs` are **private**; domain seams are `pub(crate)`/private free functions taking `&Connection`. So tests go **inline** (`#[cfg(test)] mod tests` per module) — matches the 5 existing tests, needs no visibility churn, one fast test binary.
- Tests must run with **no AI models installed**: never call `drain_*`, `do_sync`, or anything taking `AppHandle`; embeddings seeded synthetically into the vec0 table.
- TS testable surface: `apps/desktop/src/lib/tiptap.ts` (verified: pure exports `parseContent`, `deriveTitle`, `summarize`, `wikilinkTargets`) and `lib/search.ts`. Runner: **`bun test`** (zero config, matches toolchain).
- At the time this was written, v0.11/v0.12 apps didn't exist and v1.0 was manual-only → no tests, documented as N/A. **No longer true for v0.11/v0.12** — see the Status note above and §3's updated entry.

## Conventions (the spine of the design)

- **Phase-prefixed test names**: every test fn/title starts `v0_1_` … `v0_8_5_` … `v0_10_`. Gives free per-phase filtering (`cargo test --lib v0_4_`) and lets the runner attribute failures to phases via regex `v(\d+)_(\d+)(_5)?_`.
- **Rename the 5 existing tests** to carry prefixes (`migration_runs_and_vec_loads` → `v0_1_migrations_apply_and_vec_loads`; FTS-trigger + sanitize + 2×RRF tests → `v0_9_*` — migration 0002 is v0.9's).
- Entry point is **`bun run test`** (not bare `bun test`, which would bypass the runner).

## Work items

### 1. Test infra (do first, verify end-to-end before writing phase tests)

- **New `apps/desktop/src-tauri/src/test_support.rs`** + one line in `lib.rs` (`#[cfg(test)] mod test_support;`):
  - `TestVault` — temp dir + `db::open()`, `Drop` cleans up; `vault_path()` for attachment/purge tests.
  - Factories `make_note(conn, ...)` / `make_object(conn, ...)` over `commands::objects::insert_object`.
  - `seed_embedding(conn, object_id, unit_vec_768)` over `jobs::write_embedding` — how v0.4/v0.7 tests run model-free.
- **New `scripts/run-tests.ts`** (bun script, ~200 lines):
  1. Runs `cargo test --lib --manifest-path apps/desktop/src-tauri/Cargo.toml`, then `bun test` (cwd `apps/desktop`), capturing output.
  2. Parses failures — cargo: `test <name> ... FAILED` lines + `---- <name> stdout ----` blocks (excerpt ≤15 lines); bun: `(fail)` lines + error block. Compile/crash with no parsed tests → single `[build]` entry with last ~30 lines stderr.
  3. Derives phase from the name prefix; no match → `unphased`.
  4. On any failure: appends a dated run section to repo-root `docs/records/Errors_Test.md` (creates with header if missing). Green runs append nothing.
  5. Exits non-zero on failure.
- **`docs/records/Errors_Test.md` format** (append-only, checkbox per failure):
  ```markdown
  ## Run <ISO timestamp> — 2 failed / 56 passed (cargo 2/44, bun 0/12)

  - [ ] **[v0.4]** `sync::tests::v0_4_dbscan_separates_clusters_and_noise` (cargo)
    - Error:
      ```text
      <excerpt>
      ```
    - Triage:
  ```
- **package.json scripts** — root: `"test": "bun scripts/run-tests.ts"`, `"test:rust": "cargo test --lib --manifest-path apps/desktop/src-tauri/Cargo.toml"`, `"test:ts": "bun --cwd apps/desktop test"`; desktop: `"test": "bun test"`.

### 2. `_core` extractions (~11, all mechanical: body → `_core(conn, ...)`, command becomes one-line wrapper — the established v0.10 house pattern)

| File | Extract | For |
|---|---|---|
| `commands/canvas.rs` | `assign_to_collection_core`, `merge_collections_core`, `delete_collection_core`, `list_collections_with_counts_core` | v0.3, v0.8 |
| `commands/objects.rs` | `list_objects_core` | v0.2, v0.8.5 |
| `commands/relationships.rs` | `reconcile_wikilinks_core` | v0.6 |
| `commands/tags.rs` | `add_tag_core`, `remove_tag_core`, `rename_tag_core`, `delete_tag_core` | v0.5, v0.8 |
| `trash.rs` | `restore_object_core` | v0.8.5 |
| `search/mod.rs` | `list_timeline_core`, `add_search_history_core` | v0.9 |

No IMPLEMENTATION_PLAN.md change needed — internal refactor, no schema/API surface change.

### 3. Per-phase tests (~65–75 Rust + ~15 TS)

Seams and what each verifies (assertion sources = plan D-decisions/exit criteria; expected values from plan docs, not recomputed):

- **v0.1** (`db/mod.rs`, `commands/objects.rs`): migrations+vec load (rename), UUIDv7 sequential ordering, create/fetch roundtrip, unknown-type rejected (ADR-0004 CHECK), extension tables exist, `patch_object_core` updates title+`modified_at`.
- **v0.2** (TS `lib/tiptap.test.ts`, `lib/search.test.ts`; Rust `attachments.rs`): `deriveTitle` first-block + 80-cap, `parseContent` plain-text shim, `summarize` snippet; `searchObjects` case-insensitive/excludeId/limit, `objectLabel` fallback chain; `persist_attachment` file+row, `ext_for_mime`, `list_objects_core` pinned-first ordering.
- **v0.3** (`commands/canvas.rs`): `ensure_inbox` idempotent, `assign_to_collection_core` sets primary+pins (ADR-0002), assign-None still pins, `classify` extension gate, canvas position persistence.
- **v0.4** (`sync/mod.rs`, `jobs/mod.rs`): `normalize`/`dot` cosine math, `dbscan` clusters vs noise at `sync/config.rs` thresholds, `hash_input` staleness, `embed_input_for` reflects content change, `enqueue_embed` dedupes pending, `write_embedding` vec0 roundtrip, `materialize` lays out coords.
- **v0.5** (`ai/prompts.rs`, `ai/chat.rs`, `sync/`, `jobs/`): prompt schemas parse as JSON (D6), `strip_think`, `normalize_tag` kebab, `flatten_tiptap`, `enqueue_enrichment` dedupe, `ai::slots::find_model`.
- **v0.6** (`relationships.rs` + TS): `reconcile_wikilinks_core` inserts/deletes/idempotent + preserves non-wikilink-origin edges (plan D2), relationship UNIQUE dedupe; TS `wikilinkTargets` depth-first.
- **v0.7** (`insights/scan.rs::run`, `insights/actions.rs`; seeded embeddings): duplicate pair detected, `dedupe_key` blocks reinsert (D3), dismissed stays dismissed, mid-similarity → relationship suggestion, `merge_objects` moves edges/tags/attachments, `merge_tags`, `approve_core` applies merge.
- **v0.8** (`canvas.rs`, `tags.rs`): folder counts match membership, merge-collections moves+deletes, delete-collection unpin flag both branches, `add_tag_core` normalizes+pins (D6), rename-collision merges, rename drops stale `tag_embeddings` (D5), delete-tag doesn't pin.
- **v0.8.5** (`trash.rs`, `objects.rs`): soft-delete sets `deleted_at`+bumps `modified_at` (ADR-0014), restore clears, `run_purge_pass` 15-day window (16d purged / 5d kept), purge writes tombstone, purge removes attachment files, default lists exclude trashed.
- **v0.9** (`search/`): 4 renamed existing + `FilterSpec::where_clause` executed against seeded DB, `keyword_search` title+body, `materialize_in_order` preserves fused rank, `list_timeline_core` cursor pagination desc (D5), search-history dedupe+cap.
- **v0.10** (`objects.rs`, `pairing.rs`, `backup.rs`): `list_since_core` includes soft-deleted (D7/ADR-0014), exclusive-ascending-capped cursor, `upsert_object_core` idempotent retry + LWW older-loses (D8), patch bumps `modified_at` (D11), `generate_token` format, `prune_snapshots` retention + date math. **Deliberately untested**: axum handlers/auth middleware (need live `AppHandle`; HTTP surface already covered by `scripts/api-smoke.ps1`) — recorded in docs/records/KNOWN_ISSUES.md.
- **v0.11** (`apps/mobile` `jest`/`jest-expo`, added later per the same conventions as above): pure-logic seams only — `flattenTiptap`, `wrapPlainText`, `unsupportedContentReasons`, `bucketTimeline`, `uuidv7`'s RFC 9562 byte layout. DB layer (`op-sqlite`), API client, and sync engine deliberately untested (native-bound, heavy mocking for shallow payoff) — `docs/records/mobile_test.md`'s manual checklist covers them instead. `scripts/run-tests.ts` extended to also run+parse `apps/mobile`'s `jest --json` output.
- **v0.12** (Rust: `commands/objects.rs`, `jobs/mod.rs`, `sync/mod.rs`; mobile `jest`): `upsert_object_core`'s mobile-draft field/tag apply + the desktop-wins-on-conflict guard, `enqueue_enrichment`'s mobile_draft re-run vs. skip-when-desktop-enriched, `normalize_tag` kebab-case; mobile's `parseStage`/`nextStageOnFailure` (the transcribe→mold retry state machine) and `parseMold` (defensive JSON repair on molding output, isolated into its own no-native-imports module specifically so it could be tested). Same DB/native-module/sync-engine exclusions as v0.11, extended to any module with a top-level `llama.rn`/`whisper.rn` import (`transcription.ts`, `molding.ts`).
- **v1.0**: N/A (doesn't exist yet) — documented, no placeholder files.

### 4. Doc updates (same session, per repo convention)

- `CLAUDE.md`: "Testing" subsection — `bun run test` entry point + docs/records/Errors_Test.md behavior, `v<maj>_<min>_` naming rule, per-phase filter, N/A phases, HTTP = api-smoke.ps1.
- `docs/records/user_test.md`: short "Run the automated tests" step in §3/§6 area.
- `docs/records/KNOWN_ISSUES.md`: untested-by-design surfaces (axum middleware, model-dependent drain paths).
- `ROADMAP.md`: one header line noting phase plans now have phase-prefixed unit tests.

## Execution order

1. Infra (test_support, runner script, package.json, docs/records/Errors_Test.md header, rename 5 existing tests) → verify runner end-to-end.
2. v0.1–v0.4 Rust + v0.2 TS (incl. `list_objects_core`, canvas cores).
3. v0.5–v0.8 (incl. tags cores, `reconcile_wikilinks_core`).
4. v0.8.5–v0.10 + doc sweep.

TDD loop within each phase: one test red → confirm it fails for the right reason → green (for existing behavior, red step = verify test actually exercises the seam, e.g. by asserting the true expected value from the plan doc, not from reading the code's output).

## Verification

1. `bun run test` on clean tree → exit 0, both suites run, nothing appended to `docs/records/Errors_Test.md`.
2. Temporarily break one Rust + one TS assertion → exit non-zero, exactly 2 entries appended with correct `[v0.x]` tags + error excerpts; revert.
3. `cargo test --lib v0_8_5_ --manifest-path apps/desktop/src-tauri/Cargo.toml` runs only trash tests (3-segment prefix works).
4. `bun run typecheck` clean and `cargo check` clean after `_core` extractions (`invoke_handler` list untouched).