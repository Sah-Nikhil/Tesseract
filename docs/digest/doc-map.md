# Doc map — which file owns what

**Five markdown files at the repo root and five `docs/` trees**, ~1.2MB. This is what each
one is *for*, so you can skip the rest.

**Reorganized 2026-09-15.** Until then, twelve more markdown files sat at the root; they now
live in `docs/records/` (the working records) and `docs/ops/` (the operational docs). Only
their paths changed. [`../README.md`](../README.md) is the index of the new tree.

## Canonical — these win any disagreement

| File | Size | Owns | Read it when |
|---|---|---|---|
| `CONTEXT.md` | 199 lines | The domain language, with "avoid" synonyms per term | Before naming anything, or when two words seem interchangeable |
| `docs/adr/` | 39 files | Settled architectural tradeoffs | Before re-deriving a decision. Three numbers are reserved (0035 was written on 2026-09-15) — see [decisions.md](decisions.md) |
| `IMPLEMENTATION_PLAN.md` | 836 lines | The SQLite schema, the HTTP contract, `config.json` | Before any schema or API change — **and amend it in the same session** |
| `ROADMAP.md` | 3,451 lines | What was built, in order, with exit criteria | Start of a session: read the last two or three sections, not the file |
| `docs/plans/` | 38 files | One standalone, agent-executable plan per version, plus six version-agnostic ones | Starting a version that already has a plan (v0.17.1, v0.21.5, v0.22 and v0.23 all do) |
| `docs/plans/OPEN.md` | — | **What is left to build**, audited against the code | Deciding what to work on next, or when a checkbox and the code disagree |

## Working records — append, never rewrite

| File | Size | Owns |
|---|---|---|
| `docs/records/KNOWN_ISSUES.md` | 1,524 lines | Per-version bug log, with a status legend. Mostly resolved history — the live part is in [open-issues.md](open-issues.md) |
| `docs/records/user_test.md` | 2,270 lines | The **desktop** manual checklist, one section per version |
| `docs/records/mobile_test.md` | 1,592 lines | The **mobile** manual checklist, same shape |
| `docs/records/Errors_Test.md` | short | Append-only automated-test failures, written by `bun run test`. Top line is always the latest run |

The two checklists are where a claim actually gets settled. Neither has ever been worked
through end to end — that is the standing risk this project tracks.

## Operational

| File | Owns |
|---|---|
| `docs/ops/releases-master.md` | The two version counters, and the mode-A/mode-B switch sequences |
| `docs/ops/local_release.md` | The manual/WSL build, step by step, plus its §6 verification checklist |
| `docs/ops/git-release.md` | The CI build, and the Gotchas list (including the three `expo prebuild` traps) |
| `docs/ops/release-flow.md` | The shorter overview of the same |
| `docs/ops/models.md` | Model slots, checkpoints, fallbacks |
| `docs/ops/tests_plan.md` | What the suite covers and what it deliberately does not |
| `docs/ops/run.md` | Running the thing locally |
| `docs/ops/security_findings.md` | The 2026-08-21 assessment's findings and their dispositions (full reports live in the gitignored `strix_runs/`) |

## Instructions to the agent (loaded automatically)

| File | Scope |
|---|---|
| `CLAUDE.md` | Repo-wide: the two counters, the verification waterline, document architecture, theming, testing |
| `apps/desktop/CLAUDE.md` | Desktop UI conventions and the v0.19.7 tray/autostart rules |
| `apps/desktop/src-tauri/CLAUDE.md` | The Rust core: pipeline guards, search, Sync's vector space, migration traps |
| `apps/mobile/CLAUDE.md` | react-native-css, the React Compiler's error-level rules, recorder traps, the splash contract |

The per-directory files load only when working under that directory. Their sharp edges are
collected in [traps.md](traps.md).

## Reading order for a newcomer

1. `README.md` — what the product is
2. [glossary.md](glossary.md) — then skim `CONTEXT.md` itself
3. [state.md](state.md) — where the build actually is
4. [architecture.md](architecture.md) — then the schema comments in `IMPLEMENTATION_PLAN.md`
5. [traps.md](traps.md) — before writing any code
