# Digest — the short version of the docs

Nine short pages that stand in for ~600KB of canonical documentation. **These are reading
copies for a human.** They are not canonical: they summarise, and a summary is allowed to
be wrong in a way `IMPLEMENTATION_PLAN.md` is not. When a digest and a source doc
disagree, the source doc wins.

Written 2026-08-15, against release **0.9.2** / working-tree **v0.24.7**. Partially refreshed
2026-08-18 for release **0.9.3** and working-tree **v0.24.10** — `state.md`, `releasing.md`
and `open-issues.md` carry the corrected release and APK facts; the other six pages have not
been re-read against the sources since 08-15.

| Read this | For |
|---|---|
| [state.md](state.md) | Where the build actually is: both version counters, what has run on hardware, what is next |
| [history.md](history.md) | Every version, one or two lines each, v0.1 → v0.25 |
| [glossary.md](glossary.md) | The domain words, one line each |
| [decisions.md](decisions.md) | All 33 ADRs in a table, plus the four reserved numbers |
| [architecture.md](architecture.md) | Monorepo layout, the 21 tables, the HTTP contract, the AI slots |
| [open-issues.md](open-issues.md) | Only what is still open. The 1300-line log minus everything already fixed |
| [traps.md](traps.md) | The rules that bite — the things that compile clean and are wrong |
| [releasing.md](releasing.md) | How a build gets out, in one page |
| [doc-map.md](doc-map.md) | Which canonical file owns what, and which are safe to skim |

## The one-paragraph version

Tesseract is a single-user "digital brain": notes, an infinite canvas, a filing system and
a knowledge graph over one local SQLite Vault. The desktop app (Tauri + React + a thin Rust
core) *is* the backend; an Expo Android app pairs with it over Tailscale or LAN and is
mostly a capture device. Everything AI runs locally through `llama-server` slots — nothing
leaves the machine except a link preview fetch. You never file anything: captures land in
the Inbox, and **Sync**, which you trigger, groups and files them. **Insights** watches in
the background and may only *suggest*. Correcting Sync by hand is permanent.
