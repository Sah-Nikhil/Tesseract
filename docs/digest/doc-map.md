# Doc map — which file owns what

Twelve markdown files at the repo root plus two `docs/` trees, ~600KB. This is what each
one is *for*, so you can skip the rest.

## Canonical — these win any disagreement

| File | Size | Owns | Read it when |
|---|---|---|---|
| `CONTEXT.md` | 185 lines | The domain language, with "avoid" synonyms per term | Before naming anything, or when two words seem interchangeable |
| `docs/adr/` | 33 files | Settled architectural tradeoffs | Before re-deriving a decision. Four numbers are reserved — see [decisions.md](decisions.md) |
| `IMPLEMENTATION_PLAN.md` | 793 lines | The SQLite schema, the HTTP contract, `config.json` | Before any schema or API change — **and amend it in the same session** |
| `ROADMAP.md` | 2,300 lines | What was built, in order, with exit criteria | Start of a session: read the last two or three sections, not the file |
| `docs/plans/` | 33 files | One standalone, agent-executable plan per version | Starting a version that already has a plan (v0.22 and v0.23 do) |

## Working records — append, never rewrite

| File | Size | Owns |
|---|---|---|
| `KNOWN_ISSUES.md` | 1,350 lines | Per-version bug log, with a status legend. Mostly resolved history — the live part is in [open-issues.md](open-issues.md) |
| `user_test.md` | 1,900 lines | The **desktop** manual checklist, one section per version |
| `mobile_test.md` | 1,200 lines | The **mobile** manual checklist, same shape |
| `Errors_Test.md` | short | Append-only automated-test failures, written by `bun run test`. Top line is always the latest run |

The two checklists are where a claim actually gets settled. Neither has ever been worked
through end to end — that is the standing risk this project tracks.

## Operational

| File | Owns |
|---|---|
| `releases-master.md` | The two version counters, and the mode-A/mode-B switch sequences |
| `local_release.md` | The manual/WSL build, step by step, plus its §6 verification checklist |
| `git-release.md` | The CI build, and the Gotchas list (including the three `expo prebuild` traps) |
| `release-flow.md` | The shorter overview of the same |
| `models.md` | Model slots, checkpoints, fallbacks |
| `tests_plan.md` | What the suite covers and what it deliberately does not |
| `run.md` | Running the thing locally |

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
