# What's left

**Audited against the code on 2026-10-09** (phase v0.31.29, main at `c3f266b` plus the
uncommitted v0.31.29 edits): four read-only passes covered every plan in `docs/plans/` and
every ROADMAP section from v0.1 to v0.31.29. **Every phase the docs call built has code behind
it**; everything unbuilt is in [§ Left to build](#left-to-build-audited-2026-10-09) below,
with its evidence and a **Build?** column for the user's call. Newest release **0.15.0**
(published 2026-10-05, carries every phase through v0.31.26). Each "not built" row names what
you would find in the code if it were built, so it can be re-checked quickly. Delete a row
when it's done.

## Summary

**Top priority:** [One-tap AI setup](docs/plans/one-tap-ai-setup.md). Ship the Android model slider and Windows setup action together after the device checks.

| | Count | What |
|---|---|---|
| **Built but never checked in the app** | many | the biggest item — see the next section |
| **Left to build** | 19 rows | the table below; each has a Build? (yes / no / ?) |
| **Parked on purpose** | 2 | iOS, tags as a clustering signal |
| **Open bugs** | 3 + 4 | installer kills any `desktop.exe` (needs a decision), recording service left running when notifications are off; plus what v0.31.1 left of the 2026-09-28 run's list: Sync's eps and search's distance ceiling (re-tune on real data), the ~55 s transcription floor, AI output on thin input (`KNOWN_ISSUES.md` § "2026-09-28 test run: older phases") |

## First: check what's already built

Nothing in the next sections is worth starting before some of this is done.

**Checked so far:**

- The real phone ran release 0.12.3 and was looked at screen by screen on 2026-09-24. So the
  mobile phases up to v0.28 launch and draw. A 2026-09-25 screenshot showed v0.30.4's
  composer on it (and the Send-button square v0.30.10 fixes); which release it now runs is
  not recorded.
- v0.30.2 and v0.30.3 were checked on test builds of both apps (2026-09-23/24).
- v0.28 (desktop transcription) ran end to end on a copy of the real Vault.
- v0.30, v0.30.4, v0.30.7, v0.30.8 and v0.30.9 were checked only in the browser mock —
  layout, not behaviour.
- **2026-09-28:** a test phone app paired to a TesseractTest desktop (a Vault copy), driven
  over ADB and the WebView's debug port. v0.31 worked through on the phone (four bugs fixed).
  Phone: most of v0.26 (a memo transcribed with the app swiped away), v0.28, v0.30.1,
  v0.30.4, v0.30.6, v0.30.10. Desktop: most script-reachable steps of every section from
  v0.30.9 back to v0.1, including v0.24.7, v0.24.9, v0.24.11, v0.24.13 and v0.27, and
  v0.30–v0.30.9 in a real (uninstalled) build. Run logs: the end of `user_test.md` and
  `mobile_test.md`. ~25 older bugs found: `KNOWN_ISSUES.md` § "2026-09-28 test run: older
  phases".
- **2026-09-29:** v0.31.1 fixed most of those. The desktop fixes were re-checked on a rebuilt
  test desktop (`user_test.md` § v0.31.1), and 6 of the 7 phone lines on a test APK
  (`mobile_test.md` § v0.31.1; the folder counts now match). The same day, with the real
  mouse, keyboard and tray: v0.30.9's native tooltips, v0.24.12's tray icon following
  Windows' theme, v0.19.7's tray menu and close-to-tray, v0.21's pairing dialog (the PC
  playing a second phone), v0.14.5's AI folder move, v0.10's API smoke test and v0.19.6's
  tag rebuild (`user_test.md` § "Run log, 2026-09-29"). Two more bugs found and fixed:
  Quit left `llama-server` running, and Retry failed broke once a job had failed twice.
  **Still open on the phone:** a fresh pairing (the phone pairs by camera only).
- **2026-09-29, second phone run** (a subagent over ADB): 85 `mobile_test.md` boxes, 63
  passed, 16 partial, 3 failed. Two failures fixed in code (queue step deadline, sync sheet
  double count; unticked in `mobile_test.md` § v0.31.1 until a new test APK). Seven more
  open in `KNOWN_ISSUES.md` (low-memory kill, dot hit-slop, offline dot, retry reason, stale
  notification count, Timeline's 100-row presets, an 8-minute draft). Not reached: the lock
  test, v0.24.4–v0.24.6 splash, v0.24.8, v0.24.12, most of v0.24, v0.25 semantic search,
  v0.18.x, v0.20.x, Notes, Browse, Trash.

**Never checked** (as of 2026-09-25; the 2026-09-28 run above covers part of this):

- **Phone:** the `mobile_test.md` sections for v0.24, v0.24.4, v0.24.5, v0.24.6, v0.24.8,
  v0.24.10, v0.24.12, v0.25, v0.26, v0.27, v0.28, v0.30.1 and v0.30.4. That is 271 boxes,
  none ticked (counted 2026-09-25); v0.30.6 and v0.30.10 have added two more unworked
  sections since. v0.24, v0.24.4 and v0.25 have been used daily since
  release 0.9.0, but they were never worked through. v0.24.2 has no section at all, only
  ROADMAP's unticked "None of v0.24.2 has been seen on the device". v0.30.1, v0.30.4 and
  v0.30.6 are in the published 0.14.0 APK; v0.30.10 is only in the local 0.14.1 APK
  (`releases/v0.14.1/`).
- **Desktop:** the `user_test.md` sections for v0.24.7, v0.24.9, v0.24.11, v0.24.12,
  v0.24.13 and v0.27, and v0.30.7–v0.30.9 in the installed app.

Daily use doesn't count as checking.

**The two most useful checks:**

1. **Phone:** on the installed build, record a memo and lock the screen. Does it get transcribed? That is
   v0.26's whole point, and no test can reach it.
2. **Desktop:** on an installed 0.12.x or later, open a Vault that has boxes. v0.24.9's one-time layout
   pass is the only thing that delivers v0.24.7's fix.

**How to check safely** (neither touches the real install or Vault):

- A dev build against a backup copy of the real Vault, with a different app id and Phone sync
  off (how v0.28 was checked).
- A release build under a test identity (`TesseractTest`, port 7415), driven through
  WebView2's debug port, plus a debug test APK (`com.v3sper.tesseract.test`) installed beside
  the real app and driven over ADB (how v0.30.2 and v0.30.3 were checked).
- Either way: **Tauri's installer closes any running `desktop.exe`**, including the real app.

## Left to build (audited 2026-10-09)

**Build?** is the user's call: **yes** (build it), **no** (drop it; mark the plan superseded or
parked and delete the row), **?** (not decided yet). Every row starts at **?**; the
Recommendation column is Claude's suggestion from the audit, not a decision. Change the column
when deciding, and record a "no" in the plan's Status line in the same session.

| Item | Plan | State in the code (2026-10-09) | Build? | Recommendation |
|---|---|---|---|---|
| **Urdu-script → Devanagari converter** (after v0.37.2) | `v0.37.1-hindi-latin-script.md` § "Step 3, still to build" | Not built: only the hook (`convertScript` / `convert_script`, returns nothing). 0 of 418 FLEURS Hindi clips needed it once detection was limited to the memo's languages (2026-12-20). Both devices count each wrong-script memo since v0.37.2, latest outcome per memo (phone Diagnostics, desktop `script-checks.jsonl`). | ? | The user's decision (2026-12-21): keep it on the list and decide from the real-use count. |
| **transcribe.cpp on phones with 16 KB memory pages** (after v0.37.2) | none yet | `libtranscribecpp.so` and `libtranscribecpp_v82_dotprod.so` are linked with 4 KB ELF LOAD alignment (checked in the test APK of `3ae082b8`, 2026-12-22; the other 48 arm64 libraries are 16 KB ready), so Nemotron and SraVaani won't load on a phone with 16 KB pages. The user's phone has 4 KB pages, so nothing is broken there. | ? | Small: link the transcribe-cpp build with `-Wl,-z,max-page-size=16384` the next time it is rebuilt. |
| **Memos cleaned into what the user meant** (after v0.37) | none yet; research `tmp/research/transcript-cleanup.md` (2026-12-10, to be moved into `docs/research/voice-transcription/` with the plan) | Not built. Asked for by the user 2026-12-10: transcripts are 1:1 today; the user wants self-corrections applied ("13 plates, actually no make that 15" → 15 plates), fillers removed (umm, ahh; Hindi/Hinglish ones too), and people's names recognised. Decided so far: edits apply automatically with the recognizer's original kept and one tap away; a name is written with a matching contact's spelling when one exists, otherwise as heard, and a spelling the user corrects is remembered for later memos; names come from the Vault plus the user's own list plus phone contacts. Open: how clean-up ties to the Fast/Balanced/Accurate slider and the transcription mode (phone rules / phone model / desktop model). | yes | Plan it as its own phase after v0.37.1 (the Latin-script converter); first quality trial on the desktop's Qwen3-8B, then measure the phone's Qwen3-1.7B. |
| **Contacts and names, ported from Diktafone** | none yet | Not built. The user's decision (2026-12-10): the name-handling for the clean-up above comes from the whole Diktafone contacts setup (the project the phone app was forked from, ADR-0011), brought into Tesseract with its own plan. Until then the clean-up uses Vault names and the user's own list. | yes | Plan it together with, or just before, the clean-up phase, since the clean-up's name rule reads contacts. |
| **Vault graph** (v0.42, desktop) | [v0.42-vault-graph.md](docs/plans/v0.42-vault-graph.md) | Built on the graph branch, pending release. The Inspector's Show in Graph, or the sidebar when Graph is the main view (v0.42.1, Settings → General), opens an orbiting view with three groupings, a detail panel and Relationship editing. As the main view it adds things through the Ctrl+N create bar. | yes | Check the motion on a representative Vault copy and profile dense fans at Windows display scales before release. |
| **Show the phone's text before a conflict choice** (after v0.36) | none yet; `KNOWN_ISSUES.md` § v0.36 "Conflict choices are made without seeing the phone's text" | Not built (2026-11-22): the strip and the card toast say "Changed on your phone" without the phone's words; restore replaces whatever is stored when it runs. Replaced text always goes to History first. | ? | Yes, small: a preview of the phone's text in the strip/toast, and restore refuses if the note changed after the click. |
| **Pairing says when the phone can't reach the desktop** | none yet | Not built (2026-11-22, the user's todo): scanning the QR on a phone that can't reach the desktop (not on Tailscale, Wi-Fi fallback off, or the old WSL-address bug) shows nothing on either device. The phone should say "Can't reach your desktop. Is Tailscale on and signed in on this phone?" after the request times out. **If the v0.32 iroh connection replaces Tailscale + LAN, this may not be needed** (iroh dials the desktop by key, not by address). | ? | Wait for the iroh decision; build only if Tailscale + LAN stays. |
| **v0.37** the phone asks before overwriting newer desktop text | `v0.37-phone-asks-before-overwriting.md` | Not built; chosen by the user 2026-11-19 (to be built after v0.36). | yes | As planned. |
| **v0.38** canvas text cards open a floating Notes editor | `v0.38-floating-note-editor-on-canvas.md` | Not built; chosen by the user 2026-11-22 (after v0.36/v0.37). | yes | As planned. |
| **v0.39** drawings are read from their picture, not their coordinates | `v0.39-drawings-are-read-not-their-coordinates.md` (ADR-0057) | **Built 2026-12-08** on branch `t3/embedding-input-exceeds-batch-size`, not merged; test desktop checks pending (§ "Built recently"). Before it: Today a drawing's scene JSON is its embedding, search and summary input (`embed_input_for`); one drawing's embed fails for good (2,646 tokens > 2048). | yes | As planned: one phase (the user's choice), now also keeping photos dropped into drawings and saving the last strokes on close. |
| **Spanish, French, German, Italian, Portuguese on the phone** | none yet | **Not built.** Setup finds no model for them. Parakeet got 3.6 to 5.1 % of words wrong (40 clips each, 2026-12-23), 669 MB, no timed lines. | later | A later version (user, 2026-12-24): first compare with Nemotron and Whisper small on the same clips; the tools are ready. |
| **v0.40.2** more Indian languages for voice memos | `v0.40.2-more-indian-languages.md` | **Not started.** Setup offers Hindi as the only Indian language. SraVaani 1.5 (v0.40) covers the others, unmeasured here. | yes | After v0.40 ships: measure Bengali, Marathi, Gujarati, Punjabi, Kannada, Telugu and Tamil on both models first. |
| **v0.40.3** calmer cards in the Inbox and on canvases | none yet; mock `screenshots/desktop/spacing-canvas-proposal.png` (local) | **Not built.** Full note cards 137 → 154 px, 24 px between cards. Rust's heights (`nominal_card_h`, `CARD_GAP`) and one re-layout of self-arranging boxes change with it; locked boxes and loose cards could touch. | yes | After v0.40 as its own PR (user, 2026-12-24), tried first on a copy of the real Vault. |
| **v0.41** the desktop picks its AI models by how powerful the PC is | `v0.41-the-desktop-picks-models-by-pc.md` | **Planned only.** Every PC gets the same models today; the AI level changes only the tidying. **First run's slider already says "Also changes the speech model"** (v0.43, the user's choice), which is untrue on the desktop until models follow the level. | yes | After v0.40 is merged (user, 2026-12-24): measure lighter models first. |
| **v0.31.5** summaries say only what was written | `v0.31.5-summaries-from-what-was-written.md` | **Not built**, none of its 4 changes: `drain_title_summary` sends any input (`jobs/mod.rs` ~1575), `TITLE_SUMMARY_SYSTEM` still "1-3 sentences" and the schema still requires `summary` (`ai/prompts.rs:37–51`), `apply_title_summary` writes unchecked (`jobs/mod.rs:443`), drawings still embed raw JSON (`embed_input_for`, `jobs/mod.rs:286`; moved to v0.39 on 2026-12-07). No branch or commit has it. | ? | Yes, as one phase with v0.31.4 changes 5–6: invented summaries become invented tags. |
| **v0.31.4 changes 5–6** tag from the note's own text; a floor for short notes | `v0.31.4-tags-that-fit.md` (changes 1–4 shipped as v0.31.18) | **Not built**: `TAG_CANDIDATE_BODY` is still `COALESCE(o.ai_summary, …)` (`sync/mod.rs:1204`); no word-count floor in the tag pass (v0.31.26's `TAG_MASK_MIN_WORDS` is a different rule). | ? | Yes, with v0.31.5. |
| **v0.31.4 change 7** Rebuild AI tags on the real Vault | same | The user's own step; not recorded as done. v0.31.23's range picker is the tool. | ? | After v0.31.5 lands, so the rebuild uses the better input. |
| **v0.31.6** long phone memos transcribed in pieces cut at pauses | `v0.31.6-whisper-in-pieces.md` | **Not built**, none of its 7 changes: one `ctx.transcribe` per memo (`transcription.ts:71`); the only WAV read is the 4 KB header. | ? | No for now: `desktop` mode (v0.31.11) sends long memos to the GPU. Worth it only if long memos are often transcribed away from the desktop. |
| **v0.31.27** a project's sub-tags stay on their own notes | `v0.31.27-a-sub-tag-must-beat-its-parent.md` | Plan only; three options, none chosen; no code. | ? | Choose an option and simulate before building; it is the main reason the tag test is at 18%, not under 10%. |
| **v0.23** the phone drafts only a title | `v0.23-mobile-draft-is-a-title.md` (ADR-0034 reserved) | **Not built**: `modelManager.ts:31–34` still loads `Qwen3-1.7B-Q8_0.gguf` (1.83 GB); `moldParse.ts` still parses title, summary and tags. v0.30.6 stops the draft once the desktop's title arrives; v0.31.11's `desktop` mode skips it. In `phone` and `both` mode the 1.83 GB model still runs (three low-memory kills, 2026-09-29). | ? | No to the plan (the mode setting is the better answer), but switch the file to Q4_K_M (~1.1 GB) as a small phase: the plan itself calls Q8_0 unintended. |
| **v0.29** hand a memo to the desktop | `v0.29-the-handoff.md` (ADR-0043) | **Not built.** `desktop` mode meets exit criteria 4, 5 and 9, only for memos captured in that mode. Unmet: 1 "Now transcribing" with elapsed time (`queue-row-state.ts:37` only labels the row), 2 Pause, 3 per-row hand-over, 6 take back, 7 reclaim timeout, 8 the six-hour rule (`TRANSCRIBE_ABANDONED_AFTER_MS`, `sync/config.rs:154`, applied at `jobs/mod.rs:486`). | ? | No: mark superseded by v0.31.11; the six-hour rule stays as the safety net. |
| **v0.17.1** ink overlay: pen, eraser, connector arrows (also v0.6's arrows) | `v0.17-custom-canvas.md` §(b) (ADR-0021 reserved) | **Not built**: `CanvasSurface.tsx` has an `overlay` prop (lines ~116, ~702) no screen passes; `save_canvas_scene` (`commands/canvas.rs:522`) has no UI caller; `manual_canvas_arrow` exists only in the schema. | ? | — |
| **v0.22** encrypt the local-Wi-Fi fallback | `v0.22-encrypted-transport.md` (ADR-0033 reserved) | **Not built**: `app.config.ts:48–52` `usesCleartextTraffic: true`; the desktop serves plain HTTP (`server/mod.rs:540–555`); `apps/mobile/modules/` has only `pipeline-service` and `share-intent`. The fallback is off by default since v0.24.11. | ? | Needed only before anyone turns the fallback on. |
| **v0.7 `collection_suggestion`** Insight ("this belongs to Startup X", the v0.7 plan's example) | `v0.7-insights.md` (deferred there) | **Not built, and was listed nowhere until this audit**: the kind is in the schema (`0001_init.sql:126`), `insights/scan.rs` never emits it, `Insights.tsx:485` returns null for it. | **no** (2026-10-09) | Deprecated in the v0.7 plan: Sync already files unfiled Objects; `collection_tag` covers the Collection Tag. |
| **v0.11 phone Insights feed** | `v0.11-mobile.md` (deferred there) | **Not built**: `api.listInsights` exists (`api/client.ts:856`), no screen calls it. | ? | — |
| **v0.5 Windows OCR** before the image model | `v0.5-generative-layer.md` | Not built: no `OcrEngine`; `extract_text` reads only a PDF's text layer (`jobs/mod.rs:1162`). | ? | Only if v1.0's speed check shows the image model is too slow. |
| **Attach menu** ("Photo or video" / "File") and other file types | none (`after-v0.31-backlog.md` §3) | Not built; deferred by the user 2026-09-30. Other file types need a "File" Object type and an ADR. | ? | — |
| **Tailwind clean-up, phases 6–7** | `tailwind-consolidation-desktop.md` | Phases 1–4 converted, never clicked through; `rail.css`, `bookmark-card.css`, `audio-player.css` still on disk, commented out (deleting needs permission). Phase 6: `ctx-menu.css` is 53 lines with **four** live users (`BoxContextMenu`, `CardContextMenu`, `ImageLightbox`, `TextContextMenu`) and a stale import in `Folders.tsx:89`, so the plan's 45–60 min estimate is low. Phase 7: no `--text-*` in `global.css`; 49 inline `fontSize:` and 109 `text-[Npx]`. | ? | — |
| **macOS port**: the rest of it | `macos-port.md` | **Mostly built** (2026-12-25, branch `Nishant/macDev`, not merged). It opens, keeps notes, quits safely and behaves like a Mac app (§ "Built recently"). It installs from its `.dmg`, and all five AI models work. **Left:** a real log-out and restart; sync with a real phone, local network, sleep, USB backup; a release that carries Mac files, and one real update. | yes | Work `user_test.md` § "macOS port", then the pull request. Moving the real Vault to the Mac is the user's call (plan, D1). |
| **iPhone trial**: check it on a real iPhone | `ios-eas-lane.md` (still parked) | **Runs on a real iPhone, partly checked** (2026-12-25, branch `Nishant/macDev`). Works on the simulator from commit `0e7d248`: pairing, sync both ways, every tab. On an iPhone 15 Plus: opening, pairing, a note and a memo work; photos and the rest are unticked. Speech models on the phone, sharing from other apps, attaching files and work while the app is closed are Android-only (`KNOWN_ISSUES.md` § "iPhone trial"). | ? | Install it with `docs/ops/run.md` § "iPhone", then work `mobile_test.md` § "iPhone trial (macOS port)". A release stays parked (ADR-0011). |
| **Launch at startup, phase 3 (macOS)** | `launch-at-startup.md` | Wired (`MacosLauncher::LaunchAgent`, `lib.rs`), works on a Mac in the installed app, with a simulated login (2026-12-25). The window behaviour is decided and built (2026-12-25): ✕ hides, the Dock and the menu bar bring it back. Left: a real log-out and restart. Development builds never register. | ? | Part of the macOS port's step 5. |
| **v1.0 polish** | `v1.0-polish.md` | 5 open items, listed below. The text slot has no embedding fallback (`ai/slots.rs`). | ? | — |
| **Dependency CVEs** brace-expansion, image-size | `docs/ops/security_findings.md` | No override in the root `package.json`. | ? | — |
| **Phone stubs from the app it was copied from** | none | `apps/mobile/src/ai/embeddings.ts` (`embedText` always throws "implemented in M5") and `ai/extraction.ts` (imported by nothing). Look like real code; no phase uses them. | ? | Delete both (needs the user's yes). |
| **The Obsidian import holds the database lock for the whole import** | none (found 2026-10-19, `docs/plans/v0.33-import-without-db-lock.md` § "Other copies under the lock") | **Not built.** `import_obsidian_vault` (`obsidian/mod.rs`) takes `AppState.db` for `import_obsidian_core`'s single transaction, which copies every embedded and loose image with `persist_attachment_from_path`. It is async, so it ties up a runtime thread, not the window, but every phone request and desktop command waits for the whole import. | ? | Same pattern as v0.33 if big Obsidian vaults are imported while the phone syncs; otherwise leave it (it is a one-time action). |

Not a gap: v0.24.3's "search compares vectors uncentred, Sync centred" is still true
(`mean_center` only at `sync/mod.rs:352`), and was kept on purpose on 2026-09-29 (v0.31.1).

Everything else raised in the 2026-09-28 → 30 test runs (decisions waiting on the user, watch
items, unchecked steps, cleanup waiting for permission) is collected in
`docs/plans/after-v0.31-backlog.md`.

**v1.0 polish** (`docs/plans/v1.0-polish.md`): five open items.

- [ ] Try each model's fallback — the text-embedding slot has none registered yet.
- [ ] Check memory use against 16 GB RAM and 8 GB VRAM.
- [ ] Restore a backup from the external SSD once, end to end.
- [ ] Decide every old flag from v0.1–v0.12: fixed, accepted or postponed.
- [ ] Use Tesseract alone for three weeks, with the old tools put away. This is the real v1.0
      test.

## Parked on purpose

| Plan | When | Why |
|---|---|---|
| `docs/plans/ios-eas-lane.md` | 2026-07-20 | Android isn't soak-tested, there's no Mac for debugging, and it's for one tester. Revisit after v1.0. |
| `docs/plans/tags-as-a-clustering-signal.md` | 2026-07-30 | Too few tags in the real Vault to help. Would need its own ADR. |

## Open bugs and security

The loose ends of finished phases (v0.5 OCR, v0.6 arrows, the three v0.18 memo items) moved
into § Left to build on 2026-10-09.

**Open bugs** (details in `docs/records/KNOWN_ISSUES.md` under the version):

| Bug | State |
|---|---|
| Tauri's installer kills any running `desktop.exe`, by name (v0.30.2) | **Needs a decision:** give the exe a unique name (`mainBinaryName`). That moves the path autostart points at and leaves the old exe until an uninstall. |
| A stale "Sync failed" stays after re-pairing (v0.30.3, phone) | Minor; clears on the next sync. |
| With notifications denied, the recording service keeps running after the recording (v0.30.3, phone) | Minor; nothing shows, but the app stays "active". Needs a patch to audio-studio (in the root `package.json`). |

**Security, still open** (details in `docs/ops/security_findings.md`):

- Phone tokens never expire; a stolen one works until revoked by hand.
- The link-preview address check can be fooled by DNS answering differently the second time.
- Four dependency warnings remain (two pinned on purpose, two with no fix yet; build-time only).
- Hardening not done: no content security policy, unrestricted "open URL/path" permissions,
  no check that file paths stay inside the Vault.
- A 401 reveals the Vault's id to anyone who can reach the port (accepted for now, v0.30.2).

Five unticked `ROADMAP.md` boxes are decisions *not* to do something (phone folder thumbnails,
re-tagging a renamed Collection, photo sharing, the unencrypted fallback, old Android icons).
Leave them.

## Built recently: what's checked, what isn't

Releases: 0.12.0 = v0.28, 0.12.1 = v0.28.1, 0.12.2 = v0.28.2, 0.12.3 = v0.28.3, 0.12.4 = v0.30
and v0.30.1, 0.13.1 = v0.30.2, v0.30.3 and v0.30.4, **0.14.0 = v0.30.5–v0.30.7, 0.14.1 =
v0.30.8–v0.30.10, 0.14.2 = v0.30.11**. Published: 0.12.0, 0.12.1, 0.13.1 and 0.14.0. 0.12.2–0.12.4 were local cuts,
so the updater took an installed 0.12.1 straight to 0.13.1. 0.14.1 is tagged and built locally
only; its CI run was refused over GitHub billing. 0.14.2 is built locally only, with no tag.
v0.30.12 changes only the release scripts and is in no build. v0.30.5 is CI-only and ships in no app build.

| Phase | Checked | Not checked |
|---|---|---|
| **v0.28** desktop transcription | End to end on real memos (`done=4 failed=0`). | The CPU build; a non-AAC recording; re-running the title jobs that failed from low GPU memory. |
| **v0.28.1** one folder per model server | 5 tests. | Both servers starting from their new folders in the app. |
| **v0.28.2** "Retry failed" | 4 tests on a real collision. | The button actually retrying in the app. |
| **v0.28.3** model-server download; local release | Tests; checked against GitHub's live API. Two APKs built this way. | The download finishing in the app; the APK's signature (`apksigner`). |
| **v0.30** Background work panel | Layout, in 35 screenshots. | Everything it does — 7 checks in `user_test.md` § v0.30. |
| **v0.30.1** transcription queue row | A test stops the cause coming back. | That it draws — never on a phone. |
| **v0.30.2** Vault survives a reinstall | 83 checks on an installed test build; 6 on a test phone. | The installer's own screens, upgrading from 0.12.4, a real logout. |
| **v0.30.3** disconnect from either side | 40 desktop and 10 phone checks on test builds. | Unsynced changes warning, other confirm dialogs, recording with notifications denied. |
| **v0.30.4** tidier Settings, aligned buttons | Desktop layout in the browser mock; 2 tests. | Everything on the phone; the desktop's real Tailscale row, engine download, pairing, backup, rebind. |
| **v0.30.5** release builds start warm (CI only) | `actionlint` clean; 5 static tests, each proven failing. 0.14.0 (2026-09-25) was the first CI release after it and went green in 47 minutes. | Nobody has read that run's `android-cache` "ccache statistics" (zero calls = the launcher never reached CMake). The second, warm release hasn't happened: 0.14.1's jobs were refused over billing. |
| **v0.30.6** a memo shows its transcript at once | 15 tests (10 jest, 5 bun), proven failing. | Everything on the phone (`mobile_test.md` § v0.30.6). |
| **v0.30.7** a canvas opens readable | 8 tests (6 bun, 2 cargo); the browser mock. | The installed app (`user_test.md` § v0.30.7). |
| **v0.30.8** in-app "Are you sure?" | 4 visual specs in the browser mock (dark, light, Custom Canvas, from a Radix menu); 6 tests, proven failing. | Everything in the installed app: no Windows box on any of the nine confirms, the theme switch, the keyboard in WebView2. |
| **v0.30.9** tooltips in the app's style | 5 visual specs in the browser mock (dark, light, drawing editor); 7 placement tests, proven failing. | That no Windows tooltip appears in the installed app, anywhere; the theme switch; wheel and Alt+Tab while one is up. |
| **v0.30.10** Send's glow is round | 3 tests, proven failing; mobile typecheck and lint. | Everything on the phone (`mobile_test.md` § v0.30.10). v0.30.4's version of this fix was ticked and didn't work; six other `elevation` glows are unchanged. |
| **v0.30.11** backup sees a USB SSD, refuses the Vault's disk, dates its snapshots | 5 cargo, 4 bun and 4 visual tests, each proven failing; on the user's machine `list_removable_drives()` returned the SanDisk `E:\` and the disk numbers told `C:`, `D:`, `E:` apart. In the local 0.14.2. | Everything in the app (`user_test.md` § v0.30.11): the picker, Back up now, the refusal, unplugging, the dates. Thunderbolt NVMe enclosures still don't show. |
| **v0.31** share to Tesseract from other apps (Android) | 23 jest and 11 bun tests, proven failing. On the phone (unpaired test build, ADB): share targets, the sheet for a link, text and a real photo, the keyboard, Save, Cancel, the headless task cold and warm (the spike: it works), the drain, "Open in Tesseract", a normal launch after a background run, and the fix for the task never ending (found on that run, then checked on a rebuild). | Everything that needs pairing or Whisper (reaching the desktop, "Next open", the Stream, a voice note's decode); multi-item, PDF, video, 200 MB, light mode, Recents (`mobile_test.md` § v0.31). |
| **v0.31.1** fixes from the 2026-09-28 run | Desktop half on the test desktop; phone half on test APKs (`mobile_test.md` § v0.31.1); a fresh pairing, a re-pair, and a re-pair after "Forget on this phone only" by QR on 2026-10-01. | A fresh install's first pairing (clear the test app's data: the models download again). |
| **v0.31.2** shorter Whisper window for short memos | On a test phone 2026-09-30. | Its 10 s window can loop; v0.31.10 makes such transcripts drafts. |
| **v0.31.3** bookmark page details; **v0.31.7** search fixes | Desktop live; v0.31.7 also on the phone. | Fetching descriptions for older bookmarks (needs the user's OK). |
| **v0.31.8–v0.31.11** offline sync fails fast, one memo player, draft transcripts, the transcription mode | On a test APK and the test desktop 2026-09-30. | — |
| **v0.31.12** evening-run fixes | On a test phone 2026-09-30 and 2026-10-01. | The orphaned-recording recovery (needs "Don't keep activities" and a spoken memo); a revoked phone with an upload in flight (half: the phone left before an upload started). |
| **v0.31.13** Attach button | All five boxes on a test phone 2026-10-01. | The "unsupported file" refusal can't be reached from DocumentsUI (jest only). |
| **v0.31.14** a stalled sync is abandoned; sync traced to logcat; one walk at a time; mDNS permission | On a test phone 2026-10-01. | The 4-minute hang itself never came back to be timed; its likely cause is fixed in v0.31.15. |
| **v0.31.15** Disconnect warns on both apps; another Vault asks first (ADR-0051); badges 99+; downloads off the shared native thread, two at a time; Cancel pauses the scanner | On a test phone and the test desktop 2026-10-01/02, with a second test Vault and a scripted phone. | The download fix on a slow link (only a fast one was available); the LAN-address half of mDNS. |
| **v0.31.16** a note opened from a canvas has a Back | 2 Playwright specs in the browser mock, the first proven red. | On the test desktop (`user_test.md` § v0.31.16), after a rebuild. |
| **v0.31.17** fixes from the 2026-10-02 run (titles to the phone, comment clear, editor toolbar, list refresh, Back in Browse, comment search, memo length, selection colour, a Settings field) | 57 tests plus 1 Playwright spec, each fix's test proven red. | Everything on a test APK (`mobile_test.md` § v0.31.17) and the test desktop (`user_test.md` § v0.31.17). |
| **v0.31.18** AI tags that fit (plan v0.31.4's changes 1–4), and Rebuild AI tags covers the whole Vault | 5 cargo tests, each proven red. On the TesseractTest copy 2026-10-03: unrelated AI tags 38% → 17% on 20 real-Vault Objects judged by hand. | The plan's target (under 10%, 80% kept) isn't met; three open issues in `KNOWN_ISSUES.md` § "2026-10-03 tag test"; changes 5–6; the real Vault's rebuild (the user). |
| **v0.31.19–v0.31.22** review fixes from PR 33 (stale push clear, pull repair point, one config lock, the cleartext-search gate, share caps, streamed upload, mode at capture, newest mode wins) | Their tests, merged and passing 2026-10-03. | Everything on a phone and the test desktop (`mobile_test.md` / `user_test.md` § v0.31.19–22). |
| **v0.31.23** re-tag what you choose, in the background | Built 2026-10-04: one `suggest_tags` job per Object, a range picker with an estimate, "Re-tag these" on Search/Timeline, "Re-tag" on a card, a filling percentage bar with Cancel in Settings and Background work. 10 cargo and 4 bun tests plus 7 Playwright specs, each proven red; screens checked in the browser mock. | Nothing on the desktop: `user_test.md` § v0.31.23 passed 10/10 on the TesseractTest desktop 2026-10-04 (Cancel after v0.31.25). Left: the first estimate runs about 2× long, a relaunched run waits ~80 s (both `KNOWN_ISSUES.md` § "2026-10-04 re-tag run"). |
| **v0.31.24** Back to the open Collection; a stalled upload gives up; restart refusals say so | 7 tests plus 2 Playwright specs, each proven red; Back checked in the browser mock. | A test APK for the resend (`mobile_test.md` § v0.31.24). The test desktop passed all six boxes 2026-10-04. |
| **v0.31.25** Cancel stops a re-tag run; its toast counts that run; the Folders rail opens the start page | 4 cargo tests and 1 Playwright spec, each proven red; checked on the test desktop 2026-10-04 (`user_test.md` § v0.31.25). | Nothing. |
| **v0.31.26** AI tags asked once per version, room for the exact tag, a word isn't proof (ADR-0052) | 11 cargo tests, each proven red. Tag test on the TesseractTest copy 2026-10-04: real notes 23% → 12% unrelated; a second Sync 3.5 s with 0 asked. | The target (under 10%, 80% kept) isn't met: 18% on real notes after the 2026-10-05 re-run, mostly a project's sub-tags on its other notes (`KNOWN_ISSUES.md` § "2026-10-04 tag test"); the real Vault's rebuild (the user). |
| **v0.31.29** fixes from the 2026-10-08 phone run (the dark editor toolbar, a title opening at its end, queue trace lines) | 6 bun tests, proven red. | On a phone (`mobile_test.md` § v0.31.29), after a test APK build. |
| **v0.31.27** a project's sub-tags stay on the notes they describe (plan only) | Planned 2026-10-05 from the v0.31.26 tag test: 4 of the 6 unrelated tags on real notes are HackerHut sub-tags on other HackerHut notes. | Not decided: three options in `docs/plans/v0.31.27-a-sub-tag-must-beat-its-parent.md`; simulate before building. |
| **v0.21.5** AI title, naming and tag calls run two at a time (`-np 2`, `-c 8192`) | Built 2026-10-08: 3 cargo tests, each proven red (the argv, the client's limit and failure isolation, every pass calling through the shared stream). | Everything on real hardware (`user_test.md` § v0.21.5): the speed-up (plan target: a ≥ 20-candidate tag pass in at most 70% of the old time), peak VRAM under 7.0 GB, tokens/second not below the old figure. Rebuild AI tags (re-tag jobs) still runs one at a time. |
| **v0.31.36** a double-click in the Tags tab opens images (the preview) and bookmarks (the browser) | By hand in the browser mock (image, bookmark, note, memo, Back). No automated test. | The test desktop (`user_test.md` § v0.31.36): the real preview and the default browser. |
| **v0.31.37** Re-tag checkboxes only in a selection mode (Timeline's Re-tag…, Search's Select) | 2 new and 2 changed Playwright specs, the new checks proven red; screenshots of both screens in both states in the browser mock. | The test desktop (`user_test.md` § v0.31.37): a real re-tag run, File as Collection from the list, dark mode. |
| **v0.32.2** the phone updates only by signed APK: `expo-updates` uninstalled, OTA config and the `publish-ota` job gone (ADR-0018 amended 2026-10-17) | `scripts/lib/no-ota-updates.test.ts` (6 tests, each proven red); bump on a scratch copy touches 7 files. | A clean release APK build in WSL: no `expo.modules.updates` in its merged manifest, dex or assets. On a phone (`mobile_test.md` § v0.32.2): the test app over an older test build (no update check at launch, data and pairing survive) and a release-signed APK over a release-signed 0.16.1. Settings' "Check for updates" can't see releases while the repo is private (`KNOWN_ISSUES.md`, 2026-10-17); it waits on the self-hosted release endpoint. |
| **v0.32.1** the phone's data stays out of Android backups: `allowBackup` false in `app.config.ts` and the committed manifest, Android 12+ `dataExtractionRules` excluding every app storage domain from cloud backup and device transfer, and `plugins/withNoBackup.ts` so a prebuild keeps them | `scripts/lib/no-android-backup.test.ts` (9 tests, each assertion proven red); `expo config --type introspect` shows both attributes on the generated manifest. | A test APK build in WSL (the manifest merger accepting both attributes) and the phone (`mobile_test.md` § v0.32.1): `ALLOW_BACKUP` gone from `dumpsys package`, `bmgr backupnow` refused, the app opening and syncing as before. A device-to-device transfer needs a second Android phone. |
| **v0.33** importing a file onto a canvas copies it without the database lock: the copy goes to `attachments/<id>.<uuid>.part` on a blocking thread, then one short transaction writes the rows and renames the file into place; a failed copy or insert leaves no Object and no file. The command is async now (`import_files_to_vault`); the Trash's orphan sweep skips a `.part` under a day old | 8 cargo tests (bytes identical and no `.part`; a failed copy and a failed insert each leave no Object, row or file; the lock is free while a copy is stalled; a `.part` dated now, even from a read-only source; a trashed canvas gets nothing; the sweep keeps a fresh `.part`), each proven red. Reviewed by CC_Alt Opus high and Codex GPT-6-Sol high. | Everything on the test desktop (`user_test.md` § v0.33): a 200 MB import while the phone syncs, the window and the phone's requests staying responsive, nothing left in `attachments/` after a failed import. |
| **v0.34** (UI polish branch, PR #48) UI polish overhaul: one type, weight, radius and icon system, calmer palette in both themes | 7 new tests, 5 new light-theme visual specs and 2 visual checks; all 81 visual specs in the browser mock; the reviewed screenshots. | Everything on the real app (`user_test.md` § v0.34) and on a phone, where the shared colours changed (`mobile_test.md` § v0.34). |
| **v0.35** (UI polish branch, PR #49) mobile UI polish, stacked on v0.34 | Nine review rounds with invented data on the real phone, in both themes; every shot opened by eye; an independent code review; tests for the fixture's guards and search highlighting, proven failing. | Everything with a real Vault (`mobile_test.md` § v0.35): a long Notes list, typing in the note editor, whether embedding the font slows opening a note, and a thin-strip image seen once. Semantic results, pairing, and failed or in-progress sync weren't in the review set. |
| **v0.35** note version history (desktop half, ADR-0055): `object_versions` (migration 0025), a version every 5 minutes of editing from every Note writer (desktop, Canvas text card, phone push/PATCH as Phone, creation, Obsidian import), a checkpoint on leaving a Note, restore through the normal update path, `versionHistoryDays` (default 30) with a daily prune, the History panel on the Notes screen, `GET /objects/:id/versions[/:versionId]` | 38 cargo, 22 bun and 13 Playwright tests, each proven red (the phone restore route and the cleartext refusal included), including the fixes from two independent reviews (save-before-restore without a phantom save, note switching blocked during a restore, atomic writes, cache seeding, panel refresh, phone label on checkpoint, wikilinks on restore with the editor's parser for markdown); 6 Playwright checks in the browser mock (light and dark). | The installed app (`user_test.md` § v0.35): real autosaves and the 5-minute rule, a restore racing a last keystroke, a markdown note, a phone edit's badge, the restore reaching the phone, the prune on a real Vault; `api-smoke.ps1`'s new step against a live desktop. |
| **v0.36** the desktop hears phone edits: every phone write route announces `objects-changed` with the changed ids after its database guard drops (nothing on a no-op retry or a refused write); every desktop Object view refreshes without a focus change; an open note reloads in place when clean, or shows "Changed on your phone" (Load phone's version / Keep mine, autosave held, the phone's text checkpointed to History first) over unsaved typing; nothing reloads mid-restore | 8 cargo, 15 bun and 6 Playwright tests (browser mock, light and dark), each proven red; full suite green. | The installed app and a real phone (`user_test.md` § v0.36): the device-run scenario, the strip, Keep mine / Load, restores racing a phone edit. Known gaps: Search's held results don't refresh; a Canvas text card's open editor doesn't follow (it shows the stored text once you click away). |
| **v0.37** one-tap AI setup (speech) | Setup machinery, ranker and language picker with tests; the whisper.rn UTF-8 repair checked in the phone lab; self-tuning from real memos passed four independent reviews (final: ship), bun 456 / jest 749; the phone lab measured about 50 models. | Nothing on a real setup flow yet. `SPEECH_MEASUREMENTS` now holds the lab rows plus, since 2026-12-09, Nemotron on each production transcribe.cpp build (lab-10), so on the lab phone Hindi picks SraVaani 1.0 (catalogued 2026-12-09), English + Hindi picks Nemotron and English picks Parakeet / Whisper small — none of it seen on a phone; the i8mm build is removed (2026-12-10, the user's decision: 12–21 % slower than dotprod in an alternating-order A/B, same word error; the lab-12 APK without it is built, not yet on a phone); `V3SPER/sravaani-1.0-gguf` is public since 2026-12-09 (the user's decision; the copyright line stays "Copyright (c) 2026 ARTPARK-IISc" with an explanatory note; an anonymous `HEAD` on the pinned Q8_0 URL answers), and the release preflight's `downloads:check` now fails on any pinned model or runtime URL that does not answer anonymously; the Hindi script setting and romanizer are v0.37.1 (next row); `mobile_test.md` § v0.37 unworked. |
| **v0.37.1** Hindi transcripts in Latin letters (ADR-0060 amended 2026-12-10) | Rule-based romanizer shared by both apps (one JSON table, a TS and a Rust copy pinned equal by `romanize-parity.json`), 95.0 % held-out word accuracy on a 165-sentence gold set; the recognizer's text kept (`transcript_original`, desktop 0028 / phone 18), the shown transcript derived and re-derived on a toggle without version moves; synced `hindiScript` setting on both Settings screens; tests in all four suites, each proven red; the desktop screens rendered in the browser mock. | Nothing on the test desktop or a phone (`user_test.md` / `mobile_test.md` § v0.37.1); English loanwords and names spelled in Devanagari outside the word list come out phonetic ("telivijan"); search finds only the shown script; memos from before the phase stay as they are. |
| **v0.37.2** Phone or Desktop: the Both transcription mode is retired (ADR-0061) | Two modes on both apps; Both → Phone by a one-time, idempotent migration on each side (desktop `config.json`, stamp kept; phone setting and queued memos, `MIGRATION_23`); older phones' drafts and their `PUT "both"` still accepted, a new phone reads an older desktop's `both` as Phone; the phone's draft writer and v0.37's hand-off removed; tests in all four suites (real config file, real SQLite migrations, both back-compat directions), each proven red; the desktop Settings row rendered in the browser mock. | Nothing on the test desktop or a phone (`user_test.md` / `mobile_test.md` § v0.37.2); an older phone build talking to a v0.37.2 desktop has not been run; short Whisper memos keep the shortened window with nothing correcting them (plan D7, the user's call); uncovered memos now wait instead of going to the desktop (plan D3). |
| **macOS port** (2026-12-25) | In the app on a Mac (M5, macOS 27.2.1), a development build and the installed app: first run, notes, a photo, a canvas, keyword search, `.m4a` and `.ogg` playback, ⌘ shortcuts, saving on quit, the red button, Dock and menu bar, all five AI models, launch at login (simulated), sync with a made-up phone over Wi-Fi. The full test suite passes there. | Everything unticked in `user_test.md` § "macOS port": a real log-out, a real phone, sleep, USB backup. Windows, for the shared code it changed (shortcuts, close, search history, AI setup). |

| **v0.31.30** a Tag in the phone's Browse opens its Objects, with counts on the Tags list; every desktop tag change reaches the phone, and migration 0022 repairs links already stale (ADR-0053) | Built 2026-10-09 → 11. 4 bun tests on the phone's schema in SQLite and 6 cargo tests (a scan for tag-link writers without the bump, eleven writer cases, the tag pass, a pushed draft, migration 0022 twice), each proven red. | Everything on a phone and the test desktop (`mobile_test.md` / `user_test.md` § v0.31.30). Known leftover: an Object whose last tag went before the upgrade by a re-tag or a phone draft stays stale (`KNOWN_ISSUES.md` § v0.31.30). |
| **v0.31.31** the memo view's extras: edit a transcript (both apps; the AI title and summary are redone), search marks when opened from Search (desktop), tap a line to play from there (both apps, ADR-0054, migration 0023 / `MIGRATION_15`), and Settings → Memo timings for older memos | 44 tests (18 cargo, 17 bun, 9 jest) and 6 Playwright specs in the browser mock, each proven red except two Playwright specs. | Everything on the test desktop and a phone (`user_test.md` / `mobile_test.md` § v0.31.31); the phone screens were never rendered; whether whisper-server honours `no_timestamps` per request; the 28-minute memo's time with timestamps on. |
| **v0.31.33** the desktop transcribes with timestamps off again, exactly as before v0.31.31, and queues one `segment_memo` job after each successful transcript for its timings (ADR-0054 amended 2026-10-12, migration 0024 `sync_jobs.auto`: such a job is no Settings run's and Cancel leaves it; the timing phase now runs after titles and captions) | Built 2026-10-12. 6 cargo tests (the request's shape, one job per transcript, none for `'user'`, new words clear old timings, an auto job outside the run's bar and Cancel, migration 0024), each proven red but the migration's. | Everything on the test desktop (`tmp/v0.31.33-docs.md` has the boxes for `user_test.md` § v0.31.33): the 28:30 memo's transcript back near 10,460 characters, its timing job's result, a short memo's lines tappable after the job, Settings' bar not showing auto jobs. |

| **v0.36.1** WhatsApp voice notes shared to the phone reach the desktop and are transcribed there: the upload drops Content-Type parameters (`audio/ogg; codecs=opus` got a 400 forever) and stores `application/ogg` as `audio/ogg`; the desktop decodes Ogg Opus with libopus (ADR-0056; desktop builds need CMake). Settings → About → Third-party licences lists every shipped crate, npm package, libopus, ONNX Runtime and bundled font with their texts (`bun run notices`, bundled by `tauri.bundle.conf.json`) | Built 2026-12-05. Cargo tests for the upload type, the `application/ogg` queue case, Opus decode (mono, stereo, no hint, truncated, gain, refused layouts, AAC unchanged) and the notices command; TS tests for the generator (libopus, ONNX Runtime, release wiring) and the view's helpers; 4 Playwright specs in the browser mock. Each proven red. Opus part reviewed by Codex GPT-6.1 Terra xhigh, licences by CC_Alt Opus high. | Everything on the test desktop and phone (`user_test.md` / `mobile_test.md` § v0.36.1): a shared note uploading and transcribing, the four stuck notes clearing, the list in a real installer build. The fixtures are generated (tones and a text-to-speech note in WhatsApp's encoding), not a real WhatsApp file. |
| **v0.39** drawings are read from their picture (ADR-0057): a drawing's typed text, not its scene JSON, is its input; its picture is rendered on leaving the editor and at startup, read by the captioning model (words, then what it shows), re-read only when its shape fingerprint changes, shown read-only in the editor ("What Tesseract read"); photos are stored first, then placed (drop from Explorer, paste, "Add photo"); the editor joins the close flush; migration 0026 | Built 2026-12-08, not merged. Five fix rounds after independent reviews (GPT-6.2 Astra high for rounds 0–3, CC_V3SPER Opus high for round 4; round 5 by CC_V3SPER Sonnet xhigh; round 6 fixed its Insights Merge bug and minor items). Full suite green: cargo 804, bun 668, jest 758; 257 Playwright specs in the browser mock (light and dark). New tests proven red. | Everything on the test desktop (`user_test.md` § v0.39): the failed "Clevani Hero Flow" job clearing, real captions and handwriting, a photo dropped **from Explorer** (the browser mock can't produce a real OS drop), the quit flush, "Aetrix" opening. The phone not showing the new picture and photo attachment rows was checked by reading the code, not on a phone. The test desktop needs a fresh Vault copy (earlier drafts of 0026 aren't repaired). |

## ADR numbers

59 written (0001–0062; 0054 amended 2026-10-12). **0021, 0033 and 0034 are reserved** for v0.17.1, v0.22 and v0.23 —
never reuse them. **Next free: 0063.**
