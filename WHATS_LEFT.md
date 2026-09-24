# What is left to build

> **Audited 2026-09-15, re-checked 2026-09-17** against the code at `fea3ae3` (Release
> **0.11.0** plus two docs commits). **Partially refreshed 2026-09-22** at `96c7855`.
>
> **Re-audited 2026-09-24** at `740675f` (working-tree **v0.30.4**; newest release **0.12.4**,
> local only; newest published **0.12.1**). Every file-and-symbol citation in §1–§4 was
> re-greped against that commit, and three had moved: `drain_title_summary`'s lock is now
> `jobs/mod.rs:1223`, `ctx-menu.css` is 53 lines (it was already, since 2026-08-15; the
> 2026-09-15 audit's 43 was wrong), and 48 inline `fontSize:` sites remain, not 51. The
> audit had also **missed a whole unbuilt phase**: v0.29, planned 2026-09-17, now in §1.
> §5–§7 are current to v0.30.4.
>
> **Every "not built" line in §1–§4 was checked in the source** when it was written, not
> inferred from a checkbox. Each names the file and symbol that would exist if it were built,
> so the next session can re-confirm the whole table in about six greps. Where a checkbox and
> the code disagreed, the code won and the checkbox was corrected.
>
> Lived at `docs/plans/OPEN.md` until 2026-09-17. Moved here because it answers the question
> you actually arrive with. It is a **standing index, not a plan** — it replaces no plan; it
> says which plans have code behind them. Delete a row when its plan is done.

---

## The one-screen answer

| | Count | What |
|---|---|---|
| **Planned in full, zero code** | 5 | v0.17.1, v0.21.5, v0.22, v0.23, v0.29 |
| **Partially built** | 3 | Tailwind consolidation (ph. 5–7), launch-at-startup (ph. 3), v1.0 polish |
| **Parked by an explicit decision** | 2 | iOS via EAS, tags as a clustering signal — not gaps |
| **Open pieces inside shipped phases** | 6 | desktop OCR, connector arrows, three memo-view items, the search-space question |
| **Open bugs recorded by v0.30.2–v0.30.3** | 3 | the installer killing any `desktop.exe` (needs a decision), a stale "Sync failed" after re-pair, a recording service that outlives the recording when notifications are denied |
| **Reserved ADR numbers, all unwritten** | 3 | 0021, 0033, 0034 — one per unbuilt phase except v0.21.5 and v0.29, which need none |
| **Built since this was audited, verified only in part** | 9 | v0.28–v0.28.3, v0.30–v0.30.4 — see §7 |

**And the thing that is larger than all of it is verification.** See §6. It moved more in the
week to 2026-09-24 than in the month before: release 0.12.3 is on the real phone, v0.28 ran end
to end, and v0.30.2/v0.30.3 were worked on test builds of both apps. But the per-phase
checklists for v0.24.5 through v0.27 are still unworked, and v0.26's screen-off claim has
still not been watched. Nothing in §1 is worth doing before §6.

---

## 1. Planned in full, nothing built

Five numbered phases have complete, agent-executable plans and no implementation.

| Phase | Plan | ADR | How I confirmed it is absent |
|---|---|---|---|
| **v0.17.1** — SVG ink overlay | `docs/plans/v0.17-custom-canvas.md` §(b) | **0021** reserved, unwritten | `CanvasSurface.tsx:104` holds the slot and a comment naming it ("v0.17.1's ink layer"). Nothing renders into it, and there is no pen, eraser or connector code anywhere in `apps/desktop/src`. |
| **v0.21.5** — generative concurrency | `docs/plans/v0.21.5-generative-concurrency.md` | none needed | Both bottlenecks the plan names are still there: `ai/chat.rs` builds its argv with no `-np`, so llama-server has one slot; and all three callers (`jobs/mod.rs:1223` in `drain_title_summary`, `sync/mod.rs:673` in `name_new_clusters`, `sync/mod.rs:1085` in `suggest_tags_pass_scoped`) still hold `state.generative.lock().await` across the request. Re-greped 2026-09-24. |
| **v0.22** — encrypted transport | `docs/plans/v0.22-encrypted-transport.md` | **0033** reserved, unwritten | `apps/mobile/app.config.ts:44` still sets `usesCleartextTraffic: true`, and `apps/mobile/modules/` contains only v0.26's `pipeline-service` — the native pinned-HTTPS module the whole plan is built around does not exist. |
| **v0.23** — a mobile draft is a title | `docs/plans/v0.23-mobile-draft-is-a-title.md` | **0034** reserved, unwritten | `ai/modelManager.ts:33` still loads `Qwen3-1.7B-Q8_0.gguf` (1.83GB), and `ai/moldParse.ts` still parses `{title, summary, tags}` — the two fields the desktop deletes on the next Sync. |
| **v0.29** — the hand-off | `docs/plans/v0.29-the-handoff.md` | none needed (applies 0043, already written) | Added 2026-09-24; the 2026-09-15 audit predates the plan. `ROADMAP.md` § v0.29 says "Nothing here is built" and all eight of its boxes are open. In `apps/mobile/src` there is no hand-off value for `pending_pipeline`, no "Now transcribing" section and no "Transcribing on the desktop" string, so v0.28's six-hour age window is still the desktop's only eligibility rule. |

### Four notes that change how to read that table

- **v0.22's exposure narrowed but did not close.** v0.24.11 made `allowLanFallback` default
  *off*, and v0.25 already refuses to send a search query over it. The LAN path is still
  cleartext whenever it is switched on, and a sniffed bearer token is live until revoked by
  hand. Hashing the tokens protected the database, not the wire.
- **Several later phases cite v0.22's module in the future tense**, which reads as though it
  exists. `ROADMAP.md` § v0.27 and `docs/plans/v0.27-the-desktop-stops-guessing.md` D4 both
  say the long-poll "rides" it. The honest statement is that a blocking GET is the shape
  v0.22 will not have to redo. Flagged inline in `ROADMAP.md` on 2026-09-15.
- **v0.23's own header says its number is provisional.** It depends on nothing and blocks
  nothing, so it can ship before v0.22 and the two swap numbers.
- **v0.17.1 and v0.6's deferred connector arrows are the same work.** ADR-0005's
  "Revision (v0.6)" defers arrows *because* the overlay that would draw them does not exist.
  One phase closes both.

### If you want the cheapest one

**v0.21.5.** No migration, no ADR, no new dependency, no UI — `-np` on the server argv plus
releasing the mutex before the request. The plan already measured both bottlenecks and says
why fixing either alone changes nothing.

---

## 2. Partially built

### `docs/plans/tailwind-consolidation-desktop.md` — phases 5, 6, 7 open

The plan's own header disagreed with its body until 2026-09-15: it said "phases 4–6
outstanding" while §5 marked Phase 4 **DONE 2026-07-31**. §5 was right.

| Phase | State |
|---|---|
| **1–4** | **Done, GUI-unverified.** `docs/records/user_test.md` has a section per phase and **not one row is ticked** from a real click-through. Three CSS files are commented out rather than deleted, pending exactly that pass. |
| **5 — docs** | **All but done.** `KNOWN_ISSUES.md`'s "Tailwind adoption is deliberately partial" row names Category D exhaustively and records what 1–4 converted. What is missing is the ticks from phase 1–4. |
| **6 — `ctx-menu.css`** | **Not started, and correctly gated.** 53 lines at `apps/desktop/src/ctx-menu.css` (this said 43; it has been 53 since `6f07148`, 2026-08-15), imported by five components. The gate is phases 1–5 landing *clean*, and clean means those `user_test.md` rows are ticked. `folders.css` was moved to Category D permanently by your decision on 2026-07-31 and is not part of this. |
| **7 — the type scale** | **Not started.** `styles/global.css` has no `--text-meta`/`--text-hint`/`--text-body`/`--text-title`/`--text-head` block, and **48 inline `fontSize:` sites** remain in `apps/desktop/src` (51 at `fea3ae3`, 50 before v0.30.4, 48 after it). This is the one phase permitted to change pixels. |

**Everything here is blocked on the same thing: a click-through nobody has done.** It is not
blocked on code.

### `docs/plans/launch-at-startup.md` — phase 3 (macOS) open

Phases 1 and 2 shipped together as **v0.19.7**. Phase 3 has not started and is gated on
ADR-0019's signed macOS build.

Partial credit worth knowing: `lib.rs:67` already configures
`tauri_plugin_autostart::MacosLauncher::LaunchAgent`, so the autostart half is nominally
cross-platform already. The tray half and a signed build are the real gap, and neither has
ever been exercised.

### `docs/plans/v1.0-polish.md` — five open items

This phase builds almost nothing new; it verifies, measures and closes flags.

- [ ] **Swap-test the documented fallback models** against the defaults — the ADR-0008
      abstraction audit. Note that `ai/slots.rs::TEXT_MODELS` has exactly **one** entry, so
      the text-embedding slot has no registered fallback to swap to yet.
- [ ] **Performance / RAM pass** against the 16GB + 8GB-VRAM budget — confirm batch jobs
      load and unload models rather than staying resident.
- [ ] **Backup / restore drill** — actually restore from the external SSD once, end to end.
- [ ] **The flag register** — every flag from v0.1–v0.12 explicitly dispositioned: fixed,
      accepted, or deferred with a reason.
- [ ] **The soak test** — ≥3 weeks of exclusive daily use with the old tools consciously
      retired. This is the actual v1.0 bar, not a feature checklist.

**Two of the "never-scheduled ADR debts" this plan lists have since been paid elsewhere, and
the plan text has not caught up:** the tray icon / background-activity indicator landed in
v0.19.7 and got its two-polarity glyph in v0.24.12, and packaged builds landed via
ADR-0015/0018 and `bun run release`. The iOS feasibility re-check was done on 2026-07-20 and
parked at `docs/plans/ios-eas-lane.md`.

---

## 3. Parked by decision — not gaps

Both of these are decisions with a date, not things that fell through.

| Plan | Decided | Why |
|---|---|---|
| `docs/plans/ios-eas-lane.md` | 2026-07-20 | Android is not soak-tested, there is no Mac for on-device debugging, and the audience is one friend-tester against a $99/year fee. ADR-0011 already called iOS far-future. Revisit after the Android soak and v1.0. |
| `docs/plans/tags-as-a-clustering-signal.md` | 2026-07-30 | Measured on the real Vault at 21 Objects; the tag distribution was too thin to blend with. **Would need its own ADR** — it changes what a Collection is *computed from*, which is a domain-model decision, not a tuning one. Distinct from ADR-0035, which only lets a tag choose among Collections that already exist. |

---

## 4. Open pieces inside shipped phases

| Phase | Open | State |
|---|---|---|
| **v0.5** | Native OCR tier 1 (`Windows.Media.Ocr`) ahead of the VLM fallback | **Not built** — no reference anywhere in `src-tauri`. The VLM caption prompt extracting legible text is the whole desktop OCR story. **Conditionally revisited in v1.0 §5.4**: built only if the perf pass shows the VLM path is too slow at real scale, so it can legitimately close with zero code. Mobile ML Kit is unaffected. |
| **v0.6** | Connector arrows on Canvas writing a `relationships` row | Deferred — ADR-0005 "Revision (v0.6)". Same work as v0.17.1. |
| **v0.18** | Editable transcript | Deferred deliberately, not forgotten. `content` is the embedding/FTS input *and* the enrichment input, and NoteEditor's autosave would run `deriveTitle` over it and overwrite the memo's title 600ms after opening. It needs a save path of its own, not a prop. |
| **v0.18** | Transcript search-hit highlighting | **Blocked** — `run_search` does not return the matched span. |
| **v0.18** | Word-level timestamps → tap-a-line-to-seek | `whisper.rn` can emit them; nothing stores them. A mobile pipeline + schema change, not a UI one. |
| **v0.24.3** | "Decide the space question" | Downgraded, not closed. Search compares in **raw** space while Sync compares in the **mean-centred** one. First thing to check if remote search feels low-recall. |

### Unchecked boxes that are not work items

Five `ROADMAP.md` rows read as open and are scope decisions recorded in the negative:
mobile folder-view thumbnails (v0.20.2), re-stamping a renamed Collection's Tag (v0.20.6),
photo share / swipe-between (v0.20.7), the cleartext LAN fallback (v0.21 — that is v0.22),
and the stale green launcher webps Android cannot drop (v0.24.12). Leave them.

### Open bugs recorded by v0.30.2 and v0.30.3 (added 2026-09-24)

Each has its full entry in `docs/records/KNOWN_ISSUES.md` under its version.

| Bug | State |
|---|---|
| **Tauri's installer kills any running `desktop.exe`, by name** (v0.30.2) | 🔴 **Needs a decision**: set `mainBinaryName` in `tauri.conf.json` to something unique. That changes the exe path the Run key points at, leaves the old `desktop.exe` behind until an uninstall, and touches `models_host::sweep_orphans` and every doc and script that names the binary. Until then, never run a Tesseract installer while another `desktop.exe` you care about is running. |
| **A stale "Sync failed" survives a re-pair** (v0.30.3, mobile) | 🔴 Minor. Clears on the next sync (≤ 60 s). Likely fix: kick one sync when the pairing store publishes `paired: true`. |
| **With notifications denied, audio-studio's recording service outlives the recording** (v0.30.3, mobile) | 🔴 Minor. Nothing shows in the shade; the app stays in Android's active-apps list. Needs a patch to the library's stop path (in the **root** `package.json`) or a vetted call to its `checkRecordingStatus`. |

### Security work v0.24.11 left open

The pass fixed all three application findings and 13 of 17 CVEs. What it left, each with
its reasoning in `docs/records/KNOWN_ISSUES.md` § v0.24.11:

- **A device token never expires.** `devices` has no expiry column, so a captured token is
  live until revoked by hand. Bounding it needs a migration plus renewal on the phone.
- **DNS is resolved twice, so rebinding is not closed** (stated in ADR-0039). The address
  guard resolves the host and `reqwest` resolves it again at connect time.
- **brace-expansion and image-size CVEs are unfixed.** brace-expansion is pinned *on
  purpose* — v1 is a bare `module.exports`, so the bump is not the safe one it looks like.
  `image-size@1.2.1` has no published fix; it arrives through metro/expo, build-time only.
- **§4's hardening watchlist is untouched** and is the named next phase: `tauri.conf.json`
  still ships `"csp": null` while exposing ~100 IPC commands, `opener` permissions are
  unscoped, and path-taking commands have no vault-root containment.
- **v0.30.2 added one of its own (2026-09-23): a 401 names the Vault.** The
  `x-tesseract-vault-id` header lets a phone refuse to unpair when a *different* Vault
  rejects it, and it discloses the `vaultId` to any caller that can reach the port.
  Accepted as interim. Three fix directions, and the invariant any fix must keep, are in
  `docs/records/KNOWN_ISSUES.md` § v0.30.2.

---

## 5. ADR state

- **43 written**, 0001 through 0046 with three gaps. (Counted on disk 2026-09-24 with
  `ls docs/adr/*.md | wc -l`. It was 42 on 2026-09-22; **0046**, the Vault remembers itself,
  was written and built on 2026-09-23 in v0.30.2.)
- **Three reserved and unwritten, all for unbuilt work:** **0021** (v0.17.1's ink overlay),
  **0033** (v0.22's transport), **0034** (v0.23's mobile draft). None may be reused or
  renumbered. Each has a plan — read it rather than re-deriving the decision.
- **Two numbers have left that reserved list, both written after their plan.** **0035**
  (2026-09-15) — v0.21.4's tag-ownership rule, a month after the code; it also records the
  amendment to ADR-0031 that v0.21.4 made (un-filing drops that Collection's stamp), which
  until then lived only in `ROADMAP.md`. An amendment to a settled decision recorded nowhere
  but a build log is exactly the drift ADRs exist to stop. **0045** (2026-09-22) — v0.30's
  rule that an empty surface says why it is empty, reserved and written the same day, which
  is the shortest that gap has ever been.
- **Next free number: 0047.**
- **ADRs 0001–0017 had no `Status` line** and used a bare title; both were normalised on
  2026-09-15. Their bodies were not touched — they predate the
  Context/Decision/Consequences shape, and rewriting them would mean inventing rationale
  nobody recorded.

---

## 6. The largest open item is not a plan

*Rewritten 2026-09-24. Until then it said nine releases sat above release 0.9.0 with not one
of them checked, which stopped being true that week.*

**What has been seen since 0.9.0:**

- **The real phone runs release 0.12.3.** It was walked screen by screen over ADB on
  2026-09-24 for v0.30.4's audit. So the six mobile phases that were stacked unseen in one APK
  (v0.24.5, v0.24.6, v0.24.8, v0.24.10, v0.24.12, v0.26) launch and draw, and a dead launch
  with six candidate causes is no longer the open risk.
- **v0.30.2 and v0.30.3 were worked on test builds of both apps** on 2026-09-23/24: a
  `TesseractTest` release exe driven over WebView2's debug port, and a debug-signed
  "Tesseract Test" APK beside the real app. That run also saw v0.26's "Transcribing"
  notification for the first time on any Android 13+ phone (it needed v0.30.3's permission
  request).
- **v0.28 ran end to end** on a dev build against an online-backup copy of the live Vault
  (§7).
- **v0.30 and v0.30.4 were checked in the browser mock**, which settles layout and nothing
  behind it.

**What has not:** `mobile_test.md` §§ v0.24.5 through v0.26 and § v0.28, and `user_test.md`
§§ v0.24.7, v0.24.9, v0.24.11, v0.24.12, v0.24.13 and v0.27, carry no run record at all.
v0.30.1 and v0.30.4 have never been on a phone. Before v0.30.2 no section of either file had
been worked, for any phase. The builds were daily-driven, which exercises what a person
happens to use and nothing else, so every 🔍 row in `KNOWN_ISSUES.md` is as unverified as it
was.

**Working one `mobile_test.md` section is worth more right now than any phase in §1.** The
two highest-value single checks are the same two as before; only the build changed:

1. **Mobile:** on the phone's 0.12.3, record a memo and lock the screen. Does it transcribe?
   That is v0.26's entire load-bearing claim and no test in this repo can reach it.
2. **Desktop:** on an installed 0.12.x, open a Vault that has boxes. v0.24.9's one-time layout
   pass is the only thing that ever delivers v0.24.7, and a green suite has now certified box
   layout four times.

---

## 7. Built since this file was audited (added 2026-09-22, extended 2026-09-24)

Nine phases landed between `fea3ae3` (0.11.0) and `740675f` (v0.30.4). None of them has a row
in §1–§4, because none was ever "unbuilt" there — but **each one's claims need a different
amount of checking, and lumping them together is how the state of this project gets
misread.** Release map: 0.12.0 = v0.28, 0.12.1 = v0.28.1, 0.12.2 = v0.28.2, 0.12.3 = v0.28.3,
0.12.4 = v0.30 + v0.30.1; v0.30.2–v0.30.4 are in no release yet.

| Phase | Plan | What is settled | What is not |
|---|---|---|---|
| **v0.28** — desktop transcription | `docs/plans/v0.28-the-desktop-transcribes-what-the-phone-cannot.md` | **Verified end to end**, and the only thing in this table that is. `user_test.md` § v0.28 records the 2026-09-21 run against a SQLite online-backup copy of the live Vault: migration 0018 carrying 519 real job rows, the predicate enqueuing exactly the right 4 of 13 memos, `done=4 failed=0`, the 28:30 memo producing the same 10,514 characters as the hand-run, and both half-installed failure messages naming the correct half. Confirmed again by the user 2026-09-22. | The **CPU path** (this machine has an NVIDIA GPU, so cuBLAS is what ran). A **non-AAC-LC** recording. And the `title_summary` jobs that fired afterwards, which all failed on the v0.12 generative slot crashing under VRAM pressure — **not a v0.28 fault, but still an open re-run** with the real app closed. |
| **v0.28.1** — two servers, one directory | ROADMAP § v0.28.1 | 5 cargo tests, proven non-vacuous and separably so: the file layout and the swap. | **Whether either server starts** from its new directory. The reporting machine still holds the poisoned flat `bin/`. |
| **v0.28.2** — the retry that retried nothing | ROADMAP § v0.28.2 | 4 cargo tests over a real partial-index collision, reproduced against a live Vault's database before it was fixed. | **Whether the button now retries in the app.** It cannot be checked on the reporting machine until v0.28.1's directory split is un-poisoned. Carried into v0.30's `user_test.md` section, because the same button now lives on Insights. |
| **v0.28.3** — the llama picker / the local release | ROADMAP § v0.28.3 ×2 | 4 + 7 tests; the picker checked against the **live** GitHub API (`b11099`, HTTP 200). | The **download finishing and the banner clearing**. The **WSL Android path has since run twice**: releases 0.12.3 and 0.12.4 each have an APK, and 0.12.3's is on the real phone. Its `apksigner` output is still not recorded. |
| **v0.30** — an empty feed says why | `docs/plans/v0.30-an-empty-feed-says-why.md`, **ADR-0045 written** | **Layout, visually.** 35 desktop screenshots read by eye 2026-09-22: the empty feed names its cause, the panel sits beside the feed, one rail badge not two, the work pill quiet when idle, both moved Settings controls present. D2's three-column risk **did not bite** and its fallback was not needed. | **Everything behavioural.** The suite has nothing to say about this phase by design (D8: no new data path), and the browser mock cannot catch a bug where the UI is right and the Rust behind it is wrong. Seven checks in `user_test.md` § v0.30 — retry actually retrying, the badge going amber and back, both deep links landing, the moved controls still wired. |
| **v0.30.1** — the queue row renders its row (mobile) | ROADMAP § v0.30.1, `KNOWN_ISSUES.md` § v0.30.1 | **The cause, and that it is now enforced.** `Surface` handed its caller's `className` to a raw `expo-linear-gradient`, which `metro.config.js` drops silently; five callers were losing classes and the transcription-queue row was losing its entire layout. 9 new bun tests statically forbid a `className` reaching a third-party component anywhere in `apps/mobile/src`, **proven non-vacuous** against the shipped line. | **That the row draws.** Release 0.12.4's APK carries it, but the phone runs 0.12.3 and the mobile suite has no renderer, so not one pixel of this has been seen. Ten checks in `mobile_test.md` § v0.30.1 — six on the queue row, four on the screens that silently gain the margins they always asked for. |
| **v0.30.2** — the Vault survives a reinstall | ROADMAP § v0.30.2, **ADR-0046 written** | **Desktop, on an installed build:** 83 checks passing on a `TesseractTest` release exe (install, uninstall with and without app data, reinstall, first run, autostart marker), which found and fixed `choose_vault` not starting Phone sync. **Mobile, on a test APK:** all six checks, including the gray-screen-after-scan fix it found. `scripts/test-installer-hooks.ps1`'s 11 NSIS checks. | The installer's own pages, **an upgrade from 0.12.4** (it runs the old uninstaller, which has no hook), a real logout, and Task Manager's UI. And the installer-kills-`desktop.exe` finding in §4, which needs a decision. |
| **v0.30.3** — disconnect from either side | `docs/plans/v0.30.3-disconnect-from-either-side.md` | **Both apps, on test builds, 2026-09-24:** 17 + 23 desktop checks (native dialogs answered through UI Automation) and ten phone checks, including notification permission and the recording card. The run found and fixed two more bugs, **no confirm dialog in the app ever stopped anything** (nine sites, two of them permanent deletes) and a Disconnect sheet that never opened. | Unsynced changes named before disconnecting (the test Vault had none). Every other confirm dialog stopping on Cancel (Trash first). Recording with the screen off while notifications are denied. |
| **v0.30.4** — Settings says less, both apps line up | ROADMAP § v0.30.4 (no plan file) | **Desktop layout in the browser mock**, every Settings pane in both themes plus Notes, Timeline, Folders, Insights and Trash. 2 bun tests for the ellipsis cap. | **Everything on the phone**: no APK has been built from it. On the desktop, everything the mock cannot reach: the real Tailscale row, Download engine, a real pairing, Back up now, a rebind. The unticked lines in `user_test.md` and `mobile_test.md` § v0.30.4 (13 and 19 on 2026-09-24). |

### The procedure that worked

Two procedures got real checks done in this stretch, and both are repeatable. **v0.28's**: a
dev build against an online-backup copy of the live Vault, with a separate bundle identifier
and `serverEnabled` false. **v0.30.2/v0.30.3's**: a release build under a test identity
(`TesseractTest`, port 7415) driven over WebView2's debug port, beside a debug-signed test APK
(`com.v3sper.tesseract.test`) installed next to the real app, with ADB and UI Automator doing
the taps. Neither touches the real install or the live Vault. **Use them on the rest of the
backlog** rather than waiting for a release to daily-drive, and remember the one trap they
share with a real install: Tauri's installer kills any running `desktop.exe` (§4).

The two highest-value single checks in §6 are unchanged. Nothing in this section displaces
them.
