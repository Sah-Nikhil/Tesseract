# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Always use the /homonid skill in every chat of this repository (for all responses).

## What this repository is

Tesseract: a personal knowledge system (note-taking + infinite canvas + filing system + knowledge graph, "digital brain"). Single-user Vaults, no collaboration. `CONTEXT.md`, `docs/adr/` and `IMPLEMENTATION_PLAN.md` were written first and remain canonical; the repo is no longer documentation-only.

**Where the build is up to lives in `ROADMAP.md`** — one checkbox section per version, newest last. Read its last two or three sections at the start of a session. Do not restate that history in this file: it grows every release, and this file is loaded into every conversation in the repo.

**There are two version counters and they are deliberately different.** A **working-tree version** (v0.21, v0.22, …) is what `ROADMAP.md`, `KNOWN_ISSUES.md`, `docs/plans/`, `user_test.md` and `mobile_test.md` mean — the build-plan phase. A **release version** (0.6.0 today) is what ships: `apps/desktop/package.json`, `tauri.conf.json`, `Cargo.toml`, `apps/mobile/package.json`, `app.json`, `releases/`, all synced by `bun run bump`. They advance independently, so `v0.6` means "Relationships & Knowledge Graph" in `ROADMAP.md` and "the build a user installed" in `releases/`. Never infer one from the other, and never `bun run bump` to a working-tree number — see `releases-master.md` § The two counters.

## Verification is the standing risk here

- **The verification waterline is working-tree v0.20.6.** Everything up to and including it shipped in **release 0.6.0** (commit `4331e3f`, 2026-08-02) or earlier, and those releases have run on real hardware — desktop and Android — and been used daily. Anything **after** v0.20.6 has never run anywhere: v0.20.7, v0.20.8 and v0.21/v0.21.1 all landed 2026-08-05, three days past that release. (Two counters — see the release-version note above. Release 0.6.0 contains working-tree v0.20.6, and the numbers are unrelated.)
- **Below the waterline means "used", not "checked".** No phase was ever worked through against `user_test.md` / `mobile_test.md` section by section — the builds were daily-driven, which exercises what a person happens to use and nothing else. So `KNOWN_ISSUES.md`'s per-feature 🔍 rows still stand even for shipped phases: a backfill, a failure path or a screen that never came up in normal use is exactly as unverified as it was. What daily driving does settle is that the app launches, syncs and holds together. Don't upgrade a 🔍 row to verified on release history alone.
- **v0.21 rewrote how a phone authenticates (ADR-0032), and none of it has met real hardware.** The QR carries a short-lived single-use Pairing Code instead of a token; a phone is a revocable `devices` row; `POST /pair` is the app's only unauthenticated route and blocks on a desktop approval dialog. Two things to hold onto before touching it: **hashing the tokens protects the database, not the wire** — the local-network fallback is still cleartext while `allowLanFallback` is on (default), which is v0.22's job — and **every auth lookup must filter `revoked_at IS NULL`**, because a query that forgets silently re-authenticates every device ever revoked.
- **A green suite has certified a wrong feature three times** — box layout took v0.18.4, v0.19 and v0.19.1 (ADR-0023's Revisions). Tests here settle arithmetic, not judgement. State plainly what you verified and what you did not.
- `user_test.md` is the desktop manual checklist, `mobile_test.md` the mobile one — add a section per version; that is where a claim actually gets settled.
- **Android runs on real hardware every release, but only up to the waterline.** The APK ships in each release and gets installed and used; what has *never* been on a device is the mobile work above v0.20.6 — v0.20.7/v0.20.8's routing rewrite and v0.21's pairing. (This line used to read "no Android device has been attached since v0.11", which was wrong and was quietly inflating every risk estimate made in this repo.) There is still no emulator in CI, and `apps/mobile`'s DB/API/sync layers remain outside the jest suite by policy.

## Document architecture

The four document layers, and how they relate:

- **`CONTEXT.md`** — the domain language. Defines every term (Object, Canvas, Inbox, Collection, Primary Collection, Pinning, Placement, Sync, Insights, Capture Stream, Vault, ...) with explicit "avoid" synonyms. Use these terms exactly; they resolve real ambiguities (e.g. Sync mutates, Insights only suggests; a Folder and a Canvas box are both renderings of a Collection).
- **`docs/adr/`** — 31 numbered ADRs settling architectural tradeoffs (atomicity boundary, pinning, sync/insights split, fixed Object Type enum, Tauri + thin Rust core, Expo mobile, SQLite everywhere, no Docker, laptop-only backend for v1, trash with tombstones, one generated palette, auto-update, macOS CI build, Custom Canvas, cached link previews, ...). **ADR-0021 is still reserved** for v0.17’s unbuilt sub-phase (b) ink overlay — don’t reuse that number; **0032 is the highest written; 0033 is reserved (v0.22 transport) and 0034 is reserved (v0.23 — a mobile draft is a title, not an enrichment), so the next free number is 0035.** ADR-0022 (link previews are cached, not embedded), ADR-0023 (a box owns its layout; placement is separate from pinning), ADR-0024 (filing is not pinning), ADR-0025 (a model slot owns its process, not a port), ADR-0026 (OS state lives in the OS, app behaviour lives in config) ADR-0027 (a deleted capture leaves a Deletion Marker in the Capture Stream), ADR-0028 (the mobile pull cursor is not the edit clock), ADR-0029 (an unaimed card lands under the content, not at the canvas origin), ADR-0030 (a failed background job must say why, and say it unprompted), ADR-0031 (a Collection stamps its name as a Tag when it takes an Object) and ADR-0032 (the pairing code is not the token — a paired phone is a revocable Device, not a shared secret) are written. **ADR-0033 is reserved** for v0.22's transport decision (encrypting the local-network fallback); it is planned in full in `docs/plans/v0.22-encrypted-transport.md` (shape also summarised in ADR-0032's Consequences) — don't re-derive it. **ADR-0034 is reserved** for v0.23's ownership rule — a mobile draft is a *title*, not an enrichment; the desktop owns summary and tags because it owns the tag vocabulary, not because of parameter count. It amends v0.12 D5's stated rationale and is planned in full in `docs/plans/v0.23-mobile-draft-is-a-title.md`.
- **`ROADMAP.md`** — the phased build tracker, v0.1 → v1.0, dependency-ordered with checkboxes and exit criteria per phase. This file is the progress tracker; check items off as they're completed.
- **`IMPLEMENTATION_PLAN.md`** — the "how": monorepo layout (Bun workspaces, `apps/desktop` Tauri + React/TS with Rust core, `apps/mobile` Expo forked from Diktafone, `packages/shared` for types/API contract) and the **canonical SQLite schema**. Every phase builds on this schema; it must never be contradicted, only amended.
- **`docs/plans/`** — one detailed plan per version (`v0.1-foundations.md` ... `v1.0-polish.md`), written to be handed to a coding agent and executed standalone. Template: goal/exit criteria, prereqs, scope in/out with ADR citations, decision tables, work breakdown, migrations, risks, verification script.

## Rules for working here

- **Don't re-derive settled decisions.** If CONTEXT.md defines a term or an ADR settles a tradeoff, treat it as fixed. If you hit a genuine gap the docs don't cover, flag it to the user rather than silently improvising — several ADRs exist because the naive default was wrong.
- **Keep IMPLEMENTATION_PLAN.md in sync.** Its schema and API surface are canonical. Any schema/API change discovered while planning or implementing must be amended there in the same session, or the docs drift.
- **New version plans follow the existing template** in `docs/plans/`. Batch genuinely user-level decisions into a single AskUserQuestion with a "(Recommended)" first option.
- **Update ROADMAP.md checkboxes** when phase items are completed.
- **Never** create worktrees without explicit instructions or permissions.

## Theming — one palette, both apps (ADR-0017)

- **Colors live in `packages/shared/src/tokens.ts` and nowhere else.** After editing it run **`bun run tokens`**, which regenerates `apps/desktop/src/styles/tokens.css` (oklch, `:root` + `.dark`), `apps/mobile/src/styles/tokens.css` (hex, `:root` + a `prefers-color-scheme` media query), and the marked boot-style block in `apps/desktop/index.html`. Those three are **generated — never edit them by hand**; `bun run tokens:check` fails if they're stale and is worth running before a release.
- **Never hardcode a hex color in a component.** Desktop: `var(--token)` or a Tailwind utility. Mobile: a Tailwind utility, or `useTokens()` (`src/hooks/use-tokens.ts`) where a raw string is unavoidable — Ionicons `color`, `shadowColor`, tentap's editor theme. React Native can't read a CSS var from JS, which is exactly why the palette is TS and not CSS.
- The two apps need different generated output because they flip to dark differently: desktop toggles a `.dark` class on `<html>` (`src/lib/theme.ts`; config.json `theme` is source of truth, localStorage `tesseract-theme` is the boot mirror read by index.html's no-flash script), mobile matches `prefers-color-scheme`, forced via `Appearance.setColorScheme` (`src/lib/theme-preference.tsx`).
- **Fonts are deliberately NOT shared** — desktop bundles Geist, mobile uses platform system fonts; each app's `global.css` owns its font tokens.
- The palette is shadcn's names + Tesseract extras (`--warn`, `--success`, `--accent-subtle`, `--accent-text`, `--board-dot`, `--code-bg`, `--box-fill`, `--overlay`, ...) that `board.css`/`editor.css`/`folders.css`/`rail.css` depend on — don't drop one when restyling.
## Per-directory guidance (loads on demand)

App-specific conventions live next to the code they govern and load only when you
work under that directory. If you are planning across both apps without opening a
file, read the relevant one first:

- **`apps/desktop/CLAUDE.md`** — desktop UI conventions (shadcn primitives, no native `<select>`, the Inspector layout kit, CanvasSurface, the route stack, the six `openObject` branches, spawn placement, link capture, partial Tailwind scope) and v0.19.7's tray / autostart rules.
- **`apps/desktop/src-tauri/CLAUDE.md`** — the AI job pipeline's four guards (vec0 conflict clauses, per-job failure handling, the model supervisor, RAII flags), Sync's mean-centred vector space, and the migration FK trap.
- **`apps/mobile/CLAUDE.md`** — react-native-css's opt-in `className`, the React Compiler's error-level lint rules, the recorder pause/finalise traps, keyboard handling, and mobile's jest setup.

## Testing

- **`bun run test`** runs everything (`cargo test --lib` in `apps/desktop/src-tauri` + `bun test` over **`apps/desktop` and `packages/shared`** + `jest` in `apps/mobile`) and appends any failures to repo-root `Errors_Test.md` for later triage. The bun half runs from the repo root over both dirs, not `--cwd apps/desktop` — `packages/shared` has its own tests now (`oklch.test.ts`) and would otherwise be silently outside the suite. Bare `bun test`/`cargo test`/`jest` bypass the error log — use `bun run test` as the entry point. `bun run test:rust` / `bun run test:ts` / `bun run test:mobile` run one suite alone.
- Every test name/title is prefixed with the version phase it verifies: Rust fns `v0_1_...` .. `v0_8_5_...` .. `v0_10_...` .. `v0_12_...`; TS test titles (both `apps/desktop`'s `bun test` and `apps/mobile`'s `jest`) start `v0_2 ...` (space, not underscore). This gives free per-phase filtering: `cargo test --lib v0_4_` or `cargo test --lib v0_8_5_`.
- Per-app testing specifics (the migration FK trap, `TestVault`, the untested axum surface, mobile's jest/`@babel/runtime` layout trap and its pure-seam-only policy) live in the two per-directory files above.
- `v1.0` (polish) still has no unit tests — that phase does not exist yet.
