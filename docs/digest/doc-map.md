# Doc map — which file owns what

**Six project markdown files at the repo root and six `docs/` trees**, ~2.2MB under `docs/` alone. This is what each one is *for*, so you can skip
the rest. Sizes re-measured 2026-09-26.

**Reorganized 2026-09-15.** Until then, twelve more markdown files sat at the root; they now
live in `docs/records/` (the working records) and `docs/ops/` (the operational docs). Only
their paths changed. [`../README.md`](../README.md) is the index of the new tree.

## Canonical — these win any disagreement

| File | Size | Owns | Read it when |
|---|---|---|---|
| `CONTEXT.md` | 251 lines | The domain language, with "avoid" synonyms per term | Before naming anything, or when two words seem interchangeable |
| `docs/adr/` | 47 files | Settled architectural tradeoffs | Before re-deriving a decision. Three numbers are reserved; next free is 0051 — see [decisions.md](decisions.md) |
| `IMPLEMENTATION_PLAN.md` | 883 lines | The SQLite schema, the HTTP contract, `config.json` | Before any schema or API change — **and amend it in the same session** |
| `ROADMAP.md` | 4,743 lines | What was built, in order, with exit criteria | Start of a session: read the last two or three sections, not the file |
| `docs/plans/` | 48 files | One standalone, agent-executable plan per version, plus seven version-agnostic ones (`after-v0.31-backlog.md` collects the open items of the 2026-09-28 → 30 test runs) | Starting a version that already has a plan (v0.17.1, v0.21.5, v0.22, v0.23, v0.29 and v0.31.3–v0.31.7 all do) |
| `WHATS_LEFT.md` | 176 lines | **What is left to build**, audited against the code | Deciding what to work on next, or when a checkbox and the code disagree |

## Working records — append, never rewrite

| File | Size | Owns |
|---|---|---|
| `docs/records/KNOWN_ISSUES.md` | 2,409 lines | Per-version bug log, with a status legend. Mostly resolved history — the live part is in [open-issues.md](open-issues.md) |
| `docs/records/user_test.md` | 2,787 lines | The **desktop** manual checklist, one section per version |
| `docs/records/mobile_test.md` | 1,881 lines | The **mobile** manual checklist, same shape |
| `docs/records/Errors_Test.md` | short | Append-only automated-test failures, written by `bun run test`. Top line is always the latest run |

The two checklists are where a claim actually gets settled. v0.28, v0.30.2 and v0.30.3 are
the first sections anyone has worked through; before that, none had been.

## Operational

| File | Owns |
|---|---|
| `docs/ops/releases-master.md` | The two version counters, every release and what it carries, and the mode-A/mode-B switch sequences |
| `docs/ops/local_release.md` | The manual/WSL build, step by step, plus its §6 verification checklist |
| `docs/ops/git-release.md` | The CI build, and the Gotchas list (including the three `expo prebuild` traps) |
| `docs/ops/release-flow.md` | The shorter overview of the same |
| `docs/ops/models.md` | Model slots (five on the desktop since v0.28), checkpoints, fallbacks |
| `docs/ops/tests_plan.md` | What the suite covers and what it deliberately does not |
| `docs/ops/run.md` | Running the thing locally |
| `docs/ops/security_findings.md` | The 2026-08-21 assessment's findings and their dispositions (full reports live in the gitignored `strix_runs/`) |
| `docs/ops/visual-tests.md` | The browser-mock screenshot suite (desktop) and the ADB capture (mobile), and what each can and cannot settle |
| `docs/ops/paired-test-runs.md` | Running the checklists on a TesseractTest desktop and a "Tesseract Test" phone app without touching the real install, and the phone safety rules |

## Not canonical, not project docs

`docs/research/ai-classifiers/` holds `JEV_RESEARCH.md`, `LAYA_RESEARCH.md`, `JEV_VS_LAYA.md` and
`JEV_VS_LAYA_TESSERACT.md`, research notes from 2026-09-22 on two classifier models (at the
root until 2026-09-26). `docs/research/connectivity/TAILSCALE_RESEARCH.md`
(2026-09-25) covers what sync uses Tailscale for and the options for dropping it.
`docs/research/voice-transcription/WHISPER_WINDOW_RESEARCH.md` (2026-09-29) covers why the phone's Whisper cost ~55 s for any
short memo and the measurements behind v0.31.2's shorter window.
`docs/research/voice-transcription/PHONE_LAB_2026_12.md` (2026-12-07) records the one-tap AI
setup phone lab: about 65 speech models under whisper.rn and transcribe.cpp on one phone, in
English, Hindi, Hinglish and silence. `docs/research/local-models/` (2026-12-22) compares open models for each
desktop AI job and records a local test of three text models. Dated snapshots; they settle
nothing an ADR has not.

## Instructions to the agent (loaded automatically)

| File | Scope |
|---|---|
| `CLAUDE.md` | Repo-wide: the two counters, the verification waterline, document architecture, theming, testing |
| `apps/desktop/CLAUDE.md` | Desktop UI conventions, the tray/autostart rules, the installer hooks |
| `apps/desktop/src-tauri/CLAUDE.md` | The Rust core: pipeline guards, the model slots, search, Sync's vector space, migration traps |
| `apps/mobile/CLAUDE.md` | react-native-css, the React Compiler's error-level rules, recorder traps, the splash contract, the pairing gate |

The per-directory files load only when working under that directory. Their sharp edges are
collected in [traps.md](traps.md).

## Reading order for a newcomer

1. `README.md` — what the product is
2. [glossary.md](glossary.md) — then skim `CONTEXT.md` itself
3. [state.md](state.md) — where the build actually is
4. [architecture.md](architecture.md) — then the schema comments in `IMPLEMENTATION_PLAN.md`
5. [traps.md](traps.md) — before writing any code
