# Digest — the short version of the docs

**Stage B update, 2026-10-20:** The older release and phase snapshots below describe their
dates. Current v0.32 status is in [`state.md`](state.md), [`decisions.md`](decisions.md)
and [`WHATS_LEFT.md`](../../WHATS_LEFT.md). Draft PR
[#46](https://github.com/Sah-Nikhil/Tesseract/pull/46) remains unmerged until v0.32.4's relay.

Nine short pages that stand in for ~600KB of canonical documentation. **These are reading
copies for a human.** They are not canonical: they summarise, and a summary is allowed to
be wrong in a way `IMPLEMENTATION_PLAN.md` is not. When a digest and a source doc
disagree, the source doc wins.

Written 2026-08-15, against release **0.9.2** / working-tree **v0.24.7**. Refreshed 2026-08-18,
2026-08-19 and 2026-09-15, and again **2026-09-24** against release **0.12.4** (newest
published: 0.12.1) / working-tree **v0.30.4**, by a docs sync that checked the claims against
the code. All ten pages were re-read that day: `state.md`, `open-issues.md` and `doc-map.md`
were rewritten, and the other seven were extended through v0.30.4. **Updated 2026-09-26**
against release **0.14.1** (unpublished: GitHub refused its CI run over billing; newest
published 0.14.0) / working-tree **v0.30.10**: `state.md`, `releasing.md`, `open-issues.md`,
`history.md`, `traps.md`, `doc-map.md` and `architecture.md` were brought up to date;
`decisions.md` and `glossary.md` were checked and needed nothing.

| Read this | For |
|---|---|
| [state.md](state.md) | Where the build actually is: both version counters, what has run on hardware, what is next |
| [history.md](history.md) | Every version, one or two lines each, v0.1 → v0.30.4 |
| [glossary.md](glossary.md) | The domain words, one line each |
| [decisions.md](decisions.md) | All 45 ADRs in a table, plus the three reserved numbers |
| [architecture.md](architecture.md) | Monorepo layout, the 22 tables, the HTTP contract, the five AI slots |
| [open-issues.md](open-issues.md) | Only what is still open. The ~2,370-line log minus everything already fixed |
| [traps.md](traps.md) | The rules that bite — the things that compile clean and are wrong |
| [releasing.md](releasing.md) | How a build gets out, in one page |
| [doc-map.md](doc-map.md) | Which canonical file owns what, and which are safe to skim |
| [`WHATS_LEFT.md`](../../WHATS_LEFT.md) | **Not a digest** — the audited list of what is still unbuilt, and what is half-built |

## The one-paragraph version

Tesseract is a single-user "digital brain": notes, an infinite canvas, a filing system and
a knowledge graph over one local SQLite Vault. The desktop app (Tauri + React + a thin Rust
core) *is* the backend; an Expo Android app pairs with it over iroh on a direct Wi-Fi or
tailnet path or through an encrypted relay in v0.32 test builds. The phone is mostly a
capture device. Everything AI runs locally, through `llama-server` and
`whisper-server` slots on the desktop and on-device models on the phone. The relay forwards
encrypted Vault traffic without reading it. You never file anything: captures land in the
Inbox, and **Sync**, which
you trigger, groups and files them. **Insights** watches in the background and may only
*suggest*. Filing something by hand means Sync never re-files it.
