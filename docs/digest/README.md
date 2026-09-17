# Digest — the short version of the docs

Nine short pages that stand in for ~600KB of canonical documentation. **These are reading
copies for a human.** They are not canonical: they summarise, and a summary is allowed to
be wrong in a way `IMPLEMENTATION_PLAN.md` is not. When a digest and a source doc
disagree, the source doc wins.

Written 2026-08-15, against release **0.9.2** / working-tree **v0.24.7**. Refreshed 2026-08-18
and 2026-08-19, and again **2026-09-15** against release **0.11.0** / working-tree **v0.26**
by the plan/ADR audit, which rewrote `state.md`, `decisions.md`, `doc-map.md` and this page.
`history.md`, `architecture.md`, `releasing.md` and `traps.md` were corrected in the same
pass. **`glossary.md` and `open-issues.md` were not re-read line by line** and may still
describe the tree as it stood at v0.24.10 — check them against their sources before relying
on a detail there.

| Read this | For |
|---|---|
| [state.md](state.md) | Where the build actually is: both version counters, what has run on hardware, what is next |
| [history.md](history.md) | Every version, one or two lines each, v0.1 → v0.25 |
| [glossary.md](glossary.md) | The domain words, one line each |
| [decisions.md](decisions.md) | All 39 ADRs in a table, plus the three reserved numbers |
| [architecture.md](architecture.md) | Monorepo layout, the 22 tables, the HTTP contract, the AI slots |
| [open-issues.md](open-issues.md) | Only what is still open. The 1300-line log minus everything already fixed |
| [traps.md](traps.md) | The rules that bite — the things that compile clean and are wrong |
| [releasing.md](releasing.md) | How a build gets out, in one page |
| [doc-map.md](doc-map.md) | Which canonical file owns what, and which are safe to skim |
| [`WHATS_LEFT.md`](../../WHATS_LEFT.md) | **Not a digest** — the audited list of what is still unbuilt, and what is half-built |

## The one-paragraph version

Tesseract is a single-user "digital brain": notes, an infinite canvas, a filing system and
a knowledge graph over one local SQLite Vault. The desktop app (Tauri + React + a thin Rust
core) *is* the backend; an Expo Android app pairs with it over Tailscale or LAN and is
mostly a capture device. Everything AI runs locally through `llama-server` slots — nothing
leaves the machine except a link preview fetch. You never file anything: captures land in
the Inbox, and **Sync**, which you trigger, groups and files them. **Insights** watches in
the background and may only *suggest*. Correcting Sync by hand is permanent.
