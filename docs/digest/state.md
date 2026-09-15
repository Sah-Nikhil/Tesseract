# State of the build — 2026-09-15

> **This commit:** `5c9dfac`, the 2026-09-15 docs cleanup, sitting directly on **Release
> v0.11.0** (`7e8a9b8`) and pushed. No code has changed since that release.
>
> The newest working-tree phase in the build is **v0.26** — the transcription queue outlives
> the screen: an Android foreground service (ADR-0041), migration 10, the repo's first
> hand-written native module, and a draggable `/transcription-queue` screen.
>
> **Two things changed shape since the last digest refresh (2026-08-19) and both were
> wrong here:** publishing resumed — `v0.10.1` and `v0.11.0` are tags on `origin` *and*
> GitHub Releases, the first since `v0.9.0` — and an APK carrying six months of mobile work
> now exists and is published. Neither means anything has been checked.

## Two counters, and they are not related

| | Now | Means |
|---|---|---|
| **Release version** | **0.11.0** | what a user installs; moved by `bun run bump`, published by `bun run release --git` |
| **Working-tree version** | **v0.26** | the build-plan phase in `ROADMAP.md`; written by hand |

`ROADMAP.md` §v0.11 is "Mobile: Capture Stream & core views" and has nothing to do with the
0.11.x builds. The working-tree counter is not even monotonic — v0.25 shipped *before*
v0.24.4, and v0.26 landed after v0.27 and v0.27.1, because a series reopens whenever a
screen gets looked at.

## What is inside which release

| Release | Date | Adds | How it shipped |
|---|---|---|---|
| 0.6.0 | 08-02 | everything ≤ v0.20.6 | CI, published |
| 0.7.0 | 08-06 | v0.20.7, v0.20.8, v0.21, v0.21.1, pull perf, type-aware ESLint | CI, published |
| 0.8.0 | 08-13 | v0.21.2–v0.21.4, tag search, v0.24 | CI, published |
| 0.8.1 | 08-13 | v0.24.1 | local only |
| 0.8.2 | 08-14 | v0.24.2 | CI, published |
| 0.8.3 | 08-15 | v0.24.3, Alt+1..6, Search restyle, OTA fix | local only |
| 0.9.0 | 08-15 | v0.25, v0.24.4 | CI, published — **the verification waterline** |
| 0.9.1 | 08-15 | v0.24.5 — artifacts archived in a `.7z`, unchecked | local only |
| 0.9.2 | 08-15 | v0.24.6 + the doc pass — installer **and APK** | local only |
| 0.9.3 | 08-16 | v0.24.7 — cut from `ab0a299`, so **nothing mobile is new**; its APK is 0.9.2's v0.24.6 | local only |
| 0.9.4 | 08-17 | v0.24.8, v0.24.9, v0.24.10 (`aa7b119`) | local only, tagged `v0.9.4` but never pushed |
| 0.9.5 | 08-25 | v0.24.11, v0.24.12, v0.24.13 — **desktop only**; its APK is `dc1ef79`, so mobile stops at v0.24.12 | local only, never tagged |
| 0.10.0 | 09-14 | v0.27 and the first half of v0.27.1 | **bumped and pushed, never tagged** — `--all`'s first run died in the local build (`powershell` 5.1 vs `pwsh`). There is no `releases/v0.10.0/` |
| 0.10.1 | 09-14 | the rest of v0.27.1 | CI, **published** |
| **0.11.0** | **09-15** | **v0.26** | CI, **published** |

**Publishing resumed at 0.10.1.** The gap 0.9.1–0.9.5 was never published and never will
be; those artifacts exist only in `releases/` on this machine. `latest.json` is Windows-only
regardless — Android was never on the updater, so a phone is always a manual install.

**The CI and release workflows have now actually run.** ci.yml and release.yml both went
green on the `v0.11.0` push (runs `34919254699`, 4m33s, and `34919475583`, 36m47s). That
closes v0.27.1's one open claim, which was that no workflow it edited had ever been
executed by GitHub.

## The verification waterline

**Everything through release 0.9.0 has run on real hardware, desktop and Android, and most
of it has been used. Nine releases sit above it and not one has been checked.**

The blocker used to be "there is no APK". It is not any more:
`releases/v0.11.0/Tesseract_0.11.0_android.apk` is published and carries **six mobile
phases nobody has run** — v0.24.5/v0.24.6 (the splash rebuild and its revert), v0.24.8
(Browse's folder grid), v0.24.10 (the Timeline date filter), v0.24.12 (the regenerated
launcher icons) and v0.26 (the foreground service). A dead launch would have six candidate
causes.

Desktop is in the same shape, one step better: 0.11.0's installer carries v0.24.7's box
heights, v0.24.9's box menu and locking, v0.24.11's security pass, v0.24.12/v0.24.13's
icons and v0.27's sync pill. None of it has been seen running either.

Two standing caveats the waterline does **not** retire:

- **"Used" is not "checked."** No phase has ever been worked through against
  `docs/records/user_test.md` / `docs/records/mobile_test.md` section by section. A failure
  path or a screen that never came up in normal use is exactly as unverified as it was.
- **A green suite has certified a wrong feature four times** — box layout took v0.18.4,
  v0.19, v0.19.1 and then v0.24.7. Tests settle arithmetic, not judgement. The habit that
  has actually caught this is **proving a new test non-vacuous by breaking the code and
  watching it fail**; v0.24.7, v0.24.9, v0.27.1 and v0.26 all did it, and v0.26's manifest
  test was vacuous on its first draft and only the break revealed it.

Suite as of 2026-09-15: **840 tests** (417 cargo / 163 bun / 260 jest). One open flake
(`v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync`, a centroid tie).

## Built and working

Desktop is the whole product: note editor, infinite canvas with Collection boxes you can
now arrange and lock, Sync, Insights, Folder view with Quick Open, Timeline, hybrid search,
Trash, Obsidian import, custom canvases, memo view, link previews, keyboard shortcuts, tray
+ launch-at-startup, auto-update, a device-sync pill that says whether the phone is
connected, and local AI slots with a job queue that reports its own failures.

Mobile is a capture device with a full visual system (v0.24, ADR-0036): Capture Stream,
on-device voice transcription and draft titling that now survives the screen going off
(v0.26, ADR-0041), Browse/Search/Timeline/Notes, image viewer, device pairing, semantic
search executed on the desktop (v0.25), and a visible, reorderable transcription queue.

## What is next, in the order the docs imply

1. **Install 0.11.0 on the phone and work `docs/records/mobile_test.md` § v0.26.** This is
   worth more than any unbuilt phase: six mobile versions are stacked in one APK and every
   load-bearing claim v0.26 makes is about a phone with its screen off, which no test in
   this repo can reach.
2. **Install 0.11.0 on the desktop and work `docs/records/user_test.md` § v0.24.9 and
   § v0.27.** v0.24.9's one-time layout pass and v0.27's sync pill are both judged by
   watching, not by compiling.
3. **v0.22 — encrypted transport (ADR-0033 reserved).** The LAN fallback is still cleartext
   whenever it is on, though v0.24.11 made it default *off*. Planned in full.
4. **v0.23 — a mobile draft is a title, not an enrichment (ADR-0034 reserved).**
5. **v0.21.5 — generative concurrency.** Cheapest of the four: `-np` on the server plus
   releasing the mutex before the request.
6. **v1.0 — polish.** Five open items, a soak test, and no tests by definition.

The full audit of what is and is not built lives in [`../plans/OPEN.md`](../plans/OPEN.md).

## The one number worth re-measuring

`VECTOR_MAX_DISTANCE = 0.55`, swept 2026-08-14 on a 36-Object Vault. If remote search on
the phone feels low-recall, look at **raw vs mean-centred vector space** first, not at the
threshold — that is v0.24.3's open "space question", downgraded and never closed. When you
re-sweep, read the *titles* beside the distances: the first sweep set 0.47 by reading bare
numbers and threw away the relevant band.
