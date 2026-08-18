# State of the build — 2026-08-19

> **This commit:** **v0.24.9** — a box you arrange yourself. A right-click menu on a
> Collection box (Rename / Tidy up now / Lock arrangement), `collections.layout_locked`
> (migration 0016, ADR-0038), members that travel when their box is dragged, and a
> one-time launch pass that lays every existing box out once. In no release; nothing
> about it has been seen in the app.
>
> **Why that launch pass exists:** v0.24.7 corrected every card-height constant and
> shipped in 0.9.3, and it changed nothing anyone could see — `layout_box` runs on
> membership changes and never on launch, so every stored box kept the old engine's
> geometry under a binary that had the fix compiled in. **A layout fix does not reach a
> box until something lays that box out.**

## Two counters, and they are not related

| | Now | Means |
|---|---|---|
| **Release version** | **0.9.3** | what a user installs; moved by `bun run bump` |
| **Working-tree version** | **v0.24.9** (this commit) — with v0.24.8 and v0.24.10 committed and unreleased ahead of it, and v0.24.7 shipped in 0.9.3 | the build-plan phase in `ROADMAP.md`; written by hand |

`ROADMAP.md` §v0.9 is "Search & Timeline" and has nothing to do with the 0.9.x builds.
The working-tree counter is not even monotonic — v0.25 shipped *before* v0.24.4 and
v0.24.5, because the v0.24 series reopens whenever a screen gets looked at.

## What is inside which release

| Release | Date | Adds | How it shipped |
|---|---|---|---|
| 0.6.0 | 08-02 | everything ≤ v0.20.6 | CI |
| 0.7.0 | 08-06 | v0.20.7, v0.20.8, v0.21, v0.21.1, pull perf, type-aware ESLint | CI |
| 0.8.0 | 08-13 | v0.21.2–v0.21.4, tag search, v0.24 | CI |
| 0.8.1 | 08-13 | v0.24.1 | local only |
| 0.8.2 | 08-14 | v0.24.2 | CI |
| 0.8.3 | 08-15 | v0.24.3, Alt+1..6, Search restyle, OTA fix | local only |
| 0.9.0 | 08-15 | v0.25, v0.24.4 | CI |
| 0.9.1 | 08-15 | v0.24.5 — artifacts archived in a `.7z`, unchecked | local only |
| 0.9.2 | 08-15 | v0.24.6 + the doc pass — installer **and APK** | local only |
| 0.9.3 | 08-16 | v0.24.7 — installer **and APK**, but cut from `ab0a299`, so **nothing mobile is new**: its APK is the same v0.24.6 as 0.9.2's | local only |

The newest **published** GitHub Release is **0.9.0**, three behind the working tree. 0.8.1,
0.8.3, 0.9.1, 0.9.2 and 0.9.3 exist only in `releases/` on this machine, so the auto-updater
has never offered them. Corrected 2026-08-18: the claim that the recent releases shipped no
APK was wrong — 0.9.2 and 0.9.3 each built one. `latest.json` is Windows-only regardless;
Android was never on the updater, so a phone is always a manual install.

## The verification waterline

**Everything through release 0.9.0 has run on real hardware, desktop and Android, and most
of it has been used.** Above the line, none of it seen running:

- **v0.24.5** — the splash rebuild, shipped in 0.9.1. An APK carrying it does exist (0.9.2's
  and 0.9.3's both do), but nothing records either being installed, so it has still never
  been seen to launch. Buildable is not the same as checked.
- **v0.24.6** — shipped in 0.9.2, and a *revert* of v0.24.5's visual half. It restores the
  v0.24.4 splash that 0.9.0 shipped and that was found good, keeping only v0.24.5's
  launch-cost work. That narrows the risk above the line but does not remove it: four
  Android drawables and `splash.tsx` were still edited, and a `MARK_DP`/drawable-scale
  disagreement fails at *launch*, not at compile.
- **v0.24.7** (desktop) — card heights derived from the CSS instead of guessed, so a card
  stops hanging out of the bottom of its box. **Committed as `ab0a299` and shipped in
  release 0.9.3**, which is local-only and unpublished, so no installed copy has it. A box
  only re-lays out on a membership change or a Sync pass, so existing too-short boxes stay
  wrong until something touches them — which is also what makes "it looks fixed" an
  unreliable read.
- **v0.24.8** (mobile) — Browse's folders become a two-column grid of drawn folder tiles.
  Committed as `f60a983`, merged *after* 0.9.3 was cut, so it is in no build at all.
- **v0.24.9** (desktop) — this commit. A right-click menu on a Collection box at last,
  `layout_locked` (ADR-0038, migration 0016), a box that carries its members when dragged,
  and the one-time launch pass that finally lands v0.24.7 on stored boxes. In no build.
  Measured while diagnosing it: HackerHut was still `canvas_box_h = 888` with the old row
  spacing under a binary that had v0.24.7 compiled in, and the offending card is a 1080×1350
  portrait image that renders at the 260px cap — 285 tall in a row given 274.
- **v0.24.10** (mobile) — the Timeline gets a date filter: a sheet of presets plus a drawn
  range calendar, filtering in SQL. Committed as `99f1910` (#12), and in no build. It is
  numbered above v0.24.9 but merged before it; the two were parallel work on different apps.

Two checks, each one question. Mobile: does the mark hold perfectly still across the
hand-off from the system splash to the JS one? Desktop: does the HACKERHUT box from the
original screenshot contain its image card after a Sync pass?

Two standing caveats that the waterline does **not** retire:

- **"Used" is not "checked."** No phase has ever been worked through against
  `user_test.md` / `mobile_test.md` section by section. A failure path or a screen that
  never came up in normal use is exactly as unverified as it was.
- **A green suite has certified a wrong feature four times** — box layout took v0.18.4,
  v0.19, v0.19.1 and then v0.24.7. Tests settle arithmetic, not judgement. The first three
  tested the wrong concept; v0.24.7's arithmetic was right and it still reached nobody,
  because nothing re-lays out a stored box — a fourth way for a green suite to mean less
  than it looks. v0.24.9 is the fifth pass and the one that closes that gap; both it and
  v0.24.7 had their new tests **proven non-vacuous by breaking the code and watching them
  fail**.

Suite as of 2026-08-19: **747 tests, all passing** (389 cargo / 130 bun /
228 jest) — every half re-run on the merged tree, so no count here is carried forward.
One open flake (`v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync`, a centroid tie).

## Built and working

Desktop is the whole product: note editor, infinite canvas with Collection boxes, Sync,
Insights, Folder view with Quick Open, Timeline, hybrid search, Trash, Obsidian import,
custom canvases, memo view, link previews, keyboard shortcuts, tray + launch-at-startup,
local AI slots with a job queue that now reports its own failures.

Mobile is a capture device with a full visual system (v0.24, ADR-0036): Capture Stream,
on-device voice transcription and draft titling, Browse/Search/Timeline/Notes, image
viewer, device pairing, and semantic search executed on the desktop (v0.25).

## What is next, in the order the docs imply

1. **Commit v0.24.7**, then check the box overflow in the app — a Sync pass is what makes
   an existing box re-lay out.
2. **Build an APK.** The last two releases shipped none, so v0.24.5 and v0.24.6 cannot be
   checked at all until one exists, and the failure mode is a dead launch.
3. **v0.22 — encrypted transport (ADR-0033 reserved).** The LAN fallback is still
   cleartext while `allowLanFallback` is on, which is why v0.25 refuses to send a search
   query over it. Planned in full in `docs/plans/v0.22-encrypted-transport.md`.
4. **v0.23 — a mobile draft is a title, not an enrichment (ADR-0034 reserved).** The
   desktop owns summary and tags because it owns the tag vocabulary.
5. **v1.0 — polish.** Does not exist yet, and has no tests by definition.

Also open and unscheduled: **v0.21.4's tag-ownership ADR-0035** is still unwritten, and
**ADR-0021** is still held for v0.17's unbuilt ink overlay.

## The one number worth re-measuring

`VECTOR_MAX_DISTANCE = 0.55`, swept 2026-08-14 on a 36-Object Vault. If remote search on
the phone feels low-recall, look at **raw vs mean-centred vector space** first, not at the
threshold — and when you re-sweep, read the *titles* beside the distances. The first sweep
set 0.47 by reading bare numbers and threw away the relevant band.
