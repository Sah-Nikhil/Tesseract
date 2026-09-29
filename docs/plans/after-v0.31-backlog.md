# After v0.31: what is in flight, proposed, waiting or unchecked

A dated note (2026-09-30) collecting everything the v0.31.1–v0.31.3 sessions (2026-09-28 → 30)
raised as an issue or as work for later, so none of it lives only in a chat. The canonical lists
stay where they are: bugs in `docs/records/KNOWN_ISSUES.md`, unbuilt work in `WHATS_LEFT.md`,
progress in `ROADMAP.md`. This page points into them; when an item is done or decided, update the
source and strike it here.

## 1. In progress, and built since this note was written

| Item | Plan | State |
|---|---|---|
| **v0.31.3** A bookmark is tagged from what its page said: wait for the preview, store the page's description, embed and tag with the comment, treat error-page titles as none | [v0.31.3-bookmark-page-details.md](v0.31.3-bookmark-page-details.md) | Built 2026-09-30, checked on the test desktop (`user_test.md` § v0.31.3) |
| **v0.31.7** Three small search fixes | [v0.31.7-search-small-fixes.md](v0.31.7-search-small-fixes.md) | Built 2026-09-30; desktop checked live, phone pending (`mobile_test.md` § v0.31.7) |

## 2. Built, waiting for a phone

A test APK (`build-v0312-test.sh`, run by the user in WSL) carries everything below. The first
run stopped at the script's own version check (it used `require.resolve` on a package that hides
its `package.json`); the check was fixed, the patch regenerated and verified to apply. After a
successful build: commit the regenerated `bun.lock` (whisper.rn 0.6.0 → 0.7.4 plus the patch
entry), install the APK over the test app, and work through:

- **v0.31.2** (`mobile_test.md` § v0.31.2): short memos much faster with "10s window" in
  Pipeline timings; 10–14 s memos keep their last words; longer memos unchanged; shared short
  voice notes; silent memo still fails; no repeated sentences.
- **v0.31.1 second round** (`mobile_test.md` § v0.31.1, the unticked boxes): recorder errors as
  toasts; the sync dot opens the sync sheet; offline sync fails in ~10 s; a retrying row keeps its
  reason; "N more queued" grows mid-drain; the Timeline pages past 100; a re-pair shows no stale
  "Sync failed"; no recording service left after a recording with notifications denied; Back closes
  a sheet; the Timeline filter resets on leaving the tab; a desktop title survives the phone's
  draft; no audio players until Play; the queue step deadline; the sync sheet's single count.
- Also still open from the phone runs: the six views that glow with `elevation` need a look on
  the phone (KNOWN_ISSUES "Six other views still glow with `elevation`").

## 3. Proposed, waiting for the user's go

| Plan | What | Headline numbers |
|---|---|---|
| [v0.31.4-tags-that-fit.md](v0.31.4-tags-that-fit.md) | Gate AI tags on a per-Object similarity margin, cap 3, Collection hint from non-AI tags, one name per tag, then Rebuild AI tags | Real Vault: 32% of AI tags unrelated; the margin at 0.08 keeps 74/89 good, drops 43/57 bad |
| [v0.31.5-summaries-from-what-was-written.md](v0.31.5-summaries-from-what-was-written.md) | No summary for ≤12 words; a grounded prompt; discard summaries that invent; tag from the text | 5 of 55 summaries longer than their note; all 3 short desktop notes got invented summaries |
| [v0.31.6-whisper-in-pieces.md](v0.31.6-whisper-in-pieces.md) | Cut long memos at real pauses into ≤29.5 s pieces | ~1.5× on 4 of 5 real memos; about a third of total transcription time if it holds |

## 4. Planned earlier, and this run made the case stronger

- **v0.23 — the phone drafts only a title** ([plan](v0.23-mobile-draft-is-a-title.md)). The phone
  was killed for low memory three times on 2026-09-29 (3.4–3.7 GB resident, at the
  transcribe-to-draft hand-off and with the screen off), and one draft ran at 0.1 tokens/s for
  13 minutes. Whisper is already released before drafting starts, so it is the 1.83 GB drafting
  model. KNOWN_ISSUES "Mobile: Android killed the queue for memory…", "…drafting ran at 0.1
  tokens/s…".
- **v0.29 — hand a memo to the desktop** ([plan](v0.29-the-handoff.md)). The user asked for it on
  2026-09-29: select queued memos, pause them on the phone and let the desktop transcribe them.
- Unchanged: v0.17.1, v0.21.5, v0.22 (see `WHATS_LEFT.md` § Planned, not started).

## 5. Decisions waiting on the user

| Question | Where it is recorded | Recommendation |
|---|---|---|
| The installer and uninstaller kill any running `desktop.exe`, including other apps with that name | KNOWN_ISSUES § v0.30.2 ("`mainBinaryName`") | Rename the binary; changes install paths, so plan it with a release |
| `--accent-subtle` equals `--secondary` in dark mode | KNOWN_ISSUES "The shared-palette collision itself" | Separate them in `tokens.ts` before any new "tinted vs neutral" surface |
| Android 7 (API 24–25) still shows the old green launcher icon | KNOWN_ISSUES "API 24–25 still shows the green launcher icon" | Drop API 24–25, or add a webp encoder to `bun run brand` |
| A paused recording (and a recording) has no time limit | KNOWN_ISSUES "Pause has no time limit, and neither does recording" | Warn, then finalise after a long pause |
| X on a recording deletes it with no confirmation or toast | KNOWN_ISSUES "A discarded recording is silent" | Confirm above a length (e.g. 30 s), or an undo toast |
| Tapping a Tag in the phone's Browse does nothing | KNOWN_ISSUES "Tapping a Tag in Browse still does nothing" | Needs tag membership on the phone; decide if it matters |
| A new card placed from the Inbox toolbar can land inside a box and be filed into it (seen 2026-09-29: two test bookmarks filed into "Takyon") | `apps/desktop/CLAUDE.md` § Canvases (the TypeScript spiral ignores boxes) | Make `useSpawnPoint` avoid box frames, as `freeBoxSpot` and the Rust spiral do |
| Fetch descriptions for bookmarks saved before v0.31.3 | v0.31.3 plan § Out | Only with the user's OK: it re-sends every saved URL to the network |
| Run "Rebuild AI tags" on the real Vault after v0.31.4 | v0.31.4 plan | The user does it by hand, after reading the test Vault's result |

## 6. Watch items (not bugs yet)

- **Sync's `DBSCAN_EPS` 0.70** chains 113 near-identical test notes into one group on the
  192-Object test Vault; fine on the real Vault. Re-check as the real Vault grows
  (KNOWN_ISSUES "Sync put Goal Setting and Power Rangers in one box").
- **Search's `NULL_QUERY_MARGIN` 0.065** sits close to gibberish's best 0.058; re-sweep both
  when the Vault has grown (`search/mod.rs`, the constant's doc comment).
- **The two apps transcribe long audio differently**: the desktop passes `-mc 0`, the phone
  doesn't (`apps/desktop/src-tauri/CLAUDE.md`, `whisper_args`).
- **Page descriptions can be site boilerplate** (v0.31.3 risk).

## 7. Still unchecked by anyone (needs the user, hardware or a real Vault)

- The installer, end to end (never run for a test build, by design).
- Launch at login after a real reboot (`user_test.md` § v0.19.7 steps 10–12).
- A phone scanning a fresh pairing code (camera).
- Backup to a USB drive in the app (§ v0.30.11).
- "Retry all failed" on the real Vault's four stuck memos (`mobile_test.md` § v0.26 §4).
- The phone's failure paths: a model deleted mid-queue, a memo whose WAV is gone.
- Battery drain on battery power (the phone was charging during the runs).

## 8. Cleanup waiting for the user's permission

Nothing here has been deleted; each needs a yes.

| What | Where | Note |
|---|---|---|
| Copies of the **real Vault's database** | the v0.31.1 job's `tmp\tune\realcopy\`, `tmp\testvault\` | Private data; removed with the job, or sooner on request |
| WAV copies of the user's **real voice memos** | the job's `tmp\actx2\` | Private; made for the Whisper measurements |
| The TesseractTest desktop's data and build | `%APPDATA%\com.v3sper.tesseract.v031test`, `D:\cargo-target-v031test`, `D:\TesseractTest-ai` (hard links) | Deleting a hard link leaves the real file |
| An empty folder | `D:\TesseractTest-ai\bin\whisper.hidden-0929` | From a failure-path test |
| A startup-approval flag | `HKCU\…\Explorer\StartupApproved\Run\TesseractTest` | Left by the autostart plugin after switching off; harmless |
| Test files on the phone | `/sdcard/Pictures/V031Test/`, `/sdcard/Music/V031Test/`, `/sdcard/Download/` | And the "Tesseract Test" app itself |
| A patch nothing uses | `patches/@siteed%2Faudio-studio@3.2.0.patch` (tracked) | Its `patchedDependencies` entry was removed on 2026-09-24; 3.2.1 ships the fix |

## 9. Process lessons (written into `docs/ops/paired-test-runs.md`)

- A scripted tap opened one of the user's WhatsApp chats (a heads-up notification appeared at the
  moment of the tap). Every phone input now waits for a quiet notification shade and checks the
  foreground app first.
- An agent tried to dismiss the phone's lock screen after waking it; the permission check refused.
  Never attempt it; wait for the user.
- The test desktop's startup kills model servers started from its AI folder; don't restart it
  while a measurement runs.
