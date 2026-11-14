# State of the build — 2026-09-26

> **Current Stage B status (2026-10-20):** The counters and next-step list below are a
> 2026-09-26 snapshot. v0.32 Stage B is built and under test in draft PR
> [#46](https://github.com/Sah-Nikhil/Tesseract/pull/46). Runs r13–r15 closed the paired-key,
> wire and disconnected-sentence checks. Every `ci.yml` job passed locally on Windows;
> GitHub Actions did not start jobs. The Mac Keychain check remains open, and the installer
> check moved to v0.32.4's first release candidate. See `WHATS_LEFT.md` for the current list.

> **Updated 2026-09-26** at `8c5d3ae` (working-tree **v0.30.10**): releases 0.13.0–0.14.1,
> phases v0.30.5–v0.30.10, the suite size, and CI stopping over GitHub billing.
>
> **Rewritten 2026-09-24** against `740675f` (working-tree **v0.30.4**, the settings declutter).
> The previous version of this page described release 0.11.0 and working-tree v0.26, and had
> been left behind by nine phases and five releases.

## Two counters, and they are not related

| | Now | Means |
|---|---|---|
| **Release version** | **0.14.1** (tagged, built locally, not published) — newest *published* is **0.14.0** | what a user installs; moved by `bun run bump`, published by a tag push (CI) or `gh release create` |
| **Working-tree version** | **v0.30.10** | the build-plan phase in `ROADMAP.md`; written by hand |

`ROADMAP.md` §v0.12 is "Voice Memo pipeline" and has nothing to do with the 0.12.x builds.
The working-tree counter is not even monotonic: v0.25 shipped before v0.24.4, v0.26 after
v0.27, and v0.29 is planned but unbuilt while v0.30.x has shipped.

## What is inside which release

| Release | Date | Adds | How it shipped |
|---|---|---|---|
| 0.9.0 | 08-15 | v0.25, v0.24.4 | CI, published |
| 0.9.1–0.9.5 | 08-15 → 08-25 | v0.24.5 → v0.24.13 | local only, never published; artifacts now gone from disk |
| 0.10.0 | 09-14 | v0.27, half of v0.27.1 | bumped and pushed, never tagged |
| 0.10.1 | 09-14 | rest of v0.27.1 | CI, published |
| 0.11.0 | 09-15 | v0.26 | CI, published |
| 0.12.0 | 09-22 | v0.28, the visual-test layer | CI, published |
| 0.12.1 | 09-22 | v0.28.1 | CI, published |
| 0.12.2 | 09-22 | v0.28.2 | cut by hand, no release commit, no tag |
| 0.12.3 | 09-22 | v0.28.3 | local, no tag — the build on the real phone on 09-24 |
| 0.12.4 | 09-23 | v0.30, v0.30.1 | local, no tag, not recorded as installed |
| 0.13.0 | 09-25 | nothing (version files only) | bumped and pushed, never tagged |
| 0.13.1 | 09-25 | v0.30.2, v0.30.3, v0.30.4 | CI, published |
| 0.14.0 | 09-25 | v0.30.5 (CI only), v0.30.6, v0.30.7 | CI, published — **GitHub "Latest"**; also built locally |
| **0.14.1** | **09-26** | **v0.30.8, v0.30.9, v0.30.10** | tagged, built locally; **CI refused over billing, not published** |

The desktop auto-updater stops at 0.14.0, because only a GitHub Release reaches it.
`latest.json` is Windows-only, so a phone is always a manual install.

**GitHub has refused every Actions job since 2026-09-25 12:15 UTC** ("recent account payments
have failed…"). CI hasn't checked anything from PR #30 on, and a tag push publishes nothing
until billing is fixed.

## Verification

It moved more in the week to 2026-09-24 than in the month before, and it is still the
largest open item.

- **The real phone ran release 0.12.3**, walked screen by screen over ADB on 2026-09-24 as
  the audit behind v0.30.4. A 2026-09-25 screenshot showed v0.30.4's composer on it, so it
  runs something newer now; which release is not recorded. The six mobile phases that used to be stacked unseen in one APK
  (v0.24.5, v0.24.6, v0.24.8, v0.24.10, v0.24.12, v0.26) launch and draw. Their
  `mobile_test.md` sections are still unworked, and **v0.26's claim — a memo transcribes with
  the screen off — has not been watched.**
- **v0.30.2 and v0.30.3 were worked on test builds of both apps** (a `TesseractTest` release
  exe on port 7415, and a debug "Tesseract Test" APK beside the real app), with 83 + 40
  desktop checks and 16 phone checks passing. The runs found and fixed several bugs no test
  could see, among them a grey screen after every QR scan, confirm dialogs that never stopped
  anything, and a notification permission the app had never asked for.
- **v0.28 ran end to end** on a dev build against an online-backup copy of the live Vault:
  four real memos transcribed by the desktop, `done=4 failed=0`.
- **v0.30, v0.30.4, v0.30.7, v0.30.8 and v0.30.9 were checked in the browser mock** —
  layout, not behaviour. v0.30.1, v0.30.6 and v0.30.10 have never been on a phone; v0.30.4
  only through that screenshot, which caught the Send-button square v0.30.10 fixes.
- **No run record at all:** `user_test.md` §§ v0.24.7, v0.24.9, v0.24.11, v0.24.12, v0.24.13,
  v0.27.

Standing caveats: "used" is not "checked", and **a green suite has certified a wrong feature
four times** (box layout, v0.18.4 → v0.24.7). The habit that catches it is proving a new test
non-vacuous by breaking the code and watching it fail.

Suite, measured 2026-09-26: **1001 tests** (475 cargo / 219 bun / 307 jest), all passing. One
open flake (`v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync`, a centroid tie).

## Built and working

Desktop is the whole product: note editor, infinite canvas with Collection boxes you can
arrange and lock, Sync, Insights with a Background work panel, Folder view with Quick Open,
Timeline, hybrid search, Trash, Obsidian import, custom canvases, memo view, link previews,
keyboard shortcuts, tray + launch-at-startup, auto-update, a sync pill for the phone and a
work pill for this machine, local AI slots — including, since v0.28, an audio slot that
transcribes memos the phone cannot — and a job queue that reports its own failures. Since
v0.30.2 the Vault survives an uninstall that deletes app data; since v0.30.3 a phone can be
disconnected from either side; since v0.30.7 a canvas opens at a readable zoom; since v0.30.8
and v0.30.9 every "Are you sure?" and every tooltip is drawn by the app, not Windows
(ADR-0047).

Mobile is a capture device with a full visual system (ADR-0036): Capture Stream, on-device
transcription and draft titling that keeps working with the screen off (ADR-0041), a
reorderable transcription queue, Browse/Search/Timeline/Notes, image viewer, device pairing
and self-disconnect, and semantic search executed on the desktop (ADR-0037). Since v0.30.6 a
memo's transcript shows as soon as Whisper finishes, and a desktop title ends the phone's
drafting step.

## What is next, in the order the docs imply

1. **Fix GitHub billing.** Until then CI checks nothing and 0.14.1 stays unpublished.
2. **Work `mobile_test.md` § v0.26 on the phone's installed build**: record a memo, lock the
   screen.
3. **Work `user_test.md` § v0.24.9 and § v0.27 on an installed 0.12.x or later** — both are
   judged by watching.
4. **Decide the installer's `desktop.exe` name** (`KNOWN_ISSUES.md` § v0.30.2): it kills any
   running process of that name, including a real Tesseract during a test install.
5. **v0.29 — the hand-off**, which replaces v0.28's six-hour age rule with explicit state.
6. **v0.22 — encrypted transport** (ADR-0033 reserved). The LAN fallback is still cleartext
   whenever it is on.
7. **v0.23 — a mobile draft is a title** (ADR-0034 reserved).
8. **v0.21.5 — generative concurrency.** Built and merged 2026-10-12 (1.28× on the tag pass, accepted).
9. **v1.0 — polish.** Five open items, a soak test, and no tests by definition.

The full audit is [`WHATS_LEFT.md`](../../WHATS_LEFT.md).

## The one number worth re-measuring

`VECTOR_MAX_DISTANCE = 0.55`, swept 2026-08-14 on a 36-Object Vault. If remote search on the
phone feels low-recall, look at **raw vs mean-centred vector space** first, not at the
threshold. When you re-sweep, read the *titles* beside the distances.
