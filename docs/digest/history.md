# History — every version in a line or two

Condensed from `ROADMAP.md` (4,700+ lines). Extended through v0.30.10 on 2026-09-26. Sections there are ordered by when they were
*written*, which is why v0.24.4 and v0.24.5 sit after v0.25. Everything below is built
unless marked otherwise.

## The main line

| Version | What it did |
|---|---|
| **v0.1** Foundations | Tauri + React scaffold, SQLite schema, `sqlite-vec` wired, Object CRUD. |
| **v0.2** Note-taking | A rich-text editor good enough to use instead of Apple Notes, before Canvas or AI existed. |
| **v0.3** Canvas + Inbox | Spatial capture. Excalidraw-as-Inbox was tried and rejected mid-phase — the Inbox became a custom DOM board, and Excalidraw retreated to the Drawing editor. |
| **v0.4** Sync core | The Sync button, on embeddings plus classical ML only — no generative model (ADR-0008). |
| **v0.5** Generative layer | Sync's output starts reading as intelligent: names, titles, summaries, tags. |
| **v0.6** Relationships | Typed edges via wikilinks and a picker. Connector arrows deferred with v0.3's Excalidraw bridge. |
| **v0.7** Insights | The background suggester, structurally separate from Sync's mutation path (ADR-0003). Plus v0.7.5's SigLIP2 image embeddings. |
| **v0.8** Filing system | The Folder/Tag view — a second rendering of the same Collections. |
| **v0.8.5** Trash | Deletion becomes recoverable: 15 days, restore, purge, tombstones (ADR-0014). |
| **v0.9** Search & Timeline | Hybrid keyword + vector search, the ephemeral results board, date-bucketed Timeline. **The vector half shipped with no distance ceiling here — not caught until v0.24.3.** |
| **v0.10** Desktop backend | The REST surface the phone would later call, the job queue's visible counters, backup-to-SSD, Tailscale + LAN. |
| **v0.11** Mobile | A working Android app: Capture Stream and the core views. |
| **v0.12** Voice memos | The feature that started the project — record, transcribe on-device, draft a title, push. |
| **v0.13** Markdown & Obsidian | Notes storable as markdown; a whole Obsidian vault imported with folders, tags, wikilinks and images intact. |
| **v0.14** Grounded categorization | Stops imports and tagging producing per-note guesses: frontmatter keys become tags, loose images become Objects. |
| **v0.15 – v0.16** (interstitials) | Sync reliability, image preview, tag quality, repo-wide lint, CI speed, box auto-grow, then keyboard shortcuts, global paste-to-Inbox and undo. Recorded as blockquotes inside the v0.14 section. |
| **v0.17** Custom Canvas | A named board that is itself an Object, whose contents stay real Objects and which Sync never touches (ADR-0020). Sub-phase (b), the ink overlay, is still unbuilt — ADR-0021 is held for it. |
| **v0.18** Memo View | A voice memo becomes readable on the desktop: transcript plus a shared audio transport. |
| **v0.19** Box layout (ADR-0023) | A box owns its own layout. **Took three attempts** — v0.18.4, v0.19 and v0.19.1 — each with a green suite. |
| **v0.20** Quick Open | The Folder view gets a root state and a user-ordered shelf of Collections. Access, never a claim on data. |
| **v0.21** Pairing (ADR-0032) | The QR carries a single-use Pairing Code, not a token; a phone becomes a revocable `devices` row; `POST /pair` blocks on a desktop Approve. |
| **v0.24** One warm light (ADR-0036) | The mobile visual system: ten primitives, six tokens, Switzer, one bloom per screen. IA untouched. |
| **v0.25** Remote semantic search (ADR-0037) | The phone sends a query and gets ranked ids back; the ranking runs on the desktop. Refused over the cleartext LAN fallback, by both sides. |

## The fixes that earned their own section

Most of these were reported from real use, and most were one wrong assumption rather than
a mistake in the code.

| | |
|---|---|
| **v0.18.3** | Ctrl+V on a link you already have creates nothing; new cards stop stacking. |
| **v0.18.4** | Boxes shrink when members leave — the missing inverse of auto-grow. |
| **v0.19.2** | Mobile composer, and a recorder that can pause without starting a second recording. |
| **v0.19.3** | Sync state becomes a dot instead of a permanently-parked red banner. |
| **v0.19.4** (ADR-0024) | *"Moving an object means it is never synced again."* `objects.pinned` was answering two questions with one bit. |
| **v0.19.5** (ADR-0025) | *Sync had been blind to two thirds of the vault for ten days, returning `Ok` at every layer.* Two stacked bugs: a `vec0` table that silently ignores conflict clauses, and one failed job aborting a whole drain. |
| **v0.19.6** | Everything was getting the same tags. EmbeddingGemma's common-mode component put the real signal *inside* the noise band; Sync now mean-centres before comparing. |
| **v0.19.7** (ADR-0026) | Launch at startup, a tray icon, and close-to-tray — because since v0.10 the phone can only sync while this process lives. |
| **v0.19.8** | A Canvas opens fitted to its own content instead of at a fixed coordinate. |
| **v0.20.1** (ADR-0027) | A capture deleted on the desktop leaves a Deletion Marker in the phone's Stream instead of vanishing. |
| **v0.20.2** (ADR-0028) | The phone's and the laptop's Folder views disagreed permanently: `?since=` filtered `modified_at`, and filing never bumps it. |
| **v0.20.3** | An Object too long to embed. `-c` is not the bound — the physical batch is. Everything over ~2000 chars had been un-embeddable since v0.4. |
| **v0.20.4** (ADR-0029) | A new card lands under the live content, not at the canvas origin it drifted away from days ago. |
| **v0.20.5** (ADR-0030) | A failed job says why, unprompted. The follow-on from v0.20.3 and the more important half: that bug was invisible for days. |
| **v0.20.6** (ADR-0031) | Filing stamps the Collection's name as a Tag, so a filing decision is visible to every Tag-shaped surface. |
| **v0.20.7 / v0.20.8** | Tapping a photo — then anything — actually opens it on the phone. One wrong predicate (`isOpenable`) had disabled three screens at once. |
| **2026-08-05** | The mobile pull stops paying per statement: ~10 auto-commits per Object became one transaction. |
| **2026-08-06** | Type-aware ESLint across the repo — nothing had ever checked that a promise was awaited. |
| **v0.21.2** | A 90-second memo took 5–10 minutes. The pipeline is timed now; measurement before tuning. |
| **v0.21.3 / v0.21.4** | A tag you wrote no longer freezes the Object out of suggestions — and now actually helps file it. |
| **2026-08-10** | Search stopped sitting on "Searching…" forever, and tag names became searchable at all. |
| **v0.24.1 / v0.24.2** | Six fixes from the first hardware session (including a grey screen caused by importing `Easing` from the wrong package), then three centring defects with two root causes. |
| **v0.24.3** | Semantic search stops returning the whole vault. There had been no relevance predicate since v0.9. |
| **2026-08-14** | OTA had been inert since it was "set up" — one missing manifest key, eight releases. |
| **2026-08-15** | The local release path never ran `bun install`, so the APK was built against whatever `node_modules` happened to be there. |
| **v0.24.4** | The launch screen was Expo's scaffold default — a white flash carrying somebody else's logo, and an Android-11-era theme chain a modern phone ignored entirely. Now it is the Tesseract mark, in both themes, from two vector drawables that are 168KB smaller than the five PNGs they replaced. |
| **v0.24.5 → v0.24.6** | v0.24.5 split the mark across the two splashes so the hand-off *started* an assembly; v0.24.6 reverted that visual half on sight of a real launch — the native frame is up long enough to read as *the logo*, so a logo that then sprouts parts looks unfinished rather than intentional. **The cost half was kept**: three background jobs stay off the launch path. Both are in the phone's 0.12.3 and launch; nobody has recorded watching the hand-off. |
| **v0.24.7** | Card heights stop being a guess. `nominal_card_h` was a per-type estimate rounded *toward* the cards, and `layout_box` spends it twice — on the row cursor and on the box's own height — so an under-estimate made the box too short and the last row hung out. Now upper bounds derived from the stylesheet. Shipped in 0.9.3 and visibly changed nothing, because no stored box re-lays out on launch. |
| **v0.24.8** | The phone's Browse folders become a grid of tiles with per-collection counts. First shipped in an APK by release 0.11.0. |
| **v0.24.9** | A box you arrange yourself. A right-click menu on a box at last (it used to open the Rename dialog outright), `layout_locked` (ADR-0038, migration 0016), a box that carries its members when dragged — which it never did, so dragging a box used to slide the frame off its own cards — and a one-time launch pass that lays every existing box out once, which is what finally delivers v0.24.7. |
| **v0.24.10** | The phone's Timeline gets a date filter — five presets plus a drawn month calendar for a custom range, applied as a WHERE clause rather than a `.filter()` on an already-capped 100-row read. No migration. Numbered above v0.24.9 and merged before it: parallel work on different apps. |
| **v0.24.11** | The security pass, from the 2026-08-21 assessment. The cleartext LAN fallback stops being the shipped default, the link-preview fetcher gains an address guard that runs on every redirect hop (**ADR-0039**), `POST /pair` gains a per-source token bucket, and 13 of 17 dependency CVEs clear. No migration. |
| **v0.24.12** | One mark, one generator (**ADR-0040**). The mark's path data existed in seven files; `brand/geometry.ts` becomes the only one and `bun run brand` writes all 47 icons. The sage green `#7C9082`, in no palette, leaves every live surface. Adds a two-polarity tray glyph and `apps/desktop/public/`, which the scaffold never created. |
| **v0.24.13** | The titlebar is not a launcher. v0.24.12 gave the Windows titlebar the same plated icon as everything else, where a near-black square on a `#f9f9f9` bar reads as a hole in the window frame. The window icon splits off as a plateless asset applied from Rust — Tauri v2's `WindowConfig` has no `icon` field — forcing a second gradient ramp for transparency. |
| **v0.27** | The desktop stops guessing whether the phone is synced (**ADR-0042**, migration 0017). `last_seen_at` witnesses that a phone spoke, never what it said, so the phone now reports itself at the start and end of every run and parks a ~25s long-poll that is both the presence signal and the wire a desktop "Sync now" rides. A blocking GET on purpose, not SSE or a WebSocket. The Inbox gains a `DeviceSyncPill`. |
| **v0.27.1** | The release has one door. `bun run release --local \| --git \| --all` becomes the single entry point, and release.yml refuses a tag whose commit never ran CI. Three fixes in the gate itself, a pinned Rust toolchain, and `scripts/` joins the bun test scope — which it had never been in, and whose absence had already cost a full `--all` run. |
| **v0.26** | The transcription queue outlives the screen (**ADR-0041**, migration 10). Three faults stacked since v0.12: the drain was foreground-only JS so every screen-lock restarted the current memo from zero, failures were silent and burnt three retries in about a second, and a memo with no transcript could never be named. Adds the repo's first hand-written native module — an Android foreground service deliberately carrying no headless JS — and a draggable `/transcription-queue`. |
| **v0.28** | The desktop transcribes what the phone cannot (**ADR-0043**, **ADR-0044**, migration 0018). A fifth model slot runs `whisper-server` with the phone's exact weights, as a `transcribe` job, for memos restored by sync with no working copy on the phone. The first phase since 0.9.0 watched end to end: four real memos, `done=4`. A missing migration here would have failed silently — `INSERT OR IGNORE` swallows a CHECK violation. |
| **v0.28.1** | Two servers, one directory. llama.cpp and whisper.cpp both ship `ggml.dll` from different commits, and whichever downloaded last broke the other: four failed embed jobs and an access violation on a real install. One directory per server now, with staged extraction. |
| **v0.28.2** | The retry that retried nothing. A *partial* unique index let a failed and a pending job coexist, so "Retry failed" collided with the twin and rolled the whole UPDATE back. |
| **v0.28.3** | The llama picker asked `/releases/latest`, where llama.cpp publishes no Windows build — the download failed for every user. And `bun run release --local` learned to sign, write `.sig` + `latest.json`, and build the APK in WSL. |
| **v0.30** | An empty feed says why it is empty (**ADR-0045**). The job queue leaves Settings for a Background work panel on Insights, a work pill joins the sync pill, and the rail's two badges become one. |
| **v0.30.1** | The transcription-queue row drew as a bare drag handle: `Surface` handed its `className` to a raw `expo-linear-gradient`, which drops it silently. A static test now forbids a `className` reaching any third-party component. |
| **v0.30.2** | The Vault survives a reinstall (**ADR-0046**, ADR-0026 amended). An uninstall that deletes app data no longer orphans the Vault or every paired phone; FirstRun's one switch keeps Tesseract always running. Worked on an installed test build (83 checks) and a test phone, which found a grey screen after every QR scan. |
| **v0.30.3** | Disconnect from either side. And, found while verifying: no confirm dialog in the app had ever stopped anything (`window.confirm` is async under the dialog plugin), and the app had never asked for notification permission, so v0.26's notification never appeared on Android 13+. |
| **v0.30.4** | Settings says less, and both apps line up. One `SettingRow` pattern, General replaces Appearance, list titles get an ellipsis, and on the phone every control fills a 44dp slot with a 48dp hit area — `h-9` had been 31.5dp all along, because NativeWind resolves 1rem to 14px. Not yet on a phone. |
| **v0.30.5** | Release builds start warm (CI only). Every release had built the APK from nothing, because a tag can't read another ref's cache. One composite action now defines the Android build, and `android-cache.yml` warms it on `main` after each `Release v…` commit. `release.yml` only ever restores caches, and a scan test keeps it that way. |
| **v0.30.6** | A memo shows its transcript at once, and stops drafting what the desktop titled (mobile). The bubble no longer hides the transcript behind the queue step (`lib/memo-bubble.ts`); a drafting step whose memo already has a desktop title is skipped and cleared (`DRAFT_SUPERSEDED`), and a late phone draft never overwrites one. |
| **v0.30.7** | A canvas opens readable (desktop). Settings → General → Canvas: *Readable* (the default, at 75%) or *Fit all* (v0.19.8's old behaviour). Readable fits everything when it can and otherwise stops at the chosen zoom, centred on the content. |
| **v0.30.8** | "Are you sure?" looks like the app (desktop). Every confirm was Windows' own message box; `lib/confirm.ts` now queues the question for an in-app `ConfirmDialog`, and a scan test bans the dialog plugin's `confirm`/`ask`/`message`. A card on a Custom Canvas now asks before going to Trash. |
| **v0.30.9** | Tooltips look like the app (desktop, **ADR-0047**). One `TooltipLayer`, mounted in `main.tsx`, draws every `title=` after 500 ms, mouse only; the drawing editor gets it too. |
| **v0.30.10** | The Send button's glow is round (mobile). v0.30.4's numeric-radius fix hadn't worked: `elevation` casts from the view's outline, which stayed a rectangle. The three round glows now use `boxShadow` through `glow()` in `lib/color.ts`. |

## Not built

See [`WHATS_LEFT.md`](../../WHATS_LEFT.md) for the audited version, with the file and symbol
that would exist if each were built.

- **v0.17 sub-phase (b)** — the ink overlay (ADR-0021 reserved). Also blocks v0.6's deferred connector arrows.
- **v0.21.5** — generative concurrency. **Built 2026-10-08, merged 2026-10-12** (`-np 2 -c 8192`, 1.28× on the tag pass, accepted). Older note: `llama-server` still starts without `-np` and all three callers still hold the mutex across the request.
- **v0.22** — encrypted transport (ADR-0033 reserved), planned in full.
- **v0.23** — a mobile draft is a title, not an enrichment (ADR-0034 reserved), planned in full.
- **v0.29** — the hand-off, planned in full. Replaces v0.28's six-hour age rule with an explicit owner per memo, and gives the queue a "Now transcribing" section and a pause.
- **v1.0** — polish. Has no tests because it does not exist.
