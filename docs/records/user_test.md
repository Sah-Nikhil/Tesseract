# Tesseract — Desktop Verification Checklist

What to click through and check on the **desktop** app, phase by phase. For install/run/test *commands*, see [`docs/ops/run.md`](../ops/run.md) — this doc is checklist-only. For the **mobile** app, see [`docs/records/mobile_test.md`](mobile_test.md) (needs a paired, running desktop — v0.10/§v0.10 below — to be useful at all).

**Current state:** the last full *numbered* UI phase is **v0.10** (on top of v0.9 Search & Timeline, v0.8 Filing System, v0.8.5 Trash, v0.7/v0.7.5 Insights + SigLIP2), but a run of interstitials has landed on top of it and each has its own section below: the post-v0.12 **UI overhaul** (theme/shadcn/Geist/lucide), **v0.14.5** (AI storage location), **v0.15.3** (box auto-grow + auto-file on create), **v0.16** (keyboard shortcuts, global paste-to-Inbox, undo) and **v0.16.1** (voice-memo titles, duration, audio playback). v0.12 itself added small, no-new-UI backend changes (§v0.12) for the mobile voice-memo pipeline. **v0.17 (Custom Canvas) is only partly built** — the Inbox was refactored onto a shared `<CanvasSurface>` and a schema migration landed, but the Custom Canvas screen itself does not exist yet (§v0.17). Canvas connector arrows are still **deferred**, not built (§v0.6).

> ⚠️ **Standing disclaimer, applies to every checklist below:** everything compiles and typechecks clean, and has unit-test coverage where noted, but **nothing has been clicked through by me** — no GPU, no downloaded models, no way to drive an actual window from this build environment. Treat every unchecked box as genuinely unverified until you check it yourself. Phase sections below only call out *additional*, phase-specific unverified risk (a particular guessed constant, a platform quirk) — the general "never seen a GUI" caveat is this one banner, not repeated per phase.

---

## v0.1/v0.2 — First run & Note editor

- [ ] **Vault picker.** First launch shows "Welcome to Tesseract" → **Use default** (or **Choose Vault folder…**).
- [ ] **Vault created** at `C:\Users\<you>\TesseractVault\`, containing `tesseract.db` and `attachments\`.
- [x] **Title auto-derives.** **+ New** (`Ctrl+N`), type a first line → after ~1s the sidebar title updates to it (no separate title field, Apple-Notes-style).
      *2026-09-28 run (test desktop).*
- [x] **Formatting toolbar** — bold/italic/underline/strike, H1/H2/H3, bullet/numbered/checklist lists, blockquote, code block — each applies and survives relaunch.
      *2026-09-29 (test desktop): all eleven applied from the toolbar; the four marks and seven block formats read back after a relaunch.*
- [x] **Checklist**: 3 items, nest one (Tab), tick one → relaunch → states intact.
      *2026-09-29 (test desktop): three items, two nested with Tab, one ticked; intact after a relaunch.*
- [x] **Table**: insert (⊞, 3×3), +Row/+Col/−Row/−Col → persists.
      *2026-09-29 (test desktop): 3×3 → +Row 4×3 → +Col 4×4 → −Row 3×4 → −Col 3×3; there after a relaunch.*
- [x] **Paste image** into a note → renders inline instantly; a file appears in `attachments\`, an `attachments` DB row exists, but **no new `objects` row** (ADR-0001 — inline images aren't independent Objects). Drag-drop works too.
      *2026-09-29 (test desktop): shown at once; `attachments/….png` on disk with its `attachments` row; no new image Object.*
- [x] **Image persists** after relaunch.
      *2026-09-29 (test desktop): loads after a relaunch.*
- [x] **Pin to top** (hover a row → Pin) → jumps to Pinned section, survives relaunch. DB: `list_pinned=1`, `pinned` **still 0** — this pin never touches Sync classification.
      *2026-09-29 (test desktop): `listPinned` true, `pinned` false; kept after a relaunch.*
- [x] **Typing test**: ~30s continuous typing, autosave firing — no cursor jumps, no lost characters.
      *2026-09-29 (test desktop): 1,460 characters over 46 s with autosave running, all intact.*
- [x] **Undo/redo** (`Ctrl+Z`/`Ctrl+Y`) across formatting and image insertion.
      *2026-09-29 (test desktop): Ctrl+Z / Ctrl+Y took out and put back a pasted image and a bold mark.*
- [x] **Search**: 30+ notes → sidebar search filters by title/snippet, scrolling stays smooth.
      *2026-09-29 (test desktop): 92 notes; "Search notes…" narrowed the list to the match.*
- [x] **Delete**: hover → Delete → confirm → gone from list + DB, stays gone after relaunch (even if it had an image — the file is deliberately left on disk this phase).
      *2026-09-29 (test desktop): now Move to Trash with the in-app dialog; gone from the list, `deleted_at` set, still trashed after a relaunch.*

Autosave fires 600ms after you stop typing, flushed on note-switch/blur/quit — no save button. Killing the app *inside* that 600ms window can lose the last few keystrokes; nothing older is at risk.

---

## v0.3 — Inbox bulletin board + Drawings

The app opens on the **Inbox**: a custom pan/zoom DOM board (not Excalidraw — that was a v0.3-era redesign, see "Known deviations"). Left rail: 🗂️ Inbox / 📝 Notes.

- [x] **Backfill + pan/zoom.** Existing notes appear as cards; drag empty space to pan, wheel to zoom toward cursor.
      *2026-09-29 (test desktop): 132 of 132 Inbox Objects drawn; a drag on empty board panned; the wheel zoomed 0.6 → 0.66 with the point under the cursor fixed.*
- [x] **New note** (＋ Note) → card appears, opens in editor, edits reflect back on the card.
      *2026-09-29 (test desktop): opens the editor; the typed text shows on the card.*
- [x] **Images render inline** — drag a file from Explorer or paste a screenshot → real picture as a card (new `objects` row + `attachments` row). Pasting *inside* a note still makes no `objects` row.
      *2026-09-29 (test desktop): a pasted screenshot became an image card (one new Object); an image pasted inside a note made none.*
- [x] **PDF / bookmark** (＋ PDF drag-in, ＋ Bookmark URL prompt or bare-URL paste) → correct card type.
      *2026-09-29 (test desktop): a PDF through Tauri's drop event (not a real Explorer drag) and a pasted URL each got the right card.*
- [ ] **Open a card**: double-click or right-click menu → note→editor, image→lightbox, PDF→OS viewer, bookmark→browser, drawing→drawing editor.
      *2026-09-29 (test desktop): note → editor, image → lightbox, drawing → drawing editor: pass. PDF and bookmark not opened (they launch outside apps).*
      *2026-10-02 (test desktop, over CDP): partial. A bookmark opened in the default browser by double-click and by Open; the PDF's hand-off to the OS viewer was not confirmed.*
- [x] **Boxes + pinning**: ▢ Box → name it → drag a card's center into it → toast "Moved · pinned", DB `primary_collection_id` set + `pinned=1`. Drag back out → `primary_collection_id=NULL`, `pinned` **still 1**. Moving a box never re-files its cards.
      *2026-09-29 (test desktop): a card dragged into a box is filed ("Moved · filed here"); since v0.19.4 filing no longer pins.*
- [x] **Drawings** (＋ Drawing, the only place Excalidraw runs): full editor, sketch → back to Inbox → live thumbnail, reopens editable, autosaves.
      *2026-09-29 (test desktop): a rectangle autosaved (1 element); the card shows an SVG thumbnail; it reopens editable.*
- [x] **Persistence**: relaunch → all cards/positions/boxes/drawings reproduce.
      *2026-09-29 (test desktop): after Quit from the tray and a relaunch, all 135 cards at the same positions, 13 boxes, the drawing's thumbnail.*
- [x] **Delete**: right-click → Delete → confirm → gone from DB.
      *2026-09-29 (test desktop): Move to Trash from the card menu, in-app dialog, `deleted_at` set.*

**Known deviations:**
- The Inbox is a custom DOM board, not Excalidraw (ADR-0010) — Excalidraw now lives only in the Drawing editor.
- Drag-drop/＋Image/＋PDF copy files disk-to-disk in Rust (not through the JS bridge); paste still ships bytes. Attachment paths are Vault-relative (ADR-0009 portability).
- Box **resize** isn't wired (fixed size, movable only).
- Drawings fetch fonts from a CDN at runtime — first open wants network.

---

## v0.4 — Sync

**Setup:** `llama-server` binary + EmbeddingGemma model — see [`docs/ops/run.md` §3](../ops/run.md#3-ai-model-setup-desktop--one-time-needed-for-syncgenerativecaptioningimage-embedding). Settings (⚙️) should show ✓ under "Text embedding" before testing.

Seed ~24 objects across 3 obvious topics (e.g. 8 F1 notes, 8 recipes, 8 Rust snippets) plus 3 you manually drag into a box named "Keep" (pinned):

- [x] New note → within ~20s a background drain embeds it; GPU process spins up briefly, idles after 60s.
      *2026-09-29 (test desktop): embedded after 21 s; the embedder and Qwen3 started for it; Qwen3 exited at +39 s, the embedder about 60 s after its last use (+81 s).*
- [x] **⟳ Sync** → summary toast (`N embedded · M filed · K new · … · P pinned untouched`); ~3 new "Cluster N" boxes appear with topically-correct cards.
      *2026-09-29 (test desktop): Sync made 3 new named clusters: "Wiki 0929" (the three wiki test notes), "Drawing" (three drawings) and "Failed Transcripts" (three phone screenshots, a loose name). No seeded topics.*
      *2026-10-02 (test desktop, over CDP): 24 seeded notes (F1, recipes, Rust); toast "0 embedded · 132 filed · 5 new · 47 loose · 55 pinned untouched · 5 named · 35 tagged"; new boxes "F1 Analysis" (8 of 8), "Rust Concepts" (7 of 8), "v0315chk Recipes" (6 of 8).*
- [x] The 3 "Keep" objects and their box didn't move (`pinned=1` in DB).
      *2026-10-02 (test desktop, over CDP): partial. The 3 hand-filed notes kept their box and the box's origin stayed put, but Sync filed 2 recipes into the same user box, which grew and re-flowed its cards.*
      *Passes as meant: the user, 2026-10-02, "yes of course it should" (Sync may file into a box
      the user made), and ADR-0024 gives a hand-filed card's position to the box.*
- [x] Off-topic strays stay loose, not force-filed.
      *2026-10-02 (test desktop, over CDP): three off-topic notes stayed loose through three Syncs.*
- [x] Re-sync with no changes → ~0 moved (stability).
      *2026-09-29 (test desktop): no new clusters; 9 of 203 Objects changed Collection, 8 of them from my own File as Collection landing mid-run, so about one from Sync.*
- [x] Edit a note to a new topic → Sync re-files it (unpinned = Sync-owned). Drag a card into a different box → now `pinned=1`; further edits don't move it. Right-click **Un-pin** → Sync re-files it again.
      *2026-10-02 (test desktop, over CDP): read under ADR-0024 (`filed_by_user`, not `pinned`). An edited note moved boxes on Sync; a dragged note stayed through an edit; dragged out, Sync filed it again. The first drag-out didn't un-file the card (no toast); a retry did.*
- [x] Quit the app → no `llama-server.exe` left in Task Manager.
      *2026-09-29: failed (a loaded `llama-server` outlived Quit); fixed in v0.31.1, after which nothing was left.*
- [x] Delete an object → its `object_embeddings_text` rows are gone.
      *2026-10-02 (test desktop, over CDP): trashing kept the row (Sync filters `deleted_at`); purging removed it.*

Placeholder names ("Cluster 1"…) only appear without the generative model (v0.5) installed.

**Unverified beyond the standing disclaimer:** the embed→cluster→Sync path has never actually run — expect to tune `sync/config.rs`'s assign threshold, DBSCAN eps, and the EmbeddingGemma prompt prefix together based on what you see.

---

## v0.5 — Generative layer

**Setup:** Settings (⚙️) is a model manager — download Generative (Qwen3-8B) and Captioning (SmolVLM2) there; see `docs/ops/run.md` §3. Downloads resume if interrupted. A queue counter shows pending enrichment jobs (first launch queues the whole existing corpus).

- [x] **Titles/summaries**: let the queue drain → every Object gets `ai_title`+`ai_summary` in the DB; your own note titles are never overwritten.
      *2026-09-29 (test desktop): every image, drawing and note with text has both; the exceptions are 10 empty notes, bookmarks whose preview failed and a textless PDF. 52 user titles stand beside different AI titles.*
- [x] **Captions**: an image Object's `content` fills with a description + legible text, gains a text embedding → clusters with related text in Sync.
      *2026-09-29 (test desktop): all 15 images captioned; a pasted screenshot got "Screen shows about a failed transcription." Clustering with related text not checked.*
- [x] **Note-embedded images** (ADR-0001): `attachments.extracted_text` fills, still no image Object row.
      *2026-09-29 (test desktop): an image pasted into a note got 264 characters of `extracted_text`, and no image Object.*
- [x] **PDFs**: `content` holds real extracted text, titles/summaries reflect it (not the filename).
      *2026-09-29 (test desktop): five study PDFs (copied from the user's folder with permission) and one printed from the app: text extracted (6.5–15k characters) and titled from their content ("Binary Search Tree operations and properties", "Stack ADT and Expression Parsing…"), not the file name, within 2 minutes.*
- [ ] **Sync tail**: toast ends "… · N named · M tagged" — real cluster names, ≤5 sensible tags per object, an F1-ish note reuses `f1` rather than inventing `formula-one`, pinned objects' tags untouched.
      *2026-09-29 (test desktop): the toast ends "· 0 named · 36 tagged"; no Object has more than 5 AI tags. Cluster names and tag reuse need the seeded topics.*
      *2026-10-02 (test desktop, over CDP): partial. "5 named · 35 tagged", real names, at most 5 tags per Object, `f1` reused, a pinned Object's tags kept. Many tags unrelated (a piano note got guitar-practice, a chess link openai).*
- [ ] **Graceful degradation**: delete the generative model → Sync still clusters, toast says "AI naming/tags skipped (model not installed)".
      *2026-09-29 (test desktop): with Qwen3's file renamed under the running app, Sync still clustered (61 filed) but the toast said only "0 named · 0 tagged", no "skipped" line: the skip is decided by the loaded model handle, which already existed. The in-app Delete path (which would delete the file) not tried.*
- [x] **Idle check**: with the app idle, `ai_title`/`ai_summary`/captions may change — `object_tags`/`collections`/`primary_collection_id` never do outside a user action or Sync (mutation boundary).
      *2026-10-02 (test desktop, over CDP): two snapshots 7 min apart: only AI fields changed; tags, Collections and every `primary_collection_id` unchanged outside explicit actions.*

**Unverified beyond the standing disclaimer:** JSON-constrained output and the captioning endpoint are the two riskiest untested pieces here.

---

## v0.6 — Relationships & Knowledge Graph

No new setup. Two of three planned linking mechanisms shipped (wikilinks, picker) — canvas connector arrows were deferred (see below).

- [x] **Wikilink**: type `[[` in a note → filtered popup (arrows to move, Enter to insert, Escape to cancel) → DB `relationships` row (`relatedTo`, `manual_wikilink`).
      *2026-09-28 run (test desktop).*
- [x] **Wikilink chip**: click → note opens in editor, non-note opens Inspector; renaming the target updates the chip's text on next render (re-resolved, not frozen).
      *2026-09-29 (test desktop): a note chip opens the note; an image chip opens the image's Inspector; renaming the target changed the chip's text. The [[ popup closes at the first space, so only one-word queries work (KNOWN_ISSUES).*
- [x] **Delete a wikilink**: remove the chip, wait for autosave → its `relationships` row is gone.
      *2026-09-29 (test desktop): deleting the chip removed its `manual_wikilink` row.*
- [x] **Inspector** (Notes header button, or Board right-click → Inspector): type/dates, Pin/Un-pin, Tags, Relationships (outgoing) + Backlinks (incoming), Link to….
      *2026-09-29 (test desktop): type and dates, tags, outgoing relationships, backlinks (the target lists the source) and Link….*
- [x] **Picker link**: Link to… → search → pick type/target → row under Relationships, shows under the target's Backlinks. DB `origin='manual_picker'`.
      *2026-09-29 (test desktop): Link… → a PDF, origin `manual_picker`.*
- [x] **Dedupe**: link the same A→B pair + type via both wikilink and picker → only one DB row (`UNIQUE(from,to,type)`).
      *2026-09-29 (test desktop): a picker link on top of an existing wikilink between the same two notes left one row.*
- [x] **Retype**: change a relationship's type dropdown → persists after relaunch.
      *2026-09-29 (test desktop): relatedTo → partOf saved; not yet re-read after a relaunch.*
      *2026-09-29: partOf was still there after a relaunch. But the next save of the note re-created a relatedTo row from its chip, so that pair now has two links (KNOWN_ISSUES).*
      *2026-09-29, after v0.31.1's fix: retyped to Part of, edited the note, still one link (the retyped one, now hand-set).*
- [x] **Tags pin**: Inspector → add a tag → chip appears, `pinned` flips to 1 (check DB, or that Sync stops re-filing it). Remove a tag → same pin side-effect.
      *2026-09-29 (test desktop): the tag was added and `pinned` stayed 0, which is right since ADR-0024 ("tagging is not pinning"); this line predates it.*
- [x] **Cross-type link**: note ↔ image/PDF, not just note-to-note.
      *2026-09-29 (test desktop): note → PDF through the picker, note → image through a wikilink.*

**Known deviations:**
- **Canvas connector arrows are deferred, not built** — the plan assumed the v0.3 Excalidraw-as-Inbox bridge, which v0.3's own redesign removed (no arrow-drawing primitive on the custom board). See ADR-0005 "Revision (v0.6)".
- **No dedicated search command** — the `[[` popup and picker filter client-side over the already-fetched Object list; fine at single-Vault scale, real search is v0.9.

---

## v0.7 / v0.7.5 — Insights + image embeddings

**Setup:** optional SigLIP2 download (Settings → Image embedding, ~186MB) for the image↔image half of duplicate detection — text-space detection needs nothing new. Runs in-process (ONNX Runtime), no subprocess/port.

Seed first: a verbatim-duplicated note, two ~80%-overlapping notes, ~6 notes sharing a Collection/≥2 tags on one topic (relationship-suggestion needs this corroborating structure, not just similarity), near-duplicate tags (`f1`/`formula-one`, `recipes`/`recipies`), and two similar screenshots (needs SigLIP2). Then **⟳ Sync** or relaunch (scan runs opportunistically, ~12h cadence).

- [x] **Badge, no toast** — 💡 Insights nav item gets a pending-count badge, no popup (background advisor, not a notifier).
      *2026-09-29 (test desktop): the rail carries one badge (here the amber failed-job count, which takes precedence since v0.30); no popup.*
- [x] **Feed contents**: verbatim pair (~99%), near-pair, a relationship suggestion **with evidence chips**, both tag-duplicate pairs, and (if SigLIP2 installed) the screenshot pair.
      *2026-09-29 (test desktop): 103 cards: 25 possible duplicates, 42 related-note suggestions with a type picker, 36 duplicate-tag pairs, and tag-from-Collection cards. Evidence chips and image pairs not looked at.*
- [x] **Nothing mutates on its own** — before touching any card, `relationships`/`object_tags`/`tags`/`objects` match exactly what you seeded.
      *2026-10-02 (test desktop, over CDP): Insights Refresh plus a background scan: relationships, tags and Collections unchanged.*
- [x] **Dismiss is durable**: dismiss the near-pair → gone, doesn't reappear after re-Sync/relaunch.
      *2026-09-29 (test desktop): a dismissed duplicate-tag pair did not return after Refresh.*
- [x] **Duplicate → Link**: verbatim pair → "Link as duplicates" → `duplicateOf` relationship in both Inspectors.
      *2026-09-29 (test desktop): "Link as duplicates" wrote a `duplicateOf` row.*
- [x] **Duplicate → Merge**: a different pair → pick survivor → confirm → loser gone (hard-deleted, dialog warns), tags/relationships/attachments moved to survivor.
      *2026-09-29 (test desktop): "Merge…" → "Keep which one?" → Confirm merge; the loser (a Drawing) went to Trash, restorable (§ v0.8.5), not hard-deleted.*
- [x] **Relationship → Link**: approve the suggestion (adjust type if wanted) → real relationship appears.
      *2026-09-29 (test desktop): Link on a related-notes card added a relationship.*
- [x] **Tag merge**: approve the tag-duplicate → objects retagged, losing tag gone.
      *2026-09-29 (test desktop): cue-test-2 / test-2 → Merge tags; test-2 is gone.*
- [x] **Re-scan doesn't re-suggest**: after approving/merging everything, Sync again → none of it reappears.
      *2026-09-29 (test desktop): after Refresh none of the dismissed, merged or linked suggestions came back (34 / 41 / 23 cards before and after).*
- [x] **Cross-surface touchpoint**: an object still in a pending insight shows a "💡 Suggestions available" button in its Inspector → jumps to the filtered feed.
      *2026-10-02 (test desktop, over CDP): shown for an Object with a pending suggestion, absent for one without; it opens Insights filtered to that card.*

**Unverified beyond the standing disclaimer:** threshold feel (`insights/config.rs`'s D4-D6 constants are starting points); if the screenshot pair never surfaces despite SigLIP2 being installed, the ONNX export's output-tensor name is a guess (`pooler_output`, falls back to the model's last output) — report whether embeddings wrote at all vs. wrote with wrong similarity.

---

## v0.8 — Filing System (Folder & Tag views)

No migration, no model. 📁 Folders is a second rendering of the same Collections already visible as Board boxes — one table, one write path, can't disagree.

- [x] **Folder tree**: *Unfiled* at top, then user boxes, then Sync clusters (👤 vs 🤖 badge), live member counts; a folder with tagged members shows tag subfolders.
      *2026-09-29 (test desktop): Unfiled (105) first, then each Collection with its count. User vs Sync glyphs and tag subfolders not looked at.*
- [x] **Live agreement**: move a card on the Board → already reflected in Folders with no refresh (and vice versa).
      *2026-09-29 (test desktop): a card filed from Folders sat inside its box on the Board with no refresh.*
- [x] **Move via Folders**: drag onto a tree folder (or "Move to…") → toast "Moved · pinned", and the Board shows it physically repositioned inside the box on next visit.
      *2026-09-29 (test desktop): Move to… → "Moved · filed here"; on the Board the card is inside the box, which grew to fit.*
- [x] **Tag browser**: every tag + usage count, sortable; click → member list.
      *2026-09-29 (test desktop): FAIL: every tag's member list was empty ("Nothing here." under "15 object(s)"), with no error shown: `list_tag_members` failed on an ambiguous `source` column. Fixed in v0.31.1 (KNOWN_ISSUES). Counts and both sorts: pass.*
      *2026-09-29, after the fix (rebuilt test desktop): #hackerhut lists its 15 members.*
- [x] **Tag rename/merge/delete**: rename-to-existing merges instead of erroring; multi-select **Merge…** picks a survivor; delete shows affected-object count and does **not** re-pin them (vocabulary-wide edit, not per-object).
      *2026-09-29 (test desktop): renaming onto an existing name merged ("Merged into existing tag…"); Delete said "Removes it from 2 object(s)". Multi-select Merge… not tried.*
- [x] **Collection rename/merge/delete**: rename via prompt; merge unites members + deletes loser's box, pins untouched; delete offers "let Sync re-file members" (checked = unpins too).
      *2026-09-29 (test desktop): rename; merge moved the member and removed the loser; delete left its 3 members Unfiled and offered "Let Sync re-file the members".*
- [x] **Empty-cluster cleanup**: a Sync-created box hitting zero members gets swept ("N empty collection cleaned up" in the toast) — a **user**-created empty box never auto-deletes.
      *2026-10-02 (test desktop, over CDP): emptying Sync's "Rust Concepts" by hand: "1 empty collection cleaned up"; two empty user boxes survived.*

**Unverified beyond the standing disclaimer:** native HTML5 drag-and-drop (not the Board's custom pointer-drag) and the merge/delete dialogs specifically.

---

## v0.8.5 — Trash

No migration, no model. Every "Delete" in the app now soft-deletes.

- [x] **Soft delete**: gone from note list/Board/Folders/Tag counts/search immediately; DB `deleted_at` set, row still exists.
      *2026-09-29 (test desktop): gone from the Notes list, the Inbox and Ctrl+K at once; `deleted_at` set, the row kept.*
- [x] **Trash view** (🗑️ at the bottom of the rail): shows "N days remaining."
      *2026-09-29 (test desktop): "15 days remaining".*
- [x] **Restore**: back everywhere, same box/tags/pin state — true undo, not a re-creation.
      *2026-09-29 (test desktop): a note came back still pinned; a Custom Canvas came back with its 6 items at the same spots (§ v0.17).*
- [x] **Delete now**: strong confirm → gone for real (no `objects` row, new `object_tombstones` row with `purged_at`, attachment file removed from disk if any).
      *2026-09-29 (test desktop): "Delete permanently now" → "Permanently delete …? This cannot be undone." → row gone, `object_tombstones.purged_at` set, the attachment file removed.*
- [x] **15-day purge** (force it: `UPDATE objects SET deleted_at = deleted_at - 16*24*60*60*1000 WHERE id='<id>';` and `DELETE FROM sync_jobs WHERE job_type = 'purge_trash';`, then relaunch) → purged by the first job drain, tombstone written, same as above. *(Corrected 2026-09-29: the purge is a `purge_trash` job queued at most once a day, so without clearing the last one a relaunch purges nothing.)*
      *2026-09-29 (test desktop): back-dated 16 days and the `purge_trash` job cleared as written; after a relaunch the row was gone and a tombstone written.*
- [x] **Merge-loser → Trash, not oblivion**: approving a v0.7 duplicate merge leaves the loser restorable in Trash.
      *2026-09-29 (test desktop): the Insights merge loser sits in Trash with `deleted_at` set.*
- [x] **Sync/Insights ignore trashed items** entirely.
      *2026-10-02 (test desktop, over CDP): of two identical notes, the trashed one stayed loose, untagged and in no insight; the live one was filed, tagged and paired as a duplicate.*

**Unverified beyond the standing disclaimer:** the Trash screen itself has never been clicked through, though the two riskiest pieces of *logic* underneath it (FTS index maintenance, purge job's transaction/tombstone-writing) are covered by real `cargo test` runs, not just compile checks.

---

## v0.9 — Search & Timeline

**Setup:** none beyond v0.4's embedding model — without it, Search runs keyword-only (small amber hint says so).

- [x] **`Ctrl+K` popup** (or 🔍 rail icon) → focused Spotlight-style box.
      *2026-09-29 (test desktop): the box has focus.*
- [x] **Live dropdown**: a few letters of an existing title → ranked list (≤6) within ~150ms, instant even on first use (keyword-only, no model spawn).
      *2026-09-29 (test desktop): "Binary" → first hit 144 ms after the last key, 3 PDFs listed.*
- [x] **Dropdown click**: Note/Drawing opens directly; anything else jumps to the full Search screen pre-filled with that object's title as the query.
      *2026-09-29 (test desktop): a note opens directly (§ v0.17); a PDF opened the full Search screen with "15 BST_study.pdf" as the query.*
- [x] **Enter** → full Search screen, hybrid search runs.
      *2026-09-29 (test desktop): "funding to study abroad" + Enter ran the full search and found the DAAD note, which shares no words with it.*
- [x] **Board view**: dashed frame, ranked grid (`#1`, `#2`…, top 50); drag repositions within the board only (nothing persisted — intentionally ephemeral); right-click removes from view (curation only, doesn't touch the object).
      *2026-09-29 (test desktop): "tree" → 8 ranked cards in a dashed frame. Dragging not tried.*
- [x] **Filters**: Type/Tag/Collection/date chips (same set Timeline uses) narrow and re-run the search.
      *2026-09-29 (test desktop): Type = PDF took "tree" from 8 results to 3, all PDFs.*
- [x] **List toggle**: fuller ranked list (≤300) with checkboxes, rows beyond top-50 unchecked by default.
      *2026-09-29 (test desktop): List view shows checkboxes, all 8 ticked; the "beyond 50 unticked" part needs a query with more than 50 results.
      Run 2 (`search-list.mjs`): "run" → "52 results", List view has 52 rows, the first 50 ticked and rows 51–52 not, "50 selected".*
- [x] **File as Collection**: with results checked → name prompt → a real Collection appears on the Inbox immediately, members pinned, open to future Sync growth like any Collection.
      *2026-09-29 (test desktop): 8 Objects filed into "Search filed 0929", which appeared as a box on the Inbox. Members are `filed_by_user`, not pinned (ADR-0024 since this line was written).*
- [x] **Search History**: recent distinct queries clickable to re-run; resubmitting the same query back-to-back doesn't duplicate the entry.
      *2026-09-28: failed (a repeated query was listed twice); fixed and re-checked in v0.31.1.*
- [x] **Semantic check** (embedding model installed): a topically-related but non-literal phrase still surfaces, ranked below exact keyword hits.
      *2026-09-29 (test desktop): see Enter above; the DAAD note came back with no keyword in common.*
- [x] **Timeline** (🕒 rail icon): Today/Yesterday/This Week/month/year buckets in **local time** — something created a minute after midnight lands in Today.
      *2026-09-29 (test desktop, `timeline.mjs`): PARTIAL: the first 180 rows fall under TODAY and
      YESTERDAY, as their dates say; the minute-after-midnight case needs a capture at that hour.*
      *2026-10-02 (test desktop, over CDP): every Object from local Oct 1, including one at 00:01:07 IST (Sept 30 UTC), sits under Yesterday.*
- [x] Same filters narrow Timeline; **Load more** paginates (not true infinite scroll).
      *2026-09-29 (test desktop, `timeline.mjs`): 120 rows with a Load more button, 180 after
      one click; Type = Note narrowed it to 60 notes, Load more still offered.*
- [x] **Exit criterion check**: Timeline (Type=Note + date≥2024) and Search ("F1" + same filters) surface the same underlying notes, just ranked vs. bucketed.
      *2026-10-02 (test desktop, over CDP): through the screens' commands: Search "F1" found 9 notes, all inside the Timeline's 140 with the same filters.*

**Known deviations:**
- No `saved_search` canvas/`query_json` — "saving" files results into a real Collection instead (ADR-0006 "Revision"), simpler and reuses v0.8 code.
- No pan/zoom camera on the Search board — bounded ≤50-card grid, not an open canvas.
- Timeline's "infinite scroll" is a Load More button.

**Unverified beyond the standing disclaimer:** FTS5's insert/update/delete triggers and the RRF fusion/query-sanitization math *are* covered by real `cargo test` runs (a step up from every phase before it) — but search relevance *feel*, and the `QUERY_PREFIX` embedding-prefix guess (unverified against EmbeddingGemma's model card, same caveat as `DOC_PREFIX` since v0.4), are not.

---

## v0.10 — Desktop backend/infra

No migration, no model. No phone existed yet when this shipped — the phone is v0.11, this is the plumbing plus a `localhost` API surface.

**Setup:** Settings → **Phone sync** → enable → note the port (default `7414`), QR code, both addresses (Tailscale + LAN). First enable may trigger a Windows Firewall prompt — allow it. Get the token from `%APPDATA%\com.v3sper.tesseract\config.json`'s `apiToken` field.

- [x] **API smoke test** (`docs/ops/run.md` §4) → every step prints `ok`: `/health` w/wrong/no token (200/401/401), `/objects?since=0` paginated, `POST /objects` idempotent, `PATCH` applies-then-409s-on-stale-`modifiedAt`, soft-delete via `PATCH deleted=true`, `/collections`, `/insights?status=pending`, `/sync/run`.
      *2026-09-29: `scripts/api-smoke.ps1` against the test desktop, every check passed.*
- [x] **Firewall self-test**: `http://localhost:7414/health` in a browser shows a 401 JSON body (confirms the port is listening).
      *2026-09-29 (test desktop): the port answers 401 on the Tailscale address (7415 now). localhost refuses, because since v0.24.11 the server listens only on Tailscale while local-Wi-Fi sync is off. The body is plain "unauthorized", not JSON.*
- [x] **QR renders** as a real scannable code with a Tailscale address (`100.x.x.x`, if running) and a LAN address (`192.168.x.x`/`10.x.x.x`) — a missing Tailscale install should show its "(not detected)" placeholder, not an error.
      *2026-09-29 (test desktop): the code shows on demand with Tailscale 100.102.140.112 under Connection details (§ v0.21, § v0.30.4); a LAN address appears only with local-Wi-Fi sync on (v0.24.11).*
- [ ] **Re-pair**: token changes in `config.json`; the smoke-test script with the *old* token now 401s.
      *Superseded by v0.21 (ADR-0032): each phone is a device with its own token, disconnected one at a time (§ v0.21 steps 8–9, pass).*
- [ ] **Port change**: Apply → server restarts on the new port, old port stops answering.
      *2026-09-29 (test desktop): not run; it would cut the paired test phone off mid-run.*
- [ ] **Backup detection**: plug in a USB drive → within ~5s it's pickable in Settings (no auto-start).
      *2026-09-29 (test desktop): not run, no removable drive attached (see § v0.30.11).*
- [ ] **Back up now**: `TesseractBackups\<yyyy-MM-dd-HHmm>\` appears with `tesseract.db` (row counts should match), a full `attachments\` copy, `config.json` with **`apiToken` redacted to `null`**, and `RESTORE.md`.
- [ ] **Retention**: "Keep last" = 2, back up 3× → oldest snapshot pruned each time.
- [x] **Job queue inspector**: Settings → table of job types/statuses/counts; **Retry failed jobs** flips `failed`→`pending`.
      *Now Insights → Background work (v0.30). Retry failed moved failed jobs to pending on 2026-09-28 and, after v0.31.1's fix, for jobs that had failed twice.*

**Unverified beyond the standing disclaimer:** whether the Tailscale/LAN addresses are genuinely reachable from a second device, and whether `dns-sd -B _tesseract._tcp` (or an mDNS browser app) actually sees the advertisement — needs a second device to check at all.

---

## v0.12 — Voice Memo pipeline (desktop-side changes only)

No new UI, no migration. Almost all of v0.12 is on the phone (`docs/records/mobile_test.md`'s Voice Memo pipeline section) — this covers the three small desktop changes that make the round trip land correctly. All three already have unit coverage (`cargo test --lib v0_12`, 5 tests: the upsert guard, the draft-tag apply, `enqueue_enrichment`'s rerun/skip, `normalize_tag`); this is the live-corpus version of the same checks.

**Setup:** none beyond v0.4/v0.5's models — a mobile-drafted voice memo goes through the exact same `title_summary` job and `suggest_tags_pass` step as any other Object.

Needs a paired phone that's recorded at least one voice memo (`docs/records/mobile_test.md`'s Voice Memo pipeline section):

- [x] **Draft arrives**: after the phone's first sync push, the memo shows on the Inbox with whatever draft title/tags the phone's on-device Qwen3 produced — don't wait for a Sync click.
      *2026-09-29 (test desktop, 8 memos recorded on the test phone): each arrived with the phone's draft title and tags ("Q test first memo", q-test) and `mobile_draft`.*
- [x] **Re-enrichment fires despite an existing title**: `ai_title`/`ai_summary` update again once the queue drains (the 8B model re-running) — the one case where a non-null `ai_title` still gets a fresh `title_summary` job.
      *2026-09-29 (test desktop, 8 memos recorded on the test phone): the desktop re-titled them after its drain ("Long memo with random phrases" → "Long rambling memo with random phrases").*
- [x] **Tag replacement, not merge**: after **⟳ Sync**, the memo's tags are *replaced* by grounded picks (an F1 memo lands on the existing `f1` tag, no near-duplicate) — check `object_tags` before/after if you want to confirm it's a real replace.
      *2026-09-29 (test desktop, 8 memos recorded on the test phone): after Sync the draft tags were replaced by grounded picks reusing existing tags ("cue test memos"), at most 5. FAIL first, fixed: until v0.31.1 no Sync reached them (KNOWN_ISSUES, the per-Sync cap had no order).*
- [x] **State flips to `'desktop'`** only after that Sync pass — `SELECT ai_enriched_by FROM objects WHERE id='<id>'` reads `mobile_draft` right after the push, `desktop` only after Sync.
      *2026-09-29 (test desktop, 8 memos recorded on the test phone): all 8 read `mobile_draft` before the Sync and `desktop` after it.*
- [ ] **A stale re-push can't undo it**: if the phone re-sends the same memo later, its already-`desktop`-refined fields/tags are unaffected.
- [x] **Manual tag edit still pins normally**: edit tags on the memo before the next Sync pass → pins (ADR-0002), Sync's replacement step leaves it alone from then on.
      *2026-10-02 (test desktop, over CDP): read under ADR-0024: a hand tag on a draft memo survived Sync, the draft tags were replaced, `ai_enriched_by` became desktop.*

**Unverified beyond the standing disclaimer:** the entire phone→desktop round trip above — no Android device was attached while building v0.11/v0.12 (see `docs/records/KNOWN_ISSUES.md` §v0.11/§v0.12).

---

## Inspect the database (optional, deeper check)

Open `TesseractVault\tesseract.db` in any SQLite tool (e.g. [DB Browser for SQLite](https://sqlitebrowser.org/)):

```sql
PRAGMA user_version;                 -- expect 2 (0001_init + 0002_search)
SELECT vec_version();                -- expect a version string (sqlite-vec loaded — app-only, see note below)
SELECT id, type, title, list_pinned, pinned, primary_collection_id, canvas_x, canvas_y, created_at FROM objects;
SELECT id, object_id, file_path, mime_type FROM attachments;                    -- inline note images (v0.2)
SELECT id, name, created_by, canvas_box_x, canvas_box_y FROM collections;        -- boxes (v0.3) + sync clusters (v0.4) + filed searches (v0.9)
SELECT object_id FROM object_embeddings_text;                                    -- text embeddings (v0.4)
SELECT id, object_id, job_type, status, attempts FROM sync_jobs;                 -- job queue (v0.4, extended through v0.9)
SELECT id, from_object_id, to_object_id, type, origin FROM relationships;        -- v0.6
SELECT t.name, o.title FROM tags t JOIN object_tags ot ON ot.tag_id=t.id JOIN objects o ON o.id=ot.object_id;  -- v0.6
SELECT id, kind, status, dedupe_key, created_at FROM insights;                   -- v0.7
SELECT id, title, deleted_at FROM objects WHERE deleted_at IS NOT NULL;          -- Trash (v0.8.5)
SELECT object_id, purged_at FROM object_tombstones;                              -- hard-purged, cross-device-ready (v0.8.5)
SELECT query, created_at FROM search_history ORDER BY created_at DESC;           -- recent searches (v0.9)
SELECT rowid FROM fts_objects WHERE fts_objects MATCH 'your-search-term';        -- raw FTS5 hit-test (v0.9)
SELECT id, ai_enriched_by, draft_tags FROM objects WHERE type='voice_memo';       -- v0.12 (draft_tags is mobile-only, won't be here on the desktop side — check the phone's local DB for that column)
```

> `sqlite-vec` is a loadable extension — `vec_version()` only resolves inside the running app (which loads it automatically), not a bare `sqlite3` CLI session unless you load the extension yourself.

---

## What's NOT built on the desktop (don't test for these)

Canvas connector arrows (deferred, §v0.6), `collection_suggestion` insights (kind exists, detector deferred), image↔image duplicate detection without SigLIP2 installed (§v0.7), auto-approve thresholds (none, on purpose — ADR-0003), a Graph visualization view, `mentions` auto-detection, Native Windows OCR (conditional, see v1.0's plan), Collection box resize, Trash for Collections/Tags, tombstone garbage collection (ADR-0014), true viewport-triggered infinite scroll on Timeline, scheduled/automatic backups (manual-on-detect only, ADR-0009), restoring from a backup (v1.0 — this phase only writes `RESTORE.md`), and any desktop-side voice recording/transcription slot (v0.12's transcription is 100% on-device on the phone; the desktop Settings "transcription" placeholder stays unbuilt unless desktop audio import ever appears). (Stale-as-written note, corrected: this section once said "no schema migration since v0.9, `PRAGMA user_version` still 2" — that held through v0.12, but v0.13 (`content_format`), v0.14 (tag provenance), v0.16.1 (two — voice-memo titles, then `duration_ms`) and v0.17 (Custom Canvas) have added migrations since. `PRAGMA user_version` is **7** as of v0.17.)

---

## UI overhaul (post-v0.12) — theme, shadcn primitives, fonts, icons

Run everything below **twice — once in Dark, once in Light** (Settings → Appearance), plus the System checks at the end. This is the full manual pass for the visual overhaul (docs/records/KNOWN_ISSUES.md § "UI overhaul"); nothing here was clickable in the environment it was built in.

1. **Cold start / no flash:** quit fully, set Windows to dark mode, relaunch — the window must come up dark immediately (no white flash before the UI paints). Repeat with Windows in light mode.
2. **Appearance toggle:** Settings → Appearance — Dark / Light / System pills apply instantly, persist across an app restart (stored in `config.json`, mirrored to localStorage).
3. **System mode follows the OS live:** with System selected, flip Windows dark↔light in Windows Settings — the app should switch within a second, no restart.
4. **Fonts:** UI text renders in Geist (compare a capital G against Segoe UI if unsure); code blocks in the note editor use Geist Mono. No network requests for fonts (works offline).
5. **Rail:** lucide icons (no emoji anywhere in the app), active route shows a rounded violet-tinted pill, Insights badge is violet with a readable count.
6. **Board:** dot grid + cards + dashed boxes legible in both themes; box label small-caps and masking the dashed border; toolbar buttons have icons; Sync spinner animates while syncing; right-click menu (still the custom one) themed; toasts appear bottom-center (Sonner); lightbox still black.
7. **Drawing thumbnails on the Board in dark mode:** check contrast — dark ink on the dark card is a known watch item; note how bad it actually is.
8. **Notes:** selected row violet-tinted, pinned rows show a pin icon, editor toolbar is now **shadcn ToggleGroups** — marks / headings / lists / blocks each a segmented outline cluster with violet active (pressed) states; table insert + row/col actions are ghost Buttons; code block/table/blockquote/placeholder all legible, wikilink chips violet (struck-through + muted when target is trashed), `[[` suggestion popup themed. **Inspector** slides + fades in from the right edge when opened (no backdrop; the note stays editable underneath).
9. **Ctrl+K:** now a shadcn Command palette — first item is "Search for …" (Enter submits full search), arrow keys walk quick results, Esc closes.
10. **Search:** history dropdown (clock icons); the **FilterBar** is now shadcn — Type/Tag/Collection are dashed-outline **combobox** triggers (Popover + searchable Command list, checkbox rows, count badge, stay open while multi-selecting), and the date range is a single dashed trigger opening a two-month **range Calendar** popover (shows `Mmm d – Mmm d`); a ghost **Clear** button appears when any filter is active. Board/List toggle shows violet active state, dashed results area themed, File-as-Collection is a proper Dialog.
11. **Folders & Tags:** sidebar tabs are shadcn Tabs; right-click a collection row → Radix context menu (Rename/Merge/Delete, Delete in red); right-click a content row → move menu; drag-over ring is violet; all three dialogs (merge/delete/tag-merge) render as centered shadcn Dialogs.
12. **Timeline / Insights / Trash:** hover states, small-caps bucket labels, cards rounded with hairline borders, destructive buttons red in both themes. Timeline uses the same new shadcn FilterBar (combobox + range-Calendar) as Search (item 10).
13. **Settings:** Appearance section first; Phone sync toggle is now a Switch; model-slot cards rounded; "Ready ✓" uses a check icon; pairing info block in Geist Mono.
14. **DrawingEditor:** Excalidraw's own UI flips dark/light with the app theme (the `theme` prop is wired); back button has an arrow icon.
15. **Toasts everywhere:** every action that used to show a bottom toast (move/pin/restore/merge/rename/delete/file-as-collection/import errors) now shows a Sonner toast — confirm at least one per screen, including from the DrawingEditor if reachable.

## v0.14.5 — Configurable AI storage location

1. **First-run 3-option prompt:** with no `config.json` (fresh profile, or back it up and delete it first), launch the app — after picking/confirming the Vault folder, a second step appears: "Where should AI models go?" with three choices (Default / Inside the Vault / Custom folder…).
2. **Default:** pick "Default (app data folder)" — app opens normally; Settings → AI models shows the AppData path (`...\AppData\Roaming\com.v3sper.tesseract\models`/`bin`) and no "Reset to default" button (nothing to reset from).
3. **Inside the Vault:** repeat first-run, pick "Inside the Vault" — confirm `{vault}\ai\models` and `{vault}\ai\bin` get created, and Settings shows that path.
4. **Custom folder:** repeat first-run, pick "Custom folder…" and choose a folder on a different drive — confirm it's created and Settings reflects it.
5. **Settings "Change…":** with at least one model already downloaded, go to Settings → AI models → "Change…", pick a new folder (ideally on a different drive to exercise the cross-volume copy fallback, not just `fs::rename`), confirm the move dialog, and confirm: the move succeeds, `modelStatus`/slot install-state still show "Installed" afterward (nothing appears to need re-downloading), and the old folder's `models`/`bin` are gone.
6. **AI still works after the move:** run a Sync or any action that needs the embedder/generative/captioner and confirm llama-server starts from the new `bin\` path (no "not found" errors) — this is the real proof the move didn't just rename files but that every consumer re-resolves the new root.
7. **"Reset to default":** after step 5, click "Reset to default" in Settings — confirm files move back to AppData and the button disappears once there's no override to reset from.
8. **Failure path (optional, harder to trigger):** if a move ever fails (e.g. destination drive fills up mid-move), confirm the old files are still there and usable, and the error toast mentions deleting + re-downloading as a fallback.

## v0.15.3 — Collection-box auto-grow + auto-file on create

1. **Paste an image inside a box:** on the Board, create a box, drag a couple of cards into it so it's near-full, then copy an image and paste (Ctrl+V) with your cursor over the box — confirm the new image card lands inside the Collection (pinned — check the pin icon), a "Moved · pinned" toast appears, and if the box was full the box visibly grows to fit it.
2. **New note/drawing/bookmark spawned inside a box:** pan/zoom so the Board's center point sits inside an existing box, then use the toolbar's Note/Drawing/Bookmark buttons — confirm each new card files into that box (pinned, toast) instead of landing loose in the Inbox.
3. **Drop a file inside a box:** drag an image/PDF from Windows Explorer and drop it with the cursor over a box — confirm it files into that Collection and, if the box is full, grows.
4. **Drag an extra card into a full box:** fill a box to its current grid capacity (visually touching the bottom edge), then drag one more loose card into it — confirm the box grows immediately to fit the new member, without the card overflowing outside the visible box border.
5. **Sync filing into an existing full box:** manually pin/unpin objects (or just let Sync classify a batch of similar notes) so a Sync run assigns several new members to a Collection whose box is already near-full — run Sync and confirm the box grows to fit all members after the run, and no card renders outside the box's border.
6. **Box never shrinks / never moves:** after any of the above grows a box, delete a few members from it (drag out or Move-to elsewhere) — confirm the box stays the same (larger) size rather than shrinking back down, and its top-left corner (position) never changes from any of the above actions.

## v0.16 — Keyboard shortcuts, global paste-to-Inbox & undo

**Navigation & create**

1. **Every screen by keyboard:** from the Board press `Alt+1` … `Alt+6` and `Ctrl+,` in turn — confirm each lands on Inbox / Notes / Folders / Timeline / Insights / Trash / Settings respectively, and that the left rail's active highlight follows each jump exactly as it does on a click. (Nav moved from `Ctrl+1..6` to `Alt+1..6` on 2026-08-14 — `Ctrl+1..6` are the note editor's heading shortcuts, and these actions carry `allowInEditable: true`, so the old defaults fired *inside* the editor. `Ctrl+,` is unchanged.)
2. **`Ctrl+K`:** still opens the search popup from every screen (this moved from a hardcoded handler into the keymap — confirm nothing regressed).
3. **`Ctrl+N` from the Board:** confirm it creates a note at the Board's centre *and* navigates to the Notes screen with that new note selected and its editor focused.
4. **`Ctrl+N` from Settings (or any non-Board screen):** confirm it still creates a note and opens Notes — this is the fallback path, which is a different code path from step 3.
5. **`Ctrl+Shift+N` / `Ctrl+Shift+B` / `Ctrl+Shift+L` on the Board:** new drawing (opens the drawing editor), new box dialog, new bookmark dialog.
6. **`Ctrl+/`:** the shortcuts cheat sheet opens, lists all three groups, and closes on Escape.

**Guards — the parts most likely to break silently**

7. **Inside a note, the editor wins:** open a note, type a few words, press `Ctrl+Z` — confirm it undoes your **typing** and does *not* undo whatever you last did on the Board. Then copy some text and press `Ctrl+V` inside the note body — confirm it pastes **into the note**, not into the Inbox as a new Object.
8. **Typing in a search/filter box:** with the cursor in the Notes filter field, confirm ordinary typing is unaffected and `Alt+2`-style nav still works from there.
9. **Under an open dialog:** open the "New box" dialog (`Ctrl+Shift+B`), then press `Alt+1` — confirm **nothing happens** (you stay on the dialog). Navigating out from under an open dialog would leave it orphaned; this guard is a DOM-selector assumption about Radix, see KNOWN_ISSUES § v0.16.

**Paste to Inbox**

10. **Screenshot from a non-Board screen:** copy a screenshot to the clipboard, go to **Settings**, press `Ctrl+V` — confirm a "Pasted image to Inbox" toast with a **View** action, click it, and confirm the image card is on the Board.
11. **Plain prose (the case that used to be dropped):** copy a paragraph of ordinary text (no URL), press `Ctrl+V` — confirm a **Note** is created containing that text, with line breaks preserved as separate paragraphs. Before v0.16 this was silently ignored.
12. **URL:** copy `https://example.com`, `Ctrl+V` — confirm a bookmark Object, not a note.
13. **Board placement is unchanged:** on the Board, paste an image with the viewport centred over an existing box — confirm v0.15.3's behaviour still holds (card lands inside the box, pinned, "Moved · pinned" toast, box grows if full). The paste listener moved to App.tsx; this confirms the Board still owns placement.

**Undo**

14. **Undo a move:** drag a card somewhere, press `Ctrl+Z` — confirm it springs back to its original position and an "Undid: Move" toast appears.
15. **Undo a move-into-box:** drag a loose card into a box (it pins), `Ctrl+Z` — confirm it returns to its old position **and** is unpinned/removed from that Collection (both halves reversed, label "Undid: Move + file").
16. **Undo a paste / a create:** `Ctrl+V` an image then `Ctrl+Z` — the card disappears (it's in Trash, recoverable). Same for `Ctrl+N`-created notes and new boxes.
17. **Undo a delete:** delete a card (context menu → confirm), `Ctrl+Z` — confirm it comes back on the Board.
18. **Route scoping:** move a card on the Board, then press `Alt+2` to go to Notes and press `Ctrl+Z` — confirm you get "Nothing to undo here" and the Board move is **not** reversed. Go back with `Alt+1`, press `Ctrl+Z` — now it reverses. (This is the D4 behaviour; if it feels wrong in practice, say so — it's the one decision here most worth revisiting from real use.)
19. **Repeated undo:** make five moves in a row, press `Ctrl+Z` five times — confirm they reverse in exact reverse order.

**Settings → Keyboard**

20. **Rebind:** Settings → Keyboard, click the combo next to "Go to Settings", press `Ctrl+9` — confirm the row updates, then press `Ctrl+9` from another screen and confirm it navigates. **Restart the app** and confirm the rebind survived.
21. **Conflict:** try to bind something to `Ctrl+K` — confirm an inline warning names the action already using it ("Open search") and the binding is **not** applied.
22. **Reserved:** try to bind `Ctrl+C` or a bare letter — confirm both are refused with an explanatory message.
23. **Escape cancels:** click a row to enter capture mode, press Escape — confirm the row keeps its old binding.
24. **Resets:** use a row's circular-arrow button to reset one shortcut; then "Reset all to defaults" — confirm the counter reads "All shortcuts are at their defaults" and, after a restart, everything is back to the shipped keymap.
25. **Paste row is locked:** confirm "Paste clipboard into Inbox" shows a padlock, is greyed, is not clickable, and explains it uses the system paste gesture.
26. **Cheat sheet reflects rebinds:** after step 20, press `Ctrl+/` and confirm the sheet shows the *new* combo, not the default.

---

## v0.16.1 — Voice memo titles (AI-generated, and editable)

**What changed:** a voice memo captured on the phone no longer stores the placeholder
`Voice memo (0:12)` as its title, so the AI-generated title (the phone's mold draft
first, then this app's own `title_summary` refinement) is what actually shows. Existing
memos are fixed by a one-time migration on first launch. Cards can now be renamed.

1. **Migration on upgrade:** launch this build on your existing Vault, go to the Inbox.
   Every voice-memo card that used to read `Voice memo (m:ss)` should now show a real
   title (or, if it never got enriched, the bare type label `voice memo` — see step 2).
   **Anything you renamed by hand must be untouched** — that's the one thing the
   migration could get wrong and can't be undone.
2. **Backfill:** leave the app open a minute. A memo left showing `voice memo` has no
   `ai_title` yet; `enqueue_backlog` runs at every start, so its title should appear
   after the generative job drains (Settings → AI shows model state if nothing happens).
3. **New capture, end to end:** record a memo on the phone, wait for the pipeline
   ("Transcribing…" → "Drafting title & tags…"), then Sync — confirm the card on the
   Inbox arrives with the phone's draft title and later sharpens into the desktop's
   refined one (`ai_enriched_by` goes `mobile_draft` → `desktop`).
4. **Rename:** right-click a voice-memo card → **Rename**. The field is pre-filled with
   the title currently shown. Change it, confirm — the card updates immediately.
5. **Rename survives enrichment:** run **Sync** after step 4 — your title must stay.
   (Background jobs write `ai_title` only; `title` is yours.)
6. **Clear to revert:** rename the same card again, delete everything in the field, and
   confirm — **Rename** should still be clickable with an empty box, and the card should
   fall back to the AI title.
7. **Not on notes:** right-click a *note* card — there should be no Rename item (a note's
   card title comes from its first heading; renaming it there would do nothing visible).
8. **Other prompts unchanged:** New box / Rename box / Add bookmark must all still refuse
   an empty value (the empty-allowed behaviour is opt-in, rename-only).

**Duration + audio playback (v0.16.1 parts 3-4)**

9. **Duration on the card:** record a memo on the phone, sync — the Inbox card's meta
   row (under the title, next to the type icon) should read e.g. `voice memo · 0:42`.
   Memos recorded before this build show no duration at all; that's expected, the
   column isn't backfilled.
10. **Duration in the Inspector:** right-click that card → **Inspector**. The metadata
    line under the title should read `voice_memo · 0:42 · Created … · Modified …`.
11. **Playback:** the Inspector should now have an **Audio** section with a player.
    Press play — confirm it actually plays, the scrubber moves, and seeking works.
    This is the one most likely to fail silently: if the player renders but refuses to
    play, that's the Tauri asset-scope problem (same class as v0.15's image-preview
    bug), not a missing file.
12. **Player length vs stored duration:** confirm the player's own total (right of the
    scrubber) matches the duration shown in the header. A mismatch means the
    recorder's number and the encoded file disagree — worth reporting.
13. **Non-memo objects are unchanged:** open the Inspector on a note and an image —
    neither should show an Audio section or a duration anywhere.
14. **A memo with no audio yet:** if you have a memo whose attachment hasn't synced,
    the Audio section should say "No audio synced for this memo yet" rather than
    rendering a broken player.

---

## v0.17 — Custom Canvas

**What changed:** the Inbox board was rebuilt on top of a shared `<CanvasSurface>` component,
a schema migration rebuilt the `objects` and `canvases` tables, and `＋ Canvas` now creates a
named board of its own that Sync never touches. Sub-phases (b) ink/arrows and (c) link
previews are **not built**. Part A is the refactor + migration (do it first — it gates the
rest); Part B is the feature.

> ⚠️ **Back up your Vault folder before launching this build on it.** Migration `0007`
> rebuilds `objects` (22 columns, 8 tables referencing it, the FTS index) and `canvases`.
> The runner disables foreign-key enforcement to do it and re-audits before committing, and
> a failed migration rolls back and leaves the Vault on the old version — but a copy of the
> folder is the only thing that makes a bad outcome recoverable. This is the highest-risk
> migration the project has shipped.

### Part A — the refactor and the migration (do this first)

1. **Inbox regression sweep. Do this first; it gates everything else.** `Board.tsx` went
   965 → 610 lines and `board.css` 200 → 48 in this refactor. **Re-run every row of
   §v0.3 and §v0.15.3 above, item by item** — backfill + pan, wheel zoom *toward the
   cursor*, card drag, box drag, box auto-grow visibility, drag-into-box ("Moved · pinned"
   toast), drag back out, double-click open for each card type, right-click menu, paste
   image, drop a file from Explorer, the lightbox, and persistence across relaunch. The
   whole point of shipping the extraction as its own commit is that a regression is
   attributable to it rather than to a later 900-line change — which only works if this
   sweep happens **before** the rest of v0.17 lands on those files. Anything that feels
   even slightly different from before is a finding, not a nitpick.
2. **Migration on upgrade — the data-integrity check.** Before launching, note roughly how
   many tags and attachments you have (Folders → Tags, and the count of files in
   `attachments\`). Launch, then confirm: **every note still has its tags**, **every image
   card still renders its picture**, and the Folder tree still shows the same member counts.
   A `DROP TABLE` that fired its cascades would empty `object_tags` and `attachments`
   silently — that failure mode is why the runner changed, and this is the human check on it.
3. **Search still finds old content.** Ctrl+K and search for a word that only appears in a
   note created *before* this build. The `objects` rebuild reassigns rowids if done wrong,
   and the FTS index is keyed on them — a wrong result here (or no result) means the index
   and the table disagree. Then edit that note, save, and search for a **new** word from it:
   that proves the re-created FTS triggers are live, not just the rebuilt index.
4. **Relationships and Trash survived.** Open a note with backlinks (§v0.6) — the Inspector
   should still list them. Open Trash — items still there with the right days-remaining.
5. **DB spot-check (optional).** `PRAGMA user_version` → **7**. `PRAGMA foreign_key_check`
   → zero rows. `PRAGMA integrity_check` → `ok`. `SELECT count(*) FROM object_ext_canvas`
   → 0 (nothing creates one yet).

### Part B — the Custom Canvas itself

Only start these once Part A is clean — a failure there is a refactor or migration bug, and
you want to know that before anything new is layered on top of it.

- [x] **Create.** Inbox → `＋ Canvas` → name "Marathon" → a card appears at the spawn point
      with a "0 items" empty preview. DB: one `objects` row (`type='custom_canvas'`), one
      `canvases` row (`kind='custom'`), one `object_ext_canvas` row (`depth=1`).
      *2026-09-28 run (test desktop).*
- [x] **Open.** Double-click → full-screen surface, breadcrumb reads `Inbox / Marathon`,
      pan and zoom-to-cursor feel identical to the Inbox (same component).
      *2026-09-28 run (test desktop).*
- [x] **Text card.** `＋ Note` → card appears, type into it in place → click away → text
      persists. DB: an `objects` row with `type='note'` and `canvas_id` = the custom canvas.
      *2026-09-28 run (test desktop).*
- [x] **Todo.** `＋ Todo` → tick the checkbox → relaunch → still ticked
      (`object_ext_task.status='done'`). This is the `task` type's first UI ever.
      *2026-09-29 (test desktop): ticked on the canvas; still ticked after a relaunch.*
- [x] **Checklist-vs-Todo contrast (ADR-0001, both directions).** A checklist *inside* a
      text card creates **no** `objects` rows; a `＋ Todo` card creates one. Same visual,
      different model — this is the boundary check, and the one thing worth doing carefully.
      *2026-09-29 (test desktop): a checklist typed into a text card stayed inside the note (no new rows); ＋ Todo made one `task` row.*
- [x] **Image / PDF / Bookmark.** Paste a screenshot, drop a PDF, paste a URL → three
      correct cards, three `objects` rows, all with `canvas_id` = the custom canvas.
      *2026-09-29 (test desktop): pasted screenshot, a PDF through Tauri's drop event, a pasted URL: three rows, all with the canvas's `canvas_id`.*
- [x] **Search reach.** Ctrl+K → search a word that appears only in a Custom Canvas note →
      found; opening it navigates in, and the breadcrumb is correct on arrival.
      *2026-09-29 (test desktop): Ctrl+K finds the canvas-only note, but opening it goes to Notes, not onto its canvas: no breadcrumb, no way back but the rail (KNOWN_ISSUES).*
      *2026-09-29, after v0.31.1's fix (rebuilt test desktop): Ctrl+K → "carb load" opens Marathon with its breadcrumb and the note's card centred and flashed.*
- [x] **Timeline / Folders / Tags** show the children like any other Object.
      *2026-09-29 (test desktop): Timeline and Folders → Unfiled list the children (none is tagged).*
- [x] **Preview.** Back on the Inbox → the canvas card shows a cover image + "6 items".
      *2026-09-29 (test desktop): cover image and "5 items".*
- [x] **Sync isolation (the big one).** Note each child's `canvas_x/y` → run Sync → the
      toast reports Inbox counts only → every child's `canvas_x`/`canvas_y`/`canvas_id`/
      `primary_collection_id` is **unchanged**, and no Inbox box changed size.
      *2026-09-29 (test desktop): Sync reported Inbox counts; all 10 children and all 12 boxes unchanged.*
- [x] **Auto-file isolation.** Create an Inbox box, drag an Inbox card into it (still works,
      still toasts "Moved · pinned"), then confirm no Custom Canvas child was affected and
      the box did not grow to enclose one.
      *2026-09-29 (test desktop): a card dragged into a new box was filed; no canvas child changed. The new box had landed inside App Ideas' frame, so the card went to App Ideas (KNOWN_ISSUES).*
- [x] **Filing a child is still allowed.** From Folders, "Move to…" a Custom Canvas child
      into a Collection — it should appear in that Folder, and **not** jump onto the Inbox
      or into that Collection's box. That asymmetry is deliberate (CONTEXT.md, ADR-0020).
      *2026-09-29 (test desktop): moved into a Collection from Folders; listed there, not on the Inbox, same canvas spot, box size unchanged.*
- [x] **Nesting.** `＋ Canvas` inside "Marathon" → works, breadcrumb 3 deep. Inside *that*,
      the `＋ Canvas` button is disabled (depth cap of 2).
      *2026-09-28 run (test desktop).*
- [ ] **Back-nav.** Back from depth 3 → depth 2 → Inbox. Opening a note from a Custom Canvas
      and pressing Back returns to that canvas, not to the Inbox.
      *2026-09-29 (test desktop): the breadcrumb goes depth 2 → 1 → Inbox and a drawing's back button returns to its canvas (though it says "Inbox"); a note opened from a canvas has no Back.*
      *2026-10-02 (test desktop, over CDP): fail, as on 09-29: the breadcrumb works, but a note opened from a canvas has no Back, and Alt+Left and Escape do nothing.*
      *Fixed in v0.31.16 (a Back on Notes); checked in the browser mock, test desktop pending.*
- [x] **Rename** the canvas → both the card title and the breadcrumb update.
      *2026-09-29 (test desktop): from the breadcrumb; the card title and the breadcrumb both changed.*
- [x] **Delete.** Right-click the canvas card → Move to Trash → the dialog **names the child
      count** → confirm → canvas + children all in Trash → Restore → all come back on the
      same canvas at the same positions.
      *2026-09-28: the dialog named its 2 items: pass. Restore not checked.*
      *2026-09-29 (test desktop): "This also moves its 6 items to Trash"; all 7 rows trashed, all restored at the same positions.*
- [x] **Inline editor load (perf).** Put ~40 text cards on one canvas and pan/zoom around.
      Choppiness here is the known unmeasured risk (N mounted editors); report what you see.
      *2026-09-29 (test desktop): 41 text cards: wheel zoom and drag pan held 4.2 ms frames (p95 4.4, max 4.5, none over 33 ms); no editor mounts until a card is clicked. At 1100 px wide a nested canvas's breadcrumb covers ＋ Note and ＋ Todo (KNOWN_ISSUES).*

**Not built — don't test for these:** freehand ink and connector arrows on a Custom Canvas
(sub-phase b), link-preview cards with cached thumbnails (sub-phase c), Collection boxes or a
Sync button on a Custom Canvas (deliberately absent — the data model can't serve them),
moving an existing Object between canvases, and any Custom Canvas UI on the phone.

---

## v0.18 — Memo View (transcript + player)

**What changed:** a voice memo now opens into its own screen with the recording *and*
its transcript. The transcript has existed in the DB since v0.12 (the phone writes it)
and nothing on the desktop ever showed it. The Inspector's v0.16.1 `<audio controls>`
is replaced by the same player this screen uses.

You need at least one memo that has finished transcribing on the phone and synced. If
you have none, steps 1–6 still work — you'll be checking the empty states instead.

1. **Open it.** Double-click a voice-memo card on the Inbox. It should open a Memo View
   *inside the app* — **not** hand the file to the Windows/macOS default audio player,
   which is what it did before. The rail stays visible.
2. **Header.** Title (the AI title, or your rename), a mic icon, then `0:42 · Jul 27,
   2026, 3:04 PM`. A memo with no stored duration (recorded before v0.16.1) shows just
   the date — not `0:00`.
3. **Transcript.** The body should show the whole transcript, one paragraph per block,
   at reading size — not the 120-character card snippet. If the memo has an AI summary
   there's a separate **Summary** block above it; the summary is not the transcript.
4. **Copy.** Click **Copy** → toast "Transcript copied" → paste somewhere and confirm
   you got the whole thing, paragraphs separated by blank lines.
5. **Player.** Play → audio starts, the scrub bar moves, the left number counts up.
   Drag the bar → it seeks. `↺`/`↻` jump 10 seconds. The `1×` button cycles
   1× → 1.25× → 1.5× → 2× and audibly changes speed.
   *Most likely silent failure:* the player renders but refuses to play. That's the
   Tauri asset-scope problem (same class as v0.15's image previews), not a missing file.
6. **Totals agree.** The number right of the `/` should match the duration in the header.
   A mismatch means the phone's recorded length and the encoded file disagree — report it.
7. **Back.** Press **Back** → you land on the surface you came from. Repeat from the
   **Timeline**, from **Search** results, from a **Folders**/**Tags** member row, and
   from **Ctrl+K** — each should open the Memo View and each Back should return *there*,
   not to the Inbox.
8. **Audio stops on leave.** Start playback, press Back mid-memo → the audio must stop.
   Audio that keeps playing on another screen is the specific bug this was written for.
9. **Two players, one memo.** On the Memo View, open the **Inspector** (top-right panel
   icon). It has its own Audio player for the same memo. Play one, then play the other —
   the first must pause. They must never overlap.
10. **Right-click label.** Right-click a voice-memo card → the first item should read
    **Open memo** (not "Open"), and it should do the same thing as double-click.
11. **Empty states.** A memo whose audio hasn't synced yet → "No audio synced for this
    memo yet…" instead of a broken player. A memo that hasn't been transcribed yet →
    "No transcript." instead of a blank panel. Neither should be an empty box.
12. **Nothing else changed.** Double-click a note (opens the editor), a drawing (opens
    Excalidraw), an image (lightbox), a PDF (still opens in the OS viewer — deliberate),
    a bookmark (opens the browser). Only voice memos were re-routed.
13. **Inspector regression.** Open the Inspector on a note and on an image — no Audio
    section, no duration, nothing new. The Inspector's own player (v0.16.1 step 11) is
    now the new one; re-run that step's play/seek check inside the Inspector.

**Not built — don't test for these:** editing the transcript (read-only on purpose —
`content` feeds search/embeddings and an edit path would clobber the memo's title),
click-a-line-to-seek (needs word timestamps nothing stores), search-hit highlighting
inside the transcript, and any of this on the phone.

**v0.18 stress-test fixes — three extra checks**

14. **Late-arriving audio.** Open a memo whose audio hasn't synced yet ("No audio synced…"),
    leave the Memo View **open and focused**, then sync from the phone. Within ~15s the
    player should appear on its own. Before the fix this pane stayed stale until you
    clicked away from the window and back.
15. **Playback survives the poll.** Start playing a memo and let it run past 15 seconds
    without touching anything. The audio must not restart, stutter, or reset — the
    attachments query now refetches on a timer underneath it.
16. **Pasted image still appears.** In a note, paste an image → it renders immediately.
    (Same invalidation change; this is the regression check for it.)

---

## v0.17.2 — Link previews (sub-phase c)

**What changed:** pasting a URL still makes a Bookmark Object, but the app now fetches
that page **once** and stores its title and thumbnail locally, so the card shows a
preview instead of a raw URL. Cached, never a live embed (ADR-0022) — the card must
render with the network off. On by default; Settings → Appearance has the switch.

**No fetch has ever run against a real site from this build.** Steps 2 and 3 are the
whole point of this section; a single working link proves very little.

1. **The switch exists.** Settings → Appearance → "Fetch link previews automatically"
   is **on**, with a paragraph explaining that it makes a request to the pasted site.
2. **Paste a spread of hosts, not one.** With the Inbox open, paste ~6 URLs from
   *different* kinds of site — a news article, a YouTube video, a GitHub repo, a blog,
   a docs page, a shop listing. Within a few seconds each card should turn into a
   title + thumbnail + hostname. Report **which hosts worked and which didn't** — that
   list is the actual result of this test, not a pass/fail.
   Expected failures worth recognising rather than reporting as bugs: a site behind
   Cloudflare that 403s an unknown user agent, and an SPA whose `<head>` is empty
   until JS runs. Neither can work by design.
3. **Offline is the acid test.** Turn off Wi-Fi, relaunch the app, look at the Inbox.
   Every fetched card must still show its title and thumbnail. If a thumbnail
   disappears offline, the caching is broken and that is the one result that
   invalidates the whole phase.
4. **A rename survives a fetch.** Right-click a previewed card → Rename → give it your
   own name. Then right-click → **Refresh preview**. Your name must stay; only the
   thumbnail should update. (The fetched title goes to `ai_title`, never `title`.)
5. **Manual path.** Right-click a bookmark that has no preview → the entry reads
   **Fetch preview**; on one that has a preview it reads **Refresh preview**. Either
   way you get a toast — success or a specific error, never silence.
6. **Refresh doesn't stack.** Refresh the same card 3 times. It should still look
   right, and `attachments/` should not accumulate three thumbnails for it.
7. **The switch actually gates.** Turn the setting **off** → paste two new URLs →
   they stay plain URLs. Turn it back **on** and run **Sync** (or wait for the next
   drain) → both should now get previews. That "picks up what you pasted while it was
   off" behaviour is deliberate, not a leak.
8. **Non-bookmarks are untouched.** Right-click a note, an image, a voice memo — none
   of them show a Fetch/Refresh preview entry.
9. **Custom Canvas parity.** Paste a URL onto a Custom Canvas → same preview card,
   same right-click entry. (Unlike Sync, previews are not an Inbox-only concept.)
10. **Click-through still works.** Double-clicking a previewed card opens the URL in
    your system browser, exactly as before — the card is never a live embed.
11. **A dead link fails gracefully.** Paste `https://example.invalid/nope` → the card
    stays a plain URL, no crash, and Refresh preview gives an error toast.

---

## v0.18.1 — Link capture (desktop half)

**What changed:** pasting text that *contains* a URL now makes a Bookmark with your
words as its title, not a Note. Previously only a paste that was **nothing but** a URL
became a Bookmark. Shared with the phone, so both apps agree.

1. **Bare URL, unchanged.** Paste just `https://example.com` on the Inbox → a bookmark
   card, exactly as before.
2. **URL with words.** Paste `great thread on rust async https://example.com/t/1` →
   a **bookmark** card titled "great thread on rust async" with the URL beneath —
   not a note.
3. **Words on both sides.** Paste `see https://example.com/a for the benchmark` →
   the title should read "see for the benchmark" (both halves kept, not just the
   leading one).
4. **Trailing punctuation.** Paste `read this https://example.com/a.` → double-click
   the card; the browser must open `…/a`, **not** `…/a.` (a trailing dot makes the
   link 404 in a way that looks like the site is broken).
5. **Prose stays a note.** Paste `just a thought about the race` → a note. Paste
   `example.com is down` → **also a note** (no scheme = not treated as a link, on
   purpose — otherwise "Node.js" and "v1.2" would become bookmarks).
6. **Two links stay a note.** Paste `https://a.test and https://b.test` → one note.
7. **It picks up a preview.** After step 2, the card should fetch its thumbnail
   (v0.17.2). Your typed title must stay — only the thumbnail appears, because the
   fetched title goes to `ai_title`.

**v0.18.2 — comments are their own field**

8. **Paste with a comment.** Paste `great thread on rust async https://example.com/t/1`
   → the card shows the URL/fetched title as its heading and **"great thread on rust
   async" as a separate block below it** with a left rule. It is no longer the title.
9. **Edit in the Inspector.** Right-click the card → Inspector → a **Comment** box.
   Type, then click outside it to save → the card updates.
10. **Rename and comment are independent.** Right-click → Rename → give the card a
    name. The comment must survive untouched, and both should be visible.
11. **Refresh preview keeps it.** Right-click → Refresh preview → the thumbnail and
    fetched title update; your comment is unaffected.
12. **Clear it.** Empty the Comment box and click away → the block disappears from the
    card.
13. **Trash round-trip.** Trash a commented bookmark → Restore it → the comment is
    still there.

---

## v0.18.3 — No duplicate links, no stacked cards

Both halves are Inbox/Canvas-only and need no phone. Start on the Inbox with a few
cards already on it.

**(a) Cards never land on top of each other**

1. **Repeated notes.** Press Ctrl+N (or the toolbar's New note) three times without
   moving anything, then go back to the Inbox. Three separate cards, side by side —
   not one card with two hidden under it. Drag the top one to be sure.
2. **Repeated pastes.** Copy an image, then press Ctrl+V three times. Three cards,
   none covering another.
3. **It stays near where you're looking.** Pan the board to an empty area, press
   Ctrl+N → the card appears in view (at the centre), not back at the origin.
4. **It fills holes.** Drag one card out of a tight cluster, then press Ctrl+N with
   the gap in the centre of your viewport → the new card drops into the gap.
5. **Off-canvas creates too.** From the Notes screen press Ctrl+N twice, then open
   the Inbox → the two new note cards are in different places.
6. **On a Custom Canvas.** Repeat 1–2 inside a Custom Canvas — same behaviour.
7. **Boxes are unchanged.** Ctrl+B (new box) still centres the box on the viewport,
   and a card created on top of a box still files into it (v0.15.3).

**(b) The same link only lands once**

8. **Second paste is refused.** Copy `https://example.com/article` and press Ctrl+V.
   Press Ctrl+V again → **no second card**; a toast reads "Link already here" and the
   board pans to the existing card, which pulses once.
9. **Near-misses count as the same link.** With that card on the board, paste each of
   these in turn — every one should be recognised as a duplicate, no new card:
   `http://example.com/article`, `https://www.example.com/article`,
   `https://example.com/article/`, `https://example.com/article#section`.
10. **A different query string is a different link.** Paste
    `https://example.com/article?page=2` → this one **does** create a new card. Same
    for `https://example.com/other`.
11. **Re-pasting with a remark annotates.** Paste `must read https://example.com/article`
    → still no new card, but the toast reads "comment updated" and the existing
    card's comment becomes "must read". Ctrl+Z restores the previous comment (and
    must NOT delete the card).
12. **A bare re-paste doesn't wipe a comment.** With that comment in place, paste the
    bare URL again → comment untouched.
13. **Undo can't eat an old card.** After step 8's refused paste, press Ctrl+Z → the
    original bookmark must still be there ("Nothing to undo here" is the correct
    outcome).
14. **Per-canvas, not per-vault.** Open a Custom Canvas and paste the same URL → it
    **does** create a card there. Paste it a second time on that canvas → refused.
15. **Pasting from another screen.** On the Timeline, paste a URL already in the
    Inbox → toast "Link already in the Inbox" with a View action that takes you
    there; no new card.
16. **The manual Add bookmark dialog is unchanged.** Toolbar → Add bookmark → type a
    URL already on the board → it still creates a card (typing a URL by hand is an
    explicit act; only paste dedupes).

---

## v0.18.4 — Boxes shrink when you take things out

Inbox only (Collection boxes are an Inbox rendering, D14). Start with a box holding
6–8 cards; make some of them by Sync-filing (unpinned) and some by dragging in
(pinned), so both halves get exercised.

1. **Drag one out.** Drag a card from the box onto bare canvas → the box tightens
   around what's left, in the same beat as the "Removed from box · still pinned"
   toast. It must not wait for a Sync or a restart.
2. **Empty it.** Drag every card out → the box ends up at a fresh box's size
   (480×360), not a sliver and not still huge.
3. **Width, not just height.** With a wide Sync-made box, remove all but two cards →
   the box loses columns as well as rows.
4. **Hand-placed cards don't move.** Put a card in the box's bottom-right corner by
   hand, then remove a different card → your card stays exactly where you put it, and
   the box stays big enough to contain it.
5. **Sync-placed cards do re-flow.** In a box whose cards came from Sync (not dragged
   in), remove one from the middle → the rest close up the hole. This is intended;
   say so if it feels wrong.
6. **The box never moves.** Through all of the above, the box's top-left corner stays
   exactly where it is — only its width/height change.
7. **Trash a member.** Right-click a card in a box → Move to Trash → the box shrinks.
8. **Undo the trash.** Ctrl+Z → the card comes back **inside** the box, and the box
   has grown back enough to hold it (the other cards stay where the re-pack put
   them — known, see KNOWN_ISSUES).
9. **Move-to another box.** Right-click → Move to… → another Collection. The source
   box shrinks; the destination grows if it needs to. Neither moves.
10. **Restore from the Trash screen.** Trash a member, go to Trash, Restore → same as
    step 8 via the other route.
11. **A Custom Canvas child is untouched.** If a card on a Custom Canvas shares a
    Collection with Inbox cards, removing an Inbox card must not move it or resize the
    Inbox box around it.
12. **Sync still behaves.** Run Sync after all this → boxes lay out as before; nothing
    collapses or explodes.

---

## v0.19 — A box owns its layout

**Restart `bun run dev` first.** All of this is Rust; a window reload will not pick it
up, which is what made v0.18.4 look broken.

**Before you start:** the first time you add to or remove from an existing box, that
box re-flows its cards into a grid. That is the migration doing what it is meant to.
Nothing leaves the box and nothing is deleted.

**(a) Dropping in**

1. **A dropped card snaps into the grid.** Drag a loose card onto a box → it lands in
   the box's next grid slot, not where you released it, and the box re-shapes around
   its new count.
2. **Barely-in counts.** Drag a card so only its left eighth overlaps the box → it
   still files (and then snaps into the grid). Drag one so it only touches the edge →
   it does not.
3. **Create over a box.** Ctrl+N with the viewport centred over a box → the new note
   files into it and takes a slot, same as a drag.

**(b) Claiming a spot**

4. **Move a card inside its box.** Drag a card that is already in a box to a specific
   corner of that box → it stays exactly there.
5. **...and it keeps that spot.** Now drop another card into the box, then remove a
   third → your corner card has not moved, and the box is still big enough to contain
   it.
6. **Leaving resets it.** Drag that card out of the box entirely, then back in → it
   goes into the grid again (the claim is dropped when it leaves).

**(c) Shape**

7. **Two cards stack.** A box with exactly two cards should be ~480×488 (one column,
   two rows), NOT a wide 648×360 strip.
8. **Four make a square.** Four cards → 2×2.
9. **Nine make a square.** Nine cards → 3×3, not 4+4+1.
10. **It loses width, not just height.** Take a wide box down to two or three cards →
    the box gets narrower as well as shorter.
11. **Empty stops at a fresh box.** Remove everything → 480×360, not a sliver.

**(d) The rules that must NOT have changed**

12. **The box never moves.** Through all of the above, its top-left corner stays put.
13. **Sync still respects your filing.** Drop a card into a box, run Sync → the card is
    still in that box (this is what `pinned` protects, and the split must not have
    weakened it).
14. **Custom Canvas cards are untouched.** A card on a Custom Canvas sharing a
    Collection with Inbox cards must not be moved or counted by any of this.
15. **Trash + undo.** Trash a card from a box → the box re-packs. Ctrl+Z → the card is
    back inside it (the other cards stay where the re-pack put them — known).
16. **Sync's own layout.** Run Sync on a vault with boxes → note whether Sync lays a
    box out as a wide 4-column strip. It does today (KNOWN_ISSUES § v0.19) — worth
    seeing how obvious it is in practice before deciding whether to unify the two.

---

## v0.19.1 — Box layout, corrected

**Restart `bun run dev` first** — Rust plus a migration. A window reload shows none of
this, which is what made v0.18.4 look broken.

Supersedes § v0.19's checklist; run this one instead. Existing boxes still re-flow
once on their first layout pass.

**(a) The box is the size of its contents**

1. **One card.** A box holding a single note should be roughly one card wide (~288px)
   and short — not the old 480×360 slab with a card in the corner.
2. **Gaps look like gaps.** Cards inside a box sit ~20px apart, not ~60px. The box
   should look full, not sparse.
3. **Mixed types.** Put an image card and a note card in the same box → the row is as
   tall as the image, and the box is not much taller than that. No card should be
   clipped by the one below it (if one is, tell me the type — it means
   `nominal_card_h` is short for it).
4. **Four across, then wrap.** Add cards one at a time: the box widens to four columns
   and then starts a second row instead of getting wider.
5. **Two cards sit side by side**, not stacked vertically (that was v0.19's square
   rule, now gone).

**(b) Nothing freezes unless you pin it**

6. **Drag inside a box.** Move a card to another spot inside its box → it stays there
   for now, and nothing else moves.
7. **...and it re-flows later.** Add or remove a card in that box → the card you
   dragged returns to the grid. Intended: pinning is what makes a spot stick.
8. **Pin it.** Right-click the card → the menu should read **"Pin in place (keep this
   spot)"**. Click it → a pin glyph appears on the card.
9. **The pin holds.** Add another card, remove one, run Sync → the pinned card has not
   moved, and the box is still big enough to contain it.
10. **Un-pin.** Right-click → **"Un-pin (let the box arrange it)"** → the card returns
    to its grid slot immediately, without waiting for anything else.
11. **Pins only show where they mean something.** Cards you merely dropped into a box
    must NOT show a pin glyph — only the ones you actually pinned.

**(c) Everything still files correctly**

12. **An eighth is enough.** Drag a card so only a sliver overlaps a box → it files.
13. **Sync respects your filing.** Drop a card into a box, run Sync → it is still in
    that box.
14. **Sync leaves boxes tidy.** Run Sync with several boxes → they come out in the
    same shape a drag-and-drop produces (this is the one-engine change; before, Sync
    made wide 4-column strips of its own).
15. **Move to… from Folders** → the card lands in the target box's grid, source box
    re-flows.
16. **Trash + undo.** Trash a card in a box → box re-flows. Ctrl+Z → the card is back
    in the box's grid (not at its old spot — it wasn't pinned).
17. **The box never moves.** Its top-left corner stays put through all of the above.
18. **Custom Canvas cards are untouched** by any of it.

---

## v0.19.4 — Filing is not pinning (ADR-0024)

**Before you start:** this release ships migration 0010, which rewrites `pinned` for
every row in the Vault. Take a backup snapshot first. Expect the first Sync after
upgrading to move more than usual — Objects that were silently frozen by a tag edit or
a drag-out are live again, which is the point.

**(a) The bug that started this**

1. **Drag a card out of a box.** Take a card that is inside a Collection box and drag
   it onto empty canvas → toast reads **"Removed from box · Sync manages it again"**.
2. **Run Sync.** That card must get filed somewhere (or stay loose because nothing
   matches) — it must NOT sit there permanently ignored. Before this release it was
   invisible to Sync forever.
3. **Repeat the round trip.** Drag it back into a box, Sync (it stays put), drag it
   out again, Sync (it is re-filed). Both directions must keep working.

**(b) Tagging no longer costs you Sync**

4. **Add a tag** to a loose, unfiled card via the Inspector → toast reads **"Tag
   added"**, with no mention of pinning. No pin glyph appears on the card.
5. **Run Sync** → that card is still an ordinary candidate and gets filed normally.
6. **Remove an AI-applied tag** → toast reads **"Tag removed · won't be suggested
   again"**.
7. **Run Sync twice more** → the removed tag must NOT come back on that Object. This
   is the opt-out record doing its job.
8. **Add the same tag back by hand, then remove it from a *different* object.** The
   first Object may be suggested that tag again (you changed your mind); the second is
   protected independently.

**(c) Pin means something now**

9. **Pin a loose card** (right-click → "Pin (keep here)") → pin glyph appears, and Sync
   leaves it entirely alone: not re-filed, and no new tags appear on it.
10. **Un-pin it** → it rejoins Sync on the next pass.
11. **A card you merely dropped into a box shows no pin glyph** (unchanged from
    v0.19.1, but verify — it is the visible difference between filing and pinning).
12. **Inspector distinguishes the two.** Select a card you dragged into a box → it
    shows **"Filed here by you — Sync won't move it, but still suggests tags."** A
    card you actually pinned does not show that line.

**(d) The suggestion switches**

13. **Settings → "Suggest tags for objects you filed yourself"** → toggle off, run
    Sync → no new tags appear on filed Objects. Toggle back on → they can again.
    (Only affects filed Objects carrying 0 or 1 tags — anything with 2+ was never a
    candidate.)
14. **Folder right-click → "Stop suggesting tags here"** → toast confirms, the menu
    item flips to "Resume tag suggestions", and Sync stops proposing tags for that
    Collection's members while leaving every other Collection alone.
15. **Both must be on** for a filed Object to get suggestions — turning either off is
    enough to silence it.

**(e) Nothing else regressed**

16. **Import Review.** Approve an `import_placement` Insight → the batch stays in its
    Collection through a Sync, and its notes can still receive tag suggestions.
17. **File as Collection** from a Search Results Canvas → members land filed, Sync
    doesn't move them out, and the Collection can still gain new members later.
18. **Move to… from Folders** → toast reads "Moved · filed here"; "Move to Unfiled"
    reads "Moved to Unfiled · Sync manages it again" and the Object is genuinely
    re-filed on the next Sync.
19. **Delete a Collection** (both with and without "unpin members") → members end up
    unfiled and Sync picks them up again.
20. **Box layout is unchanged** — re-run v0.19.1's checklist above; none of it should
    behave differently.

---

## v0.19.5 — The silent drain (ADR-0025)

**Context:** this release exists because Sync had been ignoring two thirds of the real
vault for ten days without ever reporting an error. The checks below are mostly about
*noticing*, not about a new feature.

**Before you start:** take a backup snapshot. Nothing here migrates data, but step (a)
is a recovery run on a Vault whose job queue has been stuck since 07-19.

**(a) The recovery — the whole point of the release**

1. **Close the app completely.** Then check no `llama-server` survives:
   `Get-Process llama-server -ErrorAction SilentlyContinue` → expect nothing. (If any
   are left, that is itself a finding: the sweep only runs at startup, so they should
   die on the *next* launch, not this one.)
2. **Launch the app.** If orphans existed, the console prints
   `[tesseract] reaped N orphaned llama-server process(es)`.
3. **Wait ~60s** (the drain loop ticks every 20s), then check
   `http://127.0.0.1:7414/health` → `pendingJobs` must be **falling**. It sat at 31
   for ten days. If it doesn't move, stop and report — that is the bug recurring.
4. **Confirm the embeddings landed.** `object_embeddings_text` should go from 7 rows
   to ~21. The 15 `embed_text` jobs move `pending → done`.
5. **Press Sync.** It should now take *seconds*, not 0.4s, and report a non-zero
   `embedded`. A sub-second Sync reporting `0 embedded` is the failure signature.

**(b) The honest summary**

6. **Read the Sync toast while jobs are still pending** (easiest right after step 2,
   before the drain catches up) → it must end with **"N still waiting to be embedded"**.
   That clause is the entire early-warning system; if it never appears while
   `pendingJobs` is non-zero, the counter is wrong.
7. **Once everything has drained, Sync again** → the clause must be gone. A number
   that never reaches zero is as useless as no number.

**(c) The original report**

8. **Look for a Collection containing the tesseract memos.** Three voice memos
   ("Tesseract P2P Security Update", "Tesseract's multiple paste shortcut",
   "Tesseract spelling mistakes") plus the "tesseract feature issue" note are four
   candidates against `MIN_CLUSTER_SIZE = 3`. **A box is not guaranteed** — clustering
   is on embeddings, not on the shared tag, and `DBSCAN_EPS = 0.35` may or may not pull
   them together. If they stay loose, that is a *tuning* question and a genuinely
   different bug from this one; note which of the four ended up where before touching
   any constant.
9. **Check the untagged note.** "tesseract feature issue" had 0 tags because the tag
   pass joins the same embeddings table. After a full drain it should receive tags.
10. **Open a voice memo's card after re-embedding.** Nothing visible changes, but this
    is the release that stopped feeding the embedder raw Tiptap JSON — if memo
    clustering looks better than the notes' does, that is why.

**(d) The failure modes are supposed to be loud now**

11. **Occupy the embedding port before launching:** hold `127.0.0.1:51737` with any
    listener, then start the app and Sync. It must work anyway (the supervisor takes
    an ephemeral port). Before this release this was the exact state that killed it.
12. **Kill `llama-server` mid-Sync.** The pass should fail with a real error message,
    and the *next* Sync must work — not return `0 embedded` forever. That "next one
    still works" is the `FlagGuard`, and it is the part that was broken.

---

## v0.19.6 — Similarity that means something

**Context:** v0.19.5 got the pipeline running; this release fixes what it was saying.
Two symptoms to kill: no Tesseract box, and every Object getting HackerHut's tags.

**Before you start:** take a backup snapshot — step (c) deletes every AI-applied tag in
the Vault and there is no undo. Steps (a) and (b) are read-only and can be done first.

**(a) The box that never formed — do this before touching tags**

1. **Press Sync** on the Inbox. Nothing else, no re-tag yet.
2. **Look for a new Collection holding the four Tesseract Objects** — three voice memos
   ("Tesseract P2P Security Update", "Tesseract's multiple paste shortcut", "Tesseract
   spelling mistakes") plus the "tesseract feature issue" note. This is the release's
   headline claim. If they stay loose, the mean-centring did not do what the probe said
   it would; report which of the four ended up where before changing any constant.
3. **Check nothing junk appeared alongside it.** Specifically: `Goal Setting`,
   `Power Rangers` and `Remote Job Sites` must **not** be in a box together — that is
   the cluster `DBSCAN_EPS = 0.75` produced in the sweep, and seeing it means eps is
   effectively too loose on your real data.
4. **Check the HackerHut box survived.** Its real members should stay filed. One
   exception is expected, next step.

**(b) The expected casualty**

5. **`hackerhut_logo.png` will have left the HackerHut box.** It scores +0.144 centred,
   under the 0.35 threshold — the new metric disagreeing with the old one, not a bug.
   **Drag it back in once.** That sets `filed_by_user` and Sync will never move it again
   (ADR-0024). If any *other* card left a box, that is a finding worth reporting.

**(c) The tag pollution**

6. **Before rebuilding, look at one polluted Object** so you have a before/after. The
   bookmark "Creative Problem-Solving Demo" carried `hh-essentials`, `social-network`,
   `hackerhut` — none of which it has anything to do with.
7. **Settings → Job queue → "Strip and rebuild AI tags".** It reports how many tag rows
   were removed. Your own hand-applied tags are untouched — verify that first: the nine
   `source='user'` tags (`power-rangers`, `agentic-development`, `app-ideas`,
   `whisprflow`, `openai`, `job-board`, `remote-jobs`, `claude code`, `hackerhut`) must
   all still be there afterwards. **If a user tag disappears, stop and restore the
   snapshot.**
8. **Wait for the drain, then re-check that bookmark.** It should have either sensible
   tags or **none** — an empty result is a correct answer here and not a failure. What
   must not happen is `hackerhut` coming back on something unrelated to HackerHut.
9. **Spot-check three Objects of different types** (a note, a link, a voice memo). The
   original complaint was that all three got identical tags. They should now differ.

**(d) The new edge case**

10. **Create a note about something unlike anything in the Vault** (`TAG_MIN_SIM = 0.45`
    should give it an empty shortlist), Sync, and see what tags come back. This is the
    one path with no observed behaviour behind it — the generative model has never been
    given the "no nearby existing tags" prompt shape. Nonsense tags here are a finding.

**Not covered by any of this:** whether the tags are *good*. There is no metric for
that and nothing in the release claims one — only that they are no longer all the same.

---

## v0.19.7 — Launch at startup, and staying alive (ADR-0026)

**Context:** the desktop app *is* the backend (ADR-0009), so the phone can only sync
while it is running. This release makes it start with the machine and survive a ✕.
Unit tests buy almost nothing here — the interesting behaviour is all OS state and
window events — so this checklist is the verification, not a supplement to it.

**This needs a real install, not `bun run dev`.** A dev build deliberately refuses to
register autostart (D11), and the NSIS uninstall hook only exists in a built
installer. Steps 1–4 work in dev; 5 onwards do not.

**Before you start:** note whether `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
already has a `Tesseract` value — there should be none.

**(a) The tray**

1. **Tray icon exists.** Launch the app. Look in the notification area — expect it
   behind the `^` overflow chevron, not pinned. That is Windows' default for a new
   icon and it is the single biggest usability risk in this release. Drag it onto the
   taskbar if you want it visible.
2. **Left-click the tray icon** → the window comes to the front. Do it again with the
   window minimized → it un-minimizes, not just focuses.
3. **Right-click** → menu with **Open Tesseract**, **Run Sync**, and (below a
   separator) **Quit Tesseract**. All three work.
3b. **Run Sync with the window open** → a toast reports the pass, worded exactly like
   the Board's own Sync toast, and **no** Windows notification appears. If Sync filed
   anything, the Board updates without you touching it — that is the stale-canvas
   check, and it is the part most likely to be wrong.
3c. **Run Sync with the window hidden** (close-to-tray on, ✕ pressed) → a **Windows
   notification** reports the pass. Open the window afterwards → no duplicate toast
   arrives, and the canvas already reflects the pass.
3d. **Run Sync twice quickly** → the second says "Sync is already running." Run it with
   no Vault configured → "No Vault is open yet". Run it with an import awaiting review
   → it points you at the window instead of overriding the gate.

**(b) Close to tray**

4. **Default is off.** Settings → Phone sync → "Staying open". "Keep running in the
   tray when I close the window" starts **off** on an existing Vault. Press ✕ →
   the app quits, exactly as before. Confirm `http://127.0.0.1:7414/health` stops
   answering.
5. **Turn it on**, press ✕ → the window hides, the tray icon stays.
   - A Windows notification appears **once**: "Tesseract is still running".
   - `http://127.0.0.1:7414/health` **still answers** (Phone sync must be enabled).
   - Bring it back from the tray, press ✕ again → **no second notification.** That
     flag is written to `config.json` (`closeToTrayNoticeShown`), so it survives a
     relaunch too — check that by relaunching and closing again.
6. **Capture on the phone with the desktop window closed** → it syncs. This is the
   whole point of the release; if this doesn't work nothing else matters.
7. **Quit from the tray menu**, then `Get-Process llama-server -ErrorAction
   SilentlyContinue` → **nothing**. This is the v0.19.5 regression check: the tray's
   Quit must not become a second exit route that skips teardown.

**(c) Being asked once** (D2b) — the FirstRun steps need a fresh Vault, so do these
last or in a throwaway location. `close_to_tray_prompt_shown` is the flag under test:
**exactly one** of the two moments below may ever ask.

8. Move `config.json` aside (`%APPDATA%\com.v3sper.tesseract\config.json`) and
   relaunch → the welcome screen shows a **"Keep Tesseract running in the tray"**
   switch beside the folder buttons. Tick it, finish setup, then check Settings →
   Phone sync: the switch is **on**. Leave it unticked on a second run and it is
   **off**.
8b. **Having been asked at first run, you are not asked again.** With that same fresh
   Vault, enable Phone sync → **no dialog appears**, either way you left the switch.
   Check `config.json` shows `"closeToTrayPromptShown": true`.
8c. **The Phone sync prompt** — the path an existing install takes. In `config.json`,
   set `closeToTrayPromptShown` to `false`, `closeToTray` to `false` and
   `serverEnabled` to `false`, relaunch, then enable Phone sync → a dialog asks
   "Keep Tesseract running when you close it?".
   - **"Keep it running"** → the Staying-open switch is now on.
   - Repeat with **"No, ✕ should quit"** → switch stays off, and
     `closeToTrayPromptShown` is **still set to true**. Toggle Phone sync off and on
     again → **no second dialog.** "Not now" must not mean "ask me every time".
   - Repeat once more and dismiss with **Esc** → same result as declining.
8d. Restore your real `config.json` afterwards.

**(d) Launch at startup** — installed build only.

9. **Turn "Start Tesseract when I log in" on** → `HKCU\Software\Microsoft\Windows\
   CurrentVersion\Run` gains a `Tesseract` value pointing at the installed exe with
   `--minimized`:
   `Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name Tesseract`
10. **Reboot with "Start hidden in the tray" OFF** → the window appears at login.
11. **Reboot with it ON** → only the tray icon; no window, no flash of a window
    appearing and vanishing. `/health` answers without touching the window. Left-click the
    tray icon → the window appears.
    **Which address (found 2026-09-29):** the server listens where Phone sync does — the
    Tailscale address, plus the LAN one only while the LAN fallback is on. With the fallback
    off (the default) nothing answers on `127.0.0.1`, so every `127.0.0.1:7414/health` in this
    file means `http://<Tailscale IP>:7414/health`; a 401 there counts as "up".
12. **Capture on the phone while the laptop sits at the login screen**, then log in →
    it syncs with no interaction. (Running while *logged out* is explicitly out of
    scope — that would be a Windows Service.)
13. **Disable it from Task Manager → Startup apps**, then reopen Settings → the switch
    must read **off**. This is the `StartupApproved` case. The crate source says
    `is_enabled()` accounts for it; this step is what turns that into an observation.
    If it reads **on**, that is a real bug — record it, KNOWN_ISSUES § v0.19.7 has the
    background.
14. **Turn the switch off** → the registry value is gone. Reboot → no launch.
15. **Double-click the desktop icon while the app is already running in the tray** →
    the existing window focuses; **no second process** in Task Manager (D13).
16. **Uninstall with autostart still on** → no `Tesseract` value survives under either
    `...\Run` or `...\Explorer\StartupApproved\Run`. Reboot → no error dialog at
    login.

**(e) Dev-build guard**

17. `bun run dev` → the "Start Tesseract when I log in" switch is **disabled**, with
    "Not available in a development build" underneath, and no registry value appears.

**(f) The audit's open questions** — these are the interactions found by re-reading
the phase after it was built (KNOWN_ISSUES § v0.19.7 post-build audit). None has ever
been observed either way.

19. **The update prompt while start-hidden.** With autostart + start-hidden on and an
    update actually available, reboot → expect **no visible prompt at all**, because
    the toast renders inside the hidden window. Confirm that is what happens; it is
    the known gap, and confirming it is what decides whether the fix (a tray menu
    entry, or an OS notification) gets built.
20. **Install an update over a tray-resident app** — window closed, app in the tray.
    The NSIS installer has to close a process with no window. Confirm the update
    completes and the app comes back (it will come back **visible**, not hidden — the
    installer's relaunch does not pass `--minimized`).
21. **Shut down / log off Windows with close-to-tray on and the window hidden.** It
    should shut down normally. If Windows complains that an app is preventing
    shutdown, that is a finding — `prevent_close()` is the suspect.
22. **A tray icon that fails to build** is hard to force deliberately; if you ever see
    the console line `tray icon unavailable`, check that the window appears anyway and
    that ✕ quits. Both guards depend on it.

**(g) The thing no test covers**

18. Leave the app running in the tray for a full day, then check its memory in Task
    Manager. ADR-0009's RAM budget assumed a work session, not all-day residency; the
    model slots still unload on idle, but the base process no longer goes away.
    Record the number — nobody has one yet.

---

## Inspector redesign (2026-07-30, no version — UI only)

Two passes landed the same day, both **entirely unverified in a GUI**: (1) every bare
`<button>/<input>/<select>/<textarea>` in the Inspector migrated to `Button`/`Input`/
`nativeControl`, which Tailwind's preflight had been rendering as unframed text; then
(2) a structural redesign against t3code's `settingsLayout.tsx` and two dark sidebar
references. No unit test covers any of it — `bun test` cannot see a border.

**The multiplier: six screens host this panel.** Board, CustomCanvas, Timeline, Search,
Folders, Insights. Do (a) on all six; (b) onwards only need one host.

**(a) It exists and is framed, on every host and in both themes**

1. Open the Inspector from each of the six screens, in light **and** dark. Every control
   — Pin/Un-pin, Add, Link, the tag ✕, the relationship type dropdown, the comment box
   — must have a visible edge or fill. Anything that reads as plain text is the original
   bug back again.
2. The header (type icon tile, title, `type · duration`, ✕) stays pinned while the body
   scrolls. Select an Object with many tags and relationships to force a scrollbar.
3. Insights hosts the panel next to its own `nativeSelect` relationship dropdown — check
   the two do not disagree about what a select looks like.

**(b) The hover-revealed affordances**

4. Tag ✕ and relationship ✕ are **invisible until the row is hovered**. Tab to one with
   the keyboard: it must become visible on focus. If it stays hidden, `focus-visible`
   lost to `opacity-0` and the keyboard path is broken.
5. Hovering anywhere in a relationship row reveals the frame on its **type** dropdown.
   Change a type from there and confirm it persists (it is a real `<select>`, styled to
   hide until hovered — the one documented exception to the framed-control rule).

**(c) The content that used to be a run-on string**

6. Created / Modified read as a two-row table with aligned digits. Edit the Object, then
   re-open: Modified must have moved.
7. **Pinning row, all three states** (ADR-0024): unpinned+unfiled → "Sync may re-file
   this Object."; unpinned+`filedByUser` → "Filed here by you — Sync won't move it, but
   still suggests tags."; pinned → "Pinned — Sync won't move this Object." plus the pin
   glyph in the title and the button flipped to `secondary` + "Un-pin".
8. A voice memo shows its duration in the header **and** beside the Audio heading, and
   the `AudioPlayer` still plays (this is the shared transport — check MemoView too).
9. A bookmark's Comment box: type a multi-line remark, click away, re-open. On Windows
   (WebView2) the box should have grown with the text (`field-sizing-content`); on macOS
   it will not — that is expected, not a bug.

**(d) Relationships and the picker**

10. "Link" now lives in the Relationships section header. Click it → the picker opens
    **under that heading**, not at the bottom of the panel. Escape closes it. Each result
    row shows a type icon, a label and a type name.
11. Count pills beside "Tags" / "Relationships" / "Backlinks" match the rows below, and
    disappear at zero.
12. Empty states are per-section: "Not linked to anything yet." vs "Nothing links here."
13. Click a relationship's title → it navigates, on all six hosts.

**(e) Long content**

14. An Object whose title is a long URL: the header clamps at three lines and does not
    push the ✕ off the panel. A very long tag name must not widen the 320px rail.

**(f) Dropdowns — every native `<select>` is gone (2026-07-30)**

A native `<select>`'s popup is drawn by the platform and cannot be themed: in a dark
Vault it opened as a light-grey list with near-invisible text. All four became the
vendored Radix `Select`. `nativeSelect` was deleted, so there is no shared class left
to reintroduce one with.

15. **Open all four dropdowns in dark mode and confirm the popup is dark** — panel-
    coloured with a visible checkmark on the current item: (a) the Inspector's link
    picker, (b) a relationship row's type, (c) Insights → a "relationship suggestion"
    card, (d) Folders → right-click a Collection → Merge into…, (e) Settings → Backup
    (needs a removable drive plugged in). Any grey OS-looking list is a regression.
16. Keyboard: focus a trigger, `Space`/`Enter` opens, arrows move, `Enter` selects,
    `Escape` closes without changing the value. Typing a letter should jump to a
    matching item. None of this worked with the native control in a way we controlled.
17. The Folders one lives **inside a Dialog** and the Inspector ones inside a
    **scrolling panel** — confirm each popup escapes its container instead of being
    clipped, and that dismissing the popup does not also close the dialog.
18. Relationship types now read as words ("Related to", "Part of", "Duplicate of").
    Change a type on a relationship row, re-open the Inspector, confirm it stuck — the
    stored value is still camelCase, the label is display-only.
19. **Pinning propagates both ways now.** Pin from the Inspector → the Inbox card behind
    it grows its pin glyph **immediately** (it used to wait up to 15s for its own poll).
    Pin from the card's right-click menu → the Inspector's Pinning row flips. Also check
    a card **inside a box**: pinning from the Inspector must claim its spot in the grid
    (`set_pinned` writes `box_placed` too), so the box may re-grid around it.

**(g) Dropdown sizing and the tag pill (2026-07-30, second pass)**

20. The link picker's type dropdown must be the **same height as the search Input above
    it** (28px). It was 36px: `SelectTrigger`'s height is variant-scoped
    (`data-[size=sm]:h-8`), so a plain `h-7` in className loses on CSS specificity and
    is silently dropped — the override has to be `data-[size=sm]:h-7`. Verified in the
    compiled CSS, never on screen.
21. A relationship row's type control is a ~16px-tall borderless trigger with a tiny
    chevron. If either the chevron or the trigger looks full-size, the `!`-suffixed
    overrides lost — the chevron ships a hardcoded `size-4` that only `!` can beat.
22. **A tag pill has no dead space after its name.** The ✕ is always present and muted
    (brightens on pill hover) — deliberately NOT hidden, because `opacity-0` still
    occupies layout and reserved ~20px of empty pill. Relationship rows keep the
    hover-reveal: they are full-width, so the hidden button leaves no hole.

**(h) Folders: click to inspect, double-click to open (2026-07-30)**

23. Folder view → click a **Note**: the Inspector opens and you **stay in Folders**. It
    used to jump straight to the Notes view. Double-click → Notes view opens.
24. Same for the other three types with an `openObject` branch: **Drawing**, **Voice
    Memo**, **Custom Canvas**. Single click inspects, double click opens the editor /
    memo view / canvas.
25. A type with no branch (bookmark, image, pdf, task…) must behave exactly as before —
    single click opens the Inspector, double click does nothing new.
26. Both row kinds: the **content list** on the right, and the **nested member rows**
    under an expanded folder in the tree. Both had the bug.
27. Dragging a row to another folder still works (the click handlers must not swallow the
    drag), and right-click still opens the move menu.

**(i) Renaming from the Inspector (2026-07-30)**

28. **Double-click the Inspector title** → it becomes an input with the text selected.
    `Enter` saves, `Escape` reverts, clicking away saves. The hover **pencil** beside the
    title does the same thing (double-click alone is undiscoverable).
29. Rename a **bookmark** → the card behind the panel re-titles **immediately**, and the
    Folder/Timeline/Search rows agree. This is the only rename path bookmarks, images,
    PDFs, tasks and contacts have.
30. **Clear the box and save.** The Object must fall back to its next display name — for
    a bookmark with a fetched og:title, back to that title; not blank, and not the raw
    URL frozen into place. (`title` must be written as SQL `NULL`, not `''`.)
31. Rename a **bookmark that has a fetched og:title**, then run a link-preview fetch
    again: your name must **win**. og:title goes to `ai_title` only — this is the
    v0.16.1 bug and the reason for the display chain.
32. **Known limitation, confirm it behaves as described rather than worse.** Rename a
    **note** from the Inspector → the toast warns that a note's title re-derives from its
    first line. Now open that note and type a character: the title reverts to the first
    line. That is expected until a "title is user-set" schema flag exists. An **imported**
    note (`source = "import"`) should keep the rename through edits.
33. Select a different Object **mid-rename** (start typing, then click another card): the
    panel must show the new Object's real title, not your half-typed draft.
34. A rename of 200 characters must not break the sticky header's layout (the title
    clamps at three lines, the ✕ stays reachable).

## v0.19.8 — A Canvas opens on its own content

The whole phase is one behaviour, and no unit test can settle it: `bun test` proves the
arithmetic centres a set of rects, not that *your* Inbox looks right when you open it.
Do these on an Inbox with cards spread well away from the origin — drag a few far out
first if it doesn't already have them.

1. **Cold launch → Inbox.** Every card and every Collection box is on screen, roughly
   centred, with a margin around them. The old bug: the same fixed spot and zoom every
   time, usually showing empty canvas because the cards were elsewhere.
2. **Rail-click away and back** (Notes → Inbox, `Alt+1`). It fits again on every
   arrival — this is the case that prompted the fix.
3. **Two cards very far apart** (drag one a few thousand px out). Both must be visible,
   zoomed out. If the spread exceeds what `0.2` zoom can show, it stays at 0.2 and
   centres — content off screen at the floor is expected, not a bug.
4. **One card only, or a nearly empty Inbox.** It is centred at **1:1**, not magnified to
   fill the window.
5. **Empty Inbox.** Nothing jumps; no flicker to a strange coordinate.
6. **Tall vs wide content.** Cards in a vertical column, then a horizontal row: the
   margin appears on the binding axis, and nothing is clipped at the edges.
7. **The measurement is real.** Include a bookmark card with a thumbnail (much taller
   than a task card) at the bottom edge of the spread — its bottom must not be cut off.
8. **Pan or zoom, then resize the window.** Your view is kept, not re-fitted.
9. **Arrive and resize without touching the canvas** (drag the window edge, or move the
   window to an external display / undock the laptop). It re-fits to the new size.
10. **Opening and closing the Inspector** changes the canvas width — same rule as 8/9:
    re-fits if untouched, left alone if you had panned.
11. **Paste a link that is already in the Inbox** → `revealCard` still pans to it and
    flashes it, and a subsequent resize must **not** drag the view back to the fit.
12. **Create a card** (note, box, paste) after arriving: it spawns near the viewport
    centre as before, and the view does **not** jump — auto-fit is once per arrival.
13. **Drag a card far out**, then switch view and come back → the new fit includes it.
14. **Custom Canvas** (open any): same behaviour, same shared surface. Check one.

## Tailwind consolidation — Phase 1 (the `settings-ui.tsx` seam)

Pass condition for every row: **it must look exactly as it did before.** This is a
maintainability refactor with no intended visual output (`docs/plans/tailwind-consolidation-desktop.md`
§1), so anything that moved is a regression even if it looks better. One exception is
listed in row 5 and is deliberate.

Check each row in **both** themes (Settings › Appearance → Dark, then Light).

1. **Settings › every nav page renders its cards** — Models, Phone sync, Backup, Import,
   Queue inspector, Appearance, Keyboard, About. A card is a 12px-radius rounded box,
   1px border, card background, 14px/16px padding. No card should be flush against text
   or missing its frame.
2. **Settings › Models** — the four stacked cards keep their 12px gaps; the "Rebuild AI
   tags" and AI-storage cards keep their top/bottom margins; `TailscaleWalkthrough`'s
   collapsible card is still full-bleed inside (padding 0, contents clipped to the
   rounded corners).
3. **Settings › Models with `llama-server` missing** (rename the binary to force it) —
   the warning card is red-tinted with a destructive border, not the ordinary card
   colours. This is the one place a card overrides both background and border.
4. **Settings › Keyboard** — `Kbd` glyphs are still key-shaped: thicker bottom border
   than the other three sides, mono font, ~11.5px, vertically centred in the row. Flat
   chips or a taller/shorter row means the `border-b-2` or `leading-[1.5]` was lost.
   Check `Ctrl+/`'s shortcuts overlay too — `ShortcutsHelp.tsx` uses the same `Kbd` and
   is a consumer the plan did not list.
5. **Insights › cards** — Insights now uses the shared card instead of its own near-copy,
   so these are **deliberately** 2px less rounded and 2px/4px more padded than before.
   Everything else (12px gap between cards, section labels, buttons) must be unchanged.
6. **Settings › any page header** — title 20px semibold, description 13px muted with a
   620px max width, 24px gap down to the first control.
7. **Narrow the window** on Settings and Insights. Inline flex hid no breakpoints and the
   utilities add none; nothing should reflow differently than before.

## Tailwind consolidation — Phase 2 (`Settings.tsx`, all 8 sections)

Same pass condition: **identical to before.** `Settings.tsx` now holds exactly one
inline style (the progress-bar fill width), so every number on this screen is a
utility class and a wrong one is a silent few-px shift. Both themes for each row.

1. **Sidebar** — 220px wide, hairline right border, "SETTINGS" caption. The **active**
   item is accent-subtle background + accent text + semibold. **Hover an inactive item**:
   it takes a `secondary` background. **Hover the active item**: it must NOT change —
   the old JS handlers were guarded on `isActive` and the new class is on the inactive
   branch only. This is the phase's one behavioural change.
2. **Content pane** — 32px top / 48px sides / 64px bottom padding, 860px max width, and
   it scrolls independently of the sidebar (scroll a long page; the sidebar stays put).
3. **Appearance** — theme toggle group, then the two switch cards (link previews, filed
   tag suggestions): switch and label on one baseline, 12px explainer below.
4. **AI models** — AI-storage card (mono path, breaks mid-path on a long one), the
   "Download all defaults" row, one card per slot with `SectionHeading` + rows split by
   hairline top-borders. **Start a download**: the progress bar is 6px, fully rounded,
   animates its width smoothly, and the filename line below truncates with an ellipsis
   rather than wrapping. **With no llama-server**: the red card, and its own progress
   bar + Abort.
5. **Phone sync** — enable it, then: port row, the **Tailscale card** (collapsed header
   with a pill reading Connected/Not detected; the chevron rotates 180° on open, ~150ms,
   not instantly), the numbered steps (22px circles, ticks on steps 1–2 when connected),
   and the QR block — QR is exactly 180×180 with a 1px border and stays square.
6. **Backup** — with no drive plugged in (icon + sentence), then **with one plugged in**:
   drive select, snapshot table, retention row.
7. **Job queue** — empty state, then the table, then the "Rebuild AI tags" card.
8. **Import** — the import button card, the frontmatter-keys card. Run an import if you
   have a vault handy: the progress bar and phase line are the same `ProgressBar` as
   Models.
9. **About** — version line + Check for updates.
10. **Narrow the window** across all eight pages. The `flex-wrap` rows (download-all,
    AI-storage buttons, QR block) should wrap where they always did; nothing else should
    reflow.

## v0.20 — The Folder view's front door (Quick Open)

Nine `v0_20_` Rust tests settle the rank arithmetic and the type histogram. **None of the
screen has been clicked.** Do these on a Vault with at least four Collections and a mix of
Object types in them.

**The root view**

1. **Open Folders** (`Alt+3` or the rail). It lands on **Quick Open**, not on Unfiled. The
   header says "N collections", not "N object(s)". On a Vault where nothing is on the shelf yet
   the pane is a single hint line, **not** a grid of every folder — the sidebar is the full list.
   There is **no "Quick Open" row in the tree**; select a folder, then click the **Folders tab**
   (the already-active one) — it must return you to the shelf. Same from the **Tags** tab: click
   Folders and you land on the shelf, not on whatever was selected before. Then leave the screen
   (rail → Board) and come back — it lands on the shelf again.
2. Each shelf Collection is a **drawn folder** — a tab and a body, with the user/bot badge inside
   it, bottom-left — then the name centred underneath, then up to three type chips. The tab must
   read as sitting *behind* the body; **check this in both light and dark** (Settings → theme),
   since the two use the same two tokens. The chips must match what's actually inside — a folder
   of bookmarks shouldn't show a note glyph. A folder with nothing in it shows a dashed "empty"
   chip, not a blank gap. Check a **long** folder name: it wraps to two lines, then ellipsises,
   and never widens its card. Hovering shows the card's background and lifts the folder body.
3. **Click a card.** It opens that Collection — one click, not two — and the pane becomes the
   old object list. Single-click still inspects and double-click still opens *inside* that list.
4. **Recent** below the shelf lists the last few Objects you touched, newest first, and clicking
   one inspects it. With an empty shelf, Recent still renders under the hint.

**Quick Open**

5. **Right-click a row in the sidebar tree → Add to Quick Open.** The card appears on the shelf
   and the tree row gains a star. No card carries a star — every card on this pane is on the
   shelf, so a badge on all of them would say nothing.
6. **Right-click a card → Remove from Quick Open, then re-add it from the tree.** The two menus
   must not disagree.
7. Add three more, in a deliberate order. They append to the **end** each time, never to the front.
8. **Add one that's already on the shelf again.** Nothing moves. (If it jumps to the end, D7
   regressed.)
9. **Drag the last card to the first position.** The others shift under it as you drag, and it
   stays put on drop.
10. **Relaunch the app**, open Folders. The order is exactly as you left it. This is the step
    that proves the rank is persisted and dense, and no unit test replaces it.
11. **Remove the middle one** (right-click → Remove from Quick Open). The remaining cards close
    up with no gap, in the same relative order. Relaunch and confirm it's still right.

**The three ways a shelf member can vanish**

12. **Delete a shelf member** from the sidebar (right-click → Delete). It leaves the shelf; the
    survivors stay contiguous. Relaunch and confirm.
13. **Merge a shelf member into another Collection.** Same — the loser leaves, no gap, no ghost
    card. Relaunch and confirm.
14. After 12, the view lands on **Quick Open**, not on Unfiled.

**No native right-click menu, anywhere**

The WebView's own menu must never appear. Right-click each of these and confirm **our** menu opens:
a Collection card; a folder row and a tree member row; a row in the **Notes sidebar** (Pin/Unpin +
Move to Trash — new in v0.20; it had no menu before); the Board's background, a card and a box
(hand-rolled menus); a Search result. This is the regression to watch for: if a **Radix** menu
anywhere stops opening while the canvas ones still work, the suppression listener has been moved
to the capture phase — see `KNOWN_ISSUES` § v0.20.

**The text-field menu** (`TextContextMenu`), which replaces the WebView's editing menu:

- Right-click **inside a note** and **inside a text input** (the notes search box, the Folders
  filter, a rename dialog). A menu appears with **Select all** at minimum.
- With **nothing selected**: no Cut, no Copy.
- **Select some text, then right-click it** — Cut and Copy appear, and the selection must still be
  highlighted when the menu opens. Copy, then paste elsewhere with `Ctrl+V`: the right text.
- Cut removes the selection **and** the field's own state updates (type after it — nothing should
  jump back). Same inside the note editor, and `Ctrl+Z` must undo it.
- **Paste appears only when the clipboard holds text.** Copy something, right-click: Paste is
  there. Then copy an *image* (or clear the clipboard) and right-click again: Paste is gone.
- A **read-only** field offers Copy and Select all but never Cut or Paste.
- **Spellcheck suggestions do not exist here** — misspelled words still underline, right-click
  offers no correction. That is the accepted cost, not a bug (`KNOWN_ISSUES` § v0.20).

**Filing still works, and the two drags don't collide**

15. **Drag an Object from the Recent list onto a shelf card** — the same card is simultaneously a
    reorder source. It **files**: the toast says so, the card's count goes up, its type chips
    update, and the shelf order does not change.
16. The shelf has **no heading and no hint text** above it — the grid starts directly under the
    "Quick Open" content header. Hovering a card surfaces "drag to reorder" in its tooltip.
17. **Drag a shelf card over a tree row, and over Unfiled.** Nothing files, nothing moves — a
    Collection drag must be inert everywhere except the shelf.
18. The tree's own drag-to-file (row → folder) still works exactly as before.

**Sidebar chrome**

19. **Type in the search box** on the Folders tab. The tree filters to matching names. Clear it;
    everything returns. Switch to Tags and confirm it filters tag names there.
20. Type something that matches nothing — you get "No folder matches …", not an empty panel.
21. **The guide lines.** Expand a Collection with several members. The nested rows show a
    vertical rule and an elbow, and the **last** row's rule stops at its elbow rather than
    running past it. It should read as a tree, not as stray vertical rules.
22. **Collapse the sidebar.** It slides away and a "show sidebar" button appears in the content
    header. Re-expand: the tree's expand state and your filter text are still there. Check the
    tab bar isn't clipped mid-animation.
23. **＋ → name it → Create.** The folder is created and selected. Open the Board and confirm
    the same Collection is there as a box (a Folder and a box are one Collection). Note it lands
    at the world origin — expected, see KNOWN_ISSUES.
24. **Dark and light.** Cards, chips, stars, guide lines and the collapsed sidebar all read
    correctly in both — no hardcoded colour crept in (`tokens:check` passes, but it can't see
    a wrong *token* choice).

## Tailwind consolidation — Phase 3 (`KeyboardSection`, `StartupSection`, `Insights`)

Pure CSS refactor: 65 inline `style` objects became Tailwind classes across three files.
No handler, query or `disabled` expression changed. Any visual difference is a regression.
Check every row in **both** light and dark.

| # | What to do | Expected |
|---|---|---|
| 1 | Settings -> Keyboard. Look at a group card. | Rows separated by hairline dividers, label 13.5px above its grey 11.5px hint. Group heading is small-caps grey, indented 4px from the card edge. |
| 2 | Click a shortcut's combo button. | Button gains a **dashed** accent border + faint accent fill; text reads "Press a key..." in accent colour. Button must NOT change height or width when it swaps between the combo and that text. |
| 3 | Press a combo already in use (e.g. rebind something to Ctrl+K). | Hint line under the label turns **amber/warn**, not red, and says which action owns it. |
| 4 | Look at the row for the fixed "Paste" shortcut. | Padlock icon grey, keys visibly dimmed (55%), reset button on that row dimmed to 30% and unclickable. |
| 5 | Compare a reset button on a **customised** row vs a default row. | Customised: full opacity, clickable. Default: 30% opacity. (Not 50% — that would mean the cascade fix regressed.) |
| 6 | Settings -> Phone sync -> "Staying open". | Heading 14px, grey paragraph under it. Each switch row's hint sentence starts level with the switch **label**, not the switch. |
| 7 | Toggle "Start Tesseract when I log in" **off**. | "Start hidden in the tray" row greys to 60% and disables; its hint indents further right than the others (68px) and stays aligned. |
| 8 | Toggle it back **on**, and toggle "Keep running in the tray". | Both switches still work and persist across a Settings reopen. (If one misbehaves, check v0.19.7's section first — this phase changed no logic.) |
| 9 | Insights screen with at least one duplicate suggestion. | Two preview boxes side by side, equal width, each with a 10px-radius hairline border. Long titles truncate with an ellipsis on one line, never wrap. |
| 10 | Click "Merge..." on a duplicate card. | Inner box matches the preview boxes' radius; the Trash warning line is **amber/warn**, not red. |
| 11 | A "Related notes" card. | Evidence chips are grey pills, fully rounded, wrapping to a second line if there are many. Type dropdown and Link button sit on one row, vertically centred. |
| 12 | An "Imported placement" card. | Bulleted list of up to 3 notes, indented, grey, each clickable; "and N more..." last. |
| 13 | Resize the window narrow. | Insights column stays centred, max 640px, and the page never scrolls sideways. |

## Tailwind consolidation — Phase 4 (bookmark-card.css, rail.css, audio-player.css)

Three CSS files converted to utilities. The files still exist but are **commented out**
(rail.css, bookmark-card.css entirely; audio-player.css keeps only `.ap-seek`).
Nothing imports the commented parts. Any visual difference is a regression.
Check every row in **both** light and dark. Delete the three files once this is ticked.

| # | What to do | Expected |
|---|---|---|
| 1 | Look at the left rail. | Eight entries, 68px wide, hairline right border, 10px caption under each icon. Nothing shifted a pixel. |
| 2 | **Hover an INACTIVE rail entry.** | Grey background, text brightens to full foreground. |
| 3 | **Hover the ACTIVE rail entry.** | **Nothing happens.** It keeps its accent tint. This is the regression most likely to have been introduced — the old CSS gave active priority over hover by source order, and Tailwind reverses that by default. |
| 4 | Press `Alt+1` .. `Alt+6`, then click Trash and Settings. | Highlight follows every time. Open a Custom Canvas from the Inbox: **Inbox stays highlighted** (a canvas lives "inside" the Inbox). |
| 5 | With unapproved Insights pending, look at the Insights rail icon. | Small round count badge, top-right of the icon, still 10px text and still positioned over the icon (not pushed below it). |
| 6 | Look at the Trash entry. | Sits at the very bottom of the rail, slightly faded. |
| 7 | A Bookmark card **with** a cached thumbnail. | Thumbnail 120px tall, full card width, cropped not squashed, grey placeholder behind it while loading. |
| 8 | A Bookmark **without** a preview (no og:image/og:title yet). | Raw URL as the title, wrapping mid-string if needed, max 2 lines, and it must NOT widen the card. No host line under it. |
| 9 | A Bookmark **with** a v0.18.2 comment. | Remark under the link with a 2px accent-coloured left rule, normal foreground text, max 3 lines. |
| 10 | A Bookmark with a very long title. | Clamps to exactly 2 lines with no ellipsis-less overflow; host line below truncates to one line with "...". |
| 11 | Open a voice memo in **Memo View**. Play, pause, skip ±10s, cycle the speed. | Transport unchanged: 26px buttons, play button filled with the primary colour, time readout right-aligned and not jittering as digits change. |
| 12 | **Hover the play button vs a skip button.** | Skip buttons go grey on hover. Play button stays its primary colour and just dims slightly — it must NOT turn grey. |
| 13 | Open the **Inspector's** audio section on the same memo (the second consumer). | Identical transport at 320px wide, seek bar full width on its own row above the buttons. |
| 14 | Drag the seek bar; then open a memo with no duration yet. | Seek bar is 4px tall, accent-coloured, draggable. When disabled it is half-faded with a normal cursor. (This is the one rule still in CSS — if it looks unstyled, the selector rewrite broke.) |
| 15 | Play a memo in Memo View, then navigate away mid-play. | Audio stops. Play in two places at once: only one plays. |

## Image preview — Copy image (v0.20 follow-up)

Right-clicking anywhere in the app has done nothing since v0.20's
`suppressNativeContextMenu()` unless the surface has a menu of its own; the image
lightbox had none, so the WebView's "Copy image" disappeared with the rest of the
native menu. Preview mode now carries its own one-item menu. **Never GUI-verified —
this whole section is unrun.**

| # | What to do | Expected |
|---|---|---|
| 1 | Inbox → double-click an **image** card. | Full-screen preview over a dark backdrop, same as before. |
| 2 | **Right-click the image.** | A one-item menu, "Copy image", at the pointer — styled like the canvas card menu (popover background, hairline border). |
| 3 | Click "Copy image", then paste into Paint / a chat box / Word. | The actual image pastes. Toast says "Image copied". |
| 4 | Repeat 1–3 with a **JPEG** photo (phone camera), then a **PNG screenshot**. | Both copy. JPEG is the one at risk — the clipboard takes raw RGBA, so the file has to be decoded first. |
| 5 | Right-click, then click the **dark backdrop**. | First click closes the menu only; the preview stays open. A second click closes the preview. |
| 6 | Right-click, then press **Escape** twice. | First Escape closes the menu, second closes the preview. |
| 7 | **Right-click an image card on the canvas** (not in preview). | The ordinary card menu — file/rename/trash. **No "Copy image".** That is deliberate: the card is about the Object, the preview is about the pixels. |
| 8 | Repeat 1–3 inside a **Custom Canvas**. | Identical behaviour — both canvases render the same lightbox component now. |
| 9 | Copy a very large image (10MP+). | Works, no visible freeze. The decode happens in Rust, so nothing crosses the IPC boundary. |
## Context menu placement (2026-08-01, no version — bug fix)

The two hand-rolled menus (`CardContextMenu` on both Canvas screens, `TextContextMenu`
in any text field) always opened down-and-right from the click, so one near the bottom
of the window was drawn past the edge with its last entries unreachable. They now flip.
`lib/menuPosition.ts`'s eight `v0_20_1` tests settle the arithmetic; **whether a real
menu lands where it should is only settleable here.**

| # | What to do | Expected |
|---|---|---|
| 1 | Right-click a card in the **middle** of the Inbox. | Unchanged: menu's top-left corner sits at the pointer, opening down and to the right. |
| 2 | Drag a card so it sits near the **bottom** edge, then right-click it. | Menu flips **up**: its *bottom* edge is at the pointer, and every entry — including **Move to Trash** — is fully on screen with an 8px gap to the window edge. This is the reported bug. |
| 3 | Right-click a card near the **right** edge. | Menu flips **left** — its right edge at the pointer. Vertical behaviour unaffected. |
| 4 | Right-click a card in the **bottom-right corner**. | Both flips at once; the menu sits up-and-left of the pointer, nothing clipped. |
| 5 | Repeat 1–4 on a **Custom Canvas** (fewer entries — no Pin). | Same behaviour, and the shorter menu flips at a point correspondingly closer to the edge. |
| 6 | Select text in a note, right-click near the bottom of the window. | Cut / Copy / Paste / Select all menu flips up the same way. **The selection must survive** — Cut still cuts what was highlighted. |
| 7 | In the same field, right-click near the bottom with **nothing** selected, then again **with** a selection, at the same spot. | The menu has different entries each time and is correctly positioned **both** times (it re-measures rather than reusing the first fit). |
| 8 | Watch closely as any menu opens. | No flash of a menu appearing at the wrong place first, and no visible jump into position. |
| 9 | Resize the window very short (~200px tall), then right-click a card. | Menu is capped to the window height and **scrolls internally** rather than being clipped; entries keep their normal height. |
| 10 | Right-click a search-history dropdown open in **Search**, and any Folders row. | Untouched — Search's history list is anchored under the input (not pointer-positioned) and Folders uses Radix, which already handled collisions. |
---

## v0.20.2 — The pull cursor stops being the edit clock (ADR-0028)

The count-parity check is what actually closes this release out; the rest is supporting evidence.
Have the phone paired and synced before you start.

| # | Step | Expected |
|---|---|---|
| 1 | Note the Folder view's sidebar counts (Unfiled + each Collection). Run **Sync** on the phone. Compare against mobile's Browse → Folders. | **Every number matches**, Unfiled included. This is the bug; if it still disagrees, nothing below matters. |
| 2 | Before doing that, if the counts already disagree from a previous release: run **Sync on the desktop once**, then sync the phone. | They converge. Objects filed before this release need that one Sync run — there is no backfill (KNOWN_ISSUES § v0.20.2). |
| 3 | Open a Collection on both. | Same Objects, same rows, both directions. |
| 4 | Note the Timeline's top 5 rows and their dates. Run **Sync** on the desktop. Re-check. | **Order and dates unchanged.** This is the whole reason `synced_at` exists rather than bumping `modified_at` — a Sync run must not reshuffle or re-date the Timeline, Notes, Recent or Search. |
| 5 | Drag one card into a Collection box on the Inbox. Sync the phone. | The phone's Folder view moves it. The desktop's Timeline does **not** re-date or reorder it. |
| 6 | Right-click a row in Folders → "Move to…" → another folder. Sync the phone. | Same: membership moves, dates don't. |
| 7 | Delete a Collection (members → Unfiled). Sync the phone. | The phone's Unfiled count rises by exactly that Collection's member count, and the Collection is gone from its list. |
| 8 | Merge one Collection into another. Sync the phone. | Members land in the survivor on both devices; counts agree. |
| 9 | Open a folder containing at least one **image**. | Each image row shows a **28px rounded thumbnail** where the type glyph was. Non-image rows keep their glyph, and every row's title starts at the same x — the glyph and thumbnail share one 28px box. |
| 10 | Same on the **Tags** tab, and on the **Recent** list on the Folders root pane. | Identical thumbnails — all three render the same `ContentRow`. A screen showing glyphs where another shows pictures means a read path missed `attach_thumbnails`. |
| 11 | An image whose file is missing or still importing. | Row still renders (falls back to the glyph). No broken-image icon, no blank row. |
| 12 | A folder holding a PDF. | PDF keeps its glyph — the thumbnail is filtered to `image/*` so a PDF can never land in an `<img>`. |

## v0.20.3 — An Object too long to embed

Needs the AI models installed and a Vault with the failing job in it. Steps 1–3 settle the
report; 4–6 settle the ceiling that was actually raised; 7 settles the cause.

| # | Step | Expect |
|---|---|---|
| 1 | Settings → Job queue, before anything else. | A `failed` `embed_text` row (1 in the reference Vault). Note the count. |
| 2 | Click **Retry failed**, then **Sync**. | The failed count goes to 0 and **stays** 0 after the drain — previously it returned to 1 every time. |
| 3 | Open the image that was failing (the folders/tags screenshot) → Inspector. | It now has an AI summary/tags where it had none. Its caption is still the old 21,493-character repetition — the fix is forward-only, see KNOWN_ISSUES § v0.20.3. |
| 4 | Make a note of **more than 2000 characters** (paste a few pages of text), wait for the drain. | Job queue shows no new `failed` row. Before this version that note could never embed. |
| 5 | Run **Sync** with that long note present. | It is counted in `embedded` and lands in a Collection or in `loose` — not silently absent. An un-embedded Object is invisible to Sync entirely (v0.19.5). |
| 6 | Search for a phrase from **the first page** of that long note, then one from its **last** page. | First hits. Last may not — only the first 4000 characters are embedded. FTS5 still indexes the whole note, so a literal search should still find it; a *semantic* miss on the tail is expected. |
| 7 | Capture a new screenshot to the Inbox and let it caption. | Caption is 1–2 sentences. Nothing near the old 21k. Check the Inspector rather than the card, which truncates for display anyway. |
| 8 | Watch the console/log on any embedding failure you can provoke. | The line now carries llama-server's own message (`input (N tokens) is too large…`), not a bare `returned 500`. |

## v0.20.4 — A new card lands where the work is (ADR-0029)

The whole release is one question: does a card you didn't place by hand show up next to your
work? Have the phone paired before you start, and note roughly where your Inbox content sits.

| # | Step | Expected |
|---|---|---|
| 1 | Open the Board and let it settle (it auto-fits to your content). Note what's in frame. | Baseline. |
| 2 | Go to the **Notes** screen and press **Ctrl+N**. Go back to the Board. | The new note is **below your existing content**, left-aligned with it — in frame, not up at the top-left corner. This is the bug; if it lands off-screen, nothing below matters. |
| 3 | Press **Ctrl+N** three more times from the Notes screen, then return to the Board. | Four notes in a row along the bottom, **none overlapping**. |
| 4 | Send a capture from the **phone** (text, photo, or a voice memo). Sync. | Same place, same rules — it joins the arrivals row, not the corner. |
| 5 | Send three more captures from the phone in quick succession. | Each one takes its own slot. Repeated pushes must not stack — each push is its own `ensure_inbox` run. |
| 6 | Look at where all of those landed relative to your **Collection boxes**. | **No arrival is inside a box frame.** A card drawn inside a box it isn't a member of is the failure this release also fixes. |
| 7 | Copy a URL, and paste with the **Board not open** (from Notes, Timeline, Settings — anywhere). Return to the Board. | The bookmark is in the arrivals row, with the boxes and cards avoided as above. |
| 8 | Now open the Board and use its **own** toolbar (New note / New bookmark / add image). | Unchanged from before: it lands at the **centre of your current view**. Pan somewhere empty and create again to confirm it follows your viewport, not the anchor. |
| 9 | On the Board, drag a card so it overlaps a Collection box. | Still files into that Collection (v0.15.3). The box-avoidance in this release must not have broken deliberate filing. |
| 10 | On a **Custom Canvas**, create a card from its toolbar. | Unchanged — viewport-centred. Custom Canvases have no boxes, so only the card-avoidance applies. |
| 11 | Empty-canvas sanity check, if you have a fresh Vault or can make one. | First card lands at the top-left working area, as it always did. |
## v0.20.5 — A failed job says why (ADR-0030)

**Nothing in this phase has been rendered.** The TypeScript now compiles and lints clean from the main checkout (2026-08-01, full suite green), but nothing here has been clicked.
Steps 1–2 are therefore load-bearing: if the app doesn't start or Settings is blank,
stop and read the console rather than continuing down the list.

The easiest way to manufacture a failure is to delete/rename the embedding model
(Settings → AI models) so `embed_text` fails, or to rename an image's file inside
`{vault}\attachments\` so its `caption` job can't read it.

| # | Step | Expect |
|---|---|---|
| 1 | Launch the app. | It starts. The rail renders. No white screen — a TS error in `App.tsx` would take the whole app, not just the badge. |
| 2 | Open Settings → Job queue. | The existing counts table still renders, plus a new "Notify me when a job fails" card. No blank panel. |
| 3 | Provoke a failure (see above), then Sync and wait for the drain. | The job burns three attempts and lands in `failed`. |
| 4 | Look at the rail without opening anything. | An amber count badge on the **Settings** icon. This is the whole point of the phase — if it isn't there, nothing else matters. |
| 5 | With the window **visible**, provoke another failure. | A toast, and **no** Windows notification. Never both. |
| 6 | Close to tray (✕ with close-to-tray on), provoke another. | A Windows notification, and **no** toast waiting when you reopen the window. |
| 7 | Settings → Job queue → "Notify on job failure" **off**, provoke another. | No toast, no notification — but the badge still appears and the list still grows. Off means "stop interrupting", not "stop telling". |
| 8 | Read the "Failed jobs" card. | One row per failure: job type, the Object's name, the time, and llama-server's actual sentence — not `returned 500`. |
| 9 | Click the failing Object → Inspector. | An amber "Background work failed" block at the **top** of the panel, above Created/Modified, with the same reason. |
| 10 | Press "Retry failed jobs". | Count goes to 0, badge clears. Re-open the Job queue while it retries: the **reason is still shown** — it is cleared by success only. |
| 11 | Undo the sabotage (restore the model/file), Sync again. | Job succeeds, reason disappears, badge gone. |
| 12 | Re-sabotage, let it fail, quit the app fully, relaunch. | The job is retried once automatically on launch — Job queue shows it back at `pending`/`running` without you pressing anything, then failing again with its reason intact. |
| 13 | An Object with no failures. | No warning block in its Inspector, no layout shift. This is the case that will be true 99% of the time. |
## v0.20.6 — A Collection stamps its name as a Tag (ADR-0031)

Back up the Vault before step 1 — this release runs a migration that **writes tags to existing
Objects**. It is additive (no tag is deleted) but it is not reversible by un-installing.

| # | Action | Expected |
|---|---|---|
| 1 | Launch the new build against an existing Vault. Open Folders → **Tags** tab. | Every Collection that holds at least one Object now appears as a tag, lowercased, with a count matching that Collection's non-trashed members. An empty Collection contributes no tag. This is migration 0013's backfill; if the Tags tab looks unchanged, it did not run. |
| 2 | Pick an Object you had previously removed a tag from, where that tag's name matches its Collection. | It did **not** get the tag back. An opt-out outranks the backfill — that is the one case the migration deliberately skips. |
| 3 | Check the Timeline's top rows and their dates against before the upgrade. | **Unchanged.** The backfill bumps `synced_at`, never `modified_at`, so it must not re-date or reshuffle Timeline / Notes / Recent / Search. If the order moved, the wrong clock was written. |
| 4 | Drag a loose card on the Inbox into a Collection box. Open its Inspector. | The Collection's name is now one of its tags, lowercased. |
| 5 | With that card still selected, go to Search → **Tag** chip → pick that name. | The card is in the results. This is the whole point of the release: a filing decision is now reachable from a Tag filter. Repeat on Timeline — same chip, same result. |
| 6 | Drag the card **out** of the box, back onto open canvas. | The tag **stays**. The card is unfiled again (Sync manages it), but vocabulary is a separate axis and nothing silently deletes a tag on a drag. |
| 7 | Drag it into a *different* box. | It now carries **both** names. Expected — it was in both. |
| 8 | Remove one of those tags with the Inspector's tag ✕. Drag the card back into that same box. | The tag does **not** come back. Removing it recorded an opt-out, and a filing never lifts one (only typing the tag by hand does). This is the permanent escape hatch. |
| 9 | Right-click a row in Folders → "Move to…" → another folder. | Same stamp as a canvas drop — all four filing gestures behave identically. |
| 10 | Run a Search, then **File as Collection**. | Every filed result carries the new Collection's name as a tag. |
| 11 | Now the Sync half. Run **Sync** on the desktop so it files some loose Objects, then open **Insights**. | One card per Collection Sync filed into, headed "Tag from Collection", reading "Sync filed N items into X. Tag them x?" — with up to 3 named, then "and N more…". **One card per Collection, never one per Object.** |
| 12 | Click a listed item's name on the card. | The Inspector opens on that Object without leaving the feed. |
| 13 | Press **Add tag**. | Every Object listed on that card gains the tag; the card leaves the feed. Verify on two of them in the Inspector. |
| 14 | Run Sync again, then hit **Refresh** in Insights. | No card reappears for those Objects — they now carry the tag, so they are no longer candidates. |
| 15 | On a different card, press **Never for these**. Then run Sync and Refresh again. | The card does **not** come back, and no tag was written. Dismissing writes a per-Object opt-out rather than relying on the dedupe key. |
| 16 | After step 15, drag one of those same Objects into that Collection's box by hand. | Still no tag — the dismissal was a real opt-out and it outranks a later filing. Consistent with step 8. |
| 17 | **Pin** a loose Object (right-click → Pin), then run Sync and Refresh. | It never appears on a `collection_tag` card. Pinning means "never propose Tags for it" (CONTEXT.md), and this is exactly the kind of proposal it silences. |
| 18 | Check that Sync itself never wrote a Collection name as a tag without a card. | A tag appearing with no approval means the detector was bypassed — that is the centroid feedback loop ADR-0031 exists to prevent. (Note: Sync's *separate* tag-suggestion pass does still write tags unattended; those are AI-chosen words, not Collection names.) |
| 19 | Sync the phone. | The tags written in steps 1, 4 and 13 are present on mobile. If the backfilled ones are missing but the new ones are there, the migration's `synced_at` bump did not land. |
| 20 | Rename a Collection that holds Objects, then file a new Object into it. | **Known rough edge:** the new Object gets the *new* name; the existing members keep the *old* one. Members are now split across two tags with no warning. Merge them by hand from Folders → Tags. Recorded in KNOWN_ISSUES § v0.20.6. |

## v0.21 — Pairing is a device, not a secret (ADR-0032)

Desktop half. Everything below is **unverified** — the suite settles arithmetic and wording, not
any of this. Run it against a real phone with the v0.21 mobile build (an older build cannot pair
at all — see KNOWN_ISSUES § v0.21).

**Setup.** Settings → Phone sync, enabled. You should see three cards: Paired devices, Pairing
code, Local network fallback — plus Port at the bottom.

1. **The QR is not permanently on screen.** Open the pane. There is a *Show pairing code* button
   and no QR. Click it: a QR appears with a countdown. Wait it out — at 0 the QR disappears on its
   own rather than staying up as a code that would now error.
2. **A photographed code is worthless.** Show a code, photograph it with something other than the
   phone you're pairing, wait 2+ minutes, then scan the photo. The phone must say the code expired.
3. **Approval actually gates it.** Show a fresh code, scan it. The desktop raises a dialog naming
   the phone, its platform and its IP address. **Before touching anything**, confirm the phone says
   "Waiting for approval" and has not proceeded. Press *Don't pair* — the phone must say the desktop
   declined, immediately (not after a 90s timeout).
4. **Esc declines.** Scan again, and dismiss the dialog with Esc rather than a button. Same result:
   declined, not postponed.
5. **Approve works and lands in the list.** Scan again, press *Approve*. The phone reaches the
   Stream. The device appears under Paired devices with its name and platform; force a sync from
   the phone and confirm the last-seen line advances (allow up to a minute — it's throttled).
6. **Single-use.** Take the QR image from step 5 (screenshot it before approving, or re-photograph)
   and scan the *same* image again from any phone. Must be refused as already used.
7. **The cap refuses before it prompts.** Set Maximum devices to 1, Apply. Show a code and scan
   from a second phone (or the same one after revoking): the phone must be refused with a message
   naming the device list, and **no approval dialog may appear on the desktop**.
8. **Revoke is surgical.** With two devices paired (raise the cap to 2), revoke one. It stays in
   the list, struck through, marked revoked. The other device must keep syncing. The revoked one
   must land on its pairing screen with an explanation — check `docs/records/mobile_test.md` § v0.21 step 4.
9. **Lowering the cap revokes nothing.** With 2 devices live, set Maximum devices to 1. Both must
   keep syncing; only the *next* pairing is refused.
10. **Tray path (D8).** Enable close-to-tray, ✕ the window so only the tray icon remains. Scan a
    code. The window must come forward carrying the approval dialog. This is the one most likely to
    be broken and least likely to be noticed.
11. **The Wi-Fi fallback switch really moves the listener.** With the fallback ON, from a second
    machine on the same Wi-Fi: `curl http://<lan-ip>:7414/health` → expect `401 unauthorized`
    (found, refused). Turn the fallback OFF, then repeat the same curl → it must **fail to
    connect** (connection refused / timed out), not return 401. Meanwhile the phone must keep
    syncing over Tailscale.
12. **Refusal beats silent downgrade (D15).** With the fallback still off, stop Tailscale and
    toggle Phone sync off and on. Settings must show an error naming both remedies, and phone sync
    must stay off — it must not quietly bind `0.0.0.0` instead.
13. **Backup still works and carries no secret.** Run a backup to a removable drive. Open the
    snapshot's `config.json` — there must be no `apiToken` key at all (the field is gone, not
    blanked).


## The linter can see promises now (2026-08-06, no version — tooling + fixes)

Almost all of this batch is types and lint config, which the gate settles by itself.
**One user-visible change**, and one regression check for the riskiest edit:

1. **A drawing that fails to load now says so.** Open a Canvas Drawing normally first — it
   must open exactly as before. Then force a failure (rename or delete the Object's row out
   from under the screen, or open a drawing id that no longer exists) and confirm you get a
   "Couldn't open drawing" toast instead of a permanently blank editor. That blank state is
   what this fixed; it was silent.
2. **Drag-and-drop file import still works.** `use-file-drop.ts` was rewritten from an
   untyped payload to Tauri's narrowed `DragDropEvent`, so this is the one edit that could
   break a working feature. Drag two or three files from Explorer onto the Board: they must
   import, and land **where you dropped them**, not at the origin — the drop position is read
   through the part that changed.
3. **Paste-to-Inbox still works from every screen.** The global `paste` listener was
   rewrapped. `Ctrl+V` an image on the Board and again on the Notes screen; both must land
   in the Inbox with the usual toast.
4. **Canvas interaction is unchanged.** `CanvasSurfaceProps`' callbacks changed type
   (bivariant → contravariant). It compiled clean, so this is a formality: drag a card, drag
   a box, double-click a card to open it, right-click for the context menu. Both the Board
   and a Custom Canvas.

## Search shows its results again (2026-08-10, no version)

Reported live: typing a query in the Ctrl+K popup and pressing Enter left the Search screen
on "Searching…" indefinitely. The backend was never at fault — this is a frontend fix plus a
real gap in what keyword search could see, so both halves need clicking through.

1. **The reported bug.** `Ctrl+K`, type `hackerhut`, press **Enter**. The Search screen must
   render result cards within a second or two. Before this fix it sat on "Searching…" forever
   with the Search button disabled. Do this as the *first* search after launching the app —
   the failure was specific to the search that runs automatically when the screen mounts.
2. **The old workaround must still work.** On that same screen, click into the search box and
   press Enter again. It worked before (a user event, not a mount effect) and must still.
3. **A failed search now says so.** Hard to force deliberately; if you ever see a search
   return nothing, confirm you get either result cards or a red "Search failed: …" toast —
   never a silent "No results yet". Note that a **missing embedding model is not an error**:
   that degrades to keyword-only and shows the yellow "Semantic ranking unavailable" line.
4. **A tag is findable by name.** This never worked. Pick a tag whose name appears **nowhere**
   in the tagged Object's title or body (make one: tag a note `zzz-probe`), then search
   `zzz-probe` on the Search screen. The note must come back. Then check the same query in the
   Ctrl+K popup dropdown — it must appear there too; the two must not disagree.
5. **Prefix matching on tags.** Search `hacker`. Objects tagged `hackerhut`,
   `hackerhut-logo` and `hackerhut-event` should all appear, with the plain `hackerhut` ones
   ranked ahead of the hyphenated variants.
6. **Ordinary search did not regress.** Search a word you know is in a note's body and confirm
   the ranking still looks sane — tags are a *third* input to the ranking now, so a query that
   matches no tag at all must behave exactly as it did. Run the same query twice: the order
   must be identical both times.
7. **Search history still records.** After the searches above, click into the empty search box
   — the recent-queries dropdown must list them. It is written inside the callback that this
   bug was dropping, so an empty dropdown means the fix did not take.

## v0.24.3 — semantic search stops returning the whole vault (2026-08-14, desktop)

The vector half of search had no relevance predicate at all, so every embedded Object
entered the ranking for every query — the right answer was always first, with the rest of
the Vault stapled underneath it. The fix is a distance ceiling
(`VECTOR_MAX_DISTANCE = 0.55`, swept on the real Vault). What matters here is that the
ceiling **cuts noise without costing you a real hit**, so most of this is judging results,
not checking a control.

1. **The reported bug is gone.** Search something specific — a phrase from one note.
   The result list must be *short*. Before this it returned every embedded Object in the
   Vault whatever you typed; the tell was a results count equal to your Object count.
2. **A description beats a category word.** Search `application`, then search a sentence
   describing what you actually want (`mobile app tags and folders`). The second must give
   a visibly better list. This is expected, not a bug: a one-word category query lands near
   the corpus centroid and every document is equidistant from it.
3. **An exact match always survives.** Pick a distinctive literal word from a note's body
   and search it. It must come back **even if** semantic ranking contributes nothing —
   keyword and tag matching are deliberately not gated by the ceiling. If a literal match
   ever disappears, the ceiling has been wired somewhere it must not be.
4. **A tag-only match still works** (v0.22's tag list feeds the same fuse). Search a tag
   name that appears nowhere in the Object's text.
5. **Nothing relevant went missing.** This is the one that needs your judgement. Run three
   or four queries you know the right answers to, and check the *bottom* of each list — the
   failure mode of a too-tight threshold is a good result quietly absent, not an error.
   If you suspect it, re-run with the dev build and `TESSERACT_SEARCH_MAX_DISTANCE` raised
   (dev-only, `#[cfg(debug_assertions)]`), and **read the titles beside the distances** —
   the first sweep set 0.47 by reading bare numbers and threw away the relevant band.
6. **Re-sweeping is a real task, not a knob.** If the Vault's character changes a lot
   (many more Objects, or a different kind of content), the 0.55 was measured on a
   36-Object Vault and should be re-measured. Record what you saw in `ROADMAP.md` § v0.24.3.

---

## Alt rebind + Search restyle (2026-08-14/15, desktop, release 0.8.3)

Two unrelated changes that shipped together. The keymap default moved off `Ctrl` for
navigation, and the Search screen was restyled with a proper combobox.

### The Alt rebind

1. **`Alt+1` … `Alt+6`** from the Board — Inbox / Notes / Folders / Timeline / Insights /
   Trash in turn. Each must land, and the left rail's active highlight must follow exactly
   as it does on a click.
2. **`Ctrl+,`** still opens Settings and **`Ctrl+K`** still opens the search popup —
   neither moved.
3. **An existing rebind is untouched.** Bindings are stored overrides-only, so if you had
   pinned `Ctrl+1` yourself it must still work and the new default must not have replaced
   it. Settings → Keyboard shows what is actually in force.
4. **Reset restores the new defaults.** Settings → Keyboard → reset a nav row, confirm it
   comes back as `Alt+N`, not `Ctrl+N`.
5. **`Ctrl+Q` is now bindable.** In Settings → Keyboard, try assigning `Ctrl+Q` to
   something — it must be accepted rather than rejected as reserved. `Ctrl+W`, `Alt+F4`
   and the editing combos must still be refused.
6. **Alt does not fight the app.** With the cursor inside the note editor, press `Alt+2` —
   it must navigate (nav actions are `allowInEditable`), and it must not open a browser
   menu or drop a character into the note.

### The Search restyle

7. **Recent searches, by mouse.** Click into the empty search box — the dropdown appears
   anchored **to the input** (not at the pointer), with a "Recent searches" caption.
   Clicking a row runs it.
8. **Recent searches, by keyboard — this is the part nothing else covers.** Focus the box,
   press **↓** to walk the list (the highlighted row must move), **Enter** to run the
   highlighted one, and **Escape** to close without running. Check the highlight tracks
   properly when you pass the end of the list.
9. **Clear the query.** The ✕ inside the field clears it and returns you to the idle
   "Search the Vault" empty state.
10. **The two empty states differ.** A query with no matches says *No matches for "…"*;
    having never searched says *Search the Vault*. With filters applied, the no-match state
    must also offer **Clear filters**, and that button must actually re-run the search.
11. **The result summary reads correctly.** Under the box: the count, the query, and — when
    they apply — "top N staged" and "capped at N". It is an `aria-live` region, so it
    should update as results arrive rather than sitting stale.
12. **Board / List toggle** switches layout and keeps the same results.
13. **File as Collection** is disabled with nothing selected, and its badge shows the count
    you have included.
14. **The degraded-mode banner.** Only visible with **no text-embedding model installed**,
    which is why daily use never shows it. Settings → Models has a Delete per model, so the
    honest way to force it is to delete the text-embedding model and search — a warn-toned
    line must say results are keyword-only, and the search must still return keyword hits
    rather than erroring. **You then have to re-download it**, so do this last, or check it
    on a fresh Vault before the first download instead.
15. **Right-click still behaves.** The dropdown no longer borrows `.ctx-menu`; confirm a
    right-click on a result card still opens the card menu, and that it opens **upward**
    when the card is near the bottom of the window.

---

## v0.24.7 — A card's height stops being a guess (2026-08-15, desktop)

The report was a screenshot: an image card at the bottom of the HACKERHUT box hanging
past the box's bottom edge. Boxes were sized from a per-type height budget that had been
set by eye and rounded *toward* the cards; those budgets are now upper bounds read off
the CSS. Six numbers changed and no rules did.

**Read this before starting: a box only re-lays out when its membership changes, when a
card is pinned or unpinned, when one is restored from Trash, or when Sync runs.** None
of that happens on launch. So opening the app and looking at HACKERHUT proves nothing —
every existing box still holds the old engine's stored height until something touches
it. Steps 1 and 2 exist to make that touch happen.

1. **Open the Inbox and find the box from the report** (HACKERHUT, or any box holding a
   portrait or square image card). Note that it still looks exactly as it did — that is
   correct, not a failed fix.
2. **Make it re-lay out.** Either drag one card out of the box and back in, or run Sync
   from the toolbar. Either is enough.
3. **The image card is now fully inside the box.** This is the whole test. Its bottom
   edge, including the grey `image` type row under the picture, must sit clear of the
   box's bottom border with a visible margin — not flush, and certainly not past it.
4. **A tall image is the case that failed.** If every image in the box is wide and short
   the bug never showed. Drop a portrait photo (taller than it is wide) into the box, let
   it flow to the last row, and check the bottom edge again — the image itself renders at
   its 260px cap in that case, which is exactly the shortfall.
5. **A bookmark card with a thumbnail *and* a comment fits too.** Same check, different
   budget (it was 220 against ~285). Paste a link with a remark into a box, wait for the
   preview to fetch, and confirm the card's bottom clears the box.
6. **A Custom Canvas card fits.** It carries two footers — its own `n items` line *and*
   the generic type row — which is what the old 200 budget missed. File one into a box.
7. **Nothing got dramatically taller.** The corrections went both ways: a box of notes
   should be slightly taller than before, and a box of PDFs / tasks / contacts / voice
   memos should be noticeably *shorter*, since those cards draw a title and nothing else.
   If a box of tasks now looks mostly empty, that is a regression in the other direction
   — say so.
8. **An empty box is a little taller.** The floor is now "room for one note" at the
   corrected note height, so a box you make and never fill sits at 288×225 rather than
   288×208. Confirm it still reads as a comfortable drop target.
9. **Nothing moved that shouldn't have.** A box keeps its top-left corner (D10) and a
   pinned card keeps its exact spot. Pin a card inside a box, re-lay the box out via
   step 2, and confirm both.

---

## v0.24.9 — A box you arrange yourself (2026-08-17, desktop)

Three things: existing boxes finally pick up v0.24.7's card heights, a box gets a
right-click menu, and moving a box takes its cards with it.

**Step 1 is the one that settles v0.24.7 as well.** That fix shipped in 0.9.3 and
changed nothing on screen, because nothing re-lays out a box on launch. It does now —
once, on the first launch after this build.

1. **Launch the new build and look at HackerHut.** With no action from you, the box
   should now be visibly taller and the F\*CK NETWORKING image card should sit fully
   inside it, clear of the bottom border. If it looks exactly as it did before, the
   one-time pass did not run — check the console for
   `re-laid out N collection box(es) after the upgrade`.
2. **It happens once.** Quit and relaunch; nothing should move a second time, and the
   log line should not reappear.
3. **Right-click a box.** You should get a menu — Rename, Tidy up now, Lock
   arrangement — where you previously got the Rename dialog straight away. Confirm
   **Rename** still works from its new position.
4. **Right-click near the bottom edge of the window.** The menu must flip upward rather
   than running off-screen.
5. **Tidy up now** on a box you have not touched: a toast, and nothing moves (it was
   already tidy). Now drag a card to a silly position inside a box, then Tidy up — it
   returns to its grid slot.
6. **Lock a box.** A small lock glyph appears next to its name. Now:
   - **Drag a card around inside it.** It stays where you drop it. (Unlocked, it would
     snap back on the next layout pass.)
   - **Drag a new card in from outside.** It files, it stays where it landed, and the
     box grows if the card sticks out — but nothing else rearranges.
   - **Run Sync.** The locked box must be untouched.
   - **Tidy up now** on the locked box: it *does* tidy, and the toast says "still
     locked". That is deliberate — it is the way back from an arrangement you froze
     and stopped liking.
7. **Unlock it.** The glyph goes, and the next filing re-flows it normally.
8. **Drag a box across the canvas.** Every card inside moves with it, keeping its
   relative spot. This is the one to watch closely — before this build the frame slid
   off its own cards.
9. **Drag a box that has a pinned card in it.** The pinned card moves too. It claims a
   spot *inside the box*, so it must not be left behind.
10. **Resize a box** (if you have a resize handle — box resize is still unbuilt, so this
    may not be reachable). Nothing inside should move.
11. **Undo a box move** (Ctrl+Z). The box returns, and so do its cards.

## v0.24.11 — The security pass (2026-08-22, desktop)

Three fixes and a dependency bump. Nothing here is visible on the canvas — what you are
checking is that **a feature you use every day still works**, and that two things that
should now be refused actually are.

**Read this first: your own Vault is not affected by the headline change.** The LAN
fallback default flipped from on to off, but that default only applies to a `config.json`
that has never chosen. Yours has `"allowLanFallback": true` written in it, so Settings →
Phone sync should look exactly as it did. If it doesn't, that is a bug, not the change.

### The link preview still works (this is the regression to watch for)

1. **Paste a bookmark that redirects.** Any of these will do — each one bounces at least
   once before landing:
   - a `youtu.be/...` short link
   - a bare domain with no `www.` and no `https://` (`nytimes.com`, `bbc.co.uk`)
   - anything you have lying around that you know goes `http` → `https`

   The card must get a **title and a thumbnail**, exactly as before. If it stays a raw
   URL, the manual redirect loop is broken and that is the one real regression risk in
   this phase.
2. **Paste an ordinary bookmark** (a YouTube video, an article) and confirm nothing about
   preview behaviour changed.
3. **Right-click a bookmark card → Fetch preview.** Still works, still updates the card.

### The preview refuses your own machine

4. **Start `bun run dev`** so something is listening on `localhost:1420`.
5. **Paste `http://127.0.0.1:1420/` as a bookmark.** The card must stay a **raw URL** — no
   title, no thumbnail.
6. **Open Settings → Job queue.** The `fetch_link_preview` job should be **failed**, and
   its reason should name the address and say it is *on your own machine or network*. A
   generic "connection refused" or a blank reason means the guard is not what refused it.
7. **Settings → the link-preview card → turn on the nested "Also preview pages on your own
   machine or network" switch.** Confirm the switch is **disabled** while the main "Fetch
   link previews automatically" switch is off, and enabled when it is on.
8. **With it on, right-click that same card → Fetch preview.** It should now **succeed**
   (a Vite dev server has a `<title>`). Turn the switch back off afterwards — that round
   trip is the only thing proving the opt-out is actually wired to the fetcher.

### Pairing still works

9. **Settings → Phone sync → Show pairing code, and pair the phone normally.** One
   ordinary pairing is the whole test: the throttle allows 20 requests a minute per
   address and a phone sends one, so if pairing works at all, the limiter is not in the
   way. If it fails with **"Too many pairing attempts from this address"**, the budget is
   wrong and that is a hard bug.
10. **Run a sync afterwards.** The limiter is deliberately not on the authenticated
    routes; a sync run is many requests per second and must be unaffected.

### The drawing feature still opens

11. **Open a drawing.** mermaid and dompurify were both version-bumped and they ship
    inside Excalidraw, so this is where a bad dependency override would surface — as a
    blank canvas or a console error, not as a compile failure.
12. **Draw something, close it, reopen it.** Confirm it persisted.

### First run (optional — needs a throwaway folder)

13. **Point a new Vault at an empty folder.** The first screen should now carry a
    paragraph about Phone sync being off and the Wi-Fi fallback being unencrypted.
14. **In that throwaway Vault, turn Phone sync on with Tailscale not running.** It should
    **refuse to start** with a message naming both ways out (start Tailscale, or turn the
    local-network fallback on). That refusal is the intended new behaviour, not a fault.
15. Delete the throwaway folder afterwards.

### What this section cannot tell you

Nothing here exercises the DNS half of the preview guard — a hostname that resolves to a
private address (`127.0.0.1.nip.io`) is refused by code that no test and no step above
reaches, because it needs a live lookup. If you want to settle it, paste
`http://127.0.0.1.nip.io/` as a bookmark and confirm the Job queue reason says it
*resolves to* a private address rather than simply failing to connect.

## v0.24.12 — One mark, one generator (2026-08-25, desktop)

Everything in this phase is judged by eye, and almost none of it is reachable from
inside the app — the icon that matters is the one Windows draws in a taskbar, a Start
tile and an uninstall entry. Nothing in the suite can see any of it: the Rust tests
pin that both tray polarities exist, decode, and are different files, and the
typecheck pins that the generator's interpolations are real values. That is all.

**This needs a real installed build, not `bun run dev`.** A dev build shows the
WebView favicon and the tray, and nothing else on this list.

### The tray, which is entirely new

1. **Look at the notification area.** It must be the mark as a flat cream wireframe
   on nothing — outer hexagon and middle cube only, no plate. If it is the rounded
   black plate, `current_icon()` fell through to `default_window_icon()` and the
   embedded PNG failed to decode; the message is on stderr.
2. **Confirm it is legible, not a blob.** 16px is the hard constraint and the tier
   thresholds in `brand/geometry.ts` are a judgement made off a contact sheet, never
   off a taskbar. If it reads as a filled hexagon, `MIN_PX` is too generous — say so.
3. **Switch Windows to light mode** (Settings → Personalisation → Colours →
   *Windows mode*, not *App mode*). The glyph must flip to dark brown **without a
   restart**. This is the `RegNotifyChangeKeyValue` thread; if it only changes after
   a relaunch, the watcher died and the initial read is doing all the work.
4. **Set Colours → Custom, with Windows mode dark and App mode light** (or the
   reverse). The glyph must follow *Windows* mode. Following App mode means someone
   changed `SystemUsesLightTheme` to `AppsUseLightTheme` and the mixed-mode case is
   broken again.
5. **Tray menu still works** — Open, Run Sync, Quit — and left-click still restores
   the window. The icon changed; nothing about the menu did.

### The app icon

6. **Taskbar, Alt-Tab and the Start tile** show a rounded near-black plate with a
   warm metallic wireframe mark. **No green anywhere.** If you see the sage green,
   an old cached icon is being served — clear the icon cache or reinstall.
7. **Look at the taskbar icon closely.** It is rendered from a 32px source, so it
   has no fine web and no inner cube by design. Compare with the Start tile (larger,
   so it has both). They should read as the same mark at different distances, not as
   two logos. **If they don't, that is the finding this phase most needs.**
8. **The uninstall entry in Apps & Features**, and the installer's own window, carry
   the same icon.

### The WebView

9. **The window/tab favicon is the mark**, not Vite's default lightning bolt. This
   had been a 404 since the project was scaffolded, so anything at all here is new.

### What this section cannot tell you

Nothing here settles macOS (`icon.icns` is generated but that target does not exist),
and nothing here settles the Windows Store tiles (`Square*Logo.png`), which are built
but never installed from. Both are generated on the same path as the icons above, so
a fault in them would be a fault in all of them.

## v0.24.13 — the titlebar is not a launcher (2026-08-25, desktop)

One change, on the surface that prompted it. Needs an installed build.

1. **Look at the app's own titlebar while the window is active.** The icon must be the
   bare mark — no black rounded plate. That plate is what this phase removes.
2. **Switch the app between light and dark** (Settings → Appearance). The titlebar
   ground changes; the mark must stay legible in both. It is one fixed asset, so if it
   works in one theme and vanishes in the other, `MARK_GRADIENT_BARE`'s range is wrong
   and that is the finding.
3. **Look at the taskbar button while the app is running.** It takes the same plateless
   icon. This is the deliberate trade — one image serves the titlebar and the taskbar
   button, and those follow *different* theme settings.
4. **Confirm the plate is still there where it should be:** the Start tile, the icon in
   Explorer / the Downloads folder, the installer, and the Apps & Features entry. Those
   come from `icon.ico` and must be unchanged. If any of them lost its plate, the split
   was applied too widely.
5. **Alt-Tab** shows the plateless mark. Same asset as the titlebar.

## v0.27 — the Inbox says whether the phone is synced (2026-09-14, desktop + mobile)

**This one cannot be checked on the desktop alone.** Every step below is two devices
talking to each other, and the phone has to be running a v0.27 build too — an older
APK reports nothing, which is a valid state (step 7) but not a test of the feature.

Have the desktop on the Inbox, and the phone in your hand.

### 1. It exists, and it is not the Sync button

1. **Look at the bottom-right of the Inbox.** A pill: a phone glyph, your device's
   name, and a state. It must not be mistaken for the Sync button top-centre — that
   one is spinning arrows and runs the *local* clustering pass. Different corner,
   different glyph, different surface. If the pill has a spinner, that is the finding.
2. **Pan and zoom the canvas.** The pill stays exactly where it is. It is in the
   `chrome` slot, outside the transform; if it slides or scales, it is in `overlay`.
3. **Open the Inspector** (double-click a card, then the Inspector). The pill slides
   left with the shrinking canvas rather than disappearing under the panel.
4. **Open a Custom Canvas.** There must be **no pill** — it is Inbox-only, the same
   rule the Collection boxes and the Sync button follow.

### 2. It goes green on its own

5. **Capture something on the phone** (a note in the Capture Stream) and put the phone
   down, app still open. The pill goes green within a few seconds and reads
   `<phone> · synced just now`. **It must not need a click, a navigation or a window
   refocus.** This is the `device-report` event; if it takes 30s, the event is not
   arriving and the poll is doing the work alone.
6. **Watch for the blue.** During the run the glyph turns blue and pulses. It is brief
   — a second or two on a small Vault — so look at the pill as you hit send.

### 3. It says "unknown", not "broken"

7. **First launch after the upgrade, before the phone has synced once.** The pill reads
   `<phone> · never synced` in grey. It must **not** be red and must not claim a
   failure — the phone has told the desktop nothing, which is not the same as telling
   it something is wrong. This is the state every already-paired phone starts in.
8. **Switch Phone sync off** (Settings → Phone sync). The pill reads `Phone sync off`
   in grey. Switch it back on.
9. **Revoke every device.** The pill reads `No phone paired`, and the popover offers
   the route to the pairing code. Re-pair afterwards.

### 4. Sync now, and the refusal that proves it is honest

10. **With the phone's app open**, click the pill, then **Sync now** on that device's
    row. A toast says it was asked, and the phone syncs — confirm on the phone (its own
    dot goes blue) rather than on the desktop.
11. **Close the phone's app entirely** (swipe it away, do not just lock the screen).
    Within a few seconds the pill's popover stops saying `connected` and **Sync now is
    disabled**, with "Open the app on the phone to reach it" beside it. This is the
    whole honesty of the feature: the desktop cannot wake a sleeping phone, so it must
    not offer a button that pretends otherwise. **A Sync now that is still enabled here
    is the most important bug this phase can have** — it means a connection leaked.
12. **Lock the phone's screen with the app in the foreground.** Same result as step 11;
    Android suspends the JS thread either way.

### 5. The error path — the step that actually needs setting up

13. **Put the phone on a network with no route to the desktop.** Mobile data with
    Tailscale off is the easiest version; turning the desktop's Phone sync off does
    *not* reproduce this (that is step 8). Capture something so the phone tries to sync.
14. **The pill turns red** and reads `<phone> · sync failed`. Open it: the popover shows
    the phone's **own error string, verbatim and selectable**. It must be the real
    message, not "sync failed" repeated. If it is truncated mid-word at exactly 500
    characters that is correct and deliberate.
15. **Put the phone back on the network.** It recovers on its own within a minute — do
    not press anything. The pill goes green.

### 6. Waiting, and going quiet

16. **With the desktop unreachable, capture two or three things on the phone.** Bring
    it back. Before the queue drains the pill is amber and reads `<phone> · N waiting`,
    counting Objects and attachments together.
17. **Leave the phone off for an hour or more**, then look at the desktop. The pill is
    amber and reads `synced Xh ago`. Green after an hour of silence would be the bug —
    a stale all-clear is a claim the desktop is no longer entitled to make.

### 7. The two surfaces must agree

18. **Open Settings → Phone sync** and compare. Each device row shows the same coloured
    glyph and the **same words** the pill used, plus `· connected` when it is. If the
    row says "last seen 14 min ago" anywhere, the old vocabulary survived the change.
19. **A revoked device's row** still shows `revoked <date>` in grey with a strikethrough
    name, unchanged from before.
20. **Click "Open phone sync settings"** in the pill's popover. It must land on the
    **Phone sync** pane, not on Appearance.

### What this section cannot tell you

Nothing here settles two phones at once — the pill takes the loudest state and names
the phone responsible, and that is covered only by unit tests. Nothing settles iOS.
And nothing settles what happens when the desktop restarts while a phone is parked: the
phone should reconnect within its backoff (~15s), but that path has no test.

## v0.26 — a voice memo is called "Voice memo" (2026-09-15, desktop)

The desktop's share of v0.26 is one line of `titleFor`. Everything else in the phase is
on the phone; `docs/records/mobile_test.md` § v0.26 is the real checklist and this is the other half
of its step 4.

1. **Find an untranscribed voice memo on the Canvas or in the Inbox** — one that
   synced from the phone but never got a transcript. The card reads **`Voice memo`**.
   Before this it read a long hex string ending in `.m4a`: the attachment's own id,
   which is not a name anyone typed and which nothing on the desktop would ever have
   replaced.
2. **Open it.** The detail view says `Voice memo` too. The card and the detail view were
   disagreeing about the same row, and that is what this fixes — the detail view was
   already right.
3. **A memo that *does* have a transcript is unchanged**: it shows its AI title, and a
   memo you renamed yourself still shows your name for it. If either regressed, the
   fallback was put in the wrong place in the chain.
4. **Nothing else changed.** A photo, a PDF and a bookmark still title themselves
   exactly as they did — only the `voice_memo` arm is new.

### What this section cannot tell you

Whether any memo ever gets transcribed. The desktop has no whisper binary and no audio
slot at all — transcription runs on the phone, which is the entire subject of
`docs/records/mobile_test.md` § v0.26. What you can check here is that an untranscribed memo stops
looking like corrupt data while it waits.

## v0.28 — The desktop transcribes what the phone cannot (2026-09-17)

Built, gates green. **The decoder has now been run against real Vault audio** (below);
everything downstream of it is still unrun — the slot has never been downloaded and
`whisper-server` has never been spawned by the app. The checklists below stand.
*2026-09-24: this paragraph predates the run it describes as missing. § "Settled 2026-09-21:
the app did it, end to end" below records the app spawning `whisper-server` itself and
transcribing the real four memos. The slot was copied in with the Vault's `ai/` folder, so the
in-app download is still unwatched.*

### Settled 2026-09-21: the decoder, against the actual memos

Not a checklist — a measurement that was taken, with its numbers, because it closes the
risk this phase called its most severe. Run via a temporary env-gated probe against
`D:\Tesseract Vault\attachments`, reverted afterwards; no personal path or audio entered
the repo.

**Every m4a in the Vault is 16 kHz mono AAC-LC at 64 kbps** — thirteen files, six
measured in detail. That is a more useful fact than it looks: the phone already records
at whisper's own rate, so `resample_linear` **never fires in production**, and the
downmix never fires either. The decode path that actually runs on a real memo is
demux → AAC decode → pass through.

| Memo | Input | Decoded | `ffprobe` | Peak | Decode time |
|---|---|---|---|---|---|
| 8 Sept (the 28:30) | 13.8 MB | 1710.400 s, 27,366,400 samples | 1710.400000 | 0.93 | 3.6 s |
| 14 Sept a | 208 KB | 25.600 s | 25.600000 | 0.50 | 58 ms |
| 14 Sept b | 197 KB | 24.192 s | 24.192000 | 0.63 | 52 ms |
| 14 Sept c | 87 KB | 10.752 s | 10.752000 | 0.67 | 23 ms |
| 10 Aug | 1.2 MB | 148.288 s | 148.288000 | 0.66 | 316 ms |
| 28 Jul | 133 KB | 16.256 s | — | 0.77 | 37 ms |

Three things this settles:

- **The decode is correct, not merely plausible.** Decoding one memo with ffmpeg as a
  reference and comparing sample-for-sample: **100% of 409,600 samples within ±1 LSB**,
  max difference 1, SNR 65.3 dB, identical sample count with no offset. The residue is
  float→int rounding. This is the check that distinguishes a working decoder from one
  returning confident garbage, and it is the reason the "silently wrong decode" risk is
  struck from the plan.
- **The WAV we would POST is well-formed.** The 28:30 memo framed by
  `to_wav_16bit_mono` reads back under `ffprobe` as `pcm_s16le / 16000 Hz / mono /
  16-bit / 1710.400000 s`, 54,732,844 bytes. The hand-rolled 44-byte header is right.
- **The 28:30 memo decodes whole**, in 3.6 s, holding ~109 MB of `f32` plus ~55 MB of
  `i16`. Nothing truncates it.

What it does **not** settle, and what the checklists below are still for: whether
`whisper-server` starts, whether it transcribes any of this, and whether the transcript
reaches the phone. A decoder that works is a precondition, not the feature.

### Settled 2026-09-21: `whisper-server` runs, and it transcribed the 28:30 memo

Run **outside the app**, in a scratch directory, with the binary the picker resolves to,
the model the registry declares, the flags `ai::transcribe` passes and the multipart form
it builds. So it settles the *configuration* and not the plumbing — nothing below replaces
the in-app checklists, and the app has still never spawned this process itself.

- **The runtime resolves to `b5130` / `whisper-cublas-12.4.0-bin-x64.zip`**, as designed on
  an NVIDIA machine. It is **674 MB**, not the ~8 MB this document used to claim — see the
  corrected line below.
- **`ReadyProbe` is right, and the old `/health` probe would have failed.** The server was
  ready in **1.1 s** on `GET /`. There is no health route; polling one would have run the
  full 180 s timeout against a server that was already correct.
- **whisper-server parsed our hand-rolled WAV exactly**: it logged
  `processing 'big.wav' (27366400 samples, 1710.4 sec)` — the same sample count and
  duration our decoder produced. The 44-byte header is right by whisper's own reckoning.
- **Our flags took effect**: `lang = en, task = transcribe, timestamps = 0`.
- **CUDA engaged**: `using CUDA0 backend`, 573.45 MB on the GPU.
- **The reply is `{"text": …}`** — the first shape `parse_transcript` tries.
- **The 28:30 memo transcribed in 12.3 s**, about 140× realtime, 10,514 characters.

**The run also found a defect in our own configuration, which is now fixed.** The first
attempt used the flags as originally written and produced a classic Whisper repetition
loop: it ended `"I am telling you. I am telling you. … Thank you."`, losing roughly the
last forty seconds of speech and inventing a sign-off that is not in the recording.
Transcribing the last two minutes *in isolation* returned real, different words, which is
what proved the content was being destroyed rather than the speaker being repetitive.
Adding `-mc 0` — do not carry decoded text into the next window's prompt — fixed it:

| | default (`-mc -1`) | `-mc 0` |
|---|---|---|
| characters | 8,124 | **10,514** |
| words | 1,537 | **2,044** |
| duplicate 5-grams | **9.6%** | **1.0%** |
| inference | 30.3 s | **12.3 s** |

Temperature fallback was active in both runs (`--no-fallback` defaults false), so it is not
the mitigation; carrying no prior context is. `v0_28_the_spawn_flags_are_the_ones_that_were_measured`
pins it.

**Still unsettled after this run**, and the checklists below are still the way to settle
them: that the *app* spawns the server and drains a `transcribe` job; that the transcript
reaches `content` and survives to the phone; that enrichment follows; and that the failure
paths report the right missing half. **And transcript quality is mediocre on this
recording regardless** — heavily accented, noisy lecture audio yields plenty of plain
mis-hearings that no flag fixes.

### Settled 2026-09-21: the app did it, end to end, on the real four memos

Run in a **dev build against a copy of the live Vault** — `D:\tesseract-v028-test\vault`,
a SQLite online-backup snapshot of the real database (taken read-only while Tesseract was
running, so the real Vault was never touched) plus a copy of `attachments/` and `ai/`. The
test build used a separate bundle identifier, so it had its own config directory and could
not disturb the real one, and `serverEnabled` was false so it could not bind port 7414 or
be reached by the phone.

Nothing below was driven by a click. The vault-open path enqueues the backlog and
`lib.rs`'s 20-second background loop drains it, so this is the app's own scheduling.

- **Migration 0018 ran on a real database** — 10.2 MB, 57 objects, **519 existing
  `sync_jobs` rows**, `user_version` 17 → 18. The table rebuild carried the real history;
  no job lost its `last_error`. This is the first time that migration has run on anything
  but a `TestVault`.
- **The eligibility predicate found exactly the right four.** `transcribe=4` enqueued
  against 13 voice memos — the 9 the phone had already transcribed were correctly left
  alone, and no non-audio object was queued.
- **All four transcribed: `done=4, failed=0, attempts=0`.** Voice memos carrying content
  went 9 → 13. **This is exit criterion 7**, and exit criterion 3 with it.
- **The 28:30 memo produced 10,514 characters — the same count as the standalone run**,
  which is what confirms `-mc 0` is live on the app's path and not just in a hand-run.
- **Criterion 5, the half v0.28 owns: enrichment fired because content now exists.**
  Immediately after the transcriptions landed, `title_summary` and `embed_text` each had
  **exactly 4 pending** jobs — the four memos that had just gained content. `has_content`
  was *satisfied*, never loosened. **The titles themselves did not generate**, and that is
  not a v0.28 fault: all four `title_summary` jobs failed with *"the generative model
  failed: llama-server.exe (generative) exited before becoming ready (exit code:
  0xc0000005)"*, i.e. the v0.12 generative slot crashing — the real Tesseract was running
  throughout with its own `llama-server` and ~2 GB of VRAM in use on an 8 GB card, and
  Qwen3-8B is 4.68 GB. Re-run with the real app closed to settle that half.
- **Criterion 6: both halves, and they name the right one.** With `whisper-server.exe`
  renamed away: *"the transcription runtime is not installed — download it in Settings →
  AI models"*. With the binary restored and the model moved out instead: *"the
  transcription model is not downloaded — get it in Settings → AI models"*. Two
  independent downloads, two distinct reasons, neither sending the user to the wrong half.
  The job reached `attempts=3` and `failed`, and `last_error` persisted.
- **ADR-0030 demonstrated by accident.** The generative crash above was recorded with its
  binary, its exit code and its port — an actionable reason for a failure nobody planned
  for, which is exactly what that ADR asks of every job.

**A pre-existing bug surfaced by this run, and it is not v0.28's** — recorded in
`KNOWN_ISSUES.md` § v0.28: `retry_failed_on_launch` aborts wholesale on a UNIQUE
collision, so *no* failed job is retried at launch even though Settings promises it.

### Setup — the slot is two downloads, not one

- [x] **Settings → AI models shows a fifth slot, "Transcription".** It did not exist before.
      *2026-09-29 (test desktop).*
- [x] **A "Transcription runtime" card offers "Download runtime"** when `whisper-server` is
      absent. It is deliberately *not* styled as a red alert like the llama-server row — that
      binary missing kills every slot; this one missing disables one optional feature.
      *(v0.30.4: now a "Transcription engine" row with **Download**, same styling rule.)*
      *2026-09-29 (test desktop): with both `whisper-server.exe` copies hidden, a plain "Transcription engine" row with Download; the missing llama engine is the red banner.*
- [ ] **Download the runtime. It is not small on this machine — it is ~674 MB.** Corrected
      2026-09-21 by measuring the asset the picker actually resolves to. The ~8 MB figure
      this line used to give is `whisper-bin-x64.zip`, the **CPU** build; the cuBLAS build
      bundles the CUDA runtime DLLs and is `b5130`'s 674,539,285 bytes. So an NVIDIA machine
      downloads ~1.25 GB to enable this feature, not ~580 MB. On this machine (RTX 4060) it should
      fetch the **cuBLAS 12.4** build; without an NVIDIA GPU it falls back to the CPU build.
      *2026-09-29 (test desktop): started (a progress bar, ~37% after 20 s) and stopped; which build it picks isn't shown.*
- [ ] **Download the model** (574 MB, `ggml-large-v3-turbo-q5_0.bin`) — the same file the phone
      already downloads, deliberately, so a memo reads the same whichever machine got to it.
- [x] **"Download all defaults" fetches both**, runtime first, then the model.
      *(v0.30.4: the button is "Download recommended".)*
      *2026-09-29 (test desktop): "Download recommended" fetched the engine, then the model. Its label said 574 MB (the model only), and Stop cancelled only the engine (KNOWN_ISSUES).*
- [x] **Abort works on both**, and leaves no partial file that makes the slot look installed.
      *2026-09-29 (test desktop): Stop on the engine and on a model (Moondream2 at 8%) left no `.part` or staging files and the rows read Download again.*

### The thing this phase exists for

- [ ] **The four stranded memos gain transcripts** — 8 Sept (28:30) and three from 14 Sept.
      They have audio on the desktop, no transcript, and no phone can still transcribe them
      because the 16 kHz WAV is long gone. **This is exit criterion 7 and the only test that
      actually settles the phase.**
- [ ] **The 28:30 one completes.** It is why the request timeout is an hour. Cut off halfway
      means the timeout or the GPU path is wrong, not the decoder.
- [x] **Each transcribed memo then gains a real title**, because `enqueue_enrichment`'s
      `has_content` gate now passes. The gate was **not** loosened — it is being satisfied.
      A memo that gets a transcript but keeps showing "Voice memo" means the follow-on
      enrichment enqueue did not fire.
      *2026-09-28: a 44.1 kHz stereo test memo was transcribed word for word and titled. The four stranded memos live in the real Vault and were not run.*
- [ ] **The transcript reaches the phone by ordinary sync**, with no new transport.

### The failure paths, which are most of the value here

- [x] **Delete `whisper-server.exe` and drain.** The job fails with *"the transcription engine
      is not installed"* (was "runtime" until v0.30.4) — naming the binary, not the model.
      *2026-09-28 run (test desktop).*
- [x] **Delete the model instead.** The job names *the model*. Two independent downloads mean
      two ways to be half-installed, and a generic "not set up" sends you to the wrong half.
      *2026-09-28 run (test desktop).*
- [x] **The reason shows on the rail badge and in the Job queue** like every other job
      (ADR-0030), and survives "Retry failed" — cleared by success only.
      *2026-09-28: toast, Background work entry and badge; Retry kept the reason, success cleared it.*
- [x] **A memo with no audio attachment is never queued.** If the phone died before its first
      sync there is nothing anywhere to transcribe, and offering the work would be a lie.
      *2026-09-28 run (test desktop).*
- [x] **A memo that produces no speech fails with the decoded duration in the message.**
      "no speech found (0.4s of audio decoded)" against a 28-minute memo names a broken decode;
      the same message with the full length means the recording really is silent.
      *2026-09-28: failed (a tone became "*phone rings*"); fixed in v0.31.1 and unit-tested, not re-run on the desktop.*
      *2026-09-29 (test desktop): on the rebuilt desktop the tone memo failed with "no speech found in the recording (2.1s of audio decoded; Whisper heard only "*phone rings*")".*

### What this section cannot tell you

Whether the **CPU** path works. This machine has an NVIDIA GPU, so cuBLAS is what gets
exercised; a machine without one takes a path nobody has run.

Whether a **non-AAC-LC** recording decodes. `symphonia`'s AAC support is rated "Great", which
is not a guarantee, and every file in this Vault came from one Android encoder. What is pinned
is that an unsupported codec fails *by name* rather than producing silence.

Whether the **age window** is the right number. Six hours is a heuristic standing in for the
ownership state v0.29 adds — see KNOWN_ISSUES § v0.28.

## v0.30 — An empty feed says why it is empty (desktop)

**The suite settles almost nothing here** (ADR-0045's D8: no new data path, no new test), and
the browser mock cannot catch a bug where the UI is right and the Rust behind it is wrong.
Everything in this section needs a real Vault. Item 1 is the phase's whole reason to exist and
should be checked first.

### What the visual pass already settled, so you do not have to re-look

Against `screenshots/desktop/`, 2026-09-22: the empty feed names its cause; the panel sits
beside the feed and not above it; the rail carries one amber badge and the gear none; the work
pill sits left of the sync pill and disappears when the queue is idle; both moved controls
render at the bottom of AI models. Those are **layout** claims. Everything below is behaviour.

### The checks

- [ ] **An empty feed with a non-empty queue says why, in a real Vault.** Open Insights while
      embeddings are draining. The sentence must name the queue, not offer Refresh. Refresh is
      offered only when the queue is genuinely idle — check that state too, because it is the
      one the old sentence was written for and the only one where it was ever true.
      *2026-09-28: the empty feed named the failures: pass. The draining-queue and idle wordings not seen.*
- [x] **Retry actually retries, from the new panel.** With failed jobs present, press "Retry
      failed jobs" in Background work and watch the count move. v0.28.2 fixed a retry that
      retried nothing and **that fix has still never been watched working in the app** — this
      is the same button in a new home, so a zero here is ambiguous between the two phases
      until the count moves once.
      *2026-09-28; and 2026-09-29 after v0.31.1 fixed jobs that had failed twice.*
- [x] **The badge goes amber and comes back.** Failures present → amber with the failure
      count. Retry them → primary with the pending-suggestion count, or gone. The two numbers
      must never add: with failures *and* waiting suggestions, the badge shows the failure
      count alone.
      *2026-09-28 run (test desktop).*
- [x] **The failed-jobs toast lands on Insights.** Trigger a failure with the window visible,
      click "Open". It must reach Insights, not a Settings page that no longer exists.
      *2026-09-28 run (test desktop).*
- [ ] **The OS notification says the right place.** Hide the window, trigger a failure. The
      body reads "Insights → Background work has the reason." This is the one Rust string the
      phase changed.
      *Not judged 2026-09-28/29: an uninstalled exe has no app identity, and Do Not Disturb was on.*
- [x] **"Strip and rebuild AI tags" still runs from AI models**, and the notification switch
      still persists. Both moved pages; neither should have lost its wiring.
      *2026-09-29 (test desktop): Rebuild ran from AI models (AI tag rows 96 → 127 while it worked); the notification switch kept a new value after leaving the page. Mid-rebuild the button forgets it is busy (KNOWN_ISSUES).*
- [x] **The Inbox pill opens Insights on click**, and never gains a spinner. If it ever reads
      as the toolbar's Sync verb, that is the specific mistake `apps/desktop/CLAUDE.md` names.
      *2026-09-29 (test desktop): "Background work: 18 failed", nothing animating in it; a click opened Insights.*
- [ ] **Press Sync and watch the pill.** It must react without waiting out a poll — Sync
      drains the queue on the way in and enqueues an `insight_scan` on the way out, so the
      pill should move as the toast lands, not up to five seconds after it. Check the tray's
      Run Sync too: that path can finish with the window hidden, and the pill is then the
      only thing that ever says so.
      *2026-09-29 (test desktop): the pill changed to "1 in progress · 18 failed" in the same instant as the toast (+205.7 s). The tray's Run Sync not watched.*
      *2026-10-02 (test desktop, over CDP): partial. In the window the pill changed within 30–60 ms of each of three Syncs' toasts; the tray's Run Sync can't be driven over CDP.*
- [x] **The pill and the Sync toast agree.** If the toast ends "· N still waiting to be
      embedded", the pill must not be showing nothing. Those two numbers disagreeing is the
      exact failure this phase exists to remove, one surface over.
      *2026-09-28 run (test desktop).*

### What this section cannot tell you

Whether the three-column layout survives a **Vault whose Object titles are long**. The fixture
titles truncate at ~432px and the cards stay usable; a real Vault with longer titles truncates
more. The fallback if it stops being readable is hiding the panel while the Inspector is open —
the panel has a floor at 280px, the feed does not.

Whether the panel **keeps up with a fast drain**. The 5s poll was inherited from the Settings
page, where nobody watched it for long. On a vault embedding hundreds of objects the counts may
visibly lag the work.

## v0.30.2 — The Vault survives a reinstall (desktop)

Needs an installed build. None of this can run under `bun run dev`: autostart is disabled
there (D11) and there is no NSIS uninstaller.
*Since v0.30.4, "Settings → Staying open" below is **Settings → General → Startup & tray**; the
three switches are unchanged. (Noted 2026-09-24.)*

> **Run 1, 2026-09-23 (by Claude, at the user's request): 83 checks, 0 failures on the final
> build.** Method, so a reader can weigh it:
>
> - A **release build of this branch** with a test identity: `productName` `TesseractTest`,
>   identifier `com.v3sper.tesseract.v0302test`, and the shipped `installer-hooks.nsh`
>   retargeted at a `TesseractTest` Run value. It had its own install folder, app data,
>   uninstall entry, start-at-login entry and throwaway Vaults, so the real install and
>   `D:\Tesseract Vault` were never opened. The updater endpoint pointed at nothing.
> - The UI was driven over **WebView2's debug port with Playwright**. Clicks, switches and
>   dialogs went through the real screens against the real Rust. Only the native folder
>   picker was stubbed, by answering its one IPC request.
> - Installs and uninstalls were **silent** (`/S`, and `uninstall.exe /S _?=<dir>`, which is
>   how "Uninstall before installing" invokes it). "Delete the application data" was
>   reproduced by removing exactly the two folders its `RmDir /r` removes. The installer's
>   own pages were never clicked.
> - The run **found one bug**: `choose_vault` adopting a Vault whose mirror had Phone sync
>   on never started the server, so the switch read on while nothing listened until the
>   next launch. Fixed, rebuilt, and every phase re-run from a clean slate.
> - **Collateral, stated plainly:** Tauri's installer kills any running `desktop.exe` for the
>   current user by *name*, silently in `/S` mode. The first test install therefore closed
>   the user's real Tesseract, which was restarted to the tray afterwards. See
>   `KNOWN_ISSUES.md` § v0.30.2. **Never run a test installer beside a running Tesseract.**
>
> Ticked below means passed in that run. Anything that needed a human, a logout, a real
> phone or the real Task Manager UI says what stood in for it, or stays unticked.

- [x] **First launch on this build writes both breadcrumbs.** After it opens,
      `{vault}\tesseract.config.json` exists and matches `config.json`, and
      `%APPDATA%\com.v3sper.tesseract.vault\location.json` names the Vault.
      *Run 1:* also with the mirror and pointer deleted and only `config.json` left, which
      is how a config from an older build looks; one launch re-created both.
- [x] **Uninstall with "Delete the application data" ticked, reinstall.** The app opens on
      the Vault, not FirstRun. `config.json`'s `vaultId` is the one from before, and a
      paired phone still syncs without re-pairing. *Run 1:* the "phone" was a device
      paired through the real approval dialog, and its token got `200` from `/health`
      after the reinstall. A real phone is still `mobile_test.md`'s job.
- [ ] **Run the installer over the old version and keep "Uninstall before installing".**
      Same result as above, with and without the delete box. *Run 1 covered the mechanics*
      (the same in-place silent uninstall, then install) but not the installer's own pages,
      and not an upgrade from 0.12.4, which runs the old uninstaller with no hook.
- [x] **In-app update keeps launch at login.** *Run 1:* the installer run with the updater's
      own arguments (`/P /UPDATE`), not a download through the updater. With Settings → Staying open → "Start
      Tesseract when I log in" on, update through the updater. The switch is still on
      afterwards, and `HKCU\...\CurrentVersion\Run` still has `Tesseract`. (This always
      worked, since the updater never runs the uninstaller. Check it anyway.)
- [x] **A manual reinstall keeps launch at login (ADR-0026 amendment).** This needs a v0.30.2
      build already installed, because the old uninstaller has no hook. With autostart on,
      run a newer installer and keep "Uninstall before installing". Straight after the
      uninstall and before the app launches, `%APPDATA%\com.v3sper.tesseract.vault\autostart-on-reinstall`
      exists. After the first launch it is gone, and Settings → Staying open shows the
      switch on. Repeat with the box "Delete the application data" ticked: same result.
- [x] **Task Manager's "Disable" survives a reinstall.** Disable Tesseract in Task Manager
      → Startup apps, then reinstall as above. No marker is written, and the switch stays
      off. *Run 1:* the exact `StartupApproved` bytes Task Manager writes, set directly
      rather than through Task Manager's UI.
- [x] **A stale marker is ignored.** Set the marker's modified date back 8 days
      (`(Get-Item …).LastWriteTime = (Get-Date).AddDays(-8)`) with autostart off, and
      launch. The marker is deleted and autostart stays off.
- [x] **A real uninstall still removes launch at login.** Uninstall (no reinstall). The Run
      value and its `StartupApproved` companion are both gone.
- [x] **FirstRun on the same folder keeps its identity.** *Run 1:* also that Phone sync is
      listening straight after first-run setup, with no restart. That is the check that
      found the `choose_vault` bug. Delete both `com.v3sper.tesseract`
      and `com.v3sper.tesseract.vault` under `%APPDATA%`, launch, pick the same Vault folder,
      choose "Default" for AI. `vaultId` is unchanged and `aiDataDir` still points at the
      Vault's `ai\` folder.
- [x] **FirstRun's "Keep Tesseract always running" does all three.** On a clean profile,
      turn it on and finish setup. Settings → Staying open shows all three switches on, and
      the next login starts Tesseract hidden in the tray. *Run 1:* everything but the next
      login, which needs a logout. The Run value was registered with `--minimized`.
- [x] **Off means off.** Same, with the switch left off: all three off, nothing in the Run key.
      *Run 1:* on that fresh Vault, the first Vault's token was refused, and the 401 named the
      new Vault. That header is what lets a phone paired with the old Vault keep its pairing.

### v0.30.2, second half: Phone sync comes back on its own

*Run 1 made Phone sync fail by holding its exact address and port with another listener,
instead of stopping Tailscale. That produces a real bind failure on the real start path and
disturbs nothing else. The error text is therefore "failed to bind …", not the Tailscale
sentence.*

- [ ] **Login with Tailscale late.** *Not run: it needs a logout. The retry it depends on is
      the one verified below.* Autostart on, Phone sync on. Log in, and within a
      minute the pill goes from "Phone sync can't start" (if Tailscale was slow) to the
      phone's normal state, with no toggle touched. The phone syncs without re-pairing.
- [x] **The reason is on screen.** With Tailscale stopped and the LAN fallback off, the pill
      reads "Phone sync can't start" in red, its popover names Tailscale, and Settings →
      Phone sync shows the same sentence under the switch. Start Tailscale: both clear
      within a minute. *Run 1:* screenshots of both states read by eye. They caught an
      unpunctuated OS error running into the next sentence, which is now fixed.
- [x] **A failed toggle does not snap back.** Same setup, turn Phone sync on in Settings. A
      toast gives the reason, the switch stays on, and it starts once Tailscale is up.
- [x] **Off stops the retrying.** While it is failing, switch Phone sync off. Nothing binds
      later (the console stops printing `phone sync could not start`). *Run 1:* the port was
      freed and 75 s passed, longer than the loop's 60 s ceiling, with nothing bound.
- [x] **`scripts/api-smoke.ps1` passes**, including the new header check on the wrong-token
      401. *Run 1:* all 28 steps, against the Tailscale address via the new `-HostName`.

## v0.30.3 — Disconnect from either side (desktop)

> **Run 1, 2026-09-24 (by Claude):** the `TesseractTest` release exe on port 7415, with the UI
> driven over WebView2's debug port and the **native confirmation dialogs answered through
> Windows UI Automation**, as a person would, since CDP cannot see OS dialogs. The phones
> were scripted stand-ins paired through the real approval dialog. 17 + 23 checks, all
> passing on the final build.

- [x] **Every paired phone has a Disconnect button you don't have to hover for.** Rename still
      appears only on hover. *Run 1: opacity 1 vs 0, and Rename at 1 on hover.*
- [x] **Disconnect asks first, and Cancel means cancel.** The dialog names the phone and says
      it needs a new pairing code to come back. Press Cancel: it stays paired and syncing.
      Press Disconnect: it's cut off. *Run 1: token still `200` after Cancel, `401` after
      Disconnect.*
- [x] **Disconnect all phones** appears only with 2+ phones paired, names the count, respects
      Cancel, and cuts every one off when confirmed.
- [x] **The list holds at most the device limit.** Limit 2, nothing live: the 2 most recently
      disconnected rows show and the rest are gone. One live and one disconnected: both
      show. Pair a second: the disconnected row fades out. *Run 1: 9 revoked rows on file,
      hidden rows measured at 0 px.*
- [x] **A phone that disconnects itself shows as revoked here without a reload.**
      *Run 1: `DELETE /devices/me` → 204, the row turned "revoked" live, and a second call
      with the dead token → 401.*
- [x] **Every other confirmation now stops on Cancel too**: Trash's "Delete now" and "Empty
      Trash", move-to-Trash on the Board and in Notes, deleting a model, and moving or
      resetting AI storage. *Not run: same helper, and the static test bans the old
      pattern. Worth one click each, Trash first, because it is permanent.*
      *2026-09-28 run (test desktop).*

## v0.30.4 — Settings says less, and the lists line up (desktop)

> **Run 1, 2026-09-24 (by Claude), browser mock only:** every Settings pane in dark and light,
> the pairing QR with Connection details open, and Notes / Timeline / Folders / Insights /
> Trash, at the app's 1100px window. No console errors. The only unrouted mock command was
> `plugin:app|version`, now added. **Nothing below the mock line has run in the real app.**

- [x] **Settings has seven panes: General, Keyboard, AI models, Phone sync, Backup, Import,
      About.** Every pane opens with the same title size; none has a paragraph under its title
      except Keyboard's one line. *Run 1, mock.*
- [x] **General holds Theme, Links, Tags and Startup & tray**, each control on the right of its
      row. "Also preview links on your own network" is indented and greys out when "Fetch link
      previews" is off. *Run 1, mock.*
- [x] **Clicking a row's label toggles its switch** (the labels are tied to the controls by id).
      *2026-09-28 run (test desktop).*
- [x] **Turning Phone sync on for the first time still asks "Keep Tesseract running when you
      close it?"**, and its text now points at Settings → General.
      *2026-09-29 (test desktop): with close-to-tray off and the prompt never shown, Phone sync off → on asked "Keep Tesseract running when you close it?", naming Settings → General. Settings restored.*
- [x] **Startup & tray behaves exactly as Staying open did**: the tray switch, launch at login,
      and "Start hidden in the tray" disabled until launch at login is on.
      *2026-09-28 (the switch dependency) and 2026-09-29 (close to tray, the tray menu).*
- [x] **AI models:** plain group names, "Download recommended (464 MB)", no "jobs pending" line,
      Rebuild AI tags and the failure-notification switch under Background work. *Run 1, mock.*
- [x] **With `llama-server` missing**, the red banner's **Download engine** fetches it, shows
      progress, and Stop cancels it.
      *2026-09-29 (test desktop): the red banner's Download engine fetched it in ~8 s (too fast to see progress or press Stop; Stop checked on the transcription engine).*
- [x] **Phone sync, with Tailscale up: the Tailscale row says "Connected · 100.x…" before any
      pairing code is shown.** *Run 1, mock (the mock answers `tailscale_addr`).*
- [ ] **The same on the real machine**, and "Not detected" with a **Set up** button when
      Tailscale is stopped (`tailscale down`), with its two links opening in the browser.
      *2026-10-02 (test desktop, over CDP): partial. Connected with its address; "Not detected" needs `tailscale down`, not run.*
- [x] **Device rows read "Android · synced 4m ago" and "Android · disconnected Jul 15".**
      *Run 1, mock.*
- [x] **Show pairing code:** QR, "Expires in 2:00" counting down, and the code and addresses
      only under **Connection details**. The firewall line appears only while "Allow sync over
      local Wi-Fi" is on. *Run 1, mock (Wi-Fi sync off).*
- [ ] **A real phone can still pair from that QR**, and approving it works as before.
- [x] **Backup: sizes are whole MB, snapshots are dates ("Sep 14, 2026, 10:05 PM"), and
      "Snapshots to keep" is inside the card.** *Run 1, mock.*
- [ ] **Back up now on a real drive** ends in a toast "Backed up to E:/." and the new snapshot
      appears at the top of the list.
- [x] **Keyboard: no reset icon on a default shortcut; no Reset all button until one is
      changed.** *Run 1, mock.*
- [x] **Rebind a shortcut:** its reset icon appears, "Reset all to defaults · 1 changed" appears,
      and resetting brings both away again.
      *2026-09-28 run (test desktop).*
- [x] **Timeline and Folders: a long note title ends in "…" instead of stopping mid-word, and a
      markdown note's title has no "## ".** *Run 1, mock.*
- [x] **Notes list: pin and trash appear only on the hovered or selected row.** *Run 1, mock
      (unhovered rows).*
- [x] **Tab into the Notes list with the keyboard**: the focused row's pin and trash are visible.
      *2026-09-28 run (test desktop).*
- [x] **Phone sync off: the switch's hint says what it is for**; on, the hint goes.
      *2026-09-28 run (test desktop).*
- [x] **Download engine / the transcription engine's Download read "Starting…" and disable on
      the click**, before the first progress arrives, so a double click starts one download.
      *2026-09-29 (test desktop): both read "Starting…", disabled, for ~1.5 s after the click.*
- [x] **A failed transcription job with `whisper-server.exe` removed says "the transcription
      engine is not installed"**, matching the row it points at.
      *2026-09-28, in § v0.28's check.*
- [x] **`bun run tour`** gets through Settings: it clicked a "Job queue" pane that v0.30 deleted.
      *2026-09-28 run (test desktop).*

## v0.30.7 — A canvas opens readable (desktop)

> **Run 1, 2026-09-25 (by Claude), browser mock only:** 900×560 and 1600×1000 windows, both
> modes, the pill's two buttons and the wheel. No console errors. **Nothing below the mock
> line has run in the real app**, where the Inbox holds far more than the fixture.

- [x] **In a small window the Inbox opens at 75%, centred, with some cards off screen, and a
      zoom pill bottom-left reads "75%".** *Run 1, mock.*
- [x] **Fit all shows everything and the pill disappears; zooming in brings it back; 100%
      lands on 100%.** *Run 1, mock.*
- [x] **Settings → General → Canvas → Fit all: the Inbox opens with everything on screen and
      no pill.** *Run 1, mock.*
- [x] **On the real Inbox in a normal (not full-screen) window**, card titles and box names are
      readable when it opens, and the middle of your content is in the middle of the window.
      *2026-09-28: failed (it opened on the gap between the boxes and the phone captures); fixed and re-checked in v0.31.1 on a copy of the real Vault.*
- [ ] **Full screen**, the Inbox still fits everything if it can at 75% or more.
      *2026-09-29 (test desktop): maximised (1707×1044) the Inbox opened at the readable floor (0.6) with 61 of 135 cards in view; this Vault can't fit at 75%, so not settled.*
      *2026-10-02 (test desktop, over CDP): not settled. At an emulated full-screen size the Inbox opens at the 60% floor; it would need 4.6% to fit, so "if it can" never applies to this Vault.*
- [x] **A Custom Canvas** opens the same way.
      *2026-09-28 run (test desktop).*
- [x] **Change "Readable zoom" to 50%** and reopen the Inbox: more fits, smaller.
      *2026-09-28 run (test desktop).*
- [x] **Resize the window without touching the canvas**: it re-frames with the same rule. After
      a pan, zoom or Fit all, a resize leaves the view alone.
      *2026-09-28 run (test desktop).*
- [x] **The pill never animates**, and a click on it doesn't start a pan of the canvas.
      *2026-09-28 run (test desktop).*

## v0.30.8 — "Are you sure?" looks like the app (desktop)

> **Run 1, 2026-09-25 (by Claude), browser mock only:** `tests/visual/confirm.spec.ts`, dark
> and light. The old native confirm drew nothing at all in the mock, so this is the first
> check that has seen a confirm. **Nothing below the mock line has run in the real app.**

- [x] **Trash → a row's bin icon: an in-app dialog, "Permanently delete “…”?", "This cannot
      be undone.", a red Delete forever, and the focus on Cancel.** *Run 1, mock, dark.*
- [x] **Escape and Cancel delete nothing; Delete forever deletes one.** *Run 1, mock.*
- [x] **Inbox → right-click a card → Move to Trash: the dialog in the light theme with Move to
      Trash focused; Enter moves the card.** *Run 1, mock.*
- [x] **Notes → right-click a note → Move to Trash → Cancel: nothing moves, and the app still
      takes clicks.** *Run 1, mock.*
- [x] **A Custom Canvas → right-click a card → Move to Trash: the same question as the Inbox
      (it used to trash at once); Cancel keeps the card.** *Run 1, mock.*
- [ ] **In the installed app, no grey Windows box appears** for any of: Move to Trash (Inbox,
      a Custom Canvas, Notes), Delete forever, Empty Trash, deleting a model (Settings → AI models), moving
      the AI models folder and moving it back, Disconnect and Disconnect all (Settings →
      Phone sync).
      *2026-09-28, in an uninstalled release build, counted with UI Automation: none for Move to Trash (Inbox, Custom Canvas, Notes), Delete forever, Empty Trash, deleting a model, Disconnect. Moving the AI folder and Disconnect all not tried.*
- [x] **The dialog follows the theme** after switching light/dark in Settings → General.
      *2026-09-29 (test desktop): the confirm dialog was light (L 0.98) after switching to Light and dark (L 0.18) after Dark.*
- [ ] ~~**Select a card, press Delete, then press Delete again with the dialog open:** still one
      question, and Enter moves one card.~~ *Not applicable (2026-09-29): there is no Delete-key
      shortcut on a canvas (`Delete` is reserved in `lib/shortcuts.ts`); Move to Trash is on
      the card's right-click menu, and the open dialog blocks a second one.*
- [x] **Move a card to Trash, then Ctrl+Z:** it comes back. *2026-09-29 (test desktop,
      `trash-undo.mjs`): "Airplane note one" → right-click → Move to Trash → confirm: gone from
      the Inbox; Ctrl+Z: back on the Inbox, toast "Undid: Delete".*
- [x] **With the Empty Trash dialog open, click outside it:** nothing happens. Only Cancel,
      Escape or the red button close it.
      *2026-09-28 run (test desktop).*

## v0.30.9 — Tooltips look like the app (desktop)

> **Run 1, 2026-09-25 (by Claude), browser mock only:** `tests/visual/tooltip.spec.ts`, dark
> and light. Headless Chromium never draws the system tooltip, so the mock can only show that
> the `title` is off the element under the mouse. **Nothing below the mock line has run in
> the real app**, where the system tooltip is the thing to watch for.

- [x] **Trash → rest the mouse on a row's Restore icon: after about half a second a small
      bubble in the app's colours says "Restore", under the icon, with an arrow.** *Run 1,
      mock, dark.*
- [x] **Move straight to the bin icon beside it: its tooltip appears at once.** *Run 1, mock.*
- [x] **The rail: tooltips open to the right of the icon.** *Run 1, mock, light.*
- [x] **The sync pill, bottom right: the tooltip opens above it. A click hides it.** *Run 1,
      mock.*
- [x] **The drawing editor's toolbar shows the same bubble.** *Run 1, mock.*
- [x] **In the installed app, no grey Windows tooltip appears anywhere** you rest the mouse:
      the rail, the Inbox toolbar, a card, the pills, Folders, Notes, Settings, Trash, the
      Inspector, the drawing editor. *Run 2 (2026-09-29, TesseractTest exe, the real cursor
      moved with `SetCursorPos` and Windows' `tooltips_class32` windows counted): the eight
      rail entries, both pills, the toolbar, a card and the zoom pill: the app's bubble each
      time it has a title, and no Windows tooltip anywhere. Folders, Notes, Settings, Trash,
      the Inspector and the drawing editor not covered.*
- [x] **Never two at once:** no Windows tooltip appearing late beside the app's, including
      on a disabled button (the zoom pill's 100% when already at 100%). *Run 2: the disabled
      100% drops its title, so neither appears; the bubble hides as soon as the cursor
      leaves.*
- [x] **Switch light/dark** in Settings → General: the bubble switches with the app. *Run
      2026-09-28.*
- [x] **Pan the Inbox with the wheel while a tooltip is up:** it disappears and doesn't come
      back until the mouse moves to something else. *Run 2: a real wheel notch over "Fit
      all" hid the bubble; 1.5 s later, cursor unmoved, still hidden.*
- [x] **Alt+Tab away with a tooltip up and come back:** no tooltip left floating. *Run 2:
      real Alt+Tab away and back with "Notes" up: none.*

## v0.30.11 — Backup sees a USB SSD (desktop)

> **Run 1, 2026-09-28 (by Claude), Rust and the browser mock only:** a throwaway test called
> `list_removable_drives()` on the user's machine with the SanDisk Extreme SSD plugged in and
> got `E:\` "Extreme SSD" back; `C:\` and `D:\` (NVMe) were left out. `holds_vault` said no
> for the real Vault on `D:` and yes for a Vault on `E:`. The mock showed "Only the drive
> holding your Vault is connected." and old and new snapshot names as dates
> (`tests/visual/backup.spec.ts`). **Nothing below has run in the app.**

- [ ] **Plug in the USB SSD, open Settings → Backup: the Drive row shows a picker naming
      "Extreme SSD (E:\)"** and a "Back up now" button, not "No external drive connected."
- [ ] **The internal `D:` drive is not in the picker.**
      *2026-10-02 (test desktop, over CDP): partial. With D: mounted and no USB drive the list is empty; the picker itself needs a USB drive.*
- [ ] **Back up now: a toast says "Backed up to E:\."** and `E:\TesseractBackups\` holds a
      new folder named like `2026-09-28T09-30-45` (UTC) with `tesseract.db`, `attachments\`,
      `config.json` and `RESTORE.md`.
- [ ] **The snapshot table lists it as a local date and time** ("Sep 28, 2026, 3:00 PM"),
      never as `2026-09-28T09-30-45`. Any older snapshot named like `2026-09-20-1430` shows as
      a date too.
- [ ] **Back up twice within a minute: two folders, not one.**
- [ ] **Unplug the SSD: within about 5 seconds the row goes back to "No external drive
      connected."** Plug it back in: the picker returns without reopening Settings.
- [ ] **A USB stick** (if one is handy) still shows, as before.
- [ ] **A Vault on the USB SSD** (a copy of the Vault on `E:`, opened in a test build): the
      row says "Only the drive holding your Vault is connected." and offers no "Back up now".
      With a second USB drive plugged in, only that one is offered.

## v0.31.1 — Fixes from the 2026-09-28 run (desktop)

> **Run 1, 2026-09-29 (by Claude), on a rebuilt TesseractTest desktop over its debug port**
> (script `verify311.mjs` in the job folder; the Vault is the test copy). Each line says how it
> was checked. The phone half is `mobile_test.md` § v0.31.1.

- [x] **The Inbox opens on content.** Leave the Inbox and come back: cards and boxes fill the
      window, not the empty canvas between the boxes and the captures. *Run 1: 23 cards and 3
      boxes in view at the 60% floor.*
- [x] **Ctrl+N three times from the Notes screen: the three notes sit side by side** at the
      bottom of the Inbox, not one under another. *Run 1: same y, x 328 / 628 / 928.*
- [x] **Move a box, Ctrl+Z: the frame goes back with its cards.** *Run 1: 785,212 → 965,352 →
      785,212; "Undid: Move box".*
- [x] **Rename an Object, then clear the name: it falls back** to the AI title or the URL, and
      stays cleared after a reload. *Run 1: set, left alone by a patch without a title,
      cleared by `null`, through the app's own IPC; the database holds NULL.*
- [x] **Search from Ctrl+K: the results show with no "Recent searches" list over them.** ✕
      brings back "Search the Vault". Recent searches lists a query once, however often it
      ran. *Run 1: all three.*
- [x] **Add bookmark "nytimes.com"-style: saved as `https://…`**; "not a url" is refused with
      "That isn't a web address." and the dialog stays open. *Run 1: both.*
- [x] **A bookmark with a fetched page title shows that title**, on its card, in Search, Ctrl+K,
      Folders, Timeline and Trash; an untitled memo is "Voice memo" everywhere. *Run 1: no card
      showed a URL where a title existed; the Timeline says "Voice memo".*
- [x] **A YouTube link gets its title.** *Run 1: the youtu.be test bookmark reads "Rick Astley
      - Never Gonna Give You Up (Official Video) (4K Remaster)".*
- [x] **Insights shows one "Tag from Collection" card per Collection** after a Sync or Refresh.
      *Run 1: 3, 3 and 2 cards became 1 each on Refresh.*
- [x] **A failed job on a trashed Object isn't counted** by the work pill or the Insights badge.
      *Run 1: no failed row on a trashed Object is counted; the badge matches the live failures.*
- [x] **A wikilink's name finds the note in Search.** *Run 1: the probe note's search text now
      reads "…links to Hypercube - Wikipedia and done."*
- [x] **A screen that crashes shows "Something went wrong on this screen"** with Try again and
      Reload, and the rail still works. *Run 1: forced through React's own state; Try again
      brought the Inbox back.*
- [x] **The titlebar matches the app's theme**, System included, with Windows' default mode
      dark and app mode light. *Run 1: light (243,243,243) once the window has had focus; dark
      only while a window launched in the background had never been focused.*
- [x] **Switching Light/Dark/System in Settings changes every button at once**, with no
      moment where they look grey and disabled. *Run 1: 40 ms after the click the buttons
      already had their final colours, both ways.*
- [x] **An untitled note is "New note", an untitled PDF "PDF"** on cards, Search, Folders and
      the Inspector's relationship rows. *Run 2 (2026-09-29, `newnote.mjs`): "New note" on 9
      Inbox cards, 10 Timeline rows and 10 rows in Folders → Unfiled, with no bracketed type
      anywhere. Search and the Inspector not looked at; the test Vault has no untitled PDF
      (`objectTitle.test.ts` covers it).*
- [x] **No greyed-out Apply in Settings.** Phone sync's Maximum devices and Port, Backup's
      Snapshots to keep and Import's tag keys show their saved value in the field and no Apply
      button; typing a different value brings Apply, typing the old one back hides it, and
      Apply saves and hides it again. *Run 2 (2026-09-29, `apply-check.mjs`, rebuilt test
      desktop): all four fields; Maximum devices 2 → 3 (badge "1 / 3") → 2 through Apply.*
- [x] **Folders → Tags: clicking a tag lists its members** (it said "Nothing here." for every
      tag). *Run 2 (2026-09-29, rebuilt test desktop): #hackerhut lists its 15.*
- [x] **＋ Box on a busy Inbox lands clear of every box and card.** *Run 2: at (2202, 2106),
      overlapping none of 13 boxes and 135 cards.*
- [x] **`[[` plus two words still suggests** ("[[Wiki t"). *Run 2: "Wiki target renamed 0929"
      first.*
- [x] **Two levels into Custom Canvases in a narrow window, ＋ Note and ＋ Todo can be clicked.**
      *Run 2: at 1100 px the toolbar sits under the breadcrumb (top 56) and the point under ＋
      Note is the button.*
- [x] **The drawing editor's back button reads "Back".** *Run 2.*
- [x] **Ctrl+K on a note that lives on a Custom Canvas opens that canvas**, breadcrumb shown,
      the card centred and flashed. A note on the Inbox still opens in Notes. *Run 2: "carb
      load" → "Inbox › Marathon 0929 renamed", "Race week plan" flashed at the window's centre.*
- [x] **Retype a wikilink's link in the Inspector, then edit the note: still one link.** *Run 2:
      Related to → Part of, typed into the note, one Part of edge (now hand-set).*
- [x] **Rebuild AI tags, leave Settings, come back: still "Rebuilding…".** *Run 2.*
- [x] **A Folders list that fails to load shows "Couldn't load this list." with Try again.** *Run 2
      (`folders-error.mjs`): the tag-members IPC request answered as an error (Playwright route
      on `ipc.localhost`): after the query's retries (~7 s) a toast "Couldn't load this list:
      …" and the pane's red line, the reason and Try again; with the request let through, Try
      again listed the members.*
- [x] **Little-used tags fold under "Less used ›"**: Folders → Tags shows tags on 4+ Objects,
      then a "Less used" header with a right chevron and a count; clicking it turns the chevron
      down and lists the rest below; it stays as left across a restart; a search shows every
      match and no header. *Run 2 (`tags-more.mjs`): 54 tags → 18 rows (smallest 4) and "Less
      used 36"; open → 36 more below the header (largest 3); reload → still open; "cue" →
      "#cue test memos 17", no header; closed → reload → closed; a folded tag opens its
      members ("#agentic-development | 1 object(s)").*
- [x] **"Download recommended" says what it will fetch, and Stop ends it.** With the transcription
      engine and model missing, the button reads "Download recommended (up to 1.2 GB)". Start it,
      then press **Stop all** while the engine downloads → "Download stopped.", and the model never
      starts. Again with the engine row's own **Stop** → same. After either, the button and the
      engine row's Download are clickable again. *Run 2 (`desk-fixes2.mjs`/`desk-fixes3.mjs`, the
      test AI folder's engine and model renamed away and back): all of it, both Stops.*
- [x] **Gibberish finds nothing; real searches don't change.** "qwxzvbnm", "asdfghjkl", "lorem ipsum
      dolor sit amet" → no results and "No matches"; "mobile app tags and folders" still leads with
      the Mobile App Folder and Tag Interface; the Zuckerberg query still finds its three memos.
      *Run 2: exactly that, on the Search popup and through `run_search`. The first margin
      (0.08) also emptied "Funding to study abroad", which the phone run caught; at 0.065 it
      finds the DAAD note again and all four gibberish queries still find nothing.*
- [x] **A bookmark is embedded by its title.** A bookmark nobody renamed has its page title in its
      search text after the next launch ("Rick Astley - Never Gonna Give You Up … https://youtu.be/…",
      "BBC - Home http://www.bbc.co.uk") and its embed job done. *Run 2: those three, re-embedded.*
- [x] **Launch at login, short of a reboot** (§ v0.19.7 steps 9, 11, 13–15). Turn "Start … when I
      log in" and "Start hidden" on → a `TesseractTest` Run value `…\desktop.exe --minimized`; quit
      and run exactly that → no window, tray icon window present, server answering; launch again →
      no second process, the window shows; mark it disabled the way Task Manager does → the switch
      reads off; switch off → the Run value is gone. *Run 2 (`login-sim.ps1`, `autostart.mjs`):
      all of it; the real `Tesseract` Run value untouched throughout. The server listens on the
      Tailscale address only (the LAN fallback is off), so § v0.19.7 step 11's
      `127.0.0.1:7414/health` is the wrong address; it answered 401 on 100.x:7415. The plugin
      leaves a `StartupApproved\Run` value behind after switching off (harmless). A real login
      (steps 10–12) not done.*
- [x] **A Sync reaches memos just recorded on the phone**: they go from `mobile_draft` to
      `desktop` with grounded tags. *Run 2: 8 test-phone memos, all flipped in one Sync.*
- [x] **The rail says which screen is open** (`aria-current="page"` on exactly one entry).
      *Run 1: on all seven screens.*
- [x] **A pairing code on screen goes away when the device limit is reached.** *Run 1: shown at
      cap 2, gone at cap 1 with "Device limit reached…".*
- [x] **Switch Phone sync off with the phone open: the phone stops syncing at once**, and the
      popover no longer says connected. *Run 2 (2026-09-29, with the phone on the Stream):
      switched off at 07:10:13; the desktop's last-seen stayed at 07:09:50, the pill said
      "Phone sync off", and after a full sync interval the phone read "Sync failed". Back on,
      it reconnected.*
- [x] **A successful right-click → Fetch preview clears the job's old failure** from Background
      work. *Not run by hand; unit-tested.*
      *Run 2 (2026-09-29, `fetchclear.mjs`): a local page answering 503 failed the job three times; once it answered, Fetch preview said "Preview fetched", the card took the page title, the job is done with no error, and Background work no longer lists it.*
- [x] **A bookmark that is only its URL gets no AI tags.** Paste a link whose preview fails
      (a private address, or a page with no title), give it no name and no comment, then Sync →
      it has no AI tags. Add a comment to a second such link and Sync → that one can be tagged,
      from the comment.
      *2026-09-29 (rebuilt test desktop, `tagskip.mjs`): two links to `127.0.0.1:9`, preview
      failed, no title. Sync (111 s, 38 Objects tagged): the bare one got no AI tags and is not
      a tag candidate by the committed SQL; the commented one is a candidate but got none, since
      its embedding is still only the URL and no existing tag was near it. Both landed inside the
      Takyon box and were filed there (the TypeScript spiral ignores boxes; known).*

## v0.31.3 — A bookmark is tagged from what its page said (desktop)

**What changed:** the link preview also keeps the page's description; a bookmark isn't tagged
while its preview is still coming; its comment and description are part of what it is embedded,
searched and tagged by; a page that answers with an error-page title fails its preview. Plan:
`docs/plans/v0.31.3-bookmark-page-details.md`.

- [ ] **Sync right after pasting waits for the preview.** Paste a YouTube link and a news article,
      press Sync at once → neither gets AI tags from its URL; Sync again after the cards show their
      titles → tags that match the pages.
      *2026-09-30 (rebuilt test desktop, `v0313.mjs`): not reproducible live. A preview gives up
      after 10 s and Sync's tag pass runs minutes in (the first Sync took 417 s), so no preview was
      still pending when it ran; the rule is unit-tested (`v0_31_3_a_bookmark_waits_for_its_preview`).
      No URL-derived tags in the first Sync (the new bookmarks were still awaiting embeddings).
      Second Sync: the local "Spaced repetition for students" page got `spaced-repetition` plus
      four unrelated tags (`tempo-run`, `running-pacing`, `pacing-notes`, `tesseract test
      reminders`); the YouTube bookmark got none. The mechanics hold; the picking is v0.31.4's.*
      *2026-10-02 (test desktop, over CDP): not reproducible: Sync fetched the slow preview itself before tagging, so the wait was never exercised.*
- [x] **The description is kept**: both bookmarks have a `page_description`, and searching a
      phrase from it (not in the title) finds the bookmark.
      *2026-09-30: YouTube's ("The official video for "Never Gonna Give You Up" … Autobiography …")
      and the local page's; Search "exam preparation" → the talk bookmark first; Ctrl+K
      "Autobiography" → the Rick Astley bookmark. Both in `content_text`.*
- [x] **An error page fails the preview.** A link to a page that answers 200 with
      `<title>404 Not Found</title>` → Background work lists the preview as failed, naming the
      title; the card shows the URL; no AI tags.
      *2026-09-30: `fetch_link_preview` failed "… answered with an error page ("404 Not Found")";
      no title, not a tag candidate, no tags after two Syncs. A page answering 500 failed with its
      status, as before.*
- [x] **A comment gets a dead link tagged.** A link whose preview fails, with a comment
      ("chord drills for guitar practice") → re-embedded after saving; Sync can tag it from the
      comment.
      *2026-09-30: saving the comment ran a second `embed_text`; the comment is in its search text
      (Search "guitar practice" finds it) and it became a tag candidate. The next Sync's model gave
      it no tags.*
- [x] **Previews off**: with Settings → General → link previews off, a renamed bookmark is still
      tagged on Sync.
      *2026-10-02 (test desktop, over CDP): previews off, a pasted link renamed by hand got AI tags on Sync; the setting was restored.*
- [ ] **Nothing else moved**: a bookmark's comment still shows on its card and in the Inspector,
      and the phone still receives it.
      *2026-10-02 (test desktop, over CDP): partial. The comment shows on the card and in the Inspector; the phone side not checked.*

## v0.31.7 — Three small search fixes (desktop)

**What changed:** the keyword half prefix-matches words of 3+ letters; a query of several words
matches a tag only when all of the tag's words are in it. Plan:
`docs/plans/v0.31.7-search-small-fixes.md`.

- [x] **One word finds longer words**: Search "meet" → Objects containing "meeting".
      *2026-09-30 (test desktop, `v0313.mjs search`): "Ideas - Solutions" and "Computer vision
      fundamentals and tracking challenges", the two the phone's keyword mode finds (was 0).*
- [x] **A sentence doesn't drag in tags one of its words begins**: "mobile app tags and folders"
      → no study PDFs in the top 8.
      *2026-09-30: 5 results: Mobile App Folder and Tag Interface, Mobile browser interface with
      folders and tags, Cluly for mobile., two mobile notes. Was 19 with PDFs at 3, 5, 6, 8.*
- [x] **Nothing lost**: "qwxzvbnm" → nothing; "funding to study abroad" → the DAAD note.
      *2026-09-30: both as before.*
- [x] **Ctrl+K** finds a note by the start of a word ("meet") and a tag by the start of its
      name ("hacker" → hackerhut).
      *2026-09-30 (`quick.mjs`, Ctrl+K's `quick_search`): "meet" → the same 2 notes; "hacker" →
      8 hackerhut-tagged Objects; "app ideas" (both words of the tag) → the Objects tagged "app
      ideas", which in the test Vault include four study PDFs.*

## v0.31.10 — The desktop finalises a short memo's transcript (desktop)

**What changed:** a phone memo whose transcript is the phone's short-window draft
(`transcript_by = 'mobile_draft'`) gets a `transcribe` job when its audio arrives; the desktop's
full-window transcript replaces the draft and its title, tags and embedding are made from it.
ADR-0049.

> **Run 1, 2026-09-30 (by Claude):** the TesseractTest desktop (release build of this branch,
> the test Vault, migration 0020 applied), with a script playing the phone over the real HTTP API
> (paired as "v03111-fake-phone", revoked after): `POST /objects` then `PUT /attachments`, with
> the 2026-09-30 TTS clips as the audio. The rows were read from the test Vault read-only. The
> real phone has not done this yet, and the screens (Background work, MemoView) were not looked at.

- [x] **The job runs after the audio lands**: with the paired test phone, record a 5 s memo;
      Insights → Background work shows a transcription job for it, then its enrichment.
      *Run 1 (scripted phone): a draft memo got one `transcribe` job when its audio was
      uploaded; `title_summary` and `embed_text` appeared only after it was done.*
- [x] **The transcript and title are the desktop's**: MemoView shows the full-window text; the
      read-only DB check `SELECT transcript_by FROM objects WHERE id = …` says `desktop`.
      *Run 1: the draft "Short chair test. Pick up the dry cleaning on Friday. Short chair test."
      became "Short share test. Pick up the dry cleaning on Friday." 18 s after the upload,
      `transcript_by = desktop`, then the title "Dry cleaning pickup reminder" (by the desktop).
      A second draft push for the same memo, with a newer `modifiedAt`, changed nothing and was
      answered with `transcriptBy: desktop`.*
- [x] **Without the audio slot** (rename the test AI folder's `bin\whisper\whisper-server.exe`
      hard link, restart the test desktop): the memo is titled from the draft, and the failed
      transcription job says why (ADR-0030). Rename it back after. *Run 1: the job failed after 3
      attempts with "the transcription engine is not installed — download it in Settings → AI
      models"; the memo stayed `mobile_draft` and was titled from its draft text. Link restored.*
- [x] **A memo over 14 s** gets no transcription job. *Run 1: a 22 s memo pushed with a
      transcript and no mark got `title_summary` and `embed_text` only.*

## v0.31.11 — Who transcribes a phone memo is a setting (desktop)

**What changed:** Settings → AI models → Voice memos → "Phone memos are transcribed by": Both /
Desktop / Phone (`transcriptionMode` in `config.json`). The phone has the same switch and either
side changes it. ADR-0050.

- [x] **The row saves and its hint follows the value**; `config.json` holds the new
      `transcriptionMode`; restarting keeps it. *2026-09-30, the TesseractTest desktop (release
      build of this branch, driven over its debug port): Both → Desktop → Both, the hint
      changing each time ("The phone shows a draft, then this desktop replaces it." / "No
      transcript until the phone reaches this desktop." / "Fastest. This desktop never corrects
      it."), `get_settings` and `config.json` agreeing; set to Phone, the app stopped and
      started: still Phone; set back to Both.*
- [ ] **A change from the phone shows here without reopening Settings** (the `settings-changed`
      event).
- [x] **`scripts/api-smoke.ps1`** passes its four new steps against the running test desktop
      (health field, 401 without a token, 400 for a bad mode, change then restore).
      *2026-09-30: the whole script passed against the test desktop (paired as "api-smoke",
      approved in the app, self-revoked at the end); the mode went both → desktop → both.*
- [x] **Desktop mode**: a phone memo marked `desktop_pending` gets a transcription job when its
      audio arrives and ends `transcript_by = 'desktop'` with a title. *2026-09-30 (the scripted
      phone of § v0.31.10 Run 1): a 12 s memo pushed with no transcript and `desktop_pending`
      came back word for word ("Middle share test. Call the plumber about the kitchen tap, then
      book a table for four at the Italian place on Saturday evening."), `desktop`, titled
      "Plumber and Italian dinner booking".*
- [x] **Phone mode**: a phone memo gets no transcription job. *2026-09-30: a memo pushed with a
      transcript and no mark (what the phone sends in Phone mode) got none.*

*Seen in the browser mock (2026-09-30): emitting `settings-changed` moves an open pane to a value
set elsewhere. Not yet seen with a real phone making the change.*

## Run log, 2026-10-12 (late): v0.31.33 and v0.31.35 before release 0.16.0

Run by a Claude subagent over the test desktop's debug port, paired with a test APK of the same
tree (`mobile_test.md` § "Run log, 2026-10-12 (late)"). Built from main `a25ba52` plus the
uncommitted v0.31.33–v0.31.35 working tree, same override, target folder and AI folder as the
run below. The test Vault was **not** restored this time (the pairing was kept). The real
Tesseract stayed open and untouched.

- **Migration 0024: pass.** `user_version` 23 → 24 on first open; `sync_jobs.auto` present, all 778
  existing rows `auto = 0`.
- **§ v0.31.33: 6 pass, 1 partly, 2 not reached.** The 28:30 memo re-transcribed is byte-identical
  to its pre-v0.31.31 text (10,514 characters, no quote marks); one automatic timing job per
  transcript, skipped honestly on the 28:30 memo (63%) and timed on the 2:28 one; Settings shows no
  run for it; a run adopts it; a `'user'` memo gets none. Partly: Sync with one timing job. Not
  reached: a short memo (no speech memo could be put on the phone) and Cancel during a run (one
  eligible memo on the test Vault). Re-transcriptions were started by adding `transcribe` rows to
  the test Vault with the app closed; there is no button for it.
- **§ v0.31.31 leftovers:** "A new memo has lines" now passes; the timestamps-on box is
  superseded by v0.31.33; the phone-draft edit and memos without audio are still not run.
- **v0.31.35 desktop look: pass.** The Memo View's timed transcript is one paragraph
  (`<p data-testid="memo-lines">`, 32 inline `role="button"` spans on the 2:28 memo); a click on
  "Play from 0:23" played from 0:23, lit that sentence (`aria-current`, `bg-accent-subtle`), and a
  sentence that wraps stays lit on both lines; 6 s later the light had moved to the next sentence.
  Readable in light and in dark (dark checked by adding the `dark` class for the screenshot).
  While a sentence plays its `title` is dropped, so "Play from …" tooltips skip the lit one.
- Data left on the test Vault: the 2:28 memo's transcript replaced by the desktop's new one (and
  its timings), a 2:44 phone memo of TV audio, an empty phone note, a Sync's filing (13 filed, 18
  tagged). Nothing left running.

## Run log, 2026-10-12: v0.31.30 and v0.31.31 before release 0.16.0

Run by a Claude subagent over the test desktop's debug port, paired with a test APK of the same
commit (`mobile_test.md` § "Run log, 2026-10-12"). Main at `a25ba52` (v0.31.32), built with
`tauri build --no-bundle` and the TesseractTest override (`com.v3sper.tesseract.v031test`, port
7415, debug port 9333) into `D:\cargo-target-v031test`; AI folder `D:\TesseractTest-ai` (hard
links). The test Vault was put back to `D:\TesseractTest-snap` (the 2026-10-09 copy at
`user_version` 21) so migrations 0022 and 0023 ran on it; the database it replaced was moved to
`D:\TesseractTest-vault-pre-v016\`. The real Tesseract stayed open and untouched.

- **Migration: pass.** 21 → 23; 66 tagged or opted-out Objects re-stamped, unique, above every
  older watermark; no `modified_at` changed.
- **§ v0.31.30: 6 of 6 pass** (the tag edits through the IPC commands the screens call).
- **§ v0.31.31: 11 pass, 2 partly, 1 fail, 1 not run.** Fail, and a release blocker: the 28:30
  memo transcribed with timestamps on is 14,938 characters of partly garbled text against
  10,460 with them off (fix chosen by the user: v0.31.33, the desktop transcribes with
  timestamps off, then times the memo with `segment_memo`). Partly: a new memo's lines (only
  older timed memos were seen), and "memos without audio are not counted" (none on the test
  Vault). Not run: an edit on a phone-drafted memo surviving the queue.
- Also found: a killed app's `whisper-server` survives the restart's sweep; a skipped timing
  job's reason is only in the database; the test desktop exited on its own once between 21:34
  and 22:17 (no crash event; restarted). `KNOWN_ISSUES.md` § v0.31.31 and § "2026-10-12
  pre-release run".
- Left on the test Vault: three edited memo transcripts, a renamed image ("ThinkPad vs Colab
  v016 rename"), one trashed image, the tag changes above, and timings on 13 memos. Nothing
  left running.

## Run log, 2026-10-11: v0.21.5 on the TesseractTest desktop

Run by a Claude subagent over the test desktop's debug port, started 2026-10-09 and finished
2026-10-11 after a break. 7 boxes in § v0.21.5: 5 passed, 1 failed (the tag pass is 78% of
0.15.0's time, the box asks for 70%), 1 partly (memory; the box's "Shared doesn't climb" fails
on 0.15.0 as well).

Setup, because the earlier test Vault, AI folder and build folder were gone:
- Two `tauri build --no-bundle` exes with the TesseractTest override (`com.v3sper.tesseract.v031test`,
  port 7415, phone sync off, debug port 9333): this branch's working tree
  (`D:\cargo-target-v031test`) and, as the 0.15.0 baseline, a `git archive` of its base commit
  `89a5fc6` (release 0.15.0 plus the CI-only v0.31.28; `D:\cargo-target-v031test-base`).
- A new test Vault, `D:\TesseractTest-vault`: a `VACUUM INTO` copy of the real database made
  2026-10-09 (68 live Objects, 2 devices removed) plus a copy of `attachments/`. The Vault
  pointer of the test identifier now points there. AI folder `D:\TesseractTest-ai`, hard links
  to the real one. Before the first run, with no app open, `ai_tags_seen_hash` was cleared on
  every live Object with fewer than 2 AI tags (30 tag candidates); that database is kept in
  `D:\TesseractTest-snap` and was put back before each timed run.
- The real Tesseract stayed open throughout without a model loaded; other apps held 1.7–2.9 GB
  of VRAM, which is in every total above.
- Left in the test Vault: the pasted test notes, 4 images and 1 Bookmark from the last
  session. Nothing was left running.
## Run log, 2026-10-02: every open box, on the TesseractTest desktop

Run by a Claude subagent over the test desktop's debug port (v0.31.15 build, Vault A), the
database read read-only. Of the 53 open boxes, 23 ran: 13 passed (ticked above), 9 partly
passed, 1 failed (v0.17 Back from a note opened on a canvas). Each ran box has a dated note above.
Objects it made are titled "v0315chk …" and were left in the test Vault. `fetchLinkPreviews` was
off for 8 minutes and restored.

Not run, by reason:
- **A fresh profile, a Vault switch, a restart or the installer:** v0.1 (2), v0.30.2 (2),
  v0.30.11's Vault on the SSD.
- **Pairing, revoking, the port or `transcriptionMode`** (the test phone was paired and in use):
  v0.10 re-pair and port change, v0.12 stale re-push, v0.30.4 pairing from the QR, v0.31.11.
- **No USB drive, or hands needed:** v0.10 backup detection, v0.30.11 (5 of 8).
- **A backup would copy the private Vault to another disk:** v0.10 back up and retention,
  v0.30.4 and v0.30.11 back up now.
- **It would delete or replace files in the AI folder:** v0.5 graceful degradation, v0.28
  runtime and model downloads (the cuBLAS 12.4 runtime and the 574,041,195-byte model are on
  disk from 09-29), v0.30.8's move of the AI folder.
- **Already done in this copy:** v0.28's four stranded memos and the 28:30 one were transcribed
  by the real app on 09-22, before the copy was made.
- **Needs the phone:** v0.28 transcript reaches the phone.
- **Native only:** v0.30 OS notification, the tray's Run Sync.
- **This Vault can't reach it:** v0.30's empty feed (508 pending suggestions, 27 failed jobs).
- v0.30.8's Delete-key box is struck out.

Side effects: the bookmark check opened a test page in the user's real browser and probably a
study PDF in the OS viewer (the agent's block on the opener didn't take). The three Syncs
re-filed about 130 Objects each and refined every `mobile_draft` memo, including one the phone
run had just made.

## Run log, 2026-09-29: steps that needed the real mouse, a second device or the tray

Run by Claude on the TesseractTest desktop (the v0.31.1 build) with the user's permission to
take control of the machine: the real cursor and keyboard (`SetCursorPos`, `mouse_event`,
`keybd_event`), the tray found by revealing the auto-hidden taskbar and reading the overflow
flyout and its native menu through UI Automation, and the PC playing a second phone over
`POST /pair`. **PASS** means the step behaved as written.

- **v0.30.9** Native tooltips, never two at once, wheel, Alt+Tab: PASS (see the section).
- **v0.24.12** The tray icon is cream on the dark taskbar and switches live to a dark glyph
  when Windows' system mode goes light, and back: PASS (theme flipped for ~10 s and
  restored).
- **v0.19.7** (1) the icon sits behind the `^` overflow; (2) left-click restores a minimized
  window and brings it to the front; (3) the menu has Open Tesseract, Run Sync, Quit
  Tesseract; (3b) Run Sync with the window open gives the Board's own toast ("0 embedded ·
  50 filed · 0 new · 29 loose · 34 pinned untouched · 0 named · 3 tagged"); (3d) a second
  Run Sync while one runs says "Sync is already running."; (5) ✕ with close-to-tray on
  hides the window, the process stays and the server still answers; Open Tesseract brings
  it back with no duplicate toast: PASS. **FAIL, fixed**: (7) Quit left a loaded
  `llama-server` running (KNOWN_ISSUES § 2026-09-28 run); after the fix, nothing is left.
  Not judged: (3c)'s Windows notification (Do Not Disturb is on and an uninstalled exe has
  no app identity). Not run: 4 and 8 (a fresh Vault / config edits), the install-only steps.
- **v0.21** (2) a code used 2 min 21 s after it was shown is refused (410 "That pairing code
  has expired. Show a fresh one on the desktop."); (3) the dialog names the device, platform and IP, and *Don't pair* declines at
  once (403 "The desktop declined this pairing request."); (4) Esc does the same; (5)
  Approve pairs and lists the device; (7) at the cap a still-valid code is refused (409,
  naming Settings → Phone sync) with no dialog; (8) disconnecting one device refuses its
  token and leaves the phone live; (9) lowering the cap below the live count revokes
  nothing; (10) with the window hidden in the tray, a request brings it forward with the
  dialog: PASS. Not run: 12 (stopping Tailscale), 13 (no removable drive attached).
- **v0.14.5** Moving the AI models folder (on the test copy, `set_ai_data_dir` called
  directly, not through the folder picker) to another folder on D: and back: a 25 ms
  rename each way, and a semantic search loaded the embedder from the new place both
  times: PASS. The real `D:\Tesseract Vault\ai` was not touched.
- **v0.10** `scripts/api-smoke.ps1` against the test desktop, paired through the in-app
  approval: every scripted check passed, including the 25 s long-poll and the self-revoke.
- **v0.20.5 / v0.28.2** **FAIL, fixed**: "Retry failed" did nothing once a job had failed
  twice, and the failed count grew by one row per job per launch (76 for 16 jobs). After
  the fix, the next launch collapsed them to 26 pending.
- **v0.19.6 (c)–(d)** (7) "Strip and rebuild AI tags" removed 387 AI tag rows (51 tags left
  the vocabulary); all 33 user tags (65 rows) were still there afterwards. (8) The bookmark
  named in step 6 isn't in this Vault, so the worst polluted Object stood in: the "DAAD
  Germany scholarship" note had `remote-jobs`, `job-board`, `openai`, `app-ideas`,
  `startup-ideas`, and after the drain (38 Objects re-tagged in 200 s) it has none, the
  answer the step calls correct. (9) A note (DAAD: none), an image ("Exploring
  rust-lang.org/tools": none, was five agent/app tags), a voice memo ("Tesseract Spelling
  Mistakes": `spell-check`, `tesseract variants`, … plus its user tag) no longer share tags:
  PASS. (10) A note about a sourdough starter got the AI title "Sourdough starter feeding
  and baking schedule", no tags and no box, not nonsense: PASS. 124 AI tag rows exist after
  the drain, down from 387.

## Run log, 2026-09-28: the checklists above, on a TesseractTest desktop

Run by Claude at the user's request, newest phase first, as far as a script could reach. The
desktop was a `tauri build --no-bundle` exe (`TesseractTest`, own identifier, never installed,
port 7415) on a copy of the real Vault with a new Vault id; its AI folder was a set of NTFS
hard links (`D:\TesseractTest-ai`), so nothing could touch the real one. The window was driven
over the WebView's debug port: clicks, keys, `contextmenu`/`dblclick` events, and synthetic
`paste` events carrying their own `DataTransfer`, so the OS clipboard was never read or
written. Results were read from the DOM and from the test Vault's SQLite. A phone ("Tesseract
Test", paired over Tailscale) supplied the two-device steps. The real Tesseract was never
touched.

**PASS** means the step behaved as written, **FAIL** that it didn't; *not run* says why. Every
bug found is in `KNOWN_ISSUES.md` § "2026-09-28 test run: older phases".

- **v0.30.9** The tooltip bubble on a rail icon and on the sync pill, following the theme:
  PASS. Native tooltips and Alt-Tab: not run (they need the real mouse).
- **v0.30.8** Every confirm is the in-app dialog (Inbox, Notes, Custom Canvas, Empty Trash,
  Delete forever, delete a model, Disconnect); Cancel, Escape and a click outside keep
  things; focus starts on Cancel; dark in dark mode; no native window appeared (counted with
  UI Automation): PASS. The "select a card, press Delete" step asks for a shortcut that
  doesn't exist.
- **v0.30.7** The readable-zoom setting, re-framing on resize, the pill's drag and no
  animation, a Custom Canvas framed with no pill: PASS. **FAIL**: the real Inbox opens on the
  empty gap between the boxes and the phone captures.
- **v0.30.4** Row labels toggle their switches, the startup switch dependency, the Phone sync
  hint, rebind + the reset counter, focused Notes rows, `bun run tour`: PASS.
- **v0.30.3** Every other confirmation stops on Cancel: PASS.
- **v0.30** Retry failed jobs, the failed-jobs toast and its Open, the amber badge, the work
  pill, Sync's toast agreeing with the pill, the empty feed naming failures: PASS. **FAIL**: a
  trashed Object's pending job reads "in progress" forever. The hidden-window OS notification
  couldn't be judged (an uninstalled exe has no AppUserModelID).
- **v0.28** A memo with no audio is never queued; engine missing → "the transcription engine
  is not installed…"; model missing → "the transcription model is not downloaded…"; three
  attempts, then failed, with toast, Background work entry and badge; Retry keeps the reason;
  success clears it; a 44.1 kHz stereo memo transcribed word for word and got a title: PASS.
  **FAIL**: a tone-only memo became "*phone rings*" instead of "no speech found".
- **v0.27** The phone pill: placement, still through pan and zoom, beside the Inspector, absent
  on a Custom Canvas, blue then green one second after a phone capture, Sync now reaching the
  phone in 0.74 s, disabled with "Open the app on the phone to reach it." once the app closed,
  the Settings row using the same words, the popover's settings link: PASS. **FAIL**: with
  Phone sync switched off, the connected phone kept syncing and the popover kept saying
  "connected". Not run: revoking every device, the error path (needs the phone off
  Tailscale), the hour-long "synced Xh ago".
- **v0.26** An untitled, untranscribed memo is "Voice memo" on its card and in its view;
  titled memos keep their titles: PASS. The Timeline row says "voice memo" (lowercase).
- **v0.24.13** The titlebar shows the bare mark: PASS. The titlebar did not follow the app's
  Light/Dark setting (it follows Windows mode on this machine).
- **v0.24.12** The favicon is the mark: PASS. Tray, taskbar, Start tile: not run.
- **v0.24.11** Redirects (BBC 302, Wikipedia 301) get titles and thumbnails; 127.0.0.1 and
  127.0.0.1.nip.io are refused with the right reason; the nested switch's disabled state; the
  opt-in round trip; drawings save and reopen: PASS. **FAIL**: a YouTube link never previews
  (the 64 KB read cap). The Bookmark dialog accepts a URL with no scheme.
- **v0.24.9 / v0.24.7** Every box contains its cards; the box menu; flipping near the bottom;
  Tidy up; Lock/Unlock with Sync leaving a locked box alone; a box drag carries its cards:
  PASS. **FAIL**: Ctrl+Z after a box move leaves the frame drawn where it was dropped.
- **Search restyle, v0.24.3, "Search shows its results again"** The reported "Searching…" hang
  is gone; tag-only matches are found on both surfaces; the order is stable; a specific
  phrase gives a short list; history works by keyboard; Board/List: PASS. **FAIL**: arriving
  with a query opens Recent searches over the results; ✕ keeps the old results; gibberish
  returns 21 results.
- **Alt rebind** Alt+1…6, Ctrl+, and Ctrl+K; Ctrl+Q accepted, Ctrl+W and Alt+F4 refused; reset
  back to Alt+N; Alt+2 inside the editor types nothing: PASS.
- **Context menu placement** Menus flip up, left, and both at the window's edges: PASS.
- **v0.21** The pairing code appears only on demand, counts down from 1:59 and removes itself;
  the local-Wi-Fi switch moves the listener (on: 0.0.0.0, 401 on the LAN address; off: no
  connection): PASS. Steps that need a phone to scan: not run.
- **v0.20.6** Tag-from-Collection wording, Add tag, Never for these, a filing stamping the
  box's name: PASS. **FAIL**: Sync adds a second card for the same Collection.
- **v0.20.5** The Inspector's amber "Background work failed" block with the reason: PASS.
- **v0.20.4** New notes overlap nothing: PASS. They stack in a column and aren't in frame.
- **v0.20 Quick Open** Landing, drawn folders and chips, add and remove from both menus,
  appending, drag to the front, order and dense ranks surviving a relaunch, closing up after
  a removal: PASS.
- **Tailwind phases** Hovering the active rail or Settings item changes nothing, inactive ones
  highlight, the Inbox stays lit inside a Custom Canvas: PASS.
- **Inspector redesign** The Pinning row in all three states, pin glyph propagation,
  double-click rename, a rename surviving a preview refetch, per-section empty states: PASS.
  **FAIL**: clearing a title and saving does nothing.
- **v0.19.8** Every arrival re-fits (to the readable 60%), the Inspector re-centres an
  untouched view, creating a card doesn't move the view: PASS.
- **v0.19.7** Close to tray keeps the process and the server; a second launch reuses the
  window: PASS. Tray menu, login items, installer: not run.
- **v0.19.6** Sync put Goal Setting and Power Rangers in one box ("Discipline Goals"), the
  step 3 warning sign.
- **v0.19.5** No orphaned model servers after forced restarts; the embedder takes another port
  when 51737 is held: PASS. Killing `llama-server` mid-Sync didn't fail the pass, so the error
  path wasn't reached; the next Sync worked.
- **v0.18.4 / v0.19 / v0.19.1 / v0.19.4** Dragging out shrinks the box with "Removed from box ·
  Sync manages it again"; dropping back snaps into the grid; the corner never moves; trash
  and undo; "Pin in place (keep this spot)" / "Un-pin (let the box arrange it)"; four across;
  "Filed here by you…"; "Tag added" / "Tag removed · won't be suggested again": PASS.
- **v0.18.3** Paste de-duplication, near-misses, `?page=2`, a remark updating the comment and
  its undo, the Timeline's "Link already in the Inbox" with View, the Bookmark dialog still
  creating a card: PASS.
- **v0.18.1 / v0.18.2** A bare URL, a URL with words (kept as the comment), words on both
  sides, a trailing dot, prose, a schemeless domain and two links each land as the right
  type: PASS.
- **v0.18** Memo View opens in the app with summary and transcript; the phone's Opus audio
  plays; Back stops it: PASS.
- **v0.17** Create, open, breadcrumb, a note on the canvas, nesting with the Canvas button
  disabled at the depth cap, a trash dialog naming its 2 items: PASS.
- **v0.16** Ctrl+N from the Board, Ctrl+Shift+B/L/N, Ctrl+/, no navigation under a dialog, an
  image pasted on Settings ("Pasted image to Inbox" + View), undo scoped to its screen, the
  Keyboard pane refusing Ctrl+K (it names "Open search"), Ctrl+C and a bare letter, Escape
  cancelling, the locked Paste row: PASS.
- **v0.16.1** Rename from the card, pre-filled: PASS. **FAIL**: "Leave it empty to fall back to
  the AI-generated title" doesn't (the same bug as the Inspector).
- **v0.1–v0.12** A title derived from the first line; `[[` inserting a wikilink and a
  `manual_wikilink` relationship: PASS. **FAIL** (v0.9): the same query run twice in a row
  appears twice in Recent searches. § v0.8.5's "back-date, relaunch → purged" no longer holds
  (the purge is a daily job). Not run: seeded-topic Sync quality (v0.4/v0.5/v0.7), the API
  smoke test, backup, moving the AI folder, the theme passes.

## v0.31.15 — Disconnect on a phone that is working warns first (desktop)

**What changed:** Settings → Phone sync → Disconnect on a device row reads the phone's last report:
syncing (under 2 minutes old) gives "This phone is syncing right now…" with Wait / Disconnect
anyway; items waiting gives "This phone still has N items waiting to upload…" with Cancel /
Disconnect anyway; otherwise the old confirm. Plan:
`docs/plans/v0.31.15-disconnect-warns-and-vault-switch.md`.

- [x] **Mid-sync.** While the paired phone uploads the 150 MB test video, press Disconnect: the
      syncing text, Wait focused; Wait keeps the phone paired.
      *Run 1, 2026-10-01 19:28 (by Claude over the test desktop's debug port, a build from
      2388b4b): during the phone's 190 MB upload, "This phone is syncing right now. Disconnecting
      stops it; anything it hasn't sent stays on the phone until it pairs again." with Wait
      (focused) and Disconnect anyway; Wait closed it and the phone stayed paired.*
- [x] **Items waiting.** Phone offline with a capture waiting, its last report counting it: the
      count, Cancel / Disconnect anyway.
      *Run 2, 2026-10-02 07:47: a scripted phone (`v03115-fake-phone`, paired through the real
      `/pair` and approved) reported `ok` with 2 Objects and 1 file waiting; the row read "3
      waiting" and Disconnect asked "This phone still has 3 items waiting to upload. They stay on
      the phone until it pairs again." with Cancel (focused) / Disconnect anyway.*
- [x] **Neither.** An idle phone: "Disconnect “name”?" with Cancel / Disconnect, as before.
      *Run 1, 18:25: the older row of the same phone (left by Forget on this phone only): the
      ordinary "It stops syncing…" confirm with Cancel focused and Disconnect.*
- [x] **A stale "syncing".** Swipe the phone's app away mid-sync: after 2 minutes the dialog no
      longer says it is syncing (it may still count items waiting).
      *Run 2, 07:47–07:50: the scripted phone reported `syncing` (3 waiting) and never ended the
      run. 58 s later the dialog said "This phone is syncing right now…" with Wait; 2 min 18 s
      later it said "This phone still has 3 items waiting to upload…" with Cancel. The row read
      "3 waiting" both times (it also needs the phone connected to say "syncing"). The scripted
      phone was disconnected afterwards.*

## v0.31.16 — A note opened from somewhere has a Back (desktop)

**What changed:** Notes shows a Back button when a note was opened from another screen (a
Custom Canvas, Folders, Search, the Timeline); Back returns there. From the rail, no Back.
Plan: `docs/plans/v0.31.16-back-from-a-note.md`.

- [x] **From a canvas.** Inbox → a Custom Canvas → right-click a note → Open in editor: a Back
      button sits left of "Created …"; Back returns to that canvas, breadcrumb and all.
      *2026-10-02, browser mock (Playwright `back.spec.ts`): pass. Not yet on the test desktop.*
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): Back sits left of "Created …"; Back returned to the canvas with its breadcrumb.*
- [x] **From the rail.** The rail's Notes, any note: no Back.
      *2026-10-02, browser mock: pass.*
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): no Back.*
- [ ] **From Folders and Search.** Open a note from each; Back returns to that screen.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): partial. Search: Back returns to the results with the query. Folders root: fine. **A note opened inside a Collection goes Back to the Folders root, not that Collection**: the stack entry `{ kind: "folders" }` carries no selection (`App.tsx:94`) and `Folders.tsx:345` keeps it in `useState`.*

## v0.31.17 — Fixes from the 2026-10-02 run (desktop)

**What changed:** a saved number in Settings sits flush right (Apply goes before the field);
desktop-written titles bump `synced_at` so the phone pulls them. Plan:
`docs/plans/v0.31.17-fixes-from-the-2026-10-02-run.md`.

- [x] **Flush right.** Settings → Phone sync → Maximum devices (and Port, Backup → Snapshots to
      keep, Import's tag fields): the field lines up with the row's right edge; typing a new value
      shows Apply to its left without moving the field.
      *2026-10-03, browser mock (Playwright `settings.spec.ts`): pass. Not yet on the test desktop.*
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): all four rows: the field sits on the row's right edge, Apply appears to its left, the field doesn't move.*
- [x] **Titles go to the phone.** A link pasted on the desktop, after its preview: the phone's
      next sync pulls it with the page title.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): scripted phone: a pasted link whose preview landed after the first pull reached the next pull with its page title.*

## v0.31.18 — AI tags that fit the Object (desktop)

**What changed:** Sync applies an AI tag only if it fits the Object clearly better than its
average tag, at most 3 AI tags per Object, a Collection's hint from the tags people chose, and
one tag however it's spelled. Plan: `docs/plans/v0.31.4-tags-that-fit.md`.

- [ ] **On the TesseractTest copy:** Settings → AI models → Rebuild AI tags, then read 40 tagged
      Objects. Unrelated tags well under 10% of rows (32% on 2026-09-29), at least 80% of the
      related ones kept, judged as before.
      *2026-10-03 (TesseractTest desktop built from this branch, Rebuild AI tags over CDP): **not met.** The first press stripped 996 AI rows and
      re-tagged only 28 Objects (fixed: the rebuild now covers the whole Vault). The second, whole-Vault
      press took 19 min: 224 of 315 Objects tagged, 466 AI rows (was 996). Judged by hand on 20
      Objects from the 2026-09-29 real-Vault set: unrelated 18/47 rows (38%) before, **6/36 (17%)**
      after; related 17 → 20; 11 of the 17 related kept (65%). The 20 test notes of 2026-10-02 came
      out 42/59 unrelated, almost all `v0315chk keep` / `v0315chk-manual` / `v0315chk rust by hand`
      (hand tags whose word is in every one of their titles), and the nine recipes got no food tag at
      all. Details: `KNOWN_ISSUES.md` § "2026-10-03 tag test".*
- [x] **No Object has more than 3 AI tags**; one with 4 hand tags gets at most 1.
      *2026-10-03 (TesseractTest desktop built from this branch, Rebuild AI tags over CDP): 0 tags on 91 Objects, 1 on 80, 2 on 46, 3 on 98, none above (the
      5-tag drawing is in the Trash, which the rebuild leaves alone). The 4-hand-tags case is the
      unit test only.*
- [ ] **A box's hint**: a new note in a box whose members carry a wrong AI tag doesn't get it.
- [ ] **One spelling**: no Object ends up with both `app ideas` and `app-ideas`.
- [x] **Your tags are untouched** by the rebuild (opt-outs survive, user and import rows stay).
      *2026-10-03 (TesseractTest desktop built from this branch, Rebuild AI tags over CDP): 105 user rows and 69 opt-outs before and after.*

## v0.31.19 — Two config writers, an atomic config, and the cleartext-search gate (desktop)

**What changed:** every config read-modify-write holds one lock (`mutate_config`), `config.json`
and the Vault pointer are written through a temp file and a rename, and the phone's route check
adopts the desktop's current `allowLanFallback` instead of the one it cached at connect. Plan:
`docs/plans/v0.31.19-review-fixes.md`.

- [x] **Two writers at once.** With a paired phone that has a pending transcription-mode change
      (change it on the phone while the desktop is unreachable, then bring the desktop back),
      save an unrelated Settings change at the same moment the phone reconnects. Both survive:
      Settings shows the phone's mode, and the field you changed keeps its new value. Re-open
      Settings to confirm it came from `config.json`, not from the screen's own state.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): scripted phone's `PUT` raced against the Settings command 100 times: no field lost in `config.json` or the Vault mirror.*
- [x] **The mode still reaches the screen.** The phone's change arrives while Settings is open:
      the Transcription row updates on the `settings-changed` event, no reload needed.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): the AI models row changed within 200 ms of the scripted phone's PUT, no reload.*
- [x] **No temp files left.** After a few Settings saves, the app config directory and the Vault
      hold no `config.tmp` or `tesseract.config.tmp`.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): after ~105 writes, no `*.tmp` in the config folder, the Vault pointer folder or the Vault.*
- [x] **A Vault on a drive that is unplugged.** Change a setting with the Vault's drive removed:
      the change still saves (the mirror is best effort, ADR-0046) and no error dialog appears.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): not run: the test Vault is on C: and no removable drive is attached. Code read only (`vault.rs:630-633`).*
      *2026-10-06 (TesseractTest desktop built from f0d47c6, over CDP): simulated with a drive letter, not a USB drive: the test Vault mapped as `T:` (`subst`), the app started with `vaultPath` `T:\`, then `subst T: /d` while it ran. With `T:` present, flipping Settings → "Notify job failures" wrote `config.json` and the mirror 3 ms apart. With `T:` gone, the next flip saved to `config.json` (and read back after leaving and reopening Settings), the mirror kept its old value and time, the pointer was not rewritten, no dialog, no toast, the app kept running. The Inbox's images then 404'd (their files were on `T:`), which is expected. A real unplug also cuts the open database, which `subst` doesn't. Restored afterwards.*
- [ ] **The search gate follows the switch.** Phone paired and connected over the LAN with the
      fallback **off**: a semantic search works. Turn Settings → Phone sync → local-network
      fallback **on**, leave the phone connected, wait for its next sync (up to 60 s), then search
      on the phone: it must refuse with the cleartext sentence and fall back to keyword, without
      the query reaching the desktop. Before v0.31.19 the phone kept searching for the rest of
      its session. Turning the switch back off must restore semantic search the same way.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): partial, desktop half: `/health` and `/search` (200, then 403 `lan-fallback-is-cleartext`, then 200) follow the switch both ways. The phone refusing before it sends needs the real phone. Once, a reused keep-alive connection right after the rebind got 503 "phone sync is off" with sync on.*
      *2026-10-06 (TesseractTest desktop built from f0d47c6, over CDP; a fake device `v1006chk-phone` over HTTP): partial again, desktop half passes: fallback off, `/search` 200 hybrid; on, 403 `lan-fallback-is-cleartext` and `/health` says `lanFallbackEnabled: true`; off again, 200 hybrid. A keep-alive connection opened before each flip and reused after it got `503 phone sync restarted on this desktop; try again` with `x-tesseract-restarted: 1` (both directions), and the next request on a new connection 200. The phone refusing before it sends still needs the real phone.*
- [x] **Nothing else moved.** Phone sync on/off, a port change and a `vaultId` backfill (pair a
      second device) all still work — they share the new lock.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): sync off/on, port 7415 → 7416 → 7415, and pairing a second device all fine.*

## v0.31.21 — An attachment upload streams to disk (desktop)

**What changed:** `PUT /attachments/:id` no longer holds the file in memory. The body goes to a
`.part` file beside its destination and is renamed over it once whole; the ~210 MB cap is counted
while reading. Plan: `docs/plans/v0.31.21-streamed-attachment-upload.md`.

- [x] **A big file arrives.** Attach a 150–200 MB video on the phone and let it sync. It appears,
      it opens, and the desktop's memory does not jump by the file's size while it uploads (Task
      Manager, the `desktop.exe` working set).
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): scripted phone: a 180.8 MB video streamed through a growing `.part`; desktop.exe working set 48 → 51 MB peak.*
- [x] **Nothing is left behind.** After that upload the Vault's `attachments/` holds the file and
      no `*.part` file.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): the `.mp4` and no `*.part`.*
- [x] **A cancelled upload leaves nothing.** Start a big upload and put the phone in airplane mode
      half way: no `.part` file survives in `attachments/`, the Object has no broken attachment,
      and the next sync uploads it properly.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): partial. A connection closed half way (71 of 181 MB): the `.part` gone within 200 ms, no attachment row, the retry byte-identical. **A client that just goes silent kept a 40 MB `.part` for 183 s**, until it closed: no read timeout or keepalive (`server/mod.rs`), the read at `handlers.rs:657` waits for ever, and nothing sweeps `*.part` at startup. Airplane mode looks like that.*
      *2026-10-06 (TesseractTest desktop built from f0d47c6, which has v0.31.24's idle limit, over CDP; a fake device `v1006chk-phone` over HTTP, not a phone in airplane mode): pass, both ways. Closed at 70 of 181 MB: the `.part` gone 6 ms later. Silent at 40 MB with the socket open: `408 the upload stalled: nothing arrived for 60 s` at 60.0 s, the `.part` gone at 60.2 s. Each time no attachment row, and the retry uploaded all 180.8 MB, read back byte-identical, no `*.part` left in `attachments/`. A real phone's own retry is not covered here.*
- [x] **Photos and memos are unchanged.** A photo, a voice memo and a PDF all still arrive, and a
      phone memo still gets its desktop transcript (the `transcribe` job is queued by
      `record_attachment` now).
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): scripted phone: photo, PDF and memo arrived; the memo's `transcribe` job queued on its audio and the desktop transcript landed 26 s later.*
- [x] **The smoke script passes.** `scripts/api-smoke.ps1` against a running app: the two new
      attachment steps pass (a real file up and back, a traversal id refused).
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): **fail, in the script:** 37 steps passed, both new attachment steps among them, then `expected 204, got 200` at the transcription-mode step, which v0.31.22 changed to answer 200 with the winner. Script fixed 2026-10-04 (expects 200 and checks `mode`); not re-run.*
      *2026-10-06 (TesseractTest desktop built from f0d47c6): pass. `pwsh scripts/api-smoke.ps1 -Port 7415 -HostName 100.102.140.112` with `$env:TESSERACT_TOKEN` from a device paired as `v1006chk-phone`, so the script's three pairing steps were skipped (pairing itself went through `POST /pair` and the approval dialog; reusing that code got 409). The other 33 steps passed ("All scripted checks passed"), the two attachment steps and the mode PUT among them; the script revoked the device itself at the end.*

## v0.31.22 — The newer transcription-mode change wins (desktop)

**What changed:** `config.json` records when the mode was chosen, `/health` serves it, and the
phone's `PUT` is only taken when it is at least as new. Plan:
`docs/plans/v0.31.22-newest-mode-wins.md`; ADR-0050's 2026-10-03 amendment.

- [x] **The desktop's newer change stands.** Phone in airplane mode; change the mode on the phone;
      then change it differently in Settings → AI models; then let the phone back on the network.
      Settings still shows the desktop's choice, and it does not flip back when the phone syncs.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): scripted phone: the desktop's newer choice stood; every losing PUT was answered with the winner.*
- [ ] **The phone stops trying.** After the above, the phone's control shows the desktop's value
      with no "will be sent" note, and nothing changes on later syncs.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): not run: the phone's own screen. The desktop answers each losing PUT with the winner, which is what the phone adopts.*
- [x] **The phone's newer change still wins.** The other order: change it on the desktop first,
      then on the phone (offline), then reconnect. The phone's choice stands on both.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): desktop half: the phone's later change won on both.*
- [x] **A redundant write does nothing.** Choose the mode that is already in force on the phone:
      Settings does not flicker and `config.json`'s modified time does not change.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): answered with the stored value, not re-stamped; `config.json` and the mirror's modified times unchanged.*
- [x] **An older phone still works.** A phone build from before v0.31.22 (no `changedAt`): its
      change still takes effect, exactly as before.
      *2026-10-04 (TesseractTest desktop built from the PR 33 merge, over CDP; "scripted phone" = a fake device paired through `POST /pair` and the approval dialog, so the desktop half only): a PUT with no `changedAt` was stamped on arrival and took effect.*

## v0.31.23 — Re-tag what you choose, in the background (desktop)

**What changed:** Rebuild AI tags asks which Objects (Everything, Created in the last N days,
The last N changed, One Collection) and how long that is, then runs one background job per
Object with a filling bar and Cancel, in Settings → AI models and Insights → Background work.
Search and Timeline re-tag their ticked rows, a card's menu has "Re-tag", and Folders' "Re-tag
with AI" is the same job. Sync stays usable. Plan:
`docs/plans/v0.31.23-retag-what-you-choose.md`. The browser mock covers the screens
(`tests/visual/retag.spec.ts`); everything below needs the real drain and model.

*2026-10-04 run: TesseractTest desktop built from the v0.31.23 merge (8566e2b), then rebuilt with
the v0.31.25 Cancel fixes, driven over CDP by a Claude session; tags compared by read-only
snapshots of the test Vault before and after each step (job folder `tmp\checks\v03123\`). One
Collection ("v0315chk Keep", 5 Objects) had tag suggestions turned off for the run and back on
after. 10 of 10 pass, Cancel only after two fixes (`KNOWN_ISSUES.md` § "2026-10-04 re-tag run").*

- [x] **Only the chosen range.** On the TesseractTest copy, count AI rows per Object
      (`SELECT object_id, COUNT(*) FROM object_tags WHERE source='ai' GROUP BY 1`), then Rebuild
      AI tags → *Created in the last 7 days*. The dialog's count matches the Objects created in
      the last 7 days (less pinned ones); when the run ends only those Objects' AI rows changed,
      and every other Object's are identical to before.
      *2026-10-04: the dialog said "225 Objects · about 14 min"; an independent query (the
      candidate rules: embedded, not pinned, Collection takes suggestions) gave the same 225 ids
      and the run's jobs were exactly those. "Less pinned ones" undercounts the rule: unembedded
      Objects and the opted-out box are left out too. After the run, 185 of the 225 had new AI
      rows (40 came back identical), no Object outside the 225 changed, no `user` row and no
      opt-out changed. It took 5 min 48 s.*
- [x] **Quit half-way, relaunch.** Start *Everything*, quit from the tray at about 40%, relaunch:
      the bar comes back at about the same percentage and carries on; every Object it hadn't
      reached still has exactly its old AI tags.
      *2026-10-04: Everything (287) quit at 40% (117 done) through `plugin:process|restart`, the
      tray Quit's own `app.exit` path (the tray icon wasn't clicked: both apps' icons sit in
      the same tray). All 169 Objects not reached had exactly their old AI tags. After relaunch
      Settings and Background work both showed "Re-tagging · 41%"; the bar sat still for about
      80 s (startup work and the model load), then carried on to 287/287, none failed.*
- [x] **Cancel.** Start a run, press Cancel part-way: no question, the bar goes, the toast says
      how many were re-tagged; those keep their new tags, the rest their old ones, and Background
      work shows no re-tag jobs waiting.
      *2026-10-04: **failed twice, fixed in v0.31.25.** First: Cancel at 5 of 40 said "the other
      35 keep their tags", then 7 more Objects were re-tagged (the drain held a batch of 16 jobs).
      Second, after that fix: Cancel before the first job finished said "5 Objects re-tagged;
      the other 40 keep their tags" (the previous run's 5). On the build with both fixes: Cancel
      at 9 of 40, no question, bar gone at once, toast "Stopped. 9 Objects re-tagged; the other
      31 keep their tags."; only those 9 changed, nothing more in the next 40 s, no re-tag job
      waiting.*
- [x] **Sync while a run goes.** Press Sync mid-run: it finishes in its usual time (embeds a note
      made a moment before, files as usual), and no Object with a re-tag job still waiting was
      tagged by that Sync. The bar carries on afterwards.
      *2026-10-04: at 183 of 287, a note made the second before: Sync took 50 s ("1 embedded ·
      148 filed · … · 15 tagged"), against 53 s for the same Sync with no run going. The 99
      Objects still waiting kept their AI tags; the 15 it tagged were the new note and 14 the run
      had already done (they came out with fewer than 2 AI tags, so Sync asks again: the open
      issue (c) of the 2026-10-03 tag test). The run went from 184 to 188 in the next 20 s.*
- [x] **Search.** Search, filter, untick two rows, "Re-tag these": the confirm says how many and
      how long; exactly the ticked Objects get `suggest_tags` jobs (`sync_jobs`), the two unticked
      none.
      *2026-10-04: "rust", List view, 19 results, the two "Learn Rust" rows unticked: the button
      said 17, the confirm "Re-tag 17 Objects? … (under a minute)", and the run's 17 jobs were the
      ticked 17 by title; neither "Learn Rust" Object got one. No filter was set.*
- [x] **Timeline.** Same with Timeline's checkboxes; unticking a row doesn't open it.
      *2026-10-04: Collection filter "Next Steps" (4 rows), one unticked: still on Timeline,
      "Re-tag these 3 results", confirm for 3, and the 3 ticked got jobs, the unticked none.*
- [x] **A card.** Right-click a card → Re-tag: no dialog, a toast, and that card's AI tags are
      redone (its own and imported tags unchanged).
      *2026-10-04: "Claude SubAgents" on the Inbox: no dialog, toast "Re-tagging 1 Object in the
      background."; AI tags went from 2 to 3 (`subagent-roles` added), its `claude code` user tag
      stayed, and no other Object changed. The test Vault has no imported tags.*
- [x] **The end.** The bar reaches 100%, goes, and the toast says how many were re-tagged; the
      next Rebuild's estimate uses this run's timing.
      *2026-10-04: watched in Insights → Settings: "Re-tagging · 100%" for 1.3 s, then gone;
      toast "Re-tagged 225 Objects."; the next preview used 1.45 s per Object instead of 3.6
      (225 now "about 6 min"; the run had taken 5 min 48 s).*
- [x] **Never touched.** A pinned Object, an Object in a box with tag suggestions off, your own
      and imported tags, Collection Tags and opt-outs are all unchanged by any of the above.
      *2026-10-04, across every run above: the pinned note and the 5 Objects in the opted-out
      box got no job and kept their tags; no Object's `user` tags changed (87 Objects, which
      include the Collection Tags); the 70 opt-outs identical. No imported tags to check.*
- [x] **The Inbox pill** counts the jobs and doesn't move; no bar on the Inbox.
      *2026-10-04: mid-run the work pill read "223 in progress · 30 failed", then 220 six
      seconds later; nothing in the dock animated; no progress bar on the Inbox.*

## v0.31.24 — Fixes from the 2026-10-04 desktop run (desktop)

**What changed:** see ROADMAP § v0.31.24.

- [x] **Back to the Collection.** Folders → a Collection → open a note → Back: that Collection, not
      the Folders start page. The rail's Folders still opens on the start page.
      *2026-10-04, browser mock (Playwright `back.spec.ts`): pass.*
      *2026-10-04 (TesseractTest desktop, over CDP): Folders → "Rust Exploration" → double-click
      the note "example-v031.com is down" → Notes with a Back → Back: the Collection's list again
      (the note and its siblings), not Notes. Inbox → Folders opens on the start page (Quick
      Open, Recent). Clicking the rail's Folders while a Collection is open leaves that
      Collection open (as before v0.31.24); the user chose the start page, fixed in v0.31.25.*
- [x] **A stalled upload leaves nothing.** Start a big upload from a client that then stops
      sending without closing: within about a minute the `.part` is gone and the Object has no
      attachment row; the next sync uploads it.
      *2026-10-04 (TesseractTest desktop, a fake phone `v0325chk-phone` over HTTP): 40 MB of the
      180.8 MB video sent, then silence with the socket open: at 60.0 s the client got `408
      {"error":"the upload stalled: nothing arrived for 60 s"}` and the `.part` was gone at
      60.2 s; no attachment row. The retry uploaded all 180.8 MB, read back byte-identical.*
- [x] **Leftovers are swept.** A `.part` file older than 2 minutes in the Vault's `attachments/`
      is gone after phone sync starts (or the app restarts); a finished attachment is untouched.
      *2026-10-04: a 4 KB `v0325chk-sweep.….part` dated 5 minutes back; Phone sync off then on in
      Settings: the file was gone, and all 141 finished files kept their name, size and date.*
- [x] **After the local-Wi-Fi switch,** a request on an old connection is answered "phone sync
      restarted …" with `x-tesseract-restarted: 1`, and the phone's sync still succeeds.
      *2026-10-04, desktop half: a keep-alive connection opened before the switch, used after
      it, got `503 phone sync restarted on this desktop; try again` with
      `x-tesseract-restarted: 1`, both turning local Wi-Fi on and turning it off again; a fresh
      connection got 200 each time. The phone's resend needs a test APK (`mobile_test.md`
      § v0.31.24).*
- [x] **The smoke script passes** end to end (`scripts/api-smoke.ps1`).
      *2026-10-04: every step passed ("All scripted checks passed"), including v0.31.22's
      mode PUT; pairing approved in the app over CDP, the device revoked itself, the mode
      restored to Both by the script.*
- [x] **A paste lands outside every box.** On a busy Inbox, Ctrl+V three times and "+ Note": no
      new card is inside a box or filed into one.
      *2026-10-04 (test desktop rebuilt with the fix, synthetic paste events over CDP): before,
      the second of three pastes and a "+ Note" landed inside the Takyon box and were filed into
      it; after, three pastes landed outside all 30 boxes, none filed.*


## v0.31.25 — Cancel stops a re-tag run (desktop)

**What changed:** see ROADMAP § v0.31.25. The rest of a re-tag run is checked under § v0.31.23.

- [x] **Nothing is re-tagged after Cancel.** Start a run of 40, Cancel at about 10: the toast's
      two numbers add up to 40, only the Objects it says were re-tagged changed, and a minute later
      still nothing else has.
      *2026-10-04 (TesseractTest desktop, over CDP): Cancel at 9 of 40, "Stopped. 9 Objects
      re-tagged; the other 31 keep their tags."; 9 Objects' jobs done, AI tags changed on 2 of
      them (7 came back the same), none on any other Object then or 40 s later. Before the fix,
      7 more changed after the Cancel.*
- [x] **Cancel before anything is done** says 0 re-tagged, not the previous run's number.
      *2026-10-04: checked by the cargo test only; on the desktop the bug showed as "5 Objects
      re-tagged; the other 40 keep their tags", and the rebuilt app's Cancel above came after
      jobs had run.*
- [x] **The rail's Folders leaves an open Collection.** Folders → a Collection → click Folders in
      the rail (and, separately, Alt+3): the start page (Quick Open, Recent). Then open a note from
      a Collection and press Back: that Collection, as in § v0.31.24.
      *2026-10-04 (TesseractTest desktop rebuilt with the fix, over CDP): rail → start page,
      Alt+3 → start page, Back from "example-v031.com is down" → "Rust Exploration". Before the fix
      the rail left "Rust Exploration" open.*

## v0.21.5 — AI title, naming and tag calls run two at a time (desktop)

**What changed:** the generative model's server starts with two slots (`-np 2`) and twice the
context (`-c 8192`, 4096 per slot), and title/summary jobs, Collection naming and Sync's tag pass
send two requests at a time instead of one. Captioning and Rebuild AI tags (re-tag jobs) are
unchanged. Plan: `docs/plans/v0.21.5-generative-concurrency.md`. Nothing on screen changes; every
box here is about speed, memory or the same results as before.

Setup: the TesseractTest desktop, a GPU-monitoring window open (`nvidia-smi -l 1`, or Task
Manager → Performance → GPU, which also shows "Shared GPU memory"). For the timings, keep a copy of
the test Vault's database from before the first run and put it back before the second, so both
builds see the same work.

- [x] **The server has two slots of 4096.** While the generative model is loaded (during a Sync's
      tag pass or a title drain), find its port (`Get-NetTCPConnection -OwningProcess` of the
      `llama-server` holding the 8B model) and open `http://127.0.0.1:<port>/slots`: two entries,
      each `n_ctx` 4096. The captioning server's `/slots` is as it was before.
      *2026-10-11 (TesseractTest desktop, over CDP; see the run log): this build's generative
      server runs `-c 8192 -np 2` and `/slots` lists 2 slots, `n_ctx` 4096 each, after every Sync
      and title drain. 0.15.0's test build (`-c 4096`, no `-np`) lists 4 slots of 4096 sharing
      one cache. The captioning server is unchanged: `-c 4096 --mmproj …`, no `-np`, `/slots`
      4 × 4096.*
- [ ] **A tag pass is faster.** Make Sync's tag pass ask about at least 20 Objects (25 new short
      notes, embedded, i.e. the work pill idle; or, with the app closed,
      `UPDATE objects SET ai_tags_seen_hash = NULL` for 25 Objects with at most one AI tag). Time
      the Sync on release 0.15.0's test build, put the database back, time it on this build. This
      build's time is at most 70% of 0.15.0's (the plan expects 1.5–1.8× faster, not 2×).
      *2026-10-11: **faster, but not by enough (78%).** 30 candidates (seen hash cleared on every
      live Object with < 2 AI tags), the same database restored before each run, `run_sync` timed
      over IPC, queue idle and no model loaded at the start. 0.15.0: 52.5 s and 50.2 s (19 tagged
      each). This build: 39.5 s and 40.6 s (18 and 20 tagged). Mean 40.0 / 51.3 s = 78%, 1.28×.
      Both times include loading the 8B model (~6 s) and the embedder; leaving that out still
      puts it near 75%. The other boxes don't explain it: no failed calls, and the server's
      dedicated memory is about the same as 0.15.0's (next box).*
- [ ] **No memory spill.** During that Sync, and during a title drain: dedicated GPU memory peaks
      under 7.0 GB and "Shared GPU memory" doesn't climb. A spill doesn't crash anything, it only
      makes the run several times slower, so a slower run than 0.15.0's means this, not a bad batch.
      *2026-10-11: **partly; can't be read as written.** Sampled from Windows' GPU memory
      counters (whole card and per process). Other apps held 1.7–2.9 GB of the 8 GB card, which
      sets the totals: Sync peaks 7.2–7.6 GB (0.15.0: 7.5 GB), title drain 6.9–7.05 GB. The
      generative `llama-server` itself: 4.82–4.93 GB dedicated (0.15.0: 4.73–4.80) and
      1.06–1.10 GB shared (0.15.0: 0.65), steady from load to exit, also during a title drain
      that had about 1.2 GB of VRAM free. So the extra shared memory is the same with or without
      room on the card; probably host-side buffers for the second slot rather than the driver
      moving VRAM out, but the counters can't tell the two apart. The card-wide "Shared" figure
      climbs about 1 GB on both builds whenever a model loads, so "doesn't climb" fails on
      0.15.0 too. No run was slower than 0.15.0's.*
- [x] **A long note still gets a title.** A note of 12,000+ characters (paste a long article) gets
      an AI title and summary, and the Background work panel shows no failed `title_summary` job.
      This is the "each slot gets only part of `-c`" failure the plan warns about.
      *2026-10-11: a 14,000-character paste (`TAILSCALE_RESEARCH.md`, links removed) became a
      note and was titled "Tesseract's Tailscale integration and requirements" with a
      334-character summary, 6 s after the paste; its `title_summary` job is `done`, no job
      failed. The first try pasted the same text with one URL still in it; it became a Bookmark
      (`KNOWN_ISSUES.md` § v0.21.5).*
- [x] **Tags look like before.** The Objects that pass tagged get at most 3 AI tags, no duplicate
      spellings, and the tags read as sensibly as a 0.15.0 pass on the same notes.
      *2026-10-11: across both builds' two Syncs, no Object over 3 AI tags, no duplicate within
      an Object, no tag in two spellings. The tags differ between runs about as much on one
      build as across builds (0.15.0 vs itself: 8 of 21 changed Objects got different tags; this
      build vs itself: 9 of 20; across: 14 of 22). They read the same: e.g. "Strix" → docker,
      strix-security; "Brave Search API account creation form" → registration,
      terms-of-service, on both.*
- [x] **A failure stays one failure.** Trash one of the Objects during a title drain of several:
      the drain carries on and the other Objects get their titles.
      *2026-10-11: 6 notes pasted; when the first 3 were titled, the 4th (claimed in the same
      batch of 4, its call in flight) was trashed. The drain went on: the 5th and 6th were titled
      in the next batch, no job failed. The trashed note's call still finished and wrote its
      title to the trashed Object (job `done`). Two earlier drains of 6 without a trash: 31 s
      with the model loading, 19 s.*
- [x] **Captioning still works**: paste an image and it gets a caption-made title (the drain swaps
      the generative model out for the captioning one).
      *2026-10-11: three pasted PNGs (a drawn house) were captioned and titled, e.g. "Red house in
      a grassy field with blue sky and yellow sun", 37–57 s each including the model swap; the
      `caption`, `embed_text` and `title_summary` jobs are `done`.*

## v0.31.30 — Tag changes reach the phone (desktop)

**What changed:** every desktop write of an Object's tags moves its pull clock (`synced_at`), and
migration 0022 moves it once for every live tagged Object (ADR-0053). The phone half, and the
Browse Tag view itself, is `mobile_test.md` § v0.31.30. Use the TesseractTest desktop; to see a
row's clock without a phone, read `GET /objects?since=<a recent serverTime>` with a paired
token, as `scripts/api-smoke.ps1` does, or the database copy.

- [x] **The upgrade.** Open a copy of a Vault from before v0.31.30: it opens normally, at
      `user_version` 22, and `SELECT COUNT(*) FROM objects WHERE synced_at > 0` grew by about the
      number of live tagged Objects. Nothing on the Timeline, Notes or Search moved or changed
      its date.
      *2026-10-12, test desktop built from main `a25ba52`, on `D:\TesseractTest-snap` (a
      `user_version` 21 copy): opened normally at 23 (0022 and 0023 both ran). All 66 live
      Objects with a tag or an opt-out got a unique `synced_at` above the old highest watermark
      and at or above the start time; no `modified_at` or `created_at` changed and no untagged
      Object moved. The count of `synced_at > 0` grew by only 2 (85 → 87), because 63 of the 66
      already had a non-zero `synced_at`: the box's count is the wrong measure, the values are
      what matters.*
- [x] **A tag added by hand on a pinned Object** (Inspector → Tags → add): that Object is in the
      next `GET /objects?since=` page; its date on the Timeline is unchanged and it did not jump
      to the top.
      *2026-10-12: "I was Bearish on AI" (pinned) + `goal-setting`: `synced_at` became the
      Vault's highest watermark, `modified_at` unchanged. Driven through `add_tag`, the command
      the Inspector calls, not the Inspector itself. The phone then listed it under the Tag.*
- [x] **A tag removed by hand on an Object you filed yourself**: the same.
      *2026-10-12: `docker` removed from "tesseract container lock on desktop" (hand-filed), and
      `iso` from the pinned note: both moved `synced_at` only.*
- [x] **A merge** (Folders → Tags → Select two → Merge): every Object that carried the loser is
      in the next pull; Objects that only carried the survivor are not.
      *2026-10-12: `claude-loops` into `claude code` (`merge_tags`): the loser's one Object moved,
      the survivor's other two did not.*
- [x] **A re-tag** (right-click a card → Re-tag): once its job is done, that Object is in the
      next pull. (Don't judge this by a Sync run: Sync re-stamps every Object it files anyway,
      ADR-0028.)
      *2026-10-12: `start_retag` on one note; when the job finished its `synced_at` had moved
      (the model picked the same two tags).*
- [x] **Adding a tag the Object already has** (same name, other case): nothing new in the pull.
      *2026-10-12: `TESSERACT` on an image tagged `tesseract`: returned the existing tag,
      `synced_at` unchanged.*

## v0.31.31 — The memo view's extras: edit, search marks, tap a line (desktop)

**What changed:** see ROADMAP § v0.31.31 and ADR-0054. Use the test desktop (a copy of the Vault,
never the real one), with the audio slot installed. Note a memo's title, AI title and summary
first.

**Edit**

- [x] **Edit and Save.** Open a memo → Edit: a text box with the transcript, a blank line between
      paragraphs, the caret in it; Save is off. Change a word → Save: "Transcript saved", the new
      words, "Edited" beside "Transcript".
      *2026-10-09/11, browser mock (Playwright `memo.spec.ts`): pass. Not yet on the test desktop.*
      *2026-10-12, test desktop (`a25ba52`): pass on "Reel idea - dust on an outdated app"
      ("make a wheel" → "make a reel"): the caret in the box, Save off until the change, the
      toast, the words, "Edited". Every memo on the test Vault is one paragraph, so the blank
      line between paragraphs wasn't seen.*
- [x] **The title stays; the AI title and summary are redone.** After the Save, and after a restart,
      the memo's own title is the one noted. Once the queue has drained, the AI title and summary
      describe the corrected words (Insights → Background work shows a "Titles & summaries" job).
      *2026-10-12: `title` stayed "Reel idea - dust on an outdated app" after the Save and after a
      restart; `transcript_by` `'user'`; a `title_summary` job (no `title` job) rewrote the AI
      title from "Outdated app with dust and cloth animation" to "Outdated VS Code app reveal in
      a reel".*
- [x] **Cancel, Escape, an empty box, Ctrl+Enter.** Cancel and Escape keep the old transcript; an
      emptied box can't be saved; Ctrl+Enter saves.
      *2026-10-09, browser mock: all four pass.* *2026-10-12, test desktop: all four pass.*
- [x] **Search finds the new words at once** (keyword mode); a word the edit removed no longer finds it.
      *2026-10-12: a new word added by an edit ("zanzibarquux", and the prefix "zanzibar") found
      the memo at once; "wheel", which the edit removed, found nothing.*
- [ ] **Nothing automatic writes over it.** Edit a short memo the phone drafted before the desktop
      transcribed it: no `transcribe` job runs for it, and the edit survives the queue and a phone
      sync.
      *2026-10-12: not run (needs a memo the phone drafted, i.e. a recording).*
- [x] **The phone gets the edit** (`mobile_test.md` § v0.31.31), and **an edit made on the phone
      arrives here** marked "Edited", re-titled once.
      *2026-10-12: pass both ways. The desktop's edits reached the test APK marked "Edited"; an edit
      made on the phone arrived as `'user'` with its timings cleared, showed "Edited" here, got
      one `title_summary` job (AI title "Mobile memo editing in stream chat"), and that title went
      back to the phone.*

**Search marks**

- [x] Search (Ctrl+K, Enter) for a word in a memo's transcript, open the memo from the results: the
      word is marked and scrolled into view; a prefix ("verif") marks "verification".
      *2026-10-11, browser mock: pass (one mark, in view).*
      *2026-10-12, test desktop: "pellicular" marked in a 0:16 memo; the prefix "industr" marked
      "industries" in the last lines of the 28:30 memo, scrolled into view. The mark is a faint
      grey, readable in the light theme.*
- [x] A memo the search found only by meaning or a tag shows no marks; the same memo opened from the
      Inbox shows none. *Mock: the Inbox half passes.*
      *2026-10-12, test desktop: "orthography errors" found the spelling memo by meaning only: no
      marks. The same memo opened from the Timeline: no marks.*

**Lines you can click**

- [x] **A new memo has lines.** Record a memo on the phone in `desktop` mode (or let the desktop
      re-transcribe a draft): its Memo View shows one line per sentence or so; clicking a line plays
      from there and lights it; the lit line follows playback. *Mock: click lights the line (the
      mock's audio can't play).*
      *2026-10-12, test desktop, partly: no new memo was recorded. On an older memo given timings
      by the run below ("Building a physical alarm system…", 21 lines), a click on line 11 played
      from 0:45 (muted) and lit it; 6 s later line 13 was lit. The header says 1:29 and the player
      1:31 for that memo (the stored length is shorter than the file).*
      *2026-10-12 (later), test desktop with v0.31.33–35: pass. A 2:44 memo recorded on the test APK
      (phone transcript and timings, `both` mode) showed 53 clickable sentences here; a click played
      from its start and lit it. The 2:28 memo re-transcribed by the desktop got its lines from
      the v0.31.33 timing job (32 sentences). Lines are now sentences in one paragraph (v0.31.35).*
- [x] **An edit removes them**: after Save the transcript is paragraphs again, nothing to click.
      *2026-10-12: a 3-line memo edited and saved: 0 lines, one paragraph, `transcript_segments`
      NULL.*
- [ ] **The long memo still transcribes cleanly with timestamps on.** Re-transcribe the 28:30 memo
      (or the longest on the test Vault): no repeated tail ("I am telling you…"), about as long as
      before (v0.28 measured 10,514 characters with `-mc 0`).
      ***2026-10-12: fails; a release blocker, to be fixed in v0.31.33.*** The test desktop's own
      `whisper-server` (same flags, `-nt -mc 0`), given the 28:30 memo's audio the way
      `transcribe` sends it (`verbose_json`, `no_timestamps=false`): no repeated tail, but
      **14,938 characters** in 462 segments, against **10,460** with timestamps off (the same
      server, `json`). The extra text is garbled quoted fragments ("You can say, "I" "Sign"
      "Redness""). The timings run skipped this memo for the same reason (63% of the words the
      same). Per-request `no_timestamps` itself works: the 2:28 memo gave 34 timed segments with it
      false and 5 untimed blocks with it true. `KNOWN_ISSUES.md` § v0.31.31.*
      *Superseded by v0.31.33: the transcript request has timestamps off again, and the 28:30 memo
      re-transcribed on 2026-10-12 is byte-identical to its pre-v0.31.31 text (§ v0.31.33).*

**Timings for older memos (Settings → AI models → Background work → Memo timings)**

- [x] **Find timings…** shows a count, minutes of audio and an estimate; Start → a toast, a bar
      "Finding timings · N%" with Cancel, the same in Insights → Background work.
      *2026-10-11, browser mock: dialog, Start, bar, Cancel from Background work: pass.*
      *2026-10-12, test desktop: "15 memos · 42 min of audio · about 5 min"; Start → "Finding
      timings for 15 memos in the background.", the bar in Settings and in Insights → Background
      work; Cancel from the bar: pass.*
- [x] **A run on the test Vault**: when it ends, the toast counts timed / skipped / failed; timed
      memos have clickable lines whose words are exactly the stored transcript (unchanged — compare
      a memo's text before and after); a skipped memo's job row says why. Restart mid-run: the bar
      comes back and the run continues. Cancel: the rest are left untouched.
      *2026-10-12: 13 timed, 2 skipped, 0 failed, in about 2 minutes. Every memo's `content`,
      `content_text` and title are byte-identical before and after; segments are real (median
      2.5–5 s, longest 12.6 s, last end = the memo's length). Restarted (process killed) at 6 of
      15: the bar came back at 40% and the run went on. A second run over the 2 skipped,
      cancelled at once: "Stopped. 0 memos got timings; 2 not reached.", neither touched; run to
      the end: "Timings found for 0 memos. 2 memos left without: the words didn't match closely
      enough." The reason per memo ("the re-run heard different words (63% the same, 90%
      needed)…") is in the job row's `last_error`, but no screen shows it: the job is `done`, and
      only failed jobs list their errors. Also found: the killed app's `whisper-server` outlived
      it (`KNOWN_ISSUES.md` § v0.31.31).*
- [ ] **Edited memos and memos without audio are not counted** in the dialog.
      *2026-10-12, partly: 16 memos, 1 edited → 15; after two edits and the run, 2 (only the
      untimed ones). The test Vault has no memo without audio, so that half wasn't seen.*
- [x] **The phone gets the timings** by its next sync (`mobile_test.md` § v0.31.31).
      *2026-10-12: pass: the phone showed one line per segment on a memo timed by the run.*

## v0.31.33 — Desktop transcripts with timestamps off; timings from a second pass

Test desktop, a build of this branch. Background work is Insights → Background work; memo
timings are Settings → AI models → Background work → Memo timings.

- [x] **The long memo's transcript is clean again.** Re-transcribe the 28:30 memo (or a copy). The
      transcript is close to 10,460 characters (not ~14,900), with no runs of quoted fragments.
      *2026-10-12, test desktop from `a25ba52` + the v0.31.33–35 working tree: pass. There is no
      button to re-transcribe, so a `transcribe` job was added to the test Vault's `sync_jobs` with
      the app closed (twice, for the 28:30 and the 2:28 memo). The 28:30 memo's new transcript is
      **byte-identical to the stored pre-v0.31.31 one: 10,514 characters of `content_text`, no
      quote marks** (whisper-server's raw reply was 10,460 in the 2026-10-12 measurement; the
      stored text adds paragraph breaks). It took about 14 s with the slot warm, about 30 s from
      a cold start. The request shape itself was not captured on the wire; the result matches the
      timestamps-off reply and the code path is `inference_fields(false)`.*
- [x] **One timing job follows it.** Right after, Background work shows one "Memo timings" job for
      that memo, and no second one however often the drain runs. It runs after the memo's title
      appears, not before.
      *2026-10-12: pass. Each re-transcribed memo got exactly one `segment_memo` row with `auto = 1`
      (Background work's "Memo timings" count went 17 → 19), none later through several drains.
      Both memos already had AI titles, so "after the title" was only seen as the phase order:
      the `title_summary` job waiting at start finished before the timing job ran.*
- [x] **Its result is honest.** The job either gives the memo tappable lines (Memo View: one line
      per segment, a click plays from there) or is "skipped" with a reason such as "the re-run heard
      different words (NN% the same, 90% needed)". The transcript text is unchanged either way.
      *2026-10-12: pass both ways. The 2:28 memo (its words changed by the re-transcription, 1,666 →
      1,477 characters, close to the 1,485 of the timestamps-off measurement) got 32 timed
      sentences; a click on "Play from 0:23" played from 0:23 and lit that sentence. The 28:30 memo
      was skipped, `last_error` "the re-run heard different words (63% the same, 90% needed), so
      its timings would not fit", its text unchanged. So the 28:30 memo never gets timings; see
      `KNOWN_ISSUES.md` § "2026-10-12 pre-release run".*
- [ ] **A short memo gets lines.** Record or share a 10–30 s memo, let the desktop transcribe it;
      within a drain or two its lines are tappable and the transcript did not change.
      *2026-10-12, not reached: a short speech memo could not be put on the phone (sharing a file
      needs the Files app in front, which the run's permission check refused; the one recording
      made was 2:44 and transcribed by the phone, timings included). The desktop half was seen on
      the 2:28 memo above.*
- [x] **Settings doesn't show it as a run.** While an automatic timing job waits (or just after
      one ran), Settings → Memo timings shows no progress bar and no "last run" from it.
      *2026-10-12: pass. `memo_timings_progress` read while the 28:30 memo's automatic job waited,
      and again after both automatic jobs ran, returned the earlier user run (2 memos, inactive);
      Settings → AI models showed "Find timings…" with no bar.*
- [ ] **Cancel leaves it.** Start a Memo timings run, let a desktop transcription finish during it,
      press Cancel: the run's jobs go, the automatic one still runs.
      *2026-10-12, not reached: needs a run with jobs left while a new memo is transcribed; the test
      Vault had one memo eligible for a run (the 28:30 one) and no new memo could be shared.*
- [x] **A run adopts a waiting one.** With an automatic job waiting, start a run: the run's total
      equals the number the dialog promised.
      *2026-10-12: pass, through the dialog's own IPC calls fired by a script the moment the 28:30
      memo's automatic job appeared: `memo_timings_preview` 1 memo, `start_memo_timings` 1,
      progress total 1; the job's `auto` went 1 → 0 and its `created_at` to the run's start. The run
      then ended "skipped 1" with the same reason.*
- [x] **An edited transcript gets no timings.** Edit a memo's transcript, then make the desktop
      transcribe it again (or push a `'user'` transcript from the phone): no timing job appears.
      *2026-10-12: pass. A `transcribe` job on an 18 s `'user'` memo (edited in the 2026-10-12 run)
      finished `done`, wrote nothing (282 characters, same `modified_at`) and queued no
      `segment_memo` job.*
- [ ] **Sync isn't held up.** Press Sync while timing jobs wait: the Sync finishes without waiting
      for every timing job (one in progress may finish first).
      *2026-10-12, partly: with one timing job (the 28:30 memo, about 24 s) queued, Sync was pressed
      (`run_sync`) 4 s later; the timing job finished at 24 s and the Sync at 60 s (it filed 13 and
      tagged 18), with no error. Only one timing job existed, so "doesn't wait for every job" wasn't
      seen. The job's row stayed `pending` until it was `done`; no `running` state was observed.*


## v0.31.36 — A double-click in the Tags tab opens images and links

Test desktop, a build of this branch. Folders → Tags, pick a tag that has an image, a bookmark,
a note and a memo.

- [ ] **An image opens in the preview.** Double-click an image row: the same full-size preview as
      the Inbox's appears; Escape closes it and the tag's list is still there.
- [ ] **A bookmark opens in the browser.** Double-click a bookmark row: its page opens in the
      default browser; the app stays on the tag.
- [ ] **The others still open.** A note opens in the editor, a memo on its memo page; Back returns
      to the same tag.
- [ ] **A single click still inspects.** One click on any row opens the Inspector, not the Object.

## v0.31.37 — Re-tag checkboxes only when you choose

Test desktop, a build of this branch, in light and dark.

- [ ] **Timeline has no checkboxes.** Open Timeline: no checkboxes on any row, and one "Re-tag…"
      button in the header. A click on a row opens it as before.
- [ ] **Re-tag… lets you choose.** Press Re-tag…: every row shows a ticked checkbox; the header
      shows Cancel and "Re-tag N results". Untick a few by the box and one by clicking its row (it
      does not open); the count drops to match.
- [ ] **Re-tag runs and leaves the mode.** Press "Re-tag N results", confirm: the run starts (its
      bar in Settings / Background work counts N) and the checkboxes go away.
- [ ] **Backing out keeps the choice.** Press Re-tag… again, then "Re-tag N results", then cancel
      the confirm: still in the mode, ticks unchanged. Cancel in the header leaves it with
      nothing started.
- [ ] **Search's list has no checkboxes.** Search for something, List view: no checkboxes, no
      Re-tag or File as Collection, a "Select" button. A click on a row opens it.
- [ ] **Select lets you choose.** Press Select: checkboxes, "N selected", Re-tag these, File as
      Collection and Done appear. A click on a row ticks it. File as Collection files only the
      ticked ones and leaves the mode; Done leaves it too.
- [ ] **Board view is unchanged.** Switch Search to Board view: the cards keep their ticks and
      both actions show without pressing Select.

## v0.33 — Importing a big file doesn't freeze the app or the phone

Test desktop, a build of this branch, paired with the test phone. Have a ~200 MB PDF (or a
large image) somewhere outside the Vault. Never the real install or the real Vault.

- [ ] **The window stays responsive during the copy.** Drag the 200 MB file onto the Inbox. While
      it copies, pan the canvas, open Settings and come back: nothing freezes. The card appears
      when the copy finishes, and the PDF opens.
- [ ] **The phone keeps answering during the copy.** Start a sync on the test phone (or pull to
      refresh) and, while it runs, drop the 200 MB file on the desktop. The phone's sync finishes
      normally, and the sync pill keeps updating; no request waits for the copy to end.
- [ ] **Nothing is left behind.** After the import, the test Vault's `attachments/` holds the new
      file under its final name and no `.part` file.
- [ ] **A failed import leaves nothing.** Drop two files where the second can't be read (open it
      in another app that locks it, or delete it between pick and drop): a toast names the file,
      no card appears for either, and `attachments/` has no new file or `.part`.
- [ ] **Picking a file still works.** The canvas toolbar's import (file picker) on the Inbox and
      on a Custom Canvas each add the card where expected.

## v0.34 — UI polish overhaul

Test desktop, a build of this branch. Never the real install or the real Vault. Work it once in
dark and once in light (Settings → General → Theme).

- [ ] **Geist renders at its real weights.** Notes list, Timeline, Settings: titles read medium
      and metadata regular in both themes, not all bold in dark and not all thin in light. Text is
      crisp on the real display at 100% and at the display's own scale.
- [ ] **The Inbox opens clear of the toolbar.** Open the Inbox on a real Vault: the first row of
      cards sits below the toolbar with a visible gap. Resize the window, then press the zoom
      pill's Fit all: same gap.
- [ ] **Cards still fit their boxes.** On a real Vault, a box holding notes, an image and a
      bookmark clips nothing. Add a card to it and remove it again: the box grows and shrinks as
      before, and the label "Name" sits above the cards on their left edge. Drag one box partly over
      another's name: the name stays readable. Drag a card over a box's name: the card covers it.
- [ ] **Note rows.** Hover a row: pin and trash appear and the title ends in "…" before them. Move
      off: the full width comes back. Tab to a row's buttons with the keyboard: they show.
- [ ] **Editor toolbar.** B, I, H1 and the lists each toggle and show a selected state. It stays
      stuck to the top on a long note. A table's extra buttons appear inside it and it wraps at a
      narrow window width without clipping.
- [ ] **Radios and checkboxes.** Merge dialog and Duplicate tags (radios); Timeline's Re-tag… and a
      Custom Canvas todo (checkboxes): each one clicks, shows its state in both themes and takes
      keyboard focus visibly. The drawing editor's tool radios still work.
- [ ] **Segmented controls.** Theme, When a canvas opens, and Search's Board / List each switch and
      show which one is on. Folders / Tags looks the same as them.
- [ ] **Quick Open.** A card opens on one click, reorders by dragging, and takes a dropped Object.
      An empty Collection says "Empty". A long name ends in "…".
- [ ] **Trash.** Permanently deleting a note whose first line ends in a full stop asks about
      "Name"? with no full stop. Rows show "Deleted Sep 11", with the year only for another year.
- [ ] **Work pill.** With a failed job, only "1 failed" and the warning glyph are amber. It still
      opens Insights.
- [ ] **Search.** Ticks on Board cards show which cards are in the selection: untick one and the
      counts on Re-tag these and File as Collection drop. A long title and snippet clip nothing.
      After a search, Re-tag these and File as Collection sit beside the result count.
      In List view, Select, Done and the ticks work as in § v0.31.23.
- [ ] **Rail.** Open a memo from the Inbox, then from Folders: the rail keeps that screen lit. The
      results screen lights Search.
- [ ] **Memo player.** A memo with audio plays, seeks, skips and changes speed. A memo whose file
      is missing shows only "Couldn't play this file".
- [ ] **Text selection and focus.** Select text in a note and an input: the highlight is readable.
      Tab through a screen: every stop has a visible ring.
- [ ] **First run.** Run it on an empty profile: the mark shows, both Vault buttons work, the
      "always running" switch works, and the phone sync notice reads in full.

## v0.34 — The note editor behaves like Obsidian

Test desktop, a build of this branch, in light and dark. Use a tiptap note and a markdown
(imported) note for the list and table rows.

- [x] **Heading markers come back.** Type `## Title`: a heading. With the caret on that line a
      muted `## ` shows before it; click another line and it goes. Clicking out of the note hides
      every marker.
- [x] **Backspace and `#` change the level.** Caret at the heading's start (Home): Backspace
      makes it `#` (larger), again makes it a paragraph with the text kept. Typing `#` at the start
      of a heading makes it one level smaller. Straight after typing `## `, Backspace gives the
      `## ` text back.
- [x] **Quotes show `> `.** Type `> quoted`: the line shows a muted `> ` while the caret is on it.
- [x] **Lists show their markers.** `- `, `* ` make bullets (dots); Tab nests to hollow circles,
      again to squares; Shift-Tab comes back. `1. ` numbers; `a. ` letters (a, b, c). Enter on an
      empty item, or Backspace at its start, leaves the list. The toolbar's list buttons show the
      same markers.
- [x] **Lists survive a reload.** In the markdown note, make a lettered list and a nested list,
      open another note and come back: same letters, same nesting.
- [x] **A table from a line.** Type `| Name | Age |` and Enter: a table with a header row (Name,
      Age) and one empty row, caret in its first cell. Tab moves cell to cell; Tab in the last cell
      adds a row. There is a line below the table to keep typing on. Borders are visible in both
      themes.
- [ ] **Table actions on right-click.** Right-click a cell: Cut/Copy/Paste/Select all, then
      Insert row above/below, Insert column left/right, Delete row, Delete column, Delete table.
      Each acts on the cell you right-clicked. The toolbar's +Row/+Col/−Row/−Col still work.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — All seven table menu actions and four toolbar controls changed table dimensions; clipboard actions and targeting of distinct cells were not checked. Evidence: tmp/device-run/r23b-actions-20261201b.txt.*

- [ ] **Tables survive a reload** in the markdown note (the file on disk is a GFM table).
*2026-12-01 (test desktop, Terra, desktop rows run): partial — A created markdown note retained its table after leaving and reopening; a full reload and a GFM file on disk were not checked. Evidence: tmp/device-run/r23b-ui-20261201b.txt.*

- [ ] **Right-click in text always has its items.** Right-click in a note's text five times in a
      row at different spots, with and without a selection: every time the menu shows Copy/Cut
      (with a selection), Paste (with text on the clipboard) and Select all — never an empty thin
      bar. Cut, Copy, Paste and Select all do what they say (real clipboard; the browser mock
      can't check this).
*2026-12-01 (test desktop, Terra, desktop rows run): partial — Five unselected right-clicks showed Select all, and a selection showed Cut and Copy. Clipboard operations and Paste were not checked because the original clipboard had non-text formats. Evidence: tmp/device-run/r23b-text-menu-20261201b.txt.*

- [x] **Images have a frame.** Paste a white screenshot in light and a dark one in dark: each has a
      thin border and rounded corners. Clicking it shows an outline.
- [x] **Backspace selects an image first.** Caret at the start of the line below an image:
      Backspace outlines the image and deletes nothing; a second Backspace deletes it; Ctrl+Z
      brings it back. Delete at the end of the line above an image does the same.
- [x] **A Canvas text card matches.** Double-click a text card on a Custom Canvas: `- ` shows a
      bullet and `## ` a heading with its muted marker, as in Notes.
*2026-11-17 device run: Heading markers, level changes and quote markers passed in light and dark. List markers, nesting, exit and toolbar actions passed in both themes; table creation, navigation, row addition and borders passed in both themes; the menu checks were partial. An imported markdown note kept its lettered and nested lists after reopening in light and dark. Image frames and two-step image deletion/undo passed in light and dark with screenshots pasted without changing the system clipboard. A custom Canvas text card accepted bullet and heading markers in both themes. The other rows remain open. Evidence: `tmp/device-run/`.*

*2026-11-21 test desktop: table context-menu insert/delete row, insert/delete column, and delete table changed the intended table; toolbar +Row, +Col, −Row and −Col also changed its dimensions. The same structural menu actions also passed in dark; clipboard actions remain open. Evidence: `tmp/device-run/menu-20261121.txt`, `menu-20261121.png`, `menu-toolbar-20261121.png`, and `menu-dark-20261121.txt`.*

## v0.35 — Note version history (desktop)

Test desktop, a build of this branch, in light and dark, paired with the test phone for the
phone rows. Use a copy of the Vault, never the real one. History starts with this build: notes
show nothing from before it.

- [x] **History opens.** Open a note, click the clock icon in its header: a panel slides in on the
      right titled "Version history". Click it again (or the panel's ✕) and it closes.
- [x] **A brand-new note says it has none.** Create a note, type nothing, open History: "No
      earlier versions yet" with the line about every 5 minutes. No error.
- [x] **Leaving a note keeps a version.** Type a sentence in a note, open another note, come back
      and open History: one version, "Just now", badge "Desktop", the note's title.
- [x] **Saves within 5 minutes don't pile up.** Keep typing in the same note for a minute (several
      autosaves), then switch away and back: one new version, not one per save.
- [x] **Every 5 minutes of editing.** Type, wait 5+ minutes, type again (without leaving the note),
      then open History: a new version is there from the second burst.
- [x] **Preview is read-only.** Click a version: the editor is replaced by that version's text with
      a bar "Version from …" and its badge. Clicking in the text doesn't let you type. "Back to
      current" shows your current text again, unchanged, with nothing lost.
- [x] **Restore asks first, in the app.** On a version, "Restore this version" opens the app's own
      dialog (not a Windows box) asking "Restore the version from …?". Cancel leaves everything as
      it was.
- [ ] **Restore works and loses nothing.** Type something new, then (within a second, before
      leaving the note) restore an older version: the editor shows the old text; History's top row
      is "Before restore" and previewing it shows the text you had just typed, including the last
      words. Wait 10 seconds and reload the screen: the restored text is still there (the editor's
      last save didn't overwrite it). While "Restoring…" shows, typing in the note does nothing.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — Restoring an older version preserved the freshly typed words in the Before restore preview and the restored text remained visible after ten seconds. Reload and typing during the restore were not checked. Evidence: tmp/device-run/r23b-ui-20261201b.txt, tmp/device-run/r23b-quit-20261201b.txt.*

- [ ] **Nothing can switch the note during a restore.** Type a few words, then restore a version.
      While "Restoring version…" covers the window: clicking another note, the rail, "+ New",
      Ctrl+K, Ctrl+N or Alt+1..6 does nothing. When it finishes you are on the same note with the
      restored text, and History's "Before restore" holds the words you had just typed.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — A database lock caused the restore to fail before the navigation keys were sent; navigation during the active restore was not observed. Evidence: tmp/device-run/r23b-restore-lock-20261201b.txt.*

- [x] **An untouched note isn't saved by a restore.** Open a note without typing. Edit it on the
      phone and sync (within 5 minutes of its last version). Restore an older version on the
      desktop: History's "Before restore" holds the phone's text, not what the desktop showed.
- [x] **Wikilinks in code don't become links.** In a markdown note, a version containing
      `` `[[A]]` `` in inline code (or in a fenced block) and a real `[[B]]`: restoring it shows only
      B in the Inspector's relationships.
- [ ] **A markdown note.** Do the leave/preview/restore rows on an imported (markdown) note: the
      preview renders headings and lists, and after a restore the file content on disk matches the
      restored version.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — A created markdown note showed a heading and list in history preview and restored the earlier text. Imported-file behavior and file content were not checked. Evidence: tmp/device-run/r23b-ui-20261201b.txt.*

- [x] **A phone edit is labelled Phone.** Edit a note on the test phone and sync; on the desktop
      the note's History has a version with the "Phone" badge holding the phone's text.
- [x] **Still Phone after leaving it on the desktop.** Open a note on the desktop, edit it on the
      phone within 5 minutes of its last version and sync, then (without typing on the desktop)
      open another note. Back in History, the newest version holds the phone's text with the
      "Phone" badge, not "Desktop".
- [x] **The open panel updates by itself.** Open History on a note and leave it open. Type, wait
      5+ minutes and type again: the new version appears without closing the panel or switching
      windows. Edit the same note on the phone and sync: within about 15 seconds its version
      appears too.
- [x] **Wikilinks follow a restore.** In a note linking `[[A]]`, wait for a version, change the
      link to `[[B]]` (the Inspector's relationships show B). Restore the older version: the
      Inspector now shows A, not B; a link added by hand in the Inspector is still there.
*2026-12-01 (test desktop, Terra): pass — changed the markdown wikilink from A to B with Inspector open, then restored A; Inspector showed A and retained the manual C relationship. Evidence: tmp/device-run/r23-links-full-20261201.json, tmp/device-run/r23-links-result-20261201.json.*

- [x] **A restore reaches the phone.** Restore a version on the desktop, sync the phone: the note
      on the phone shows the restored text.
- [x] **The setting.** Settings → General → Notes → Version history shows "30 days"; the list
      offers 1 week, 30 days, 90 days, 1 year, Forever. Pick Forever, restart the app: it still
      says Forever. Put it back to 30 days.
- [x] **Trash keeps history; purge removes it.** Move a note with versions to the Trash and
      restore it: its History is intact. (Purge is covered by a test; no need to wait 15 days.)
- [x] **Phone routes.** `scripts/api-smoke.ps1` against the test desktop (Settings → Phone
      sync → local-network fallback **off**) passes its "GET /objects/:id/versions" step (one phone
      version for the pushed note, 404 for unknown ids, 401 without a token) and its "POST …/restore"
      step (stale 409, fresh restore returns the old body, the replaced body is a "restore" version).
- [x] **History is refused on the cleartext link.** Turn the local-network fallback **on** and run
      `api-smoke.ps1` again: the versions step reports "403 lan-fallback-is-cleartext" and the restore
      step is skipped. Turn the fallback back off.
- [x] **A restore from the phone shows up on the desktop.** With a note's History panel open on the
      desktop, restore an older version of it on the paired test phone: within a couple of seconds
      the desktop panel's top row is a new "Before restore", and the note list shows the restored
      text. (The note's open editor does not reload — the ADR's known limit; reopen the note.)
- [x] **A phone restore of a markdown note fixes its links.** In an imported (markdown) note,
      a version linking `[[A]]`, then the current text linking `[[B]]`. Restore the older version
      on the phone: within a couple of seconds the desktop Inspector's relationships for that note
      show A, not B.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — markdown note whose versions link Device Link A then B (`[[tsr:id|title]]` form); restoring the A version on the phone switched the open desktop Inspector from B to A, seen in the same 150 ms poll as the restored text; the stored relationship was A only. Evidence: tmp/device-run/mdlink-before-20261201e.png, tmp/device-run/md-phone-version-20261201e.png, tmp/device-run/mdlink-after-20261201e.png.*
- [ ] **Links are fixed even if the desktop missed the moment.** With the test desktop running,
      restore on the phone an older version of a markdown note whose links differ from the current
      text, then quit the desktop within a second (tray → Quit). Start it again: within a few seconds
      the Inspector's relationships for that note match the restored text. Also: edit a markdown
      note's links on the phone and sync; the desktop's Inspector follows within a minute, or at
      once when you press Sync on the Inbox.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — B version restored on the phone, test tray Quit posted 86 ms after the body landed; after relaunch the Inspector showed B. The relationship was already updated before the quit, so a missed fix-up was not forced. The phone cannot edit a markdown note ("Markdown note — edit on desktop"), so the second half was not run. Evidence: tmp/device-run/md-quit-restored-20261201e.png, tmp/device-run/mdlink-after-restart-20261201e.png.*
- [x] **A New note can't interrupt a restore.** Type in a note, click "+ New" and straight away
      restore a version of the note you typed in: the restore finishes on that note (or reports
      the other note is open, if the new one opened first); the new note is in the list, unless
      the New click landed after the restore had started, in which case it is dropped and no
      new note appears (by design, `newNote` in `Notes.tsx`); your typed words are the "Before restore" version or still on screen. *Checked 2026-11-18 on the test desktop (Sonnet, 13 timed races: New and Restore in one task, or 20 ms to 400 ms apart, also New while the confirm dialog was open): the editor stayed on the note for the whole "Restoring version…" overlay; a restore either finished or said "another note is open now. Nothing changed."; typed words were in the Before restore row or the note's own versions each time. One timing (New and confirm in the same task) drops the New click, so no new note appears; the line above says "in the list either way". Evidence: `tmp/device-run/report.md` § New-note interrupt, `tmp/device-run/newnote-*.png`.*
- [x] **A phone restore of a trashed note is refused.** Restore a version on the phone, but move
      the note to the desktop Trash first (before the phone syncs): the phone reports an error
      (HTTP 410) and nothing changes on the desktop.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — note moved to the test desktop's Trash, then restored from the phone: "This note is in the desktop's Trash. Restore it there first." (only HTTP 410 maps to that sentence, note-history.ts; the status itself was not captured); desktop deleted_at, modified_at, body and version count unchanged. Evidence: tmp/device-run/trash-refused-20261201e.png, tmp/device-run/e-db-20261201e.txt.*
*2026-11-17 device run: desktop rows 1, 2, 3, 4, 5, 6, 7, 11, 18, 19, 20 and 21 passed. Light and dark history were viewed; the setting survived a test-desktop restart. Both API smoke runs passed and local-network fallback was returned to off. Restore preserved the last typed words in Before restore, but the full timing/interaction row remains open. The open-panel timer passed; its phone portion remains open. An imported markdown note restored a real link and excluded a link in inline code; its list and on-disk export requirements remain open. Evidence: `tmp/device-run/`.*

*2026-11-18 paired run: a phone edit appeared as a Phone version containing `afterrestore` (`tmp/device-run/desktop-phone-preview.png`); a phone restore updated the open desktop History and the note list (`phone-restore-desktop-history.png`). The open editor remained stale, as documented.*


*2026-11-18 paired run (Sonnet 5.5, continued): with the History panel left open, a phone edit made the panel show a new Phone version about 6 s after the push reached the test Vault. Leaving an untouched desktop note after a phone edit made a Phone-badged version holding the phone's text and wrote nothing to the note. Restoring an older version on the desktop over an untouched (stale) view put the phone's text in Before restore. The restored text reached the phone on the next sync. Not run: markdown phone restore links, New note during a restore, trashed-note 410. Bug candidate: the desktop note view stays stale after phone pushes even after switching notes and back, and typing there overwrote the phone's words (`tmp/device-run/stale-desktop-editor.txt`). Evidence: `tmp/device-run/s-still-phone.png`, `s-desktop-restore-confirm.png`, `s-desktop-restore-after.png`, `report.md` § "Phone run, 2026-11-18 (continued, Sonnet)".*


*2026-11-21 fresh test Vault: an imported markdown note linked Device Link A; editing it to Device Link B changed its relationship, and restoring the older version restored A while preserving a separately added Device Link C relationship. Evidence: `tmp/device-run/link-b-inspector-20261121.png`, `link-restore-20261121.png`, `link-restore-20261121.txt`.*

*2026-11-21 fresh-Vault follow-up: changing the open markdown note’s wikilink from Device Link A to Device Link B saved the B relationship in the test database, but the open Inspector still displayed A after 15 seconds (`tmp/device-run/link-inspector-15s.png`, `link-inspector-15s-db.json`). Switching notes and returning refreshed it. The restore itself changed B back to A and preserved the manual link, as recorded above; the row remains open because the Inspector was stale after the edit.*

*2026-11-21: a fresh isolated Vault was created from a read-only database copy and migrated from schema 24 to 25 with `pending_link_reconciles` present. The previous test Vault had already applied an older form of migration 25 and remains preserved. The test desktop was stopped after the phone wait.*

## v0.36 — The desktop hears phone edits

Test desktop, a build of this branch, paired with the test phone ("Tesseract Test"). Use a copy of
the Vault, never the real one. Keep the desktop window **in front and focused** for every row: the
bug only showed when no focus change refetched anything. Light and dark for the strip.

- [x] **The device-run scenario.** Open a note on the desktop and leave the window in front. On the
      phone, add a word to that note and let it sync: within a couple of seconds the desktop editor
      shows the word, without a click, and the Notes list's snippet too. Click another note and
      back: the word is still there. Type on the desktop: the phone's word stays in the saved note
      (check on the phone after its next sync).
- [x] **The list follows without focus.** With the desktop on the Notes screen and a different
      note open, edit a third note on the phone: its row in the list changes within a couple of
      seconds. Do the same with the Inbox, a Custom Canvas, Folders and Timeline open: the card or
      row updates without clicking into the window.
*2026-12-01 (test APK + test desktop, Terra, phone run): partial — with a different note open in Notes, the changed phone note appeared in the list after Sync now without clicking the desktop. Inbox, Custom Canvas, Folders, and Timeline were not checked. Evidence: tmp/device-run/r23c-list-follow-20261201c.txt.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — phone edits with the desktop on Notes (another note open), Inbox, a Custom Canvas, Folders and Timeline: each row or card changed 0.3–0.6 s after the desktop's Sync now command, with no click in the window (hasFocus true). The phone's edit reached the desktop through that command. Evidence: tmp/device-run/e-follow-20261201e.txt, tmp/device-run/follow-notes-after-20261201e.png, tmp/device-run/follow-inbox-after-20261201e.png, tmp/device-run/follow-canvas-after-20261201e.png, tmp/device-run/follow-folders-after-20261201e.png, tmp/device-run/follow-timeline-after-20261201e.png.*
- [x] **A clean reload keeps your place.** Scroll a long note half way down and put the cursor in a
      paragraph. Edit the end of that note on the phone: the desktop text updates, the scroll
      position stays, and the cursor is where it was. No "Saving…" appears (the reload saved
      nothing).
- [x] **Unsaved typing raises the strip.** Type on the desktop and, within half a second, have the
      phone's edit land (easiest: type continuously while the phone syncs). "Changed on your phone"
      appears above the text with **Load phone's version** and **Keep mine**; your typing stays on
      screen; keep typing: nothing saves until you choose. Check the strip in light and dark.
- [x] **Keep mine.** Press it: the strip goes, your text saves (the phone gets it next sync), and
      the note's History has a new **Phone** version holding the phone's words.
- [x] **Load phone's version.** Raise the strip again and press it: the app's own dialog asks
      first (Cancel keeps your typing and the strip). Confirm: the editor shows the phone's text,
      your unsaved typing is gone, and the phone's version is in History.
- [ ] **A restore can't save older text over the phone (changed in review round 1).** Type in a
      note, open History, restore an older version, and while "Restoring version…" shows, let a
      phone edit of the same note land: the restore stops with "Couldn't restore this version…",
      your typing stays in the editor (Back to current), the strip offers the phone's text, and
      History has it. Restore again after answering the strip: it goes through.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): not run — a phone edit could not be made to land inside "Restoring version…": the restore takes milliseconds, and a DB lock used to slow it makes writes fail instead of waiting. Evidence: tmp/device-run/e-strip-20261201e.txt.*
- [ ] **Tags, photos and a phone restore.** Add a tag to a note on the phone: the desktop
      Inspector's tags change within a couple of seconds. Attach a photo to a memo or note on the
      phone: the desktop shows it without a refocus. Restore a version on the phone: the open
      desktop editor reloads to the restored text (v0.35's "does not reload" limit is gone).
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — a phone restore reloaded the open desktop editor to the restored text. The phone app has no control to add a tag, and attaching a photo needs the camera or the user's files, so neither was run. Evidence: tmp/device-run/mdlink-after-20261201e.png.*
- [x] **A Canvas text card can't save over the phone.** Open a text card on a Custom Canvas, type,
      and have the phone's edit of the same note land within half a second: the card closes showing
      the phone's text and one toast says "Changed on your phone… your typing is in the note's
      history" with **Keep mine**. Close the toast: open the note's History, your typing is there as
      "Unsaved typing". Repeat and press Keep mine instead: the card's typing becomes the note's
      text, and the phone's text is in History. A markdown (imported) note on a canvas opens in the
      Notes editor on double-click; a single click doesn't start editing it in the card.
- [x] **Typing races the phone (review round 1).** Type on the desktop and, within half a second,
      let a phone edit land while the desktop window stays in front: the stored note keeps the
      phone's words (check on the phone after its next sync), and the strip appears even before
      the Notes list has refreshed.
- [x] **A phone restore back to earlier text.** Type a word on the desktop and let it save; on the
      phone, restore the version from before that word: the desktop editor reloads to it. Type
      again: the restore isn't overwritten.
- [x] **Undo after a reload.** Type a word, let it save, let a phone edit reload the note, then
      press Ctrl+Z twice: the phone's text stays (on screen and on the phone after its next sync),
      and History has a Phone version of it.
- [ ] **A phone with a wrong clock.** Set the test phone's clock two minutes ahead (Settings →
      Date & time, automatic off), edit the note, then restore an older version on the phone: the
      desktop follows both. Put the clock back to automatic.
- [x] **Leaving the note mid-race (changed in round 3, ADR-0055 Amendment 5a).** Type, let a
      phone edit land, and click another note at once: a toast says "Saved your typing over the
      phone's change". Reopen the first note: it shows your typing, and History has the phone's text
      as a Phone version. *2026-11-19 device run: failed — toast, DB and History right, but the
      reopened note showed the phone's text (stale cache). Fixed in round 4; re-run.*
- [x] **Leaving after the strip appeared.** Type, let a phone edit land, wait for "Changed on your
      phone", then ignore it and click another note: the note keeps your typing (reopen it to
      check), and History has the phone's text as a Phone version. *2026-11-19: failed like the
      row above; fixed in round 4; re-run.*
- [x] **Closing the window with the strip up (changed in round 4).** With close-to-tray **off** in
      Settings, type, let a phone edit land, wait for the strip, then press ✕ on the window: the
      window closes within about a second. Relaunch and open the note: it holds your typing, and
      History has the phone's text as a Phone version. Then with close-to-tray **on**: ✕ hides the
      window (typing kept the same way), and tray → Quit also keeps it. *2026-11-19 device run:
      failed (typing lost, phone text kept); round 4 holds every close until the editor has saved;
      re-run.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — close-to-tray off: strip up, ✕ (SC_CLOSE to the test window): process gone after 0.8 s, relaunched note held the typing, History had the phone's text as Phone. Close-to-tray on: ✕ hid the window with the typing stored; test tray Quit; after relaunch the typing was there and the phone's text in History. Evidence: tmp/device-run/close-before-20261201e.png, tmp/device-run/close-relaunch-20261201e.png, tmp/device-run/tray-after-x-20261201e.png, tmp/device-run/tray-relaunch-20261201e.png.*
- [x] **Ordinary save on close (changed in round 4).** With nothing from the phone, type a word and
      press ✕ (close-to-tray off) at once — within a few milliseconds, and again after ~300 ms:
      after relaunch both words are there. The window still closes within about a second, also if
      the app is busy. *2026-11-19 device run: failed (words typed 11 ms and 300 ms before ✕ were
      lost, 1.5 s was kept). The close path was the same before v0.36 (`4c55085`), so this
      predates v0.36. Fixed in round 4; re-run.*
- [x] **Hiding to the tray with the strip up (round 5, ADR-0055 Amendment 6).** Close-to-tray on.
      Type in a note, let a phone edit land, wait for the strip, press ✕: the window hides. Reopen
      it from the tray: the note shows your typing, and a toast "Your typing was kept over the
      phone's change" stays until closed. Press **Use phone's version instead**: the note shows the
      phone's text (no "Updated from your phone"), and History has your typing as "Before restore".
      Repeat and close the toast instead: the typing stays the note, the phone's text in History.
- [ ] **Quit wins over a second ✕ (round 5).** Close-to-tray on. Type in a note and choose tray →
      Quit, then press ✕ straight away: the app quits (not hidden), and the typing is saved.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — Tray Quit followed by a second close left the test app at its unsaved-notes question after an earlier failed save; Try again after releasing the lock saved the text and exited. The clean race was not verified. Evidence: tmp/device-run/r23b-race-20261201b.txt, tmp/device-run/r23b-retry-20261201b.txt.*

- [x] **Search follows the phone (round 5).** Search for a note, then edit it on the phone: the
      result card shows the new text without searching again.
- [x] **Use phone's version with fresh typing (round 6).** As the Amendment 6 row, but after
      reopening type a new word in the note and press **Use phone's version instead** at once:
      the note shows the phone's text and stays so after switching notes and back; History's
      "Before restore" holds the new word too.
- [x] **Open from the tray straight after ✕ (round 6).** Close-to-tray on, strip up with typing:
      press ✕ and immediately tray → Open. The "Your typing was kept…" toast still appears (within
      a couple of seconds), and the note is editable.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — test tray Open posted about 60 ms after SC_CLOSE; the window was back, "Your typing was kept over the phone's change" showed (read 3 s later) and the note was editable. Evidence: tmp/device-run/open-toast-20261201e.png.*
- [x] **Hide toast names the latest phone text (round 6).** Strip up with typing; edit the note
      on the phone again (second edit), then ✕ to the tray and reopen. **Use phone's version
      instead** restores the phone's second text, not the first.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — second phone edit while the strip was up, ✕ to tray, reopen, Use phone's version instead: the note showed the second phone text and the typing was kept as Before restore. Evidence: tmp/device-run/open-toast-20261201e.png, tmp/device-run/hide-toast-used-20261201e.png.*
- [ ] **Use phone's version from another screen (round 7).** Get the Amendment 6 toast for a note
      that is also a Canvas text card. Open that card on its Canvas, type a word, and press **Use
      phone's version instead** at once: the card closes, and reopening it shows the phone's text;
      History's "Before restore" holds the card's word. Repeat from the Notes screen with a
      different note open: clicking the restored note while "Restoring version…" shows does
      nothing; afterwards it opens on the phone's text (no "Updated from your phone").
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — Amendment 6 toast for a Canvas card note; card opened on its Canvas, a word typed, Use phone's version instead: the card closed, reopened on the phone text, and Before restore held the card's word. The repeat from the Notes screen with a click during "Restoring version…" was not run. Evidence: tmp/device-run/other-card-typed-20261201e.png, tmp/device-run/other-reopened-20261201e.png, tmp/device-run/e-strip-20261201e.txt.*
- [ ] **A restore that can't save gives up (round 8).** Hard to set up by hand; skip unless the
      desktop is slow: if **Use phone's version instead** or a History restore shows "a save of this
      note is still running, so nothing was restored", the app must be usable at once, the typing
      still on screen (or, if the note had been left, "Still saving this note" until it opens
      again on your typing), and nothing restored.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — A locked database produced a save failure and a later restore reported that the database was locked; the specified still-running-save message was not reached. Evidence: tmp/device-run/r23b-lock-20261201b.txt, tmp/device-run/r23b-restore-lock-20261201b.txt.*

- [ ] **Quitting waits for saves (round 11).** Close-to-tray off. Type a word in a note and press ✕
      at once: the app quits as soon as the word is saved (a short "Saving your notes before
      quitting…" may show); after relaunch the word is there. Same with tray → Quit, and with a
      Canvas text card.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — An immediate close saved the note and the text was present after relaunch; tray Quit and a Canvas card were not verified for this row. Evidence: tmp/device-run/r23b-normal-20261201b.txt, tmp/device-run/r23b-modelclose-20261201b.txt.*

- [ ] **A save that can't finish asks before quitting (round 11).** Needs a failing or very slow
      Vault drive (e.g. a USB stick pulled, or a read-only folder): type, then quit. The question
      "Your notes aren't all saved" appears with Try again / Copy text and quit / Don't quit.
      Don't quit: the window stays, the text is still in the editor and can be typed in. Copy text
      and quit: the text is on the clipboard after the app has gone. Try again after fixing the
      drive: it saves and quits.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — A locked database produced the three-button question; Don't quit retained the text and Try again after release saved and exited. Copy text and quit and further typing after Don't quit were not verified. Evidence: tmp/device-run/r23b-quit2-20261201b.txt, tmp/device-run/r23b-retry-20261201b.txt.*

- [x] **✕ quits through the normal exit (round 12).** Close-to-tray off, a model loaded (e.g. run a
      search): press ✕. After the app has gone, no `llama-server` is left in Task Manager.
*2026-12-01 (test desktop, Terra, desktop rows run): pass — The test model server was running from the separate test AI directory; the test window close ended both the desktop and that server. Evidence: tmp/device-run/r23b-modelclose-20261201b.txt.*

- [ ] **A second close waits its turn (round 13).** Close-to-tray on, with a failing or very slow
      Vault drive (as above): type in a note, choose tray → Quit; while "Your notes aren't all saved"
      is up, press ✕. Nothing hides yet. Choose Don't quit: the question goes, then the window hides
      to the tray (the ✕ ran after the quit). Repeat, but choose Copy text and quit: the app quits
      and nothing else happens.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — The question stayed visible after a second close, and Don't quit was selected. The queued hide and Copy text and quit branch were not verified. Evidence: tmp/device-run/r23b-tray-20261201b.txt.*

- [ ] **Two rescued notes share the clipboard (round 13).** With the failing drive: type in note A,
      open note B, type, open note A again. The error toasts say the typing is on the clipboard;
      paste somewhere: both notes' text is there, each under its title. Quitting then asks (the
      clipboard isn't safe); Copy text and quit puts both on the clipboard again.
- [ ] **Updating saves first (round 13, needs a newer signed release).** Type in a note and choose
      Install & Restart at once: "Saving your notes before restarting…", then the installer; after
      the update the typing is there.
- [ ] **A hidden quit shows its question (round 16).** Close-to-tray on, with a failing or very slow
      Vault drive: type in a note, press ✕ (it hides), then tray → Quit. Within about a second the
      window comes back with "Saving your notes before quitting…", then the question; each of the
      three buttons works (Don't quit leaves the window up).
*2026-12-01 (test desktop, Terra, desktop rows run): partial — The test window hid, then test tray Quit showed the unsaved-notes question; Don't quit was selected. The other buttons and window visibility after the selection were not verified. Evidence: tmp/device-run/r23b-hidden-20261201b.txt.*

- [ ] **A Notes editor and a Canvas card of one note don't overwrite each other (round 16).** Open
      a note's Canvas card, type a word, close it; open the same note in Notes and type before
      it refreshes. The Notes editor shows its strip instead of saving over the card's word; both
      texts are in the note or its History.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — A Canvas card was created and edited, then its note was opened and edited in Notes. The required pre-refresh race and history outcome were not established. Evidence: tmp/device-run/r23b-canvas-20261201b.txt, tmp/device-run/r23b-canvas-race-20261201b.txt.*

- [ ] **A note left while saving stays closed until it is saved (round 20).** With a slow Vault drive:
      type in a note with "Changed on your phone" up, open another note, and click the first one
      straight back. It shows "Still saving this note…" until the save lands, then opens on your
      typing.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — with the strip up, leaving and returning while a test DB write lock was held showed "Still saving this note…" with no editor. A lock makes the save fail rather than run slowly (4.5 s and 2.6 s both ended in "database is locked"), so the note then opened on the phone text and the typing was in History as Unsaved typing; opening on the typing after a slow save was not observed. Evidence: tmp/device-run/still-saving-short-lock-20261201e.png, tmp/device-run/save-failed-after-20261201e.png, tmp/device-run/e-strip-20261201e.txt.*
- [ ] **Updating leaves no model server behind (round 14, needs a newer signed release).** Load a
      model first (run a search, or a transcription), then Install & Restart. While the installer
      runs, Task Manager shows no `llama-server` or `whisper-server`.
- [ ] **Load phone's version blocks typing until done (round 11).** With the strip up, choose Load
      phone's version and confirm, then type at once: nothing appears until the phone's text is in.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — Load, confirm, then typing at once: the typed letters landed inside the already loaded phone text and the unsaved typing was gone; the load finished in under 150 ms even with a test DB write lock, so the blocked interval itself could not be observed. Evidence: tmp/device-run/load-after-20261201e.png.*
- [ ] **A save that fails is kept (round 10).** Hard to cause by hand (needs a disk error, e.g. a
      full or read-only Vault drive): type in a note, open another, and make the save fail. The
      typing must show up in the first note's History as unsaved typing (or an error toast says it
      is on the clipboard); a restore started meanwhile says "a save of this note didn't go
      through, so nothing was restored".
*2026-12-01 (test desktop, Terra, desktop rows run): partial — A test DB write lock produced "Save failed: database is locked" with typing still visible. Leaving the note and confirming History or clipboard recovery were not completed. Evidence: tmp/device-run/r23b-lock-20261201b.txt.*
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — a save made to fail by a test DB write lock after leaving the note was listed in its History as "Unsaved typing", with a toast saying so. A restore started meanwhile was not tried. Evidence: tmp/device-run/save-failed-history-20261201e.png, tmp/device-run/e-strip-20261201e.txt.*

- [ ] **A slow restore is never guessed (round 9).** Only if a restore is ever slow on the test
      desktop (15 s or more): it must end in one of "the restore didn't start in time, so nothing
      was restored" (the note editable at once; typing afterwards stays), the restored text, or
      "still being restored" with that note closed until it finishes — never the note reopening and
      later changing under your typing.
*2026-12-01 (test desktop, Terra, desktop rows run): partial — A restore against the locked test database returned "Couldn't restore this version: database is locked. Your text is unchanged." A restore lasting at least 15 seconds was not observed. Evidence: tmp/device-run/r23b-restore-lock-20261201b.txt.*

- [x] **Phone cleared the note (round 7).** Strip up with typing, then clear the note on the phone;
      ✕ to the tray and reopen: the toast still appears, and **Use phone's version instead** leaves
      the note empty, your typing in History.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): pass — strip up with typing, body cleared on the phone, ✕ to tray, reopen: the toast showed; Use phone's version instead left the note empty and History kept the typing as Before restore. Evidence: tmp/device-run/pedit-clear-20261201e.png, tmp/device-run/cleared-used-20261201e.png.*
- [x] **Tray Quit saves too (round 4).** Type a word in a note (or a Canvas text card) and choose
      tray → Quit at once: after relaunch the word is there.
- [x] **"Unsaved typing" in History.** After the Canvas card row below, open the note in Notes and
      its History: the card's typing is listed as "Unsaved typing", and the phone's text appears
      once (not twice) as Phone.
- [x] **Pin while typing.** Type in a note and, within half a second, pin it from the Notes list:
      no "Changed on your phone" appears and your typing saves.
- [ ] **"Updated from your phone".** With a note open and nothing unsaved, edit it on the phone: a
      toast "Updated from your phone" appears with **Show history**, and the changed text glows
      softly (two pulses, then fades within about 3 s; in light and dark). With Windows' "Animation
      effects" off it glows without pulsing. Typing or clicking in the note stops the glow at once.
      Show history opens the note's History panel, even if you switched to another note first (it
      goes back to the changed note). A Toolbar button also stops the glow. No sound, no Windows
      notification, and nothing for a note that isn't open.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): partial — toast with Show history; with reduced motion emulated in the WebView (not the Windows setting) the glow had no pulse and was gone within 4 s; a typed key cleared it at once; the Bullet list button cleared it, but Bold with only a caret left it glowing; no toast for a note that was not open. Sound and Windows notification were not checked; Show history and both themes were seen on 2026-11-19. Evidence: tmp/device-run/e-glow-20261201e.txt, tmp/device-run/glow-reduced-20261201e.png, tmp/device-run/glow-type-20261201e.png, tmp/device-run/glow-toolbar-20261201e.png, tmp/device-run/follow-notes-after-20261201e.png.*
*2026-12-05 (test APK + test desktop, Sonnet, fix re-check): not run — the fixed desktop build (SHA-256 59dbc9282096b6ecfcccf8eb2d5c1648ba0f097549a6b894ca3a3e634d0e60ea2) was running, but the phone edit that starts the glow could not be made: the real Tesseract app took the phone's foreground and stayed there for over 16 minutes, so nothing was sent. The Bold-with-caret-only fix is not yet observed. Evidence: tmp/device-run/report.md § "Fix re-check, 2026-12-05".*
*2026-12-05 (test APK + test desktop, Sonnet, glow re-check): pass — fixed desktop build (SHA-256 59DBC9282096B6ECFCCF8EB2D5C1648BA0F097549A6B894CA3A3E634D0E60EA2) with the window focused and no typing: a phone edit reloaded the note in place, the toast "Updated from your phone" with Show history showed and the changed text glowed (CSS highlight `tesseract-phone-edit` set); one click on the Toolbar Bold button with no selection and no mousedown in the editor ended the glow at once (highlight gone, Bold active), and on a second phone edit the Bullet list button ended it too. The row stays unticked: sound, the Windows notification, the real Windows "Animation effects" setting and the two-pulse timing were not checked here. Evidence: tmp/device-run/g-glow-bold-20261205b.out, g-glow-bullet-20261205b.out, glow-toolbar-Bold-before-20261205b.png, glow-toolbar-Bold-after-20261205b.png, glow-toolbar-Bulletlist-before-20261205b.png, glow-toolbar-Bulletlist-after-20261205b.png.*
- [x] **Saves work in the installed app.** In the TesseractTest build type in a note: it saves
      ("Saved ✓"), and a long note (a few pages) still saves without a visible pause.
- [ ] **A phone dismissal reaches the Insights screen.** With Insights open on the desktop, dismiss
      a suggestion on the phone (if the phone offers it): the card leaves the desktop list within a
      couple of seconds and the rail badge drops.
*2026-12-01 (test APK + test desktop, Sonnet, phone run 3): not run — the phone app has no control to dismiss a suggestion (no insights screen in apps/mobile). Evidence: tmp/device-run/e-db-20261201e.txt.*

*2026-11-19 device run (Sonnet 5.5, test desktop rebuilt from this tree, paired test phone; evidence only, full detail in `tmp/device-run/report.md` § "v0.36 run, 2026-11-19 (Sonnet)"): ticked rows passed. Passed with evidence: the device-run scenario (editor and Notes list update with no focus change; phone's word kept after desktop typing), clean reload keeps scroll and paragraph (caret offset moved 99 → 86), strip in light and dark, Keep mine, Load phone's version (Cancel keeps typing), typing races the phone, Canvas card refusal with Keep mine, "Unsaved typing" in History, phone restore reloads the open editor, undo after a reload, pin while typing, saves in the test build. "Updated from your phone" is not ticked: toast, glow (strong in dark, faint in light) and Show history (also from another open note) passed; reduced-motion, "typing stops the glow" and the Toolbar button were not run. **Failed:** leaving the note mid-race and leaving after the strip (toast, DB and History right, but the reopened editor shows the phone's text instead of the typing until a page reload, `v36-l1.log`, `v36-l2.log`, `v36-l1-reopened.png`); ordinary save on close (a word typed 11 ms or 300 ms before ✕ is lost, 1.5 s later is kept; not compared with a pre-v0.36 build); closing with the strip up (outcome: the typing is lost, the phone's text is kept and in History, `v36-cs1.log`). Observed once: "Couldn't save this card: database is locked" with a card refusal (`v36-c2.log`). Not run: the list rows for Inbox, Canvas, Folders and Timeline, tags and photos, restore racing a phone edit, wrong phone clock, Insights dismissal, tray → Quit, markdown note on a canvas.*

*2026-11-19 re-run after round 4 (Sonnet 5.5, test desktop rebuilt from this tree; evidence only, full detail in `tmp/device-run/report.md` § "v0.36 re-run after round 4, 2026-11-19"; the phone was not reachable, so no phone row ran): **Ordinary save on close** ticked: words typed ~10 ms (twice), ~300 ms (twice) and 1.5 s before ✕ (close-to-tray off) were all in the note after the close, and the window was gone 45 to 173 ms after ✕ (not tested: "also if the app is busy"). **Tray Quit saves too** ticked: a word typed 10 ms and 301 ms before tray → Quit was saved (exit 200 and 123 ms later), and the same for a Canvas text card at 14 ms and 305 ms; ✕ on the card at 3 ms and 310 ms also saved. The tray was driven by posting the tray callback message and the menu letter to the test app's own tray window by PID (the real app's icon has the same tooltip), not by a mouse click. Also seen: ✕ with close-to-tray **on** hid the window within 13 to 31 ms with the process alive and the typing in the note (4 runs; the DB was read 1.5 s later, so autosave could also explain it), and the window came back through the tray's Open item. **Still unticked, not run (need the phone):** leaving the note mid-race, leaving after the strip appeared, and closing with the strip up (close-to-tray off and on). Close-to-tray is off again in the test config.*

*2026-11-21 attempt: no v0.36 rows were exercised. The requested rebuild was blocked by an independently started test desktop holding the executable; the second build did not yield a captured result. The phone was locked at the final check. Details and process evidence: `tmp/device-run/report.md` § "v0.36 run, 2026-11-21".*

*2026-11-21 round-5 device run: leaving on strip detection and leaving after the strip both reopened with desktop typing and recorded the phone text as Phone. Hiding to tray showed the kept-typing toast; both Use phone's version instead and closing the toast preserved the expected versions. Closing with the strip was partially verified; Quit versus a second close, Search, and the remaining phone and held-close rows remain open. Full evidence and fixture limits: `tmp/device-run/report.md` § "v0.36 run after round 5, 2026-11-21".*

*2026-11-21 round-6 device run: Search stayed open while a phone edit updated the existing result. Use phone's version after fresh typing restored the phone text, stayed restored after switching notes, and a restore version retained both desktop markers. The live strip, clean reload toast and highlight, and click-to-stop glow also passed. Other rows remain open. Full evidence and procedure deviations: `tmp/device-run/report.md` § "v0.36 run after round 6, 2026-11-21".*

*2026-11-22 final attempt: the test desktop rebuilt successfully, but ADB listed no devices. No phone rows ran. Immediate ✕ and test tray Quit each preserved a typed marker in the test DB, but the full quit-waits row remains open because relaunch and Canvas verification were not completed. No new failure or checklist tick was recorded. Details: `tmp/device-run/report.md` § "v0.36 final run, 2026-11-22".*

### ADR-0055 Amendment 8 — a title alone counts (2026-12-01)

- [x] **A named, empty note has history.** New note, type only a title, leave the note, open
      History: one version with that title and no text. A new note with no title and no text
      still has none.
*2026-12-01 (test desktop, Terra): pass — an empty note with a title produced one Desktop version with empty content; an untitled empty note showed no earlier versions. Evidence: tmp/device-run/r23-named-verified-20261201.json, tmp/device-run/r23-db-20261201.txt, tmp/device-run/r23-empty-20261201.png.*

- [x] **A rename alone is a version.** On a note with text, change only the title and leave the
      note: History's newest version has the new title. Restore the older one: the old title comes
      back, the text unchanged.
*2026-12-01 (test desktop, Terra): pass — renaming the note created a version with the new title; restoring the older version returned the old title and retained the body. Evidence: tmp/device-run/r23-body-rename-20261201.json, tmp/device-run/r23-restore-title-20261201.json.*

## v0.36.1 — WhatsApp voice notes reach the desktop; Third-party licences

Test desktop (a `TesseractTest` build of this branch) paired with the test phone, plus one
bundled installer build for the licence list. Never the real install or the real Vault. The
test desktop needs CMake to build (`docs/ops/run.md` § 0). Have two or three short WhatsApp
voice notes you can share from the phone.

- [ ] **A shared WhatsApp note uploads.** On the test phone, share a WhatsApp voice note to
      Tesseract Test and let it sync. The desktop's phone card shows no Last error, and the
      test Vault's `attachments/` holds a new `<id>.ogg` (not `.ogg; codecs=opus`).
- [ ] **The desktop transcribes it.** With the transcription mode on `both`, the memo's draft
      transcript is replaced by the desktop's within a minute or two; Insights → Background work
      shows the `transcribe` job done, not failed. Repeat once with the mode on `desktop`: the
      memo arrives with no transcript and gets the desktop's.
- [ ] **It plays on the desktop.** Open the memo; the player plays the note from start to end.
- [ ] **Recorded memos are unaffected.** Record a normal memo on the phone; it uploads and the
      desktop transcribes it as before (the m4a path).
- [ ] **The licence list is missing in a test build, and says so.** In the `--no-bundle` test
      build, Settings → About → Third-party licences → View shows the sentence that the list is
      not in this build, not an empty list.
- [ ] **The licence list is there in an installer build.** Build with
      `--config src-tauri/tauri.bundle.conf.json` (never run the installer on this machine;
      unpack it or copy `THIRD_PARTY_NOTICES.json` beside the test `desktop.exe`, per
      `docs/ops/paired-test-runs.md`): the list opens, searching `opus` finds libopus 1.6.1
      (BSD-3-Clause, its COPYING text), `onnx` finds ONNX Runtime 1.24.2 with its LICENSE and
      ThirdPartyNotices, `geist` finds Geist and Geist Mono (font, OFL-1.1), and a crate row
      expands to its texts. No `@types/` rows. Light and dark both read.
- [ ] **The installer still carries its resources.** The built installer still includes
      `resources/bin/README.md` (the bundle config repeats the base `resources` list).

## v0.37 — One-tap AI setup

Run an uninstalled TesseractTest executable with its own Vault and AI folder.

- [ ] First run offers Set up AI after choosing both folders. Settings offers the same bundle.
  The displayed download size includes the missing Windows runtimes.
- [ ] Open the Vault during setup and return to Settings. Progress follows the same download.
  Stop, close the app, and retry. Verified files are reused and incomplete files stay inactive.
- [ ] Run setup with an existing AI folder. The Vault uses the same text and image encoders and
  can still search its existing vectors after setup.
- [ ] With the test phone in Both mode, Windows finalises a queued short draft with its current
  Whisper model and leaves a longer final transcript from the selected phone model in place.

### v0.37 — Incomplete phone transcripts (ADR-0058, 2026-12-08)

Test build (`TesseractTest`) and the Tesseract Test phone in Phone mode, with a transcribe.cpp
model active (a debug override or a production-build row) and a memo that stops early.

- [ ] The memo arrives on the desktop with its text and an amber "Incomplete" label beside
  Transcript; no AI title or summary appears while it stays marked (wait past a drain).
- [ ] "Transcribe again" on the desktop (with the phone switched off) queues a job; when it
  finishes, the text is the desktop's, the label is gone and a title and summary appear.
- [ ] The phone's "Keep this text": after the next sync the label is gone on the desktop and
  a title is made from the same words.
- [ ] Settings → AI models → Voice memos → "Keep incomplete transcripts after" shows the five
  values (24 hours by default). Set 1 hour: an untouched incomplete memo is titled about an hour
  after it arrived. Set Never: it stays marked. The phone's Settings shows the same value
  after its next contact, and a change made on the phone shows here.
- [ ] Rename a memo here while it is incomplete, then complete it on the phone: the new text
  arrives and the typed title stays. Edit a transcript here: no phone push replaces it.
- [ ] A memo titled before the mark existed (an older build's cut-short text) is re-titled when
  the phone's complete re-run changes its words.
- [ ] (fix round 4) Edit the transcript here, then let the phone push an edit it made offline
  *before* yours: your edit stays. An edit the phone makes after yours replaces it.
- [ ] (fix round 4) Edit an Incomplete memo's transcript here: the label goes and the memo is
  titled from your words; it is never auto-accepted later.
- [x] (fix round 4) A rescued phone recording (Desktop mode) is transcribed here.
- [ ] (fix round 6) With the phone offline, edit a memo's transcript on the phone, then edit
  it here, then rename it on the phone. After the phone syncs: your words here stay, and the
  phone's new name shows.

## v0.37.1 — Hindi transcripts in Latin letters, Devanagari on request

Test build (`TesseractTest`) with the Tesseract Test phone paired, the phone's speech languages
including Hindi, and a desktop Whisper model that writes Hindi (Both or Desktop mode). Plan:
`docs/plans/v0.37.1-hindi-latin-script.md`.

- [ ] Settings → AI models → Voice memos shows "Hindi transcripts in", Latin by default, its hint
  one line, readable in light and dark.
- [ ] A Hindi memo the desktop transcribes (Desktop mode, or Both mode's final) shows natural
  Hinglish ("kya kar rahe ho", "mujhe nahi pata"), English words unchanged; its lines play from
  where they are clicked once the timing pass has run.
- [ ] Search for a Latin word of it ("pata"): the memo is found. Its AI title reads in Latin or
  English, not Devanagari.
- [ ] Switch to देवनागरी: the memo (open, and in Timeline/Search) shows the Devanagari words and
  lines; switch back: the Latin words return exactly. Its modified date does not change.
- [ ] Edit the memo's transcript, save, then switch the setting: the edited words stay, and the
  memo says "You edited this transcript, so it stays as you wrote it…". An English memo never
  changes and shows no such line.
- [x] Change the setting on the phone: after the phone's next contact this desktop's Settings
  shows it and its Hindi memos follow. Change it here: the phone follows after its next sync.
- [x] A Phone-mode Hindi memo transcribed on the phone arrives here in this desktop's script.
- [x] `scripts/api-smoke.ps1` passes its `PUT /settings/hindi-script` step against the test build.

### v0.37.1 round 3 — learned spellings, the original offered, old memos, the capital

- [x] A Hindi memo's Latin text starts with a capital letter; only the first.
- [ ] Edit a Hindi memo's Latin transcript, changing one romanized word to its English spelling
  ("kupan" → "coupon"; round 5 already writes "television" for टेलीविजन): other memos with that word show the new spelling at once, and so
  does the next memo transcribed; the phone shows it after its next sync. Adding or removing a
  word, or changing it to a different word, teaches nothing.
- [ ] (round 4) Switch to देवनागरी: a memo edited in Latin says "You edited this in Latin. Show
  the original Devanagari instead?"; "Show the original Devanagari" shows it at once (no
  question) with "Back to my edit", which brings the Latin edit back exactly, paragraphs and
  punctuation included. The choice reaches the other device after a sync. Switching the setting
  to Latin shows the edit again; back to देवनागरी, the memo shows what was chosen.
- [ ] (round 4) Edit the memo while its original shows: the new words become its edit.
- [ ] A memo transcribed in Devanagari before this version (a copy of an older test Vault)
  shows in Latin after the first launch, and back in Devanagari when switched; a hand-edited one
  is untouched; its date does not change.
- [x] `scripts/api-smoke.ps1` passes its `/romanize-overrides` step.

### v0.37.1 round 5 — English words inside Hindi are written in English

- [ ] A Hinglish memo (Hindi with English words: "aaj client ke saath meeting hai, lawyer ne
  requirements bheje", "ChatGPT mein daala") shows the English words in English in the Latin
  view: "lawyer", "requirements", "setup", "ChatGPT", not "loyar", "rikwayarments", "setaap",
  "chait jipiti". Switching to देवनागरी shows the recognizer's Devanagari unchanged.
- [ ] Hindi words that sound like English stay Hindi: "bas", "kal", "par", "pul", "aap",
  "sari" (not "bus", "call", "pair", "pull", "app", "sorry").
- [ ] Correct an English word the memo got wrong (for example a name): other memos follow your
  spelling, as in round 3, even where the loanword layer had written something else.
- [ ] Settings → About → Third-party licences lists "CMU Pronouncing Dictionary" and "SCOWL"
  as word lists, with their licence texts.

### v0.37.1 round 6 — learned spellings only on yes; list and delete

- [ ] Edit a Hindi memo's Latin transcript: change a misheard word ("aaya" → "aayi", "tha" →
  "thi", "ladka" → "ladki") and spell another your way ("bahut" → "bohot"). After Save, only the
  spelling is asked about: "Always write बहुत as ‘bohot’?". No → nothing kept.
- [ ] Yes → "Spelling kept for new memos"; other memos are unchanged; the next memo with बहुत
  shows "bohot"; the phone shows the spelling in its Settings after a sync.
- [x] Settings → AI models → Voice memos → Learned spellings lists it; Delete removes it, and
  after a sync the phone's list loses it too; new memos are spelled by the rules again.
- [ ] A memo shown in Devanagari with "Show the original Devanagari" has tappable lines.
- [ ] A Hindi memo pushed by an older (v0.37) phone shows in Latin as soon as it arrives.

### v0.37.1 round 7 — spellings stay with their memos; common Hindi words stay Hindi

- [ ] Keep a spelling ("bohot" for बहुत). Memos transcribed before it keep "bahut" after a sync,
  closing and reopening the Vault, and switching to देवनागरी and back; new memos say "bohot".
- [x] Delete that spelling: memos transcribed while it was kept still say "bohot"; new ones
  "bahut".
- [ ] A Hindi memo you edited keeps "Show the original Devanagari" after the phone renames it.
- [ ] "मैंने कलम उठाई" shows "maine kalam uthai" (not "column"); "मटर" stays "matar".
- [ ] If keeping a spelling fails, the question stays and Yes can be tapped again.
- [ ] Settings → About → Third-party licences lists "FrequencyWords (Hindi)" (CC BY-SA 4.0).

### v0.37.1 round 8 — a peer never deletes an original

- [ ] With the test phone on an older build, rename a Hindi memo there and sync: the desktop
  keeps the memo's Devanagari; if the phone's words differ, the memo shows them with the note
  "These words came from an earlier version of this memo…" and no "Show the original" button.
- [ ] That memo stays as it is when Settings → Hindi script switches to देवनागरी and back.
- [ ] Transcribe it again on the desktop: the note goes and the memo follows the setting again.
- [ ] A memo transcribed with a kept spelling keeps it after a phone on an older build renames it.
- [ ] "कमीज़ का कॉलर साफ करो" shows "kamiz ka collar saaf karo"; "हॉस्टल" "hostel"; "स्क्रॉल" "scroll".

### v0.37.1 round 9 — no sync path deletes an original

- [ ] A Hindi memo the test phone (older build) cuts short again after it was accepted shows
  Incomplete again on the desktop.
- [ ] A hand-edited memo the desktop shows as "from an earlier version" offers "Show the original
  Devanagari" again after the phone (which still has the original) renames it and syncs.

### v0.37.1 round 10 — sync only on the same sync protocol (ADR-0059)

The phone-side steps are in `mobile_test.md` § v0.37.1 round 10; these are what the desktop shows.

- [ ] With a released 0.17.0 phone syncing against the TesseractTest desktop, Settings → Phone sync
  names that phone with the whole sentence "Sync paused: update Tesseract on this phone. It is
  older than this desktop…", not "API error 426" or "sync failed", within one sync of the phone.
  The Inbox pill shows the device amber ("sync paused, update needed"), and its detail shows the
  sentence in an amber box. Light and dark.
- [ ] Nothing that phone captured while paused appears in the Inbox until it is updated; then all
  of it arrives once.
- [ ] A round-10 phone still pairs with the TesseractTest desktop (QR, Approve) and syncs at once.
- [ ] Two round-10 builds: a hand-edited Hindi memo whose original is stale keeps that original's
  lines and pinned spellings after a phone holding an earlier version of the same edit syncs.
- [ ] The Note from `mobile_test.md` § v0.37.1 round 10 ("An edit that waited across the update")
  shows in the Inbox as a Note titled "Phone edit not applied: <title>", reads sensibly, and the
  memo keeps the desktop's words; deleting the Note and syncing again does not bring it back.
- [ ] A Hindi memo with "चैट जीपीटी" timed by a phone keeps its timed lines in Latin and Devanagari,
  and "ChatGPT" is never split across two lines.

### v0.37.1 round 11 — the recheck of round 10 fixed (ADR-0059 Amendment 1)

The phone-side steps are in `mobile_test.md` § v0.37.1 round 11. None of this has been run on the
TesseractTest desktop yet; the fixes are covered by automated tests only.

- [ ] The TesseractTest desktop opens a round-10 Vault copy and migrates it to schema 33 without
  error (Settings → About still opens; memos, notes and devices all there).
- [ ] **A refused old edit keeps the memo as it was.** In the round-10 "An edit that waited across
  the update" run, with the memo showing its original Devanagari before the phone syncs, the memo
  still shows the original afterwards ("Back to my edit" offered). A later hand edit on the phone
  (made after the update) replaces the words normally.
- [ ] Renaming or editing that Note, or deleting it permanently, and syncing the phone again never
  creates another Note. Two memos with the same title each refused the same way get a Note each.
- [ ] **The desktop's own timing pass around a loanword.** A Hindi memo with "चैट जीपीटी" that the
  desktop times (Memo timings) plays its lines in Latin and Devanagari, and "ChatGPT" is never split
  across two lines. Light and dark.
- [ ] A phone that pulled a Hindi memo before the desktop timed it, then hand-edits it, leaves the
  desktop's timed Devanagari lines: "Show the original" still shows timed lines.
- [ ] **Release notes on a hand-published release.** `local-release.ps1` writes
  `releases\v<ver>\release-notes.md` with the paired-update notice, and the printed
  `gh release create` command passes it with `--notes-file`. (Read the file; nothing is published.)

### v0.37.1 round 12 — the review of round 11 fixed (ADR-0059 Amendment 2)

The phone-side steps are in `mobile_test.md` § v0.37.1 round 12. None of this has been run on the
TesseractTest desktop yet; the fixes are covered by automated tests only.

- [ ] **A repeated old edit keeps the words' version.** A memo hand-edited at version 100 on the
  desktop; a phone just updated from 0.17.0 that holds the same edit and a later rename syncs; then
  another round-12 phone pushes a newer hand edit of that memo. The newer edit is what both devices
  show; the rename applies.
- [ ] **A note and a memo of the same id.** A hand-edited memo turned into a note on the phone, its
  body edited, synced: the desktop shows the note's body. Turned back into a memo with new words:
  the desktop shows those words, the memo offers no "Show the original", and no earlier words come
  back.
- [ ] **The desktop's timing pass over "चैट जी पी टी".** A Hindi memo whose timing pass cuts the
  phrase twice plays "ChatGPT" on one line, in Latin and Devanagari. Light and dark.
- [ ] **Release notes from `bun run release --local`.** After a local build (no publishing), read
  `releases\v<ver>\release-notes.md`: it is the paired-update notice word for word, and the printed
  `gh release create` command passes it with `--notes-file`, not as an asset.

### v0.37.1 round 13 — the device run's failures fixed (2026-12-16)

The phone-side steps are in `mobile_test.md` § v0.37.1 round 13. None of this has been run on the
TesseractTest desktop yet; the fixes are covered by automated tests only.

- [ ] **A Hindi memo is never transcribed as Urdu (F2).** A phone memo with speech languages English
  + Hindi, Transcribed by Desktop, spoken in plain Hindi: the desktop's transcript is Devanagari
  (`transcript_original`) shown in Latin, never Arabic script. Re-transcribe it from the memo's menu:
  the same. After "Memo timings" runs, its lines are tappable.
- [ ] **The memo from the device run.** Re-transcribe memo `01a27ea1-c6c1-…` (the one stored in
  Urdu script): it comes back in Hindi.
- [ ] **English words in Hindi memos (F3).** The memo "अभी चाट GPT खोलो … क्लाइन कॉल का सेट अप … रिक्वार्मेंट्स"
  shows "ChatGPT", "client", "setup", "requirements" in Latin on the desktop and in search; the
  Devanagari view is unchanged. A Vault reopen re-derives older memos the same way.
- [x] **`scripts/api-smoke.ps1` runs past the sync gate (F1).** `pwsh scripts/api-smoke.ps1 -Code
  <code> -HostName <tailscale ip> -Port 7415 -KeepDevice` against the TesseractTest desktop: it prints
  "Sync protocol 1 (x-tesseract-sync-protocol)" and passes `GET /objects`, `PUT
  /settings/hindi-script` and `/romanize-overrides`. Revoke the "api-smoke" device afterwards.

### v0.37.1 — a transcript only in its languages' scripts (2026-12-16)

The general script rule (`docs/plans/v0.37.1-hindi-latin-script.md` § Round 14); the phone half is
in `mobile_test.md` under the same heading. Not run on the TesseractTest desktop yet; the Memo View
line was checked in the mocked browser (`tests/visual/wrong-script.spec.ts`) only.

- [ ] **The device run's memo comes back in Hindi.** Re-transcribe memo `01a27ea1-c6c1-…`
  (English + Hindi, stored in Urdu script): Devanagari original, shown in Latin. The job log shows
  one detection pass and one decode, or a second decode in Hindi.
- [ ] **English and Latin-script memos are untouched.** Re-transcribe an English memo and (if one
  exists) a Spanish one: same text as before, no failure line.
- [ ] **The failure line.** If a memo still comes back in the wrong script: its `transcribe` job is
  failed after one attempt with "Couldn't transcribe this memo in Hindi." (Insights → Background
  work), the memo keeps no new transcript, the Memo View shows that line with "Transcribe again" in
  place of "No transcript", and the recording still plays. "Transcribe again" queues a fresh job
  and the line goes when it starts. Quit and reopen the app before pressing it: the job stays
  failed and the line stays (no automatic retry). Light and dark.
- [ ] **Memo timings.** On an English + Hindi memo with a Devanagari original, "Memo timings" times
  it in Hindi (lines tappable); on an English memo with Hindi chosen, in English.

## v0.39 — Drawings are read from their picture, not from their coordinates

Test desktop only (`TesseractTest`, a copy of the real Vault; never the real install). The
captioning model (SmolVLM2) must be installed in the test AI folder. Plan:
`docs/plans/v0.39-drawings-are-read-not-their-coordinates.md`.

- [x] **The failing drawing embeds.** After the first start, Insights → Background work shows no
      failed "Text embeddings" job for "Clevani Hero Flow"; no Retry needed.
- [x] **Search reads typed text, not coordinates.** A word typed in a drawing finds it; searching
      `strokeColor` or `coordinates` finds no drawing.
- [x] **An unlabeled sketch is read.** Draw a cell (or a house) with no words, leave the editor,
      wait for Background work to finish: reopening shows "What Tesseract read" with a
      description, and searching `cell` (or `house`) ranks it.
- [x] **Handwriting is read.** Write a word with the pen neatly, and another messily; leave. The
      reading lists the neat one; note whether the messy one came through.
- [x] **Moving everything doesn't re-read.** Select all and move the whole drawing, leave: no new
      caption job. Move one shape away from the rest, leave: a new one.
- [x] **Summaries are rewritten.** The six existing drawings' AI summaries no longer mention
      coordinates or styling properties.
- [x] **A photo survives.** Drop a photo into a drawing **from Explorer**, leave, reopen: it's
      there, where it was let go; the card thumbnail shows it; restart the app: still there. The
      browser-mock screen tests can't see a real OS drop, so this is the only check of it.
- [x] **A mixed drop.** Drop two photos and a PDF onto a drawing together: both photos land, the
      PDF is named in a toast, and nothing is added to the Inbox or the Canvas.
- [x] **Paste and Add photo.** Paste a copied image into a drawing, and add one with the editor's
      "Add photo" button: both land and survive a reopen. A GIF or SVG over 4 MB shows "Couldn't
      add photo" and nothing changes (other photos are scaled down to 1440 px first, so a large
      JPEG is added normally). A `.jfif` from Explorer lands like a JPEG. Paste was exercised
      with a clipboard event in the real WebView. The `.jfif` was dropped from Explorer.
- [x] **A drawing image over shapes asks first.** Export a drawing from Excalidraw as a PNG with
      "Embed scene", then drop it **from Explorer** onto a drawing that has shapes: "Replace this
      drawing?" appears, with Cancel focused. Cancel: nothing changes. Add as photo: the image
      lands as a photo and the shapes stay; reopen: still there. Replace: the dropped drawing's
      shapes replace the old ones. Drop the same PNG on a new, empty drawing: it loads at once,
      no question. Check the dialog in light and dark.
- [x] **Merging two drawings.** If Insights offers to merge two drawings, Merge works (no error),
      and the merged-away drawing, restored from the Trash, still shows its photos.
- [x] **A missing old photo doesn't lock.** Open "Aetrix" (its photo was never saved): the editor
      opens, leaving and quitting work normally.
- [x] **The last stroke survives a quit.** Draw a stroke and press tray Quit at once. After
      restart, confirm the stroke is still there. Repeat with ✕ when close-to-tray is off.
      Native ✕ passed on TesseractTest. The automated Quit check used the same native menu item
      and handler from a test window menu. Quit waited for a held save, and the stroke rendered
      after restart. The Windows notification-area click itself was outside this test.
- [ ] **Light and dark.** The reading panel reads in both themes. A photo in a drawing keeps its
      real colours in dark mode. TesseractTest reproduced a colour shift in imported PNG and SVG
      images. Retest after adopting the stable Excalidraw release that includes the fix.
      See the [v0.39 known issues](KNOWN_ISSUES.md#v039--drawings-are-read-not-their-coordinates-desktop).

## v0.37.2 — Phone or Desktop: the Both transcription mode is retired

Test build (`TesseractTest`) on a copy of a Vault whose `config.json` says
`"transcriptionMode": "both"` (copy the real one, or edit the copy's file before the first
launch), with the Tesseract Test phone paired. Plan: `docs/plans/v0.37.2-phone-or-desktop.md`.

- [x] First launch: the copy's `config.json` (and `tesseract.config.json` inside the Vault) now
  say `"transcriptionMode": "phone"`; `transcriptionModeChangedAt` is the value it had before.
  A second launch leaves both files untouched (modified time unchanged).
  (Second half 2026-12-22, build `0dd6fca1`: two launches, both files' modified time unchanged.)
- [x] Settings → AI models → Voice memos: "Phone memos are transcribed by" shows Phone, offers
  only Phone and Desktop, and the hint is one line in light and dark ("The phone transcribes at
  once. Its transcript is final." / "This desktop transcribes once the phone reaches it.").
- [x] Switch to Desktop here: after the phone's next contact its Settings shows Desktop. Switch
  back to Phone: the phone follows.
- [ ] A v0.37.1 phone build (same sync protocol; anything older gets 426 and can't sync) still in
  Both mode (if one is at hand): its next contact
  turns its own setting to Phone; a short memo it captured before that, marked Draft, is still
  re-transcribed here and the phone's "Draft" label goes once it syncs.
- [x] A short memo recorded on the updated phone arrives here final: no transcribe job is queued
  for it in Insights → Background work, and it is titled straight away.
- [x] `scripts/api-smoke.ps1` passes its `PUT /settings/transcription-mode` step against the test
  build (and a manual `{"mode":"both"}` PUT answers `{"mode":"phone",…}`).

**Desktop failure reaches the phone (v0.37.2 addition, device run 2026-12-21 "Server failure").**
Same test build and Vault copy, the Tesseract Test phone paired in Desktop mode.

- [x] First launch of a Vault copy that already holds a phone memo whose transcribe job failed
  for good (e.g. the run's `desktop_pending` fixture, or a wrong-script Hindi memo): the launch
  retry re-runs an ordinary failure (the phone shows "Waiting…" again until it fails again); a
  wrong-script one stays failed, and the phone shows "Couldn't transcribe this memo in Hindi."
  after its next sync.
- [ ] A fresh Desktop-mode memo the desktop can't transcribe: the phone keeps "Waiting for the
  desktop to transcribe" through the first two failed attempts and switches to the failure line
  only after the third (Insights → Background work: failed).
- [ ] A wrong-script memo: "Transcribe again" on the Memo View; the phone's line goes back to
  waiting after its next sync, and a successful transcript replaces it on the phone.
- [x] An ordinary failure (no "Transcribe again" on the Memo View): Insights → Background work →
  "Retry failed jobs"; the phone's line goes back to waiting after its next sync.
- [x] Trash such a memo, relaunch, restore it: the phone shows its failure line again.
- [x] (round 3, Q2 c) Relaunch with a wrong-script memo waiting: Insights → Background work still
  shows it failed, and the phone's next sync pulls it again (its failure line stays). Relaunch
  again: no other memo is re-sent (the phone's pull is small).

**Hindi heard as English (v0.37.2 addition, 2026-12-22).** Same test build and Vault copy, the
phone in Desktop mode with English and Hindi chosen. Each check is a line in `language-checks.jsonl`
in the test build's app data folder; a memo Whisper is sure of has none.

- [x] Re-transcribe the memo that starts in English and goes on in Hindi (the crash-test memo,
  2026-12): it comes back in Hindi, shown in the Vault's script, not as an English paraphrase, and
  the file gains a line with `"kept":"hi"`.
  (2026-12-22, build `0dd6fca1`: sent again as a new memo; Hindi in Latin letters, `"kept":"hi"`.)
- [ ] Record five short Hindi memos (2–4 s) in Desktop mode: none comes back as an English sentence.
  (2026-12-22: 16 of 16 randomly drawn 3 s clips came back in Hindi. Of the five hardest of 418, picked on
  purpose, one did, three stayed English and one had no speech found, as the lab run predicted. Not yet spoken.)
- [x] Record five short English memos: all stay English, and any line they add says `"kept":"en"`.
  (2026-12-22: five recorded clips the model was unsure of, 1–2.5 s, sent in instead of spoken.)
- [x] Record 5 s of silence: it ends as it did before this change ("no speech found", or a stray
  English word), never as a Hindi word.
  (2026-12-22: 4 s of silence came out as "you".)
- [ ] A long clear English memo takes no longer than before and adds no line.
  (2026-12-22: 29 s clip, no line added; its time was not measured.)
- [ ] The Memo View's line times still work on the re-transcribed Hindi memo (the timing pass uses
  the same language).
  (2026-12-22: the Hindi memo got four timed lines; tapping a line was not tried.)

## v0.40 — Hindi memos by SraVaani, and three levels of clean-up

Any test build made after `bun scripts/build-speech-server.ts` (without the engine files Whisper writes Hindi).

- [ ] First run: after the Vault, one screen asks "Which languages do you speak?" (English ticked, the
  last one can't be unticked) and for the level of AI (Balanced selected); Back returns to the Vault step;
  Settings shows the same answers afterwards.
- [x] An existing Vault with Hindi memos: Settings → AI models has Hindi ticked, setup offers "SraVaani 1.5
  (Hindi transcription)", 540 MB, as the one missing item, and nothing downloads by itself. (2026-12-23)
- [x] Its Download button fetches the file; the next Hindi memo is written by SraVaani without a restart,
  and an English one by Whisper. (2026-12-23)
- [ ] Stop and resume that download; delete the model: Whisper writes Hindi again, and the line under the
  languages says so.
- [ ] Untick Hindi: setup no longer lists the model, an installed one can still be deleted.
- [ ] Settings → "AI level": each level saves, survives a restart, and changes only memos transcribed
  afterwards. "Transcribe again" at Accurate cleans up an older memo.
- [x] Quit: no `speech-server` is left running. (2026-12-23, with no memo in progress)
- [ ] The same Hindi memo at each level: Fast has every word and no added full stops; Balanced adds
  full stops and capitals; Accurate also drops "umm" and repeats and applies a spoken correction.
- [ ] A Hindi memo with thinking pauses ("मुझे लगता है … कि", "मैं घर जा रहा हूँ … और फिर"): no full stop at them, at Balanced and at
  Accurate. (2026-12-24: the first rule put one at half of such pauses; changed, not yet seen in the app.)
- [ ] An English memo at Accurate: "um" and repeated words are gone, Whisper's own full stops, commas and capitals are as
  before, "As heard" shows all of it, and a tap on a line plays it. Its title appears after that, not before.
- [ ] The same memo at Balanced: exactly what Whisper wrote, and no "As heard".
- [ ] Accurate, in English and Hindi: "Meet me at 5, no no, 6 o'clock" keeps only the 6 and no stray mark; "I, I think" becomes
  "I think"; "Dial 1 for no, 2 for yes" keeps every word.
- [ ] A Hindi memo Whisper wrote (Hindi unticked) at Balanced: no full stop or name of ours is added.
- [ ] A small window with the History panel open: delete that note on the phone and sync; the notes list is there again.
- [ ] A memo the phone transcribed at Accurate is finished here with this desktop at Fast.
- [ ] Accurate with the AI model missing, then installed: the waiting memos are finished without doing anything.
- [ ] First run and Settings say what each level does and that the phone has its own.
- [ ] "As heard" on the memo shows every word as spoken, "Cleaned up" goes back, and Copy copies what
  is shown.
- [ ] Accurate with the AI model missing: the memo has the rules' text, nothing is said on it, and
  the log has one `[clean-up] fell back:` line.
- [ ] Close the app while Accurate is working on a memo: it goes on after the next launch.
- [ ] Edit a memo while Accurate is working on it: the edit stays.
- [ ] Numbers, places and months: a memo with dates, a price and a city shows digits, commas between
  numbers said in a row, and the usual English spelling.
- [ ] An English memo is still written by Whisper.
- [ ] A memo of 25 minutes or more finishes, and its line times are right to the end.
- [ ] Settings: every page reads comfortably in both themes and nothing wraps badly in a small window.
- [ ] Every other screen (Inbox cards, a full box, Notes, Folders, Timeline, Search, Insights, Inspector, Trash, dialogs, toasts): text reads comfortably, the same kind of text is the same size, and no card is cut at the bottom of a box.
- [ ] Spacing: rows, cards, groups and icons have the same calm gaps on every screen, and nothing touches.
- [ ] The window stops at 800 x 500 (a 1366 x 768 laptop at 125 %). There, with the side panel open: the Notes list and the
  Folders tree step aside, and the Inbox toolbar shows icons with their names as tooltips. All come back when it closes. (Insights' list
  needs a window of about 910 px and is not there at 800.)
- [ ] Folders: an open folder, a tag and Unfiled have a chevron before the title; it returns to Quick Open.
- [ ] An AI folder under a path in Devanagari: an English memo is transcribed. (Whisper's server and model
  checked there on 2026-12-24, not the whole app.)

## v0.40.4 — Desktop polish

Seen in the browser mock with invented data only, until a row is ticked here.

- [ ] Inbox, dark and light: cards stand out from their box, and the box from the canvas. A Custom Canvas looks right too.
- [ ] A drawing with black strokes shows them on its card in dark, and in light after switching the theme. A photo in it keeps its own colours.
- [ ] Hover a folder in the sidebar: its name, a line per kind, who made it. One tooltip only, never a second one from Windows.
- [ ] Hover a folder card: nothing when it already names everything; the full list when it says "N more".
- [ ] Dragging folders on Quick Open and dropping an item on a folder still work, and right-click still opens the menu.
- [ ] Timeline on the real Vault: opens quickly, counts per day are right, pictures show, a missing picture leaves no gap.
- [ ] Click a day far back, then a month's name, then today: the list visibly scrolls there, down and up, and stops with that day's
  heading at the very top (today: the top of the page). Turn the wheel on the way, over the list or the calendar: it stops at once and
  obeys you.
- [ ] A jump goes a touch too far and settles back, softly. Today is at the very top, so a jump there just stops.
- [ ] Open a note from the Timeline: Back is in the corner of the pane, in a wide window and a narrow one.
- [ ] Scroll slowly through the Timeline: the date you are reading stays at the top, and rows go under it cleanly.
- [ ] Where the year changes the calendar has a gap with the year in it. Point at December and January: a straight line each.
- [ ] Scroll down in the calendar, move the mouse out, wait ten seconds, come back: it is where you left it.
- [ ] Point at a day: a card like a folder's, left of the dots, covering none. It follows from day to day and leaves on a click or scroll.
  Point at a month's name: its lines appear and the others dim.
- [ ] Click a picture or a link in the list with the calendar scrolled away: the calendar comes to that day and rings it. The ring leaves
  when you read on into another month. Ticking rows in "Re-tag…" rings nothing.
- [ ] Scroll far down, filter to notes, open one, press Back: same filter, same rows, same place in the calendar, that day ringed.
  The same for a memo, a drawing and a canvas (the small arrow before its path). Clicking Timeline in the rail starts at the top, unfiltered.
- [ ] With Windows' animation effects off, a jump is there at once.
- [ ] Only in a Vault with over 1,000 items after the day you pick: the list slides in starting there, and "Back to newest" returns.
- [ ] Filter the Timeline to voice memos: counts and dots change with it.
- [ ] Double-click a PDF and a video on the Inbox and on a Canvas, and click them in the Timeline: each opens in its own program.
  An image opens in the preview, a link in the browser. One whose file is gone says so.
- [ ] Insights: every kind is in the list at once; a click shows that pair. Link, Merge, "Not the same", Connect, Add tag, Merge tags,
  "Keep placement" and "Never for these" each work, the name leaves the list and the next one shows.
- [ ] "7 didn't finish" opens the failures, grouped by reason with the original text; Retry works. The Inbox's failed pill opens it too.
- [ ] A date range that ends today includes today, in Search and in the Timeline.

## macOS port — the desktop app on a Mac

**Mac:** MacBook Air (Mac17,3), Apple M5, 16 GB, macOS 27.2.1 (26B131). **Build:** a development build with the test identifier
(`com.v3sper.tesseract.test`) and a new, empty Vault in `~/TesseractTest` (`docs/ops/run.md` § 0b). Ticked 2026-12-25 unless
a line says otherwise; a tick means seen on that Mac. Plan: `docs/plans/macos-port.md`.

**First run and everyday use**

- [x] The app opens, and first run makes a Vault. (The path was passed by command.)
- [x] First run through **Choose Vault folder…**, the Mac's own folder window. (The installed app.)
- [x] The Inbox draws, with a photo card. (The photo was imported by command.)
- [ ] Drag a photo from Finder onto the Inbox, and one into an open note.
- [ ] Paste a screenshot (⇧⌃⌘4, then ⌘V) onto the Inbox and into a note.
- [x] The editor: heading, list and bold typed as Markdown.
- [ ] A drawing made with a real mouse or the trackpad: the strokes follow the pointer, and the thumbnail is right.
- [x] A new canvas.
- [ ] Trackpad: two fingers move the Inbox and a canvas in any direction, a pinch or ⌘ + scroll zooms, and neither moves the page. (Built 2026-12-26: before, two fingers zoomed. Windows keeps its wheel zoom.)
- [ ] The lock at the bottom left of the Inbox and of a canvas: locked, dragging a card or a box moves the view and nothing else; it is still locked after opening the app again; unlocked, both drag as before. (Built 2026-12-26, every platform.)
- [ ] Double-click a box, and a box inside a box: the view glides in until it fills the window. Double-click the empty canvas, or the same box again: everything is back in view. Double-clicking a card still opens it. (Built 2026-12-26, every platform.)
- [ ] Zoom out of a big Inbox: note titles alone, then the names of boxes and the boxes inside them, then only the outer boxes' names, readable at every distance, in the Newsreader font with the number of notes under each; a sub-box's name is smaller than its parent's, no name is cut off in a low box, and loose cards stay as blank cards. **Fit all** shows a big Inbox whole (down to 5%). Zoom in and it all comes back. (Built 2026-12-26, every platform.)
- [x] Quick search (⌘K) and the Search screen, by keyword; no model was installed yet.
- [x] An `.m4a` and a WhatsApp-style `.ogg` (Opus) load and play. (Muted, through an audio element in the app's window.)
- [ ] The same two from a voice memo's own player, with sound.
- [x] The notes are there after quitting and opening again.
- [ ] A new note takes the cursor. (2026-12-25: it doesn't. The code is shared and Windows does the same: `KNOWN_ISSUES.md` § "macOS port".)

**Keyboard** (real key presses)

- [x] ⌘1 to ⌘6, ⌘, (Settings), ⌘K, ⌘/, ⌘N and ⇧⌘N. Esc closes dialogs.
- [x] In the editor: ⌘A, ⌘C, ⌘X, ⌘V, ⌘Z, ⇧⌘Z.
- [ ] Settings → Keyboard: record a new shortcut, see it as ⌘ ⌥ ⇧ symbols, use it, reset it. ⌘Q is refused as reserved.

**Quitting saves** (type, then quit at once; open again and read the note)

- [x] ⌘Q, twice: every character kept, the app gone in about 0.1 s.
- [x] The quit event the Dock sends: every character kept.
- [x] Menu bar icon → Quit Tesseract: every character kept.
- [ ] Dock icon → Quit, with the real mouse.
- [ ] Log out with a note half typed; then the same with Restart.
- [ ] A save that fails: "Don't quit" keeps the app open, and also stops a log-out.
- [x] After quitting while an AI model is loaded, no `llama-server` or `whisper-server` is left. (Process list.)

**Window, Dock and menu bar**

- [x] The red button and ⌘W hide the window, and the app keeps running.
- [x] A real Dock click brings it back, after the red button and after ⌘H.
- [x] The menu bar's Open Tesseract brings it back, after ⌘H and after ⌘M.
- [x] The menu bar menu has Open Tesseract, Run Sync and Quit Tesseract.
- [x] The menu bar icon is easy to see on a dark menu bar.
- [ ] The same on a light menu bar (Light appearance and a light wallpaper).
- [ ] Run Sync from the menu bar with the window hidden: a notification says what it did.
- [ ] Full screen, a second Space and a second display: the window comes back where it was.
- [ ] Settings in light and dark: no wording about Windows or the system tray, except where it is about Windows.

**AI** (installed by the app's own setup, from an empty app-data folder)

- [x] Setup offers the right items: 7.6 GB, the Mac's real free space, and `whisper-server` already installed.
- [x] `llama-server` `b11247` downloads and unpacks with its links and run permission.
- [x] Every model finishes downloading, and a stopped download resumes. (After quitting, and after a failed connection.)
- [x] Text embedding: a new note is found by meaning, not only by its words. ("italian dinner recipe" found the pasta note;
      46 ms once loaded, 185 MB, on the GPU.)
- [x] Generative: a note gets a title, a summary and tags. (17 notes in about 17 s; Sync filed 9, named 3 Collections and tagged 17 in
      19 s. 1.5 GB, and 6 GB counting the model file.)
- [x] Captioning: a photo gets a description. (Right for a wallpaper and for a photo of the Golden Gate Bridge; about 3 s each, 1.5 GB.)
- [x] Image embedding: two copies of one photo are found as duplicates. (0.2 s each in a development build, app at 433 MB. The
      suggestion was read from the database, not on the Insights screen.)
- [x] Transcription: an `.m4a` and an `.ogg` memo are transcribed. (Clips of 7 and 12 s, word for word, both done within 24 s
      including loading the model; 675 MB.)
- [ ] Activity Monitor → GPU shows `llama-server` and `whisper-server` using the graphics cores.
- [ ] All of it with a browser open: memory pressure stays green or yellow, and the Mac stays usable.
      *2026-12-25, with other apps open but no browser: 20% or more stayed free and swap didn't grow.*
- [ ] Settings → AI models doesn't offer the Hindi model, and a Hindi memo is written by Whisper.

**Installing**

- [x] `bun run build:macos` finishes, and `codesign --verify --deep --strict` accepts the app. (24 MB `.dmg`, 66 MB app.)
- [x] Install from the `.dmg` by dragging into Applications, and open it: no warning, since it was built here. (Copied by command, not dragged.)
- [x] The installed app transcribes a memo with the `whisper-server` it carries. (Both memos; the first load took about 15 s.)
- [ ] Restart the Mac and open it again: Vault, settings and models are there.
- [x] A second launch while it runs brings the first window forward.
- [ ] Settings → About → Third-party licences lists whisper.cpp.
- [ ] A downloaded `.dmg` (from CI): the block, then System Settings → Privacy & Security → Open Anyway.
- [x] Settings → Check for updates, with no Mac file in the latest release: "The latest release has no version for this system yet."
- [ ] `scripts/uninstall-macos.sh`: `--dry-run`, then a real run. It asks before each group and keeps the Vault unless DELETE is typed.
      *2026-12-25: tried only on made-up home folders, never for real. Since v0.48.1 build tools are asked about only with `--tools`,
      and SSH keys never; a dry run on the real Mac looked right on 2026-12-28.*

**System features** (the installed app)

- [ ] Launch at login: the switch writes `~/Library/LaunchAgents/Tesseract.plist` pointing into `/Applications`; log out and in, and it runs.
      *2026-12-25: the file is right, and starting it with `launchctl bootstrap`, as a login does, runs the app. No real log-out yet.*
- [ ] With "Start with the window hidden": only the menu bar icon after login, and a Dock click opens the window.
      *2026-12-25: seen with the same simulated login; opening the app again showed the window.*
- [ ] Switched off again: the file is gone and it doesn't start.
- [ ] Turned off in System Settings → Login Items instead: what our switch shows then.
- [ ] Phone sync over Tailscale, with the app opened from Finder and the **test** phone app: pair, sync both ways.
- [ ] Phone sync over Wi-Fi with the fallback on: macOS asks once about the local network; after Allow the phone finds the Mac.
      *2026-12-25: a script acting as a phone over Wi-Fi paired after Approve, sent and fetched a note, and was refused once
      revoked. No real phone yet.*
- [ ] The same after Don't Allow: what the app and the phone say.
- [ ] Install a second build over the first: which permissions macOS asks for again.
- [ ] Close the lid for ten minutes, open it: the phone syncs again without restarting the app.
- [ ] Backup to a USB stick and to a USB SSD: offered, and Back up now finishes.
- [ ] A drive that holds the Vault is refused, and a mounted `.dmg` isn't offered.

**On Windows, for the shared code this changed**

- [ ] Shortcuts still show and work as Ctrl and Alt; tray Quit and ✕ still save; AI setup still installs the Windows engines.

**A testing trap:** while the window is on another Space, WebKit pauses closing animations, so a closed dialog looks stuck
open. Bring the window to the front first.

## v0.42 — Vault graph (desktop)

Use an isolated TesseractTest Vault. See the [graph plan](../plans/v0.42-vault-graph.md)
for the reference moments and expected interaction.

**2026-12-24, Windows TesseractTest, 1100 × 720 at 150% scale.** The isolated executable
started with an empty Vault and Sync off. The following checks used synthetic data created
through the real desktop commands. The checklist below retains the wider release checks.

- [x] Compare every live Object ID with `list_objects` and the incident Relationship IDs
      of five Objects with `list_relationships`. The snapshot had 253 Objects including
      two Custom Canvases, 13 Collections and 251 Relationships.
- [x] Pause the overview and compare two stationary frames. Restart it and verify that
      rotation resumes. Focus the 100-member Film studies Collection and drag to turn it.
- [x] Switch through all three groupings. Open the Interaction design Note and the nested
      Sketches Canvas. Return to the same selection after each.
- [x] Link Unlinked idea to Desk height. Check the incoming row on Desk height. Cancel
      removal and verify the link remains. Confirm removal and compare every Relationship,
      Object body, position, Canvas ID, Primary Collection and pin with the initial state.
- [x] Record a half turn of Film studies, return to Overview, open Design systems, follow
      Interaction design and switch to Relationships. The labels stayed upright and the
      panel remained stationary through the turn.

**Additional release checks**

- [ ] **Whole Vault.** Open Graph (as the main view, or with Show in Graph). Compare the Object count with
      the live Vault. Check an empty Collection, a nested Custom Canvas and an unlinked Note.
      A Custom Canvas has one point. Trashed Objects and their Relationships are absent.
- [ ] **Orbit.** Leave the overview alone, pause and restart rotation, then drag. Zoom and pan.
      Select a group with at least 100 members. Turn the fan through a half turn. Lines stay
      attached, labels remain upright and the details panel stays still.
- [ ] **Places and links.** Switch between Overview, Collections and Relationships. Search for
      a Note, follow its outgoing and incoming rows, and use Escape to step back. Verify that
      a Collection membership never offers a Remove Relationship action.
- [ ] **Return.** Use Show in Graph from the Inspector. Open a Note and return. Open a nested
      Custom Canvas and return. Check the selected point, camera and position in the list.
- [ ] **Editing.** Link an unlinked Note to a second one. Check its backlink, cancel one removal,
      then confirm removal. Ensure both Objects keep their text, Pinning, Filing and Placement.
      A wikilink should direct you to its source Note.
- [ ] **Accessibility.** Use keyboard navigation and reduced motion. Check both themes and
      the collapsed details panel at a narrow width. Toggle auto-rotate and reopen Graph.

## v0.42.1 — Graph or Inbox as the main view (desktop)

Use an isolated TesseractTest Vault. The browser mock covers the clicks and keys; the file
picker, the real files and the restart are only checked here.

**2026-12-24, Windows TesseractTest, driven by a script.** The setting survived a restart and the
app opened on the Graph with no Inbox in the sidebar. A Bookmark, Box and Canvas were each
selected. Three images chosen in the real file picker were lit and listed, landed on separate
spots, and Ctrl+Z removed them. Sync ran from the header, with no models installed. Nobody has
yet worked the list below by hand.

- [ ] **Switching.** Settings → General → Main view → Graph. The sidebar's first entry turns
      into Graph and there is no Inbox. Quit and start again: the app opens on the Graph with no
      flash of the Inbox. Switch back to Inbox and restart: it opens on the Inbox, with no Graph.
- [ ] **Create bar.** With Graph as main, press Ctrl+N on the Graph, in a Note while typing, in
      Folders and in a Drawing. The bar opens each time. Escape closes it and leaves the text alone.
- [ ] **One of each.** Add a Note, Drawing, Image, PDF, Bookmark, Canvas and Box. Each is
      selected in the Graph, or opens its editor with a Back to the Graph. Open the Inbox from its
      point: every card is there, none on top of another.
- [ ] **Several images.** Pick five in the file picker. All five are lit and named, and listed
      under Just added. Choose one, then press Escape twice: first the five, then the old view.
      Ctrl+Z removes the five.
- [ ] **Sync.** Press Sync in the Graph's header, go to Notes and back while it runs. The button
      still says Syncing…, the summary appears at the end and the graph shows the new filing.
- [ ] **Search.** On the Graph, press Ctrl+K and type a word from inside a Note, then a Collection's
      name. Each result moves the graph to its point. In Notes, the same results open the Note, and
      the Collection in Folders. Escape gives the caret back to the Note being written.
- [ ] **Phone sync on the Graph.** With a paired phone, the pill at the bottom right shows the same
      state as on the Inbox, and Sync now reaches the phone.
- [ ] **Inbox as main.** Ctrl+N makes a Note at once, the top bar and its Sync work as before.

## v0.42.2 — Large Vaults drawn by the graphics card (desktop)

Needs a Vault of more than 400 Objects; smaller ones are drawn as before.

- [x] **Motion.** 2026-12-25, TesseractTest driven by a script, 150% scale: 10,000 Notes turned at
      240 fps in the overview and with all of them in one fan. Nothing was drawn at rest.
- [ ] **Sleep and wake.** Leave a large Vault's Graph open, put the computer to sleep and wake it. The
      picture is complete, and dragging still turns it. Repeat with the window hidden in the tray.
- [ ] **A weaker computer.** On integrated graphics, or on battery, a large Vault still turns smoothly.
- [ ] **A Mac.** The same Vault in the `.dmg` build: the lines and points are there, the names sit beside
      their points, and it turns smoothly on a Retina screen.
- [ ] **By hand.** Pinch, wheel, hover and click on a large Vault, in both themes.

## v0.43 — Desktop onboarding (2026-12-25)

A TesseractTest build with a fresh identity, never the real install or Vault (`docs/ops/paired-test-runs.md`). Seen so far in
the browser mock only.

- [ ] Welcome: the logo builds smoothly from the small cube, and the heading follows.
- [ ] Each demo plays once. Drag a card, write a note, search for a word of your own, Play again.
- [ ] The Graph demo: it turns, picks the memo and shows four links. Drag it, click a point, Fit all.
- [ ] "How do you like to work?": Continue waits for a pick. **Map**: the ending runs, then the Graph opens with no flash of the Inbox.
      Again with **Board**, which opens the Inbox.
- [ ] The slider follows the mouse, stops at three places, and the sample memo changes with it.
- [ ] A new Vault: "Open Tesseract" fades, the logo folds up, the cube flies past, and the Inbox appears. No text or toolbar
      shows before that. A click skips it.
- [ ] The Vault holds `ai\`, the download starts by itself, and its size is the one the switch showed.
- [ ] Point it at an existing Vault with Hindi, Accurate and models elsewhere, and touch none of those: all three stay and nothing
      downloads again.
- [ ] Move a Vault with `ai\` inside to another place and point first run at it: the models are found.
- [ ] A Vault folder that can't be written to: the reason shows on the last page and the answers are still there.
- [ ] Pick a folder on a network drive that is switched off: the window stays usable, and the folders page says it couldn't be read.
- [ ] Too little free space: the folders page says so, and the switch is off.
- [ ] "Keep Tesseract always running" on: it starts at the next login, in the tray.
- [ ] **Back up now** to an external drive: the copy has no `ai` folder.
- [ ] Settings → About → Start the tour: it runs, and the Vault is unchanged.
- [ ] Windows' "Animation effects" off: nothing moves, and the app simply opens.
- [ ] 800 x 500 window, light and dark: every page fits.

## v0.44 — Ties on the Inbox (2026-12-26)

The screen was checked in the browser mock and the commands in Rust tests. **No test covers the two joined together (part A),
or a real Vault going through migration 0036 (part B).** Use the test app, never the real one.

**A. The real window.** Double-click `Open My-Tester-v3.command` in the `My-Tester-v3` folder.

Seen once on a Mac by Claude, 2026-12-26: a card clicked, its two waiting ties and lines shown, ✓, Undo, ✓ and ✕, each checked in
the database. The steps below are still for a person to work through.

- [ ] The Inbox opens with every card and box where it was, and no lines.
- [ ] Zoom out until only box names show. They are easy to read and none is cut off.
- [ ] Click a card in a box, for example the Arjun note in **Design Team**. A panel opens and a line runs to each thing it is
      tied to. The tie to **Fundraising Guide** is marked as waiting and says "Both about Arjun".
- [ ] Click the "?" beside the lock at the bottom. The explanation matches what the lines look like.
- [ ] Press ✓ on the waiting tie. The mark goes. Press Undo: it waits again. Press ✓ once more.
- [ ] Press ✕ on another waiting tie (Sana, in **Kabir**). It goes. Undo brings it back. Press ✕ once more.
- [ ] Open Insights. The two you answered are not there; the others are, under Connections. Answer one there, go back to
      the Inbox: it shows the same answer.
- [ ] Quit and open the app again. Your answers are still there, and the tie you removed has not come back.
- [ ] Right-click the empty canvas → **Remove all AI ties**. It asks first. After Remove no card has an AI tie. Undo brings all of
      them back, approved ones still approved.
- [ ] Right-click → **Show ties** off: clicking a card shows no lines. Turn it on again.
- [ ] Drag a card, drag a box, pan with two fingers, pinch, double-click a box: all as before.
- [ ] Light and dark theme: the lines and words are easy to see in both.

**B. A copy of a real Vault through migration 0036.** The original is only copied, never opened.

- [ ] Quit Tesseract and the test app. In Finder, copy your Vault's folder and name the copy `TesseractCopy`.
- [ ] Open `~/Library/Application Support/com.v3sper.tesseract.test/config.json` in TextEdit. Change only `vaultPath`, to the
      full path of `TesseractCopy`. `serverEnabled` must say `false`, so that no phone reaches the copy. Save.
- [ ] Start `apps/desktop/src-tauri/target/debug/desktop` from Terminal. In Settings, check that the Vault's folder is
      `TesseractCopy` **before you do anything else**. If it isn't, quit.
- [ ] The app opens without an error, with the same number of notes, boxes and folders as before.
- [ ] Click a few cards that already had Relationships, some made by hand and some approved. Each shows them with a solid line,
      and its type as the word. Those made by hand have no ✕ in the panel.
- [ ] Quit. In Terminal, `sqlite3 <path to TesseractCopy>/tesseract.db "pragma user_version; pragma integrity_check"` says
      `36` and `ok`.
- [ ] Move `TesseractCopy` to the Trash. `Open My-Tester-v3.command` puts the test app back on its own Vault.

## v0.45 — Sync sorts by several clues (2026-12-27)

Use the test app. **Not checked: real notes, Windows, more than 161 notes, and Sync without the generative model.**

Seen once on a Mac by Claude, 2026-12-27: Sync pressed three times on 112 invented notes in `My-Tester-v3`.

Double-click `Open My-Tester-v3.command` in the `My-Tester-v3` folder.

- [ ] Zoom out. Each box name says what most of its notes are about, no name is cut off and no box covers another.
- [ ] Open three boxes and read the cards. Most of them belong together; a few in the wrong box is expected.
- [ ] Write three short notes about something new, for example a pet. Press Sync. They get a box of their own.
- [ ] Write a note that fits a box that is there, for example about a trip. Press Sync. It goes there; the other cards stay.
- [ ] Drag a card into another box and press Sync. It stays where you put it.
- [ ] Pin a loose card and press Sync. It stays loose, where it is.
- [ ] Lock a box (right-click), add notes that fit the box beside it, and press Sync. The locked box doesn't move.
- [ ] Press Sync again with nothing new. Nothing moves.

## v0.46 — Sync checks its groups, and a project has parts (2026-12-27)

Use the test app. **Not checked: Windows, the phone's Folder view, and Sync without the generative model.**

Seen once on a Mac by Claude, 2026-12-27, in the real app with the real models: a copy of 16 real notes (Tesseract split into
Development and Marketing, 3 notes each; 3 loose; nothing in a wrong box) and the 112 invented notes of `My-Tester-v3` (89 in 16
boxes, no box over another, no invented project). The second Sync changed nothing in either.

- [ ] Press Sync. A project you write about in six notes or more has one box, with a box inside it for each part.
- [ ] Write a note that only names the project ("Tesseract: call the printer"). Press Sync. It goes in the project's box.
- [ ] Write a note about nothing else you have. Press Sync. It stays loose.
- [ ] Drag the project's box. Its parts and all their cards come along.
- [ ] Drag a part out of its box. It goes back to its place.
- [ ] Drag a card from one part onto the other, and press Sync. It stays where you put it.
- [ ] Rename the project's box. In Folders its parts have the new name in front too.
- [ ] Folders: the project shows the notes of all its parts; each part shows its own.
- [ ] Zoom out and in. The project's name shows first, then the parts' names, then the cards.
- [ ] Delete the project's box in Folders and press Sync. The box does not come back.
- [ ] Put every note of a box Sync made in the Trash and press Sync. It works, and the box is gone.
- [ ] On a Mac, write ten notes and leave the app open. It gets warm at most, not hot.

## v0.47 — The organiser sorts when something happens (2026-12-27)

Use the test app. **Not checked: Windows, the phone, and the look of a line made by a move (no note moved between boxes in the runs).**

Seen once on a Mac by Claude, 2026-12-27, in the real app with the real models, on a copy of 16 real notes and on 112 invented ones:
the boxes, the parts, that a second Sync changes nothing, and that a box taken apart is put right without a click.

- [ ] Press Sync. Boxes and the boxes inside them have names that fit your notes; none is from a list.
- [ ] Press Sync again with nothing new. Nothing moves, and it takes a second or two.
- [ ] Write a note about nothing else you have. Press Sync. It stays loose.
- [ ] Settings → General → Organising → switch on "Keep the Inbox sorted by itself". Write a note that fits a box and wait three
      minutes. It goes in by itself, and a message says so.
- [ ] Drag a card into another box and wait. It stays, and notes like it may follow.
- [ ] Drag a card out of its box, then pin it. It stays out.
- [ ] Switch it off, change something and wait three minutes. Nothing moves until you press Sync.
- [ ] Zoom out in the Inbox. A line the organiser found says why in its reason. Say yes to one and no to another; the second never
      comes back.
- [ ] Open the app on a Vault from v0.46. The parts called Development or Marketing get new names at the next Sync.
- [ ] On a Mac, write ten notes and leave the app open. It gets warm at most, not hot.

## v0.48 — One click for the notes the organiser isn't sure about (2026-12-28)

Use the test app, on a Vault with four boxes or more. **Not checked: Windows, the phone.**

- [ ] Press Sync. Fewer notes are filed than before, and those are right. The corner says how many are left: "8 to file".
- [ ] Click a loose card. It asks "Where does it go?" and shows one to five boxes. The right one is mostly among them.
- [ ] Click one. The card goes in, a message says so, and Undo puts it back where it was.
- [ ] Click "to file". It goes from note to note after each answer; press 1, 2 or 3 instead of clicking.
- [ ] File three notes about one new matter into a new box ("New box…"). The next note about it is offered that box first.
- [ ] A box with boxes inside shows them under its name. One click on one files the note there.
- [ ] "Leave loose" on a note. It isn't asked about again, and Sync doesn't file it. Change its words: it is asked about again.
- [ ] "Another box…" lists every other box.
- [ ] In a Vault with three boxes or fewer nothing is asked.
- [ ] Turn "Show ties" off. A loose card still asks.
- [ ] Settings → General → Organising on: file two notes and wait two minutes. Nothing you filed moves.
- [ ] In a small window (800x500) nothing in the corners overlaps.

## v0.48.1 — Fixes from the branch review (2026-12-28)

- [ ] In the Inbox, drop a card on one it is tied to, and click the upper one. Its panel opens with the row, without a line.
- [ ] Zoom out one step. Click a box that holds a note tied to a note beside that box, in the same outer box. The Inbox stays.

## v0.49 — One card for a whole group of notes (2026-12-28)

Use the test app. For the first part make a new Vault with 30 notes or more about five or six things, and no box.
**Not checked: Windows, the phone.**

- [ ] Press Sync. Several boxes appear, and there is a card for each of them.
- [ ] A card shows the note it is least sure of first. Put a note that doesn't belong into your notes and look whether it comes first.
- [ ] Untick one note and say yes. The others are in the box, the unticked one lies loose outside it. Press Sync twice: it stays out.
- [ ] Change the words of that note, wait a minute and press Sync. It may go into the box again.
- [ ] Say yes with another name. The box has that name, also after the next Sync.
- [ ] Say yes and choose another box. The notes are in that one, and the box the card was about is gone.
- [ ] Say no. The box is gone and its notes are loose. Press Sync twice: neither the box nor the card comes back.
- [ ] Undo each of these. The boxes, their names, sizes and places, and every card on the canvas are as they were.
- [ ] Say yes, drag one of the notes into another box, then undo. The dragged note stays where you put it; the rest go back.
- [ ] Write four notes about one new matter. They get a card without a box; yes makes one below everything else.
- [ ] Write four notes about something you have a box for, before pressing Sync. The card names that box.
- [ ] A note you filed or pinned, one you left loose and one in the Trash are on no card.
- [ ] A note on a card doesn't also ask "Where does it go?".
- [ ] File a note into a box that has a card, or pin one there. Its card is gone.
- [ ] Open a Vault from before v0.49. Nothing asks about the boxes that are there.
- [ ] Settings → General → Organising on: say no to a card and wait two minutes. Nothing you filed moves.
