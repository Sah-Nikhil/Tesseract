# docs/

Everything except the six project files the repo root keeps: `README.md`, `CLAUDE.md`,
`CONTEXT.md`, `ROADMAP.md`, `IMPLEMENTATION_PLAN.md` and
[`WHATS_LEFT.md`](../WHATS_LEFT.md).

Reorganized 2026-09-15. Before that, twelve markdown files sat at the root alongside those
five; `docs/records/` and `docs/ops/` are new directories and nothing in them changed except
its path.

| Directory | What it holds | How to treat it |
|---|---|---|
| [`adr/`](adr/) | 45 numbered ADRs (0001–0048), plus three reserved numbers (0021, 0033, 0034); next free is 0049 | **Canonical.** A settled tradeoff. Don't re-derive one — read it. |
| [`plans/`](plans/) | 41 files: one agent-executable plan per version, plus six version-agnostic standalone plans. `WHATS_LEFT.md` says which have code behind them | **Canonical** for the phase it covers. |
| [`records/`](records/) | `KNOWN_ISSUES.md`, `user_test.md`, `mobile_test.md`, `Errors_Test.md` | **Append-only.** The two `*_test.md` checklists are where a claim actually gets settled. |
| [`ops/`](ops/) | `releases-master.md`, `release-flow.md`, `git-release.md`, `local_release.md`, `run.md`, `models.md`, `tests_plan.md`, `security_findings.md`, `visual-tests.md` | How to build, run, release, and what the suite covers. |
| [`digest/`](digest/) | Nine short reading copies of all of the above | **Not canonical.** When a digest and its source disagree, the source wins. |
| [`research/`](research/) | Six dated research notes: four on the Jev and Laya classifier models (2026-09-22), one on Tailscale (2026-09-25), and [embedded connectivity feasibility](research/EMBEDDED_CONNECTIVITY_RESEARCH.md) (2026-10-02) | **Not canonical.** Snapshots; they settle nothing an ADR has not. |

## Where to start

- **"What is this project?"** → root `README.md`, then [`digest/glossary.md`](digest/glossary.md).
- **"Where is the build up to?"** → [`digest/state.md`](digest/state.md), then `ROADMAP.md`'s last two or three sections.
- **"What is left to build?"** → [`WHATS_LEFT.md`](../WHATS_LEFT.md), at the repo root — the standing list of unimplemented plans, half-built ones, and the verification backlog.
- **"How do I run it?"** → [`ops/run.md`](ops/run.md).
- **"How do I cut a release?"** → [`ops/releases-master.md`](ops/releases-master.md), then [`ops/release-flow.md`](ops/release-flow.md).
- **"What will bite me?"** → [`digest/traps.md`](digest/traps.md).
