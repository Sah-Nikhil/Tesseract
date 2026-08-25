# Architecture — the short version

Canonical: `IMPLEMENTATION_PLAN.md` (793 lines, and the schema comments there are worth
reading before you touch a column). This page is the map, not the territory.

## Layout

```
tesseract/                    Bun workspaces, no Nx/Turborepo
├── apps/desktop/             Tauri — React/TS UI + src-tauri/ Rust core (ADR-0010)
├── apps/mobile/              Expo/RN, forked from Diktafone (ADR-0011)
├── packages/shared/          schema.ts · api.ts · tokens.ts · oklch.ts · duration.ts · link-capture.ts
└── scripts/                  gen-tokens · bump-version · run-tests · release-* · local-release.ps1 · api-smoke.ps1
```

Three things live in `packages/shared` because two apps must not disagree about them: the
**colour palette** (ADR-0017 — run `bun run tokens` after editing, never hand-edit the
generated CSS), the **API contract**, and **what counts as a link** (`parseLinkCapture`).

Commands: `bun run dev` · `bun run typecheck && bun run lint` · `bun run test` ·
`bun run tokens` / `tokens:check` · `bun run brand` / `brand:check` ·
`bun run bump <version>` · `bun run release`.

## The two ends

**Desktop is the backend** (ADR-0009). The Rust core owns SQLite, the AI job queue, Sync,
Insights and an axum HTTP server the phone calls. There is no cloud tier and no middle box.

**Mobile is a capture device** with its own SQLite mirror, its own on-device Whisper/Qwen
pipeline for voice memos, and a pull/push sync loop. It never runs the clustering.

## Data — 21 tables

| Group | Tables |
|---|---|
| Core | `objects`, `object_ext_task`, `object_ext_contact`, `object_ext_canvas`, `attachments` |
| Vocabulary | `tags`, `object_tags`, `object_tag_optouts` |
| Grouping | `collections`, `canvases` |
| Search | `fts_objects` (FTS5, external-content over `objects`), `search_canvas_members`, `search_history` |
| Graph | `relationships`, `insights` |
| AI | `object_embeddings_text`, `object_embeddings_image`, `tag_embeddings` (all `vec0`), `sync_jobs` |
| Lifecycle | `object_tombstones` |
| Pairing | `devices` |

16 migrations, `0001_init` → `0016_box_layout_lock`. Two clocks on `objects` matter and are not
interchangeable: **`modified_at` is the content clock**, **`synced_at` is the sync
watermark**, and the mobile pull reads `MAX(modified_at, synced_at)` — never either alone
(ADR-0028). An expression index is built on exactly that string.

## HTTP contract (`packages/shared/src/api.ts`)

Plain REST/JSON over Tailscale, with a LAN fallback. Everything except `POST /pair`
requires a token and filters `revoked_at IS NULL`.

```
GET    /health                     -> ok, vaultId, version, serverTime, pendingJobs, lanFallbackEnabled
GET    /objects?since=&sinceId=    -> a page + a composite (watermark, id) cursor
POST   /objects                    -> create from the phone
GET/PUT /attachments/:id           -> raw file (upload buffered, ~200MB cap)
GET    /tags · GET/POST/DELETE /objects/:id/tags
GET    /objects/:id/relationships  -> read-only on mobile
POST   /sync/run                   -> trigger a desktop Sync pass
GET    /search?q=&limit=           -> { ids, mode } — v0.25, ADR-0037
POST   /pair                       -> the only unauthenticated route; blocks on a desktop Approve
```

`GET /search` returns **ranked ids and nothing else** — no titles, no snippets, no
content. The phone already holds the Objects; it materialises rows from its own SQLite,
and silently skips an id it hasn't pulled yet.

## AI

Three `llama-server` slots — **embedding**, **generative**, **captioning** — plus SigLIP2
image embeddings. Every one is spawned by `models_host::supervisor::LlamaServer` and never
by hand (ADR-0025): a configured port is a *preference*, the readiness loop calls
`try_wait()` before probing `/health`, and `sweep_orphans` reaps leftovers at startup.

Work is a queue in `sync_jobs`, drained opportunistically. A job is finished only by
`jobs::mark`, which takes a `Result` so a failure cannot be recorded without its reason
(ADR-0030). Sync compares vectors in **mean-centred** space; search compares in **raw**
space, and document↔tag-name comparison stays raw deliberately.

## Config (`config.json`, beside the Vault — never synced, never versioned)

`vaultPath`, `vaultId`, `serverEnabled`, `serverPort` (7414), `maxDevices` (2),
`allowLanFallback` (true), `backupRetention` (3), `theme`, `fetchLinkPreviews`,
`suggestTagsForFiled`, `importTagKeys`, `aiDataDir`, `shortcuts` (overrides only).

There is no `apiToken` any more — a credential is a `devices` row (ADR-0032). And there is
deliberately **no** launch-at-startup field: OS state lives in the OS (ADR-0026).
