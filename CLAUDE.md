# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Always use the /homonid skill in every chat of this repository (for all responses).

## What this repository is

Tesseract: a personal knowledge system (note-taking + infinite canvas + filing system + knowledge graph, "digital brain"). Single-user Vaults, no collaboration. The docs (`CONTEXT.md`, `docs/adr/`, `IMPLEMENTATION_PLAN.md`) were written first and remain canonical, but the repo is no longer documentation-only: `apps/desktop` (Tauri + React/TS + Rust core) is built through **v0.12** (small desktop-side changes for the mobile voice-memo pipeline; the desktop's own last full phase is still v0.10), and `apps/mobile` (Expo/React Native, forked from Diktafone's build plumbing) is built through **v0.12** (Voice Memo pipeline end-to-end) — both compile clean per `ROADMAP.md`'s checkboxes. See `KNOWN_ISSUES.md` for what's built-but-hardware/GUI-unverified per phase, `user_test.md` for the desktop manual verification checklist, and `mobile_test.md` for the mobile one. No Android device/emulator was attached in the environment v0.11/v0.12 were built in — see `KNOWN_ISSUES.md` §v0.11/§v0.12 for exactly what that leaves unverified.

## Document architecture

The four document layers, and how they relate:

- **`CONTEXT.md`** — the domain language. Defines every term (Object, Canvas, Inbox, Collection, Primary Collection, Pinning, Sync, Insights, Capture Stream, Vault, ...) with explicit "avoid" synonyms. Use these terms exactly; they resolve real ambiguities (e.g. Sync mutates, Insights only suggests; a Folder and a Canvas box are both renderings of a Collection).
- **`docs/adr/`** — 14 numbered ADRs settling architectural tradeoffs (atomicity boundary, pinning, sync/insights split, fixed Object Type enum, Tauri + thin Rust core, Expo mobile, SQLite everywhere, no Docker, laptop-only backend for v1, trash with tombstones, ...).
- **`ROADMAP.md`** — the phased build tracker, v0.1 → v1.0, dependency-ordered with checkboxes and exit criteria per phase. This file is the progress tracker; check items off as they're completed.
- **`IMPLEMENTATION_PLAN.md`** — the "how": monorepo layout (Bun workspaces, `apps/desktop` Tauri + React/TS with Rust core, `apps/mobile` Expo forked from Diktafone, `packages/shared` for types/API contract) and the **canonical SQLite schema**. Every phase builds on this schema; it must never be contradicted, only amended.
- **`docs/plans/`** — one detailed plan per version (`v0.1-foundations.md` ... `v1.0-polish.md`), written to be handed to a coding agent and executed standalone. Template: goal/exit criteria, prereqs, scope in/out with ADR citations, decision tables, work breakdown, migrations, risks, verification script.

## Rules for working here

- **Don't re-derive settled decisions.** If CONTEXT.md defines a term or an ADR settles a tradeoff, treat it as fixed. If you hit a genuine gap the docs don't cover, flag it to the user rather than silently improvising — several ADRs exist because the naive default was wrong.
- **Keep IMPLEMENTATION_PLAN.md in sync.** Its schema and API surface are canonical. Any schema/API change discovered while planning or implementing must be amended there in the same session, or the docs drift.
- **New version plans follow the existing template** in `docs/plans/`. Batch genuinely user-level decisions into a single AskUserQuestion with a "(Recommended)" first option.
- **Update ROADMAP.md checkboxes** when phase items are completed.

## Theming — one palette, both apps (ADR-0017)

- **Colors live in `packages/shared/src/tokens.ts` and nowhere else.** After editing it run **`bun run tokens`**, which regenerates `apps/desktop/src/styles/tokens.css` (oklch, `:root` + `.dark`), `apps/mobile/src/styles/tokens.css` (hex, `:root` + a `prefers-color-scheme` media query), and the marked boot-style block in `apps/desktop/index.html`. Those three are **generated — never edit them by hand**; `bun run tokens:check` fails if they're stale and is worth running before a release.
- **Never hardcode a hex color in a component.** Desktop: `var(--token)` or a Tailwind utility. Mobile: a Tailwind utility, or `useTokens()` (`src/hooks/use-tokens.ts`) where a raw string is unavoidable — Ionicons `color`, `shadowColor`, tentap's editor theme. React Native can't read a CSS var from JS, which is exactly why the palette is TS and not CSS.
- The two apps need different generated output because they flip to dark differently: desktop toggles a `.dark` class on `<html>` (`src/lib/theme.ts`; config.json `theme` is source of truth, localStorage `tesseract-theme` is the boot mirror read by index.html's no-flash script), mobile matches `prefers-color-scheme`, forced via `Appearance.setColorScheme` (`src/lib/theme-preference.tsx`).
- **Fonts are deliberately NOT shared** — desktop bundles Geist, mobile uses platform system fonts; each app's `global.css` owns its font tokens.
- The palette is shadcn's names + Tesseract extras (`--warn`, `--success`, `--accent-subtle`, `--accent-text`, `--board-dot`, `--code-bg`, `--box-fill`, `--overlay`, ...) that `board.css`/`editor.css`/`folders.css`/`rail.css` depend on — don't drop one when restyling.

## Desktop UI conventions (post-v0.12 UI overhaul)

- **Components:** interactive primitives are shadcn/ui (vendored in `src/components/ui/`, Tailwind v4 via `@tailwindcss/vite`) — Dialog, ContextMenu, DropdownMenu, Command, Sonner (`toast()` from `"sonner"`, one `<Toaster>` in App.tsx), Tabs, Switch, ToggleGroup, Button. Icons are `lucide-react` only (no emoji); Object-type icons go through `src/components/TypeIcon.tsx` — never re-create a per-screen glyph map.
- **Tailwind scope is deliberately partial:** `editor.css` (ProseMirror-generated DOM) and `board.css` (canvas-positioned cards/boxes) stay plain CSS on tokens; screen-level layout inline styles are fine and stay. Don't "finish" a Tailwind migration mechanically — see KNOWN_ISSUES.md § "UI overhaul".
- **Fonts:** Geist Sans/Mono, bundled woff2 in `src/assets/fonts/` (`--font-ui`/`--font-mono`), declared in `global.css` — no CDN fonts anywhere (local-only rule).
- `src/components/ui/sonner.tsx` is edited to use `useResolvedTheme()` instead of `next-themes` — re-apply if a future `shadcn add sonner` overwrites it.

## Testing

- **`bun run test`** runs everything (`cargo test --lib` in `apps/desktop/src-tauri` + `bun test` over **`apps/desktop` and `packages/shared`** + `jest` in `apps/mobile`) and appends any failures to repo-root `Errors_Test.md` for later triage. The bun half runs from the repo root over both dirs, not `--cwd apps/desktop` — `packages/shared` has its own tests now (`oklch.test.ts`) and would otherwise be silently outside the suite. Bare `bun test`/`cargo test`/`jest` bypass the error log — use `bun run test` as the entry point. `bun run test:rust` / `bun run test:ts` / `bun run test:mobile` run one suite alone.
- Every test name/title is prefixed with the version phase it verifies: Rust fns `v0_1_...` .. `v0_8_5_...` .. `v0_10_...` .. `v0_12_...`; TS test titles (both `apps/desktop`'s `bun test` and `apps/mobile`'s `jest`) start `v0_2 ...` (space, not underscore). This gives free per-phase filtering: `cargo test --lib v0_4_` or `cargo test --lib v0_8_5_`.
- Tests are inline `#[cfg(test)] mod tests` next to the code they cover (matches the existing house style), using `test_support::TestVault` for a real migrated temp SQLite DB — no Tauri runtime, no AI models. Embeddings are seeded directly via `test_support::seed_embedding`/`embedding_vec`, never through the embedder subprocess.
- **v0.11/v0.12 mobile is unit-tested at its pure-logic seams only** (`apps/mobile`'s `jest`/`jest-expo`, e.g. `src/db/flatten.test.ts`, `src/lib/timeline-buckets.test.ts`, `src/ai/pipelineStage.test.ts`, `src/ai/moldParse.test.ts` — TDD skill's mocking guidance: mock only true system boundaries like `expo-crypto`'s randomness, never internal collaborators). The DB layer (`op-sqlite`, JSI-native), API client, sync engine, and any module with a top-level native import (`whisper.rn`/`llama.rn` — `transcription.ts`, `molding.ts`, `extraction.ts`) are **not** unit-tested — they'd need heavy native-module mocking for shallow payoff; verified instead via `mobile_test.md`'s manual checklist. Pure logic that would otherwise be trapped inside a native-importing module (e.g. `molding.ts`'s JSON-repair parsing) is deliberately isolated into its own no-native-imports file (`moldParse.ts`) specifically so it CAN be unit-tested — do that split again next time the same situation comes up. `v1.0` (polish) still has no unit tests — that phase doesn't exist yet.
- The v0.10 HTTP surface (axum handlers/auth middleware) is deliberately untested here — those need a live `AppHandle`; use `scripts/api-smoke.ps1` instead.
- If setting up Jest for a new Expo/RN package in this monorepo again: bun's flattened `node_modules/.bun/@scope+pkg@version+hash/` layout breaks `@react-native/jest-preset`'s default `transformIgnorePatterns` regex (assumes npm/yarn's nested layout) — set `transformIgnorePatterns: []` in `jest.config.js`. Also needs an explicit `babel.config.js` (Metro doesn't need one, but `babel-jest` does) and `"types": ["jest"]` in `tsconfig.json` (auto-discovery of `@types/jest` didn't work reliably here).

## Planned architecture (once code exists)

- Bun workspaces monorepo; desktop is Tauri (React/TypeScript UI, thin Rust core owning SQLite); mobile is Expo/React Native with `op-sqlite`, `llama.rn`, `whisper.rn` reused from the Diktafone project.
- SQLite everywhere: one `objects` table for all 14 fixed Object Types plus per-type extension tables; `sqlite-vec` for embeddings; FTS5 for keyword search; soft-delete via `deleted_at` + tombstones. IDs are UUIDv7.
- AI is local-only and slot-based (embedding / generative / captioning / transcription slots with swappable models): EmbeddingGemma + SigLIP2 for embeddings, Qwen3 via `llama-server` for generation, Moondream2/SmolVLM2 for captioning. Sync clustering (v0.4) uses embeddings + classical ML only — no generative model in the classification path.
- No server: the desktop app is the backend (laptop-only for v1), exposing a local REST API that mobile calls over Tailscale/LAN. No Docker.
