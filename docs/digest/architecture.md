# Architecture — the short version

Canonical: `IMPLEMENTATION_PLAN.md` (883 lines, and the schema comments there are worth
reading before you touch a column). This page is the map, not the territory. Refreshed
2026-09-24 against v0.30.4; re-checked 2026-09-26 against v0.30.10: no migration, table or
HTTP route has changed since (still 18 desktop migrations, 10 mobile, 101 IPC commands).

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
Insights and an axum HTTP server the phone calls. There is no cloud tier and no middle box.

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

Plain REST/JSON over Tailscale, with a LAN fallback. Everything except `POST /pair`
requires a token and filters `revoked_at IS NULL`.

```
GET    /health                     -> ok, vaultId, version, serverTime, pendingJobs, lanFallbackEnabled, desktopName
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

Every 401 carries `x-tesseract-vault-id` (v0.30.2), so a phone can tell "my Vault revoked me"
from "a different Vault is on this address" — and only the former unpairs it. The
command channel is a **blocking GET on purpose** — React Native has no `EventSource`, and a
WebSocket would need its own pinning path outside whatever v0.22 eventually builds.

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
`allowLanFallback` (**false** since v0.24.11 — corrected here 2026-09-15, this line said
`true`), `allowPrivateLinkPreviews` (false, ADR-0039), `backupRetention` (3), `theme`,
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

There is no `apiToken` any more — a credential is a `devices` row (ADR-0032). And there is
deliberately **no** launch-at-startup field: OS state lives in the OS (ADR-0026).
