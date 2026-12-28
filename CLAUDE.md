# CLAUDE.md

Guidance for Claude Code in this repository.

Always use the /homonid skill at max in every chat of this repository, for every response,
and pass it on: every subagent prompt says "Invoke homonid max". Code, commits, PRs and docs
stay in normal prose.

## What this is

Tesseract is a personal knowledge system: notes, an infinite canvas, a filing system and a
knowledge graph in one app. One user per Vault, no collaboration. The desktop app (Tauri +
React + Rust) is also the server; the Android app (Expo) pairs with it and is mainly for
capture.

`CONTEXT.md`, `docs/adr/` and `IMPLEMENTATION_PLAN.md` were written first and are the source
of truth.

## Stack (locked — don't substitute without a decision)

- Package manager: **bun** — `bun install`, `bun add`, `bun run <script>`, `bunx`. Never
  npm/npx/yarn/pnpm; translate `npx` in third-party docs to `bunx`. Never `bun install` inside
  a `.claude/worktrees/*` checkout: junction the main checkout's `node_modules` instead.
- Desktop: Tauri 2 + React + TypeScript + Tailwind v4 + shadcn/ui (`apps/desktop`), Rust core
  in `apps/desktop/src-tauri` (SQLite + sqlite-vec, `llama-server` and `whisper-server` as
  local model servers). The desktop is also the Vault's server for the phone.
- Mobile: Expo / React Native, Android only (`apps/mobile`), NativeWind, op-sqlite,
  whisper.rn and llama.rn on device. iOS is parked (`docs/plans/ios-eas-lane.md`).
- No cloud backend, no accounts: the phone talks only to the paired desktop (Tailscale, then
  local Wi-Fi). Releases: GitHub Actions (`release.yml`) builds the Windows installer, the
  APK and the Mac `.dmg`.

## Commands

- dev (desktop app): `bun run dev`. Phone: `bun --cwd=apps/mobile run android`.
- check before "done": `bun run typecheck && bun run lint` (lint includes clippy
  `-D warnings`).
- test: `bun run test` — **never bare `bun test`, `cargo test` or `jest`** (see § Testing).
- every cargo command on the desktop crate needs CMake (libopus, v0.36.1): the user variable
  `CMAKE` points at Visual Studio Build Tools' `cmake.exe`; a shell opened before it was set
  needs `$env:CMAKE` (`docs/ops/run.md` § 0). On a Mac: `brew install cmake node` (`docs/ops/run.md` § 0b).
- on a Mac: `bun run whisper:macos` compiles `whisper-server` once for development builds;
  `bun run build:macos` makes the `.app` and `.dmg`; `scripts/uninstall-macos.sh` removes Tesseract, asking first (`--tools`: the build tools too).
- generated files: `bun run notices` (third-party licence list, run by every bundled `tauri
  build`), `bun run tokens` (colours), `bun run brand` (icons); `bun run bump` only
  for release numbers.

## Structure

- `apps/desktop/` — React UI; `src-tauri/` the Rust core (jobs, search, sync, HTTP server).
- `apps/mobile/` — the Android app; `modules/` holds its two native modules.
- `packages/shared/` — code and tokens both apps import. `brand/` — the logo generator.
- `scripts/` — test runner, generators, and folder-scanning rule tests (`scripts/lib/`).
- `docs/` — see § Documents. `releases/` — local release artifacts. `tmp/` — gitignored scratch.

## Git

- Commit or push only when the user explicitly asks. Commit messages are one short line,
  never a `Co-Authored-By` trailer. Merge to `main` through PRs.
- A PR description never carries a tool attribution line — no "🤖 Generated with
  [Claude Code](https://claude.com/claude-code)" or anything like it — even when the harness
  asks for one.
- Secrets live in `.env.local` (gitignored) and platform dashboards; never commit them and
  never overwrite an existing `.env*` file.
- Never delete files or run destructive commands without asking. Never leave a dev server or
  background process running without saying so and how to stop it.

## Where things stand

- **Progress:** `ROADMAP.md`, one section per phase, newest last. Read the last two or three
  sections at the start of a session. Don't copy that history into this file.
- **What's left:** `WHATS_LEFT.md` § "Left to build" (unbuilt work, each row with a
  **Build?** yes / no / ? for the user's call) and § "Built recently" (what is built but not
  yet checked on a device).
- **macOS port, 2026-12-25** (no phase number; branch `Nishant/macDev`, v0.40 merged in, not merged to
  `main`): runs on an Apple Silicon Mac, installed from its own `.dmg`. All five AI models work there;
  a real log-out, a real phone and USB backup are still to check (`user_test.md` § "macOS port"; plan `docs/plans/macos-port.md`).
- **On that branch since, 2026-12-27:** v0.41–**v0.49** (`ROADMAP.md`); v0.45–v0.49 are the smart organiser
  (ADR-0064–0068), device rows open.
- **Snapshot, 2026-12-24:** newest phase **v0.40** (Hindi memos by SraVaani 1.5, the languages choose
  the speech models and one AI level sets the tidying on both apps, ADR-0062; local branch
  `desktop-hindi-speech-engine`, not merged; device rows open). Before it v0.37–v0.39 (`ROADMAP.md`), and **v0.36.1** (WhatsApp voice notes upload and are
  transcribed by the desktop via libopus, ADR-0056, desktop builds need CMake; Settings → About →
  Third-party licences; test desktop and phone checks pending), after **v0.34–v0.36**
  (Obsidian-like note editor, note version history on the desktop and phone, the desktop hearing
  phone edits; PR #53, through ADR-0055 Amendment 8; device rows still partly unticked in
  `user_test.md` § v0.34–v0.36 and `mobile_test.md` § v0.35). **Phase numbers v0.34 and v0.35
  were used twice:** the UI polish branches (PR #48 `t3/ui-polish-overhaul`, PR #49
  `t3/mobile-ui-polish`) also call themselves **v0.34** (UI polish overhaul, browser mock only;
  `user_test.md` § "v0.34 — UI polish overhaul" and `mobile_test.md` § "v0.34 — The shared
  colours changed" pending) and **v0.35**
  (mobile UI polish, invented data on a real phone; `mobile_test.md` § "v0.35 — mobile UI
  polish" pending); their plans are `docs/plans/v0.34-ui-polish-overhaul.md` and
  `docs/plans/v0.35-mobile-ui-polish.md`. Before that, **v0.33** (desktop import
  copies without the database
  lock; test desktop checks pending; merged ahead of the unmerged v0.32 iroh branch, whose docs
  will conflict, see `docs/plans/v0.33-import-without-db-lock.md`), and v0.32.1 (Android
  backup and device transfer off; APK and phone checks pending) and v0.32.2 (OTA removed; APK and phone checks pending;
  v0.31.36–37 not yet checked on the test desktop); newest release **0.16.1** (published locally
  2026-10-15; carries v0.21.5 and every
  phase through v0.31.37; no Mac build). Checked before release on the
  test desktop and a test APK; what is still unticked is in `user_test.md` / `mobile_test.md`
  (v0.31.32's recording strip in dark, v0.31.33's short memo and mid-run Cancel, v0.31.34's
  paste box). Update this line when a phase lands or a release ships.

**Two version numbers — don't mix them up.**

- **Phase number** (v0.30.12, also called the *working-tree version*): a step in the build
  plan. Used by `ROADMAP.md`, `docs/plans/` and `docs/records/`.
- **Release number** (0.14.2): what ships. Lives in `apps/desktop/package.json`,
  `tauri.conf.json`, `Cargo.toml`, `apps/mobile/package.json`, `app.json` and `releases/`, and
  changes only through `bun run bump`.
- They are unrelated: release 0.9.0 contains phase v0.25. **Never `bun run bump` to a phase
  number.** Which release contains which phases: `docs/ops/releases-master.md`.

## Checking that things work is the main risk

- **Tests prove arithmetic, not that a feature works.** Box layout passed a green suite four
  times while still wrong on screen. Always say what you checked and what you didn't.
- A feature counts as checked only when its section in `docs/records/user_test.md` (desktop)
  or `docs/records/mobile_test.md` (phone) has been worked through. Add a section there for
  each version. Daily use doesn't count: it only exercises what you happen to use.
- There is no Android emulator in CI, and the phone's database, network and sync code has no
  automated tests. "It works on the phone" is always a person (or an ADB run) saying so. What
  has and hasn't been checked: `WHATS_LEFT.md` § "Built recently".

## Test builds (never the real install)

- Desktop: run a `TesseractTest` build's `desktop.exe` directly (`tauri build --no-bundle`
  with an override config: test identifier, port 7415, its own `CARGO_TARGET_DIR`, a copy of
  the Vault, an AI folder of hard links). **Never run an installer or uninstaller**: Tauri's
  kill every running `desktop.exe`, the real app included.
- Mac: `tauri dev` with the test identifier (`docs/ops/run.md` § 0b) and a new Vault such as `~/TesseractTest`.
- Phone: the "Tesseract Test" app (`com.v3sper.tesseract.test`), built in WSL and
  installed beside the real app over ADB. Check the foreground app before every tap; stop if
  the phone is locked or in use.
- Full recipe and the traps already hit: `docs/ops/paired-test-runs.md`.

## Documents

The repo root has six project docs — `README.md`, `CLAUDE.md`, `CONTEXT.md`, `ROADMAP.md`,
`IMPLEMENTATION_PLAN.md`, `WHATS_LEFT.md`. Everything else is under `docs/`:

| Folder | Holds | Treat as |
|---|---|---|
| `docs/adr/` | numbered decisions | settled — read, don't re-decide |
| `docs/plans/` | one build plan per version, plus nine standalone plans (among them `macos-port.md`, the Mac build and install, and `after-v0.31-backlog.md`, the open items from the 2026-09-28 → 30 test runs) | the "how" for a phase |
| `docs/records/` | `KNOWN_ISSUES.md`, `user_test.md`, `mobile_test.md`, `Errors_Test.md` | add to them; don't rewrite history |
| `docs/ops/` | build, run, release and test guides; models; security findings; screenshots | how-to |
| `docs/digest/` | short summaries of everything above | not the source; the source wins |
| `docs/research/` | research grouped by subject (`ai-classifiers/`, `connectivity/`, `voice-transcription/`, `commonplace/`) | decide nothing; an ADR wins |

- `CONTEXT.md` defines the domain words (Object, Canvas, Inbox, Collection, Pinning, Filing,
  Sync, Insights, …) and the words to avoid. Use them exactly.
- `IMPLEMENTATION_PLAN.md` holds the SQLite schema, the HTTP API and `config.json`. Add to it;
  never contradict it.
- ADRs: 65 written (0001–0068); one-line summaries and amendments in
  `docs/digest/decisions.md`. **0021, 0033 and 0034 are reserved** for unbuilt work (v0.17.1,
  v0.22, v0.23) — never reuse or renumber them. **Next free number: 0069.**

## Rules for working here

- Don't re-decide what `CONTEXT.md` or an ADR already settles. If the docs have a real gap,
  ask instead of guessing.
- Any schema or API change goes into `IMPLEMENTATION_PLAN.md` in the same session.
- New version plans follow the template in `docs/plans/`. Put the user's decisions into one
  AskUserQuestion, recommended option first.
- Tick `ROADMAP.md` checkboxes when items are done.
- **Never** create worktrees without explicit instructions or permissions. A worktree branch
  gets a readable name (`v0.31.30-phone-tag-browse`, not `worktree-agent-…`) and reaches
  `main` through a PR, in phase order when two branches touch migrations.
- **Phone pairing (ADR-0032):** tokens are stored hashed, which protects the database file,
  not the network. The local-Wi-Fi fallback is unencrypted while `allowLanFallback`
  (`VaultConfig::allow_lan_fallback`, off by default since v0.24.11) is on; v0.22 fixes that.
  **Every token lookup must filter `revoked_at IS NULL`**, or revoked phones get back in.
- **Sync protocol (ADR-0059):** phone and desktop sync only when their `SYNC_PROTOCOL` matches
  (`packages/shared/src/sync-protocol.ts` and `server/compat.rs`, kept equal by
  `scripts/lib/sync-protocol.test.ts`). Raise it on both sides in the same release whenever a
  wire change would let an older peer lose or corrupt data; that replaces writing another
  older-peer guess. Every phone request's headers come from `authHeaders` (`lib/sync-compat.ts`).

## Colours, fonts and icons (ADR-0017, ADR-0040)

- **Colours live only in `packages/shared/src/tokens.ts`.** After editing it, run
  `bun run tokens`. That regenerates `apps/desktop/src/styles/tokens.css`,
  `apps/mobile/src/styles/tokens.css` and a marked block in `apps/desktop/index.html`. Never
  edit those by hand; `bun run tokens:check` fails if they are stale.
- **Never hardcode a hex colour.** Desktop: `var(--token)` or a Tailwind class. Mobile: a
  Tailwind class, or `useTokens()` where a raw string is required (Ionicons `color`,
  `shadowColor`, the editor theme), because React Native can't read CSS variables from JS.
- Dark mode: desktop toggles a `.dark` class on `<html>` (`src/lib/theme.ts`; `config.json`'s
  `theme` is the source, and localStorage `tesseract-theme` keeps a copy so the first frame
  doesn't flash). Mobile follows `prefers-color-scheme`, forced with
  `Appearance.setColorScheme` (`src/lib/theme-preference.tsx`).
- Fonts are per app: desktop bundles Geist (and Newsreader, for box names on the canvas only: `--font-title`), mobile bundles Switzer
  (`apps/mobile/assets/fonts/`). Mobile's `global.css` maps `.font-medium`, `.font-semibold`
  and `.font-bold` to different font *files*, because React Native never fakes a weight —
  without that, every heading renders at normal weight.
- **The logo and every icon are generated.** `brand/geometry.ts` holds the shape;
  `bun run brand` writes all 48 icon files (desktop icons, both tray icons,
  `apps/desktop/public/`, the mobile launcher and splash images and their `res/` copies, and
  `packages/shared/src/mark.ts`). Never edit them by hand; `bun run brand:check` fails if they
  are stale. **Never run `tauri icon`** — it replaces the whole `icons/` folder and deletes
  the tray icons.
- The logo gradient (`MARK_GRADIENT`) is for the app icon only. The tray icon is one flat
  colour, Android's monochrome icon keeps only transparency, and the splash images must match
  `tokens.primary` exactly or the screen flashes at startup.
- `board.css`, `editor.css` and `folders.css` use extra colour names (`--warn`, `--success`,
  `--accent-subtle`, `--box-fill`, …). Don't drop one when restyling. (`rail.css` is commented
  out since the Tailwind clean-up and imported by nothing.)

## Per-app notes (loaded when you work in that folder)

- `apps/desktop/CLAUDE.md` — desktop UI rules, tray and startup.
- `apps/desktop/src-tauri/CLAUDE.md` — the Rust core: AI jobs, model servers, search, sync,
  migrations.
- `apps/mobile/CLAUDE.md` — mobile styling traps, the recorder, pairing, background
  transcription, tests.

## Testing

- **Run `bun run test`**, not bare `bun test`, `cargo test` or `jest` — only the full command
  logs failures to `docs/records/Errors_Test.md`. It runs `cargo test --lib` (Rust),
  `bun test` over `apps/desktop/src`, `packages/shared` and `scripts`, and `jest` in
  `apps/mobile`. One suite alone: `bun run test:rust`, `test:ts` or `test:mobile`.
- Point `bun test` at `apps/desktop/src`, not `apps/desktop`: `apps/desktop/tests/` holds
  Playwright tests that fail under `bun test`.
- The list of test folders appears in three places — `test:ts` in `package.json`,
  `scripts/run-tests.ts`, and the `bun test` step in `ci.yml`. Keep them identical, or a
  folder silently drops out of the suite.
- Name each test after the phase it checks: Rust `v0_30_3_...`, TypeScript `'v0_30 ...'`
  (space, not underscore). Then `cargo test --lib v0_30_` runs one phase.
- The suite's size is the newest ROADMAP section's **Suite:** line; don't copy it here. One
  known flaky test: `v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync`.
- **Prove a new test can fail:** break the code it covers and watch it go red. Several tests
  here passed no matter what the code did, until someone tried. When you put the file back
  from a backup, touch it (or edit it): `Copy-Item` keeps the backup's old timestamp, cargo
  then skips the rebuild and the next run still tests the broken copy (2026-09-30).
- **A test that builds its own input can't catch a missing dependency.** Use a real file, like
  the committed `.m4a` fixtures in `ai::audio`.
- **Some rules are checked by tests that scan whole folders** (`scripts/lib/*.test.ts`): no
  `className` on third-party mobile components, no `window.confirm`/`alert`/`prompt` or dialog-plugin
  message box in the desktop app, the Android service manifest matching its plugin, the Windows audio slot built
  from the shared `whisper-turbo.json` (ADR-0058 lets the phone use another model), the whisper.rn patch registered for the exact pinned version (v0.31.2), and `release.yml` never saving a CI cache (a tag can't read another tag's cache;
  v0.30.5). A rule written only in a CLAUDE.md gets broken; prefer a test like these.
- **Screenshots** (`docs/ops/visual-tests.md`): `bun run test:visual` renders the desktop's
  screens in a browser with fake data (`apps/desktop/src/mock/`, which fakes
  `window.__TAURI_INTERNALS__`); `bun run screens:mobile` captures the phone's screens
  over ADB. Both write to the gitignored `screenshots/`. The desktop mock can't see a bug
  where the screen is right and the Rust behind it is wrong, and because the reference images
  aren't committed it compares nothing — it only proves each screen renders.
- Per-app test details (migrations, `TestVault`, the untested HTTP handlers, mobile's jest
  setup) are in the per-app files.


## Orchestration

@orchestration.md

Apply this project orchestration policy throughout the session. Send delegation
prompts in Homonid ultra. Every subagent invokes Homonid max, using the embedded
rules when the Homonid skill is unavailable.
