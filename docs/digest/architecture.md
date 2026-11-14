# Architecture — the short version

Canonical: `IMPLEMENTATION_PLAN.md` (read the schema comments before changing a column).
This page is a map. Its schema counts below are a 2026-09-26 snapshot and predate v0.32's
migration 0025 and iroh transport. Read the v0.32 amendments in `IMPLEMENTATION_PLAN.md`
and the current Stage B status in `docs/plans/v0.32-iroh-transport.md`.

## Layout

```
tesseract/                    Bun workspaces, no Nx/Turborepo
├── apps/desktop/             Tauri — React/TS UI + src-tauri/ Rust core (ADR-0010)
├── apps/mobile/              Expo/RN, forked from Diktafone (ADR-0011)
├── packages/shared/          schema.ts · api.ts · tokens.ts · oklch.ts · duration.ts · link-capture.ts · mark.ts (generated)
├── brand/                    geometry.ts + build.ts — `bun run brand` writes every icon (ADR-0040)
└── scripts/                  gen-tokens · bump-version · run-tests · release-* · local-*.ps1 · api-smoke.ps1 · lib/ (static tests)
```

Three things live in `packages/shared` because two apps must not disagree about them: the
**colour palette** (ADR-0017 — run `bun run tokens` after editing, never hand-edit the
generated CSS), the **API contract**, and **what counts as a link** (`parseLinkCapture`).

Commands: `bun run dev` · `bun run typecheck && bun run lint` · `bun run test` ·
`bun run tokens` / `tokens:check` · `bun run brand` / `brand:check` ·
`bun run bump <version>` · `bun run release`.

## The two ends

**Desktop is the backend** (ADR-0009). The Rust core owns SQLite, the AI job queue, Sync,
Insights and an axum HTTP server the phone calls over iroh. Test builds use n0's relay for
reachability; a release carrying v0.32 waits for our own relay (ADR-0055).
Draft PR [#46](https://github.com/Sah-Nikhil/Tesseract/pull/46) stays unmerged until that
relay is ready. Local Windows runs passed every `ci.yml` job; hosted Actions jobs did not start.

**Mobile is a capture device** with its own SQLite mirror, its own on-device Whisper/Qwen
pipeline for voice memos, and a pull/push sync loop. It never runs the clustering.

## Data — 22 tables

| Group | Tables |
|---|---|
| Core | `objects`, `object_ext_task`, `object_ext_contact`, `object_ext_canvas`, `object_ext_bookmark`, `attachments` |
| Vocabulary | `tags`, `object_tags`, `object_tag_optouts` |
| Grouping | `collections`, `canvases` |
| Search | `fts_objects` (FTS5, external-content over `objects`), `search_canvas_members`, `search_history` |
| Graph | `relationships`, `insights` |
| AI | `object_embeddings_text`, `object_embeddings_image`, `tag_embeddings` (all `vec0`), `sync_jobs` |
| Lifecycle | `object_tombstones` |
| Pairing | `devices` |

**18 migrations**, `0001_init` → `0018_transcribe_job` (v0.28: `transcribe` joins `sync_jobs.job_type`'s CHECK, which in SQLite means a table rebuild). Mobile keeps its own counter, at **10** since v0.26. Two clocks on `objects` matter and are not
interchangeable: **`modified_at` is the content clock**, **`synced_at` is the sync
watermark**, and the mobile pull reads `MAX(modified_at, synced_at)` — never either alone
(ADR-0028). An expression index is built on exactly that string.

## HTTP contract (`packages/shared/src/api.ts`)

REST/JSON over HTTP/1.1 streams inside iroh QUIC/TLS 1.3. Tailscale is an optional direct
address hint inside iroh; there is no plain HTTP listener or LAN fallback. Every authenticated
request needs the token hash, the paired Device Key and `revoked_at IS NULL`. Unknown keys can
reach only `POST /pair` while a Pairing Code is live.

```
GET    /health                     -> ok, vaultId, version, serverTime, pendingJobs, desktopName, irohAddrs, relayUrl
GET    /objects?since=&sinceId=    -> a page + a composite (watermark, id) cursor
POST   /objects                    -> create from the phone
PATCH  /objects/:id                -> title, content, listPinned, pinned, deleted (LWW, 409 on stale)
GET    /objects/:id/attachments · GET/PUT /attachments/:id   -> raw file (upload buffered, ~200MB cap)
GET    /collections · GET /insights · POST /insights/:id/approve|dismiss · GET /tombstones
GET    /tags · GET/POST/DELETE /objects/:id/tags
GET    /objects/:id/relationships  -> read-only on mobile
POST   /sync/run                   -> trigger a desktop Sync pass
GET    /search?q=&limit=           -> { ids, mode } — v0.25, ADR-0037
POST   /devices/me/sync-report     -> the phone volunteers its own sync state (v0.27, ADR-0042)
GET    /devices/me/commands        -> parks ~25s; the presence signal AND the "Sync now" wire
DELETE /devices/me                 -> the phone disconnects itself (v0.30.3)
POST   /pair                       -> the only unauthenticated route; blocks on a desktop Approve
```

The "another Vault" 401 path remains a safety net but cannot be reached in v0.32: a different
Vault has a different desktop key, so the phone fails the handshake first (D11). A sync run ends
at its first D11 failure and shows that sentence once. The command channel remains a blocking GET.

`GET /search` returns **ranked ids and nothing else** — no titles, no snippets, no
content. The phone already holds the Objects; it materialises rows from its own SQLite,
and silently skips an id it hasn't pulled yet.

## AI

Three `llama-server` slots — **embedding**, **generative**, **captioning** — plus SigLIP2
image embeddings in-process, plus (v0.28, ADR-0044) an **audio** slot running `whisper-server`
with the phone's exact Whisper weights. Every subprocess is spawned by
`models_host::supervisor::LlamaServer` and never by hand (ADR-0025): a configured port is a
*preference*, the readiness loop calls `try_wait()` before each probe (the probe is a
parameter, because whisper-server has no health route), and `sweep_orphans` reaps leftovers
at startup. The two servers live in **separate directories** (`bin/llama`, `bin/whisper`,
v0.28.1), because each ships its own `ggml.dll` and they are not ABI-compatible.

Work is a queue in `sync_jobs`, drained opportunistically. A job is finished only by
`jobs::mark`, which takes a `Result` so a failure cannot be recorded without its reason
(ADR-0030). Sync compares vectors in **mean-centred** space; search compares in **raw**
space, and document↔tag-name comparison stays raw deliberately.

## Config (`config.json`, beside the Vault — never synced, never versioned)

`vaultPath`, `vaultId`, `serverEnabled`, `serverPort` (7414), `maxDevices` (2),
`relayUrl` (n0's relay in v0.32 test builds), `allowPrivateLinkPreviews` (false, ADR-0039),
`backupRetention` (3), `theme`,
`fetchLinkPreviews`, `suggestTagsForFiled`, `importTagKeys`, `aiDataDir`, `shortcuts`
(overrides only), `closeToTray`, `startMinimized`, `notifyJobFailures` (true), and two
one-time flags for the tray prompt and notice.

Since v0.30.2 (ADR-0046) `config.json` is not the only copy: every write also leaves a mirror
at `{vault}\tesseract.config.json` and a pointer in a sibling `%APPDATA%` folder the uninstaller
does not delete, so a reinstall that wipes app data reopens the same Vault with the same
`vaultId`.

An existing `config.json` keeps whatever it already had: `write_config` spells every field
out, so `#[serde(default)]` only ever fires for a field that is missing. **No upgrade was
flipped by that change.**

Old `allowLanFallback` values are ignored; `directConnectionsPromptShown` was retired in v0.32
test builds and is never written. There is no `apiToken` any more — a credential is a `devices`
row (ADR-0032). And there is
deliberately **no** launch-at-startup field: OS state lives in the OS (ADR-0026).
