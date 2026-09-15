# What is left to build

> **Written 2026-09-15** by a full audit of `docs/plans/`, `docs/adr/` and `ROADMAP.md`
> against the code at `7e8a9b8` (Release v0.11.0). Every "not built" line below was
> checked in the source, not inferred from a checkbox — the file and symbol that would
> exist if it were built are named, so the next session can re-check in one grep.
>
> This file is a **standing index**, not a plan. It does not replace any plan; it says
> which plans and which portions of plans have no code behind them. Update it whenever a
> phase lands, and delete a row when its plan is done.

## The short version

Nothing in `docs/plans/` is half-abandoned. The open work sorts into four piles:

1. **Four numbered phases with complete plans and zero code** — v0.17.1, v0.21.5, v0.22, v0.23.
2. **Three standalone plans, part-built** — Tailwind consolidation (phases 5–7), launch-at-startup (phase 3), v1.0 polish.
3. **Two plans parked by an explicit decision** — iOS via EAS, tags as a clustering signal. Neither is a gap; both are decisions with a date.
4. **The verification backlog**, which is larger than all of the above and is the project's own stated standing risk. Nine releases sit above the waterline and none has been worked through.

---

## 1. Numbered phases: planned in full, nothing built

| Phase | Plan | ADR | Verified absent by |
|---|---|---|---|
| **v0.17.1** — SVG ink overlay | `v0.17-custom-canvas.md` §(b) | **0021** (reserved, unwritten) | `CanvasSurface.tsx:104` holds the slot and its comment ("v0.17.1's ink layer"); nothing renders into it. No pen/eraser/connector code anywhere in `apps/desktop/src`. |
| **v0.21.5** — generative concurrency | `v0.21.5-generative-concurrency.md` | none needed | Both bottlenecks the plan names are still there: `ai/chat.rs` passes no `-np` to llama-server, and all three call sites (`jobs/mod.rs:1114`, `sync/mod.rs:673`, `sync/mod.rs:1085`) still hold `state.generative.lock().await` across the request. |
| **v0.22** — encrypted transport | `v0.22-encrypted-transport.md` | **0033** (reserved, unwritten) | `apps/mobile/app.config.ts:44` still sets `usesCleartextTraffic: true`; `apps/mobile/modules/` contains only v0.26's `pipeline-service`, so the native pinned-HTTPS module the plan is built around does not exist. |
| **v0.23** — a mobile draft is a title | `v0.23-mobile-draft-is-a-title.md` | **0034** (reserved, unwritten) | `ai/modelManager.ts:33` still loads `Qwen3-1.7B-Q8_0.gguf` (1.83GB) and `ai/moldParse.ts` still parses `{title, summary, tags}` — the two fields the desktop deletes. |

### Notes that change how these should be read

- **v0.22's exposure narrowed but did not close.** v0.24.11 made `allowLanFallback` default *off*, and v0.25 already refuses to send a search query over it. The LAN path is still cleartext whenever it is switched on, and a sniffed bearer token is still live until revoked. Hashing the tokens protected the database, not the wire.
- **Several later phases cite v0.22's module in the future tense** and that reads as though it exists. `ROADMAP.md` § v0.27 and `docs/plans/v0.27-the-desktop-stops-guessing.md` D4 both say the long-poll "rides" it; the honest statement is that a blocking GET is the shape v0.22 will not have to redo. Corrected inline in `ROADMAP.md` on 2026-09-15.
- **v0.23's own header says its number is provisional** — it depends on nothing and blocks nothing, so it can ship before v0.22 and swap numbers.
- **v0.17.1 and v0.6's deferred connector arrows are the same work.** ADR-0005's "Revision (v0.6)" defers arrows because the overlay that would draw them does not exist. One phase closes both.

---

## 2. Standalone plans, part-built

### `tailwind-consolidation-desktop.md` — phases 5, 6, 7 open

The plan's own header was stale: it said "Phases 4–6 outstanding", while §5 marks Phase 4 **DONE 2026-07-31**. Corrected 2026-09-15. Actual state:

- **Phases 1–4: done, GUI-unverified.** `docs/records/user_test.md` has sections for phases 1–4 and none of them is ticked from a real click-through. Three CSS files are commented out rather than deleted, pending exactly that pass.
- **Phase 5 (docs): mostly done.** `KNOWN_ISSUES.md`'s "Tailwind adoption is deliberately partial" row does name Category D exhaustively and does record what phases 1–4 converted. The `user_test.md` sections exist. What is missing is the ticks.
- **Phase 6 (`ctx-menu.css`): not started, and correctly gated.** The file is still 43 lines at `apps/desktop/src/ctx-menu.css`. The gate is phases 1–5 landing clean, and clean means the `user_test.md` rows are ticked. They are not. `folders.css` was moved to Category D permanently by the user's decision on 2026-07-31 and is not part of this.
- **Phase 7 (the type scale): not started.** `styles/global.css` has no `--text-meta`/`--text-hint`/`--text-body`/`--text-title`/`--text-head` block, and 51 inline `fontSize:` sites remain in `apps/desktop/src`. This is the one phase permitted to change pixels.

### `launch-at-startup.md` — phase 3 (macOS) open

Phases 1 and 2 shipped together as **v0.19.7**. Phase 3 has not started and is gated on ADR-0019's signed macOS build. Partial credit: `lib.rs:67` already configures `tauri_plugin_autostart::MacosLauncher::LaunchAgent`, so the autostart half is nominally cross-platform. The tray half and a signed build are the real gap, and neither has been exercised.

### `v1.0-polish.md` — five open items, two debts already paid elsewhere

Open (`ROADMAP.md` § v1.0):

- Swap-test the documented fallback models against the defaults — the ADR-0008 abstraction audit.
- Performance/RAM pass against the 16GB budget — confirm batch jobs load and unload rather than staying resident.
- Backup/restore drill: actually restore from the external SSD once, end to end.
- The **flag register** — every flag from v0.1–v0.12 explicitly dispositioned.
- The soak test: ≥3 weeks of exclusive daily use with the old tools retired.

Two of the "never-scheduled ADR debts" the plan lists have since been paid outside it, and the plan text has not caught up: the **tray icon / background-activity indicator** landed in v0.19.7 and got its two-polarity glyph in v0.24.12, and **packaged builds** landed via ADR-0015/0018 and `bun run release`. The iOS feasibility re-check was done on 2026-07-20 and parked at `ios-eas-lane.md`.

---

## 3. Parked by decision — not gaps

| Plan | Decided | Why it is parked |
|---|---|---|
| `ios-eas-lane.md` | 2026-07-20 | Android is not soak-tested, there is no Mac for on-device debugging, and the audience is one friend-tester against a $99/year fee. ADR-0011 already called iOS far-future. Revisit after the Android soak and v1.0. |
| `tags-as-a-clustering-signal.md` | 2026-07-30 | Measured on the real Vault at 21 Objects and the tag distribution was too thin to blend with. **Would need its own ADR** — it changes what a Collection is *computed from*, which is a domain-model decision. Distinct from ADR-0035, which only lets a tag choose among Collections that already exist. |

---

## 4. Open portions inside otherwise-finished phases

| Phase | What is open | State |
|---|---|---|
| **v0.5** | Native OCR tier 1 (`Windows.Media.Ocr`) ahead of the VLM fallback | Not built — no reference anywhere in `src-tauri`. The VLM caption prompt extracts legible text and that is the whole OCR story on desktop. Conditionally revisited in v1.0 §5.4: build it only if the VLM path proves too slow at real scale. Mobile ML Kit is unaffected. |
| **v0.6** | Connector arrows on Canvas writing a `relationships` row | Deferred — ADR-0005 "Revision (v0.6)". Same work as v0.17.1. |
| **v0.18** | Editable transcript | Deferred deliberately. `content` is the embedding/FTS input *and* the enrichment input, and NoteEditor's autosave would run `deriveTitle` over it and overwrite the memo's title 600ms after opening. It needs a save path of its own, not a prop. |
| **v0.18** | Transcript search-hit highlighting | Blocked: `run_search` does not return the matched span. |
| **v0.18** | Word-level timestamps → tap-a-line-to-seek | `whisper.rn` can emit them; nothing stores them. A mobile pipeline + schema change, not a UI one. |
| **v0.24.3** | "Decide the space question" | Downgraded, not closed. Search compares in **raw** space while Sync compares in the mean-centred one. |
| **v0.20.2 / v0.20.6 / v0.20.7 / v0.21 / v0.24.12** | Five items | All marked out-of-scope *by decision* in their own sections (mobile folder thumbnails, re-stamping a renamed Collection, photo share/swipe, the LAN fallback, the stale green launcher webps Android cannot drop). They read as unchecked boxes but are not work items. |

### Closed by this audit, not by new work

Three things were built and never ticked. Verified in code and ticked on 2026-09-15:

- **v0.13 (Markdown Notes & Obsidian Import) — all seven boxes.** `content_format` exists on both apps, `lib/markdown.ts` is the codec, `Notes.tsx` offers the format at creation, `obsidian/mod.rs` holds `import_obsidian_vault`, `import_placement` is a live insight kind, `sync::check_unreviewed_imports` gates Sync behind `Board.tsx`'s dialog, and `app/note/[id].tsx` gates markdown read-only on mobile.
- **v0.8.5's mobile tombstone pull.** Deferred out of that phase because no mobile app existed; delivered in v0.11 as `GET /tombstones?since=` plus mobile's step-5 pull, which also drops the cached attachment files.
- **`v0.16-keyboard-shortcuts.md`'s status header** said "planned → in progress". All three parts shipped: `lib/shortcuts.ts` + `use-shortcuts.ts`, `VaultConfig.shortcuts`, `KeyboardSection.tsx`, `lib/inbox-paste.ts` mounted in `App.tsx`, `lib/undo.ts`, `ShortcutsHelp.tsx`.

`auto-update.md` and `fix-drag-drop-elevation.md` are likewise done — the updater ships (`lib/updater.ts`, ADR-0018) and the drag-drop root cause was Windows UIPI, recorded as fixed-and-verified in `KNOWN_ISSUES.md`. The one leftover from the drag-drop plan is its §3 ask for a `user_test.md` troubleshooting row, which was never added.

---

## 5. ADR state

- **39 written**, 0001 through 0042 with three gaps.
- **Three reserved and unwritten, all for unbuilt work:** **0021** (v0.17.1's ink overlay), **0033** (v0.22's transport), **0034** (v0.23's mobile draft). None may be reused or renumbered. Each has a plan; read it rather than re-deriving.
- **0035 was the fourth reserved number and is now written** — v0.21.4's tag-ownership rule, written 2026-09-15, a month after the code it describes. It also records the amendment to ADR-0031 that v0.21.4 made (un-filing drops that Collection's stamp), which had lived only in `ROADMAP.md`.
- **Next free number: 0043.**
- **ADRs 0001–0017 had no `Status` line** and used a bare title; both were normalised on 2026-09-15. Their bodies were not touched — they predate the `## Context` / `## Decision` / `## Consequences` shape, and rewriting them would be inventing rationale.

---

## 6. The largest open item is not a plan

**Nine releases sit above the verification waterline (0.9.0, 2026-08-15) and not one of them has been checked.** Release 0.11.0's APK is the first build that contains v0.24.8's Browse grid, v0.24.10's Timeline filter, v0.24.12's regenerated icons and v0.26's foreground service — six mobile phases in one untested build, where a launch failure would have six candidate causes.

Neither `docs/records/user_test.md` nor `docs/records/mobile_test.md` has ever been worked through section by section, for any phase. The builds were daily-driven, which exercises what a person happens to use and nothing else. Every 🔍 row in `KNOWN_ISSUES.md` is exactly as unverified as it was.

Working one `mobile_test.md` section is worth more right now than any phase in §1.
