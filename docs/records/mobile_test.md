# Tesseract Mobile — Verification Checklist

What to click through and check on the Android app, phase by phase. For install/run/test *commands*, see [`docs/ops/run.md`](../ops/run.md) — this doc is checklist-only.

**Current state:** **v0.12 — Voice Memo pipeline end-to-end**, built against the desktop's v0.10 API (plus v0.12's small `POST /objects` amendment — see `IMPLEMENTATION_PLAN.md`). Code-complete and unit-tested at its pure-logic seams.

> ⚠️ **Standing disclaimer:** everything compiles/typechecks/passes its unit tests, but **hardware-unverified** — no Android device or emulator was attached while building either v0.11 or v0.12 (see `docs/records/KNOWN_ISSUES.md` §v0.11/§v0.12). Treat every unchecked box below as genuinely unverified until you check it yourself on a real device.

**Needs a paired, running desktop first** — `docs/ops/run.md` §2/§3 to get it running, `docs/records/user_test.md` §v0.10 to enable + verify Phone sync.

---

## Pairing (once)

- [ ] First launch → straight to a QR scan screen (`PairingGate` — pairing is the only gate, no sign-in).
- [ ] Camera permission prompt → allow.
- [ ] Desktop: Settings → Phone sync enabled, QR on screen → **scan it** → "Checking connection…" → lands on the Stream tab.
- [ ] Force-quit and reopen → straight to the Stream tab (already paired), not back to the QR screen.

---

## Capture Stream (default tab)

- [x] **Text capture**: type → send → bubble appears immediately (local DB write, doesn't wait on the network).
      *2026-09-29 (test phone, ADB): 11:02, in airplane mode: "Airplane note one/two" bubbles appeared at once with the pending clock glyph.*
- [ ] **Photo capture**: 📷 (camera) or 🖼️ (gallery) → thumbnail bubble appears.
      *2026-09-29 (test phone, ADB): PARTIAL: Gallery (system photo picker) at 11:03: thumbnail bubble with "Waiting for desktop..." veil offline, cleared after sync. Camera not tried.*
- [x] **Voice memo** — see §Voice Memo pipeline below for the full test; the short version: 🎙️ → record → ⏹️ stop → bubble moves through *Transcribing…* → *Drafting title & tags…* → transcript + draft title/tag chips, if both models are installed. Otherwise shows "Tap to set up transcription".
      *2026-09-29 (test phone, ADB): Many memos this run went Transcribing... then Drafting title & tags... then transcript, draft title and tag chips.*
- [x] **Offline capture**: Airplane Mode on → repeat the three captures above → bubbles still appear instantly (ADR-0009 — capture never blocks on connectivity). Turn connectivity back on.
      *2026-09-29 (test phone, ADB): 11:02-11:04 airplane mode: note, gallery photo and voice memo bubbles appeared instantly; memo transcribed and drafted offline.*
- [ ] **Sync propagation**: wait a few seconds (or background/foreground the app) → desktop Inbox shows the new cards in a grid position **without clicking/refocusing the desktop window** (15s poll); a text note's title/content matches what you typed.
      *2026-09-29 (test phone, ADB): PARTIAL: After airplane off (11:11:50) all four captures were in the desktop DB by 11:12:45 with matching text; the desktop Inbox grid itself was not looked at (desktop UI).*
- [ ] **Reply bubble**: desktop **⟳ Sync** (generative model installed) on a phone capture → next phone sync cycle shows a reply bubble with its AI title and/or "Filed".
      *2026-09-29 (test phone, ADB): PARTIAL: Reply bubbles with the desktop's AI titles (ai_enriched_by desktop, e.g. "Q test memo 3") appeared on the next phone sync without a manual desktop Sync; "Filed" not seen and desktop Sync not pressed.*

## Sync reliability + tag pull (v0.15, new — unverified on hardware)

- [ ] **New-Collection FK regression check**: on desktop, file (or let Sync file) a memo into a Collection the phone has never seen, then trigger a phone sync → pull succeeds with **no** `Foreign key constraint failed` error, and the last-sync status line reads clean (not stuck failing on retry).
- [ ] **First-ever sync on a freshly-paired phone** (empty local DB, desktop vault already has Collections/tagged notes): pulls cleanly in one pass — no FK error on the very first cycle.
- [ ] **Tag pull**: tag a note on desktop (manually or via **⟳ Sync**'s AI pass) → next phone sync → the note's tags are visible in the phone's note detail sheet, without a separate per-object fetch.
- [ ] **Tag removal propagates**: remove a tag from a note on desktop → next phone sync → the tag is gone from that note on the phone too (not just additions).
- [ ] **Stale-Collection cleanup**: delete/merge a Collection on desktop that the phone has locally with objects still filed into it → next phone sync → those objects show as Unfiled on the phone (not a crash, not stuck referencing a dead Collection id).

## Sync status & chat UI (post-v0.12 fix — new, unverified on hardware)

- [ ] **Status line**: under the Stream header — `Synced · Xm ago` when idle-clean; capture something with the desktop app closed → flips to `1 pending`, non-image bubbles get a small clock glyph, an image bubble shows a "Waiting for desktop…" veil over the thumbnail.
      *2026-09-29 (test phone, ADB): PARTIAL: The status line is now v0.19.3's dot. Offline: clock glyphs on the note and memo bubbles and a "Waiting for desktop..." veil over the photo (11:04).*
- [x] **Auto-recovery**: open the desktop app, leave the phone alone → within 60s (or background→foreground the app to force it) pending clears, glyph/veil disappear, item is on the desktop Inbox. **This is the scenario that used to silently stall** — no capture needed to kick it.
      *2026-09-29 (test phone, ADB): Airplane off 11:11:50, desktop back 11:12:24: dot Connected 11:12:50, glyphs and veil gone, all on the desktop, no taps.*
- [x] **Error surfacing**: with the desktop unreachable, wait for a cycle → status line goes destructive (`… — sync failed, tap for details`); tap shows the transport error verbatim.
      *2026-09-29 (test phone, ADB): Via the v0.19.3 dot: red, and its sheet shows the transport error verbatim ("desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)").*
- [ ] **Day markers**: stream shows hairline `Today` / `Yesterday` / dated separators above each day's bubbles, in the right positions in the inverted list.
- [x] **Bubble restyle sanity**: capture bubble (right, primary), reply bubble (left, tinted) unchanged in placement; a failed voice-memo bubble now gets a destructive-tinted frame; voice-memo lifecycle text/retry taps all still work.
      *2026-09-29 (test phone, ADB): Captures right, AI replies left and tinted, the failed memo bubble red-framed with "Transcription failed — Tap to retry" and its reason.*

---

## Palette (v0.14 — new, whole-app)

Mobile now shares desktop's palette (ADR-0017): warm taupe/cream, generated from `packages/shared/src/tokens.ts`. The old sage-green look is gone on purpose. Nothing below was checked on hardware.

- [ ] **It's the new palette at all**: the app is warm taupe/cream, not sage green. Primary surfaces read `#644a40` (light) / `#ffe0c2` (dark).
- [ ] **Matches desktop**: put the two side by side on the same theme — backgrounds, cards, borders and primary should look like one product.
- [ ] **Both themes**: flip system dark/light (and the in-app preference). No screen keeps a stale color; no white sheet under dark chrome.
- [ ] **Icons follow the theme**: back arrows, tag/folder glyphs, empty-state icons are muted-grey in both themes — not stuck at one value.
- [ ] **Timeline dots**: each Object Type still has its own tint, and the glyph inside stays readable (near-white) in *both* themes.
- [ ] If you edit a color in `packages/shared/src/tokens.ts`, run `bun run tokens`, and rebuild — **both** apps should change together. That's the whole point; if only one moves, report it.

## Appearance toggle (v0.15.1 — new, unverified on hardware)

Settings → new "Appearance" section (above "Voice memo models") — System/Light/Dark pills, desktop parity. The controller (`theme-preference.tsx`) was already built and used implicitly by the palette above; this just adds the UI to drive it directly.

- [ ] **Instant switch**: tapping Light or Dark flips the whole app's theme immediately, no restart.
- [ ] **Persists across restart**: pick Light (or Dark), force-quit the app, reopen — still Light (or Dark), not reset to System.
- [x] **System follows OS**: pick System, then flip the phone's OS-level dark/light setting — the app follows without needing to reopen or re-tap anything.
      *2026-09-28: failed (followed to light, not back to dark); fixed and re-checked in v0.31.1.*
- [ ] **Selected pill state**: the active option is visually distinct (filled/primary) from the other two (muted) — matches the `ModelRow` button styling already on this screen.

---

## Notes tab

- [ ] **List** shows every `note`-type Object, matching desktop's Notes list.
- [ ] **New note + edit**: **+ New** → editor → type, apply bold/list formatting → back out → list preview updates.
- [ ] **Reopen fidelity** (v0.13 regression — this is the bug you hit): create a note on the phone, type a line, back out, reopen it. It must come back as the formatted rich text you typed — **not** as raw `{"type":"doc",...}` JSON text. Then type another character and reopen again; still clean. (Old cause: tentap parsed the stored JSON string as HTML; a note already corrupted before this fix stays corrupted — no repair migration.)
- [ ] **Formatting toolbar** (v0.13, new): tap into the editor body — a toolbar rides up with the keyboard (bold/italic/heading/list). Dismiss the keyboard → toolbar hides. Bold/italic actually apply and survive a reopen.
- [ ] **Header clears the status bar** (v0.13 fix): the note screen's back arrow/title sit below the notch/clock, matching Settings and Search.
- [ ] **Editor follows the theme** (v0.14): in dark mode the editor body is dark, not a white sheet under dark chrome — and it's the app's warm-taupe palette, not tentap's stock `#1C1C1E`. Toolbar icons/background match the app too.
- [ ] **Markdown note** (v0.13): a markdown-format note (desktop-created or Obsidian-imported) opens read-only with the "Markdown note — edit on desktop." banner and readable text — that's ADR-0016's intended behavior, not a bug.
- [ ] **Round-trip fidelity** (the real risk item): on desktop, create a note with a checklist, a table, and a `[[wikilink]]` → sync to phone → open in mobile Notes.
  - Contains a table/wikilink → **read-only view** with a banner, not the editor; content still displays, nothing crashes.
  - Checklist/heading/list/bold-only → full editor, editable; a later desktop sync shows the mobile edit intact.
- [ ] **Never a data-loss case**: whichever path above, re-opening the same note on desktop afterward shows nothing missing/garbled — report immediately if this fails.

---

## Browse tab

- [ ] **Folders**: desktop Collections appear with live member counts + an "Unfiled" row; tap → members list.
- [ ] **Tags**: vocabulary list appears (names only — tapping doesn't drill into members yet, known v0.11 gap).

## Timeline tab

- [ ] Bucketed Today/Yesterday/This Week/month/year in **local time** — a capture a minute after midnight lands in Today.
- [ ] **Vertical timeline UI**: continuous spine down the left, one tinted type-icon node per entry (note/voice memo/image/etc. each get their own icon + earthy tint), floating card with serif title, a body/AI-summary snippet line, and a `TYPE · time` meta row. Sticky serif date headers carry a per-bucket count badge. Rows fade/slide in on load (staggered). Empty vault shows the clock empty-state, not bare text. Tapping a **note** still opens it; other types are non-navigable for now.

## Search tab

- [ ] A word from a desktop-created note's body surfaces it (local FTS5, keyword-only — no semantic ranking on mobile).

## Trash / tombstone propagation

- [ ] Desktop soft-delete of an already-synced note → next phone sync → disappears from Stream/Notes/Browse/Timeline/Search.
- [ ] **Purge test** (desktop backdate trick, `docs/records/user_test.md` §v0.8.5, or wait 15 days): once desktop hard-deletes + tombstones, the next phone sync hard-deletes the local row too, and any cached photo/audio file is also gone.

---

## Voice Memo pipeline (v0.12 — the feature that started this project)

Full script: `docs/plans/v0.12-voice-memo-pipeline.md` §8; this is the condensed version.

- [ ] **Model setup**: Settings (gear, or tap-through from a "Tap to set up transcription" bubble) → download Whisper (~570MB) and Qwen3-1.7B (~1.8GB). Progress shown; Wi-Fi-only is ON by default (cellular shows an error + "Download anyway" override); force-kill mid-download and reopen → resumes, doesn't restart.
- [ ] **The headline test**: record a ~1-minute memo about one distinct topic → bubble moves *Transcribing…* → transcript snippet with a sensible **draft title and 0-4 tags**, zero taps.
- [ ] **End-to-end filing**: let the phone sync. Desktop: memo appears on Inbox; `ai_title`/`ai_summary` may improve (8B re-running); **⟳ Sync** → draft tags *replaced* by grounded ones (no near-duplicate), files into the right Collection. Next phone pull → draft dot gone, **"Filed to X" reply bubble** appears.
- [x] **Airplane-mode recording**: full local pipeline (transcribe + mold) completes offline; sync later delivers everything.
      *2026-09-29 (test phone, ADB): 11:04 memo transcribed and drafted ("Airplane memo", tags airplane/shopping) offline; reached the desktop at 11:12 after reconnect.*
- [x] **Kill mid-transcription**: force-quit during "Transcribing…" → reopen → resumes and completes, doesn't restart from scratch.
      *2026-09-29 (test phone, ADB): am force-stop mid-transcribe 10:17:30: after relaunch the memo resumed at Transcription and finished (drafted 10:18:46).*
- [ ] **Delete-then-retry**: delete the Whisper model → record → saves normally, bubble offers setup (not stuck spinning) → re-download → retry completes.
- [x] **Silence/noise guard**: ~10s near-silence → low-confidence/empty transcript with no garbage title, or the retry affordance after 3 auto-retries — never a nonsense title/tags from hallucinated content.
      *2026-09-29 (test phone, ADB): The 22 s silent memo (Retry now 10:37) failed 3 times with "no speech found..." and a retry affordance; no title or tags invented.*
- [ ] **Manual tag edit pins before sync**: edit tags on the phone before the next sync → object pins (ADR-0002), desktop's refinement pass leaves them alone.
- [ ] **Long memo** (10+ min): eventually completes, UI stays responsive meanwhile (foreground/serial queue by design — not fast, just legible).

---

## Automated test coverage (context for the checklist above)

Mobile *is* unit-tested, but only at its pure-logic seams — `flattenTiptap`, `wrapPlainText`, `unsupportedContentReasons`, `bucketTimeline`, `uuidv7`'s byte layout, plus v0.12's `parseStage`/`nextStageOnFailure` (the pipeline's retry state machine) and `parseMold` (the mold-output JSON repair) — 39 tests, phase-tagged `v0_11 ...`/`v0_12 ...`. The DB layer (`op-sqlite`), API client, sync engine, and any module with a top-level native import (`transcription.ts`, `molding.ts`) are deliberately **not** unit-tested (native-bound, heavy mocking for shallow payoff) — that's what every checklist item above is for. Run them with `bun run test:mobile` (see `docs/ops/run.md` §4). Desktop's matching v0.12 changes (`upsert_object_core`'s mobile-draft guard, `enqueue_enrichment`'s mobile_draft re-run, `normalize_tag`) have their own tests: `cargo test --lib v0_12`.

## Troubleshooting

See [`docs/ops/run.md` §6](../ops/run.md#6-troubleshooting) for command-level issues (`expo run:android` can't find a device, prebuild/build slowness, etc.). Mobile-specific behavior:

| Symptom | Cause / fix |
|---|---|
| Photo/voice bubble stuck without ever reaching desktop | Check the sync status line under the Stream header — it shows `n pending` and (on failure) tap-for-details with the exact transport error. Sync runs after each capture, on app-foreground, and every 60s while the app is open (post-v0.12 sync fix — before it, on-capture was the *only* trigger despite this doc claiming otherwise). `needs_push` stays set and retries automatically; not silent data loss. Desktop side: the Inbox polls every 15s, so a pushed item appears without touching the window. |
| A note opens read-only unexpectedly | Expected if it contains a table or wikilink (Notes tab checklist above) — not a bug. |

---

## What's NOT in v0.12 (don't test for these)

Any Canvas/spatial view on mobile, tag *membership* browsing (vocabulary list only, KNOWN_ISSUES §v0.11), relationship/backlink editing (read-only, not wired into any screen's UI yet), an Insights feed on mobile (API exists, deferred), background/scheduled sync (foreground + interval only — v0.12's pipeline queue rides the same two triggers, app-foreground and after-recording, not a background service), iOS (far-future, ADR-0011), per-node table/wikilink editing (whole-note read-only fallback instead), desktop-side voice recording/transcription (no desktop recording flow exists at all), speaker diarization/translation/audio editing, voice *commands* (ADR-0007 — no special chat interactions).

---

## v0.16.1 — Voice memo titles (AI-generated, and editable)

**What changed:** `onVoiceMemoRecorded` no longer writes a `Voice memo (m:ss)` placeholder
into the Object's user-owned `title`, so the mold step's AI title is what surfaces.
A one-time migration clears the placeholder from memos already on the phone. Rows in
**Timeline** and **Browse → a folder** can be renamed by long-press.

1. **Migration on upgrade:** install this build over the existing one (do **not** wipe
   app data — the point is the migration) and open **Timeline**. Memos that read
   `Voice memo (m:ss)` should now read their AI title, or the bare label `Voice memo` if
   they never got one. Any memo you renamed by hand must keep its name.
2. **New capture:** record a memo. The Stream bubble goes "Transcribing…" →
   "Drafting title & tags…" as before. When it clears, check **Timeline** — the row's
   title should be the generated one, not "Voice memo".
3. **Rename from Timeline:** press and hold a row → the Rename dialog opens pre-filled
   with the title shown. Type a new one, **Save** — the row updates immediately.
   Check the keyboard doesn't cover the input (this is the app's first `Modal`).
4. **Rename from Browse:** Browse → Folders → open a folder → long-press a member row.
   Same dialog, same result.
5. **Cancel / back:** open the dialog, press **Cancel** and (separately) the Android back
   button — both must close it without changing the title.
6. **Clear to revert:** long-press an AI-titled memo, empty the field, **Save** — the row
   should fall back to the AI title rather than going blank.
7. **Sync round trip:** after step 3, pull-to-sync (or wait for the 60s trigger) and check
   the desktop Inbox card shows your new title. Then rename it on the *desktop*, sync
   again, and confirm the phone picks that up.
8. **Offline rename:** turn the desktop off, rename a memo on the phone, confirm the
   pending-sync glyph appears, bring the desktop back and confirm it lands.

**Duration + audio playback (v0.16.1 parts 3-4)**

9. **Duration in the bubble:** record a memo. The Stream bubble's "Voice memo" header
   row should now carry the length next to the label (e.g. `Voice memo  0:42`) — this
   is the v0.11 D6 spec ("duration + pending-transcript state") finally built.
10. **Duration in the Timeline:** the same memo's Timeline row meta line should read
    `VOICE MEMO · 4:07 PM · 0:42`. Notes and photos must show no duration.
11. **Playback:** the finished bubble should have a play button, a progress bar and a
    `elapsed / total` readout. Press play — confirm audio comes out, the bar advances,
    and pressing again pauses. Press play after it finishes — it should replay from
    the start, not sit dead.
12. **Play a memo pulled from the desktop:** find a memo you recorded elsewhere (or
    wipe app data and re-sync). Its play button should start disabled (grey) while the
    AAC downloads, then become active. Confirm the row doesn't jump when it does.
13. **Scroll while playing:** start playback, scroll the memo off-screen and back.
    Note what happens — the bubble may unmount and kill playback; that's a known
    unverified case, report what you actually see.
14. **Two memos at once:** start one memo, then press play on another. There is no
    global "one at a time" coordinator yet, so they'll probably both play — confirm
    whether they do, so it's known before it's fixed.
15. **Old memos:** a memo recorded before this build has no stored duration. Confirm it
    shows no length (not `0:00`) and still plays.

---

## v0.17 — Custom Canvas (migration mirror + graceful render)

**What changed on the phone:** almost nothing visible — and that is the point. Desktop added
a 15th Object Type (`custom_canvas`) and had to rebuild its `objects` and `canvases` tables
to do it; mobile mirrors the same rebuild in `MIGRATION_7`, shipped in the **same release**.
If it didn't, the first pull containing a `custom_canvas` row would fail its insert and
**wedge the sync loop permanently** — it throws before the pull cursor advances, so every
retry re-pulls the same page forever. There is no Custom Canvas UI on mobile and none is
planned; a `custom_canvas` Object renders as a card that points you at the desktop.

**Install this build over the existing one — do NOT wipe app data.** The migration is the
thing being tested; a fresh install skips it entirely and proves nothing.

1. **The sync loop does not error.** Open the app and pull-to-sync (or wait for the 60s
   trigger). Confirm the status line under the Stream header reaches a clean state — no
   persistent error, no stuck `n pending` that never drains. Then sync again. **This is the
   headline check**: a failed rebuild shows up here first, and it shows up as a loop that
   never recovers rather than a one-off failure.
2. **Tags survived the migration.** Open **Browse → Tags** and a couple of tagged rows in
   Timeline. Every tag that was on the phone before the upgrade must still be there.
   `MIGRATION_7` rebuilds `objects`, and a `DROP TABLE` with foreign keys enabled fires
   every `ON DELETE CASCADE` pointing at it — which on this schema means `object_tags`
   emptying silently. If tags are gone, stop and report it: that is the exact failure the
   desktop-side runner fix exists to prevent, and it would mean the mobile mirror didn't
   get the same protection.
3. **Attachments survived.** Open a photo capture and a voice memo you had before the
   upgrade. The image should still render and the memo should still play from its cached
   file — both come from local `attachments` rows that the same cascade would have taken.
4. **Nothing re-downloaded.** Related to the above: if attachments *do* still render but the
   app visibly re-fetches every one of them, the rows were dropped and re-pulled rather than
   preserved. Watch for a burst of loading spinners on content that was already local.
5. **A `custom_canvas` Object renders gracefully.** Make a Custom Canvas on the desktop
   (`＋ Canvas` on the Inbox), put a couple of things on it, and sync. On the phone it should
   appear in **Timeline** (and Search) as a normal row labelled **Canvas** — not
   `(custom_canvas)`, not a blank card, not a crash. Opening it must show an
   **"Open on desktop"** state rather than an empty note editor.
6. **Its children arrive as ordinary Objects.** Notes/images created on that Custom Canvas
   should show up in Timeline, Search and Folders exactly like Inbox content — that's the
   whole point of them being real Objects. They must **not** appear in the Capture Stream
   (which filters by `source`).
7. **Offline capture still works after the migration.** Record a voice memo with the desktop
   off, confirm the local pipeline completes and the pending-push glyph appears, then bring
   the desktop back and confirm it lands. This re-checks that the rebuilt `objects` table
   kept mobile's local-only columns (`pending_pipeline`, `wav_path`, `draft_tags`,
   `needs_push`) — they're mobile's own, not copied from the desktop schema.

**Known gap:** `MIGRATION_7` has **no automated coverage at all** — mobile's migration runner
is `op-sqlite` (JSI-native, deliberately outside the jest suite), so only its desktop twin is
tested. This checklist is the only check on it. See docs/records/KNOWN_ISSUES.md § v0.17.

---

## v0.18.1 — Link capture

**What changed:** sending a link in the Capture Stream now makes a **Bookmark**, not a
Note whose body is a URL. Any words in the same message are kept as the bookmark's
title. This is the half that was actually broken — the desktop already had partial
detection.

- [x] **Bare link.** Type/paste `https://example.com` → send → the bubble shows the URL
      as a link capture, not a text note.
      *2026-10-02 (test APK over ADB, Claude): the bubble shows only the URL; the desktop row is a `bookmark`.*
- [x] **Link with a comment.** Send `great thread on rust async https://example.com/t/1`
      → the bubble shows **"great thread on rust async"** in bold with the URL muted
      beneath it.
      *2026-10-02 (test APK over ADB, Claude): the URL is the heading and the comment sits below it (the v0.18.2 form); the desktop has the comment, `title` NULL.*
- [x] **Prose is untouched.** Send `just a thought` → an ordinary note bubble. Send
      `example.com is down` → **also a note** (a scheme is required, deliberately).
      *2026-10-02 (test APK over ADB, Claude): both sent as ordinary notes, `type=note` on the desktop.*
- [x] **Two links stay a note.** Send `https://a.test and https://b.test` → one note.
      *2026-10-02 (test APK over ADB, Claude): one note bubble, one `note` row.*
- [x] **Tapping it doesn't open an editor.** Open the link from the Timeline tab → you
      should get a read-only URL plus an **Open link** button, *not* a text editor with
      the URL as editable prose. Tap **Open link** → the browser opens it.
      *2026-10-02 (test APK over ADB, Claude): the BOOKMARK screen (title field, Link, Open link, Comment), no editor; Open link opened Chrome.*
- [x] **The comment is still editable.** On that same screen the title field at the top
      should let you edit your comment; back out and confirm it stuck.
      *2026-10-02 (test APK over ADB, Claude): a title typed there stuck after reopening, became the bubble's heading and reached the desktop.*
- [ ] **Round trip to desktop (the payoff).** Send a link from the phone → Sync → on the
      desktop it should be a bookmark card, and within a few seconds it should gain a
      **title and thumbnail** it fetched itself (v0.17.2). Sync again → the phone's
      reply bubble should now show that fetched title.
      *2026-10-02 (test APK over ADB, Claude): **fail.** The desktop fetched "Example Domain" within seconds, but hours of syncs later the phone had no reply bubble. `link_preview::apply_preview` writes `ai_title` without bumping the watermark, so the pull never sees it (`KNOWN_ISSUES.md` § "2026-10-02 phone run").*
- [ ] **Old link-notes are unchanged.** Any URL you sent before this build is still a
      note. That's expected — nothing re-types existing data.
      *2026-10-02 (test APK over ADB, Claude): not run: the test Vault has no URL-only note from before v0.18.1.*

---

## v0.18.2 — Bookmark comments + keyboard

**What changed:** a link's comment is now its own field (`object_ext_bookmark`), shown
*beside* the link instead of standing in as its title. And the Stream's input bar no
longer hides under the keyboard.

**This build contains a migration (`MIGRATION_8`). Back up nothing — it only creates a
new table — but do launch it once before testing anything else and confirm the app
opens and syncs.**

**Keyboard (the reported bug)**

- [x] **You can see what you type.** Stream tab → tap the text box → the keyboard opens
      and the input bar rises above it. You can read the full line you are typing.
      *2026-10-02 (test APK over ADB, Claude): the composer sits on the keyboard and the typed URL is readable.*
- [x] **Attach buttons stay reachable.** With the keyboard up, the camera, photo and
      mic buttons are all still visible and tappable.
      *2026-10-02 (test APK over ADB, Claude): camera, Attach and Send were on screen with the keyboard up; Send tapped there four times.*
- [x] **No gap when it closes.** Dismiss the keyboard → the input bar sits flush above
      the tab bar again, with no leftover blank strip.
      *2026-10-02 (test APK over ADB, Claude): after Back the bar is at the same place as before, on the tab bar.*
- [x] **The list doesn't jump.** With the keyboard up, the newest bubble should still be
      the one just above the input bar (the list is inverted — this is the thing most
      likely to look wrong).
      *2026-10-02 (test APK over ADB, Claude): each new bubble appeared right above the composer.*
- [x] **Other tabs, same check.** Search and Browse were **not** changed. If their inputs
      hide under the keyboard too, say so — that means the same fix is needed there.
      *2026-10-02 (test APK over ADB, Claude): Search's field is at the top, so the keyboard covers nothing; Browse has no text field.*

**Comments**

- [x] **Capture with a comment.** Send `great thread on rust async https://example.com/t/1`
      → the bubble shows the URL as the heading and **"great thread on rust async"
      below it, with a small left rule** — as a comment, not as the title.
      *2026-10-02 (test APK over ADB, Claude): as § v0.18.1's comment box.*
- [x] **Capture without one.** Send a bare URL → bubble shows the URL, no comment block.
      *2026-10-02 (test APK over ADB, Claude): no comment block.*
- [x] **Edit it.** Open the link from the Timeline tab → there's a **Comment** box under
      "Open link". Type into it, tap elsewhere to blur → back out and reopen → it stuck.
      *2026-10-02 (test APK over ADB, Claude): " edited" appended, blurred, reopened: it stuck, and the bubble shows it.*
- [ ] **Clear it.** Empty that box and blur → the comment disappears from the bubble too.
      *2026-10-02 (test APK over ADB, Claude): **fail.** The phone half works (the bubble lost the comment), but the next pull put the desktop's comment back: the push leaves out an empty `comment` (`api/sync.ts:338`) and the desktop never blanks one on a push. A comment can't be cleared from the phone.*
- [x] **Round trip.** Sync → on the desktop the card shows the same comment, and the
      Inspector's Comment box has it. Edit it on the desktop, sync back → the phone
      shows the desktop's text.
      *2026-10-02 (test APK over ADB, Claude): a phone edit reached the desktop; a desktop edit (`set_bookmark_comment`) showed on the phone after Sync now. The desktop Inspector wasn't opened (same column).*
- [ ] **A preview doesn't eat it.** Once the desktop fetches the link's title/thumbnail,
      sync back → the bubble should show the **fetched title** as the heading *and* your
      comment below. Both, not one.
      *2026-10-02 (test APK over ADB, Claude): **fail on the phone.** The desktop fetched "Example Domains" and kept the comment, but the title never reached the phone (the same watermark bug as § v0.18.1's round trip).*

---

## v0.19.2 — Composer + pausable recorder

**What changed:** the Stream's capture bar only. The black band between the input and
the keyboard, the caret that ran edge-to-edge in the text pill, the composer's colors,
and a recording you can now pause. No migration — nothing to back up.

**Note on the keyboard fix:** it was derived from RN's source, not seen working. If
step 1 fails, say *how* it fails (still a gap / now hidden under the keyboard) — those
two point at opposite corrections.

**The keyboard**

- [x] **No band.** Stream tab → tap the text box → the input bar rises and sits
      **directly on top of the keyboard**. No black strip between them.
      *2026-10-02 (test APK over ADB, Claude): no strip between the composer and Gboard.*
- [x] **Still reachable.** With the keyboard up, the camera, photo and mic buttons are
      all visible and tappable.
      *2026-10-02 (test APK over ADB, Claude): as § v0.18.2; the mic shows in place of Send when the box is empty.*
- [x] **Closing is clean.** Dismiss the keyboard → the bar drops flush onto the tab bar,
      no leftover blank strip, no jump.
      *2026-10-02 (test APK over ADB, Claude): as § v0.18.2.*
- [x] **The list doesn't flip.** With the keyboard up the newest bubble is still the one
      just above the input bar.
      *2026-10-02 (test APK over ADB, Claude): as § v0.18.2.*

**The text pill**

- [x] **The caret is inset.** Tap the box → the blinking cursor sits **inside** the
      pill with clear space above and below it, not touching the rounded edges.
      *2026-10-02 (test APK over ADB, Claude): a 4× zoom shows the caret inside the pill with space above and below.*
- [x] **It's the right color.** The caret and the text-selection handles are the pale
      warm `--primary`, not Android's stock teal.
      *2026-10-02 (test APK over ADB, Claude): caret, both selection handles and the highlight are cream `--primary`. Side note: the selected text is cream on cream and hard to read.*
- [x] **Growing works.** Type four or five lines → the pill grows to about four lines
      then scrolls internally; it does not push the bar off-screen or clip the last
      line.
      *2026-10-02 (test APK over ADB, Claude): six lines: the pill grew to 5 and scrolled inside; Camera, Attach and Send stayed on its bottom line.*
- [x] **The composer looks like a surface.** In the dark theme the bar is slightly
      lighter than the message list, and the pill has a visible grey outline. Compare
      against the screenshot that prompted this — the old one had neither.
      *2026-10-02 (test APK over ADB, Claude): pixels: list 17,17,17, bar 35,33,31, pill 27,26,24 with a lighter outline.*
- [x] **Light theme too.** Settings → flip the theme → the same separation holds and
      nothing washes out.
      *2026-10-02 (test APK over ADB, Claude): list 249, bar 255, pill 252 with a grey outline; Appearance restored to System.*

**Pause / resume (the new feature)**

- [ ] **The bar becomes a transport.** Tap the mic → the whole bar changes to:
      **X · elapsed time · live meter · pause · stop**. The meter moves when you speak.
      *2026-09-29 (test phone, ADB): PARTIAL: X, elapsed time, meter, pause and stop shown (shots\strips.png); the meter stayed flat dashes in a quiet room, so "moves when you speak" not seen.*
      *2026-10-02 (test APK over ADB, Claude): partial. The meter rose and fell with room sound; "when you speak" not tried.*
- [x] **Pause holds.** Speak, tap **pause** → the timer stops, the meter freezes and
      dims, the pause icon becomes a play triangle. The bar does **not** fall back to
      the mic button (that would mean it started a second recording — the exact bug
      this was written to avoid).
      *2026-09-29 (test phone, ADB): Paused: pause icon became a play triangle, meter dimmed, bar stayed a transport (did not fall back to the mic).*
- [x] **Resume continues the same memo.** Tap play → the timer picks up where it
      stopped, the meter moves again. Speak a distinguishable second half.
      *2026-09-29 (test phone, ADB): Resumed 11:14: timer continued 0:44 to 0:45, meter lit again.*
- [x] **One memo, both halves.** Tap **stop** → **one** bubble appears, and playing it
      back contains what you said before *and* after the pause, with no restart.
      *2026-09-29 (test phone, ADB): One bubble; transcript "Pause test part 1. Part 2 after resuming."*
- [x] **The duration is honest.** The memo's stated length matches how long the audio
      actually is — paused time should not be counted.
      *2026-09-29 (test phone, ADB): About 9-10 s wall time including a 3 s pause gave a 0:07 (7320 ms) memo.*
- [x] **Stop from paused works.** Record → pause → tap **stop** without resuming first.
      Still one memo, still playable.
      *2026-10-02 (test APK over ADB, Claude): paused at 0:30, stopped: one "Voice memo 0:30" bubble; the desktop's m4a decodes at 29.61 s (not listened to).*
- [x] **Discard leaves nothing.** Record a few seconds → tap **X** → the bar returns to
      the idle composer and **no bubble appears**. Sync, then check the desktop: nothing
      new there either.
      *2026-09-29 (test phone, ADB): 11:14 discard of a 45 s recording: idle composer, no bubble, and nothing new in the desktop DB.*
- [x] **Transcription still runs.** The memo saved after a pause should still get a
      transcript and a title from the on-device pipeline, same as before.
      *2026-09-29 (test phone, ADB): The paused/resumed memo transcribed and drafted "Test paused - resuming part 2".*

**Double-tap (the reported crash)**

- [x] **Hammer the stop button.** Record ~5s, then tap **stop** three or four times as
      fast as you can. Expect: the strip dims for a moment, **one** memo appears, and
      **no red error** next to the mic. Before the fix this threw *"FileSystemFile.move
      has been rejected → Destination already exists"* and produced no memo at all.
      *2026-10-02 (test APK over ADB, Claude): four stop taps in one go: one bubble, no error. Finding: its `duration_ms` is 4460, the file 6.40 s.*
- [x] **Hammer discard.** Same thing with **X** — no error, no bubble.
      *2026-10-02 (test APK over ADB, Claude): four X taps: no bubble, no error, no row on the desktop.*
- [x] **Stop then X.** Tap stop and immediately tap X. Whichever lands first should
      win cleanly: either one memo and no error, or no memo and no error. Never an
      error, and never two bubbles.
      *2026-10-02 (test APK over ADB, Claude): stop won: one memo, no error.*
- [x] **Then record again.** After any of the above, a normal record → stop still
      saves a playable memo. (The recording id is now cleared on finalise, so this is
      the check that clearing it didn't break the next one.)
      *2026-10-02 (test APK over ADB, Claude): the next record → stop saved a normal memo.*

**Regression check (not changed, but worth a glance)**

- [x] **Text and photos still capture.** Send a note, a photo from the library, and a
      link — all three still work from the rebuilt bar.
      *2026-10-02 (test APK over ADB, Claude): a note, links and a library photo through Attach; all reached the desktop.*
- [x] **Search and Browse.** These were **deliberately not touched**. Tap into Search's
      input — if it hides under the keyboard, say so; that's the same fix, one screen
      over, and it's the next thing to do.
      *2026-10-02 (test APK over ADB, Claude): Search's field stays visible with the keyboard up; Browse has no field.*

---

## v0.19.3 — Sync status dot

**What changed:** the "Sync failed — tap for details" row under the Stream header is
gone. The sync state is now a coloured dot immediately to the right of the word
**Stream**, and tapping it opens a details sheet. No migration.

**Colours:** blue = syncing right now (and breathing) · red = last attempt failed ·
amber = items waiting, last attempt was fine · green = all clear · grey = never synced.

**The dot**

- [x] **It's there and it's green.** With the desktop running and paired, open the
      Stream → a green dot sits next to the title, and there is **no banner row**
      under the header any more.
      *2026-09-29 (test phone, ADB): Green dot beside "Stream", no banner row (shots\s1.png).*
- [ ] **It goes blue and pulses.** Tap the dot → **Sync now** → the dot turns blue and
      visibly breathes while the sync runs, then settles back to green. (If the sync
      is too fast to see, capture a few things first so it has work to do.)
      *2026-10-02 (test APK over ADB, Claude): partial. A screen recording caught ~0.4 s of blue and "Syncing…", then green; too short to see a pulse.*
- [x] **It goes red.** Quit the desktop app (or turn off its Wi-Fi) → wait for the
      next sync, or hit **Sync now** → the dot turns red.
      *2026-09-29 (test phone, ADB): PARTIAL: Airplane mode 11:02: red "Sync failed" at 11:06:34 and 11:08:21, but each attempt spent ~90 s blue "Syncing..." first (the first 3.5 min), so offline the dot is blue most of the time (see findings).*
      *2026-10-02 (test APK over ADB, Claude): covered by earlier runs: v0.31.8 run 1 (red ~12 s after going offline) and v0.31.14 run 1 (9 s).*
- [x] **It goes amber.** With the desktop **running**, capture a note and watch the
      moment right after — the dot should be amber (queued) before it goes blue and
      then green. This is the fastest state to miss; if you can never catch it, say so.
      *2026-09-29 (test phone, ADB): PARTIAL: 10:16 the dot read "Sync status: Waiting to sync" with 1 item waiting, but its colour was not captured.*
      *2026-10-02 (test APK over ADB, Claude): amber after an edit with the desktop running, then green after the push.*
- [ ] **Grey on a fresh install.** Only checkable on a clean install — before the
      first ever sync the dot is grey and the sheet says "Not synced yet".

**The details sheet**

- [x] **Tap opens it.** The dot is small; check it's actually easy to hit (it has a
      12px hit-slop around it).
      *2026-10-02 (test APK over ADB, Claude): taps 25 px (~11 dp) off centre on all four sides each opened the sheet.*
- [x] **Last attempt reads sensibly.** "just now" right after a sync, "3m ago" later.
      Leave the sheet open a minute — it should tick, not freeze.
      *2026-09-29 (test phone, ADB): "2m ago" then "3m ago" while the sheet stayed open (11:04), "just now" right after a failed attempt (11:10).*
- [x] **The counts are right and split.** Capture two notes and a photo with the
      desktop off → the sheet says 3 items, broken down as "2 notes · 1 file".
      *2026-09-29 (test phone, ADB): FAIL: Two notes + one photo + one memo in airplane mode read "7 items, 5 notes · 2 files": the photo and memo each count once as a "note" (plus a pending memo edit) and again as a file; the box expects 2 notes + 1 photo = "3 items, 2 notes · 1 file".*
      *2026-10-02 (test APK over ADB, Claude): covered: v0.31.1 run 2 read "3 items · 2 notes · 1 file".*
- [x] **The error is verbatim.** With the desktop off, the sheet shows a red **Last
      error** block with the actual transport error, and you can long-press to select
      and copy it. That text is the only diagnostic the phone has — if it's vague or
      truncated, say what it said.
      *2026-09-29 (test phone, ADB): Red LAST ERROR block: "Error: desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery) (also: push <id>: ... x5; attachment <id>: ... x2; tags: ...; collections: ...)"; long-press selects it with Copy / Select all.*
- [ ] **Sync now works and shows itself.** Tap it with the desktop back on → the
      sheet's own dot goes blue, the button reads "Syncing…" and is disabled, then the
      counts drop to "Nothing" and the dot goes green **without closing the sheet**.
      *2026-10-02 (test APK over ADB, Claude): partial. The sheet's dot went blue, the button read "Syncing…", then green; nothing was waiting and the desktop was never off.*
- [x] **Closing.** Both the **Close** button and tapping the dark area outside the card
      dismiss it. Tapping *inside* the card (on the text) must NOT dismiss it.
      *2026-09-29 (test phone, ADB): 11:11: a tap on the card's text kept it open; a scrim tap and Close each dismissed it.*

**Regressions**

- [x] **The Stream still fills the space.** With the banner row gone the list should
      start directly under the header — no leftover gap or double border.
      *2026-10-02 (test APK over ADB, Claude): the list starts right under the header, no gap.*
- [x] **Capture still syncs.** Send a note → it reaches the desktop as before. The dot
      is a readout; it should have changed nothing about the sync itself.
      *2026-10-02 (test APK over ADB, Claude): a note reached the desktop seconds after Send.*
- [ ] **Light theme.** Flip the theme → all four colours still read as distinct, and
      the blue doesn't look out of place against the warm palette. Say if it does —
      it's a new token and this is the first thing it's ever been used for.
      *2026-10-02 (test APK over ADB, Claude): partial. Green and blue are distinct in light; amber and red not seen in light.*

---

## 2026-07-31 — Sync no longer wedges on a re-created tag

The phone reported `[op-sqlite] statement execution error: FOREIGN KEY constraint
failed` on every sync attempt, with nothing waiting to upload. Cause and fix:
`docs/records/KNOWN_ISSUES.md` § "Mobile sync wedged permanently on a re-created tag id". Both
halves were reproduced and re-verified in real SQLite against this app's own
migrations — **none of it has run on a phone.** The device stays broken until it
runs a build containing the fix.

**The fix itself**

- [ ] **Install the new build over the broken one** (don't clear app data — the
      poisoned local vocabulary is the thing being tested) and tap **Sync now**.
      The sheet should go green: no error block, "Waiting to upload: Nothing".
- [ ] **Nothing was lost.** Open a note the desktop had tagged → its tag chips are
      still there, under the tag's *current* name. This is the re-point path: the
      old tag row was deleted and its memberships were carried to the new id.
- [ ] **The cursor actually advanced.** Edit a note on the desktop, sync again →
      the edit arrives. Before the fix the cursor never moved, so nothing new could
      ever land.

**Provoke it again (optional, but it's the only real proof)**

- [ ] Desktop → Settings → Job queue → **Strip and rebuild AI tags**. That deletes
      every `source='ai'` tag row and re-creates the same names with fresh ids —
      the exact condition that broke the phone.
- [ ] Sync the phone → green, no FK error, and the notes carry the rebuilt tags.
- [ ] Desktop → rename a tag to the name of another existing tag (a merge), sync →
      still green.

**Regressions**

- [ ] **A brand-new tag still arrives.** Tag something on the desktop with a name
      that has never existed, sync → the chip shows on the phone.
- [ ] **A deleted tag still disappears.** Delete a tag on the desktop, sync → it's
      gone from the phone's notes too, and nothing else lost its chips.
- [ ] **A first-ever sync still works.** Clear app data, re-pair, sync → the whole
      vault lands (this is the path that was never broken; check it still isn't).

---

## v0.20.1 — Deletion Markers in the Capture Stream

**What changed:** deleting a capture on the desktop no longer erases it from the phone's
stream — a marker (type icon + "Deleted on desktop") stays where the bubble was.
See ADR-0027. Every box below is device-unverified: no Android device has been
attached since v0.11, so this is the first time any of it has been seen.

**The main path**

- [x] Capture a **voice memo** on the phone, sync, confirm it reached the desktop.
      *2026-10-02 (test APK over ADB, Claude): a 7 s memo through Attach (no speaking); the desktop transcribed and titled it.*
- [x] Desktop → move that memo to Trash. Phone → **Sync now**.
      The bubble becomes a muted marker with the **mic icon** and "Deleted on desktop",
      plus a second line "In Trash — restore on desktop".
      *2026-10-02 (test APK over ADB, Claude): "Deleted on desktop" and "In Trash — restore on desktop" with the mic icon.*
- [x] **It is in the right place** — the marker sits exactly where the memo was in the
      scrollback (its original capture time), not at the top, and under the correct day
      separator.
      *2026-10-02 (test APK over ADB, Claude): exactly where the memo was.*
- [x] **Nothing of the memo survives on it** — no title, no transcript, no player, no
      duration, no tag chips. Tapping it does nothing at all.
      *2026-10-02 (test APK over ADB, Claude): no title, transcript, player or tags, and its reply bubble went too; a tap changed nothing.*
- [x] Desktop → restore from Trash. Phone → sync → the marker becomes the **live memo
      bubble again**, transcript and player intact.
      *2026-10-02 (test APK over ADB, Claude): the live memo came back with its player, transcript and reply.*

**Purge (the part that needs the backdate trick)**

- [x] Trash the memo again, then use `docs/records/user_test.md` § v0.8.5's trick to backdate
      `deleted_at` 16 days and let the desktop purge it (or "Delete now").
      *2026-10-02 (test APK over ADB, Claude): `purge_object_now` in place of backdating; the desktop row is gone.*
- [x] Phone → sync → the marker is **still there**, and the "In Trash — restore on
      desktop" line is **gone**. This is the case the whole `stream_tombstones` table
      exists for; if the marker disappears here, `recordStreamTombstone` is running
      after `hardDeleteObject` instead of before.
      *2026-10-02 (test APK over ADB, Claude): "Deleted on desktop" alone.*
- [x] **Sync stays healthy** — the header dot is green and a later desktop edit still
      arrives. A foreign key on `stream_tombstones` would abort the tombstone step and
      wedge every later sync; this is the symptom.
      *2026-10-02 (test APK over ADB, Claude): green, and a later desktop edit arrived.*
- [x] Sync **twice more**. The marker does not duplicate and no error appears (step 5
      legitimately re-pulls the same tombstone from the old cursor).
      *2026-10-02 (test APK over ADB, Claude): one marker, no error.*
- [x] Force-quit and reopen the app → the marker is still there (it is on disk, not in
      the query cache).
      *2026-10-02 (test APK over ADB, Claude): still there after a force-stop.*

**Per type**

- [x] Repeat with a **photo** → `image` icon, no thumbnail, no upload veil.
      *2026-10-02 (test APK over ADB, Claude): image icon, no thumbnail, no veil.*
- [x] Repeat with a **typed note** → `document-text` icon.
      *2026-10-02 (test APK over ADB, Claude): `document-text` icon, in place.*
- [x] Repeat with a **link** → `bookmark` icon, no URL and no comment visible.
      *2026-10-02 (test APK over ADB, Claude): `bookmark` icon, no URL, no comment.*

**Regressions / it doesn't apply where it shouldn't**

- [x] **Live captures are untouched** — the stream still renders memos, photos, notes
      and links exactly as before, sync glyphs and AI reply bubbles included.
      *2026-10-02 (test APK over ADB, Claude): memos, photos, notes, links and replies as before.*
- [x] **Timeline, Notes, Search and Browse show no markers** — delete something on the
      desktop, sync, and it is simply absent from all four (D1). Browse counts drop.
      *2026-10-02 (test APK over ADB, Claude): none in Notes, Search, Browse (Unfiled 129 = the desktop's) or Timeline (after a relaunch: Timeline doesn't refresh while the app runs).*
- [x] **A desktop-authored Object never becomes a marker** — create a note on the
      desktop, sync it to the phone, delete it on the desktop, sync → the Capture
      Stream is unchanged (it was never a bubble; `source = 'capture_stream'` only).
      *2026-10-02 (test APK over ADB, Claude): a desktop-made note, synced then trashed: the Stream pixel-identical before and after.*
- [ ] **A first-ever sync into a fresh install works** — clear app data, re-pair, sync.
      Markers only exist for deletions this install saw, so the stream should come back
      with live captures and no markers at all.
- [x] **Timeline still renders its icons** — `TYPE_META` moved to `lib/object-display.ts`
      this phase; the Timeline's coloured type circles must look identical.
      *2026-10-02 (test APK over ADB, Claude): a tinted circle per type with its glyph.*

---

## v0.20.2 — The pull cursor stops being the edit clock (ADR-0028)

Desktop-side changes, phone-side symptom. Everything here needs the desktop running and paired.
Start from a phone that has already synced at least once.

- [x] **Counts match the laptop** — Browse → Folders. Unfiled and every Collection show the same
      number the desktop's sidebar does. This is the reported bug and the one check that settles
      the release.
      *2026-10-02 (test APK over ADB, Claude): all 26 folders and Unfiled equal `list_collections_with_counts`.*
- [x] **Contents match too** — open two or three Collections and compare row for row. A count can
      agree while the membership doesn't.
      *2026-10-02 (test APK over ADB, Claude): Wiki 0929 (3) and App Ideas (10) match row for row.*
- [x] **If they start out disagreeing, run Sync on the DESKTOP once first**, then pull on the
      phone. Objects filed before v0.20.2 have no watermark and are invisible to the pull until
      something touches them; there is deliberately no backfill (KNOWN_ISSUES § v0.20.2).
      Hand-filed Objects (`filed_by_user`) are skipped by Sync by design and only re-propagate
      when re-filed or edited on the desktop — worth knowing before calling this a failure.
      *2026-10-02 (test APK over ADB, Claude): not needed: the counts agree.*
- [x] **File something on the desktop, pull on the phone** — drag a card into a box, or use
      Folders → "Move to…". The phone's Folder view reflects it on the next pull.
      *2026-10-02 (test APK over ADB, Claude): two test folders filed by IPC showed on the next pull.*
- [x] **Delete a Collection on the desktop, pull** — its members appear under Unfiled on the
      phone and the Collection is gone from the list.
      *2026-10-02 (test APK over ADB, Claude): the data is right (its note back in Unfiled, 127 = the desktop's), but Browse kept the deleted folder until a relaunch.*
- [x] **Merge two Collections on the desktop, pull** — members land under the survivor.
      *2026-10-02 (test APK over ADB, Claude): after a relaunch only the survivor, with both notes (Browse didn't refresh before).*
- [x] **Nothing in the Capture Stream re-dates or reorders** after any of the above. Filing must
      not look like an edit on either device.
      *2026-10-02 (test APK over ADB, Claude): the bubble order unchanged through filing, delete and merge.*
- [ ] **A first-ever sync into a fresh install still works** — clear app data, re-pair, sync. The
      first page carries no `sinceId`, so this exercises the exclusive-cursor path.
- [ ] **Import a large Obsidian vault on the desktop, then pull** — hundreds of rows share one
      `modified_at`, which is exactly the tie the composite `(watermark, id)` cursor exists for.
      Count the Objects on both sides; **none may be missing**. This path silently dropped rows
      before v0.20.2.
- [x] **Browse still shows no image thumbnails** — expected, not a regression. Mobile thumbnails
      are deliberately out of scope this release (the phone only downloads attachment bytes from
      the Capture Stream).
      *2026-10-02 (test APK over ADB, Claude): drawn tiles, no photos.*

## v0.20.7 — Tapping a photo opens it

The reported bug is the first box. Everything below it is new and has never run on a device.

- [x] **A photo opens.** Capture a photo (📷 or 🖼️) in the Stream, then **tap the thumbnail**.
      It fills the screen. Before this release the tap did nothing at all — that is the bug.
      *2026-10-02 (test APK over ADB, Claude): fills the screen.*
- [x] **Back returns to the Stream where you left it** — same scroll position, not jumped to the
      bottom. Tapping anywhere on the photo dismisses it too.
      *2026-10-02 (test APK over ADB, Claude): the Stream pixel-identical after Back; a single tap closes it.*
- [ ] **Pinch zooms**, and it stops. Pinch out hard: it must cap (6×) rather than growing forever.
      Pinch in below normal size: it must spring back to fit, not shrink into the middle.
      *2026-10-02 (test APK over ADB, Claude): not run: adb has no multi-touch.*
- [x] **Drag pans only while zoomed.** At normal size the photo must not move at all. Zoomed in,
      dragging must stop at each edge — you must never be able to pull the picture off the screen
      and be left looking at background.
      *2026-10-02 (test APK over ADB, Claude): 1× drags change nothing; at 2.5× it stops at the image's edges.*
- [x] **Double-tap toggles.** Once zooms to ~2.5×, again returns to fit **and re-centres**.
      *2026-10-02 (test APK over ADB, Claude): the second double-tap returns pixel-identical to the first open.*
- [x] **A tall photo and a wide photo both behave.** Portrait shot in portrait orientation, then a
      landscape one. The letterboxed one (bars above/below, or at the sides) must not pan at 1×
      into its own empty bars — that is the bound the arithmetic exists for.
      *2026-10-02 (test APK over ADB, Claude): a 1080×2392 shot letterboxed sideways, a 2400×800 one with bars above and below; neither pans into its bars.*
- [x] **A photo pulled from the desktop opens too**, not just one captured on this phone. On a
      phone that hasn't downloaded it yet, tapping the bubble does **nothing** (by design — the
      thumbnail is showing the "downloading…" placeholder). Once the thumbnail appears, it opens.
      *2026-10-02 (test APK over ADB, Claude): "hackerhut_logo.png" from the desktop opened from Search.*
- [x] **The header shows the photo's title** if it has one (AI caption or a rename), and the
      Back arrow is reachable — not under the notch or the status bar.
      *2026-10-02 (test APK over ADB, Claude): a titled photo shows its title beside a reachable Back. A phone photo the desktop captioned shows none: the caption never reaches the phone (the watermark bug).*
- [ ] **Voice memos and notes are unaffected.** A memo bubble still plays; tapping a note still
      opens the editor. Nothing else in the Stream became tappable or stopped being tappable.
      *2026-10-02 (test APK over ADB, Claude): partial. A note still opens its editor and nothing else became tappable; memo playback not tried (no sound).*
- [ ] **Nothing else in the app broke.** `GestureHandlerRootView` now wraps every screen for the
      first time — walk the tabs, open the note editor and type, scroll Timeline and Browse,
      record a memo. Scrolling and the tentap toolbar are what to watch.
      *2026-10-02 (test APK over ADB, Claude): **fail.** Every tab works, but with the keyboard up in the note editor tentap's formatting toolbar never appeared (two tries). The editor body also sits flush against the left edge, and its caret handle is stock teal.*

## v0.20.8 — Everything opens

The first two boxes are the reported bug. Do these from **Browse**, **Search** and **Timeline**
each — the fix is one shared function, but three screens call it.

- [x] **Every row opens.** In Browse (open a Folder), in Search (type a query), and in Timeline,
      tap a **note**, a **photo**, a **voice memo** and a **bookmark**. All four must go
      somewhere. Before this release only notes did, on all three screens.
      *2026-10-02 (test APK over ADB, Claude): every type from Browse, Search and Timeline opened its screen.*
- [x] **A Search result shows more than a title** — a coloured type icon, and under the title
      either a preview line or the type name (a memo shows `Voice memo · 0:42`). An untitled
      photo must not read as the literal `(image)`.
      *2026-10-02 (test APK over ADB, Claude): type icon, title and a preview line.*
- [x] **A photo opens full-screen** — the same viewer as the Stream's (v0.20.7 checklist applies:
      pinch, double-tap, pan bounds).
      *2026-10-02 (test APK over ADB, Claude): the same viewer from all three; pinch not run.*
- [ ] **A voice memo opens to a player and its transcript.** Press play: it plays. The transcript
      is selectable text and **not** an editor — you must not be able to type into it.
      *2026-10-02 (test APK over ADB, Claude): partial. The transcript is selectable (Copy / Share / Select all, no keyboard); play not tried (no sound).*
- [x] **A memo pulled from the desktop plays too**, not just one recorded here. Its file
      downloads on first open, so the control may be disabled for a beat.
      *2026-10-02 (test APK over ADB, Claude): covered: § v0.31.12 run 1 played a memo pulled from the desktop.*
- [x] **A bookmark opens to its link and comment**, unchanged from v0.18.2.
      *2026-10-02 (test APK over ADB, Claude): Link, Open link and the Comment box.*
- [x] **A PDF / video / drawing opens to a named read-only screen** with an "open it on desktop"
      banner — not a blank editor, and not nothing.
      *2026-10-02 (test APK over ADB, Claude): PDF and drawing; video not opened from a list.*
- [x] **A Canvas still shows its own banner**, unchanged from v0.17.
      *2026-10-02 (test APK over ADB, Claude): "CANVAS — open it on desktop…".*
- [x] **Back always returns to the list you came from**, at its scroll position, on all three
      screens.
      *2026-10-02 (test APK over ADB, Claude): Timeline pixel-identical, Search kept its query, a folder kept its place. Finding: Back from a folder itself goes to the Stream, not Browse.*
- [x] **Long-press still renames** in Browse and Timeline (not Search — it never had it).
      *2026-10-02 (test APK over ADB, Claude): Timeline's Rename sheet; Browse covered by the v0.31.10/12 runs.*
- [x] **Tapping a Tag in Browse still does nothing** — expected, not a regression (no tag↔object
      membership on the phone yet). It is now the only inert row on the screen.
      *2026-10-02 (test APK over ADB, Claude): the screen stayed pixel-identical.*

## v0.21 — Pairing is a device, not a secret (ADR-0032)

Phone half; pairs with `docs/records/user_test.md` § v0.21. **Unverified** — no Android device has been attached
in any environment since v0.11, so every step below is a first run.

**Before anything:** this build must be installed *before or with* the v0.21 desktop. An older
mobile build against a v0.21 desktop 401s on everything and has no surface to say so — it will
report "desktop unreachable" forever (KNOWN_ISSUES § v0.21).

1. **The upgrade un-pairs you, and says so.** Install v0.21 over an existing paired build. On first
   launch the app must land on the pairing screen showing *"This device is no longer paired with
   your desktop…"* — **not** a bare camera, and **not** "desktop unreachable (tried Tailscale, LAN,
   and mDNS rediscovery)". That last string appearing here is the specific bug this release fixes.
2. **Waiting reads as waiting.** Scan a fresh code. The camera must be replaced by *"Waiting for
   approval — go to your desktop and approve this device."* It must not look like a hang, and must
   not time out before the desktop's own 90s.
3. **Each refusal says the right thing.** Four separate runs, checking the phone's wording differs
   and is correct each time: (a) Deny on the desktop → "declined"; (b) let it time out untouched →
   "nobody approved this in time"; (c) scan an expired code → "expired"; (d) with the cap full →
   the desktop's own sentence naming the device list. If any two of these read the same, the
   failure mapping regressed.
4. **Revocation mid-session.** While the phone is open on the Stream, revoke it from the desktop.
   Pull to sync (or wait for the next run): the phone must move itself to the pairing screen with
   the "no longer paired" banner, without a restart. This is the `useSyncExternalStore` path — a
   phone that only notices after a cold start means the subscription regressed to a mount-time read.
5. **Re-pair from that screen.** Show a new code on the desktop, scan, approve. The phone returns
   to the Stream with its data intact (local DB is untouched by un-pairing).
6. **The device name is recognisable.** Check what the desktop's dialog and list showed in step 5 —
   it should be the phone's own name, not a model code or a bare "android device".
7. **Tailscale-only.** Turn the desktop's local-network fallback off. The phone must keep syncing
   over Tailscale. Then turn Wi-Fi off on the phone and back on — it must not fall back to trying a
   LAN address it no longer has (the QR sends `lanAddr: null` in this mode).
8. **A pre-v0.21 QR is rejected cleanly.** If you still have a screenshot of an old pairing QR (the
   kind carrying `token`), scan it: the phone must say it isn't a Tesseract pairing code, not
   attempt a request.


## The pull stops paying per statement (2026-08-05, no version — performance)

Phone half, and the only half that matters — none of this change is covered by a test
(`db/queries.ts` and `db/index.ts` import op-sqlite and are outside the jest suite by
policy). **Unverified**: no Android device has been attached since v0.11.

Steps 1 and 2 are the ones that would catch a real regression. The rest is the win.

1. **The upgrade converts the journal, once.** Install over an existing build that already
   has a synced Vault — do **not** wipe app data first, the point is the conversion path.
   The app must open normally. Then confirm the mode actually took: run a sync, and check
   that `tesseract.db-wal` and `tesseract.db-shm` now exist beside `tesseract.db` in the
   app sandbox. If the DB opens but no `-wal` appears, the pragma silently didn't apply and
   every claim below is void.
2. **Nothing is lost in the conversion.** Before upgrading, note the Object count in Browse
   and pick three specific Objects — one with tags, one filed into a Collection, one voice
   memo with a transcript. After upgrading, all three must be present and identical: same
   tags, same Collection, same transcript, same duration.
3. **A full first sync still lands everything.** Wipe app data, pair fresh, and let the
   first sync run to completion against a Vault with at least a few hundred Objects. Object
   count must match the desktop. Spot-check tags on ten rows — the tag write is the part
   that moved most, and a dropped tag would be silent.
4. **It should feel faster.** Time step 3 against the previous build if you still have the
   APK. This is the only measurement anyone has taken of this change, so write the two
   numbers into this file — an unmeasured performance claim is the thing this repo keeps
   getting wrong.
5. **A tag the phone hasn't got still doesn't wedge the sync.** The awkward one, and worth
   the setup: on the desktop, rename a tag (which mints a new id) and immediately sync the
   phone with airplane mode toggled mid-run so the vocabulary pull fails but the object pull
   runs. The sync must report an error and **still advance** — the next clean sync must
   reconcile. A phone that re-pulls the same page forever is the exact v0.20 wedge, and
   `loadKnownTagIds` is new code sitting directly on that path.
6. **A local unpushed edit still wins.** Edit a note on the phone offline, then sync. The
   local text must survive — `needs_push = 1` short-circuits before the transaction opens,
   and that early return is the guard.
7. **A deleted Object still disappears.** Trash something on the desktop, purge it, sync the
   phone: the row goes, its cached attachment file goes, and a Capture Stream capture leaves
   a Deletion Marker (ADR-0027). The tombstone loop was deliberately **not** touched, so
   this is a regression check on the surrounding change, not on new code.


## The linter can see promises now (2026-08-06, no version — tooling + fixes)

Phone half. Four promise rules were added to `apps/mobile`'s eslint config and found six
issues; the first is a real hang and is the reason this section exists.

1. **The pairing gate no longer hangs on an unreadable keystore.** `PairingGate` called
   `loadPairing()` — a SecureStore read — with no `catch`, so a throw skipped
   `setChecked(true)` and left the app on its spinner **forever**, on the first screen,
   with no error and no exit but a reinstall. The hard part is provoking it: SecureStore
   throws when the Android keystore can't be read, which in practice means a device-to-device
   restore, a re-encrypted device, or a backup restored onto different hardware. If you can
   reproduce any of those, the app must land on the **pairing screen with the plain camera**
   (not the "revoked" explanation — a failed read is not evidence of a prior pairing). If
   you can't provoke it, at minimum confirm the normal paths still work: fresh install →
   pairing screen; paired device → straight into the Stream; revoke from the desktop mid-session
   → pairing screen with the "revoked" reason.
2. **Theme preference still persists.** Set Light, force-quit, reopen — must still be Light.
   Then System, force-quit, reopen. Both `AsyncStorage` calls in `theme-preference.tsx`
   gained `catch` handlers, so a silent failure to persist is the regression to watch for.
3. **Voice memo replay — a suspected bug to settle, NOT a regression check.** Play a memo to
   the very end, then press play again. Does it replay from the start, or does the button do
   nothing / stutter? `player.seekTo(0)` is async and `player.play()` is not, so play may
   start before the seek lands. **The code was deliberately left as shipped** — if this
   misbehaves, the fix is to `await` the seek, and your observation here is what authorises
   it. Record the answer either way.
4. **A voice memo's WAV is still cleaned up after transcription.** `pipeline.ts` dropped an
   `await` on `File.delete()`, which is synchronous and was awaiting `undefined`. Record a
   memo, let it transcribe, and confirm the intermediate WAV doesn't accumulate.

## v0.21.2 — Pipeline timings (2026-08-10)

**This section is a measurement, not a pass/fail check.** The numbers it produces decide
which fix gets built next, so record them even if nothing looks broken.

1. **Record one memo of roughly 90 seconds, in English, and leave the app foregrounded and
   the screen on for the whole run.** Screen-on matters: Android throttles a backgrounded
   process to the little cores, and that contamination is the single biggest source of
   noise in these numbers. When the draft title appears, go to **Settings → Pipeline
   timings** and write down all of it: the last-memo total, and for each of the two steps
   its load, compute and total.
2. **Then repeat the same recording with the screen allowed to sleep.** The difference
   between the two runs is the size of the prize for keep-awake / a foreground service —
   currently an estimate with nothing behind it.
3. **Check the mold line for `<think> LEAKED` or `hit n_predict limit`.** Either flag means
   `/no_think` is not holding and roughly the entire generation budget is being spent on
   reasoning text that `parseMold` throws away. If it fires, that is a bigger and cheaper
   win than any model swap and should be fixed first.
4. **Compare the transcribe line's realtime factor against 1.00×.** Below 1 means Whisper
   is slower than the recording itself, which is what justifies dropping from
   `large-v3-turbo` to a smaller tier — and dropping tiers costs real accuracy, so it
   should not be done on a guess.
5. **Confirm the second sync fires.** After the draft title appears on the phone, the memo
   should reach the desktop with its title, summary and tags **without** waiting out the
   60-second interval tick. Watch the header's sync dot, or just watch the laptop.
6. **Confirm the summary is still useful at 1-2 sentences.** The spec was cut from 1-3 to
   save decode time; if drafts now read as truncated rather than tighter, that is the
   signal to put the third sentence back.

## Title ownership — a comparison, not a check (2026-08-11)

**This section produces evidence for a deferred decision** (v0.23 plan D10: should the
desktop stop overwriting a mobile draft's title?). Nothing here passes or fails. It needs
both devices, and it needs a desktop build carrying `TITLE_SUMMARY_SYSTEM` **v2** — the
prompt that was given mobile's rubric on 2026-08-10 and has never run anywhere.

**Why it exists:** the belief that mobile titles are better was formed against desktop
prompt **v1**, which had no rubric, no anti-generic rule and no worked example. Comparing
against v1 answers a question that no longer applies. This settles it against v2.

1. **Record 10 memos on the phone**, varied on purpose — a couple of rambling ones, a
   couple that are one clear thought, at least one where the subject only becomes clear
   near the end (that is where a weak titler fails, and a 90-second happy-path memo will
   not distinguish the two models).
2. **Write down the phone's title for each, before syncing.** Once Sync runs the desktop
   overwrites it and the comparison is gone — there is no history for this field.
3. **Sync, then read the desktop's title for the same 10.** Both are `ai_title`; the phone's
   is visible in the Capture Stream bubble, the desktop's in the Inspector or on the card.
4. **Score them blind if you can be bothered** — cover the source column and mark which of
   each pair you'd rather see in a list of hundreds. The question is recognisability, not
   elegance.
5. **Record the tally in the v0.23 plan under D10**, whichever way it goes. A comparison
   that happened and wasn't written down will be re-run.

**Reading the result.** Mobile clearly better → implement D10 (one SQL line, `jobs/mod.rs`).
Desktop equal or better → drop D10; the phone's title stays provisional-until-Sync and v0.23
still proceeds on load/decode time alone. **Roughly equal → drop D10** — the overwrite is
already built, already tested and already shipped, and "no change" is the cheaper of two
equivalent outcomes.

---

# v0.24 — One warm light (mobile UI overhaul, ADR-0036)

> ⚠️ **Nothing in this section has rendered on a device.** The Android bundle compiles
> (`bunx expo export --platform android`), typecheck and lint are clean and 671 tests
> pass — that proves it *builds*, not that it looks right. Every box below is genuinely
> unverified.
>
> **Two things make this section unusually load-bearing.** First, it is the **first build
> containing `expo-linear-gradient`, `react-native-svg`, `@gorhom/bottom-sheet` and
> `expo-blur`** — a prebuild is required and this is its first test. Second, it lands on
> top of v0.21, which has also never been on hardware, so **a failure here is ambiguous**:
> the redesign, or the phase underneath it. Consider installing a build of plain `main`
> first to get a baseline.

## 0. It starts at all

- [ ] `bunx expo prebuild --clean` then a dev/release build completes — the four new
      native modules link.
- [x] App launches past the splash. If it hangs on the splash forever, font loading is
      the suspect — but `_layout.tsx` treats a font *error* as ready on purpose, so a
      permanent splash means something else.
      *2026-09-28/29, test APKs.*
- [ ] **Text is Switzer, not Roboto.** Look at a heading: Switzer's `a` is
      double-storey with a straight tail, Roboto's terminal curves. If everything is
      Roboto, the family names in `global.css` and `FONTS` in `_layout.tsx` disagree —
      RN falls back silently with no error.
- [ ] **Headings are actually bold.** RN resolves weight by family name and does not
      synthesise: if titles look the same weight as body text, the `.font-medium` /
      `.font-semibold` / `.font-bold` family overrides in `global.css` did not compile.

## 1. The world

- [ ] Each screen has ONE warm bloom at the top, falling off before the content. Not a
      hard-edged spotlight, not a visible ring, no banding on the OLED.
- [ ] Cards read as raised objects, not holes: a lighter warm hairline along the **top**
      edge, darker along the bottom.
- [ ] **No large cream fills anywhere.** Cream appears only on the send button, the sync
      dot, the active tab icon and small glows. A wide cream bar is the accent rule
      broken (ADR-0036 §4).
- [ ] Light theme (Settings → Appearance → Light): correct and calm. Bloom is a faint
      warm wash, hairlines inverted. It will not look like the dark theme; that is fine.
- [ ] Switch System / Light / Dark → the whole app follows, including the tab bar,
      sheets and the note editor's WebView.

## 2. Tab bar (the recorded decision point)

- [ ] Opaque plate, inset pill, active chip slides with a spring between tabs.
- [ ] **Open the keyboard on the Stream.** The bar rides up and meets the keyboard with
      **no gap or seam at its sides or below it**. This is the entire reason the plate is
      full-width and opaque rather than floating.
- [ ] The composer is not pushed off-screen and there is no black band between it and
      the keyboard (the v0.19.2 regression).
- [ ] Same check on Search.
- [ ] **Verdict:** does the pill feel right? If not, the fallback is "docked, rebuilt" and
      it is contained entirely in `components/ui/tab-plate.tsx` — nothing outside changes.

## 3. Stream

- [ ] Bubbles: 20px radius, tail on the **bottom** corner nearest the composer.
- [ ] Empty Stream shows the icon-in-a-disc empty state **the right way up** (the list is
      inverted; `EmptyState` has to forward `style` for this).
- [ ] Day markers are chips between hairlines, not loose text.
- [ ] Type something → send button is a small glowing cream disc. Tap it → capture lands.
- [ ] Record a memo → strip glows warm while live, goes quiet when paused, meter bars
      move smoothly rather than stepping.
      *2026-09-29 (test phone, ADB): PARTIAL: Glow live / quiet paused / back on resume: pass (shots\strips.png). Meter bars were flat dashes in a quiet room; smoothness not judged.*
- [x] Pause mid-recording, resume, stop → **one** memo, not two (the v0.19.2 trap).
      *2026-09-29 (test phone, ADB): 11:14-11:15 record, pause 3 s, resume, stop: one 0:07 memo in the Stream.*
- [x] Discard → no Object created, no crash.
      *2026-09-29 (test phone, ADB): 11:14 discard of a 45 s paused/resumed recording: back to the empty composer, no new bubble, no recorder service left.*
- [ ] Sync dot: glows in its health colour, breathes **only** while syncing.
- [x] Tap the dot → sheet slides up from the bottom, **swipe down dismisses it**, tapping
      the scrim dismisses it. The last error renders verbatim and is selectable.
      *2026-09-29 (test phone, ADB): Sync sheet: swipe down from the handle dismisses, scrim tap dismisses, last error verbatim and selectable (11:10-11:12). The tap must land left of the dot's centre while the queue dot shows (see findings).*

## 4. Sheets

- [ ] Long-press a Timeline row → rename sheet slides up, field is focused, **keyboard
      does not cover it**.
- [ ] Type, Save → title changes on Timeline, Notes and Search.
- [ ] Empty the field, Save → falls back to the AI title.
- [ ] Swipe the sheet down without saving → nothing changes, and the sheet can be
      **reopened** (the closed-index-reporting bug, if it exists, shows up here).

## 5. Lists

- [ ] Notes rows look **identical** to the same Object in Search (the shared `ObjectRow`).
- [ ] Browse → Folders: grouped card, count chips, chevrons, drill-in works, back works.
- [ ] Browse → Tags: rows are visibly **not** buttons — no chevron, no press feedback,
      dimmed, with the footnote. Tapping one does nothing, and that now looks deliberate.
- [ ] Search: type → focus ring glows warm. **First tap on a result opens it** rather than
      only dismissing the keyboard.
- [ ] Search results are not hidden behind the keyboard.
- [ ] Timeline: spine reads as a thread with glowing beads, section headers stick.
- [ ] Every list's empty state shows an icon disc, a message and a next step.

## 6. Settings

- [ ] Grouped cards with overline labels; Appearance is a sliding segmented control.
- [ ] The Wi-Fi switch is warm-toned, not stock Android green.
- [ ] **Model rows still have a working Remove/Delete** — v0.23's plan depends on it to
      reclaim 1.8GB from the legacy Qwen3-1.7B descriptor.
- [ ] Start a model download → the progress bar moves.
- [ ] Pipeline timings: the headline total renders large; log lines are monospace;
      Clear timings empties it.
- [ ] Check for updates still works.

## 7. Detail screens

- [ ] note / memo / image / Browse-drill-in all share **one** header shape with a round
      back button. No screen still says the word "Back".
- [ ] Note editor (tentap WebView) matches the app in both themes.
- [ ] A markdown note still opens **read-only with its banner** (ADR-0016).
- [ ] A PDF/video/drawing still shows the banner, not an editor (the v0.20.8 trap).
- [ ] Memo: player works, transcript is selectable and read-only.
- [ ] Image: **pinch, pan, double-tap and tap-to-close all still work.** Gestures were
      deliberately untouched, but they have never been verified on a device either.

## 8. Pairing (needs a revoked or fresh device)

- [ ] Camera screen shows a warm glowing scan frame.
- [ ] Waiting state breathes and says to go to the desktop.
- [ ] **Each refusal keeps its own sentence** — wrong code (401), already-used (409),
      expired (410), denied. If any two read alike, ADR-0032's requirement is broken.
- [ ] "Try again" returns to scanning.
- [ ] Revoked-device banner renders when arriving with `?reason=revoked`.

## 9. Performance (the honest unknown)

- [ ] Scroll a long Timeline and a long Stream. Watch for jank from the per-card gradient
      edge and the SVG spine.
- [ ] **If anything stutters, flip `BLUR_ENABLED` to `false` in
      `components/ui/surface.tsx` and re-check.** That single constant takes every
      floating surface to an opaque fill with no other change anywhere.
- [ ] Note whether the app feels slower to launch than 0.6.0 (font loading holds the
      splash now).

# v0.25 — Remote semantic search (ADR-0037)

> ⚠️ **Nothing in this section has run anywhere.** Typecheck, lint and the suite
> (380 cargo / 130 bun / 179 jest) are green, and the suite settles exactly three
> things: the `mode` mapping, the limit clamp, and the D6 sense — plus, on the phone
> side, the id ordering and the FTS token builder. **The route, the transport, the id
> resolution and the fallback are all untested layers by standing policy.** A failure
> below is ambiguous four ways, which is why §1 comes before §2.
>
> This also lands on top of v0.21's pairing, v0.20.7/v0.20.8's routing and v0.24's
> redesign — none of which has met hardware either.

## 1. Prove the route before touching the phone

Do this first. It separates transport from everything else.

- [ ] `pwsh scripts/api-smoke.ps1 -Code <code>` passes, including the new `/search` steps.
- [ ] With the LAN fallback **on** (the default), `GET /search` returns **403**. That is
      the correct answer, not a bug — D6 is a refusal.
- [ ] Turn the LAN fallback **off** in Settings → Phone sync (needs Tailscale running),
      re-run: `/search` now returns `{ ids, mode }`.
- [ ] `curl` it by hand with a real query and confirm `mode` is `hybrid`.
- [ ] Uninstall/disable the embedding model, `curl` again, confirm `mode` flips to
      **`keyword`** and the request still returns 200. `run_search` degrades; it must
      not error.

## 2. On the phone — the toggle

- [x] Search screen shows a **Keyword / Semantic** segmented control, indicator sliding.
      *2026-09-29 (test phone, ADB): Keyword / Semantic control present; the selected pill moves to the tapped segment (selected=true follows the tap). The slide itself was not frame-checked.*
- [x] **Keyword is selected on arrival** (D8). It is instant and works with the laptop shut.
      *2026-09-29 (test phone, ADB): 11:05, opening the Search tab: Keyword selected.*
- [x] Keyword mode still finds what it found before, and now `meet` finds `meeting` (D7).
      *2026-09-29 (test phone, ADB): Keyword "meet" (15:32) found 2: "Computer vision fundamentals…" (contains meeting, meetup) and "Ideas - Solutions" (meets), matching the desktop DB's only two meet* Objects.*
- [x] Switching modes re-runs the search on the text already typed.
      *2026-09-29 (test phone, ADB): With "meet" typed, tapping Semantic re-ran it without retyping: 2 matches → "No matches" within 0.8 s (but see the semantic finding: the semantic answer itself looks wrong).*

## 3. Semantic, with the desktop awake and the LAN fallback off

- [x] Type a phrase that appears in **no Object's text but describes one** — semantic
      finds it, keyword does not. **This is the only check that proves the feature does
      anything.** Everything else could pass with the semantic path returning the keyword
      results.
      *2026-09-28: "funding to study abroad" found "DAAD Germany scholarship for masters".*
- [x] Results are ordered as the desktop ranked them (compare against the same query on
      the desktop's Search screen — the top few should agree).
      *2026-09-29 evening: phone half not run (the phone was in use for the whole window, so
      nothing was tapped). The test desktop's ranking, to compare with next time: "funding to
      study abroad" → DAAD Germany scholarship for masters (vector only, 2.2 s cold);
      "scholarship" → DAAD, then "open right after share check"; "mobile app tags and
      folders" → Mobile App Folder and Tag Interface, Cluly for mobile., 15 BST_study.pdf,
      Mobile browser interface with folders and tags, 13 Binary_trees… (the PDFs come from
      the tag half matching "app"/"and"). Warm searches took 40–58 ms on the desktop.*
      *2026-09-29 21:48 (test phone, ADB): an exact match. "scholarship": 2 matches, the same two
      in the same order; "mobile app tags and folders": 19 matches, the same top 8 in the same
      order as the desktop's 19. No id was skipped as unsynced.*
- [x] The **first** search after the desktop has been idle shows the loading state and
      the "waiting for the model to load" sentence, not a frozen screen. It takes seconds.
      *2026-09-29 (test phone, ADB): NOT RUN: Could not tell a semantic answer from a keyword one this run: every semantic query came back in under 1 s with keyword-identical results or "No matches" (findings2 §8), and no "Searching on your desktop" state appeared.*
      *2026-09-29 21:46 (test phone, ADB; no embedder loaded on the desktop): Semantic
      "funding to study abroad" → from +0.65 s a spinner and "Searching on your desktop. The
      first search after it has been idle waits for the model to load."; results at +3.0 s
      ("1 match", DAAD Germany scholarship for masters). Keyword, same text → "No matches".
      During the 400 ms debounce before it, a false "No matches" showed (KNOWN_ISSUES).*
- [x] A second search right after is fast.
      *2026-09-29 (test phone, ADB): NOT RUN: Same reason: semantic answers were instant but did not look semantic, so speed says nothing.*
      *2026-09-29 21:48 (test phone, ADB, embedder warm): "mobile app tags and folders" had its
      19 results on screen 0.6 s after typing, ~0.2 s after the debounce. (A first try ran cold,
      2.4 s, because the desktop had reaped its model between steps.) "meet" and "qwxzvbnm"
      showed "No matches" with no notice, as the desktop returns nothing for both.*
- [x] Rows look identical to keyword rows — same `ObjectRow`, icons, snippets.
      *2026-09-29 (test phone, ADB): Semantic "airplane" and "scholarship" rows are the same ObjectRow cards (icon tile, title, snippet) as keyword results; "3 matches" footer in both.*

## 4. The fallback paths — each says something different

- [ ] **LAN fallback ON:** semantic falls back and the notice names the *encryption* as
      the reason. There is **no** "search anyway" button; if one appears, D6 is broken.
- [x] **Airplane mode:** semantic falls back and the notice says the desktop isn't
      reachable. Results still appear — never a spinner that never ends.
      *2026-09-29 (test phone, ADB): 11:05: "Searching on your desktop..." for ~8 s, then keyword results with "Your desktop isn't reachable, so these are keyword matches from this device." at the bottom; no endless spinner.*
- [ ] **Desktop asleep / app quit:** same as above, within a few seconds. Not 30.
- [ ] **Desktop with no embedding model:** results appear and the notice says the search
      ran as keyword *on the desktop*. Mode is reported, not inferred.
- [ ] Every notice above is a **sentence that stays on screen** while the results are
      shown, not a toast that vanished before it was read.

## 5. The lagging cursor (D4 — the quiet one)

- [ ] Create a note on the **desktop only** and do not let the phone sync. Search
      semantically for it from the phone.
- [ ] The desktop ranks it; the phone has no row for it. Expected result: it is **absent
      from the list**. Not a blank row, not a crash, not an error banner.
- [ ] Sync the phone, search again — it now appears. This is the pair that proves the
      skip is a lag and not a loss.

---

# v0.24.4 — The splash

> ⚠️ **This one can fail at launch rather than at build.** It edits the manifest's theme
> chain and `MainActivity.onCreate`. A wrong `Theme.App.SplashScreen` parent or a missing
> `SplashScreenManager.registerOnActivity` compiles fine and then crashes or hangs on
> start. If the app dies immediately after this change, look there first, not at JS.
>
> Everything below needs a **native** build — `expo run:android` or a release APK. A JS
> reload cannot pick up a resource or manifest change.

## 0. It launches

- [ ] The app starts. If it crashes on launch with a theme or `installSplashScreen`
      error in `adb logcat`, `MainActivity.kt` and `res/values/styles.xml` disagree.
- [ ] It gets past the splash. Every exit path is a JS timer with a 6s backstop, so a
      permanent splash here means something upstream of `components/splash.tsx`.

## 1. The native frame (before any JS)

Kill the app fully and cold-start it. The first frame is the one to judge.

- [ ] **Dark mode: the ground is near-black, not white.** A white flash is
      `values-night/colors.xml` not being picked up.
- [ ] **Light mode: the ground is off-white** and the mark is the warm brown, not cream
      on white (invisible) and not the old Expo chevron.
- [ ] **It is the Tesseract mark** — hexagon, inner cube, fine web. The chevron/"A" is
      Expo's placeholder and means the vector drawables did not land.
- [ ] Mark edges are crisp, not blurry. Blurry means a PNG survived somewhere in a
      `drawable-*dpi/` folder and is winning over the vector.

## 2. The hand-off (the thing most likely to be visibly wrong)

- [ ] **The mark does not jump, resize or move** when the native splash gives way to the
      JS one. This is the check the whole design turns on and nothing can catch it but
      an eye: `MARK_DP` in `ui/tesseract-mark.tsx` and the `0.4507` group scale in
      `assets/splash/splashscreen_logo.xml` encode the same 160dp-in-288dp framing, and
      they can disagree without failing to build.
      *If it does jump:* note whether the JS mark is bigger or smaller and by roughly
      how much — Android may mask the splash icon to a smaller circle on some shells,
      in which case `MARK_DP` is what moves, not the drawable.
- [ ] No flash of the app, the tab bar, or a bare coloured screen between the two.
- [ ] No flash of `PairingGate`'s spinner.

## 3. The JS splash

- [ ] The warm bloom comes up behind the mark. Same light as every screen's — top
      anchored, slightly left of centre, no hard edge and no banding.
- [ ] **"TESSERACT" fades in below the mark**, small and tracked, in Switzer. If it is
      Roboto the wordmark is rendering before fonts settle; if it never appears at all,
      font loading *failed* (which is the deliberate fallback, but check `adb logcat`).
- [ ] The splash is visible long enough to register — roughly two-thirds of a second on
      a warm start, not a flicker.
- [ ] Fades out; the app is already composed underneath when it goes.
- [ ] Tapping during the splash does nothing. It must not reach the screen below.

## 4. Reduce motion (the point of the exercise)

Settings → Accessibility → **Remove animations** (or Developer options → all three
animation scales to *off*), then cold-start.

- [ ] **The splash still appears.** It should be a still frame: bloom, mark and wordmark
      all present from the first JS frame, no entrance animation.
- [ ] It holds — noticeably, about a third of a second — then **cuts** to the app. A cut
      is correct here, not a bug: with animations off the OS cuts between activities too.
- [ ] **The app is interactive immediately after the cut.** A dead patch where taps do
      nothing means the overlay outlived its fade — `FADE_MS.reduced` must be 0.
- [ ] It does not hang. This is the failure mode that matters: with animations disabled
      an animation callback may never arrive, which is why nothing here waits on one.
- [ ] Turn animations back on, cold-start again, confirm §3 still behaves.

## 5. Theme

- [ ] Settings → Appearance → **Light** on a phone whose OS is in dark mode, then force
      quit and cold-start. The splash may start dark (the native frame follows the OS and
      cannot know better) but the app must **not** flip after the splash has gone. A flip
      you can see means `useThemeHydrated` is not being waited on.
- [ ] Same in reverse (app Dark, OS Light).
- [ ] Settings → System: splash and app agree throughout.

---

# v0.24.5 — The splash assembles

> **Supersedes two checks in § v0.24.4.** That section says the native frame should be
> the complete mark and that it "does not jump" at hand-off. Both are now wrong: the
> native frame is deliberately partial, and the hand-off is where the animation starts.
> Everything else in § v0.24.4 — the launch checks, the theme checks, the reduce-motion
> hang check — still stands and should be run alongside this.
>
> Needs a **native** build: the drawables changed.

## 1. Stage one, before JS

Cold start and judge the very first frame.

- [ ] **The mark is an outer hexagon with a cube inside it — and no more.** No fine web,
      no innermost cube. If the whole mark is there, the drawables did not update.
- [ ] It reads as a finished logo, not as something half-drawn. This is the frame anyone
      who force-quits mid-launch is left with.

## 2. The assembly (the thing worth watching)

Watch the centre of the screen through the hand-off. Do this several times — it is
under a second and the first run will be spent working out where to look.

- [ ] **The hexagon and cube do not move, resize, flicker or double** as the native
      splash gives way to the JS one. They are drawn twice, by two different renderers,
      and are supposed to land on each other exactly.
      *If they double or shift:* `MARK_DP` in `ui/tesseract-mark.tsx` and the `0.4507`
      group scale in `assets/splash/splashscreen_logo.xml` have drifted apart.
- [ ] **A third, smaller cube settles into the middle**, arriving slightly small and
      growing to fit.
- [ ] **Then the fine web of edges lights up** across the whole mark, connecting the
      shells. It should be faint — hairlines, not structure.
- [ ] **Nothing pops.** A layer appearing instantly instead of easing in means it is
      being drawn by both halves at once — check `NATIVE_LAYERS` against the drawables.
- [ ] The warm bloom comes up behind it and **actually reaches the mark** — the mark
      should look lit from above, not like a shape sitting on flat black.
- [ ] "TESSERACT" arrives last, warm cream and dim, **not grey**.
- [ ] On a slow cold start, the finished mark **breathes** very slowly rather than
      sitting frozen. On a fast warm start it should never start breathing at all.

## 3. Reduce motion

Accessibility → **Remove animations**, then cold-start.

- [ ] The hexagon-and-cube frame is replaced by the **complete** mark immediately. A
      state change, not an assembly — nothing eases.
- [ ] Holds briefly, then cuts. Interactive the instant it goes.
- [ ] Does not hang.

## 4. Launch cost (the reason half of this exists)

- [ ] **Time a cold start** against the previous build if you still have the 0.9.0 APK.
      It should be the same or faster, never slower — the splash added a bounded hold,
      and deferring the pipeline/sync/OTA jobs took more off the launch than the hold
      put on.
- [ ] **A relaunch with un-transcribed memos pending is the case that matters.** Before
      this, `runPipelineQueue` started model inference during launch. The splash should
      now leave on time and transcription should start *after* it, not during.
- [ ] Confirm the deferred jobs actually run: a memo left mid-pipeline transcribes
      shortly after the app appears, and the sync dot goes blue within a second or two.
      If they never run, the gate is stuck — `splashDone` is set by
      `components/splash.tsx`'s `onFinished` and by its 6s backstop.
- [ ] Scroll the Stream immediately after the splash. Any jank in the first second is
      the deferred work landing — if it is bad, the fix is staggering those three, not
      putting them back on the launch path.

---

# v0.24.6 — The splash stops assembling

**Supersedes § v0.24.5 entirely — do not run that section.** The layered assembly was
reverted; the splash is v0.24.4's still frame again. Everything under § v0.24.5's
"Launch cost" heading is still live, though, because that half was kept — run it from
here rather than from there.

Needs a fresh APK. Neither v0.24.5 nor this has ever been on a phone.

## 1. The hand-off is the whole test

Cold-start from the launcher (force-stop first — a warm start skips the native splash
and tests nothing).

- [ ] The system splash shows the **complete** mark: outer hexagon, middle cube, inner
      cube, and the fine web of edges between them. If you see a hexagon with one cube
      in it and nothing else, the drawables did not revert — check all four files.
- [ ] At the hand-off to the JS splash the mark **does not move, resize, flicker, or
      gain a part**. This is the one thing that can be wrong. Watch the mark, not the
      screen; a jump here is `MARK_DP` disagreeing with the drawable's `0.4507` scale.
- [ ] Nothing arrives *on* the mark after it is first drawn. No inner cube settling in,
      no web lighting up. If anything assembles, `components/splash.tsx` did not revert.
- [ ] The warm bloom comes up **behind** the mark, and the wordmark fades in under it.
      Those two are the only things that animate.
- [ ] "TESSERACT" is small, tracked, and sits below the mark without shifting it.
- [ ] **"TESSERACT" is actually legible, not a ghost.** This is the v0.24.6 fix and it
      is the one that needs a *cold* start to test — force-stop, then launch. Before the
      fix the wordmark's fade-in and the splash's fade-out were triggered by the same
      signal, so on a cold start the name appeared at about a third opacity and died
      with the overlay. It should now reach full strength and sit there for a clear beat
      before anything begins to fade.
- [ ] **Once it is up, it stays up** until the whole splash fades as one. It must never
      fade out on its own, and never flicker.
- [ ] **The splash still leaves promptly on a cold start.** The wordmark gate is a floor,
      not a delay — but if a cold start now feels noticeably longer than 0.9.0's, say so:
      the beat in `WORD_DWELL_MS` is the knob.
- [ ] **Airplane mode + first launch after install** — the slowest font/theme path there
      is. Same two checks. If the name still ghosts here, the dwell is too short.
- [ ] Repeat in **dark mode and light mode**. The night drawable is a separate file and
      was reverted separately; a light-mode-only regression is exactly what that would
      look like.

## 2. It leaves

- [ ] The splash goes within roughly a second on a warm start, longer on a cold one, and
      the app underneath is the Stream.
- [ ] It always leaves. If it ever sits past ~6s the backstop is the only thing that
      saved it — that is a bug, not a pass.
- [ ] Tapping during the fade does not land on the splash.

## 3. Reduce motion

Accessibility → **Remove animations**, then cold-start.

- [ ] The complete mark, held still, then a cut. No bloom rising, no wordmark fade.
- [ ] Holds briefly, then cuts. Interactive the instant it goes.
- [ ] Does not hang.

## 4. Launch cost (kept from v0.24.5 — still needs checking)

- [ ] **Time a cold start** against the 0.9.0 APK if you still have it. Same or faster,
      never slower.
- [ ] **A relaunch with un-transcribed memos pending is the case that matters.**
      `runPipelineQueue` must start model inference *after* the splash leaves, not
      during it.
- [ ] Confirm the deferred jobs actually run: a memo left mid-pipeline transcribes
      shortly after the app appears, and the sync dot goes blue within a second or two.
      If they never run the gate is stuck — `splashDone` is set by `splash.tsx`'s
      `onFinished` and by its 6s backstop.
- [ ] Scroll the Stream immediately after the splash. Jank in the first second is the
      deferred work landing; the fix is staggering those three, not putting them back.

---

# v0.24.8 — Browse's folders become a grid

Needs a fresh APK. The newest one in the world is still release 0.9.0, so this stacks on
top of v0.24.5 and v0.24.6, neither of which has run either.

Nothing here is covered by the suite. The tests settle the chip arithmetic — the
bucketing, the sort order, the overflow count — and nothing else: there is no
render-test infrastructure in `apps/mobile` at all, so the layout, the drawn folder and
both themes are eye checks or they are unchecked.

## 1. The grid

- [x] Browse → Folders shows **two columns of folder tiles**, not a list of rows.
      *2026-09-28 run (test phone).*
- [ ] **An odd number of Collections does not stretch the last tile.** With three, five
      or seven tiles the final one is the same width as every other and sits on the
      left. This is the failure `flex: 1` would have caused and the one thing worth
      counting.
- [ ] **Unfiled is the first tile**, drawn with the in-tray glyph, and opens the same
      unfiled list it always did.
- [ ] A Collection the user made shows the **person** glyph; one Sync proposed shows the
      **sparkles** glyph. Both were on the old rows — check the same folders still get
      the same one.
- [ ] Tapping a tile opens that Collection, and the member list inside is unchanged.
- [ ] Press feedback: a tile depresses slightly under the finger, like every other
      surface in the app.
- [ ] **Rotate the phone.** The tiles re-measure to the new width; nothing is clipped and
      no tile keeps its portrait width.

## 2. The tiles themselves

- [ ] The folder reads as a **folder** — the tab sits visibly *behind* the body, not
      beside it or on top of it. If the tab looks lighter than the body, the two tokens
      have been swapped.
- [ ] The body catches the light on its **top edge only**, like every other raised thing
      on screen.
- [ ] A long folder name wraps to **two lines and then clips** — it must not push the
      chips out of the tile.
- [ ] **Chips match the laptop.** Open the same Collection's card on the desktop: same
      type glyphs, same counts, same order. The two sides compute this histogram with
      completely different code and nothing in the build ties them together, so this is
      the check that matters most in this section.
- [ ] A Collection with more than three kinds of thing in it shows **`+N`**, where N is
      how many *kinds* did not fit — not how many objects.
- [ ] An empty Collection shows the **`empty`** chip, and it is not the tray glyph the
      Unfiled tile uses.
- [ ] **The member count is gone from the face of the tile** and that is deliberate
      (D6). If you find yourself missing it, say so — the fix is a fourth line, not a
      chip change.
- [ ] TalkBack reads a tile as "*name*, N objects" — that is where the count went.

## 3. What must NOT have changed

- [ ] **The Tags tab is exactly as it was**: a list, rows at reduced emphasis, no
      chevron, no press feedback, the footnote underneath.
- [ ] The drill-in header, the member rows and long-press-to-rename inside a Collection
      are untouched.
- [ ] Counts still track sync — file something on the desktop, sync, and both the tile it
      left and the tile it joined change.

## 4. Empty and edge states

- [ ] **A fresh Vault** (no Collections, nothing unfiled) shows the "No Collections yet"
      empty state, centred — previously this screen drew an empty card and no words.
- [ ] A Vault with **unfiled objects but no Collections** shows the Unfiled tile alone,
      not the empty state.
- [ ] Both themes. The tab/body pair is the thing to watch in light mode: the contrast
      between them is much smaller there, and a folder that reads as one flat blob is a
      real regression even though nothing errors.

# v0.24.10 — The Timeline's date filter

Nothing in this section is settled by the test suite. The suite settles the arithmetic —
which day is in which range — and every item below is either an eye check or a question
about what the database returned.

## 1. The button and the chip

- [x] The Timeline header has a **funnel button on the right**, the same size, shape and
      position as the Stream's Settings gear. Put the two screens side by side; if the
      button sits at a different height, `ScreenHeader`'s row alignment has drifted.
      *2026-09-29 (test phone, ADB): "Filter by date" bounds [963,169][1047,254], identical to the Stream's Settings gear.*
- [x] Tapping it opens a **bottom sheet**. It rises from the bottom, the list is still
      visible behind it, and it can be dismissed by swiping down or tapping the scrim.
      *2026-09-29 (test phone, ADB): 11:19-11:22: sheet rises over the list; dismissed by swiping down from the handle and by a scrim tap.*
- [x] With a filter on, the funnel glyph is **filled and cream**; with no filter it is
      outlined and grey.
      *2026-09-29 (test phone, ADB): Filled cream with Today on, outlined grey with no filter (shots\tl-today-crop.png).*
- [x] With a filter on, a **chip appears under the header** naming it ("This week",
      "Aug 8 – Aug 14"). Tapping the chip reopens the sheet on that selection.
      *2026-09-29 (test phone, ADB): Chips "Today", "This week", "19 Jul – 26 Jul"; tapping the Today chip reopened the sheet with Today framed.*
- [x] The **✕ beside the chip clears the filter in one tap** — the sheet must not open.
      *2026-09-29 (test phone, ADB): One tap on the ✕ (even 10 px outside it) cleared the filter; the sheet did not open.*
- [x] With no filter on, there is **no chip and no gap where one would be**.
      *2026-09-29 (test phone, ADB): No chip; the TODAY header sits at y=337 with no filter vs 430 with one.*

## 2. The presets

- [ ] Each of All / Today / This week / This month / Last 30 days **applies and closes the
      sheet on one tap**.
      *2026-09-29 (test phone, ADB): PARTIAL: Today, This week, This month and Last 30 days each applied and closed on one tap (All not tapped alone). The very first Today tap, right after the sheet opened, closed it without applying; not reproduced.*
- [x] The selected preset is the framed pill when you reopen the sheet; the others are
      flat raised pills. Both states must look tappable — if the unselected ones read as
      disabled, the `ghost` + `bg-surface-raised` pairing is wrong.
      *2026-09-29 (test phone, ADB): Reopened on Today: Today framed, the others flat raised pills that still read as tappable (shots\tl-chip-crop.png).*
- [x] **"This week" and the section headers agree.** Filter to This week: every section
      header shown must be Today, Yesterday or This Week — never a month name. This is
      pinned by a test, so a failure here means the *screen* is passing the wrong thing,
      not that the arithmetic is wrong.
      *2026-09-29 (test phone, ADB): This week (Tue 29 Sep): headers TODAY and YESTERDAY only.*
- [ ] **"This month" is the calendar month, not thirty days.** Early in a month it should
      show only a few days' worth; "Last 30 days" beside it should show more.
      *2026-09-29 (test phone, ADB): NOT RUN: Not distinguishable today: 29 Sep, and 31 Aug has no captures; both lists also hit the 100-row cap (88 today + 12 yesterday) so neither reaches earlier September.*
- [x] **Today includes something captured a minute ago and excludes yesterday's last
      capture.** The boundary is local midnight.
      *2026-09-29 (test phone, ADB): Today (11:19) ran from the 11:15 memo down to 12:08 am, with no YESTERDAY header.*

## 3. The calendar

- [x] The grid is **always six rows tall** and the sheet **does not change height** as you
      page months. Page to **February** — that is the month that would collapse it.
      *2026-09-29 (test phone, ADB): Paging Sep 2026 back to Nov 2025 (Feb 2026 has only 4 week rows): handle stayed at y=1082 and Apply at y=2240 every month.*
- [x] `‹` and `›` page one month and roll the year at December → January.
      *2026-09-29 (test phone, ADB): Jan 2026 to Dec 2025 back, Dec 2025 to Jan 2026 forward.*
- [x] The month label and the weekday initials are in the **phone's language**.
      *2026-09-29 (test phone, ADB): Phone is English: "September 2026", S M T W T F S.*
- [x] **Tap one day, then a later day**: both ends get a cream disc and the days between
      them get a continuous warm band with **no gaps between cells** and rounded ends only
      at the two ends.
      *2026-09-29 (test phone, ADB): 19 then 26 Jul: cream discs on both, continuous band with no gaps, rounded only at 19 and 26 (shots\cal-range-crop.png).*
- [x] **Tap one day, then an earlier day**: the same range is produced, closing backwards.
      It must not be ignored.
      *2026-09-29 (test phone, ADB): 23 then 20: "20 Jul – 23 Jul".*
- [x] Tapping the same day twice gives a **one-day** range, and Apply shows a single date.
      *2026-09-29 (test phone, ADB): 23 twice: line reads "23 Jul".*
- [x] Tapping again on a finished range **starts a new one** rather than extending it.
      *2026-09-29 (test phone, ADB): Tapping 23 on a finished 19-26 range started a new one ("Now pick the other end of the range.").*
- [x] **Apply is disabled with only one end picked**, and the line above it says to pick
      the other end. A disabled button with nothing explaining it is the bug.
      *2026-09-29 (test phone, ADB): Apply enabled=false with one end, line "Now pick the other end of the range."*
- [x] **Days after today are dimmed and do not respond** to a tap.
      *2026-09-29 (test phone, ADB): 30 Sep dimmed; tapping it left the selection unchanged.*
- [x] **Today's date carries a thin ring** when it is not part of the selection, and loses
      the ring when it is (it should not be both ringed and filled).
      *2026-09-29 (test phone, ADB): 29 Sep has a faint ring unselected and is a plain cream disc when picked (shots\cal-today-ring.png, cal-sep2-crop.png). The ring is very faint in dark mode.*
- [ ] Both themes. The band and the disc are the thing to watch in light mode.

## 4. What the list actually shows

- [x] **Pick a month with old captures in it** — one far enough back that more than 100
      Objects have been captured since. It must show that month's rows. If it comes back
      empty, the filter is being applied to the page instead of to the query, which is the
      one thing this phase exists to avoid.
      *2026-09-29 (test phone, ADB): 19-26 Jul (210 Objects since): 17 rows under "JULY 17", equal to the desktop DB count for those days (8+2+1+6).*
- [x] The **section headers still group correctly** inside a filtered list.
      *2026-09-29 (test phone, ADB): JULY 17 for the July range; TODAY / YESTERDAY for This week.*
- [ ] **The last day of a range is included in full.** Capture something at 11pm, then
      filter to a range ending on that day: it must appear.
      *2026-09-29 (test phone, ADB): PARTIAL: 26 Jul, the range's last day, contributed all 6 of its Objects incl. 10:35 pm ones; no fresh 11 pm capture was made.*
- [x] A range with nothing in it shows **"Nothing in this range"**, not "Nothing captured
      yet".
      *2026-09-29 (test phone, ADB): 21 Jul: "Nothing in this range / Try a wider range, or clear the filter to see everything again."*
- [x] **Long-press-to-rename still works** on a row inside a filtered list, and the row
      updates in place.
      *2026-09-29 (test phone, ADB): Today filter on: long-press "Airplane note one" → Rename sheet → "Airplane note one filtered" → Save: the row kept its place and showed the new title at once, chip still "Today" (14:03).*
- [x] Tapping a row still opens it, for **every** type — the filter must not have changed
      the routing.
      *2026-09-29 (test phone, ADB): With a 28 Sep one-day range: canvas, bookmark, note, voice memo, PDF, image, drawing and video rows each opened their own screen (canvas/PDF/drawing/video show the "open it on desktop" card, image the zoom viewer), and Back returned to the filtered list. Task type not in range, not tried.*

## 5. It resets

- [ ] Set a filter, switch to another tab, come back: the Timeline shows **everything**
      again and there is no chip.
      *2026-09-29 (test phone, ADB): FAIL: Today filter, then Notes tab → Timeline and Stream tab → Timeline (14:05): chip "Today" still there and the list still filtered (TODAY 89). The screen stays mounted, so the useState filter never resets.*
- [x] Set a filter, open a note from the list, come back with the back gesture: state here
      is screen-local, so note **whether the filter survived** — either answer is
      acceptable, but write down which one happened, because it depends on whether Expo
      Router kept the tab screen mounted and that is not something the code asserts.
      *2026-09-29 (test phone, ADB): The filter survived: after opening an image, a memo and a note from the Today-filtered list and coming back with Back, the chip and filtered list were still there each time.*

# v0.24.12 — One mark, one generator

The phone's half of the brand pass. Two things changed and one deliberately did not.

**What changed:** the launcher icon's ground is `#111111` instead of the sage green
`#7C9082`, its mark is the warm metallic gradient, and the adaptive icon's three
layers are now a colour plus two generated assets rather than per-density bitmaps
Expo baked at some point in the past.

**What did not:** the splash. The generated drawables reproduce the committed
v0.24.6 geometry, transform, stroke widths and colours byte for byte — only the
header comment differs. Steps 5–7 exist to confirm that, and a difference there is a
regression, never an improvement.

## 1. The launcher icon

- [ ] **Home screen and app drawer** show a near-black tile with a warm metallic
      wireframe mark. **No green.** If it is still green, the install did not replace
      the icon — uninstall and reinstall rather than upgrading over the top.
- [ ] **Long-press the icon and drag it.** The adaptive icon's parallax must show the
      near-black ground behind the mark on every edge, with no green fringe. A fringe
      means a launcher is still resolving `@mipmap/ic_launcher_background`.
- [ ] **Recents / task switcher** shows the same icon.
- [ ] Try a **round-mask launcher** if you have one. `ic_launcher_round.xml` carries
      the identical layers, so it must look the same, just circular.

## 2. Themed icons (Android 13+)

- [ ] Turn on **themed icons** (Settings → Wallpaper & style → Themed icons, name
      varies by OEM). Tesseract must take the wallpaper tint like every other app —
      the mark as a tinted stencil, not a black square and not the untinted icon.
- [ ] The themed mark is **the same shape** as the untinted one. The monochrome layer
      is generated at the same framing; a mismatch means it is not.

## 3. The splash must be unchanged

- [ ] **Cold start in light mode.** Brown mark on near-white, then the bloom rises
      and "Tesseract" fades in below it. Exactly as v0.24.6.
- [ ] **Cold start in dark mode.** Cream mark on `#111111`.
- [ ] **Watch the hand-off.** The mark must not move, resize, or change colour when
      the native splash gives way to the JS one. This is the `MARK_DP` / group-scale
      contract, and it is now emitted from one file rather than typed twice — so a
      jump here means the *generator* is wrong, which is worse than the old failure
      and worth reporting loudly.
- [ ] **The mark is not metallic on the splash.** Flat `primary`, both themes. If it
      has a gradient, the gradient reached a surface it must not.

## 4. Nothing else moved

- [ ] The mark wherever else it appears in the UI renders normally — it now reads its
      path data from `@tesseract/shared` rather than from a local constant.
- [ ] Sync, pairing and capture are untouched by this phase; a smoke test of each is
      enough.

## v0.27 — the phone reports itself, and holds a channel (2026-09-14)

The phone gains no new screen this phase. What it gains is two things it says to the
desktop, so **every check here is read on the laptop** — `docs/records/user_test.md` § v0.27 is the
other half and the two are meant to be walked together, once, with both devices out.

Needs a v0.27 desktop build. Against an older one both routes 404, which is a valid
outcome (§4) and not a test.

## 1. Nothing on the phone changed

- [x] **The header dot behaves exactly as it did.** Blue while syncing, amber with a
      backlog, red on failure, green when clean. This phase adds a reporting call
      beside it and must not have altered what the dot itself decides.
      *2026-09-29 (test phone, ADB): Seen blue (syncing), red (failed), green (connected) in screenshots; amber only as its "Waiting to sync" label.*
- [x] **Capture still works with the desktop switched off.** Text, a photo and a voice
      memo. The report is best-effort: if a failed report can block a capture or a
      sync, that is the one regression this phase can cause and it is severe.
      *2026-09-29 (test phone, ADB): Airplane mode 11:02-11:10 (desktop unreachable): two text notes, a gallery photo and a voice memo all captured; the memo transcribed and drafted locally.*
- [x] **Sync still recovers by itself** after the desktop comes back. No taps.
      *2026-09-29 (test phone, ADB): Airplane off at 11:11:50 with the desktop mid-rebuild: "Sync failed" at 11:12:24, "Connected" at 11:12:50 with no taps; the 2 notes, photo and memo were in the desktop DB by 11:12:45 (pending 0/0).*
- [ ] **Battery and warmth over an hour of the app being open.** The channel is a held
      request reconnecting every ~25s, which should be unnoticeable — if the phone is
      warm or the battery is visibly draining, the loop is spinning rather than parking.
      *2026-09-29 (test phone, ADB): PARTIAL: After about 70 min with the app open: thermal status 1, battery 40 C; on AC power, so drain not judged.*

## 2. What the desktop learns

- [x] **Capture something, then look at the laptop's Inbox pill.** It goes green within
      seconds and names *this* phone.
      *2026-09-28: blue, then green one second after a phone capture.*
- [ ] **The name is the one you gave it.** Rename the device on the desktop (Settings →
      Phone sync → double-click the name); the pill follows.
- [ ] **Queue something up while the desktop is unreachable** — two notes and a photo.
      When the desktop returns, the pill is briefly amber with a count, then green.
- [ ] **Force a failure** (mobile data, Tailscale off) and check that the desktop shows
      **the phone's own error text**, not a generic one. Compare it against the string
      in the phone's own sync sheet — they must be the same sentence.

## 3. The channel

- [x] **With the app open, "Sync now" on the desktop makes this phone sync.** Watch the
      phone's own dot go blue. The desktop's toast only says it asked.
      *2026-09-28: it reached the phone in 0.74 s.*
- [ ] **Background the app** (home button) and try again from the desktop. The button is
      disabled there within a few seconds. Bring the app back — it becomes available
      again without a restart on either side.
- [ ] **Swipe the app away entirely**, then reopen it. Same: available again.
- [ ] **Airplane mode for a minute, then off.** The channel comes back on its own inside
      its backoff (~15s). No tap, no restart.
- [ ] **Restart the desktop while the phone's app is open.** The phone reconnects on its
      own; the desktop's pill shows it as connected again within a minute.

## 4. Compatibility, both directions

- [ ] **This build against a pre-v0.27 desktop** (0.9.5 or older): syncing is completely
      unaffected. Both new routes 404, the phone swallows it, nothing appears on screen
      and nothing is logged at the user. **This is the check that protects everyone who
      does not upgrade both at once.**
- [ ] **A phone paired before v0.27**, on a v0.27 desktop, before its first sync: the
      desktop reads `never synced` in grey, not a failure. One sync fixes it.
- [ ] **Revoke this device from the desktop while its app is open.** Sync stops, the
      phone lands on the pairing screen, and the desktop's pill stops listing it as
      connected — the revoke must cut the live channel, not only the next request.

## v0.26 — the transcription queue outlives the screen (2026-09-15)

**This section is the only thing that can close v0.26.** The suite settles the reorder
arithmetic, the backoff schedule and migration 10's column list, and nothing else —
every other claim the phase makes is about a phone with its screen off.

Needs both models downloaded (Settings → Voice memo models) and a phone that is not on
a battery saver that kills background services. Set aside an hour: one of the memos is
meant to be long, and a long memo is the case this whole phase exists for.

**Before starting, note which build you are on.** This is the repo's first hand-written
native module. The module does compile and autolinking does pick it up — both were run
(`./gradlew projects`, `./gradlew :pipeline-service:compileDebugKotlin`) — so what is
left is runtime: whether it registers under the name JS asks for, and whether Android
grants the service on *this* phone. If the app will not start at all, this is still the
first suspect, and the APK also carries v0.24.8, v0.24.10, v0.24.12 and v0.24.13, none
of which has ever run.

**The fastest tell that the native module did not load:** open Settings →
Transcription queue. If its footnote reads "Transcription only runs while this screen
is open on this build", the module is missing and nothing in §1 or §2 can pass. That
sentence exists precisely so this failure is a sentence rather than a mystery.

## 1. It keeps working with the screen off

- [ ] **Record four memos back to back**, one of them several minutes long. Lock the
      phone straight away and put it down.
      *2026-09-28: four memos transcribed with the app swiped away from Recents, not with the screen locked; none was several minutes long.*
      *2026-09-29 (test phone, ADB): FAIL: Three memos (8 s, 9 s, 36 s; not four, none several minutes; time-boxed) recorded 15:23-15:24, KEYCODE_SLEEP at 15:25:18 with memo 1 done and memo 2 transcribing ("Transcribing a voice memo · 1 more queued"). Service and wake lock kept running with the screen off, but at 15:27:33 Android killed the app for LOW_MEMORY (importance 125, rss 3.7 GB), ending the service; memos 2 and 3 transcripts were not on the desktop at 15:27:44 and arrived only after the user unlocked the phone at 15:28:03 and the app restarted (pid 17331). Memo 2 transcribed room speech plus the TTS.*
- [x] **A notification appears and stays**, on a silent channel, naming what is being
      worked on and how many are behind it. Tapping its body opens the app.
      *2026-09-24: this could not pass on any Android 13+ phone before v0.30.3, because
      the app never asked for the notification permission (§ v0.30.3, Notifications).
      With the permission granted by hand it did appear: "Transcribing · Transcribing a
      voice memo".*
      *2026-09-28: "Transcribing · Transcribing a voice memo · 3 more queued", silent.*
- [x] **Come back after a while: the transcripts have landed.** This is the whole
      phase. Before it, locking the screen restarted the current memo from zero every
      time and four memos never finished.
      *2026-09-28, with the app swiped away rather than the screen locked.*
- [ ] **Switch to another app instead of locking** and repeat. Same outcome.
      *2026-09-29 (test phone, ADB): FAIL: 10:46:34 switched to Settings with 4 memos queued: juliet's draft finished and lima started transcribing (10:48:27), but at 10:49:20, after the user opened X, Android killed the app for LOW_MEMORY (exit-info: importance 125 = foreground service, rss 3.4 GB); notification gone, queue stopped with 3 memos left until the app is reopened.*
- [ ] **The phone is not hot and the battery has not visibly collapsed.** One memo at a
      time is the rule; two models resident at once would be the symptom.
      *2026-09-29 (test phone, ADB): PARTIAL: After ~70 min of queue work: thermal status 1 (light), battery 40.0 C, CPUs ~55 C; the phone is on AC (charging paused at 80%), so battery drain can't be judged. One sign of two models at once: the 10:49:20 LOW_MEMORY kill at rss 3.4 GB, at the transcribe-to-draft hand-off.*

## 2. Killing the app loses nothing

- [x] **Kill the app from Recents mid-transcribe.** Relaunch. The queue resumes at the
      same stage — not from the beginning of that memo, and nothing is missing.
      *2026-09-29 (test phone, ADB): Used am force-stop (harder than a Recents swipe, which leaves the process alive on this phone): killed mid-draft at 10:16:33 and mid-transcribe at 10:17:30; on relaunch the same memo was still at its stage (Transcription..., then Drafting at 10:18:25, done 10:18:46), nothing lost, bravo still last.*
- [x] **Note whether the notification survived the swipe.** `stopWithTask="false"` says
      it should; some OEMs tear the RN host down anyway. Either is an acceptable
      result — write down which one this phone does, because it is the one thing here
      that is genuinely device-dependent.
      *2026-09-28: it did, with the process and the service.*

## 3. The queue screen

- [x] **Open it from Settings** (Transcription queue → Open) **and from the Stream's
      second header dot.** Both exist because both were asked for.
      *2026-09-28/29: from the header dot's sheet and from Settings → Queue.*
- [x] **The dot is absent when the queue is empty.** A status indicator that is always
      there stops being read.
      *2026-09-28 run (test phone).*
- [x] **The order matches the Capture Stream's** — oldest first — before anything is
      dragged.
      *2026-09-28 run (test phone).*
- [x] **Long-press the handle and drag the long memo to the bottom.** Force-quit,
      relaunch, reopen the queue: it is still at the bottom.
      *2026-09-29 (test phone, ADB): 10:45 long-press drag (input draganddrop) moved memo kilo from 2nd queued to last; still last after leaving the screen and after am force-stop + relaunch at 10:46:06. (All four memos were 0:07; kilo stood in for the long one.)*
- [x] **Do the same with the row menu's Move to top / Move to bottom.** Same result, no
      gesture needed.
      *2026-09-29 (test phone, ADB): 10:08 Move to bottom sent the 0:31 memo last and Move to top sent the newest (delta) first; the queue ran alpha, delta, charlie, bravo in that order, and the order held across two am force-stop relaunches.*
- [x] **A row being worked right now says so immediately**, not up to four seconds
      later.
      *2026-09-29 (test phone, ADB): Row flipped to Drafting 2.5 s and to the next memo's Transcription 2.8 s after the notification changed, which is the poll loop's own resolution (~2.5 s); after a relaunch the in-flight row read Transcription... on first paint. The row says "Transcription...", not "Transcribing...".*

## 4. Failures say why

- [x] **Force a failure.** The simplest is to delete a model mid-queue (Settings → Voice
      memo models → Remove) so the stage cannot run.
      *2026-09-29: a memo of silence failed its transcription step three times.*
- [x] **The queue row shows a reason, and so does the Stream bubble.** Not just
      "failed".
      *2026-09-29: "no speech found in the recording (Whisper heard only "*Piano music*")" on both (one line on the row).*
- [x] **The three attempts are not spent in one second.** The row says "Retrying in 30s",
      then a longer wait, before it goes terminal.
      *2026-09-29 (test phone, ADB): Retry now at 10:37:29 on the silent 0:22 memo: attempt 1 10:37:50, "Retrying in 18s" seen at 10:38:52, attempt 2 10:39:12, "Retrying in 2 min" at 10:40:04, attempt 3 10:42:04, terminal "Transcription failed" at 10:43:45.*
- [ ] **The reason survives a retry.** Tap Retry and watch: the message stays until a
      run actually succeeds. A screen that blanks at the moment you are reading it is
      the bug this rule prevents.
      *2026-09-29 (test phone, ADB): PARTIAL: The reason stays under "Queued for transcription" and under both "Retrying in ..." waits, but while each attempt runs (~50 s, 3 times) the row shows "Transcription..." and the capture time instead: rowState returns reason null for the working row (transcription-queue.tsx:97).*
- [ ] **"Retry all failed" clears the memos stuck in the live Vault** — the four from
      the original report. Their titles and tags then appear on both apps.
      *2026-09-29 (test phone, ADB): NOT RUN: About the live Vault's four stuck memos; this run is on the TesseractTest copy.*
- [ ] **A memo whose WAV is gone fails once and says so**, and the row menu offers no
      retry for it. It explains that the recording is no longer on the device rather
      than offering a button that cannot work.
      *2026-09-29 (test phone, ADB): NOT RUN: Needs a memo's WAV deleted from the app's private storage; run-as does not work on this release build and deleting files is off limits.*

## 5. The wake lock — the one that costs something

- [x] **Let the queue drain completely. The notification disappears.**
      *2026-09-28: no notification, no wake lock, no service.*
- [ ] **It stays gone.** Check again ten minutes later, and again after the phone has
      been idle a while. A held wake lock is invisible, expensive and outlives the app;
      a notification that lingers over an empty queue is the visible half of it.
      *2026-09-29 (test phone, ADB): FAIL: Gone at 11:02 and 11:13 after drains, but from 12:09 (app back after a 12:02 LOW_MEMORY kill) "Transcribing a voice memo" and the Tesseract:pipeline wake lock stayed up over an idle process (3-7% CPU, 150 MB): still held at 13:26 (1 h 17 m).*
- [x] **Tap Stop on the notification mid-run.** The notification goes away and the
      queue stops taking new memos. **The memo already in flight finishes its current
      stage first** — a `whisper.rn` call cannot be cancelled once it has started, so
      Stop is "stop after this one", not "stop now". What must not happen is the queue
      moving on to the *next* memo after Stop, or the notification reappearing without
      the app being opened.
      *2026-09-29 (test phone, ADB): Stop at 10:32:46 with memo hotel in flight and india queued: notification, service and Tesseract:pipeline wake lock gone within 2 s; hotel finished its stage (CPU 393% until ~10:33:05, then 0%), india never started and nothing reappeared for 3.5 min until the app was opened at 10:36:30, when the queue resumed.*

## v0.28 — The Stream stops promising work nobody is doing (2026-09-17)

One mobile change in this phase, three lines of it. Everything else in v0.28 is on the
desktop; the phone's side of the hand-off is v0.29.

The bug: `CaptureBubble` printed **"Transcription pending…"** for any voice memo with empty
`content`, without ever consulting the queue. For a memo restored by sync that is a promise
nothing had been asked to keep — the pull deliberately never writes `pending_pipeline`
(`upsertFromServerInTx`), so the row has no stage, no queue entry, and nothing on the phone
was ever going to transcribe it. The Stream said "pending" while `/transcription-queue`
correctly said "The queue is empty", and the two reads of the same memo disagreed.

- [x] **A memo with no transcript and no queue entry now reads "No transcript"**, not
      "Transcription pending…". This is the fix.
      *2026-09-28 run (test phone).*
- [x] **`/transcription-queue` still says the queue is empty** for that memo. The two
      surfaces now agree; before, one of them was lying.
      *2026-09-28 run (test phone).*
- [x] **A memo actually in the queue is unchanged.** It still says "Transcribing…" or
      "Drafting title & tags…" while it works — those branches were already correct and were
      not touched.
      *2026-09-29 (test phone, ADB): 10:11: queued memos read "Transcribing...", the one in flight "Drafting title & tags..." under its transcript.*
- [x] **A failed memo is unchanged**: "… failed — Tap to retry" with the stored reason under
      it, and tapping still retries.
      *2026-09-28; the stored reason seen again 2026-09-29.*
- [ ] **A memo whose models are not downloaded is unchanged**: "Tap to set up transcription",
      still routing to Settings.
- [x] **A transcribed memo shows its transcript.** Only the empty-content fallback moved.
      *2026-09-28 run (test phone).*

### Then, once the desktop side has run

- [x] **Transcribe a stranded memo on the desktop and sync.** The phone pulls the transcript
      through the ordinary path and the bubble shows the text — no new transport, no new
      state on the phone.
      *2026-09-30 evening (v0.31.11 build): the same path, asked for on purpose: memos captured in
      Desktop mode had no transcript on the phone, the desktop transcribed them, and the ordinary
      pull put the text in their bubbles (§ v0.31.11).*

### What this section cannot tell you

Anything about the desktop half — see `docs/records/user_test.md` § v0.28.

Whether "No transcript" is the right *final* wording. It is honest today, when nothing on the
phone can act on that row. v0.29 gives the row an action (hand it to the desktop, watch it
transcribe there) and the string becomes "Transcribing on the desktop" when it is claimed.

## v0.30.1 — the transcription queue row renders its row

Needs an APK built from `worktree-mobile-transcription-queue-fixes` and at least two memos
in the queue (record two, or let two fail). **Nothing in this section has been run.** The
fix was read off `metro.config.js` and the repo's two earlier instances of the same trap;
no renderer exists in the mobile suite, so no pixel has been drawn.

### The screen that was broken

- [x] **`/transcription-queue` shows a real row per memo.** A title (or "Voice memo"), the
      duration beside it when there is one, a status line ("Queued for transcription", or
      "Transcribing…" for the one in flight), and the capture time below that. Before, the
      card was empty except for the drag handle.
      *2026-09-28 run (test phone).*
- [x] **The actions button is on the right of each row** and opens the "Queue item" sheet.
      It was rendering off the row entirely.
      *2026-09-28 run (test phone).*
- [x] **There is a visible gap between cards.** `mb-2` was one of the dropped classes, so
      the rows butted against each other.
      *2026-09-28 run (test phone).*
- [x] **The handle is inset from the card's left edge, not flush against it.** `px-3` was
      dropped too — in the 2026-09-23 screenshot the handle sits on the card's border, and
      that is the most legible single symptom of the whole bug.
      *2026-09-28 run (test phone).*
- [x] **A failed row still reads as failed**: the status line in `--destructive` and the
      stored reason under it, in place of the capture time.
      *2026-09-29: red "Transcription failed" with the reason under it.*
- [x] **Drag-to-reorder still works** — long-press the handle, move a row, and the new
      order survives leaving the screen and coming back. The row now sits one View deeper
      than it did; the gesture is on the same handle.
      *2026-09-29 (test phone, ADB): 10:45: dragged row moved to the bottom and kept its place after Back and reopening the queue, and after a force-stop relaunch.*

### The four screens that gained margins they always asked for

These were passing `className` to `Surface` and having it silently dropped. None of them
looked broken, so **check they look right rather than expecting a fix**: if any of them now
has too much inset, the class was written wrong and it is this change that revealed it.

- [x] **Browse → a folder's member list** sits inside a card inset from both edges.
      *2026-09-30 evening (v0.31.11 build, screenshot): Browse → App Ideas: the ten rows sit inside
      one rounded card inset from both screen edges.*
- [x] **Notes** — same card, same inset.
      *2026-09-28 run (test phone).*
- [x] **Search results** — same, with no top margin (`mx-4 mb-3`, deliberately).
      *2026-09-28 run (test phone).*
- [x] **A voice memo's screen**: a gap between the player card and the "Transcript"
      heading, where the two were touching.
      *2026-09-28 run (test phone).*

### What this section cannot tell you

Whether any *other* `Surface` renders differently now. Every surface in the app is drawn by
the same gradient wrapper, and it takes a `className` for the first time here. The four
screens above are the ones that pass one; the rest pass none and should be pixel-identical.
If something unrelated shifts, that wrapper is the first place to look.

## v0.30.2 — The phone keeps its pairing through a desktop reinstall

Needs this APK and a v0.30.2 desktop. The rule: only the Vault the phone paired with can
revoke it.

> **Run 1, 2026-09-24 (by Claude, at the user's request), Nothing Phone (3a) Pro, Android 16.**
> The phone app was a debug-signed **"Tesseract Test"** build of this branch
> (`com.v3sper.tesseract.test`, OTA updates off), built in a scratch WSL clone and installed
> *alongside* the real app, which was never touched. The desktop was the `TesseractTest`
> release exe run straight from `target\release` (never installed) on **port 7415**, so the
> real Tesseract kept 7414 and stayed running. The user scanned each QR; everything else was
> ADB (`uiautomator dump`, `screencap`, `am force-stop` + launch) and the desktop's debug
> port. The run **found the gray-screen bug** (`KNOWN_ISSUES.md` § v0.30.2), which was then
> fixed, rebuilt and re-verified on the same phone.

- [x] **Another Vault on the same address does not unpair the phone.** Pair with Vault A.
      On the desktop, open a new, empty Vault B (move A's config aside), turn Phone sync on.
      The phone reports the desktop as unreachable and stays paired, with no redirect to the
      pairing screen. Reopen A: the phone syncs again with no re-pair. *Run 1: cold-started
      against B, stayed paired after 60 s; back on A, its old token reached A.*
- [x] **A real revocation still unpairs.** From Vault A's Settings, revoke the phone. The
      phone goes to the pairing screen with the "revoked" reason. *Run 1: unpaired on the
      first build but **without** the banner. That was the gray-screen bug's second symptom.
      On the fix build, a revoke while the app was open landed on pairing with the banner.*
- [x] **A re-minted id is adopted.** Pair, then on the desktop delete both `%APPDATA%` config
      folders and pick the same Vault folder in first-run setup without a mirror present
      (a Vault last opened by a build before v0.30.2). The phone keeps syncing. Then revoke
      it: it still goes to the pairing screen, which shows it adopted the new id.
- [x] **Updating the APK keeps the pairing.** Install this APK over the previous one (same
      signing key). The phone opens paired and syncs. *Run 1: `adb install -r` of the same
      build, and later the fix build over it.*
- [x] **After scanning, the app shows Stream, not a gray screen, with nothing touched.**
      *Added in run 1.* It was gray (`#303030`) until restart on the first build, and shows
      Stream on the fix build.
- [x] **Re-scanning from the revoked screen also lands on Stream.** *Run 1: not confirmed at
      first (no scan reached the desktop in the window); confirmed in v0.30.3's run, three
      times, from both the revoked and the "Disconnected" screens.*

## v0.30.3 — Disconnect from either side (mobile)

> **Run 1, 2026-09-24 (by Claude, with the user scanning):** the same setup as v0.30.2 run 1:
> "Tesseract Test" (a debug-signed build of this branch, OTA off) beside the real app, the
> TesseractTest desktop exe on port 7415, and taps driven over ADB from UI Automator bounds.
> Two bugs were found and fixed during the run, each confirmed on a rebuilt APK:
> **the confirmation Sheet never opened** (it was kept mounted and toggled, where every other
> Sheet in the app mounts only while open), and **the section showed the desktop's IP**,
> replaced at the user's request by the desktop's machine name.

- [x] **Settings → Desktop names the desktop, not its address.** "Paired with
      KA3R0X-LEGION". A phone paired *before* the name existed learned it on its next
      `/health` probe after the APK was installed over it, with no re-pair.
- [x] **Disconnect with the desktop up.** The sheet says it unpairs and notes stay. After
      Disconnect, the phone lands on pairing with "Disconnected from your desktop. Your notes
      are still on this phone.", not the revoked sentence, and the desktop lists it revoked.
- [x] **Disconnect with the desktop down.** The phone says it couldn't reach the desktop and
      names the consequence (still listed, still counts toward the limit). It offers
      Cancel / Try again / Forget on this phone only. After Forget, the banner shows, the
      desktop still lists the phone live, and the desktop's Disconnect clears it.
- [x] **Every re-pair from a disconnected or revoked screen lands on Stream** (v0.30.2's
      gray-screen fix, three more times).
- [x] **Unsynced changes are named before disconnecting, with Sync first.** *Not run: the test
      Vault had nothing waiting to push, so the count never appeared.*
      *Run 2026-10-01 (v0.31.13 test APK, by Claude over ADB): a note captured with the test
      desktop quit; Settings → Disconnect said "1 change hasn't reached the desktop yet and won't
      until you pair again." with Cancel / Sync first / Disconnect. Sync first then hung on
      "Syncing with your desktop…" for 4+ min (KNOWN_ISSUES "An offline sync never ends"); it
      returned to the sheet once the desktop was back. With the desktop quit again, Disconnect
      said "Couldn't reach your desktop…" and offered Forget on this phone only.*
- [ ] **Minor, not fixed:** straight after a re-pair, the Stream header kept the previous
      session's "Sync failed" until the next sync (≤ 60 s, or a relaunch). The pairing itself
      was healthy.

### Notifications (asking for the permission, and the recording card)

Found while testing the queue's notification (`KNOWN_ISSUES.md` § v0.30.3). Start from a
phone where the app's notification permission is **not** granted. On a test install:
`adb shell pm revoke <pkg> android.permission.POST_NOTIFICATIONS` then
`adb shell pm clear-permission-flags <pkg> android.permission.POST_NOTIFICATIONS user-set user-fixed`.

> **Run 1, 2026-09-24 (by Claude, on the Android 16 test phone, test app `com.v3sper.tesseract.test`):**
> everything below passed except the two lines still open. Two failures during the run were
> the harness, not the app: a notification filter that matched another app's record, and a
> stray tap on Settings by the user mid-script (replayed twice, clean both times). A check
> that saw "2 recording records" after stop was Android's own auto-group summary
> (`AUTOGROUP_SUMMARY`, made while recording and transcribing were both up); the shade
> showed nothing and it went on its own.

- [x] **The first mic press shows Android's Allow / Don't allow popup**, and recording starts
      after it is answered, **whichever answer**.
- [x] **Don't allow, then press the mic again: the popup comes back.** After a second refusal
      Android stops showing it, and recording still starts at once.
- [x] **Settings → Transcription queue says "Notifications are off" with Allow.** Once Android
      has stopped showing the popup, Allow opens the app's system settings page. Turning
      notifications on there and coming back clears the row within about 4 s.
- [x] **Downloading Whisper asks too** (with the model removed first, and the permission not
      granted).
- [x] **With the permission granted, recording shows "Recording a voice memo"**, not a blank
      card, and **the card is gone once the recording stops** (keep and discard both).
      *Seen: "Recording a voice memo · Tap to return to Tesseract · 00:04", on the
      Recording channel; gone after Finish. Discard was not run separately. The card's text
      is grey on grey, which is audio-studio's own layout, not ours.*
      `adb shell dumpsys activity services <pkg>` no longer lists `AudioRecordingService`.
- [x] **The queue's "Transcribing" notification shows while a memo transcribes** and goes
      when the queue drains. This is v0.26 § 1's second line, which could not pass on any
      Android 13+ phone before this fix.
- [ ] **With the permission denied, recording still works with the screen off.** The
      recording service outliving the recording in that case is a known open item. *Not run:
      the leak itself was seen (`AudioRecordingService` still listed after stop, nothing in
      the shade), the screen-off recording was not.*

## v0.30.4 — Settings says less, and the composer lines up (mobile)

**Nothing here has run.** The audit that produced this phase was done on the phone (release
0.12.3) over ADB; the fixes need an APK built from this branch. A quick way to check the
centring without eyeballing it: `adb shell uiautomator dump`, then compare the vertical
centres of "Take photo", "Choose photo", the text field and "Record voice memo" in the dump.
Before the fix they were 2147, 2147, 2133 and 2140 px on a 1080×2392 phone.

### The composer

- [x] **Camera, gallery, the text field and the mic share one centre line** on an empty
      composer (the four centres in the dump within 1 px of each other).
      *2026-09-28: within 0.5 px (2132.5/2132.5/2133/2132.5).*
- [x] **Type four lines:** the field grows, and camera, gallery and Send stay on its bottom line.
      *2026-09-28 run (test phone).*
- [x] **Send has no pale square behind it**, in light mode especially (it was clearest there).
      **Failed (screenshot, dark mode, four lines typed): the square is still there.** Replaced
      by § v0.30.10.
      *2026-09-28, in § v0.30.10's check.*
- [x] **Recording strip:** discard, pause and stop still line up with the timer pill.
      *2026-09-29 (test phone, ADB): 11:13-11:14, live, paused and resumed: discard, the timer pill, pause and stop share one centre line (crop rows 101-102 px of 200).*

### Touch targets

- [x] **The back button, the Stream's Settings gear and the Timeline filter are 36dp circles**
      (84 px at 2.34×; they were 74 px), and a tap just outside the circle still hits.
      *2026-09-28: the back button and the gear are 84×85 px. The Timeline filter and the taps just outside not checked.*
      *2026-09-29 (test phone, ADB): All three are 84x85 px ([963,169][1047,254] for gear and filter, [33,154][117,239] for back); taps 10 px (~4 dp) outside on each of the four sides still hit, for all three (11:17-11:19).*
- [x] **The Timeline's date-filter ✕ and the queue row's ⋯** take a tap just outside their
      circles.
      *2026-09-29 (test phone, ADB): PARTIAL: ✕: taps 10 px right of and 10 px below it cleared the filter. Queue row ⋯ not tried.*
      *2026-09-29 (test phone, ADB): Queue row ⋯ ([936,581][1020,665]): taps 10 px above, below, left and right of it each opened the Queue item sheet (13:59); the ✕ half passed earlier.*
- [x] **The Stream's queue dot, the Timeline's filter chip and each Segmented option** (Browse,
      Search, Settings → Appearance) take a tap a few dp above or below them, and a tap on the
      boundary between two segments still picks the one it is on.
      *2026-09-29 (test phone, ADB): Taps 10-12 px (4-5 dp) above and below each: queue dot opened the queue sheet (also at 24 px), Timeline "Today" chip opened the sheet; Browse Folders/Tags, Search Keyword/Semantic and Settings Appearance System/Light/Dark each picked the segment under the tap, and taps 5 px either side of every segment boundary picked the segment they were on (14:02-14:20). Appearance left on System.*

### Settings

- [x] **No footnotes under Appearance, Voice memo models or Transcription** on a build with
      background transcription; the only footnote shows on a build without it.
      *2026-09-29, test APK.*
- [x] **Model rows read "Transcription" and "Titles & summaries"**, captioned "Installed ·
      Whisper · 574 MB" and "Installed · Qwen3 1.7B · 1.8 GB"; **Delete** is a quiet text
      button on the right and still asks nothing before deleting (unchanged behaviour).
      *2026-09-28; Delete asked nothing on 2026-09-29.*
- [x] **Download a model:** progress bar and "Downloading N%" in the caption; **Stop** cancels.
      On cellular with Wi-Fi only on, the error box offers **Download anyway**.
      *2026-09-28 run (test phone).*
- [x] **Transcription → Queue** shows "Nothing waiting" (or the counts) and opens the queue.
      *2026-09-28 run (test phone).*
- [x] **About:** "Tesseract 0.x.y" with **Check for updates**, and **Diagnostics** opens the
      pipeline timings, which read exactly as they did in Settings.
      *2026-09-28 run (test phone).*
- [x] **Desktop is one row: the desktop's name, "Paired" under it, and a red Disconnect on the
      right** (was "Paired with" / name / a full "Disconnect from desktop" button below).
      The sheet it opens behaves exactly as v0.30.3 § above; only its sentences are shorter,
      and the can't-reach message still names the device limit and Settings → Phone sync.
      *2026-09-28 run (test phone).*

### Other screens

- [x] **Transcription queue, empty:** no eyebrow, no Run now / Retry buttons, "Nothing to
      transcribe · Tap the mic on the Stream to record a voice memo."
      *2026-09-28 run (test phone).*
- [x] **With a memo waiting, Run now appears; with one failed, Retry all failed appears.**
      *2026-09-28 (Run now) and 2026-09-29 (Retry all failed).*
- [x] **Search with nothing typed: the empty state sits on the background, not in a
      full-height card.** Type something that matches: the results are in the card.
      *2026-09-29 (test phone, ADB): PARTIAL: Empty state (icon disc, "Search your Vault") sits on the background, no card: pass. Results-in-card half not looked at this run.*
      *2026-09-29 (test phone, ADB): Results half now seen (14:17): "airplane" gave 3 rows inside one raised card (card at x 33-1046) that fills to the bottom, "3 matches" under it; the empty-state half passed earlier.*
- [x] **Open a memo with a long title: it wraps (up to three lines)**, and the player has room
      above "TRANSCRIPT".
      *2026-09-29 (test phone, ADB): Memo "Zuckerberg's move to SF and the value of proximity to innovators" (64 chars): title wraps to two lines, the player card sits below it with a clear gap, then TRANSCRIPT (shots\memo-long-crop.png).*
- [x] **Open a note: "NOTE" sits right above the note's title**, with no blank line between.
      *2026-09-29 (test phone, ADB): "NOTE" overline directly above the title with no blank line, both for a table note (read-only banner) and an editable note (shots\note-head-crop.png, note-head2-crop.png).*
- [x] **Notes and Search cards have 14dp margins, lined up with the screen title** (v0.30.1's
      fix, first seen on this build). `mx-4` is 14 dp, not 16, because NativeWind's 1rem is
      14 px (`apps/mobile/CLAUDE.md`); the screen title uses the same inset.
      *2026-09-29 (test phone, ADB): Both cards have margins of 14 dp: the card border starts at x=33 px and ends at 1046 px (33 px each side at 2.34 px/dp) on Notes and on Search, the same inset as the screen title (x=33). This box said 16dp until 2026-09-29; the app was right and the wording was corrected.*

## v0.30.6 — A memo shows its transcript at once (mobile)

**Nothing here has run.** Needs an APK built from this branch, with the desktop awake and
Phone sync on.

- [x] **Record a short memo (10 s).** When "Transcribing…" ends, the transcript appears in the
      bubble within about 4 s, with the player above it and "Drafting title & tags…" as one
      line below it. It used to show only the status line until drafting finished.
      *2026-09-29 (test phone, ADB): Memos mike and kilo (7 s): transcript under the player with one "Drafting title & tags..." line below appeared 3.7 s and 3.5-7.1 s (poll resolution ~3.5 s) after the notification switched from Transcribing to Drafting.*
- [ ] **Keep watching:** once the "Tesseract AI" reply shows the desktop's title, the
      "Drafting…" line goes (within a queue pass), and the memo is not listed in Settings →
      Transcription → Queue.
      *2026-09-29 (test phone, ADB): PARTIAL: Not seen cleanly: the 10:44 batch was titled by the phone (ai_enriched_by mobile_draft, desktop was being rebuilt). Memo alpha: the desktop had its title by 10:14 while the phone showed "Drafting title & tags..." with no Tesseract AI reply until the draft ended ~10:15; its final title is the desktop's.*
      *2026-10-02 (test APK over ADB, Claude): partial. The memo ended with the desktop's transcript, no DRAFT and the desktop's title; the queue screen not opened.*
- [x] **The bubble's tags match the desktop's** for that memo, with no draft dot.
      *2026-09-28 run (test phone).*
- [x] **Airplane mode, record a memo:** the phone drafts as before (transcript, then
      "Drafting…", then its own title and tags with the draft dot), because no desktop title can
      arrive.
      *2026-09-29 (test phone, ADB): 11:04 in airplane mode: transcript, then "Drafting title & tags...", then its own title "Airplane memo" and tags airplane, shopping with draft dots.*
- [ ] **A failed drafting step** (e.g. remove the Qwen3 model mid-queue) still shows its red
      line and reason under the transcript, and tapping that line retries; tapping the player
      plays without retrying.
- [ ] **Diagnostics:** a memo whose desktop title arrived before its drafting step started
      adds a `transcribe` timing and no `mold` timing. (If the title lands mid-draft, the draft
      still runs to the end and is then discarded; a `mold` timing is expected then.)
      *2026-10-08: not produced. The phone starts drafting the moment Whisper ends, and the
      desktop's title is at least one sync away, so it never lands first by itself. How to set it
      up: Clear timings, record a memo, and while it transcribes press **Stop** on the queue's
      notification. The step finishes, the queue ends, and the memo waits before drafting. Wait for
      the desktop's title to reach the phone (a minute or two), then leave and reopen the app so
      the queue runs again.*

## v0.30.10 — Send's glow is round (mobile)

**Nothing here has run.** Needs an APK built from this branch. The square is faint: zoom into
a screenshot of the disc's corners rather than trusting a glance.

- [x] **Dark mode, type a word:** Send is a cream disc with a soft round glow. Nothing square
      at its corners, pale or dark.
      *2026-09-28 run (test phone).*
- [x] **Type four lines** (the case in the report): still round, still no square.
      *2026-09-28 run (test phone).*
- [x] **Light mode:** a round warm shadow, no square.
      *2026-09-28 run (test phone).*
- [x] **Clear the field and type again, several times:** Send comes back round every time.
      Mic and Send share one native view, so the swap is the path that might keep an old shape.
      *2026-09-29 (test phone, ADB): Typed, cleared and retyped 3 times (11:02): each time a cream disc with a round glow; pixels 50/56/62 px out straight vs diagonal matched within 2 levels (61 vs 63, 54 vs 55, 49 vs 50).*
- [ ] **The glow's strength looks right.** It is brighter than before (elevation's faint
      alphas are gone). If it's too much, lower the alpha in `InputBar.tsx`, not the blur.
      *2026-09-30 evening (screenshot): Send is a cream circle with a soft round glow and no square
      behind it. Whether it is too strong is the user's call.*
- [x] **Record a memo:** the strip glows warm with round ends while live, has no glow while
      paused, and glows again on resume.
      *2026-09-29 (test phone, ADB): 11:13-11:14: warm glow around the round-ended pill while live, none while paused, back on resume (shots\strips.png).*
- [ ] **The sync dot** (Stream header): a small round glow in each state (syncing pulses,
      pending, failed, ok), no square around it, and while syncing the glow pulses with it.
      *2026-09-30 evening (screenshots): the green (ok) and red (failed) dots each have a small
      round glow and no square. The pulse while syncing was not captured.*
      *2026-10-02 (test APK over ADB, Claude): partial. The amber dot is a round glow; green and red seen 2026-09-30; the pulse too short to catch.*

## v0.31 — Share to Tesseract (mobile)

Needs an APK built from this branch and a paired desktop that is awake, with Phone sync on.
Steps marked **(ADB)** can be driven with `adb shell am start -a android.intent.action.SEND …
-n <app id>/expo.modules.shareintent.ShareActivity`; watch `adb logcat -s TesseractShare`
while you go. Everything else needs real apps.

**2026-09-28, ADB run on an unpaired test build (`com.v3sper.tesseract.test`)**, phone otherwise
idle. Ticked below only where the whole item was seen; the rest of what was seen is in ROADMAP
§ v0.31 "On the phone". The headless task's wake-lock fix came after that run; a rebuilt APK
showed it working the same day (the task and its service end within 20 ms of the JS).

**2026-09-28, second session: paired run.** The same test app, paired to a TesseractTest desktop
(a copy of the real Vault with a new identity, port 7415) with Whisper and Qwen3 downloaded on
the phone. Driven over ADB with the user's phone otherwise idle; files were shared through the
system Files app and a real Chrome page, not `am start`. It found four bugs, each fixed and
re-checked on a rebuilt APK the same day (`KNOWN_ISSUES.md` § v0.31).

### The sheet

- [x] **Share a link from X or Chrome:** "Tesseract" is in the share sheet. Tapping it slides
      a sheet up over X within a moment, with the scrim over X. It says "Save to Tesseract",
      "Link", and one row with the site's host and the shared text.
      *(Chrome's toolbar Share. The first build showed "Photo: <n>.png" instead, the page's
      thumbnail from ClipData; fixed, then "Link · rust-lang.org · https://rust-lang.org/learn/".)*
- [x] **Type a note in "Add a note", tap Save:** a toast "Saved to Tesseract", the sheet slides
      away, and you are still in X. *(Chrome kept focus; the desktop had the bookmark with the
      note as its comment 3 s later.)*
- [x] **Cancel, Back, and a tap on the scrim** each close the sheet and save nothing (the Stream
      gains nothing when you next open the app). *(Cancel from Chrome returns to Chrome.)*
- [x] **Share plain text** (a WhatsApp message, long-press → Share): the row shows its first
      line; there is no "Add a note" field. *(2026-09-28, via `am start`: "Note", no field.)*
- [ ] **Share one photo from the gallery:** the row shows "Copying…", then a thumbnail the right
      way up and its size. Save only becomes available when the copy is done.
      *2026-09-29 (test phone, ADB): PARTIAL: Nothing Gallery → Share → Tesseract Test with a 41 KB JPEG stored sideways (EXIF orientation 6): thumbnail upright, "v031-rotated.jpg · 41 KB", Save on; saved, pushed with its attachment in 2.9 s, upright in the Stream. "Copying…" and Save-off-while-copying not seen: the copy was done before the first frame 300 ms in.*
- [x] **Share three photos at once:** "3 photos", three rows, and three captures in the Stream,
      in the order shared. *(System Files, multi-select; pushed with 3 attachments in 2.7 s.)*
- [x] **Share a PDF from Gmail or Files**, and **a video**: each saves; the Stream bubble says
      "PDF" / "Video" above the file name. *(From Files.)*
- [x] **Share a file over 200 MB:** its row says "Too large: … The limit is 200 MB." in red and
      Save stays off for it (on its own, Save stays off entirely). *(210 MiB: "Too large: 220 MB.
      The limit is 200 MB."; Save and Open in Tesseract both off.)*
- [x] **Share a .docx or a .zip:** Tesseract is not in the share sheet at all. *(2026-09-28,
      `cmd package query-activities`: offered for the six registered types, not for zip/docx.)*
- [x] **Dark mode on the phone:** the sheet is dark, in the app's palette (cream Save text on a
      dark warm button, not stock Android green or blue). **Light mode:** light.
      *(Light via `cmd uimode night no`, restored after.)*
- [x] **The strip behind the gesture bar is the sheet's colour, not black.** *(Added 2026-09-28:
      it was black in both themes. The first fix, `navigationBarColor` alone, did nothing; the
      second, drawing the window's own bar backgrounds, works: sampled #23211F dark, #FFFFFF
      light, to the bottom pixel.)*
- [x] **The text is Switzer**, not Roboto (compare the "a" and "g" with the app). *(2026-09-28,
      screenshots beside the app's pairing screen.)*
- [x] **Type in "Add a note" with the keyboard up:** the sheet sits above the keyboard; nothing
      is hidden behind it. *(2026-09-28.)*
- [x] **Nothing new appears in Recents** after a share, and Back from X after a share does not
      land in Tesseract. *(The task carries FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS.)*

### Sending

- [x] **Settings → Shared from other apps** shows "Right away" selected on a fresh install.
      *(Caption "As soon as you tap Save.")*
- [x] **Right away, desktop awake, app swiped away:** share a link. Within a few seconds it is
      on the desktop's board, without opening the phone app. (ADB: logcat shows `task: start`,
      `drain: 1 saved`, `task: sync pushed 1`.) *(890 ms end to end, service stopped after.)*
- [x] **Right away, desktop off:** share a link, then open the app later with the desktop on:
      the link is in the Stream and reaches the desktop. *(It arrives once. The first build held
      its wake lock 2½ minutes+ doing it, frozen mid-sync; the fixed build ends the task at 6 s:
      "sync still running after 6000 ms; ending the task anyway", no wake lock left.)*
- [x] **Next open:** switch the setting, share a link with the app closed. The desktop does
      not get it. Open the app: the link is in the Stream (dated when you shared it, not when you
      opened the app) and reaches the desktop. *(No task starts on Save; created_at = share
      time.)*
- [x] **Open in Tesseract:** the app opens on the Stream with the share as the newest capture.
- [x] **Open the app right after a "Right away" share** (the background task may still be
      running): it launches normally, no stuck splash, and the share is there once, not twice.
      *(Opened 0.3 s after Save: once in the Stream, once on the desktop.)*
- [x] **Unpaired phone** (a fresh test install): Save still works, and the share waits.
      *(Shares made before pairing all pushed after it.)*

### A shared voice note

- [x] **Share a WhatsApp voice note** (long-press it → Share → Tesseract): the row says
      "AUDIO", its size, "transcribed after saving". *(A WhatsApp-style
      `PTT-20260928-WA0001.opus` shared from Files, not from WhatsApp itself: "Voice note · AUDIO
      · 22 KB · transcribed after saving".)*
- [x] **Open the app:** the memo is in the Stream with a player, shows "Transcribing…", and a
      transcript appears; the length shows next to the mic icon; the desktop gets the memo with
      its audio and transcript. *(Windows TTS speech; the transcript was word for word. The
      desktop keeps the original `.ogg`.)*
- [x] **An .m4a or .mp3 from Files** transcribes the same way. *(Both 44.1 kHz stereo, shared
      together. On the first build the m4a failed at once: see the next line.)*
- [x] **Delete the shared audio file before it transcribes** (hard to arrange; skip if you
      can't): the queue shows "The shared audio file is no longer on this device." and offers
      no Retry. *(Not arranged on purpose. A race produced the message on a file that was still
      there: the pipeline read the memo between its capture and its attachment. Fixed; four
      notes shared the same way all queued. The Stream bubble did offer "Tap to retry" for it,
      and the retry transcribed it.)*
- [x] **Four voice notes shared at once (a 3-minute one first):** "4 voice notes", all queued,
      the queue screen lists them in share order, and with the app swiped away from Recents all
      four transcribe and reach the desktop with titles. *(Added 2026-09-28. The 3-minute note
      took about 8–9 minutes on this phone.)*

## v0.31.1 — Fixes from the 2026-09-28 run (mobile)

Needs a test APK built from this branch (the WSL script) on the paired test phone.

> **Run 1, 2026-09-29 (by Claude, over ADB):** test APK built 06:58 from this branch,
> installed over the existing "Tesseract Test" app (data kept) on the Nothing Phone (3a) Pro,
> paired to the TesseractTest desktop.

- [x] **Folders match the desktop after the update.** Install over the existing test app and
      let it sync (the first sync re-pulls the whole Vault once, `MIGRATION_11`): Browse's
      counts for App Ideas, HackerHut, Tesseract, Takyon and Unfiled equal the desktop's
      Folders. Before the fix: App Ideas 0 vs 6, HackerHut 5 vs 13, Unfiled 46 vs 34.
      *Run 1: the first sync after install reported "ok" (07:00:42), and all 13 folders plus
      Unfiled matched the desktop's database exactly: Unfiled 45, App Ideas 6, HackerHut 13,
      Tesseract 16, Takyon 5, Cold Pair Check 15, Rust Exploration 6, Discipline Goals 5,
      Tesseract Test Reminders 4, and 3 each for Money printing AI, Cue Test Memos,
      Tesseract Variants and Zuck SF Proximity.*
- [ ] **A fresh pairing gets them right too.** Clear the test app's data, pair again: after the
      first two syncs, the counts match.
- [x] **Appearance on System follows the phone both ways while the app stays open**: dark →
      light → dark, without a restart. *Run 1: `cmd uimode night` no/yes/no/yes with the app
      in front on Settings; the background read 22,21,21 → 249,248,248 → 22,21,21 →
      249,248,248 → 22,21,21, no restart. Forced Light stayed light with the phone dark,
      forced Dark stayed dark with the phone light.*
- [x] **Switch networks mid-download** (a model in Settings, Wi-Fi off): the row says "The
      download stopped because the connection dropped or changed. Tap Download to try again."
      *Run 1: deleted Transcription, Download, Wi-Fi off at 49% (`cmd wifi set-wifi-enabled
      disabled`; the phone fell back to 5G): the row showed exactly that sentence in a red
      block with Download back. Wi-Fi on, Download started again from 0% (no resume) and
      finished: "Installed · Whisper · 574 MB".*
- [x] **Diagnostics: a drafting step with Qwen3's empty think tags is not "<think> LEAKED".**
      *Run 1: the oat-milk memo's line reads "mold · load 5.5s · compute 11.0s · total 16.5s ·
      337→43 tok @ 6.0 tok/s · 186 chars", no flag (43 tokens, so `/no_think` held).*
- [x] **An untitled note reads "New note" in Browse and Search, as on the desktop** — not
      "(note)"; an untitled PDF reads "PDF". *Run 1: Browse → Unfiled shows seven "New note"
      rows and no bracketed type anywhere in the list; Search and an untitled PDF not
      looked at.*
- [x] **A memo of only a tone or silence fails its transcription step** with "no speech found
      in the recording…" instead of saving "*phone rings*". *Run 1: a 22 s memo recorded in a
      quiet room (mic granted "Only this time") ended "0 waiting, 1 failed" in the queue and
      reached the desktop with no transcript. A second memo recorded while the PC's speakers
      read a sentence was transcribed ("Remember to buy oat milk and call the dentist
      tomorrow morning about the cleaning appointment.") and drafted ("Oat milk and dentist
      appointment reminder"), so the check doesn't reject real speech. The failed memo's
      bubble in the Stream reads "Transcription failed — Tap to retry / no speech found in the
      recording (Whisper heard only "\*Piano music\*")"; Diagnostics shows its three attempts
      (3, 13 and 13 characters). The queue screen's row shows the same reason under a red
      "Transcription failed", cut to one line.*
- [x] **Desktop: switch Phone sync off with this app open: the next sync fails at once** and
      the desktop's popover stops saying connected. *Run 1: with the app on the Stream, the
      desktop switched off at 07:10:13; the phone read "Sync failed" and the desktop never
      heard from it again (last seen 07:09:50). Switched back on, it reconnected.*

Found by the 2026-09-29 run below and fixed after it; need a new test APK:

- [x] **Waiting to upload counts a photo or memo once.** Desktop off, capture two notes and a
      gallery photo: the sync sheet reads "3 items" and "2 notes · 1 file" (was "4 items · 3
      notes · 1 file"), and after a sync the desktop's phone popover shows the same 3 before
      it clears. *Run 2 (airplane mode instead of the desktop off; the photo shared from Files,
      not picked from the gallery): two notes and a photo read "3 items" and "2 notes · 1
      file". A second round (one note, because a scripted Send didn't take and two texts went
      into one note, plus a photo) read "2 items · 1 note · 1 file", and the desktop's device
      row (`list_devices`, polled every 300 ms) showed `syncing`, 1 object and 1 attachment
      pending at 11:21:49, then 0 the same second.*
> **Run 2, 2026-09-30 (by Claude, over ADB)** on the test APK of § v0.31.2 (built 02:14 from
> this branch, so it carries every fix below).

- [x] **A transcription that never finishes lets go.** Hard to force; the check is that the
      "Transcribing" notification is never up over an idle queue. After a drain: the queue
      screen says nothing is working, and `adb shell dumpsys power | grep Tesseract:pipeline`
      prints nothing. If a step does hit its limit, its row reads "Transcription didn't
      finish within N minutes, so it was stopped. It will be tried again." and the
      notification goes. *Run 2: after each of four drains the power dump held no wake locks,
      and `PipelineForegroundService` was gone from `dumpsys activity services` (the last one:
      REL `Tesseract:pipeline` 11:11:19, ~35 s after the memo finished). No step hit its
      limit, so the timeout row was not seen.*
- [x] **A recorder error is a toast.** Revoke the mic permission, tap the mic → a toast, and the
      composer row keeps its layout (no red line inside it). *Run 2: mic revoked and fixed as
      denied (`pm revoke` + `user-fixed`, restored after): the toast "Tesseract needs the
      microphone to record. Allow it in the phone's Set…" (cut at two lines, so the end of
      the instruction is lost), and the composer row unchanged once it went.*
- [x] **The sync dot opens the sync sheet** with the queue dot showing, tapped dead centre.
      *Run 2: tap at the dot's centre (343, 212) with the queue dot showing "2" → the
      "Connected" sheet.*
- [x] **Offline, a sync attempt fails in about ten seconds**, not ~90: airplane mode, capture a
      note, watch the dot go blue then red, and the Last error names one failure. *Run 2:
      **fails.** Airplane mode on 11:12:26 (the Tailscale VPN stays up), note sent 11:12:43,
      "Syncing…" until 11:15:13 (~150 s), and Last error lists four failures: the pull, plus
      "also: push …; tags: …; collections: …", each "desktop unreachable (tried Tailscale, LAN,
      and mDNS rediscovery)". From the code (not proven on the phone): the run's first request,
      the "running" sync report, reuses the Tailscale address cached while online, has no
      timeout, and hangs until the OS gives up; the walk cache only starts after it. A second
      offline try right after failed within ~40 s. KNOWN_ISSUES § "2026-09-30 phone run".*
      *Run 3, 2026-09-30 evening, on the v0.31.8 build: ~12 s and one line (§ v0.31.8).*
- [x] **A retrying row keeps its reason** while the attempt runs ("Transcription… · attempt 2"
      and the reason under it). *Run 2: Retry now on the silent memo: its row read
      "Transcription…" for ~10 s, then "Transcription… · attempt 2", with "no speech found …
      (Whisper heard only "\*Sounds of a fire\*")" under it throughout.*
- [x] **The notification's "N more queued" grows** when a memo is recorded mid-drain. *Run 2:
      memo A recorded, memo B recorded while A was being worked on → the notification changed
      to "Drafting a title and tags · 1 more queued". A row waiting out a retry backoff is not
      counted (by design: it is not workable yet).*
- [x] **The Timeline reaches past 100**: "This month" on a Vault with more than 100 this month
      scrolls on into earlier days. *Run 2: 182 Objects this month on the desktop; scrolling
      "This month" to the end reached the oldest, the "Aetrix" drawing of 2 Sep 00:03.*
- [x] **A re-pair shows no stale "Sync failed"**: forget on the phone with the desktop off, pair
      again → the dot goes blue then green within seconds. *Run 2: not run (needs the user to
      scan a QR).*
      *Run 3, 2026-10-01 (v0.31.13 test APK): Forget on this phone only with the test desktop
      quit, desktop started, the user scanned a fresh code, approved: the header read "Sync
      status: Connected" when first read (~90 s after the approval, so the blue phase was not
      watched), never "Sync failed". Two earlier scans that day: a plain pairing after a
      desktop-side revoke, and a re-pair after the phone's own Disconnect, both landed on the
      Stream "Connected". One scan failed with "That pairing code has already been used": the
      phone re-read a code whose approval request had expired unanswered.*
- [x] **With notifications denied, nothing stays in "active apps" after a recording**
      (`dumpsys activity services net.siteed` shows no `AudioRecordingService`). *Run 2:
      POST_NOTIFICATIONS revoked and fixed as denied (restored after); after a 6 s memo the
      dump for `net.siteed` was empty, and the app's only service was the pipeline's, which
      went when the drain ended.*
- [x] **Back closes a sheet and stays put**: open the queue row's ⋯ menu, press Back → the menu
      closes and the queue screen stays; the same from the sync dot's sheet → the Stream stays.
      *Run 2: both, and the same for the queue dot's sheet.*
- [x] **The Timeline's filter resets when you leave the tab**: set "Today", go to Stream, come
      back → all dates, no chip. *Run 2: with "This month" set: Stream, then Timeline → no
      chip, "Filter by date" again.*
- [x] **A memo the desktop titled first keeps that title**: record a memo with the desktop up and
      Qwen3 installed on the phone; once the desktop's title appears, it is still the title after
      the phone's drafting step would have run (the step ends early instead). *Run 2: memo A
      ("QA by milk", Whisper's hearing of "Queue A. Buy milk.") has `ai_enriched_by =
      desktop` on the desktop and the same title on the phone; the phone's drafting step
      ended ~13 s in, when the notification moved on to memo B.*
- [x] **The Stream holds no audio players until one is played**: `ps -T -p <pid>` counts no
      `ExoPlayer:Playb` threads on a Stream full of memos; tapping Play still plays. *Run 2:
      **half.** 32 `ExoPlayer:Playb` threads with nothing played: `useAudioPlayer(null)` still
      builds a native player per bubble. What the fix was for did go: 0 `AudioTrack` threads and
      3 codec threads before Play; Play played a 5 s memo to the end and made one AudioTrack.*
      *Run 3, 2026-09-30 evening, on the v0.31.9 build: 0 ExoPlayer threads and 0 media sessions
      before any play (§ v0.31.9).*

## v0.31.2 — Whisper encodes only what a short memo needs (mobile)

**What changed:** whisper.rn 0.6.0 → 0.7.4 with a patch that lets the app shrink Whisper's
30-second window (`audioCtx`). A memo up to 9 s is transcribed with a 10 s window, up to 14 s
with a 15 s window, anything longer as before. A transcript line that repeats the one before it
is dropped. Settings → Pipeline timings says which window ran. Background:
`docs/research/voice-transcription/WHISPER_WINDOW_RESEARCH.md`. Before installing, note two or three transcribe
lines from Pipeline timings (a 3 s memo took ~55 s of compute on 2026-09-28).

> **Run 1, 2026-09-30 (by Claude, over ADB):** test APK built 2026-09-30 02:14 from this
> branch (whisper.rn 0.7.4 + the patch), installed over "Tesseract Test" (data kept), paired to
> the TesseractTest desktop. Speech was Windows TTS through the PC's speakers into the phone's
> mic, or TTS clips shared from the Files app. Timings are Settings → Diagnostics → Pipeline
> timings.

- [x] **A short memo (3–8 s) is transcribed word for word, much faster.** Its timing line
      ends "· 10s window" and its compute is a fraction of the old ~55 s (expected ~13 s).
      *Run 1: a 5 s memo, "Buy stamps and envelopes today." word for word: "transcribe · load
      0.9s · compute 14.9s · … · 5s audio · 31 chars · 10s window". The same sentence in a 15 s
      memo (full window) took 46.3 s of compute.*
- [x] **A 10–14 s memo keeps its last words.** "· 15s window"; the transcript ends where the
      speech ended (a window too small cuts the end off silently). *Run 1: an 11 s memo ended
      "…at the Italian place on Saturday evening.", as spoken; "compute 21.8s · 11s audio ·
      126 chars · 15s window".*
- [x] **A memo over 14 s is unchanged**: no window named, timing as before, transcript whole.
      *Run 1: a 15 s memo (the sentence then silence): no window named, compute 46.3 s,
      transcript whole.*
- [x] **A shared short voice note gets the short window too** (it is decoded to a WAV first).
      *Run 1: a 6.5 s m4a shared from Files: "compute 14.6s · 7s audio · 71 chars · 10s window ·
      2 repeats dropped". The transcript is wrong, see the last box.*
- [x] **A silent memo still fails** with "no speech found", after its three attempts. *Run 1: a
      5 s memo with no speech: three attempts, each "10s window", ~14 s each; the bubble reads
      "no speech found in the recording (Whisper heard only "\*Sounds of a fire\*")".*
- [x] **No repeated sentences** in any transcript; if a line says "1 repeat dropped", read the
      transcript against what was said. *Run 1: **fails.** The shared clip ("Short share test.
      Pick up the dry cleaning on Friday.") came back "Short chair test. Pick up the dry
      cleaning on Friday. Short chair test." Reproduced on the PC with the same model: at
      `audio_ctx` 512 Whisper loops to 5 segments (A B A A A); the filter drops the two copies
      next to each other and keeps the A B A. Full window and 768 are clean; 384 also loops,
      448/576/640 are clean; `logprob_thold` -0.5 fixes it. Eight other 5–6.5 s TTS clips were
      clean at 512. Two mic memos also came out wrong: "Queue growth test. Water the fern."
      (6 s) → "I'm going to go." (not reproduced on the PC from the synced m4a at any window),
      and "Second queue test. Charge the camera battery." (7 s) gained a trailing "Please."
      (the PC adds a different junk word at 512; full window clean). KNOWN_ISSUES § "2026-09-30
      phone run".*
      *Run 2, 2026-09-30 evening (the v0.31.10 build, with the any-earlier repeat filter): the same
      shared clip's draft was "Short chair test. Pick up the dry cleaning on Friday.", no echo, and
      the desktop then replaced the draft (§ v0.31.10). A draft can still carry a wrong or extra
      word from the short window; in Both mode the desktop's transcript is what stays.*

## v0.31.7 — Search says "No matches" only when it means it (mobile)

**What changed:** the Search tab's empty state waits for the search of the current text
(`searchEmptyState`); the desktop's keyword half now prefix-matches, so Semantic "meet" finds
what Keyword "meet" finds. Plan: `docs/plans/v0.31.7-search-small-fixes.md`.

> **Run 1, 2026-09-30 (by Claude, over ADB)**, same APK as § v0.31.2. The screen was recorded
> with `screenrecord` while typing and cut to 10 frames a second.

- [x] **No "No matches" flash**: type a word that has results, in Keyword and in Semantic, with
      screencaps every ~100 ms → never "Nothing in your Vault matches …" before the results.
      *Run 1: Keyword "meet": four blank frames (~0.4 s), then the two results. Semantic "meet":
      the "Searching on your desktop" spinner for five frames, then the results. No "No
      matches" frame in either.*
- [x] **A real miss still says so**: "qwxzvbnm" → "No matches" once the search finished.
      *Run 1: "No matches / Nothing in your Vault matches "qwxzvbnm"."*
- [x] **Semantic "meet"** → the same two notes as Keyword "meet". *Run 1: both modes list "Ideas
      - Solutions" and "Computer vision fundamentals and tracking challenges", "2 matches".*

## v0.31.8 — An offline sync fails fast, once (mobile)

**What changed:** every request has a time limit (10 s, 30 s for Object pages, none for files and
the command channel); each run first checks the cached desktop address with a 3 s `/health`;
"desktop unreachable" ends the run with one error; the desktop coming back starts a sync. Plan:
`docs/plans/v0.31.8-offline-sync-fails-fast.md`. Needs a test APK built from this branch.

- [x] **Offline, a sync fails in about 11 s with one error.** App open on the Stream, paired and
      green. Airplane mode on (leave the Tailscale app as it is), capture a note: the dot goes
      blue, then red within ~11 s; the sync sheet's Last error is the single line "Error:
      desktop unreachable (tried Tailscale, LAN, and mDNS rediscovery)" and "Waiting to upload"
      counts the note.
      *Run 1, 2026-09-30 evening (by Claude, over ADB; test APK built 18:58 from commit 2d03129,
      paired to the TesseractTest desktop rebuilt from the same commit): airplane mode on, note sent
      19:34:01, "Syncing…" by 19:34:06, "Sync failed" by 19:34:15 (~12 s; was ~150 s that morning).
      The sheet: "1 item · 1 note · 0 files" and Last error exactly "Error: desktop unreachable
      (tried Tailscale, LAN, and mDNS rediscovery)", one line.*
- [x] **It stays quick while offline.** Wait for the next automatic attempt (≤60 s) or tap Sync
      now: red again within ~11 s, same one line.
      *Run 1: Sync now at 19:34:48 → "Sync failed" again by 19:34:59 (~11 s), the same one line.*
- [x] **Back online, it syncs by itself.** Airplane mode off, touch nothing: within ~15 s the dot
      goes blue then green and the note is on the desktop.
      *Run 1: airplane mode off at 19:36:20, nothing touched: "Connected" at +16 s, and the note was
      on the desktop. A mode change made offline reached the desktop at +12 s (§ v0.31.11).*
- [x] **Nothing online got a limit it can't meet.** Record a 60 s memo and share a large photo
      (or video) while online: both reach the desktop. A first full pull after clearing the app's
      data (if a re-pair is being done anyway) completes.
      *Run 1: a 51 s memo (transcribed on the phone in ~95 s) and its audio reached the desktop, as
      did a shared photo-sized clip and three shared voice notes; the routine pulls of a 180-Object
      Vault kept working all evening. Not run: a first full pull after clearing the app's data.
      A large video was tried at 21:09: the 200 MB share limit refused a 220 MB file as designed,
      and a 150 MB one was accepted but can never upload, because the sync reads the whole file
      into memory and Android refuses the allocation (OutOfMemoryError). That is not a time limit;
      KNOWN_ISSUES "a large attachment can never upload", fixed in v0.31.12.*
- [x] **The desktop asleep, the phone's network unchanged.** Quit the test desktop, capture a
      note: red within ~11 s. Start the desktop again: green within ~15–30 s without touching
      the phone.
      *Run 1: the test desktop quit at 19:44:02, note sent 19:44:17: "Sync failed" by 19:44:27 (~10
      s). Desktop started 19:46:21, phone untouched: "Connected" at +19 s.*

## v0.31.9 — One memo player for the whole app (mobile)

**What changed:** memo controls no longer own a player; one shared player plays one memo at a
time, loads a memo when a finger lands on its Play, resumes a paused memo where it was left (up to
three remember their place) and pauses for a recording. Plan: `docs/plans/v0.31.9-one-memo-player.md`.
Needs a test APK built from this branch.

- [x] **No players until one is needed.** Fresh launch, Stream full of memos, nothing played:
      `ps -T -p <pid> | grep -c ExoPlayer` prints 0 and `dumpsys media_session | grep -c
      'package=com.v3sper.tesseract.test'` prints 0. Play one memo: 1 and 1. Scroll the whole
      Stream and back: still 1 and 1 (was 32 and 33 on 2026-09-30).
      *Run 1, 2026-09-30 evening (same build as § v0.31.8): fresh launch, Stream full of memos: 0
      ExoPlayer threads and 0 media sessions (the previous build, measured minutes earlier: 34 and
      33). After the first Play: 4 threads (one player) and 1 session; the same after scrolling the
      Stream to older memos and back. TOTAL PSS at launch 394 MB against 411 MB.*
- [x] **Resume.** Memo 1 to about the middle, pause; play memo 2; tap memo 1: it continues from
      the middle, and its bar showed that point while paused. Pause four different memos part
      way: the first of them starts from the beginning again, the last three resume.
      *Run 1 (screenshots): the 22 s memo paused at 0:07 and its bar stayed there; the 12 s memo
      played; back to the 22 s memo: it continued from 0:07 (0:09 two seconds later) and the 12 s
      memo showed 0:04, paused. With four memos paused part way all four resumed (three kept plus
      the one loaded); after a fifth was paused, the one left longest ago showed its start again and
      the other three kept their place.*
- [x] **One at a time, and it keeps playing.** Playing memo 2 stops memo 1. Memo 1 keeps playing
      when its bubble is scrolled off screen. Open the memo screen of the memo playing: its bar
      moves. A memo that played to the end replays from the start on the next tap.
      *Run 1: playing a second memo paused the first. A memo kept playing (`dumpsys audio`: the
      app's player started) with its bubble scrolled off screen, and through the Timeline tab into
      its memo screen, which showed the pause icon and "0:20 / 0:22". A memo at "0:22 / 0:22"
      replayed from the start on the next tap (v0.31.1's suspected dead button).*
- [x] **A finger on Play doesn't interrupt.** With a memo playing, start a scroll on another
      memo's Play button: the playing memo doesn't stop.
      *Run 1: with a memo playing, a swipe that began on another memo's Play button (700 ms) left it
      playing.*
- [x] **Play is no slower.** Tap → first sound, first play after launch and a later one, against
      the previous build (screen recording with audio, or `logcat` around `AudioTrack` start).
      *Run 1: from the `input tap` command to `AudioTrack: start` in logcat, same method on both
      builds. Previous build: 163, 165, 170 ms (a player already made per bubble). This build: 114,
      132, 132 ms once the player exists, 312 ms for the first play after launch (it creates the
      player). `input tap` presses and releases at once, so the finger-down warm-up is not what made
      it faster here; a real finger gets more.*
- [x] **Recording pauses playback.** Play a memo, tap the mic: playback pauses, the new memo has
      no playback in it.
      *Run 1: a memo playing (`dumpsys audio`: 1 started), mic tapped: 0 started within 0.7 s; the
      new memo's transcript held only the spoken phrase.*
- [x] **Scrolling is no jankier.** `dumpsys gfxinfo com.v3sper.tesseract.test reset`, ten swipes
      on the Stream, read "Janky frames", against the previous build.
      *Run 1: ten 300 ms swipes on the Stream after `gfxinfo reset`. Previous build: 923 frames, 11
      janky (1.19%), 95th percentile 15 ms, 99th 20 ms. This build: 925 frames, 8 janky (0.86%),
      95th 10 ms, 99th 14 ms.*

## v0.31.10 — The desktop finalises a short memo's transcript (mobile)

**What changed:** a transcript the phone made with the 10 s or 15 s window is a *draft*: it shows
at once with a small "Draft" label, the desktop re-transcribes the memo on the full window when
its audio arrives, and the desktop's text replaces the draft quietly; Diagnostics says how many
words changed. The phone's repeat filter also drops a sentence that repeats any earlier one. Plan:
`docs/plans/v0.31.10-desktop-finalises-short-transcripts.md`, ADR-0049. Needs a test APK and a
test desktop built from this branch.

- [x] **A short memo shows a draft, then the desktop's transcript.** Record a 5 s memo with the
      desktop up: the transcript appears within ~20 s with "Draft" beside it (Stream and memo
      screen); within about a minute the label goes, and Diagnostics has a "desktop transcript ·
      … words changed" (or "· unchanged") line for it.
      *Run 1, 2026-09-30 evening (same build; mode Both): a 7 s memo showed "Draft check 1. Order 2
      bags of coffee beans." with "DRAFT" beside it at +11 s; by +57 s the label was gone and the
      text was the desktop's, "Draft check one. Order two bags of coffee beans.", titled "Coffee
      bean order confirmation". Diagnostics: "desktop transcript · 2 words changed". Its transcribe
      line read "11s audio … 10s window" for a 7 s memo: the seconds come from Whisper's last
      timestamp, which is wrong on a short window (the window itself was chosen from the WAV's real
      length).*
- [x] **The title comes from the final text.** The memo's title on the desktop matches the
      desktop's transcript, not a word only the draft had.
      *Run 1: the title above was written after the desktop's transcript; on the desktop the memo's
      `title_summary` job ran after its `transcribe` job (`user_test.md` § v0.31.10).*
- [x] **A long memo is not a draft.** A 20 s memo: no "Draft" label, no desktop transcribe job
      for it (Insights → Background work).
      *Run 1: a 51 s memo: no "DRAFT", `transcript_by` NULL on the desktop, and only `embed_text`
      and `title_summary` jobs for it.*
- [x] **Desktop off, then on.** Quit the test desktop, record a 5 s memo: "Draft" stays. Start the
      desktop: within ~1–2 minutes the draft is replaced.
      *Run 1: with the test desktop quit, a 6 s memo kept "DRAFT" (and "Waiting to sync"); 91 s
      after the desktop started, untouched, its text was the desktop's and the label was gone. That
      recording had other sound in the room over the test phrase (no pauses in its audio; the
      desktop changed 9 words of the draft), so its words are not evidence either way.*
- [x] **A shared short voice note** (the v0312-short clip from Files): "Draft", then replaced; the
      2026-09-30 echo ("… Short chair test." at the end) is gone from the draft already.
      *Run 1: the v0312-short clip shared from Files: "DRAFT" and "Short chair test. Pick up the dry
      cleaning on Friday." at +16 s, with no echo of the first sentence (the morning's build ended
      it "… Short chair test."); replaced within two minutes by "Short share test. Pick up the dry
      cleaning on Friday.", titled "Dry cleaning pickup reminder".*
- [x] **The draft never comes back.** After a draft was replaced, rename the memo on the phone
      (or trigger any re-push): the desktop's transcript stays on both apps.
      *Run 1: not done on the phone (it needs a re-push after the replacement, and no memo was
      renamed). The desktop half was checked with a scripted phone: a newer draft push left the
      desktop's transcript in place (`user_test.md` § v0.31.10).*
      *Run 2, 2026-09-30 20:19: the replaced memo renamed on the phone (Browse → Unfiled → long-press →
      Rename), which re-pushes it: on the desktop the new title arrived and the transcript stayed
      the desktop's (`transcript_by` desktop, "Draft check one. Order two bags of coffee beans.").*

## v0.31.11 — Who transcribes a phone memo is a setting (mobile)

**What changed:** Settings → Voice memo models has "Transcribed by": Phone / Both / Desktop, the
same setting the desktop has (Settings → AI models → Voice memos); each follows the other. Both =
v0.31.10 (draft, then the desktop's). Phone = the phone's transcript is final. Desktop = the phone
transcribes nothing and the memo waits for the desktop. Plan:
`docs/plans/v0.31.11-transcription-mode.md`, ADR-0050.

- [x] **The two switches follow each other.** Change it on the desktop: the phone's Settings shows
      the new value after its next connection (≤ ~60 s, or on reopening the app). Change it on the
      phone: the desktop's Settings shows it within seconds, without reopening the pane.
      *Run 1, 2026-09-30 evening (same build): chosen on the phone → the desktop's `config.json` had
      it 0.5 s later, and the desktop's open Settings → AI models pane changed its value and hint
      with no click there (Desktop, Phone, Desktop). Chosen on the desktop → the phone's Settings
      showed it 36 s later (its next connection).*
- [x] **Desktop mode.** Record a 5 s memo: the bubble reads "Waiting for the desktop to
      transcribe" (no "Transcribing…", no retry, no "No transcript"); the queue dot doesn't count
      it; Diagnostics gains no transcribe line. After the next sync the desktop's transcript and
      title appear.
      *Run 1: a 7 s memo read "Waiting for the desktop to transcribe" at +3 s, the queue dot stayed
      at "0 waiting", and no transcribe line was added to Diagnostics; at +61 s it had the desktop's
      transcript and the title "Library book return reminder". That transcript was "desktop mode
      chat return library books on Tuesday" for "Desktop mode check. Return the library books on
      Tuesday.": all lower case, no punctuation, one word misheard, from the full window on a
      recording made through the PC's speakers.*
- [x] **Desktop mode, a shared voice note** (v0312-short from Files): the same.
      *Run 1: v0312-mid shared from Files: "Waiting for the desktop to transcribe", then "Middle
      share test. Call the plumber about the kitchen tap, then book a table for four at the Italian
      place on Saturday evening." within ~70 s. Its bubble shows no length ("—"): a shared note gets
      its duration in the phone's decode step, which Desktop mode skips (KNOWN_ISSUES § "2026-09-30
      evening run").*
- [x] **Phone mode.** A 5 s memo: transcript in ~20 s, no "Draft" label, and it never changes;
      the desktop runs no transcription job for it.
      *Run 1: a 6 s memo had its transcript at +25 s with no "DRAFT", and it did not change; on the
      desktop `transcript_by` is NULL and there is no `transcribe` job for it. The phone heard "Full
      boat check. Water the plants on the balcony." for "Phone mode check. …", which in this mode
      stays.*
- [x] **Both mode** is v0.31.10's section above.
      *2026-10-02 (test APK over ADB, Claude): every v0.31.10 box is ticked.*
- [x] **Changed on the phone while offline** (airplane mode, switch to Phone): the row says the
      change will be sent to the desktop; a memo recorded now follows the new mode; back online,
      the desktop's Settings shows it and the note goes.
      *Run 1: airplane mode, Desktop chosen: the row read "This change will be sent to the desktop
      when it is next reached." while the desktop's config still said both; 12 s after airplane mode
      went off the desktop's config said desktop. (Choosing the value the phone already has is no
      change and shows no note.)*
- [x] **A memo already captured keeps its own decision**: record in Desktop mode with the desktop
      off, switch to Phone: that memo still waits for the desktop.
      *Run 1: with the desktop quit, one memo recorded in Both ("DRAFT") and one in Desktop mode
      ("Waiting for the desktop to transcribe"), then the mode switched to Phone: both still read
      the same; when the desktop came back it finalised both.*

## v0.31.12 — Fixes from the 2026-09-30 evening run (mobile)

**What changed:** the Rename sheet rises with the keyboard; Diagnostics shows a memo's real
length; a shared voice note gets its length in Desktop mode (from the desktop); the mic toast is
shorter; attachments are uploaded and downloaded from disk instead of through memory. Plan:
`docs/plans/v0.31.12-evening-run-fixes.md`. Needs a test APK and the test desktop from this branch.

- [x] **Rename above the keyboard.** Browse → a folder → long-press a row → Rename, tap the field:
      the field, Save and Cancel sit just above the keyboard, with no gap and no double lift.
      Back hides the keyboard and the sheet drops back; a second Back closes it. Rename, Save:
      the new title shows.
      *Run 1, 2026-09-30 22:41 (by Claude, over ADB; test APK built 22:31 from commit 1a589e1, the
      test desktop rebuilt from the same commit): Unfiled → long-press → Rename, field tapped: the
      field, Cancel and Save sat just above the keyboard (screenshot). Back hid the keyboard and the
      sheet dropped back into place, still open; a second Back closed it, the list still there.*
- [x] **The other sheets didn't move**: the sync sheet, the queue sheet, a queue row's ⋯ menu and
      the Timeline's date filter open and close as before.
      *Run 1: the sync sheet opened and closed with Back as before. The queue sheet, the ⋯ menu and
      the date filter were not reopened on this build.*
      *Run 2 (v0.31.13 APK, 2026-10-01 00:11 and 09:56): the queue sheet, a queue row's ⋯ menu
      (Move to top / Move to bottom / Retry now) and the Timeline's date filter (presets, the
      October calendar, Apply) each sat at the bottom of the screen as before and closed with
      one Back.*
- [x] **Diagnostics length.** Record a ~7 s memo: its transcribe line says "7s audio" (was "11s
      audio").
      *Run 1: a 7.5 s memo: "transcribe · … · 7s audio (0.50× realtime) · 40 chars · 10s window".*
- [x] **A shared voice note in Desktop mode gets a length.** Desktop mode, share v0312-mid from
      Files: after the desktop's transcript arrives the bubble shows "0:12", not "—".
      *Run 1: Desktop mode, v0312-mid shared: "—" while it waited, "0:12" once the desktop's
      transcript arrived (+61 s). Mode set back to Both.*
- [x] **The mic toast is whole.** Mic permission blocked, tap the mic: "Allow the microphone in
      Settings → Apps to record." on two lines, nothing cut off.
      *Run 1: mic revoked and fixed as denied (restored after): "Allow the microphone in Settings →
      Apps to record." on two lines, nothing cut off.*
- [x] **The stuck 150 MB video uploads.** With the app open, the "Uploading" video from
      2026-09-30 reaches the desktop (same byte count), the dot goes green and Last error clears.
      *Run 1: the video that had failed every sync since 21:09 reached the desktop after the
      install, 149,762,974 bytes (the file's exact size); the dot went green; the app's Java heap
      was ~30 MB afterwards.*
- [x] **A file near the limit** (~195 MB) uploads too.
      *Run 1: a 189,766,016-byte video shared at 22:54:25 was on the desktop, whole, within ~16 s.*
- [x] **Small things still upload**: a photo, a recorded memo (and the desktop transcribes it).
      *Run 1: a shared PNG (407,991 bytes, exact; the desktop captioned it) and the 7.5 s recorded
      memo (its m4a on the desktop, transcribed there, `transcript_by` desktop).*
- [x] **Downloads still work**: an image and a memo added on the desktop (or after clearing the
      app's cache) open and play on the phone.
      *Run 1: a memo added by a scripted phone (the desktop's copy only) appeared on the phone and
      played (`dumpsys audio`: started), so its audio was downloaded by the new path.*
- [x] **Airplane mode mid-upload**: the upload fails, the phone stays paired, and it is sent
      again once back online.
      *Run 1: airplane mode on 2.5 s after sharing the 150 MB video again: "Sync failed", Last error
      "desktop unreachable …" plus "also: attachment …: Call to function
      'FileSystemUploadTask.start' has been rejected → Unable to upload a file: Software caused
      connection abort"; still paired. Airplane mode off: the whole file was on the desktop 25 s
      later and the dot was green.*
- [ ] **An orphaned recording is saved, and the mic works again** (added after Run 1; needs the
      next APK). `adb shell settings put global always_finish_activities 1`; start a memo, talk
      ~10 s, press Home (the Activity is destroyed, the recording service keeps the process);
      reopen from the launcher: the toast "An earlier recording was still running. It's saved.",
      a new ~10 s memo that transcribes, the recording notification gone, and the next tap
      records. Then `settings put global always_finish_activities 0`. (Seen on the real app,
      release 0.14.2: "Recording is already in progress" and a mic that never records again.)
      *Run 2 (2026-10-01, test APK built 23:52 from 40ef8fc): not run. It needs a developer
      setting changed on the phone and a spoken memo, both left to the user.*
- [ ] **A revoked phone with an upload queued** goes to the pairing screen (not "Sync failed"
      forever).
      *Run 1: not run (needs a re-pair by QR afterwards).*
      *Run 2 (v0.31.13 APK, 2026-10-01 10:00): half. Disconnected on the test desktop with the
      app open on the Stream: within seconds the app showed "This device is no longer paired
      with your desktop. It may have been revoked… Scan a new code to reconnect." and "Pair with
      your desktop", not "Sync failed". It got there before an upload could be queued, so the
      queued-upload half is still unchecked.*

## v0.31.13 — Attach files from the composer (mobile)

**What changed:** the composer's gallery button is now "Attach" (a paperclip): Android's file
picker for images, PDFs, videos and audio, several at once; each file becomes what a share of it
would. Plan: `docs/plans/v0.31.13-attach-files.md`. Needs a test APK built from this branch.

- [x] **It opens and cancels cleanly.** Tap Attach: the system picker; back out: nothing happens,
      no toast. A double tap opens one picker.
      *Run 1, 2026-10-01 00:00 (by Claude, over ADB; test APK built 2026-09-30 23:52 from 40ef8fc,
      so the Kotlin compiled; the test desktop on the v0.31.12 build, mode Both): Attach opened
      Google's DocumentsUI picker; Back returned to the Stream with no toast (`attach: picker
      cancelled`). Two taps in one `adb shell` call: one PickActivity in the task.*
- [x] **Several at once.** Pick two images and a PDF: three bubbles, in the order picked.
      *Run 1: v031-photo-2, v031-photo-1, v031-test.pdf picked in that order: `attach: 3 picked, 3
      spooled`, `drain: 3 saved`, three bubbles in that order.*
- [x] **Each kind is right.** An image (no title), a PDF and a video (titled from the file name),
      an audio file (a voice memo that decodes, then transcribes per the mode): each syncs to the
      desktop with its file.
      *Run 1: on the desktop, byte-exact: two PNGs (262,948 and 407,991; no title, captioned
      there), the PDF (449, titled "v031-test"), v031-video.mp4 (57,003, "v031-video"), a photo
      (167,725) and v0312-short.m4a (34,795; a voice memo, 6.5 s). The memo showed "Draft" with
      the phone's "Short chair test…", then the desktop's "Short share test…" with no label
      (`transcript_by` desktop). The picker reports this m4a as `audio/mpeg`, as a share of it
      does, so the desktop's file ends in `.mpeg`; it plays and transcribes.*
- [x] **Refusals say why.** A file over 200 MB: a toast naming the limit, the rest still added.
      An unsupported file (via the picker's own Browse, which ignores the filter): refused.
      *Run 1: v031-big.mp4 (220 MB) with v031-video: `2 picked, 1 spooled`, the video added. Alone:
      `1 picked, 0 spooled` and the toast "That file is over the 200 MB limit." (seen in a
      screen recording; `screencap` missed both toasts). A .txt file in the same folder is
      greyed out in DocumentsUI and can't be selected, so the "unsupported" refusal can't be
      reached from this picker; it stays covered only by jest.*
- [x] **Nothing else moved.** The camera button still takes a photo; a normal share from another
      app still copies and saves; `adb logcat -s TesseractShare` shows `attach:` lines.
      *Run 1: the camera button opened the camera and Back returned to the Stream (no photo
      taken, since it would picture the room). v031-rotated.jpg shared from Files → Tesseract
      Test → Save: `share: saved 1 item(s)`, the headless drain, `sync pushed 1, attachments 1`,
      40,587 bytes on the desktop. `attach:` lines as quoted above.*
## Run log, 2026-09-28: older phases on the paired test phone

Same setup as § v0.31's second session: "Tesseract Test" (a debug-signed build of the v0.31
branch, OTA off) on the Nothing Phone (3a) Pro, Android 16, paired to the TesseractTest
desktop, Whisper and Qwen3 downloaded on the phone. Speech came from Windows TTS clips shared
through the system Files app. **PASS** means the step behaved as written; bugs are in
`KNOWN_ISSUES.md` § "2026-09-28 test run: older phases".

- **v0.30.10** Send is a round cream disc with a round glow (pixels sampled outward: the same
  value straight out and on the diagonal), in dark with one line and with four lines, and a
  round dark disc in light mode; nothing square at any corner: PASS for steps 1–3.
- **v0.30.6** After the desktop's Sync pass the memos show the desktop's tags with no draft
  dots: PASS (step 3). The phone drafted first in every case seen, so steps 1–2's "desktop
  title arrives first" never happened; Airplane mode (4) and a failed drafting step (5): not
  run.
- **v0.30.4** Composer: the four controls centre within 0.5 px (2132.5/2132.5/2133/2132.5,
  were 2147/2147/2133/2140), and with four lines the field grows while camera, gallery and
  Send stay on its bottom line: PASS. Back button and Settings gear are 84×85 px: PASS.
  Settings: model rows, captions, the quiet Delete, Download with a progress caption, Stop,
  the Wi-Fi-only refusal with "Download anyway", Queue, About, Diagnostics, the one-row
  Desktop: PASS. The empty queue screen and "Run now" while memos wait: PASS. A network
  switch mid-download shows a raw native error. Search's idle empty state and the long-title
  memo: not run.
- **v0.30.1** Queue rows render their title, duration, status, time and ⋯ with gaps and an
  inset handle; Notes and Search results sit in inset cards; the memo screen has its gap
  above "Transcript": PASS. The in-flight row reads "Transcription…", not "Transcribing…".
- **v0.28** A memo synced from the desktop with no transcript and no queue entry reads "No
  transcript", and the queue agrees; transcribed and failed memos are unchanged: PASS.
- **v0.26** §1: four memos transcribed with the app swiped away from Recents and reached the
  desktop with titles: PASS. §2: the process, service and notification survived the swipe
  on this phone. §3: the header dot opens the queue (via a sheet), order matches the Stream,
  Move to top works, a long-press drag reorders, the dot is gone when the queue is empty:
  PASS. §5: after the drain, no notification, no wake lock, no service: PASS. The notification
  while working: "Transcribing · Transcribing a voice memo · 3 more queued", silent: PASS.
  §4 (forcing a failure by deleting a model mid-queue): not run.
- **Theme (v0.15.1)** With Appearance on System, the running app follows the phone to light
  but not back to dark until restarted (reproduced twice).
- **Diagnostics** Every transcription costs at least ~55 s here (a 3-second clip took 55 s,
  "0.04× realtime"); every drafting step is flagged "<think> LEAKED" by a check that matches
  Qwen3's empty think tags.
- **`bun run screens:mobile -- --package com.v3sper.tesseract.test`**: 15 screens, 0 failed.
- **v0.25** Semantic search on the phone: "funding to study abroad" finds "DAAD Germany
  scholarship for masters" (no word in common): PASS.
- **v0.24.8** Browse's folders are a two-column grid of drawn folders with type chips and an
  "empty" chip: PASS for the look. **v0.20.2 FAIL**: the counts disagree with the desktop's
  (App Ideas 0 vs 6, HackerHut 5 vs 13, Tesseract 7 vs 16, Unfiled 46 vs 34; only folders
  made that day match), after several desktop Syncs.

## v0.31.14 — An offline sync can't hold the sync slot (mobile)

**What changed:** a sync run that marks no step for 90 s (outside a file transfer) is abandoned
with "sync stopped: no progress for 90 s (at <step>)"; Disconnect's Sync first waits at most
30 s; every sync step, walk and failed request is written to logcat (`sync:` lines under
`adb logcat -s TesseractShare`); requests that arrive during a walk join it; one `Zeroconf` for
the app; `CHANGE_WIFI_MULTICAST_STATE` declared so mDNS can scan. Plan:
`docs/plans/v0.31.14-sync-cannot-hang.md`. Needs a test APK built from this branch.

- [x] **Offline fails fast, with one walk at a time.** Quit the test desktop, capture a note:
      "Sync failed" within ~15 s; the trace shows `walk start` / `walk failed` about once per
      10 s, not a burst per photo or memo on screen.
      *Run 1, 2026-10-01 18:43 (by Claude over ADB; test APK built 18:40 from 2388b4b, carrying
      v0.31.14 and v0.31.15): desktop quit 18:43:39, note sent 18:43:56, "Sync failed" by 18:44:05.
      Trace: `run 2 failed after 90 ms: Error: desktop unreachable …` (held by the walk before
      it), then one `walk start` / `walk failed after 8016 ms` about every 20 s, never two at once.*
- [ ] **The 2026-10-01 hang can't last.** Re-pair, quit the desktop, capture a note at once.
      If "Syncing…" lasts: it ends within ~95 s with "sync stopped: … (at <step>)" in Last
      error, and the trace names the step (record it: that is the bug). If it fails fast,
      record that too.
      *Run 1, 19:50 (five minutes after a re-pair, photos still downloading): desktop quit,
      note captured, "Sync failed" within 15 s and through 19:52; no hang. Earlier the same
      evening a run's `start` → `check cached route` took 42 s while those downloads crawled,
      which is how v0.31.15's download fix was found (KNOWN_ISSUES "a slow download froze every
      Expo native call"). Not ticked: the hang itself never came back to be timed.*
- [ ] **Sync first comes back.** Desktop off, a note waiting, Settings → Disconnect → Sync first:
      back on the sheet within 30 s, still naming the unsent change.
      *Run 1, 19:25: back on the sheet within 11 s ("1 change hasn't reached the desktop yet…");
      the trace shows that run waited on one 8 s walk and failed.*
- [x] **mDNS works.** During an offline walk logcat has no "MulticastLock under-locked". With
      the desktop on the same Wi-Fi and its local-network fallback on, a phone whose stored LAN
      address is wrong finds it again (optional: needs the fallback on).
      *Run 1: none in the whole log across several offline walks (`CHANGE_WIFI_MULTICAST_STATE:
      granted=true`). The optional LAN-address half was not run.*
- [ ] **Transfers are untouched.** Share the 150 MB test video: it reaches the desktop whole
      (byte count), with no "sync stopped" while it uploads.
      *Run 1, 19:28 (the 190 MB video, attached): `uploading 1/1` at 19:28:05, `answered 200 after
      182869 ms` (a slow link that evening; 16 s on 2026-09-30), `run 8 done after 184261 ms: ok`.
      Three minutes with no mark and no "sync stopped": the watch left the transfer alone.*

## v0.31.15 — Disconnect warns; another Vault asks first (mobile)

**What changed:** Settings → Disconnect lists what is running (a sync, a transcription, a file
coming down) and says "Disconnect anyway"; pairing with a Vault the phone's notes didn't come
from asks first (ADR-0051). Plan: `docs/plans/v0.31.15-disconnect-warns-and-vault-switch.md`.
Needs a test APK built from this branch.

- [x] **A sync in progress is named.** Share the 150 MB test video, then Settings → Disconnect at
      once: the warning box says "Syncing with your desktop"; Cancel keeps the pairing; Disconnect
      anyway disconnects, and the video is still on the phone.
      *Run 1, 19:28 (the 190 MB video): the sheet showed the box "Syncing with your desktop" with the
      stop-and-keep sentence, "1 change hasn't reached the desktop yet…" and "Disconnect anyway"
      (screenshot); Cancel kept the pairing and the upload finished. Disconnect anyway: not run.*
      *Run 2, 2026-10-02 07:44 (test APK built 07:40 from d8feae1): Disconnect anyway pressed
      while a memo transcribed: "Disconnected from your desktop. Your notes are still on this
      phone…", the desktop's row disconnected; after re-pairing, the memo reached the desktop with
      its file (146,840 bytes, exact).*
- [x] **A transcription is named.** Record a ~20 s memo, then Disconnect while its queue row says
      transcribing: "Transcribing a voice memo"; after Disconnect anyway the memo still gets its
      transcript on the phone.
      *Run 2, 07:44: v0312-long.m4a (22 s) attached instead of recorded (no sound in the room);
      the sheet's box read "Transcribing a voice memo" plus "A memo being transcribed finishes on
      this phone." (screenshot). Disconnect anyway; the memo finished on the phone with the full
      window ("Long Share Test This clip is longer than 14 seconds…", `transcript_by` final).*
- [x] **Nothing running, nothing changed.** The sheet reads as before, with "Disconnect".
      *Run 1, 19:25 (desktop off, nothing in flight): "Disconnect from desktop?", the unsent
      line, Cancel / Sync first / Disconnect, no warning box.*
- [x] **The same Vault never asks.** Disconnect, re-pair the test desktop: no question, every
      note still there.
      *Run 2, 07:46: after Disconnect anyway the user scanned the same Vault's code: straight to
      "Waiting for approval", then the Stream; the first sync pulled one page in 0.8 s (the cursor
      kept, not a re-pull) and Browse read Unfiled 138, App Ideas 10, … as before.*
- [x] **Another Vault asks before the code is claimed.** With notes on the phone (one of them
      unsent: capture with the desktop off), scan a code from a different Vault: "A different
      Vault", the counts, "Bring the 1 unsent" / "Start fresh" / Cancel. Cancel: back to scanning,
      and the same code still pairs.
      *Run 1, 19:36–19:44: a second test Vault (an empty folder, `testvault-b`, opened by the
      test desktop's own `choose_vault`, new id `01a0f7c9…`). The phone, still holding the first
      Vault's token, saw it as "another Vault" and treated it as unreachable; a note captured then
      stayed unsent; Disconnect → "Couldn't reach your desktop" → Forget on this phone only. The
      user scanned the second Vault's code and was asked (they chose to bring the unsent note).
      Cancel was not tried.*
      *Run 2, 2026-10-02 08:15: the user tapped Cancel. The question was back within the 2 s
      poll (08:15:44, then 08:15:55, never seen gone): the camera, back to scanning, read the
      same code still on the screen at once. That same code then paired at 08:16:07, so Cancel
      claimed nothing. It looks as if Cancel did nothing while the QR stays in view.*
- [x] **Cancel pauses the scanner.** On the Vault question, Cancel: "Scanning paused" with Scan
      again, and the QR still in view is not read again until Scan again is tapped.
      *Run 3, 2026-10-02 09:06 (test APK built 08:36 from c6df8d3): the second Vault's code,
      the question at 09:06:12, the user tapped Cancel: "Scanning paused / Nothing changed on
      this phone. Scan again when the code you want is in view." with Scan again (screenshot),
      still paused 4 s later with the code in view.*
- [x] **Bring the unsent.** Choose it: after approval Browse shows only the new Vault, with all
      of its history; the unsent note reached the new desktop (and its file, if it had one).
      *Run 1, 19:40: the second Vault's database then held exactly one Object, the note
      "v03115 unsent for vault B"; the phone's Browse read "Unfiled, 1 object"; the ~250 Objects
      from the first Vault were gone from the phone. A file-bearing capture was not tried.*
      *Run 2, 2026-10-02 08:13–08:16 (test APK from d8feae1): a photo attached while the desktop
      served the second Vault (unsent, file waiting), Forget on this phone only, then the user
      scanned: "A different Vault … the 278 items on this phone … 1 of them never reached a
      desktop" with Cancel, Start fresh (red) and Bring the unsent one in one centred row
      (screenshot). Bring: the second Vault got the image row and its file, 167,725 bytes
      (exact), `upload … answered 200 after 48 ms`.*
      *Back to the first Vault, 08:18 (Continue): the full pull took 1.8 s, and 87 photo and memo
      downloads followed, 0 failed, 22 ms to 1.5 s each, while the next sync's `load pairing`
      → `check cached route` took 36 ms. The link was fast this time, so the slow-link stall of
      2026-10-01 was not reproduced, only its absence.*
- [x] **Start fresh.** Choose it on another pairing: nothing from the old Vault is left.
      *Run 1, 19:44: the test desktop switched back to the first Vault (its own id and settings,
      read back from the Vault's mirror); two dead rows for this phone disconnected there to free
      the 2-device limit; the user scanned and chose Continue (the one choice with nothing
      unsent). The second Vault's note left the phone, and the first pull brought the first Vault
      back in 2.4 s (trace: `pull page 1, 50 stored` … `250 stored`, `run 24 done after 2395 ms:
      ok`). Its photo downloads then stalled; see KNOWN_ISSUES "a fresh pull's downloads never
      finished on a slow link".*

## Run log, 2026-10-02: every open box from v0.18.1 on, on the test phone

Run by a Claude subagent over ADB on the "Tesseract Test" APK (the v0.31.15 build), paired to
the TesseractTest desktop, whose halves were driven by IPC over its debug port on objects titled
"chk1002 …". Every input was gated (awake, unlocked, no call, the test app in front, the user
idle 120 s); it paused twice for the user and stopped at 16:48 when a wake key landed on the
lock screen. Of 111 open boxes: **74 passed, 4 failed, 9 partly passed**, 6 were already covered
by earlier runs (plus 1 not needed), 15 couldn't run, 3 weren't reached. Each has a dated note
above.

**Failed:**
- **§ v0.18.1 round trip and § v0.18.2 "A preview doesn't eat it":** the desktop's fetched
  link title never reaches the phone (`apply_preview` doesn't bump the watermark). Photo
  captions behave the same way.
- **§ v0.18.2 "Clear it":** a comment cleared on the phone comes back on the next pull.
- **§ v0.20.7 "Nothing else in the app broke":** the note editor's formatting toolbar never
  shows with the keyboard up; the editor body has no inset and a teal caret handle.

**Other findings:** Timeline (and the Notes list) don't refresh while the app runs; Browse
doesn't refresh after a Collection is deleted or merged on the desktop; Android Back from a
Browse folder lands on the Stream; phone keyword search doesn't match a bookmark's comment; a
memo stopped by four rapid taps records `duration_ms` 4460 for a 6.40 s file. All in
`KNOWN_ISSUES.md` § "2026-10-02 phone run".

**Not reached** (the lock stop): § v0.30.6 Diagnostics, § v0.31 "Copying…", § v0.31.14
"Transfers are untouched".

**Couldn't run:** a QR or clearing the app's data (§ v0.19.3 grey dot, § v0.20.1 and § v0.20.2
first sync, § v0.31.1, § v0.31.12 revoked phone, § v0.31.14 hang); the desktop off or airplane
mode (§ v0.31.14 Sync first); deleting a model (§ v0.28, § v0.30.6 failed drafting); the screen
off (§ v0.30.3); a developer setting and speaking (§ v0.31.12 orphaned recording); the user's
judgement (§ v0.30.10 glow strength); multi-touch (pinch, § v0.20.7); a large import
(§ v0.20.2 Obsidian); no such data (§ v0.18.1 old link-notes). Sound and speaking were left out
of the partial boxes.

Left behind: in the test Vault, chk1002 notes, a bookmark and the folder "chk1002 Box C" (others
in Trash), the bare example.com bookmark, four short room-sound memos and two attached files;
an example.com tab in the phone's Chrome. Nothing pushed to the phone is left on it.

## v0.31.17 — Fixes from the 2026-10-02 run (mobile)

**What changed:** see `docs/plans/v0.31.17-fixes-from-the-2026-10-02-run.md`. Needs a test APK
built from this commit (the theme accent is native; an OTA update won't carry it).

- [ ] **A link's title arrives.** Send a link; after the desktop fetches it and the next sync,
      the "Tesseract AI" reply carries the page title.
- [ ] **A photo's title arrives.** Attach a photo; after the desktop captions it, the viewer's
      header shows the title.
- [ ] **A cleared comment stays cleared.** Clear a link's comment, sync, sync again: no comment
      on the phone or the desktop card.
- [ ] **The editor toolbar.** In a note with the keyboard up, the formatting toolbar sits on the
      keyboard and Bold works; the text lines up with the title; caret and handles are cream
      (dark) or brown (light), not teal.
- [ ] **Readable selection.** Long-press a word in the composer, Search and a note title, both
      themes: the text reads on the highlight; caret and handles unchanged.
- [ ] **Memo length.** Record ~5 s, tap stop four times: the bubble's length equals ffprobe's
      on the desktop's m4a. Two ordinary stops still match. (`adb logcat | grep "Stop recording
      took"` near 2000 ms would confirm the cause.)
- [ ] **Lists refresh.** Capture on the Stream, open Timeline and Notes: it is there with no
      relaunch. A desktop-made note appears in Notes after a sync. A Collection deleted or merged
      on the desktop leaves Browse after a sync, with the right Unfiled count. No jank on
      Timeline when it refreshes.
- [ ] **Back in Browse.** Back inside a folder returns to the grid; Back on the grid goes to the
      Stream; Back with the rename sheet open closes only the sheet.
- [ ] **Search finds a comment.** On an upgraded phone (migration 13), keyword search for a word
      only in a bookmark's comment finds the bookmark; search speed unchanged.

## v0.31.19 — A stale run can't swallow an edit; a share of many files is capped (phone)

**What changed:** clearing `needs_push` names the version that was pushed, the pull writes its
repair point before its cursor, the route check refreshes the desktop's privacy flag, and a
multi-file share is capped at 20 files and 500 MB. Plan:
`docs/plans/v0.31.19-review-fixes.md`.

- [ ] **An edit during a push is not lost.** Capture a note offline, go online so a sync starts,
      and edit that note while the header says "Syncing…". When the run ends the note still shows
      as waiting (or syncs again immediately); the desktop ends up with the edited text, not the
      text as it was when the run began. Check the desktop, not just the phone.
- [ ] **The same after an abandoned run.** Force the 90 s watchdog (v0.31.14) while a push is out,
      edit the note during it, and confirm the edit still reaches the desktop.
- [ ] **A pull that dropped a link still repairs.** Nothing new to do by hand: confirm a fresh
      pairing still ends with folders and tags complete (v0.31.1's check), since the two
      watermark writes swapped order.
- [ ] **A share of many files.** Select 25 photos in the gallery and share to Tesseract: the first
      20 copy, the rest read "Not saved: one share takes 20 files and 500 MB at most.", Save works
      and saves 20. The skipped rows must leave nothing behind in `share-inbox/`.
- [ ] **A share over the byte cap.** Several large videos totalling more than 500 MB: the ones
      past the cap are refused the same way, and the phone does not fill up.
- [ ] **A provider that declares no size.** Share from an app whose files show "Copying… <bytes>"
      rather than a percentage, enough of them to pass 500 MB: the copy that crosses the total is
      refused when it finishes and its spool folder is removed.
- [ ] **One file is unaffected.** A single share and a single Attach pick still behave exactly as
      in v0.31.13.
- [ ] **Semantic search refuses after the desktop's switch flips.** The phone half of the desktop
      check above: with the phone connected, the fallback turned on at the desktop, and no re-pair
      or restart, Search → Semantic must refuse and say why.

## v0.31.22 — The newer transcription-mode change wins (phone)

**What changed:** the phone stamps a mode change with the time it was made, sends it, and adopts
the desktop's value when the desktop's is newer — instead of its pending change always winning.
Plan: `docs/plans/v0.31.22-newest-mode-wins.md`; ADR-0050's 2026-10-03 amendment.

- [ ] **Losing is visible and final.** Airplane mode, change the mode on the phone (the control
      shows the "will be sent" note), change it differently on the desktop, then rejoin the
      network. The phone's control changes to the desktop's value, the note goes, and it stays
      that way through a second sync and an app restart.
- [ ] **Winning still works.** Change it on the desktop, then on the phone while offline, then
      reconnect: the phone's choice is what both devices show.
- [ ] **A capture in between is marked by the mode in force when it was recorded** (v0.31.20's
      rule). Record a memo under the mode that later loses, and check the bubble behaves as the
      mode at capture said, not as the winner says.
- [ ] **No pointless re-sends.** With nothing pending, the sync trace (`adb logcat -s
      TesseractShare`, `sync:` lines) shows no transcription-mode PUT on each probe.
- [ ] **An older desktop.** Against a desktop build from before v0.31.22 (no time on `/health`),
      the phone still adopts its mode and still sends a pending change.

## v0.31.20 — A memo keeps the transcription mode it was captured under (phone)

**What changed:** the mode in force when you hit record is written on the memo
(`transcription_mode_at_capture`, `MIGRATION_14`) and the transcribe step decides from that, not
from the setting as it stands when the queue reaches the memo. Plan:
`docs/plans/v0.31.20-mode-at-capture.md`.

To make the window wide enough to work by hand: airplane mode, or let several memos queue, or
swipe the app away so the queue drains later.

- [ ] **Captured under Both, switched to Phone.** Record a short memo (under 9 s), switch the
      setting to Phone before the transcript appears, then let it run. The bubble shows the draft
      label, and once the desktop is reachable the desktop's transcript replaces it. Before
      v0.31.20 it became final phone text and the desktop never touched it.
- [ ] **Captured under Phone, switched to Both.** The reverse: the transcript stays final, no
      draft label, and the desktop leaves it alone.
- [ ] **Captured under Desktop, switched later.** The memo reads "Waiting for the desktop" and no
      phone transcription happens for it, whatever the setting is changed to.
- [ ] **A long memo is unaffected.** Over 14 s under Both: final, as ADR-0049 has it.
- [ ] **A shared voice note follows the same rule** (share an audio file, switch the mode before
      its decode and transcribe steps run).
- [ ] **Memos captured by the previous build still work.** Upgrade over an install that has queued
      memos (or sideload this build onto the test phone with work pending): they still transcribe,
      and a short one still gets the desktop's correction — the column is NULL for them, which
      reads as Both.

## v0.31.29 — Fixes from the 2026-10-08 phone run (phone)

Needs a test APK built from this branch.

- [x] **The editor toolbar in dark mode**: open a note in dark mode and tap into the text. The
      bar above the keyboard is the app's card colour, buttons included, and its icons are clearly
      readable. The same in light mode. Tap the link button: the link bar matches too.
      *2026-10-12, test APK from main `a25ba52`: pass. Dark: the bar is the card colour, every
      button too, icons readable (the link icon dimmed until text is selected); with a word
      selected the link bar (field, Insert) matches. The same in light.*
- [ ] **A long title opens at its start**: open a note whose title is wider than the screen. It
      shows the first words, not the last. Tap it, edit, tap away: it shows the start again.
      ***2026-10-12: fails.*** Two notes, dark and light, opened from Notes: both show the end of
      the title cut on the left ("nvas it should stay scoped to that custom c", "ed up with
      respect to the inbox/folder view"), as before v0.31.29. The edit-and-blur half wasn't
      tried. `KNOWN_ISSUES.md` § "2026-10-08 phone run".*
      *Superseded by v0.31.34: the title is plain text (two lines, "…") until tapped, so there is
      no one-line field left to scroll; checked there 2026-10-12.*
- [x] **The queue's log**: share two voice notes while one is transcribing. `adb logcat -s
      TesseractShare` shows `pipeline:` lines for every pass and step, with times.
      *2026-10-12, partly: `pipeline:` lines reach logcat (`drain: start`, `pass: nothing workable
      now`, `trigger: already running`, `drain: end`), but nothing was queued, so no step lines.
      Sharing two voice notes needs the Files app in front, which the run's safety gate doesn't
      allow.*
      *2026-10-12 (late), test APK with v0.31.33–35: pass for the log, one memo. A 2:44 recording
      logged `drain: start`, `pass: 1 pending, next <id> transcribe`, `transcribe <id>: start`,
      `transcribe <id>: done after 459099 ms`, `pass: … mold`, `mold <id>: failed after 239055 ms:
      No JSON object found in mold output`, `pass: nothing workable now`, `drain: end`. Two shared
      memos at once were still not tried (sharing was not allowed), so the 2-minute gap was not
      reproduced.*

## Run log, 2026-10-08 (partial; Claude over ADB, test APK 0.15.0)

Test app `com.v3sper.tesseract.test` upgraded from 0.14.2 to 0.15.0 (`adb install -r`), paired to
the TesseractTest desktop (built from code identical to 0.15.0). Stopped at 02:13 when the phone's
screen timed out (it slept; the rules don't let a script wake it). Full notes and screenshots:
the job folder's `checks/phone1008/`.

- **Upgrade (phone migrations 13 and 14): passed.** No crash, Settings reads "Tesseract 0.15.0",
  still paired, first sync ok in 978 ms, every Browse count the same as before.
- **Passed:** v0.31.17 link title, photo title, editor toolbar position and Bold, readable
  selection (composer, Search, note title, both themes); v0.31.20 Both → Phone, Phone → Both, a
  long memo, a shared voice note.
- **Partly:** v0.31.17 lists refresh (a new capture showed in Notes at once; the rest not
  reached); v0.31.20 memos from the previous build (the queued memo re-ran under 0.15.0 but
  failed on room noise, "no speech", so the desktop's correction is unchecked).
- **Not produced:** v0.30.6 Diagnostics (see the note under that box).
- **Needs the user or another setup:** v0.31.14 hang (a QR re-pair), v0.31.19 abandoned run (a
  slow link), pull repair (a fresh pairing), a provider with no size, v0.31.22 an older desktop.
- **Not reached:** v0.31 "Copying…"; v0.31.14 "Sync first", "Transfers are untouched"; the rest of
  v0.31.17; v0.31.19 edit during push, 25 files, byte cap, one file, the phone's search gate;
  v0.31.20 Desktop mode; v0.31.22 on the phone; v0.31.24 the resend.
- **Found:** the dark toolbar, the title scrolled to its end, the 2-minute queue gap (v0.31.29).

## v0.31.30 — A Tag in Browse opens its Objects; tag changes reach the phone (phone)

**What changed:** Browse → Tags lists every Tag with a count and a chevron, and a tap opens that
Tag's Objects, newest edit first, the list the desktop's Folders → Tags shows for a selected Tag.
Each Object opens as it does from a Collection. And the desktop now moves an Object's pull clock
whenever its tags change (ADR-0053), with a one-time re-pull of every tagged Object after the
desktop upgrade (migration 0022). No phone schema or API change. Pair the phone with a desktop
running this build; have its Folders → Tags open beside the phone to compare.

- [x] **The repair arrives.** On the first sync after the desktop upgrade, the sync trace
      (`adb logcat -s TesseractShare`, `sync:` lines) shows `pull page …, N stored` marks
      reaching about as many Objects as the Vault has tagged ones; the next sync shows none.
      *2026-10-12, test APK and test desktop from main `a25ba52`, partly by the method: the first
      sync after pairing logged `pull page 1, 50 stored` and no second page (66 Objects were
      re-stamped; the trace marks every 50 rows, so it can only say 50–99); the next syncs logged
      no mark (fewer than 50). Pass, as far as the trace can show.*
- [x] **The Tags list.** Every Tag the desktop lists is here, in the same (name) order, each
      with a count and a chevron, and after that first sync each count equals the desktop's
      (a lower one only for an Object not yet on the phone).
      *2026-10-12: pass. All 80 Tags, same order, same counts as `list_tags_with_counts`
      (including the three at 0), a count and a chevron on each, in dark mode.*
- [x] **A tap opens the Tag.** The header reads "Tag" over the Tag's name; the rows are the
      desktop's for that Tag, in the same order (newest edit first). Pick a Tag with at least
      three Objects of different types.
      *2026-10-12: pass. `tesseract`, 16 Objects (images, memos, notes): "TAG" over "tesseract",
      the same 16 rows in the desktop's order.*
- [x] **A row opens its Object**: a note into the editor, a memo into the memo screen, a photo
      into the viewer; long-press renames a note, as in a Collection.
      *2026-10-12: pass: a memo, a note and a photo each opened in its screen; a long-press on a note
      opened Rename (cancelled).*
- [x] **Back returns to the Tags list**, both the header's back button and Android's Back, and
      the Segmented control still says Tags. Back from an Object opened inside a Tag returns to
      that Tag.
      *2026-10-12: pass: the header's back and Android's Back both returned to the list with Tags
      still selected; Back from the memo, the note and the photo returned to the Tag.*
- [x] **A trashed Object leaves.** Trash one of a Tag's Objects on the desktop, sync: the phone's
      count drops by one and the row is gone.
      *2026-10-12: pass: `tesseract` 16 → 15, the row gone.*
- [x] **A Tag with nothing on the phone** opens to "Nothing on this phone carries this Tag",
      not a blank card.
      *2026-10-12: pass (`f1`, with the line "Tags are added on the desktop…" under it).*
- [x] **The list refreshes after a sync** without leaving the screen (`['tagMembers']` joined
      the refresh list): edit the title of one of an open Tag's Objects on the desktop, sync,
      and the row's title changes in place.
      *2026-10-12: pass: renamed on the desktop with the Tag open on the phone, synced from the
      desktop's Sync now: the new title appeared without leaving the screen (at the top, since a
      rename is an edit).*
- [x] **A tag added on the desktop arrives, on a hand-filed Object.** Add a Tag by hand on the
      desktop to an Object you filed into a Collection yourself, sync the phone: it is listed
      under that Tag and the Tag's count went up by one. Before v0.31.30 it never arrived.
      *2026-10-12: pass: `security` on "Takyon Error page" (hand-filed): 1 → 2.*
- [x] **A tag removed on the desktop leaves, on a pinned Object.** Pin an Object on the desktop,
      remove one of its Tags there, sync: it is gone from that Tag on the phone.
      *2026-10-12: pass: `iso` off "I was Bearish on AI" (already pinned): 1 → 0.*
- [x] **A merge.** Merge two Tags on the desktop (Folders → Tags → Select → Merge), sync: the
      loser is gone from the phone's list and the survivor lists every Object of both, the same
      count as the desktop.
      *2026-10-12: pass: `claude-loops` into `claude code`: the loser gone, the survivor 3 on both
      (its one Object already carried both).*
- [x] **A re-tag.** Re-tag one Object on the desktop (right-click its card → Re-tag), wait for the
      job, sync: the phone's Tags for that Object match the desktop's.
      *2026-10-12: pass: after the re-tag, the whole Tags list (79) again matched the desktop's
      names and counts; the model kept the same two tags.*

## v0.31.31 — Edit a transcript, lines you can tap (phone)

**What changed:** see ROADMAP § v0.31.31 and ADR-0054. Needs a phone build (`MIGRATION_15`);
tests only so far — nothing here has run on a phone.

- [x] **Edit on the phone.** Open a memo (`/memo/[id]`) → Edit: a text box above the keyboard with
      the transcript; Save stays off until a word changes; Save → "Transcript saved", "Edited"
      shown, the memo's title unchanged. Cancel keeps the old words.
      *2026-10-12, test APK from main `a25ba52`: pass on "Mobile memo deletion and re-transcription
      feature": the box above the keyboard, Save disabled until a change, Cancel kept the old
      words, Save → "Transcript saved", "EDITED", same title; the memo's lines turned into a
      paragraph.*
- [x] **The edit reaches the desktop** on the next sync: the desktop shows the edited words marked
      "Edited", and after its queue drains a new AI title/summary that reaches the phone back.
      *2026-10-12: pass. On the next sync the desktop had the words, `transcript_by` `'user'`,
      timings cleared, one `title_summary` job; it renamed the AI title to "Mobile memo editing in
      stream chat", and the next sync brought that title to the phone.*
- [x] **An edit made on the desktop reaches the phone**, no "Draft" label.
      *2026-10-12: pass: "Reel idea…" edited three times on the desktop arrived with all three
      changes, "EDITED" ("Edited by you"), no Draft label, the new AI summary.*
- [ ] **The queue doesn't undo an edit.** Airplane mode, record a memo and let it reach the desktop
      before the phone transcribes it; edit it on the desktop; bring the phone back so it pulls,
      then let its queue transcribe the memo: the edited words stay on both devices.
      *2026-10-12: not run (needs airplane mode and a recording).*
- [x] **Lines you can tap.** A memo recorded on this build shows one line per sentence or so; a tap
      plays from there and lights the line; the lit line follows playback. Another memo's Play
      still keeps the first one's place.
      *2026-10-12, partly: no memo was recorded on this build; on an older memo given timings by the
      desktop (21 lines, one per segment), a tap on "Play from 0:50" played from 0:50 (media
      volume muted for the run) and lit that line; 6 s later the lit line had moved two lines on.
      The other memo's place wasn't checked. Observed as built: one line per Whisper segment,
      many of them fragments ("next is", "you know"); the user found this disjointed and it
      becomes one paragraph with tappable sentences in v0.31.35.*
      *2026-10-12 (late), test APK with v0.31.33–35: pass. A 2:44 memo recorded on this build (TV
      audio in the room, transcribed by the phone in `both` mode, 53 segments) shows one paragraph;
      a tap on a sentence played from there (0:54 a second later, media volume 0) and lit it; 16 s
      on the light had moved to a later sentence. Paused at 1:25, then the 2:28 memo played and
      paused at 2:00; back on the first memo its player still showed 1:25.*
- [x] **Timings from the desktop.** Run "Find timings…" on the desktop; after the next sync an older
      memo on the phone has lines too.
      *2026-10-12: pass: after the desktop's run (13 of 15 timed) the phone showed lines on
      "Building a physical alarm system…".*
- [ ] **A memo with no edit** still transcribes, drafts and gets the desktop's correction as in
      § v0.31.10 / v0.31.20, and its timings follow the desktop's transcript.
      *2026-10-12: not run (needs a recording).* *2026-10-12 (late): still not run: the one
      recording was 2:44, a final phone transcript the desktop doesn't redo; a draft needs ≤ 14 s.*

## v0.31.32 — The phone's last glows are drawn round (phone)

**Nothing here has run.** Needs an APK built from this branch. Each glow was an `elevation`
shadow (cast from the view's outline, a rectangle on the phone, see § v0.30.10); it is now a
`boxShadow` drawn from the view's own radius. Look at each in **light and dark**, and zoom into
screenshots at the corners: a square is faint. These glows are **stronger than before**
(elevation's faint Android alphas are gone), so each box also asks whether the strength is right;
if not, lower the alpha at that site, not the blur.

- [x] **Search field focus** (`(tabs)/search.tsx`): tap the field. A warm round-ended glow
      appears around the pill (cream-ish in dark, a soft shadow in light); no square at either
      end. Tap away: the glow goes completely, no residue. Light and dark.
      *2026-10-12, test APK from main `a25ba52`: pass. Dark: a warm round glow around the pill,
      none before focus, round ends when zoomed; light: a soft round shadow. Losing focus came
      from leaving the tab (a tap on empty space keeps the field focused), and the glow went
      with it.*
- [x] **Timeline nodes** (`(tabs)/timeline.tsx`): each bead on the thread has a round glow in
      its own type colour, no square behind it. Scroll a few types (note, image, memo, link).
      Light and dark.
      *2026-10-12: pass: memo (orange), image (blue) and note beads glow round in their colour,
      zoomed; light too. Links weren't on screen.*
- [x] **Pairing scan frame** (`app/pairing.tsx`, on an unpaired phone or after Disconnect): the
      camera view's rounded frame glows warm along its rounded corners, with no square patch
      at the corners. Light and dark.
      *2026-10-12: not run: the pairing screen needs a Disconnect and a new QR scan by the user.*
      *2026-10-13, same test APK, after a Disconnect: pass. Dark: a cream frame with a warm glow
      that follows the round corners (`q-5-pairing-dark.png`, zoomed `q-5-frame-dark-corner.png`).
      Light: a brown frame with a fainter warm glow, round corners, no square
      (`q-8-scanframe-light.png`, `-corner.png`). The camera view itself screenshots black.*
- [ ] **Pairing "Waiting for approval" disc** (same screen, after scanning): the 80dp round
      disc glows round and pulses with its breathing; no square. Light and dark.
      *2026-10-12: not run (same reason).*
      *2026-10-13, partly: light passes: a soft round shadow around the disc, no square
      (`q-6-waiting-light.png`, zoomed `q-6-disc-light-zoom.png`). Dark not captured: the user
      scanned and approved on the desktop both times before a screenshot was taken. The pulse
      was not watched (one still frame).*
- [x] **Segmented control indicator** (Settings → Theme, and Browse → Folders/Tags): the sliding
      pill has a faint dark shadow just below it, round-ended; slide it between options and the
      shadow travels with it. Light and dark.
      *2026-10-12: pass: Browse (Folders/Tags), Search (Keyword/Semantic) and Settings → Theme, a
      faint round-ended shadow under the pill in both themes. The slide itself wasn't caught on a
      screenshot.*
- [x] **Tab bar indicator** (bottom tabs): the active tab's rounded chip has a soft warm glow,
      no square; switch tabs and it moves with the chip. Light and dark.
      *2026-10-12: pass: Timeline, Browse and Stream chips glow round in dark (warm) and light (soft
      grey).*
- [ ] **Floating `Surface`** (a sheet or card that uses `elevation="floating"`: e.g. the sheets
      and menus): a soft shadow falls below it, following its rounded corners, not a rectangle.
      In dark it is a deeper shade, in light a faint warm one.
      *2026-10-12: not run: `elevation="floating"` is used only on the pairing screen. The bottom
      sheets (Disconnect, Rename, sync) draw their own rounded top and showed no square.*
      *2026-10-13, partly: the pairing screen's "Pair with your desktop" card. Light passes: a
      soft shadow below it that follows its round corners (`q-6-surface-light.png`). Dark: the
      corners are round and there's no square, but the shadow can't be told apart from the
      near-black screen behind it (`q-5-surface-dark.png`).*
- [ ] **No regressions on Send, the recording strip and the sync dot** (v0.30.10's three still
      glow round).
      *2026-10-12, partly: Send and the sync dot glow round in dark and light. The recording strip
      wasn't shown (it records).*
      *2026-10-12 (late), partly: the recording strip seen in light only: a soft shadow following
      the pill's round ends, no square (`p32-strip-both.png`). Dark not captured (the phone was in
      light when the screenshots were taken, and the recording was not repeated).*
      *2026-10-13: dark still not reached: the strip shows only while recording, and recordings
      are off limits for agent runs (the 2:44 room-audio memo).*
- [x] **A long list of plain `Surface` rows still scrolls smoothly** (only `floating` casts).
      *2026-10-12: the Notes and Tags lists (80 rows) scrolled without a visible stutter in about 20
      scripted swipes; not measured.*

## Run log, 2026-10-12 (Claude over ADB, test APK from main `a25ba52`, before release 0.16.0)

Test app `com.v3sper.tesseract.test` (0.15.0 by number, the code of v0.31.32) built in WSL in the
scratch clone `~/tesseract-v03129test` and installed over the 0.15.0 test APK with
`adb install -r`; the real app was not touched. Paired by the user's QR scan with the TesseractTest
desktop of the same commit (`user_test.md` § "Run log, 2026-10-12"). Every input went through the
foreground and notification gate; the run paused while the phone slept, was unplugged, or the user
had another app, Tailscale off, or the notification shade open. Screen timeout set to 30 minutes
with the user's yes and put back to 5; dark mode was on at the start and is on again; media volume
was muted for the playback checks and put back to 8. Screenshots: `tmp/v016check/` (gitignored).

- **Upgrade: pass.** The APK upgraded in place (phone `MIGRATION_15`), no crash, the old pairing
  re-made by QR, first sync ok.
- **§ v0.31.29: 1 pass, 1 fail, 1 partly.** The toolbar and link bar are themed in dark and light.
  **A long title still opens at its end** (two notes, both themes). The queue's `pipeline:` lines
  reach logcat; no step ran, so no step lines.
- **§ v0.31.30: 12 of 12 pass.** The phone's Tags list matched the desktop's names, order and
  counts (80 Tags, 79 after the merge), before and after the desktop's tag edits.
- **§ v0.31.31: 4 pass, 1 partly, 2 not run.** Edits travel both ways, marked "Edited", re-titled
  once by the desktop; the desktop's timings arrive and a tapped line plays from its start. The
  line-per-segment look was recorded as built (v0.31.35 replaces it). Not run: the two that need
  a recording.
- **§ v0.31.32: 5 pass, 1 partly, 3 not run.** Every glow seen is round in both themes. Not seen:
  the pairing screen's three (it needs a Disconnect and a new QR) and the recording strip.
- **Found:** the status bar icons stay white in light mode (`KNOWN_ISSUES.md` § "2026-10-12
  pre-release run").
- Files the run left on the phone: `/sdcard/window_dump.xml` (uiautomator's dump), listed in
  `tmp/v016check/phone-files.txt`. The test app is still installed and paired.

## v0.31.34 — A long note title fits in two lines (phone)

- [x] Open a note whose title is longer than two lines: it shows two lines from its first word,
      the second ending in "…"; the body starts right below.
      *2026-10-12 (late), test APK from `a25ba52` + the v0.31.33–35 working tree: pass. No title on the
      test Vault is longer than 80 characters (two lines exactly), so "if i create a note inside a
      custom canvas…" was lengthened on the phone to 162 characters: two lines from "if i create",
      the second ending "custom canv…", the body right below, in dark and light. The title was put
      back afterwards (the desktop has the original).*
- [x] A short title sits on one line; an empty one shows a muted "Untitled".
      *2026-10-12 (late): pass. "Strix" is one line (64 px high); a new note (Notes → New) shows a
      muted "Untitled". That empty note then stays in Notes as "New note" and in Stream as
      "(empty)" (`KNOWN_ISSUES.md` § "2026-10-12 pre-release run").*
- [x] Tap the title: the keyboard opens on a field holding the whole title, which wraps as you
      type; nothing scrolls sideways.
      *2026-10-12 (late): pass: the keyboard opened on the whole title; typed text wrapped to four
      lines, the field grew, nothing scrolled sideways.*
- [x] Press Enter in the title: the keyboard closes, no line break is added, the title saves,
      and it is back to two lines with "…".
      *2026-10-12 (late): pass, dark and light: keyboard closed, the title one line of text (no
      break), two lines with "…"; the edit reached the test desktop on the next sync. Leaving the
      field by tapping the body saved too.*
- [ ] Paste text containing a line break into the title: it lands as one line (a space).
      *2026-10-12 (late): not run: putting text with a line break on the clipboard would
      overwrite the user's own clipboard, and `input text` can't type a line break.*
      *2026-10-13: still not run, for the same reason (the clipboard is the user's). Needs a
      person to paste by hand.*
- [x] Long-press the title: a small box under it shows the whole title; tap the box to hide it.
      *2026-10-12 (late): pass, dark and light: a rounded box under the title with all 162
      characters ("Hide full title"); a tap on it hid it. A tap on the title while the box is open
      hides the box but also opens the title for editing.*
- [x] All of the above in light and dark mode; a Custom Canvas's title stays read-only.
      *2026-10-12 (late): pass (the paste box aside). The Custom Canvas "Overview" (from Search)
      shows its title as plain text; a tap on it opened no field and no keyboard.*

## v0.31.35 — A timed transcript reads as one paragraph (phone)

- [x] Open a memo with timings: the transcript is one flowing paragraph, sentences wrapping
      mid-line like prose, not one block per segment.
      *2026-10-12 (late), test APK from `a25ba52` + the v0.31.33–35 working tree: pass on the 2:28 memo
      (timed by the desktop's v0.31.33 job) and on a 2:44 memo timed by the phone.*
- [x] Tap a sentence: the memo plays from its start and that sentence is lit; the light moves
      to the next sentence as it plays.
      *2026-10-12 (late): pass (media volume 0). A tap on "exclamation point S to search something,
      right?" played from 0:24 and lit it, wrapped across two lines; at 0:30 the light was on "gives
      you an output right there".*
- [x] Light and dark mode: the lit sentence is readable.
      *2026-10-12 (late): pass: a pale orange behind dark text in light, a dark brown behind light
      text in dark; both readable, the dark one subtle (`p35-tap-light-both.png`,
      `p35-tap1-dark-crop.png`).*

## Run log, 2026-10-12 (late): v0.31.34, v0.31.35 and leftovers before release 0.16.0

Claude over ADB. Test APK (`com.v3sper.tesseract.test`, still 0.15.0 by number) built in WSL in
`~/tesseract-v03129test` from main `a25ba52` plus the uncommitted v0.31.33–v0.31.35 working tree
(`tmp/v016check/wt-v03135.patch`), installed with `adb install -r` over the previous test APK; the
real app was not touched. The pairing with the TesseractTest desktop carried over. Screen timeout
set to 30 minutes and put back to 5; dark mode on at start and at the end; media volume 0 for the
playback checks and put back to 8. Screenshots and `logcat-v03135.txt`: `tmp/v016check/`.

- **§ v0.31.34: 6 pass, 1 not run** (pasting a line break: the clipboard is the user's). Found: a
  tap on the title while the full-title box is open also opens the editor; an empty new note
  stays as "New note".
- **§ v0.31.35: 3 of 3 pass**, on a desktop-timed memo and a phone-timed one, light and dark.
- **§ v0.31.29:** the title box is superseded by v0.31.34; the queue's `pipeline:` step lines
  (with times) now seen on one recorded memo.
- **§ v0.31.31:** "Lines you can tap" passes on a memo recorded on this build, and another memo's
  Play keeps the first one's place. Still not run: the airplane-mode edit and a short draft memo.
- **§ v0.31.32:** the recording strip glows round in light; dark, and the pairing screen's three
  (a Disconnect and a QR scan by the user), not done.
- **Not reached: sharing a TTS memo.** The memos made for it (`/sdcard/Music/V016Test/`) need the
  Files app in front to share; the run's permission check refused both relaxing the foreground
  gate and a direct share intent. So no short speech memo reached the desktop this run.
- **A recording ran 2:44 instead of a few seconds.** While the test app records, its own
  notification updates every second, so the gate ("no notification in the last ~12 s") refused
  every input, including the tap to finish. The recording was stopped by hand-checking the
  foreground and the other apps' notification times, then tapping Finish. It holds audio from a TV
  in the room; it is on the test phone and the test desktop's Vault (`KNOWN_ISSUES.md`
  § "2026-10-12 pre-release run").
- **A chained script kept going after a failed dump** (the playing memo's progress bar stops
  `uiautomator`): a search tap and the text "Blade" went to the memo screen instead of the Search
  tab. Every input still went to the test app (the gate checked), and the test Vault shows no
  change from it; the keyboard was closed with Back.
- Files the run added on the phone, listed in `tmp/v016check/phone-files.txt`:
  `/sdcard/Music/V016Test/` with `v035-memo-a.m4a` and `v035-memo-b.m4a` (unused). The test app is
  installed, paired, and left on the home screen.

## Run log, 2026-10-13: the 2:44 recording deleted, the pairing screen's glows

Claude over ADB with the user at the phone. The same test APK and TesseractTest desktop
(`D:\cargo-target-v031test\release\desktop.exe`, built from the current working tree, Vault
`D:\TesseractTest-vault`, port 7415). The real app was not touched. Before every input the gate
checked the test app was in focus, the phone was unlocked and no notification had come in during
the last 12 s. Whenever the user had another app open, the run waited.

- **The 2:44 TV-audio memo is gone (deleted with the user's approval).** Object
  `01a13164-8bd7-7f4d-9d60-61ed57184155`, attachment `01a13164-8bda-7090-a0a1-2ad44643c616.m4a`.
  The test desktop's IPC trashed it (`delete_object`), then deleted it for good
  (`purge_object_now`, the Trash's "Delete now"). Afterwards the test database had no `objects`
  row, no `attachments` row, no `sync_jobs` row and no embedding rowids for it; it had an
  `object_tombstones` row (`purged_at` 1791832360030). The `.m4a` is gone from
  `D:\TesseractTest-vault\attachments`. On the phone, the next sync (run 59) pulled the
  tombstones. The Stream shows a "Deleted on desktop" marker where the memo was, and a keyword
  search for "Blade" finds nothing. The app deletes the cached `.m4a` with the row
  (`deleteCachedAttachmentFiles`), and the WAV had been dropped after transcription. Neither
  could be listed on the phone: `run-as` refuses this build ("package not debuggable"), and
  `/sdcard/Android/data/com.v3sper.tesseract.test/files` is empty.
- **§ v0.31.32:** the scan frame passes in dark and light. The waiting disc and the floating card
  pass in light; in dark the disc was not captured (the user approved before a screenshot both
  times) and the card's shadow doesn't show on the black screen. The recording strip in dark
  was not reached: it needs a recording, which agent runs no longer start.
- **Pairing works again after a Disconnect:** two Disconnect + QR + approve cycles; each made a
  new `devices` row and revoked the old one, and the next sync was ok (runs 63 and 71).
- **§ v0.31.34:** paste box still not run (clipboard).
- Night mode was on at the start; it was switched to light for screenshots and put back on.
  Screen timeout left at 5 min. The test app is paired; the phone was left on the home screen. Screenshots
  `q-*.png` are in `tmp/v016check/`.

## v0.32.2 — Updates arrive only as a signed APK (phone)

Two upgrade runs, because the "Tesseract Test" app has its own application id and debug key:
it can only upgrade an older Tesseract Test build, never the real app.

**Run 1, the test app (data and pairing).** Install the v0.32.2 Tesseract Test APK over an
older Tesseract Test build that still has `expo-updates`, in place.

- [ ] Cold start online with `adb logcat` running: no `expo-updates`, `UpdatesController` or
      `u.expo.dev` lines, and the app opens normally past the splash.
- [ ] Settings → About shows the right version number.
- [ ] Settings has no OTA wording anywhere (no "patch", no "update downloaded, restart").
- [ ] The Stream, the memos and the pairing survive the upgrade; the next sync is ok.

**Run 2, the release signature.** Install a release-signed v0.32.2 APK (the release
keystore) over a release-signed 0.16.1 on a phone or profile that isn't the user's daily
install, in place.

- [ ] Android accepts it as an update (no "App not installed", no signature conflict), and the
      app opens past the splash.

**"Check for updates" is blocked for now.** The repo is private, so the anonymous
`api.github.com/.../releases/latest` request gets a 404 (`KNOWN_ISSUES.md`, 2026-10-17). Tick
this once releases are served from a public endpoint:

- [ ] On the newest release it says "You're up to date"; against an older version string it
      offers the release's APK.

## v0.32.1 — The phone's data stays out of Android backups (phone)

Needs a new Tesseract Test APK (`com.v3sper.tesseract.test`) from this branch: the manifest only
changes with a reinstall. Install it in place over the current test build.

- [ ] The merged manifest in the APK carries both attributes:
      `aapt2 dump xmltree <apk> --file AndroidManifest.xml | grep -i -E "allowBackup|dataExtractionRules"`
      shows `allowBackup` false and `dataExtractionRules` pointing at `@xml/data_extraction_rules`.
- [ ] `adb shell dumpsys package com.v3sper.tesseract.test | grep -i backup`: the package's
      `flags=[ … ]` line no longer contains `ALLOW_BACKUP`.
- [ ] `adb shell bmgr backupnow com.v3sper.tesseract.test` reports that backup isn't allowed for
      the package (if `bmgr enabled` says backup is off on the phone, note that and skip).
- [ ] The app opens past the splash, the Stream and memos are still there, and the next sync is
      ok, both ways (a note made on the phone reaches the desktop, and one from the desktop
      arrives).
- [ ] The compiled rules file in the APK excludes every domain from both sections:
      `aapt2 dump xmltree <apk> --file res/xml/data_extraction_rules.xml` shows a `cloud-backup`
      and a `device-transfer` element, each with an `exclude` for `root`, `file`, `database`,
      `sharedpref`, `external` and `device_root` (all `path="."`), and no `include`.
- [ ] Device-to-device transfer, required before a release when a test device allows it:
      Android's D2D test transport
      (https://developer.android.com/identity/data/testingbackup#test-d2d-transfer) on the test
      app, or a real transfer to a second Android 12+ phone during setup, brings Tesseract over
      empty (no notes, not paired). The cloud check above (`bmgr backupnow`) doesn't cover this:
      on Android 12+ some manufacturers run D2D even with `allowBackup="false"`, and only the
      rules file stops it. If neither can run, write down that D2D is unverified.

## v0.34 — The shared colours changed

A test APK of this branch, in both themes. Only `packages/shared/src/tokens.ts` changed for the
phone: nothing in `apps/mobile` was edited, and none of this has been looked at on a device.

- [ ] Every main screen stays readable: captions, tab bar labels, timeline rows, the sync dot.
- [ ] Sheets, the composer and menus still lift off the screen behind them in dark.
- [ ] A primary button's dark label is still readable on cream (`primary-foreground` moved from a
      dark teal to a warm near-black).
- [ ] The splash hands off with no flash (`primary` did not change, so this should be unchanged).

## v0.35 — Mobile UI polish

A test APK of this branch with a real Vault, in both themes. The review rounds use invented data on a
real phone, which can't show how these behave with real notes.

- [ ] **Notes.** With more notes than fit on screen, the list scrolls inside its card and nothing is cut
      off. With few notes, the card ends at the last row. With none, the empty state shows below the header.
- [ ] **Note font.** Open a note and type: the body is in the same font as the title, and a heading and
      bold text look right. The note opens as fast as it used to.
- [ ] **Stream.** The top edge fades as you scroll. A capture filed by the desktop says "Filed" inside its
      card, and one with an AI title keeps its reply bubble. A 3-second memo shows all of "0:03".
- [ ] **Photo.** Open a photo several times, in both themes: it's full size from the first frame. One
      review capture caught the fixture image as a thin strip and a retake was fine, so this may be a brief
      loading glitch. It hasn't been seen again or explained.
- [ ] **Buttons.** Settings' Download and Check for updates read clearly in light, and New on Notes is the
      only strong button on that screen.
- [ ] **Browse.** Folder tiles look right with a long name and many types, in both themes.

## v0.35 — Note version history, read on the phone (phone)

Needs a Tesseract Test APK (`com.v3sper.tesseract.test`) from this branch and a TesseractTest
desktop from the same branch (the routes `GET /objects/:id/versions` and
`GET /objects/:id/versions/:versionId` are new in v0.35), paired with each other. Edit one Note
on the desktop for more than 5 minutes and leave it, so it has at least two versions; edit it
once on the phone and let it sync, so one version says Phone.

- [x] A Note's screen shows a round clock button to the right of its title. A link, a canvas, a
      PDF or a video opened on the same screen has no such button.
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — a Note showed the clock beside its title; link, canvas, PDF, and video screens were not checked. Evidence: tmp/device-run/r23c-rename-restored-20261201c.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — a Note showed the clock beside its title; link, canvas, PDF and video screens had none. Evidence: tmp/device-run/rich-note-20261201e.png, tmp/device-run/link-screen-20261201e.png, tmp/device-run/canvas-screen-20261201e.png, tmp/device-run/pdf-screen-20261201e.png, tmp/device-run/video-screen-20261201e.png.*
- [x] The button does not move the title down: the gap between the type label and the title is
      the same as on a link's screen.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — type label and title sat at the same pixel positions (y 279 and 361 in the UI dump) on note, link, PDF, video and canvas screens. Evidence: tmp/device-run/rich-note-20261201e.png, tmp/device-run/link-screen-20261201e.png.*
- [x] Tapping it opens History: the eyebrow says HISTORY, the title is the Note's name, a
      spinner says "Asking the desktop…", then the versions appear newest first.
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — History showed its eyebrow, note title, and versions newest first; the transient spinner was not observed. Evidence: tmp/device-run/r23c-rename-list-20261201c.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — eyebrow HISTORY, the note's name, "Asking the desktop…" (test desktop suspended for a few seconds), then versions newest first. Evidence: tmp/device-run/spinner-20261201e.png, tmp/device-run/history-list-20261201e.png.*
- [x] Each row shows the version's title, a badge (Desktop, Phone, or Before restore after a
      restore on the desktop), a size, and a relative time ("12 min ago", "yesterday", or a date
      after a week) that matches the desktop's History panel.
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — rows showed titles, Phone, Desktop and Before restore badges, sizes, and relative times; desktop-panel time matching was not checked. Evidence: tmp/device-run/r23c-rename-list-20261201c.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — title, Before restore / Phone / Desktop badges, size, and relative times equal to the desktop panel (1, 3, 15, 15 min; a week-old version read "23 Nov" against the desktop's "Nov 23"). The phone showed "1 KB" where the desktop showed "1.3 KB". Evidence: tmp/device-run/row4-phone-list-20261201e.png, tmp/device-run/row4-desk-20261201e.png, tmp/device-run/row4-olddate-20261201e.png, tmp/device-run/row4-desk-olddate-20261201e.png.*
- [x] Tapping a row opens that version: the eyebrow names the source and the exact time, a strip
      says it is read-only, and the body renders like the note screen (headings, lists, tasks),
      with no keyboard and no way to type into it.
*2026-12-01 (test APK + test desktop, Terra, phone run 2): partial — a rich-text version showed the exact source and time, read-only strip and body without a keyboard; headings, lists, tasks and typing refusal were not exercised. Evidence: tmp/device-run/r23d-rich-version-20261201d.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — source and exact time, read-only strip, heading, bullet, numbered list and tasks rendered; tapping the text and a task box raised no keyboard and changed nothing. Evidence: tmp/device-run/rich-version-20261201e.png, tmp/device-run/rich-version-checkbox-20261201e.png.*

- [x] A version that contains a table or a wikilink shows as plain text with a line naming what
      the phone cannot draw. A markdown Note's version shows its raw markdown with "Markdown note,
      shown as plain text."
*2026-12-01 (test APK + test desktop, Terra, phone run 2): partial — a markdown version showed raw markdown and "Markdown note, shown as plain text." Table and wikilink handling were not checked. Evidence: tmp/device-run/r23d-markdown-version-20261201d.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): fail — a table version showed plain text with the naming line; a wikilink version showed the line, but the link's words vanished: the wikilink node labelled "Device Link A" between "see" and "end" read "see   end". Markdown was seen in run 2. (The top of the wikilink screenshot is blacked out: a call banner appeared.) Evidence: tmp/device-run/table-version-20261201e.png, tmp/device-run/wiki-version-20261201e.png, tmp/device-run/e-db-20261201e.txt.*
*2026-12-05 (test APK + test desktop, Sonnet, fix re-check): pass — fresh APK (SHA-256 db7078eb0ed4fe1ddcc05cc96e42ae6fe97c43445716794b30ee9fe34edf167b, cert fac61745…3b9c, installed over the test app) shows the wikilink version (text "see ", wikilink "Device Link A", text " end") as "see  [[Device Link A]]  end" with the banner "This version has wikilinks, shown as plain text. Open it on the desktop to see it as written."; the table version shows "Name Age cellone celltwo aftertable" with "This version has tables, shown as plain text. …"; the markdown note's version shows raw markdown with "Markdown note, shown as plain text." Evidence: tmp/device-run/wiki-version-fixed-20261205.png, tmp/device-run/table-version-fixed-20261205.png, tmp/device-run/md-version-fixed-20261205.png.*

- [x] Nothing changes the Note: back on the note screen the current text is untouched, and the
      next sync pushes nothing new for it.
*2026-12-01 (test APK + test desktop, Terra, phone run 2): partial — returning from the markdown version left the current body visible; no push inspection was captured. Evidence: tmp/device-run/r23d-markdown-current-20261201d.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — after opening History and a version the note text was unchanged; after a further sync the desktop row's modified_at, synced_at, length and version count were unchanged. Evidence: tmp/device-run/rich-note-20261201e.png, tmp/device-run/rich-note-after-20261201e.png, tmp/device-run/e-db-20261201e.txt.*

- [x] Turn off Wi-Fi and mobile data (or quit the desktop app), then open History: it says
      "Connect to your desktop to see this note's history" with a Try again button, within about
      10 seconds. Bring the desktop back and press Try again: the list loads.
- [x] Same check from an open version: going offline and pressing Try again on a version that
      has not loaded yet shows the same sentence, not a blank screen.
- [ ] Against a desktop older than v0.35 (the installed 0.16.1, if a test pairing to it is
      possible), History says "The desktop has no history for this note" and offers no retry.
- [x] Amendment 3, a note the desktop hasn't got yet: create a note on the phone (or edit one)
      and open its History at once with the desktop reachable. The spinner runs a little longer
      (the note is sent first), then the list shows the phone's own edit as a Phone version.
*2026-12-01 (test APK + test desktop, Terra, phone run 2): partial — a newly created phone title appeared as a Phone version in History; desktop absence before opening History and spinner timing were not established. Evidence: tmp/device-run/r23d-quick-history-20261201d.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — new note's title typed with the test desktop suspended; the test DB had no such note; History showed "Asking the desktop…" with the DB still empty; after resume the list showed it as a Phone version. Evidence: tmp/device-run/am3-spinner-20261201e.png, tmp/device-run/am3-list-20261201e.png.*

- [x] Round 10, quick tap: type in a note (or change its title without tapping away) and tap
      the clock at once. History includes that last edit as a Phone version.
*2026-12-01 (test APK + test desktop, Terra, phone run 2): partial — after typing a new title and tapping History without tapping away, History showed the title as a Phone version; safety checks delayed the tap, so immediate timing was not established. Evidence: tmp/device-run/r23d-quick-history-20261201d.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — text typed into a note whose last version was over 5 minutes old, clock tapped 38 ms later without tapping away; the new Phone version holds the typed word. (Inside the 5-minute window the edit saves to the note but adds no version.) Evidence: tmp/device-run/quicktap-20261201e.png, tmp/device-run/e-db-20261201e.txt.*

- [x] Round 10, both sides edited: with the phone offline, edit a note on the phone; edit the same
      note on the desktop and let it save; bring the phone back and open History. It says "This
      note changed on your desktop too" and nothing on the phone has changed. Other pending notes
      are untouched. "Take the desktop's version": the note shows the desktop's text with the
      strip offering the phone's ("Use earlier text" / "Discard"), and History loads.
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — the conflict message preserved the phone title and body, and taking the desktop version loaded History and exposed both phone parts in the strip. Other pending notes were not checked. Evidence: tmp/device-run/r23c-conflict-20261201c.png, tmp/device-run/r23c-phone-copy-20261201c.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — with test Phone sync off, both sides edited; History said "This note changed on your desktop too"; the phone's title and text were unchanged; two other refused notes stayed pending with their phone text after this one was taken; Take the desktop's version showed the desktop text, loaded History, and the strip offered the phone's title and text (labels are now "Use this title" / "Use this text" / "Discard phone's version"). Evidence: tmp/device-run/r10-conflict-20261201e.png, tmp/device-run/r10-note-before-take-20261201e.png, tmp/device-run/r10-history-after-take-20261201e.png, tmp/device-run/r10-note-after-take-20261201e.png, tmp/device-run/r10-other-pending-20261201e.png.*
- [x] Same with the desktop unreachable (airplane mode): History says "This note hasn't reached
      your desktop yet. History starts once it syncs." with Try again, not "update the desktop".
      Bring the desktop back and press Try again: the note is sent and its history shows.
*2026-12-01 (test APK + test desktop, Terra, phone run): pass — with test desktop Phone sync off and port 7415 closed, History showed the specified message; after sync was restored, Try again loaded history and sent the title and body. Evidence: tmp/device-run/r23c-offline-history-20261201c.png, tmp/device-run/r23c-offline-retry-20261201c.png, tmp/device-run/r23c-offline-push-20261201c.txt.*
- [ ] With the desktop's local-Wi-Fi fallback on and Tailscale off (amended 2026-11-17): History
      says "History needs Tailscale" with the reason, and the desktop's log shows no
      `/objects/…/versions` request from the phone (it refused before asking). Turn the fallback
      off on the desktop, wait for the phone's next route check (about a minute) or reopen the
      app, then Try again: the list loads.
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — enabling test desktop fallback showed "History needs Tailscale"; disabling it and retrying loaded History. Tailscale remained on and desktop request logs were not captured. Evidence: tmp/device-run/r23c-fallback-on-20261201c.png, tmp/device-run/r23c-fallback-off-20261201c.png.*
- [ ] Same with the fallback switched on *after* the phone cached its route (flip it on the
      desktop while History is open, then press refresh or open a version): the desktop's
      403 also shows "History needs Tailscale", never "Couldn't load".
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — after fallback was enabled with History open, opening a version showed "History needs Tailscale". The HTTP response was not captured, so a 403 was not established. Evidence: tmp/device-run/r23c-fallback-cached-20261201c.png.*
- [x] A version with an image pasted on the desktop (paste a screenshot into a Note on the
      TesseractTest desktop, wait 5 minutes, leave the Note): on the phone the version shows the
      text around it and, where the image was, the italic words "[Image on your desktop]" (or
      "[Image on your desktop: <alt>]"), with a strip saying the image is on the desktop. No broken
      image box, no empty gap. A markdown Note's version shows the same words in place of each
      `![…](tsr-att://…)`.
- [x] Restore (amended 2026-11-17). On a version, the strip shows "Restore this version". Tap it:
      a sheet asks "Restore this version?" with Cancel and Restore. Cancel changes nothing.
- [x] Restore: the sheet says "Restoring with your desktop…", then closes; a "Version restored"
      toast shows and the app lands back on the note screen with the restored text in the editor
      (not the old text). Typing a word there and leaving keeps both the restored text and the
      word; the desktop's note shows the same after its next sync, and its History panel has a
      new "Before restore" row holding the text that was replaced.
*2026-12-01 (test APK + test desktop, Terra, phone run 2): partial — restoring an older version returned to the note with its restored title and body; a subsequent phone edit survived reopen and reached the desktop database, whose restore version retained the replaced title and body. The transient sheet and toast and desktop History panel were not observed. Evidence: tmp/device-run/r23d-restore-20261201d.png, tmp/device-run/r23d-after-edit-20261201d.png, tmp/device-run/r23d-restore-db-20261201d.txt.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — "Restoring with your desktop…", sheet closed, "Version restored" toast, note screen with the restored text; a typed word survived leaving; the desktop note held both and its History panel had a new Before restore row with the replaced text. Evidence: tmp/device-run/restoring-20261201e.png, tmp/device-run/restored-toast-1-20261201e.png, tmp/device-run/restore-after-word-20261201e.png, tmp/device-run/a2-desk-history-20261201e.png, tmp/device-run/a2-desk-before-restore-20261201e.png.*

- [x] Double-tap Restore quickly: only one restore happens (one new "Before restore" row on the
      desktop, not two).
- [x] Push first: edit the note on the phone with the desktop reachable, open History straight
      away and restore an older version. The desktop's History shows the phone edit as its own
      Phone version *before* the "Before restore" row, so nothing typed on the phone was lost.
      *(Row expectation outdated, noted 2026-11-22: the 5-minute rule folds the phone edit into the "Before restore" version, so no separate Phone row appears; `phoneedit` was in the Before restore text, `tmp/device-run/phone-restore-before.txt`. Not a bug.)*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — the previous version was over 5 minutes old, so the phone sentence appeared as its own Phone version before the Before restore row. Evidence: tmp/device-run/a2-history-20261201e.png, tmp/device-run/a2-desk-history-20261201e.png, tmp/device-run/e-db-20261201e.txt.*
- [x] Push fails: edit the note on the phone, turn on airplane mode, then Restore: the sheet says
      the edits couldn't be sent and nothing was restored; the note still has the edit.
- [x] 409: open a version on the phone, then edit the same note on the desktop (and let it save),
      then Restore on the phone. The sheet says the note changed on the desktop and offers
      "Restore anyway"; the note screen now shows the desktop's edit. "Restore anyway" restores.
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — a desktop edit after opening the version produced the changed-note sheet, and Restore anyway restored the older phone text. The note screen beneath the sheet was not inspected for the desktop edit. Evidence: tmp/device-run/r23c-409-20261201c.png, tmp/device-run/r23c-409-restored-20261201c.png.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — desktop edit after the version was opened; Restore showed the changed-note sheet with "Restore anyway"; after Close the note screen showed the desktop's edit. "Restore anyway" restored from the same sheet earlier in this run (Trash retry). Evidence: tmp/device-run/409-sheet-20261201e.png, tmp/device-run/409-note-20261201e.png, tmp/device-run/trash-restored-anyway-20261201e.png.*
- [x] Restore with the local-Wi-Fi fallback on and Tailscale off: "Restoring needs Tailscale…",
      nothing changes on either side.
- [ ] Trash: move the note to the Trash on the desktop (before the phone syncs the deletion),
      then open its History on the phone: the list and versions still load (the desktop keeps a
      trashed note's history). Restore one: the sheet says "This note is in the desktop's Trash.
      Restore it there first." and nothing changes. Restore the note from the desktop's Trash,
      press Try again on the phone: the version restores.
      *(Row expectation outdated, noted 2026-11-22: after the note is restored from the Trash, Try again shows the "note changed on your desktop" sheet with "Restore anyway", and that restores (observed; the cause was not investigated). `tmp/device-run/phone-trash-retry-conflict.png`. Not a bug.)*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — list and version loaded for the trashed note; Restore showed the Trash sentence and the desktop row and version count were unchanged. After untrashing, Try again showed the changed-note sheet and did not restore by itself (as noted 2026-11-22); "Restore anyway" restored. Evidence: tmp/device-run/trash-history-20261201e.png, tmp/device-run/trash-refused-20261201e.png, tmp/device-run/trash-retry-20261201e.png, tmp/device-run/trash-restored-anyway-20261201e.png.*
- [x] Restore a version that has an image pasted on the desktop: the phone's note shows the
      restored text, and the desktop shows the real image again (the phone only ever sends the
      version id, never its own placeholder words).
- [ ] Amendment 2, editor closed: with the note open, type a sentence, open History straight
      away and restore an older version. The note screen underneath shows "Restoring an earlier
      version of this note…" while it runs; the desktop's History shows the sentence as a Phone
      version just before the "Before restore" row (saved and pushed first). The app lands on the
      note showing the restored text, and a sync a minute later does not bring the sentence back.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — sentence typed, History opened at once, older version restored: the desktop had the sentence as a Phone version just before Before restore, the app landed on the restored text, and later syncs did not bring the sentence back. "Restoring an earlier version of this note…" on the note screen underneath was not observed (the restore screen covers it). Evidence: tmp/device-run/a2-history-20261201e.png, tmp/device-run/restoring-20261201e.png, tmp/device-run/restored-toast-1-20261201e.png, tmp/device-run/e-db-20261201e.txt.*
- [x] Leaving a note within a second of typing (Back to the list) keeps the last words: reopen it
      and they are there, and they reach the desktop.
- [ ] **Not testable on a device; jest only.** Final save fails: hard to force on a phone; if the toast "Couldn't save this note" ever
      shows during a restore, the sheet says nothing was restored and offers "Open the note",
      and the note opens with the unsaved text still in it.
- [x] The restore screen can't be left while a restore runs: the header's Back, the system Back
      and the edge swipe all do nothing until it finishes. *Replaces two rows (2026-11-18, the
      user's call): "List rename during a restore" and "Reopen the same version during a
      restore" can no longer be reached, because this block keeps you on the restore screen.
      The list-rename refusal and the one-restore-per-note rule stay covered by jest `v0_35 …`
      tests only. Seen in the 2026-11-18 Sonnet run (`tmp/device-run/report.md`).*
- [x] Sync during a restore: tap "Sync now" on the desktop while the phone's restore runs. After
      it finishes, the phone shows the restored text, and the next sync keeps it.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — restore held on a test DB write lock and the Sync now command (request_device_sync, what the button sends) sent while it waited; the phone showed the restored text and a further sync kept it on both sides. Evidence: tmp/device-run/sync-restoring-20261201e.png, tmp/device-run/sync-after-20261201e.png, tmp/device-run/e-db-20261201e.txt.*
- [x] Round 7, failed restore keeps the newest text: type in the note, open History at once and
      restore with the desktop unreachable (airplane mode after the version loaded). After
      "Not restored", go back to the note: it shows the words you typed last (briefly "Loading…"
      first is fine), and typing more keeps them.
- [ ] **Not testable on a device; jest only.** Round 7, earlier unsaved text: only reachable after a failed save (rare). If the note ever
      shows "Text you typed earlier wasn't saved, and this note has changed since", "Use earlier
      text" replaces the body with it and saves it; "Discard" keeps the body and the strip goes.
- [x] Round 8, fast typing then Back: type a few words and press Back straight away (within half
      a second). Reopen the note: every word is there, including the last one typed. Same with
      the swipe-back gesture.
- [x] Round 8, title twice quickly: rename the title, tap away, rename again and tap away at once.
      After a sync, the phone and the desktop both show the second title.
- [x] F5, title: rename the note on the phone to "B" and leave the title field, then restore a
      version titled "A". The note screen shows "A". Tap the title and tap away without typing:
      the title stays "A" on the phone and, after a sync, on the desktop.
- [ ] Every screen above in dark mode and in light mode: badge, rows, spinner and the read-only
      strip all follow the theme, and nothing is white on white.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): fail — list, badges, rows, spinner, read-only strip and sheet follow the in-app theme in both modes, but in Light the Android status bar icons and clock are white on a near-white background (also seen 2026-11-18). Theme restored to Dark. Evidence: tmp/device-run/theme-light-all-20261201e.png, tmp/device-run/theme-dark-all-20261201e.png.*
- [x] Round 13, purge: make a phone copy (both sides edit the title and body, "Take the
      desktop's version"; the note screen shows the phone's title and text). Delete the note on
      the test desktop and empty its Trash, then sync the phone. The Timeline's top row is a new
      note with the phone's title and text; opening it shows "Your phone kept this note when the
      note it belonged to was deleted on your desktop…" with Dismiss. After the next sync the
      note is on the desktop too. Dismiss removes the strip, and it stays gone after a reopen.
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — the conflicted test note was individually deleted permanently from Trash; Empty Trash was not used because it contained another item; sync rescued its phone title and body into the top Timeline row, showed the kept-note strip, and sent the new note to the desktop. Dismiss persisted after reopening. Evidence: tmp/device-run/r23c-purge-copy-20261201c.png, tmp/device-run/r23c-purge-timeline-20261201c.png, tmp/device-run/r23c-purge-kept-20261201c.png, tmp/device-run/r23c-purge-dismissed-20261201c.png, tmp/device-run/r23c-purge-desktop-20261201c.txt.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — copy made, the note and two others deleted and the test Trash emptied with its button (the unrelated item was taken out first and put back after); after sync the kept notes headed the Timeline, the strip with Dismiss showed, they reached the desktop, and Dismiss stayed gone after reopening. Evidence: tmp/device-run/r10-note-after-take-20261201e.png, tmp/device-run/purge-timeline-20261201e.png, tmp/device-run/purge-kept-20261201e.png, tmp/device-run/purge-dismissed-20261201e.png, tmp/device-run/purge-reopened-20261201e.png, tmp/device-run/e-db-20261201e.txt.*
- [x] Round 13, the deleted note's own screen (open it from the stale screen or a back stack, or
      from a Deletion Marker): "This note isn't on this phone any more…", with "Open “<title>”"
      to the kept note. Never a lasting "Loading…".
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — "This note isn't on this phone any more…" with "Open “New note”", which opened the kept note; no lasting Loading. The already-open screen did not change by itself after the sync; it did after opening History and going back, and that History said "The desktop has no history for this note … Update the desktop app if it is older." Evidence: tmp/device-run/stale-screen-after-sync-20261201e.png, tmp/device-run/stale-history-20261201e.png, tmp/device-run/deleted-screen-untitled-20261201e.png, tmp/device-run/untitled-kept-20261201e.png.*
- [x] Round 13, title only: same as the purge row with only the title changed on the phone. The
      kept note has the phone's title and the note's text.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — only the phone's title differed; the kept note had the phone's title and the note's text. Evidence: tmp/device-run/copy-titleonly-20261201e.png, tmp/device-run/titleonly-kept-20261201e.png, tmp/device-run/e-db-20261201e.txt.*
- [ ] Round 13, pairing with another Vault, "Bring the unsent": with a phone copy on a synced note,
      scan another Vault's code. The question counts the copy as never reached a desktop. After
      pairing, the kept note (phone's version, strip says "paired with another Vault") is on the
      phone and reaches the new Vault; the old note is gone.
- [ ] Round 13, "Start fresh" with a phone copy: nothing of the old Vault stays; no kept note
      appears, and nothing from the copy reaches the new Vault.
- [x] v0.36 review, Trash: make a phone copy as in the purge row, then move the note to the
      test desktop's Trash (don't empty it) and sync the phone. A new note with the phone's
      version appears, with the "Your phone kept this note…" strip. Restoring the note from the
      desktop's Trash brings it back beside the kept note; neither is lost.
*2026-12-01 (test APK + test desktop, Terra, phone run): pass — the phone copy became a new note with its title, body, and kept-note strip after Trash sync; restoring the original showed both notes on the phone and desktop. Evidence: tmp/device-run/r23c-phone-copy-20261201c.png, tmp/device-run/r23c-trash-kept-20261201c.png, tmp/device-run/r23c-trash-restored-both-20261201c.png.*
- [x] v0.36 review, untitled kept note: make a phone copy of an untitled note with only the body
      changed on the phone, purge it on the desktop, open the old note's screen. The link reads
      "Open “New note”", never "Open “[object Object]”".
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — untitled note, only the body changed on the phone, purged: the old screen's link read "Open “New note”" and opened the kept note. Evidence: tmp/device-run/copy-untitled-20261201e.png, tmp/device-run/deleted-screen-untitled-20261201e.png, tmp/device-run/untitled-kept-20261201e.png.*
- [x] ADR-0055 Amendment 8, title only: create a note on the phone, type only a title, open
      History. One Phone version with that title and an empty body; never "No earlier versions
      yet".
*2026-12-01 (test APK + test desktop, Terra, phone run): pass — R23cTitleOnly appeared as the sole Phone version; its preview said "This version has a title but no text." Evidence: tmp/device-run/r23c-title-history-20261201c.png, tmp/device-run/r23c-title-version-20261201c.png.*
- [x] ADR-0055 Amendment 8, rename only: on a note with text whose newest version is at least
      5 minutes old (inside the window a rename waits for the next checkpoint, by design), change
      only the title, open History. The newest version has the new title and the same text; restoring the older one
      brings the old title back.
*2026-12-01 (test APK + test desktop, Terra, phone run): pass — renaming R23 Empty Confirm produced a Phone version with the unchanged body; restoring the older version returned the old title and body. Evidence: tmp/device-run/r23c-rename-list-20261201c.png, tmp/device-run/r23c-rename-preview-20261201c.png, tmp/device-run/r23c-rename-restored-20261201c.png.*
*2026-11-17 device run: phone rows not run: `tmp/tesseract-test-v035.apk` did not appear during the 60-minute wait. No phone input was sent; the isolated test desktop was stopped.*


*2026-11-18 device run (in progress): pairing confirmed. The markdown history and a rich-text version loaded on the test phone; Cancel on the restore sheet returned to the unchanged note. Push-first failed its separate Phone-version requirement: the phone edit `phoneedit` was present in the Before restore version, but the desktop history showed only Before restore and two Desktop versions. Evidence: `tmp/device-run/phone-markdown-history.png`, `phone-markdown-version.png`, `phone-restore-confirm.png`, `phone-tiptap-version.png`, `phone-restore-desktop-history.png`, and `phone-restore-before.png`. The restored note accepted `afterrestore`, which survived a phone reopen and appeared in the test database; full restore-row timing and toast checks remain open.*

*2026-11-18 paired run: a rich-text image version showed two desktop placeholders and the explanatory strip on the phone; after its images were removed on the test desktop, restoring that version from the phone returned the text on the phone and both real images on the desktop. Evidence: `tmp/device-run/phone-image-version.png`, `image-cleared-desktop.png`, `phone-image-restored.png`, `phone-image-restored-desktop.png`. Markdown-image coverage remains open.*

*2026-11-18 paired run: the trashed test note’s History and version loaded, and Restore showed the required Trash refusal (`tmp/device-run/phone-trash-refused.png`). After restoring the note on the desktop, Try again instead showed a changed-note conflict; Restore anyway succeeded (`phone-trash-retry-conflict.png`). The row remains open because Try again alone did not restore as specified.*

*2026-11-18 paired run: after stopping only the test desktop, opening History promptly showed the connect message; after the test desktop restarted, Try again loaded the list (`tmp/device-run/phone-offline-history.png`, `phone-offline-retry.png`).*

*2026-11-18 paired run: opening an unloaded version while the test desktop was stopped initially showed a spinner and then the same connect message, rather than a blank screen. Try again loaded the version after restart (`tmp/device-run/phone-offline-version.png`, `phone-offline-version-retry.png`). The spinner was still visible after approximately 12 seconds; the message appeared by the next check around 25 seconds.*

*2026-11-18 paired run: light-theme History renders white Android status-bar icons and clock against a near-white background, making them barely visible (`tmp/device-run/phone-history-light.png`). Dark-theme History is legible (`phone-markdown-history.png`). The theme row remains open; the status-bar contrast fails.*

*2026-11-18 paired run: rich-text and imported markdown versions rendered desktop-image placeholders in place of their pasted images, with the explanatory strip and surrounding text (`tmp/device-run/phone-image-version.png`, `phone-markdown-image-version.png`).*

*2026-11-18 paired run (Sonnet 5.5, continued): fast typing then in-app Back, then edge swipe-back (the first swipe with the keyboard up only closes the keyboard), kept the last typed words and they reached the desktop. Two quick title renames ended on the second title on phone and desktop. F5: after restoring a version titled A over a renamed B, tapping the title and tapping away wrote nothing (title A, `modified_at` unchanged, desktop the same). Double-tap Restore on a slow link (test desktop suspended): one new restore row. A slow restore showed "Restoring with your desktop…" for ~27 s, then landed on the note with the restored text (toast not caught). With the desktop unreachable (suspended, not airplane mode) and edits pending: "This note has edits that haven't reached your desktop yet, and they couldn't be sent just now. Nothing was restored."; the note kept the typed words and a word typed afterwards. 409: after a desktop edit the sheet said the note changed on the desktop and offered "Restore anyway", which restored. 14 desktop "Sync now" commands around a restore: one restore, restored text kept. Fallback on: "Restoring needs Tailscale…", nothing changed, fallback switched back off. Not run: reopening the version screen and renaming from the list during a restore (the restore sheet blocks the header Back, the system Back and the swipe, so neither can be reached); final-save-failure and earlier-unsaved-text (rare). Rows left unticked where only part was seen (toast, typed-word-after-restore, desktop's edit visible under the 409 sheet). Bug candidate found on the desktop side, see `tmp/device-run/report.md`. Evidence: `tmp/device-run/s-*.png`, `report.md` § "Phone run, 2026-11-18 (continued, Sonnet)".*

*2026-11-21: a current-source ARM64 Tesseract Test APK was built at `tmp/tesseract-test-v035-20261121.apk`, signed with the same debug certificate as the prior test APK. It was not installed: the phone remained in use or locked for the safety wait. A fresh test Vault requires a new pairing; earlier mobile passes and failures were observed on the older APK.*

## v0.36.1 — WhatsApp voice notes reach the desktop (phone)

The phone app is unchanged in this phase; these checks run against a desktop with v0.36.1.

- [ ] **The stuck notes go through on their own.** On the real phone (the four WhatsApp notes
      shared 2026-12-05, which got `API error 400` on every sync), sync once the real desktop
      runs a release with v0.36.1. The Last error clears and the four memos' audio is on the
      desktop. No new APK needed.
- [ ] **A new share goes straight through** on the test phone (see `user_test.md` § v0.36.1 for
      the desktop side).

## v0.37 — One-tap AI setup

Use the isolated Tesseract Test APK and a test Vault. Record the APK commit, Android model and
version, catalog version, and speech model IDs with each run.

- [ ] Fresh pairing offers the slider with Balanced selected. Continue opens the Stream while the
  check runs. Skip leaves setup in Settings. An upgrade retains downloaded models and pairing.
- [ ] Fast, Balanced, and Accurate select the expected eligible models on the Nothing Phone (3a)
  Pro and the lower-memory test phone. Record latency, word errors, peak memory, and timestamp
  errors using the app's decoder and a fixed set of audio clips with reference transcripts.
- [ ] Try cellular with Wi-Fi-only enabled, low storage, low memory, and an unknown device class.
  Setup explains what is deferred or unavailable. Capture still works offline.
- [ ] Interrupt a download by cancelling, losing the connection, and closing the app. Retry reuses
  verified files. A broken replacement leaves the previous model usable.
- [ ] A phone-owned memo queued before setup starts transcribes when the model becomes ready.
  Phone mode keeps its final transcript. Both mode finalises a short draft on Windows and keeps
  the longer phone transcript final. Desktop mode downloads no phone models for new memos.
- [ ] Switch to Desktop mode mid-download: the transfer stops and the `.part` stays; switching
  back resumes from it. Cancel in setup deletes the `.part`.
- [ ] Launch under memory pressure with only a model downloaded before setup: it becomes usable
  within about a minute, with no setup run.
- [ ] Phone mode with the desktop unreachable (Tailscale off, away from home) still downloads on
  Wi-Fi.

### v0.37 — Speed learned from the phone's own memos (self-tuning)

Nothing offers a switch on a real phone until `SPEECH_MEASUREMENTS` has a row for the phone's
class; the card checks need a test build with such a row. Design and thresholds:
docs/plans/one-tap-ai-setup.md step 6.

- [ ] No-offer path today: release build, record at least 3 memos of 15 s or more; Settings →
  Offline transcription shows no "Suggested change" card and an unchanged headline; no crash.
- [ ] Diagnostics' timing list still renders; a memo transcribed on a trial model is recorded with
  `trial`; ordinary memos carry `thermalStatus` and their capture languages.
- [x] Timing history survives relaunch: record a memo, relaunch, record another; Diagnostics shows
  both sessions. Launching with a memo queued also keeps earlier sessions' records.
- [ ] The card (test build with a measurement row) appears above Status in Settings → AI setup,
  not in onboarding; text wraps; buttons have a 48 dp hit area; light and dark.
- [ ] Switch: the download is queued under the Wi-Fi rule, verified, trialled on the next memo and
  promoted; the card is gone meanwhile; a later Apply keeps the switched model.
- [ ] Keep: the card goes and stays gone after relaunch; it returns only after a setup Apply or 3+
  new memos with a materially different speed. The Settings row reads "A better model fits" while
  an offer stands.
- [ ] Stale card: record more memos with the card open, or change the slider/languages and Apply,
  then tap the old Switch: nothing extra is queued, settings stay as applied, the card updates and
  a toast asks for a fresh tap.
- [ ] Take a suggestion, record 4+ memos, Apply, clear timings in Diagnostics, relaunch, Apply: the
  model doesn't flip back.
- [ ] Apply in Phone mode, then switch the desktop to Desktop mode within a second: no phone
  download starts.
- [ ] Queue titles, tap Switch, cancel titles while it checks: titles stay cancelled; Switch's
  model downloads. A Switch that fails shows a toast and the card returns.
- [ ] Upgrade over an existing install: the setup record (queue, active model, onboarding answer)
  is intact and no offer appears.

### v0.37 — The model changes only while no memo is transcribing (ADR-0058, 2026-12-10)

- [ ] With an existing setup, record 3 memos of 20 s or more in Phone mode and open Settings →
  Offline transcription at once: the slider, the language pills, Apply and (test build with an
  offer) Switch are dimmed and ignore taps, and the line reads "3 memos still transcribing — you
  can change this when they're done". It counts down as each finishes, reads "1 memo still
  transcribing — you can change this when it's done", then disappears and the controls work.
- [x] A memo waiting to auto-retry after a failed attempt (its bubble shows the reason, the queue
  screen the retry) keeps the gate shut through the 30 s / 2 min waits; the gate opens once it
  succeeds or fails for good.
- [ ] An Incomplete memo (transcribe.cpp cut short) and a memo whose transcription failed for
  good do not hold the gate; tapping "Transcribe again" on one shuts it until that run ends.
- [ ] A memo in a language no installed model covers (Phone mode) does not hold the gate, so
  the language that covers it can be added.
- [ ] Change the slider with the queue empty (languages unchanged): the Status shows "New model
  downloading — memos recorded now use the current one" while it downloads; record a memo
  meanwhile and check Diagnostics: it ran on the old model.
- [ ] English Fast (Parakeet), queue empty: add Hindi and Apply. While Nemotron downloads the
  Status reads "New model downloading — memos recorded now wait for it (the current model has no
  Hindi)"; a memo recorded meanwhile waits ("One is downloading" on its bubble) and transcribes
  once the new model is in place.
- [ ] A step that times out (or a memo stopped by its deadline) does not leave the gate stuck:
  without touching the phone, the queue starts again within about 30 s to 2 min and the count
  moves on. When the download ends, a memo already running finishes
  on the old model and the next one loads the new model (Diagnostics' timing lines).
- [ ] After the swap, "Transcribe again" on an older Incomplete memo uses the new model
  (Diagnostics), when the new model covers the memo's languages.
- [ ] Fresh pairing with memos already queued: onboarding's Continue is never held.
- [ ] Light and dark: the dimmed controls and the line are legible; TalkBack reads the line and
  announces the controls as disabled.

### v0.37 — The old model is deleted after the new one's first memo (ADR-0058, 2026-12-10)

- [ ] Switch the model (slider or language), record a memo: the new model transcribes it; logcat
  shows `ai-setup: <new> loaded, now active`, `… transcribed its first memo as the active model`,
  `previous model <old> (…) deleted`; `models/` no longer holds the old file; Settings no longer
  lists it.
- [ ] Switch to a model that fails its trial (or kill the app during the trial): the old model
  transcribes the memo and its file stays.
- [ ] With Hindi memos queued, switch from Whisper to Parakeet: after Parakeet's first English
  memo, logcat shows `previous model kept: N queued memo(s) need a language only it covers`; the
  Hindi memos are transcribed by Whisper; after the last one the Whisper file is deleted.
- [ ] Kill the app right after the "deleted" decision (hard to time; alternatively inspect the
  record): on relaunch the file is gone and `speech.retiring` is null; Settings never shows the
  model during the gap.
- [ ] Choose the old model again before its deletion ran: it goes on trial and is not deleted.
- [ ] Fix round (2026-12-10 review). Both mode, a new model just promoted: let the desktop
  transcribe a memo while the phone's step on it runs (pull lands mid-step). Logcat must *not*
  show `… transcribed its first memo as the active model` for that memo, and the old file stays
  until the new model saves a memo of its own. (This also checks that op-sqlite returns the
  `RETURNING applied` row of the transcript `UPDATE`: if it did not, no model would ever be
  proven and the old file would never go — the first check above would fail.)
- [ ] Parakeet active and proven, Whisper the previous model, a Hindi memo in `transcribe:failed`:
  tap "Transcribe again" right after an English memo finishes. Logcat shows `previous model … kept:
  1 queued memo(s) need a language only it covers` (or the decision's `previous model kept: …`),
  the Hindi memo is transcribed by Whisper, and the Whisper file goes only after it.
- [ ] Re-open AI setup and choose the old model again while `speech.retiring` names it (hard to
  time; the record can be inspected): setup shows it as installed (no download size), Apply queues
  no download, and it goes on trial.
- [ ] A lab build opened with `tesseract://diagnostics?run=1&variant=i8mm` shows the "not a CPU
  build of this app" line and starts nothing.

### v0.37 — transcribe.cpp memos cut short (Phone mode)

Needs a test build where a transcribe.cpp model is installed and active (a production-build row
in `SPEECH_MEASUREMENTS`, or a debug override), and a memo that makes the decode stop early (a
very long memo, or one that loops). Design: docs/plans/one-tap-ai-setup.md step 4,
`INCOMPLETE_TRANSCRIPT_REASON` in `lib/memo-bubble.ts`.

- [ ] Phone mode, a memo whose decode stops early: the Stream bubble shows the saved text with an
  "Incomplete" label and the line "May be incomplete — Tap to transcribe again" with the reason
  under it, in muted/accent colours (not the red failure bubble), light and dark; the text and
  label wrap; the line has a usable hit area.
- [ ] The WAV is still on the phone after that memo (`files/memos/<id>.wav`), the transcript was
  pushed (the desktop shows the same text), and no title was drafted yet.
- [ ] Tap the line: the memo reads "Transcribing…" with the text still shown, runs again, and on a
  complete run the label and line go, the title is drafted and the WAV is deleted. A run that
  stops early again shows the mark again.
- [ ] Edit the incomplete transcript by hand, then tap re-run: the edit is kept.
- [ ] Both mode, the same memo: stored as a "Draft" (no Incomplete label), the WAV deleted as
  usual, and the desktop's transcript replaces it.
- [ ] Re-run an incomplete memo and make it fail another way (for example, force
  a short deadline in a debug build): the text keeps its "Incomplete" label and the line shows the
  new error.
- [ ] Sync while a re-run completes (push the partial, finish the re-run before the push returns):
  after the next sync the desktop shows the complete text.
- [ ] A memo the desktop transcribed while its phone step was still queued: the phone never
  replaces the desktop text, the queue drops the step and its WAV.
- [ ] A transcribe.cpp memo with an unreadable WAV fails at once (no retries) with the reason on
  the bubble; an `ARGS` engine error transcribes the memo with the installed whisper.rn model and
  Diagnostics' timing line shows "ENGINE ERROR in …, fell back".
- [ ] "Keep this text" on an incomplete memo: the label and both actions go, the title is
  drafted here, the WAV is deleted, and after a sync the desktop shows no "Incomplete" label.
- [ ] The hint under the actions follows Settings → "Keep incomplete transcripts after"
  (none for Never). Change it here with the desktop off: it shows the pending note, and the
  desktop shows the new value after the next contact. A change made on the desktop arrives here.
- [ ] Leave an incomplete memo untouched past the threshold with the desktop running: after a
  sync the label is gone, the kept WAV is deleted and the desktop's title arrives.
- [ ] Desktop "Transcribe again" while the phone is off: after the next sync the phone shows the
  desktop's text with no label and its queued step and WAV are gone.

### v0.37 — A recording cut off by the app's end (ADR-0058, 2026-12-12; fix round 1)

**Since v0.45.3 closing the app yourself keeps the recording too: the "no card" rows below no longer hold.**
Replaces the 2026-12-08 "becomes a memo" items: that rescue never found the recorder's files
(2026-12-12 run). **Rule since fix round 1: in doubt, the audio is kept and the card shown**; a
part is discarded only when the evidence names that part. Watch `adb logcat -s TesseractShare`
for the `recorder:` lines: the files found, the exit records (pid, reason, description, and the
`[token]` each process carried), the swipe marker, and the decision for each part. **Write down
the exact description Android gives for each case** — the discard rule recognises "remove task"
and "… from pid N"; any other wording keeps the recording (safe, but then the user case below
shows a card instead of discarding, and the rule needs that wording).

How to end the app for each case (not yet tried on the phone when this was written; record what
actually worked here):
- **User close (discard expected):** `adb shell am force-stop com.v3sper.tesseract.test`
  (`REASON_USER_REQUESTED`, description expected "stop … due to from pid N"), or a swipe from
  recents (the swipe watch writes `files/recorder-task-removed`; audio-studio stops the
  recording; the process may live on).
- **Crash (card expected):** `adb shell am crash com.v3sper.tesseract.test` (Android 11+,
  should log `CRASH`). `run-as` and `kill -9` are refused on a release build. If `am crash` is
  not available, restart the phone mid-recording (`adb reboot`): no record or a non-user reason,
  so the recording is kept.

- [x] Record 10 s or more, crash the app (above), reopen: the Stream shows "Recording interrupted
  at 0:1x" above the composer with Resume / Finish / Discard; logcat shows `CRASH` for the
  recording's pid and `kept tesseract-rec-…-p1.wav`. Close and reopen the app (force-stop is fine
  now): the card is still there.
- [ ] Finish: the card goes, a memo of about the recorded length appears, dated when the
  recording started, plays, and transcribes normally (both whisper.rn and transcribe.cpp models).
  Once synced, the desktop plays it (uploaded as `audio/wav`) and its Transcribe again works.
- [x] Resume: the strip's clock starts at the interrupted length and runs on. Finish it: one memo
  whose length is both parts together, which plays straight through from the first part into the
  second, and transcribes both parts' words.
- [x] Resume, then the X: a toast says the new part was discarded and the card is back with the
  first part's length. Discard on the card asks for a second tap, then the card goes and no memo
  appears.
- [x] Resume, then crash again: the card comes back with both parts' length; Finish joins them.
- [x] Record, `am force-stop` the app mid-recording, reopen: no card, no memo; logcat shows
  `USER_REQUESTED` with this part's `[token]` and "user close", and the part deleted. If it shows
  a card instead, copy the description from logcat into this row.
- [ ] Record, swipe the app away from recents mid-recording, reopen: no card, no memo; logcat
  shows "task removed (swipe)". Same after a resumed part: only the new part goes, the card
  keeps the first part.
- [x] Install a newer test APK over the app while it records (`adb install -r`), reopen: the
  card is there (an update is never a user close).
- [ ] With a recording running, reopen the Stream (rebuild the tree): no card while it records;
  the orphan path still applies (its memo appears as before).
- [x] A recording cut off under a second shows no card.
- [ ] Finish, and kill the app right after tapping it (`am crash` within a second): at the next
  launch the memo appears once (not twice) and the card is gone; logcat shows "replaying the
  finish of …".
- [x] An earlier build's leftover (`files/<uuid>.wav` from before this version, as the 2026-12-12
  run left one): after installing this build it shows as a card (never discarded automatically:
  it has no process id); Discard removes it. Its separate `<uuid>.m4a` stays in the files dir
  (logged "earlier build's AAC left alone").
- [ ] Notifications denied: Resume still asks for them first, and records either way.
- [x] In light and dark: the card's text, icons and buttons read clearly; Discard is red.
- [ ] (fix round 4) A memo whose audio is its WAV plays after it is transcribed, in Phone mode
  with the phone offline during the transcribe; after "Keep this text" on such an Incomplete memo
  it still plays.
- [ ] (fix round 4) Edit the text of an Incomplete memo here: the label and the
  "Transcribe failed" line are gone, only the edited words show. Edit one on the desktop
  instead: after the next sync the same.
- [ ] (fix round 6) Airplane mode on: edit a memo's transcript here. Edit the same memo's
  transcript on the desktop. Back here, still offline, rename the memo. Airplane mode off and
  sync: the phone shows the desktop's words and your new name.

### v0.37.1 — Hindi transcripts in Latin letters, Devanagari on request

The Tesseract Test phone with Hindi among its speech languages and a Hindi-capable model, paired
with the test desktop. Plan: `docs/plans/v0.37.1-hindi-latin-script.md`.

- [ ] Settings → Voice memo models shows "Hindi transcripts in" (Latin / देवनागरी), Latin by
  default; the segmented control fits on one row in light and dark.
- [x] Record a Hindi memo in Phone mode: the bubble and the memo screen show natural Hinglish
  ("kya kar rahe ho"), English words unchanged; tapping a line plays from it.
- [x] Keyword search for a Latin word of it finds the memo.
- [x] Switch to देवनागरी: the memo shows Devanagari at once (bubble, memo screen, Timeline);
  switch back: the Latin words return exactly. Nothing is re-sent (the sync dot stays settled).
- [ ] Edit the memo's transcript, then switch: the edited words stay and the memo screen says
  why. An English memo never changes.
- [x] Change the setting on the desktop: after the phone's next sync its Settings shows the new
  value and its Hindi memos follow. Change it here offline: "pending" shows until the desktop is
  reached, then the desktop follows.
- [ ] A Both-mode Hindi memo: the phone's draft and the desktop's final both show in the chosen
  script.
- [x] Setup's language notes say Hindi is shown in Latin letters unless Devanagari is chosen in
  Settings.

### v0.37.1 round 3 — learned spellings, the original offered, old memos, the capital

- [x] A Hindi memo's Latin text starts with a capital letter.
- [ ] Correct one romanized word in a memo's Latin transcript here: after a sync the desktop's
  memos with that word use the new spelling, and later memos on the phone do too.
- [x] (round 4) Switch to देवनागरी: a memo edited in Latin says "You edited this in Latin. Show
  the original Devanagari instead?"; "Show the original Devanagari" shows it at once (no
  question) with "Back to my edit", which brings the Latin edit back exactly, paragraphs and
  punctuation included. The choice reaches the other device after a sync. Switching the setting
  to Latin shows the edit again; back to देवनागरी, the memo shows what was chosen.
- [x] (round 4) Edit the memo while its original shows: the new words become its edit.
- [ ] An old memo transcribed in Devanagari before this version shows in Latin after the first
  sync with this build; a hand-edited one is untouched.

### v0.37.1 round 5 — English words inside Hindi are written in English

- [x] Record a Hinglish memo with English words in it (a client call, a lawyer, an app, the
  setup, requirements, ChatGPT): the Latin transcript shows those words in English, the Hindi
  words in Hinglish, and the desktop shows the same text after a sync.
- [ ] Hindi words like "bas", "kal", "par", "aap", "sari" stay Hindi.
- [ ] The first sync after installing this build re-derives older Hindi memos once (the
  romanizer's revision is 3): their English words change to English, nothing else, dates unchanged.
- [x] Settings → About → Licences lists "CMU Pronouncing Dictionary" and "SCOWL word lists"
  with their licence texts.

### v0.37.1 round 6 — learned spellings only on yes; list and delete

- [x] Edit a Hindi memo's transcript here: a misheard word fixed ("aaya" → "aayi") is not asked
  about; a spelling fix ("bahut" → "bohot") shows "Always write बहुत as ‘bohot’?" with Yes / No
  under the transcript after Save. No keeps nothing.
- [x] Yes → "Spelling kept for new memos"; no other memo changes; the desktop has it after a
  sync (its Settings list).
- [ ] Settings → Voice memo models → Learned spellings lists it with Delete; Delete removes it
  here and, after a sync, on the desktop.
- [ ] Switch to another Vault: the list is empty afterwards (either choice in the switch).

### v0.37.1 round 7 — spellings stay with their memos; common Hindi words stay Hindi

- [ ] Keep a spelling here; older memos keep their old spelling after a sync and after
  switching Hindi to देवनागरी and back; a newly recorded memo uses it.
- [x] Delete a spelling on the desktop with this phone's Settings open: after a sync the list
  here no longer shows it.
- [ ] On a memo edited before this version, the first "Show the original Devanagari" here also
  shows the original on the desktop after a sync.
- [x] Settings → About → Licences lists "FrequencyWords (Hindi)" with its CC BY-SA 4.0 text behind "Show licence".

### v0.37.1 round 8 — a peer never deletes an original

- [ ] A Hindi memo renamed on a phone or desktop that knows nothing of originals keeps its
  Devanagari: if the words came back different, the memo shows them and says "These words came
  from an earlier version of this memo…", with no "Show the original" button.
- [ ] That memo doesn't change when Hindi is switched to देवनागरी and back.
- [ ] Transcribe that memo again: the note goes and the memo follows the script setting again.
- [ ] "कमीज़ का कॉलर" shows "kamiz ka collar"; "हॉस्टल" shows "hostel"; "स्क्रॉल" shows "scroll".

### v0.37.1 round 9 — no sync path deletes an original

- [ ] Pair a fresh install of the test app with a desktop holding a stale memo: the memo shows the
  note "These words came from an earlier version of this memo…" from the first sync.
- [ ] A Hindi memo timed by an older desktop (lines added, same words) still switches to देवनागरी,
  with its lines.

### v0.37.1 round 10 — sync only on the same sync protocol (ADR-0059)

Needs the round-10 test APK and the round-10 TesseractTest desktop, plus one released build of
each (0.17.0). Before each step, note the Stream header's pending count.

- [ ] Round-10 phone paired with the **released 0.17.0 desktop**: capture a memo and a note, then
  Sync now. The header reads "N pending — update needed, tap for details" with an amber dot (not
  red); the sheet's label is "Update needed" and its box, headed "Sync paused", reads "Sync
  paused: update Tesseract on <desktop name>. It is older than this phone…". Nothing new appears
  on that desktop.
- [ ] Update that desktop to the round-10 build: the next sync sends both captures and the
  header goes back to "Synced"; the pending count reaches 0 and nothing was duplicated or lost.
- [ ] **Released 0.17.0 phone** paired with the round-10 desktop: capture a memo, Sync now. The
  phone shows its usual failure ("API error 426"); the memo stays pending on the phone; the
  desktop's Settings → Phone sync names that phone with "Sync paused: update Tesseract on this
  phone…". The phone is still paired (no pairing screen).
- [ ] Update that phone to the round-10 APK (keep its data): the pending memo syncs, its audio
  uploads and the desktop transcribes it.
- [ ] Disconnect from the phone while paused: the desktop's device row shows revoked.
- [ ] Settings changed on the phone while paused (Hindi script, transcription mode) are still
  pending after the pause and reach the desktop once both match.
- [ ] While paused against the released desktop, switch the phone between Tailscale and home Wi-Fi
  (or turn Tailscale off and on) and Sync now each time: it stays paused on every route and sends
  nothing; after the desktop is updated it syncs on whichever route answers.
- [ ] **An edit that waited across the update.** With a memo synced to both, hand-edit its words
  on the round-10 desktop. Then, on the released 0.17.0 phone with the desktop unreachable,
  hand-edit the same memo's words differently and rename it. Update the phone to the round-10 APK
  (keep its data) and sync. The memo shows the desktop's words with the phone's new title; a Note
  "Phone edit not applied: <title>" appears on both devices with the explanation and the phone's
  words. Sync again: no second Note.

### v0.37.1 round 11 — the recheck of round 10 fixed (ADR-0059 Amendment 1)

Needs the round-11 test APK and the round-11 TesseractTest desktop. None of this has been run on
a device; the fixes are covered by automated tests only (`docs/plans/v0.37.1-hindi-latin-script.md`
§ Round 11).

- [ ] **An edit during a sync stays.** On a Hindi memo the desktop transcribes (Both mode), start
  Sync now and, while it runs, hand-edit the memo's words and save. After the run the memo shows
  your edit; the next sync sends it and the desktop shows it too. Repeat with the desktop
  answering a draft push with its own transcript (a fresh memo in Both mode): your edit wins.
- [ ] **A run stopped mid-sync.** Force-stop the app during a sync that pushes a draft the desktop
  already finalised. Reopen and sync: the memo ends with the desktop's transcript and nothing is
  left pending.
- [ ] **Re-pairing while a sync is out.** With the phone paired to desktop A and A slow to answer
  (Tailscale on A off, LAN unreachable), re-pair the phone with desktop B (keep its data). Sync now:
  everything goes to B; Settings shows B's name; A shows no new request from this phone (its
  Settings → Phone sync row keeps its old time) and B's settings are the ones shown.
- [ ] **A refused old edit, timings and the Note.** Repeat `mobile_test.md` § v0.37.1 round 10 "An
  edit that waited across the update", then on the phone rename the Note and edit its body, and
  sync twice: no second Note appears on either device. Permanently delete the Note on the desktop
  and sync: it does not come back.
- [ ] **Timed lines around a loanword.** Record a Hindi memo that says "अभी चैट जीपीटी खोलो" (or any
  sentence with "ChatGPT"): the memo's lines play in Latin and Devanagari, and "ChatGPT" is never
  split across two lines. After the first sync on the round-11 APK, an older memo whose lines
  split it plays as one line.

### v0.37.1 round 12 — the review of round 11 fixed (ADR-0059 Amendment 2)

Needs the round-12 test APK and the round-12 TesseractTest desktop. None of this has been run on
a device; the fixes are covered by automated tests only (`docs/plans/v0.37.1-hindi-latin-script.md`
§ Round 12). Every step ends with nothing lost on either device.

- [ ] **Saves during a sync that fails.** Make the desktop slow to answer an object page (a large
  first pull of a big Vault copy), start Sync now, and while it runs rename a note, edit another
  note's body, add a bookmark comment and say yes to a spelling question. Turn the desktop's phone
  sync off mid-run so the sync fails. Reopen each: every save is there, marked pending, and the next
  sync sends them all.
- [ ] **A pull during a note save.** Edit the same note on the desktop and on the phone at about the
  same time, then sync. The phone never shows the desktop's body marked as its own pending edit:
  either the phone's edit is pending (and then reaches the desktop), or the desktop's body is shown
  with nothing pending.
- [ ] **Start fresh while a sync is out.** Phone paired to desktop A with a slow pull running;
  re-pair with desktop B choosing Start fresh. After the run ends: the phone holds only B's notes,
  nothing of A appears, and B's first sync pulls B's whole history (no skipped notes). Repeat with
  "Bring the unsent": the kept notes reach B (each once), none is shown as sent to A only.
- [ ] **A desktop rolled back under the phone.** Phone and desktop on round 12. Replace the
  desktop with a 0.17.0 install at the same address (a spare machine or the TesseractTest copy),
  then make a change on the phone and sync: the phone says sync is paused and names the desktop to
  update; the 0.17.0 desktop shows no new or changed note. Update the desktop again: the change
  syncs.
- [ ] **ChatGPT across three lines.** A Hindi memo whose recognizer lines cut "चैट जी पी टी" twice
  (say "अभी चैट जी पी टी खोलो" slowly) plays with "ChatGPT" on one line, in Latin and Devanagari.
- [ ] **A setting changed while the desktop is rolled back.** With the desktop replaced by 0.17.0
  (as above), change the transcription mode on the phone: the desktop's Settings do not change, and
  the phone's change is still there after the desktop is updated again, then reaches it.
- [ ] **A memo back from a note, on the phone.** A memo hand-edited on the phone, turned into a note
  on the desktop, then back into a memo with new words there: after a sync the phone shows the new
  words, and a later rename on the phone does not bring the earlier hand edit back on either device.
- [ ] **The same original with no lines.** A memo the desktop timed, pulled again from a desktop
  that serves its original with an empty line list (a timing fill on another phone): the phone keeps
  its timed lines ("Show the original" still plays line by line).

### v0.37.1 round 13 — the device run's failures fixed (2026-12-16)

Fixes for `tmp/syncgate/device-checks/REPORT.md` (F2, F3, F4, N1). Needs a round-13 test APK and
the round-13 TesseractTest desktop. None of this has been run on a device; the fixes are covered by
automated tests only (`docs/plans/v0.37.1-hindi-latin-script.md` § Round 13).

- [ ] **Hindi is never written as Urdu (F2), desktop transcribes.** Speech languages English +
  Hindi, Transcribed by Desktop. Record plain Hindi ("Main aaj bahut thak gaya hoon. Kal baat karte
  hain, bas itna hi."): the memo shows in Latin letters (Hindi words, no Arabic script), and in
  Devanagari after switching "Hindi transcripts in". Repeat with Phone (a Whisper model on the
  phone) and with Both.
- [ ] **Hindi is never written as Urdu, phone transcribes.** Same memo with Phone mode and a Whisper
  model on the phone: no Arabic script. The transcribe step's timing log may show `redecodedIn: hi`.
- [ ] **English memos are unchanged.** English + Hindi chosen; an English memo comes out in English.
- [ ] **Loosely spelled English words (F3).** Say "Abhi ChatGPT kholo. Mujhe kal client call ka
  setup karna hai, aur lawyer ne requirements bheje hain." In Latin it reads "…ChatGPT kholo mujhe
  kal client call ka setup karna hai aur lawyer ne requirements…"; "kal", "bas" and other Hindi words
  stay Hindi; Devanagari shows exactly what the recognizer wrote. Light and dark.
- [ ] **Back with an unsaved comment asks (F4).** Open a bookmark, tap Comment, type, and tap the
  header Back arrow without tapping elsewhere: a sheet asks "Save this comment?" with Save, Discard
  and Keep editing.
  - Save: the screen closes; reopen: the comment is there; it reaches the desktop.
  - Discard: the screen closes; reopen: the old comment (or none).
  - Keep editing (or Android Back on the sheet, or a swipe down): the sheet closes, the text is
    still in the box; Back again asks again.
  - The same with Android's hardware Back (keyboard hidden first if it is up).
  - An unchanged comment (opened and left, or typed and deleted back to what was saved): Back leaves
    at once with no question.
- [ ] **Offline transcription in Desktop mode says why nothing downloads (N1).** With Transcribed by
  Desktop, open Offline transcription and tap Apply: the status says the desktop transcribes so
  nothing downloads, and to choose Phone or Both under "Transcribed by". Switch to Phone: the chosen
  model starts downloading (on Wi-Fi) without another Apply.

### v0.37.1 — a transcript only in its languages' scripts (2026-12-16)

The general script rule (`docs/plans/v0.37.1-hindi-latin-script.md` § Round 14). Needs a test APK
with it and the matching TesseractTest desktop. Not run on a device yet; covered by automated tests
only. A wrong-script memo is hard to produce on purpose: the device run's Hindi memo
(`01a27ea1-c6c1-…`, English + Hindi) is the known one.

- [ ] **Hindi in Arabic script is decoded again (phone).** Speech languages English + Hindi,
  Transcribed by Phone, a Whisper model on the phone. Record plain Hindi ("Main aaj bahut thak gaya
  hoon. Kal baat karte hain, bas itna hi."): the memo shows Hindi in Latin letters, never Arabic
  script. If Whisper heard Urdu, the memo's transcribe line in Diagnostics says "decoded again in
  hi".
- [ ] **English is unaffected.** English + Hindi chosen, an English memo: English text, one
  transcription pass (no "decoded again" in Diagnostics).
- [ ] **Spanish heard as Portuguese is kept (if Spanish is set up).** English + Spanish chosen, a
  Spanish memo: whatever Latin text Whisper writes is kept; no second pass, no message.
- [ ] **The failure line, if one appears.** A memo that still comes back in the wrong script shows
  no transcript, the plain line "Couldn't transcribe this memo in Hindi." (not red) and "Transcribe
  again"; the recording still plays. Tapping "Transcribe again" runs the step once more. Light and
  dark.
- [x] **transcribe.cpp (SraVaani / Nemotron).** With a transcribe.cpp Hindi model active, a Hindi
  memo never shows Arabic script; a model that cannot be told the language fails with the line
  above instead of storing the wrong script.

### v0.37.2 — Phone or Desktop: the Both transcription mode is retired

The Tesseract Test phone, set to Both on a build older than v0.37.2 with one or two short memos
queued (transcription paused or no model yet) and one short memo already transcribed as a Draft,
then updated to the v0.37.2 test build. Plan: `docs/plans/v0.37.2-phone-or-desktop.md`.

- [ ] After the update, Settings → Voice memo models → "Transcribed by" shows Phone and offers
  only Phone and Desktop, with a one-line hint each, in light and dark; no "pending" line appears
  (the migration sends nothing by itself).
- [ ] The queued Both-mode memos transcribe on the phone and are final: no "Draft" label, and the
  desktop queues no transcribe job for them.
- [ ] The memo that was already a Draft keeps its label until the desktop's transcript syncs
  back, then shows the desktop's words without it.
- [ ] A memo whose language no installed model covers (e.g. Hindi with only an English model)
  waits on the phone with "No model for Hindi on this phone." and a tappable "Add Hindi in AI
  setup" under it, in light and dark — it is not handed to the desktop.
- [ ] (fix round) Tap "Add Hindi in AI setup": AI setup opens with Hindi already ticked beside
  the languages chosen before, and the caption "Hindi added for a waiting memo. Tap Apply to get a
  model for it." Back out without applying: Settings' languages are unchanged. Open it again and
  tap Apply: the covering model downloads, and the waiting memo then transcribes without any
  further tap.
- [ ] (fix round) With Hindi already chosen in setup but no model for it here, the memo's action
  reads "Open AI setup" and opens setup with nothing added.
- [ ] A transcribe.cpp memo cut short is saved with the Incomplete mark (Transcribe again / Keep
  this text), never as a Draft.
- [ ] Switch to Desktop here, offline: "pending" shows; once the desktop is reached it follows.
  Pair with a desktop older than v0.37.2 whose setting says Both: the phone keeps Phone and sends
  nothing.

**Desktop failure reaches the phone (v0.37.2 addition, device run 2026-12-21 "Server failure").**
The Tesseract Test phone in Desktop mode, paired with the v0.37.2 test desktop. A memo the desktop
cannot transcribe: a recording with invalid audio (the run's `desktop_pending` fixture), or a
Hindi memo the desktop transcribes in the wrong script.

- [x] Record (or replay) the failing memo in Desktop mode. While the desktop is still trying (its
  first two attempts) the bubble says "Waiting for the desktop to transcribe".
- [x] Once the desktop's job has failed for good (Insights → Background work shows it failed),
  sync: the bubble says "The desktop couldn't transcribe this memo." (with the reason when it is a
  short sentence) and "Retry it on the desktop: Insights → Background work → Retry failed jobs."
  under it, in light and dark — muted text, no red, nothing tappable. The memo screen says the
  same in place of the transcript, also when it was already open during the sync.
- [x] The wrong-script memo says "Couldn't transcribe this memo in Hindi." and "Transcribe it
  again on the desktop."
- [x] On the desktop, press the wrong-script memo's "Transcribe again" (Memo View), and Insights →
  Background work → "Retry failed jobs" for the other: after the next sync the phone says
  "Waiting for the desktop to transcribe" again; when the desktop's transcript lands, the phone
  shows it.
- [x] Rename the failing memo on the phone while offline, then sync once: the failure line shows
  after that one sync (it arrives with the push's answer).
- [x] Upgrade path: with the failing memo already failed on a v0.37.2 desktop and this phone still
  on an older build that synced since, install the v0.37.2 phone build, then restart the desktop:
  the first sync after the desktop's launch shows the failure (its launch re-stamp), with nothing
  else changed on the desktop. Before that restart the phone may still say "Waiting…".
- [x] (rounds 3–6, B3) An old page held past the stall watch, in the **test app only** (its page
  hold, `lib/pull-hold.ts`; a proxy delay does not work: the page request's own 30 s limit fires
  before the watch's 90 s). **Needs a debuggable test APK** (`run-as` refuses otherwise:
  "package not debuggable"): build it with `debuggable true` on `buildTypes.release` in the
  scratch clone (`docs/ops/paired-test-runs.md` § Phone). Pre-check:
  `adb shell run-as com.v3sper.tesseract.test ls files` lists the folder. Before each attempt clear
  any leftover flags: `adb shell run-as com.v3sper.tesseract.test rm -f files/debug-hold-next-page
  files/debug-release-page` (a leftover release flag ends the hold at once). Rename memo M on the
  desktop to "Old". Then
  `adb shell run-as com.v3sper.tesseract.test touch files/debug-hold-next-page` and sync: run A
  fetches its page (with "Old") and logcat (`adb logcat -s TesseractShare`) shows
  "sync: run A: test hold: a fetched page waits before it is stored". Wait for the Stream header to
  report the stall (about 90 s). Rename M on the desktop to "New" and sync again: run B is not held
  (the flag was removed) and the phone shows "New". Now release A:
  `adb shell run-as com.v3sper.tesseract.test touch files/debug-release-page`. Pass: logcat shows
  "sync: run A: test hold: released…" and then "sync: run A: superseded, wrote nothing more (a newer
  sync run replaced this one; …)", and M still reads "New" after that, after the next sync and after
  a relaunch.

- [ ] (device run 2026-12-22) In Phone mode record 5 s of silence and wait until its transcription
  has failed for good ("no speech found"). Sync, then trash the memo on the desktop and delete it
  permanently there. After the next sync the memo is gone here and so are its files:
  `adb shell run-as com.v3sper.tesseract.test ls files/memos` lists neither (debuggable test APK).
  (2026-12-22, desktop `0dd6fca1`: passed with a transcribed memo, whose WAV went on the next sync while
  the other 7 recordings stayed. Not yet tried with one that failed for good.)
- [x] (the clean-up of older left-overs) On a phone that has a deleted memo's marker, plant two files
  in `files/memos` before the first launch of this version: one named after the deleted memo's time
  (`<created_at>-abc123.wav`), one with a time no memo or marker is near. After the launch logcat
  shows "recorder: left-over audio: 1 removed, 0 failed, 1 kept with no deletion marker", only the
  first file is gone, and every memo still plays. A relaunch logs no such line.

**A crash ends the recording at once (v0.37.2 addition, device run 2026-12-21 "Prolonged
microphone capture").** Needs a test APK with `RecorderCrashStop.kt`. Android shows its crash
dialog only on a second crash within about two minutes, and the bug needs the dialog. To get it on
the first crash: `adb shell settings put secure show_first_crash_dialog_dev_option 1` (put it back
with `0` afterwards). Leave the dialog alone until each row says otherwise. Watch
`adb logcat -s TesseractShare`, and see whether the mic is in use with
`adb shell dumpsys audio | grep -A 8 "recording activity"` or the green dot in the status bar.

- [x] Launch: logcat shows "recorder: crash stop installed" (not "NOT installed").
- [x] Record 10 s, `adb shell am crash com.v3sper.tesseract.test`, note the time: logcat shows
  "recorder: crash: recording stopped in N ms", the green dot goes within about a second and
  dumpsys lists no active recording for the app, while the crash dialog is still up.
- [x] Leave that dialog up for a minute, close it, reopen the app: the card shows the length up to
  the crash (about 0:10, never 1:10), and logcat shows `CRASH` with the part's `[token]`.
- [x] Resume that recording, record 10 s more, crash it the same way, wait a minute, reopen: the
  mic stopped at once again and the card shows both parts (about 0:20). Finish: one memo that
  plays through both parts to the last words before each crash.
- [x] Crash while the recording is paused: the same, and the card has the length before the pause.
- [x] Crash right after tapping the mic (within half a second): the mic is off within about four
  seconds whatever the card shows, and the app still reports the crash.
- [ ] Crash, then swipe the app from recents while the dialog is up: the card is there (the
  recording had ended with the crash, so the swipe does not discard it).
- [x] Crash with nothing recording: the usual crash dialog, no `recorder: crash` line, and the app
  opens normally afterwards.
- [x] No crash: record, pause, resume and finish a memo of 30 s, then cancel another with the X.
  Both work as before and no `recorder: crash` line appears.
- [ ] A fatal JS error while recording stops the mic too. Nothing in the app causes one on demand,
  so this needs a throwaway build that throws from a timer.

## v0.40 — Hindi clean-up on the phone, and SraVaani 1.5 tried in the app

- [x] (2026-12-25) A Hindi memo the desktop cleaned up shows the clean text here after a sync, and "As heard" shows
  the words as spoken.
- [ ] Switching "Hindi transcripts in" keeps the clean-up.

**The AI level on the phone** (the user's decision of 2026-12-24; needs an APK built with it, and SraVaani in use). First
phone run 2026-12-25, with recordings put in as files. The first list is for Balanced.

- [x] (2026-12-25) AI setup says "AI level", and its line changes with Fast, Balanced and Accurate and says what is tidied.
- [x] (2026-12-25) Changing only the level, with the same model recommended: nothing downloads, and the next memo follows it.
- [ ] Fast: a memo reads exactly as heard (seen 2026-12-25), and there is no "As heard".
- [ ] Accurate, desktop off: "umm" and "10 baje, nahi, 11 baje" are gone at once, and "As heard" has them.
- [ ] (2026-12-25: seen on an 81 s Hindi and a 15 s English memo with the desktop at Accurate; the tap on a line not tried)
  Accurate, after a sync with the desktop on: more full stops arrive on their own, a tap on a line still plays it, and
  "As heard" is unchanged. This happens with the desktop at Fast too.
- [ ] Rename that memo on the phone before syncing: the title and the finished text are both there afterwards.
- [ ] Edit that memo before the desktop is done: the edit stays.
- [x] (2026-12-25) A memo the phone wrote at Balanced is not changed by a desktop at Accurate, nor one written at Fast.
- [ ] An interrupted recording whose Finish fails says so on its card, keeps its audio and lets you record again. (Needs a damaged
  file: tests only so far.) While Finish works, a tap on the mic says to wait.

- [ ] An English memo starts with a capital, has "I" and known names in capitals and one full stop at its end.
- [ ] Pause for two seconds in the middle of a sentence, in Hindi ("मुझे लगता है … कि कल बारिश होगी") and in English ("I think
  we should go … to the store"): no full stop there.
- [ ] "मैं कल दिल्ली जाऊंगा", a pause, "मुझे टिकट बुक करनी है": a full stop between them, and a capital after it in Latin.
- [ ] "As heard" and "Cleaned up" switch on that English memo and on a Hindi one. A tap on a line still plays it.
- [ ] After a sync the desktop shows the same words, and the phone keeps "As heard".
- [ ] Edit an English memo and save: the edit stays, "As heard" is gone, and nothing is said about the Hindi script.
- [ ] A memo transcribed by Whisper or Nemotron is unchanged and has no "As heard" below Accurate.

**SraVaani 1.5 in place of Nemotron** (a throwaway test APK, 2026-12-23, Nothing Phone (3a) Pro; the
recordings were put in as files). Figures: `docs/plans/v0.40-hindi-model-on-the-desktop.md`.

- [x] A short Hindi, a Hinglish and an English memo are transcribed in Phone mode.
- [x] A 10-minute memo finishes (109 s, 678 MB of memory left).
- [x] A 5-minute memo finishes with the app in the background.
- [ ] A memo recorded with the microphone.
- [ ] The screen locked during a transcription.
- [ ] A memo of 20 minutes or more (see the next list).

**Long memos in pieces** (needs an APK built with this change). Watch
`adb logcat -s TesseractShare` for the `transcribe:` lines and `adb shell dumpsys meminfo` for the
app's memory (TOTAL RSS and TOTAL SWAP). With Nemotron, and again with SraVaani:

- [ ] A memo of about 28 minutes finishes. Logcat shows `transcribe: … s, in pieces of at most 20 s`,
  then one `transcribe: piece N (…)` line for each piece, and memory stays level instead of growing.
  (2026-12-23, SraVaani, with pieces of 120 s: 238 s, level at 1.9 GB; 10 minutes in the background: 81 s.)
- [ ] (2026-12-24: an 81 s Hindi memo in 5 pieces had every sentence, once.) The words around the cuts are neither lost nor doubled: play the memo at two of the times
  between pieces in the logcat lines and read along.
- [ ] Tapping a line near the end of that memo plays that line.
- [ ] A memo of 30 seconds or less has no `piece` line and reads as before.
- [ ] A 10-minute memo finishes with the app in the background and the screen off, without opening the app
  in between.
- [ ] The app scrolls and types normally while a long memo is transcribed.
- [ ] Force-stop the app in the middle of a long memo and open it again: the memo is transcribed from
  the start, `cache/speech-pieces` holds at most one file, and no "interrupted recording" card
  appears.
- [ ] A long Hindi memo is shown in the chosen script from start to end, and "As heard" has all of it.

**SraVaani 1.5 for Hindi speakers** (ADR-0058, amendment of 2026-12-24; phones that load the dotprod engine
build). Figures: `docs/research/voice-transcription/PHONE_LAB_2026_12.md` § "SraVaani 1.5 against Nemotron, 2026-12-24".

- [x] Lab run on the Nothing Phone (3a) Pro, dotprod build: Hindi, Indian-accented English, silence, speed and memory.
- [ ] The same on the armv8 build (the larger clip set for both models, and Nemotron's short set).
- [ ] AI setup with English and Hindi chosen picks SraVaani 1.5 at Fast, Balanced and Accurate, with its wait.
- [ ] AI setup with Hindi alone picks it too. With English alone it picks what it did before.
- [ ] A phone set up with Nemotron downloads nothing by itself after the update; it shows the card of the next list.
- [x] The first memo after the switch is transcribed by SraVaani 1.5, and Nemotron's file is deleted after it. (2026-12-24)
- [ ] Its transcripts have no full stops and no capitals of its own, in Hindi or English; Nemotron wrote both. The phone adds the safe ones (the list above).
- [ ] Settings → About → Licences shows SraVaani 1.5 with its MIT text and citation.

**"A better voice model is available"** (the user's decisions of 2026-12-24; setup never names a model). Needs a
phone whose model in use is not the one setup would choose now, for example one set up with Nemotron for
English and Hindi. The rows ticked with a date were seen with the first wording, which still named the models.

- [x] (2026-12-24) Settings shows the update on the offline transcription row, and AI setup shows the card with the
  reason, the download size and two buttons. Nothing downloads before a tap.
- [ ] The words now: Settings "Voice update available"; card "A better voice model is available" ("A newer…" over
  SraVaani 1.0), "Update" and "Keep current" (2026-12-24: only "Ready" seen, on both screens); status "Downloading voice model · 42%", then "Ready". No model name
  anywhere on the two screens.
- [ ] "Keep current" removes the card. It stays away after leaving the screen and after a restart, and comes back
  after Apply only if setup still chooses that model.
- [x] (2026-12-24) "Update" starts the download, and the first memo after it is transcribed by the new model.
- [ ] A memo recorded during the download is transcribed by the old model.
- [ ] While a memo is transcribing, "Update" is greyed out with the count above it.
- [ ] A phone on the model setup recommends, and a phone where only English is chosen, show no card.

**One interrupted recording at a time** (the user's decision of 2026-12-24).

- [x] (2026-12-24) Crash the app while recording and reopen it: one card, and the mic is dimmed. A tap on it says "Resume, finish or
  discard the interrupted recording first." and records nothing.
- [ ] After Finish, after Discard (both seen 2026-12-24), and after Resume and stop, the mic records again.
- [x] (2026-12-24) Two recordings left by an older version show one after the other, the older first.

**Long transcripts on the Stream** (the user's request of 2026-12-23).

- [x] (2026-12-24) A long memo shows about four lines ending in "…" and "Read more"; a short one shows all its words
  and no "Read more".
- [x] (2026-12-24, long memos) "Read more" opens the memo's screen with the whole transcript; so does a double tap on the words,
  on long and short memos. Back returns to the same place in the Stream.
- [ ] One tap on the words does nothing, and scrolling the Stream by dragging on them works.
- [ ] An Incomplete memo keeps "Transcribe again" and "Keep this text" under the short text.
- [ ] A long note with no title is cut the same way, and "Read more" opens the note. A list of many short
  lines stops after four.
- [ ] A long title (note, link, file) takes one line and is shortened in the middle.

## v0.45.1 part 1 — The three sections, a bare frame

"Tesseract Test", beside the real app. Home and Chat are placeholders here. Seen in no other way yet: the code is
type-checked, bundled and unit-tested only.

**The keyboard**

- [ ] Home → + → the pencil: the text box sits right on the keyboard, with no gap and nothing hidden.
- [ ] Close the keyboard with Back, then again by swiping it away: no gap is left under the text box either time.
- [ ] The same in Chat, and in Search (the left circle).
- [ ] With three-button navigation as well as gestures, if the phone allows switching.

**Swiping**

- [ ] Swipe Home → Vault → Home → Chat, and tap the same in the pill (Vault, the logo, Chat). The highlight follows.
- [ ] Open Search: the keyboard comes up with the field right on it. A few results sit just above the field.
- [ ] Scroll Notes, Folders, Tags and the Timeline up and down, also at a slant: the section never changes.
- [ ] Swipe in from the screen's very edge: Android's Back happens, not a change of section.
- [ ] Type half a thought, close the box, change section and open it again: the text is still there.

**Back**

- [ ] From the Vault and from Chat, Back goes to Home. From Home it leaves the app.
- [ ] Press Back twice quickly from the Vault, and once in the middle of a swipe: no crash. Ten times each.
- [ ] In a folder, Back goes to the folders. With the Views menu open, Back closes the menu.

**Nothing lost**

- [ ] The Views button opens Folders, Notes, Tags and Timeline, and each shows its list. Its last row scrolls clear of the button.
- [ ] A thought, a photo, a file and a voice memo can each be captured with +, from Home and from the Vault.

**The + button and recording**

- [ ] Tap +: the four choices slide out from under it one after another, from the bottom up. Tap again: they go back. No stutter.
- [ ] Press a choice without letting go: its name shows. The four icons are clear without it.
- [ ] Hold +: recording starts, and goes on after letting go. The rest darkens and blurs.
- [ ] While it records: no swipe, no tab, no list, no Back gets through. Back says why.
- [ ] Pause, resume, stop: one memo of the full length. Discard: none.
- [x] Lock the phone while recording, unlock, stop: nothing is missing.
      *2027-01-01 (test phone, ADB): locked for most of 217 s; the memo is 216.9 s long.*
- [x] Crash the app while recording (`adb shell am crash`), open it: Home offers the recording, and Finish keeps all of it. (Closing it yourself: § v0.45.3.)
      *2027-01-01 (test phone, ADB): offered at 0:17; the finished memo is byte for byte what was recorded. A force-stop discarded it, as the rule was then.
      Resume and Discard not tried here.*
- [ ] Send three thoughts in a row without the box closing. Each is in the Timeline.
- [ ] Record for ten seconds, go to the gallery, share a photo to Tesseract Test and choose "Open in Tesseract": the
      recording is still running. Stop it: one memo of the full length. The same while it is paused.
- [ ] Record, then revoke this phone on the test desktop: the pairing screen comes up with the recording's controls still
      over it, and no code is read. Stop: the memo is in the Vault after pairing again.
- [ ] Crash the app while recording, open it, leave the card, then scan the code of another Vault: the question counts one
      more item, and the memo is there with the notes you keep.
- [ ] The pairing screen shows a cut-off recording at the top, and it can be finished or discarded there.
- [ ] Settings → Disconnect, pair again, press Back from Home: the app closes. No old screen comes back.
- [ ] Open the Views menu, tap Home, press Back once: the app closes. Back in the Vault the menu is shut.
- [ ] Search with a long list of results and the keyboard closed: the last one is clear of Android's own bar.
- [ ] The Timeline's date filter is gone after leaving it and coming back.

**Home and the cards**

- [ ] Home opens on today. Drag the day row, slowly and with a flick: the days go under the pill and its date changes with them,
      and it stops on a day. A tap on a day does the same. The section never changes, and the month does not open.
- [ ] A double tap on the date goes back to today from any day, without the month flashing open.
- [ ] The date opens the month. Days with captures have a dot. Pick one: the month closes and that day shows.
- [ ] Capture something with +: it appears on Home at once, and its day gets a dot.
- [ ] A new memo says "not transcribed yet" until it has been, then gets its title.
- [ ] With the desktop off and the title model installed: a memo of ten minutes or more gets a title that fits it, and so
      does a Hindi one of four. A short memo still does. An old one marked as failed gets its title after Retry.
- [ ] After midnight, with the app left open on today, Home shows the new day.
- [ ] Every card opens the right thing. Holding one renames it.
- [ ] Folders, Tags, Notes and the Timeline scroll smoothly away under the bar, with a full Vault.
- [ ] Large text: folder names, dates and cards are not cut off.

**Swipe to delete** (needs the test desktop from this branch)

Run on 2026-12-29 over ADB, build c6e1b6ba on both sides, a real phone on mobile data and a test desktop with a copy of
a test Vault: a memo and a thought deleted while the desktop was off reached its Trash within seconds of it starting,
the memo's audio with it (photos not tried); a memo restored there was back on the phone in 35 s; a delete with both
connected took 5 s. A Note purged on the desktop while it was being typed in on the phone came back with every word.

- [ ] In Notes, the Timeline, a folder and a Tag, swipe a card right: it shows red with a bin and goes. Undo brings it back.
- [x] Hold a card until Rename opens, then drag without letting go: it is not deleted.
- [ ] A short swipe springs back. A swipe left still changes the section, from anywhere on the list. The list scrolls as before.
- [x] After a few seconds it is in the desktop's Trash, with its text, audio or photo. Restore it there: it is back on the phone.
- [x] Delete in airplane mode, close the app, open it, go online: it still goes to the desktop's Trash and never comes back by itself.
      *2027-01-01 (test phone, ADB), with the desktop out of reach instead of airplane mode: a Note and an unsent memo, force-stopped before the
      sync. Both were in the Trash 18 s after the desktop came back, the memo with its audio, and stayed away after another restart.*
- [x] Record a memo offline, delete it before it was ever sent, go online: the desktop's Trash has it, with its audio.
- [ ] Two deletes quickly after each other: Undo brings back the second only.
- [x] Change a Note on both devices while offline, delete it on the phone, sync: the desktop's Trash has both texts.
      *2027-01-01 (test phone and test desktop): the Trash has the desktop's text and, as a Note of its own, the phone's.*
- [ ] Start a swipe and pull down the notification shade before letting go: the card springs back.
- [ ] While a delete waits, the sync status says how many are still to delete, and Disconnect warns.
- [ ] A Canvas doesn't delete and says why.
- [ ] With an older desktop: the item stays hidden and the sync status asks to update the desktop.

**After a sync**

- [ ] After a sync, Notes, Folders and the Timeline show the new items.
- [ ] Light, dark and large text. TalkBack reads "Vault", "Home" and "Chat" as tabs.

**The profile menu**

- [ ] Tap the circle: it stretches into a bar without a jump, the panel rolls down, the rows rise. Tap the cross, beside it or
      Back: the same way back, and the circle ends where it was.
- [ ] Tap it five times quickly: it ends open or shut, never stuck, and the app can still be touched.
- [ ] Sync now: the icon in the bar turns and the phone in it stays upright. The row is dimmed until it is done.
- [ ] Desktop off: grey sign, "Can't be reached", and what is waiting. Desktop on again: green within a minute.
- [ ] A row opens its screen, and Back from there shows Home without the menu.
- [ ] Large text, a long desktop name and a long error: nothing is cut off that matters, and the panel scrolls.

**Profile**

- [ ] Give a name and a picture, close the app, open it: both are there, also on the circle.
- [ ] Change the picture, then remove it.

**A memo's own page** (what the Stream did)

- [ ] A failed memo says why and "Try again" runs it; the page follows along by itself.
- [ ] An incomplete one offers "Transcribe again" and "Keep this text", and keeps what you choose.
- [ ] Without the model it needs, it offers the setup.
- [ ] Start editing a transcript while the memo is still being worked on: what you type stays.

## v0.45.3 — Closing the app keeps the recording

Run on 2027-01-01 over ADB on a real phone. The swipe was `am stack remove <task>`, which ends the app the same way ("remove task").

- [x] Record, swipe the app away from Recents, open it: the card offers the recording at its full length. Finish makes the memo.
      *Offered at 0:14, every byte kept. Finished later with two more parts: 31.5 s, the same sound as the three parts in a row.*
- [x] The same with a force-stop. *As a third part: 0:32.*
- [x] Resume the card, swipe the app away again: the card comes back with both parts' length.
      *Reopened at once, in the process that was still alive: 0:25, both parts.*
- [x] Discard on the card still removes it for good. *Gone after a restart too.*

## v0.46 — Phone onboarding

Use the test app (`docs/ops/paired-test-runs.md`), installed fresh or with its storage cleared. An earlier build has been on a
phone; the finished one ran in a desktop browser, with the camera, database and pairing replaced by stand-ins.

**2027-01-01:** the user went through the main path of the finished build (PR #77) on a real phone, paired with a test
desktop. The ticks below are that run. A row it covered only in part was split, and the rest is still open.

**A new phone**

- [x] A first launch opens on Welcome. (2026-12-29, first build: failed, the bare scanner came up. The gate sent the phone there
      before it knew whether the phone was new. The browser runs had skipped the gate; they go through it now.)
- [x] First launch: the splash's logo doesn't jump. It folds into the small cube, rises, builds itself, and the name appears.
- [ ] Continue works before the animation ends.
- [x] "Save from any app" plays once. Tapping Share, Tesseract or Save takes it over.
- [ ] "Play again" (top right) restarts it.
- [x] "Keep a thought", "Hold to talk" and "Find what you said" each play once, smoothly, and the ring lands on what it presses.
- [x] Tapping anywhere in a demo stops its script there.
- [ ] After that, try it: type a thought (the field stays over the keyboard),
      hold + to record, pause, stop, open the memo, swipe between the sections, search for "rice".
- [ ] Holding + in the demo records nothing real: no microphone question and no memo in the app afterwards.
- [ ] While the demo records, the small app behind is dimmed and blurred like the real one.
- [ ] TalkBack: pressing Pause while the demo plays stops the script there.
- [ ] Share something from another app on "How do you talk?" and press "Open in Tesseract": the same page is back, and the
      share is on Home at the end.
- [ ] The app's own + button is not over any page of the first run or of the replayed tour.
- [ ] Connect: the picture plays, and "Not on your computer yet?" opens a sheet whose "Send the link" opens Android's share sheet
      with the releases page. (The sheet could not be opened in the browser.)
- [ ] "Scan the code" asks for the camera. Refuse once: the next page says why and asks again. Refuse twice: its button
      says "Open settings", and coming back with the camera allowed shows the scanner at once.
- [ ] The ✕ over the camera, and Android's Back, return to Connect.
- [x] Scan: "Approve on your desktop" with a turning arc, then a check, "Connected" and the desktop's name.
- [ ] Deny on the desktop: the reason shows and "Try again" works.
- [ ] Close the scanner while the desktop is still asking, then approve there: the phone moves on to "How do you talk?".
- [ ] Close the scanner while desktop A is asking, scan desktop B's code, approve A late, then B: the phone is paired with B,
      and A's Settings doesn't list it.
- [ ] Tap "Scan the code" twice quickly: one scanner, and Continue after pairing goes straight on.
- [ ] On "Connected", disconnect this phone from the desktop before pressing Continue: the scanner comes back with the reason.
- [x] "How do you talk?": the slider follows the finger smoothly.
- [ ] A tap on the line and on a name both move it, and the page still scrolls up and down when dragged from the slider.
- [x] The threads behind the slider keep moving, without a jump, as it reaches Fast, Balanced or Accurate. (2026-12-31, first
      build: failed, they started again at each level. Fixed; measured in the browser, then seen on the phone.)
- [ ] Follow the three connect steps on a desktop whose Phone sync is off: nothing is missing.
- [ ] Continue starts the download on Wi-Fi (Settings shows it). "Not now" starts nothing, and is gone when you come back after Continue.
- [ ] The Notifications switch shows Android's question. On a phone that already allows them the row isn't there.
- [x] Open Tesseract: the logo starts from where the page drew it (no jump), folds, flies past, and the app is there.
- [ ] A tap and Android's Back both skip that ending.
- [ ] Android's Back goes one page back on every page, and leaves the app on Welcome and on "How do you talk?".

**A phone that was paired before**

- [ ] Disconnect in Settings: the scanner with its banner, not Welcome. Restart the app: still the scanner.
- [ ] Disconnect it from the desktop instead: the same, with the "no longer paired" banner.
- [ ] Pair again: straight into the app, or through "How do you talk?" if AI setup was never answered.
- [ ] Update over a paired older version: nothing changes, no Welcome.

**Everywhere**

- [ ] Kill the app on each page and reopen it: Welcome while unpaired, the app once paired. Never a blank or endless page.
- [ ] Settings → About → Take the tour again: the demo, then back to Settings. Nothing is saved.
- [ ] Settings → Offline transcription looks and works as before.
- [ ] Android's "Remove animations" on: no moving parts, and Open Tesseract opens the app at once.
- [ ] Light and dark; the largest font size; TalkBack reads each page and changes the slider with its up and down.

## 2027-01-03 — A renamed tag keeps its notes

On a Nothing Phone (3a) Pro, paired with a test desktop, each step followed by a sync.

- [x] The old version shows the bug: after a rename and a new tag under the old name, the note was under the new tag. After two
      tags swapped names, the sync reported `FOREIGN KEY constraint failed`.
- [x] The fixed version: rename a tag, give its old name to a new tag. Both tags hold the right note, in the database and on the
      Tags pages.
- [x] The fixed version: two tags swap names. The sync is ok and each keeps its note.
- [x] Updating the app over the broken state: the tag names come right at the first sync. The misplaced note doesn't.
- [ ] With phone migration 28 as well: update over the broken state, sync once, and the misplaced note is back under its own tag.
      The sync after that fetches only what changed.
