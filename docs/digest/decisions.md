# Decisions — all 45 ADRs, one line each

*Refreshed 2026-09-24: this page stopped at 0042 and said 39; 0043–0046 are added below.*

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
| 0005 | **The relationship model** — five typed edges, three creation mechanisms, one edge shape. AI-inferred edges arrive as Insights. (Connector arrows, the third mechanism, are unbuilt — v0.17.1.) |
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
| 0018 | **Auto-update** — Tauri updater on desktop, OTA plus an APK check on mobile. **Amended 2026-10-17:** OTA updates are turned off (unsigned bundles would let anyone who can publish to EAS push code to every phone; signing needs a paid EAS plan or a self-hosted server). The phone updates only by the signed APK. Built in v0.32.2. |
| 0019 | **macOS Apple Silicon is a CI-only, best-effort build.** Ad-hoc signed, not notarized; a Mac failure never blocks a release. |
| 0020 | **A Custom Canvas is an Object**, hosted on the Inbox, and Sync never touches it. |
| 0022 | **Link previews are cached, not embedded.** A thumbnail is an ordinary attachment row; never an `<iframe>`. |
| 0023 | **A box owns its layout, and placement is separate from pinning.** The box grids and resizes itself. |
| 0024 | **Filing is not Pinning.** Filing protects only the Primary Collection; leaving a Collection releases the Object back to Sync. |
| 0025 | **A model slot owns its process, not a port.** One supervisor spawns every `llama-server`; a configured port is a preference. |
| 0026 | **OS state lives in the OS; app behaviour lives in config.** Launch-at-startup has no config field, deliberately. (Amended v0.30.2: an uninstall may hand launch-at-login across a reinstall as a one-shot marker, never a field.) |
| 0027 | **A deleted capture leaves a Deletion Marker** in the Capture Stream, and nowhere else. |
| 0028 | **The mobile pull cursor is not the edit clock.** `MAX(modified_at, synced_at)`, never either alone. |
| 0029 | **An unaimed card lands under the content**, not at the canvas origin. |
| 0030 | **A failed background job must say why, and say it unprompted.** `mark` takes a `Result`, not a `bool`. |
| 0031 | **A Collection stamps its name as a Tag** when it takes an Object. User filing writes it; Sync must ask first. (Amended by 0035: un-filing now removes that stamp.) |
| 0032 | **The pairing code is not the token.** A paired phone is a revocable Device, not a shared secret. |
| 0036 | **One warm light** — the mobile surface system. Cream light on near-black; one bloom per screen; `--primary` is a light, not a fill. Warmth by role since v0.35. |
| 0037 | **The phone sends a query, not a corpus.** Semantic search runs on the desktop and returns ranked ids. |
| 0035 | **A tag you wrote outranks similarity; a drag outranks a tag.** Three-way filing precedence — a drag, then a `source <> 'ai'` tag naming a Collection, then centroid similarity. The AI's own tags never file. Amends 0031: un-filing drops that Collection's stamp. (Built v0.21.4; written 2026-09-15.) |
| 0038 | **A locked box is not a pinned Object.** `collections.layout_locked` is a claim on the layout engine, not on Sync — locked stops the automatic arrange step and nothing the user does by hand. |
| 0039 | **A preview is fetched from the desktop's position.** The link-preview fetcher refuses any address the requester could not have reached itself, on every redirect hop. Amends 0022. |
| 0040 | **One mark, one generator.** `brand/geometry.ts` is the only place the mark's path data exists; `bun run brand` writes all 48 icon files. Extends 0017 from colour to shape. |
| 0041 | **The phone keeps working with the screen off.** An Android foreground service with deliberately no headless JS, so the existing queue keeps draining. Applies 0030 to the phone's own pipeline. |
| 0042 | **The phone reports itself, and holds the channel.** `last_seen_at` witnesses that a phone spoke, never what it said — so the phone volunteers its sync state and parks a long-poll that is both the presence signal and the desktop's only way to ask. Extends 0032, sequenced under 0033. |
| 0043 | **The phone transcribes what it hears; the desktop transcribes what it cannot.** The phone keeps every memo it records, because capture must survive the laptop being off; the desktop takes only what the phone provably cannot do. One owner per memo, stored as state. An automatic length threshold was proposed and rejected. Settles 0041's open question. (Desktop half built v0.28; the explicit hand-off is v0.29, unbuilt.) |
| 0044 | **The desktop gets an audio slot.** A fifth slot running `whisper-server` under the existing supervisor, fed by a `symphonia` decoder, as a `transcribe` job in `sync_jobs` (migration 0018). Extends 0008, follows 0025. (Built v0.28.) |
| 0045 | **An empty surface says why it is empty.** The Insights feed names which kind of empty it is, the job queue moves from Settings to a Background work panel beside it, and the rail's two badges become one that ranks broken over waiting and never sums. Does not amend 0003. (Built v0.30.) |
| 0046 | **The Vault remembers itself.** `config.json` is no longer the only copy of where the Vault is: every write also leaves a mirror in the Vault folder and a pointer beside it that the uninstaller cannot reach, so a reinstall that deletes app data reopens the same Vault with the same `vaultId` and every phone stays paired. (Built v0.30.2.) |
| 0047 | **Tooltips are drawn by one layer, from `title`.** `TooltipLayer`, mounted in `main.tsx`, lifts an element's `title` while the mouse rests on it and draws the app's own bubble, so Windows' tooltip never appears and no call site changes. A Radix `<Tooltip>` at every site was rejected, and is written out in the ADR as the way back. (Built v0.30.9.) |
| 0048 | **A share is spooled natively and drained by the app.** A native `ShareActivity` receives Android shares, copies the bytes while the URI grant is live and writes `share-inbox/<id>/` without starting React Native or opening the database; TypeScript turns entries into captures through `createCapture`, idempotent on the id. `SEND` on `MainActivity`, Kotlin writing SQLite and Rust were rejected. (Built v0.31.) |
| 0049 | **The phone drafts a short memo's transcript; the desktop finalises it.** A transcript the phone made with a shortened Whisper window is marked `mobile_draft`; the desktop re-transcribes that memo on the full window once its audio arrives and its transcript replaces the draft, always, guarded against a later draft push; title, tags and embedding wait for it. Amends 0043's one-owner rule for this case only. (v0.31.10.) |
| 0050 | **Who transcribes a phone memo is a setting with three values.** `transcriptionMode` in the desktop's `config.json`, mirrored on the phone and changeable from either: `both` (0049's draft-then-final, the default), `phone` (the phone's transcript is final, short window included) or `desktop` (the phone transcribes nothing; the memo waits, labelled, for the desktop). The memo carries the decision (`transcript_by`), not the setting. Amends 0043: the user may choose that the phone transcribes nothing. (v0.31.11.) **Amended 2026-10-03:** on a conflict the newer change wins, by a stored timestamp (`transcriptionModeChangedAt`), not the latest thing the user did. |
| 0051 | **Pairing with another Vault asks what happens to the phone's notes.** The phone records its notes' Vault (`sync_meta` `tesseract.dataVaultId`, kept across Disconnect). A scanned code for another Vault, with notes on the phone, asks before the code is claimed, every time: bring the unsent captures (stripped of the old Vault's Collection, Canvas place, pins and tags) or start fresh; the rest, the old Vault's vocabulary and the sync state go, and the new Vault is pulled from the start. Same Vault, or an empty phone: no question. (v0.31.15.) |
| 0052 | **AI tags: asked once per version, room for the exact tag, a word isn't proof.** Sync asks the model about an Object only when its text changed since it last asked (`objects.ai_tags_seen_hash`); existing tags need a higher margin and one of the 3 places is kept for a new tag (amended 2026-10-05: one new tag at most, and a new name close to an existing tag reuses it, gated); a tag whose name is in the note is judged with those words removed, short notes need a higher margin. |
| 0053 | **A tag-link writer moves the pull clock, and tagged Objects are re-pulled once.** Every function that inserts or deletes `object_tags` rows moves `synced_at` for the Objects whose links changed (`touch_tag_links` / `touch_tag_members`; a test scans for writers without it), so a desktop tag change reaches the phone on its next sync. Migration 0022 moves the watermark of every live tagged Object once, so paired phones repair links already stale. Applies 0028 to tags and sets its no-backfill stance aside for them. (v0.31.30.) |
| 0054 | **A transcript's timings travel with its words.** A memo's Whisper segments (`objects.transcript_segments`, JSON `{startMs, endMs, text}`, both apps) are written with the transcript by whichever device made it, synced beside it under the same guard, cleared by an edit; their texts joined are the transcript, or no line is drawn. Older memos get them from a run the user starts in Settings: Whisper re-runs for timings only, kept if at least 90% of the words match, the stored words never change. (v0.31.31; 0053 is v0.31.30's.) **Amended 2026-10-12 (v0.31.33):** the desktop transcribes with timestamps off again (on, they added junk: 10,460 → 14,938 characters on the 28:30 memo), writes no segments, and queues one `segment_memo` job after each successful transcript (`sync_jobs.auto = 1`, migration 0024: no run's, not counted by the Settings bar, left by Cancel). |
| 0056 | **The desktop decodes Opus with libopus, and the installer lists what it ships.** WhatsApp voice notes (Ogg Opus) are decoded by libopus (the reference decoder) through `symphonia-adapter-libopus` `=0.2.9`, built from bundled source, so desktop builds need CMake (on Windows, `CMAKE` pointing at Visual Studio's); mono and stereo only, no exact gapless trim (the output feeds Whisper). Pure-Rust decoders rejected for now (young; the best needs symphonia 0.6). The installer gains `THIRD_PARTY_NOTICES` (every shipped crate, npm package, libopus, ONNX Runtime and bundled font) and Settings → About → Third-party licences. (v0.36.1) |
| 0057 | **A drawing is read from its picture.** A Canvas Drawing's text-space input is its title, its typed text and a reading of its picture by the captioning model (words it can read, then what it shows), never its scene JSON. Words, not an image-and-text embedding, so drawings share the text space with notes. Re-read only when a shape fingerprint changes (live elements, relative to their bounding box, grid-rounded). The frontend renders the PNG; it is an attachment marked `rendered_from`, its reading in `extracted_text`, shown read-only. Read when the editor is left and at startup; the picture is kept. Photos dropped into a drawing are attachments (one per `fileId`), never base64 in `content`, and are stored before they are placed (Tesseract handles drop, paste and "Add photo"; 2026-12-08). (v0.39) |

## Reserved — do not reuse or renumber

All three are held for planned, unbuilt work. Read the plan rather than re-deriving the decision.

| # | Held for |
|---|---|
| 0021 | v0.17's unbuilt sub-phase (b), the ink overlay |
| 0033 | v0.22's transport decision — encrypting the LAN fallback. Planned in `docs/plans/v0.22-encrypted-transport.md`, shape summarised in 0032's Consequences |
| 0034 | v0.23 — a mobile draft is a *title*, not an enrichment. The desktop owns summary and tags because it owns the tag vocabulary. Amends v0.12 D5's stated rationale |

**0035 is no longer reserved** — written 2026-09-15, a month after the v0.21.4 code it
describes. Its being a gap is why v0.24 took 0036.

- **0055** — Note version history lives on the desktop: `object_versions` rows every 5 min of
  editing + on leaving a Note; retention `versionHistoryDays` chosen in Settings; the phone views
  over HTTP and (amended 2026-11-17) restores through the desktop; all history routes refused on the
  cleartext LAN fallback like `/search` (v0.35). Amended 2026-12-01 (Amendment 8): a title
  alone makes a Note non-empty, and a rename on its own is a version.

**Next free number: 0058.**
