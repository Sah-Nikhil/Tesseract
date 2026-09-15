# Decisions — all 39 ADRs, one line each

Full text in `docs/adr/`. An ADR is settled: don't re-derive it. If you hit a gap the ADRs
don't cover, flag it rather than improvising — several of these exist because the naive
default was wrong.

## Written

| # | Settles |
|---|---|
| 0001 | **The Canvas is the atomicity boundary.** Only what sits directly on a Canvas is an Object; content inside a Note's body is note content. |
| 0002 | **Primary Collection and Pinning.** One Collection for placement; a hand-placed card is Pinned and Sync leaves it alone. (Amended by 0023/0024.) |
| 0003 | **Sync mutates, Insights only suggests.** A hard split, not a setting. |
| 0004 | **Object Type is a fixed code-defined enum.** Not user-extensible; a new type is a code change and a `CHECK`. |
| 0005 | **The relationship model** — five typed edges, three creation mechanisms, one edge shape. AI-inferred edges arrive as Insights. |
| 0006 | **The Search Results Canvas is ephemeral.** No saved-search mechanism; File as Collection is how a search persists. |
| 0007 | **The Capture Stream is a view, not a model.** Bubbles are Objects rendered chat-shaped, never stored messages. |
| 0008 | **AI layer architecture** — embeddings plus classical ML do retrieval, clustering and similarity; a small local generative model is used only where generation is unavoidable. All inference on-device, every slot swappable with a documented fallback. |
| 0009 | **Laptop-only backend for v1.** The desktop app *is* the server. No cloud tier. |
| 0010 | **Tauri with a thin Rust core.** Logic in Rust, UI in React; Excalidraw only inside a Canvas Drawing. |
| 0011 | **Mobile is Expo**, forked from Diktafone for its proven on-device model integration. |
| 0012 | **SQLite everywhere** — same engine both ends, no ORM, no second store. |
| 0013 | **No Docker.** Native processes only. |
| 0014 | **Trash with tombstones.** 15 days, restore is a plain undo, purge writes an id and a time. |
| 0015 | **Release and distribution** — one repo-wide version and one `vX.Y.Z` tag for both apps, never per-app tags. Local scripts were the first path; a 2026-07-15 revision makes CI the primary one for the APK. |
| 0016 | **Markdown is a stored content format**, chosen per Note at creation, not a document type. |
| 0017 | **One generated colour palette for both apps.** `tokens.ts` is the only source; `bun run tokens` writes the rest. |
| 0018 | **Auto-update** — Tauri updater on desktop, OTA plus an APK check on mobile. |
| 0019 | **macOS Apple Silicon is a CI-only, best-effort build.** Ad-hoc signed, not notarized; a Mac failure never blocks a release. |
| 0020 | **A Custom Canvas is an Object**, hosted on the Inbox, and Sync never touches it. |
| 0022 | **Link previews are cached, not embedded.** A thumbnail is an ordinary attachment row; never an `<iframe>`. |
| 0023 | **A box owns its layout, and placement is separate from pinning.** The box grids and resizes itself. |
| 0024 | **Filing is not Pinning.** Filing protects only the Primary Collection; leaving a Collection releases the Object back to Sync. |
| 0025 | **A model slot owns its process, not a port.** One supervisor spawns every `llama-server`; a configured port is a preference. |
| 0026 | **OS state lives in the OS; app behaviour lives in config.** Launch-at-startup has no config field, deliberately. |
| 0027 | **A deleted capture leaves a Deletion Marker** in the Capture Stream, and nowhere else. |
| 0028 | **The mobile pull cursor is not the edit clock.** `MAX(modified_at, synced_at)`, never either alone. |
| 0029 | **An unaimed card lands under the content**, not at the canvas origin. |
| 0030 | **A failed background job must say why, and say it unprompted.** `mark` takes a `Result`, not a `bool`. |
| 0031 | **A Collection stamps its name as a Tag** when it takes an Object. User filing writes it; Sync must ask first. |
| 0032 | **The pairing code is not the token.** A paired phone is a revocable Device, not a shared secret. |
| 0036 | **One warm light** — the mobile surface system. Cream light on near-black; one bloom per screen; `--primary` is a light, not a fill. |
| 0037 | **The phone sends a query, not a corpus.** Semantic search runs on the desktop and returns ranked ids. |
| 0035 | **A tag you wrote outranks similarity; a drag outranks a tag.** Three-way filing precedence — a drag, then a `source <> 'ai'` tag naming a Collection, then centroid similarity. The AI's own tags never file. Amends 0031: un-filing drops that Collection's stamp. (Built v0.21.4; written 2026-09-15.) |
| 0038 | **A locked box is not a pinned Object.** `collections.layout_locked` is a claim on the layout engine, not on Sync — locked stops the automatic arrange step and nothing the user does by hand. |
| 0039 | **A preview is fetched from the desktop's position.** The link-preview fetcher refuses any address the requester could not have reached itself, on every redirect hop. Amends 0022. |
| 0040 | **One mark, one generator.** `brand/geometry.ts` is the only place the mark's path data exists; `bun run brand` writes all 48 icon files. Extends 0017 from colour to shape. |
| 0041 | **The phone keeps working with the screen off.** An Android foreground service with deliberately no headless JS, so the existing queue keeps draining. Applies 0030 to the phone's own pipeline. |
| 0042 | **The phone reports itself, and holds the channel.** `last_seen_at` witnesses that a phone spoke, never what it said — so the phone volunteers its sync state and parks a long-poll that is both the presence signal and the desktop's only way to ask. Extends 0032, sequenced under 0033. |

## Reserved — do not reuse or renumber

All three are held for planned, unbuilt work. Read the plan rather than re-deriving the decision.

| # | Held for |
|---|---|
| 0021 | v0.17's unbuilt sub-phase (b), the ink overlay |
| 0033 | v0.22's transport decision — encrypting the LAN fallback. Planned in `docs/plans/v0.22-encrypted-transport.md`, shape summarised in 0032's Consequences |
| 0034 | v0.23 — a mobile draft is a *title*, not an enrichment. The desktop owns summary and tags because it owns the tag vocabulary. Amends v0.12 D5's stated rationale |

**0035 is no longer reserved** — written 2026-09-15, a month after the v0.21.4 code it
describes. Its being a gap is why v0.24 took 0036.

**Next free number: 0043.**
