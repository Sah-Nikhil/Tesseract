# After v0.31: what is in flight, proposed, waiting or unchecked

A dated note (2026-09-30) collecting everything the v0.31.1–v0.31.3 sessions (2026-09-28 → 30)
raised as an issue or as work for later, so none of it lives only in a chat. The canonical lists
stay where they are: bugs in `docs/records/KNOWN_ISSUES.md`, unbuilt work in `WHATS_LEFT.md`,
progress in `ROADMAP.md`. This page points into them; when an item is done or decided, update the
source and strike it here.

## 0a. Audit, 2026-10-09

Four read-only passes checked every plan and ROADMAP section against the code. Everything the
docs call built is in the code. What is unbuilt, including §3's v0.31.5, v0.31.6 and v0.31.4
changes 5–7 (none built, on no branch), and three items listed nowhere before (v0.7's
`collection_suggestion` Insight, the phone's Insights feed, two leftover phone stubs), is now one
table in `WHATS_LEFT.md` § "Left to build", with a **Build?** column for the user's yes/no.

## 0. Update, 2026-10-02

Since this note: v0.31.8 to v0.31.15 were built and checked on a test phone and the test
desktop (`WHATS_LEFT.md` § "Built recently"; `ROADMAP.md` per version). That answers §2's
offline-sync failure (v0.31.8), the idle ExoPlayers (v0.31.9) and the looping 10 s window
(v0.31.10 drafts), and adds the Attach button (v0.31.13), the stalled-sync watch (v0.31.14),
Disconnect warnings and the other-Vault question (v0.31.15, ADR-0051). Still open from these
runs: the orphaned-recording recovery and a revoked phone with an upload in flight (both
v0.31.12), a fresh install's first pairing, and the download fix on a slow link. Everything in
§3–§6 below is unchanged; §8 gained the items marked 2026-10-02.

## 1. In progress, and built since this note was written

| Item | Plan | State |
|---|---|---|
| **v0.31.3** A bookmark is tagged from what its page said: wait for the preview, store the page's description, embed and tag with the comment, treat error-page titles as none | [v0.31.3-bookmark-page-details.md](v0.31.3-bookmark-page-details.md) | Built 2026-09-30, checked on the test desktop (`user_test.md` § v0.31.3) |
| **v0.31.7** Three small search fixes | [v0.31.7-search-small-fixes.md](v0.31.7-search-small-fixes.md) | Built 2026-09-30; desktop checked live, phone checked 2026-09-30 (`mobile_test.md` § v0.31.7, all three pass) |

## 2. Checked on a phone 2026-09-30: what passed and what didn't

The test APK built 2026-09-30 02:14 (`build-v0312-test.sh`) ran on the paired test phone.
Results: `mobile_test.md` § v0.31.1 (Run 2), § v0.31.2 and § v0.31.7 (Run 1); the failures are in
KNOWN_ISSUES § "2026-09-30 phone run". The regenerated `bun.lock` the APK was built with
(whisper.rn 0.6.0 → 0.7.4, the patch entry, workspace versions, two small Expo bumps) is still to
be committed.

- **v0.31.2**: five of six boxes pass (10 s window: 14.9 s of compute for a 5 s memo against
  46.3 s on the full window). **Fails:** the 10 s window can loop on a short clip, and the repeat
  filter only catches neighbours. Fix options measured on the PC: `logprob_thold` -0.5 (a patch
  line) and/or dropping any 3+-word segment that repeats an earlier one.
- **v0.31.1 second round**: 12 boxes pass. **Fails:** offline sync still takes ~150 s and lists
  four failures (a request with no timeout on the cached address; fix proposed). **Half:** the
  Stream still makes one idle ExoPlayer per bubble (decoders and AudioTracks are gone). **Not
  run:** a fresh pairing and a re-pair (need the user to scan a QR).
- Also still open from the phone runs: the six views that glow with `elevation` need a look on
  the phone (KNOWN_ISSUES "Six other views still glow with `elevation`").

## 3. Proposed, waiting for the user's go

| Plan | What | Headline numbers |
|---|---|---|
| [v0.31.4-tags-that-fit.md](v0.31.4-tags-that-fit.md) | **Changes 1–4 built as v0.31.18 (2026-10-03).** Left: tag from the body (with v0.31.5), a minimum input (only if short notes stay noisy), then Rebuild AI tags | Real Vault: 32% of AI tags unrelated; the margin at 0.08 keeps 74/89 good, drops 43/57 bad |
| [v0.31.5-summaries-from-what-was-written.md](v0.31.5-summaries-from-what-was-written.md) | No summary for ≤12 words; a grounded prompt; discard summaries that invent; tag from the text | 5 of 55 summaries longer than their note; all 3 short desktop notes got invented summaries |
| [v0.31.6-whisper-in-pieces.md](v0.31.6-whisper-in-pieces.md) | Cut long memos at real pauses into ≤29.5 s pieces | ~1.5× on 4 of 5 real memos; about a third of total transcription time if it holds |
| (no plan yet) **The Attach menu** | The user's second option for v0.31.13's Attach button, deferred by them on 2026-09-30: "Attach" opens two choices, "Photo or video" (the system photo picker, nicer for pictures) and "File" (the document picker v0.31.13 built). Also open from the same conversation: attaching any other file type, which needs a new "File" Object type and an ADR | — |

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
| Tapping a Tag in the phone's Browse does nothing | KNOWN_ISSUES "Tapping a Tag in Browse still does nothing" | Built in v0.31.30 (the membership was already there; desktop tag changes now reach the phone, ADR-0053); the phone and desktop checks remain, KNOWN_ISSUES § v0.31.30 |
| A new card placed from the Inbox toolbar can land inside a box and be filed into it (seen 2026-09-29: two test bookmarks filed into "Takyon") | `apps/desktop/CLAUDE.md` § Canvases (the TypeScript spiral ignores boxes) | Make `useSpawnPoint` avoid box frames, as `freeBoxSpot` and the Rust spiral do |
| Fetch descriptions for bookmarks saved before v0.31.3 | v0.31.3 plan § Out | Only with the user's OK: it re-sends every saved URL to the network |
| Run "Rebuild AI tags" on the real Vault after v0.31.18 (plan v0.31.4) | v0.31.4 plan | The user does it by hand, after reading the test Vault's result |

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
| A second test Vault (2026-10-02) | the job's `tmp\testvault-b\` | Two test captures; made for the v0.31.15 checks |
| Scripted phone rows (2026-10-02) | the TesseractTest desktop's device list | `v03115-fake-phone` and older ones, all disconnected; harmless |
| More phone test files (2026-10-02) | `/sdcard/Music/V0312Test/`, `/sdcard/Pictures/V031Test/` (incl. `v0318-150mb.mp4`, `v0318-190mb.mp4`, `v03113-note.txt`), `/sdcard/Download/v0317-*.mp4`, `/sdcard/tt_ui.xml` | Test media pushed or made over ADB |
| A patch nothing uses | `patches/@siteed%2Faudio-studio@3.2.0.patch` (tracked) | Its `patchedDependencies` entry was removed on 2026-09-24; 3.2.1 ships the fix |

## 9. Process lessons (written into `docs/ops/paired-test-runs.md`)

- A scripted tap opened one of the user's WhatsApp chats (a heads-up notification appeared at the
  moment of the tap). Every phone input now waits for a quiet notification shade and checks the
  foreground app first.
- An agent tried to dismiss the phone's lock screen after waking it; the permission check refused.
  Never attempt it; wait for the user.
- The test desktop's startup kills model servers started from its AI folder; don't restart it
  while a measurement runs.

## 10. From the v0.31 branch review (2026-10-01)

A code review of the branch (head `bdf4b71`) returned four P1 and two P2 findings plus three
smaller ones. Five are built as **v0.31.19** (`v0.31.19-review-fixes.md`). What is left:

| Item | State |
|---|---|
| ~~**A memo's transcription mode fixed at capture**~~ | **Done** as **v0.31.20** (`v0.31.20-mode-at-capture.md`): `MIGRATION_14` adds `transcription_mode_at_capture`, the pipeline reads it, NULL reads as `both`. Not checked on a phone — and the phone run still has to cover v0.31.14 through v0.31.22 as well |
| ~~**A pending phone mode beats a newer desktop change**~~ | **Done** as **v0.31.22** (`v0.31.22-newest-mode-wins.md`): the user chose tracked ordering, ADR-0050 carries a dated amendment, and the cost (a `config.json` field, a `/health` field, the route answering with the winner) was paid. Not checked on hardware |
| ~~**The desktop buffers an attachment upload into memory**~~ | **Done** as **v0.31.21** (`v0.31.21-streamed-attachment-upload.md`). Not checked on hardware; the 413 is still unchecked end to end, because checking it means sending 210 MB |
| ~~**An aggregate byte cap during the copy**~~ | **Done** in v0.31.19: `SpoolCopy` takes a `budgetLeft` and stops mid-file, and `FilePick` (the Attach button) is capped the same way — it was otherwise the uncapped way into the spool. Not checked on a phone |
| ~~**Attachment push clears overwrite `file_path` unconditionally**~~ | **Traced and done** in v0.31.19. The one reachable harm is v0.31.15's Vault switch: it re-marks every kept attachment, and an upload in flight across it cleared that flag and stored the old Vault's path, so the file never reached the new Vault. The switch now sends `file_path` back to `local_path` and the clear names the path it read |
| **A PR body with a section per phase** | The review's "split the PR" finding, answered as documentation rather than a re-cut of 47 interleaved commits. Still to write: per phase, the plan, the `user_test.md` / `mobile_test.md` section, and what is explicitly unchecked |
