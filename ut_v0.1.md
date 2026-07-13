# Tesseract — User Test & Setup Guide

Everything you need to install, run, and verify the app. Current state: **v0.3 — Canvas + Inbox** (an Excalidraw canvas that is the home screen; capture Objects onto it, arrange them into labeled boxes that pin — on top of the v0.2 note editor).

---

## 1. Prerequisites (one-time)

You need these installed on the machine:

| Tool | Check it's there | If missing |
|------|------------------|------------|
| **Bun** ≥ 1.3 | `bun --version` | https://bun.sh |
| **Rust** (stable, MSVC) | `cargo --version` | https://rustup.rs |
| **WebView2** | ships with Windows 11 | https://developer.microsoft.com/microsoft-edge/webview2 |
| **MSVC build tools** | needed by Rust on Windows | "Desktop development with C++" in Visual Studio Build Tools |

### If `cargo` is "not recognized"
Rust is installed but not on this shell's PATH. Either:
- Open a **new** terminal (installer adds it permanently), or
- Prepend it for the session (PowerShell):
  ```powershell
  $env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
  ```

---

## 2. Install dependencies

From the repo root (`C:\Programming\SELF\01MonoRepos\tesseract`):

```powershell
bun install
```

Installs the JS/TS workspace deps and links `@tesseract/shared` into both apps. Rust crates are fetched automatically on first build (next step).

---

## 3. Run the app

From the repo root:

```powershell
bun run dev
```

(Equivalent: `cd apps/desktop && bun run tauri dev`.)

- **First launch compiles the Rust core** — expect 1–2 minutes, then a window titled **Tesseract** opens. Later launches are fast.
- Leave this terminal running; it hot-reloads the UI on change and prints Rust errors.

---

## 4. Verify it works (acceptance checklist)

### 4a. First-run (once)
1. **Vault picker.** Window shows "Welcome to Tesseract". Click **Use default** (or **Choose Vault folder…**).
2. **Vault created.** Default is `C:\Users\<you>\TesseractVault\` — must contain `tesseract.db` and `attachments\`.

### 4b. Note editor (the "instead of Apple Notes" bar)
The main screen is now a two-pane notes app: sidebar (search + New) on the left, editor on the right.

3. **Title auto-derives.** Click **+ New** (or `Ctrl+N`), type a first line → after ~1s the sidebar row title updates to that line. (No separate title field — the first line *is* the title, like Apple Notes.)
4. **Formatting.** Toolbar: **B** bold, *i* italic, **U** underline, **S** strike, **H1/H2/H3**, • bullet list, 1. numbered list, ☑ checklist, ❝ blockquote, `</>` code block. Each applies and survives relaunch.
5. **Checklist.** Create 3 items, nest one (Tab), tick one → relaunch → states intact.
6. **Table.** Click **⊞** (inserts 3×3). With the cursor in the table, use **+Row / +Col / −Row / −Col** → persists.
7. **Paste image.** Copy a screenshot, paste into a note → renders inline instantly. Check: a file appeared in `TesseractVault\attachments\`, and (DB) an `attachments` row exists but **no new `objects` row** (ADR-0001). You can also drag-drop an image file in.
8. **Image persists.** Relaunch → the pasted image still renders.
9. **Pin to top.** Hover a row → **Pin** → it jumps to the **Pinned** section and stays after relaunch. (DB check: that row's `list_pinned = 1` but `pinned` is **still 0** — pinning a note never touches Sync classification.)
10. **Typing test.** Type continuously ~30s while autosave fires — no cursor jumps, no lost characters, no jank.
11. **Undo/redo.** `Ctrl+Z` / `Ctrl+Y` across formatting and image insertion.
12. **Search.** Create 30+ notes → the sidebar search box filters by title/snippet; scrolling stays smooth.
13. **Delete.** Hover → **Delete** → confirm → gone from list and DB; relaunch → still gone; app doesn't error even if the note had an image (the image file is left on disk — intentional, cleaned up in a later version).

Autosave: there is **no save button**. Saves fire 600ms after you stop typing, and are flushed when you switch notes, the window loses focus, or you quit. Killing the app *within* that 600ms window can lose the last few keystrokes; anything older is safe.

### 4c. Canvas + Inbox (v0.3)
The app now opens on the **Canvas (Inbox)** — an Excalidraw surface. A left rail switches between **🗂️ Inbox** and **📝 Notes**. Canvas actions live in a small toolbar at the **top-right** (Excalidraw's own tools are top-left/top-center).

14. **Backfill.** On first v0.3 launch, your existing v0.2 notes appear as cards in a grid. (Positions persist thereafter.)
15. **New note.** Top-right **＋ Note** → a card appears at center. Select it → **Open** (or it opens automatically) → edits it in the Notes screen → return to Inbox → card text reflects the edit.
16. **Paste image onto canvas.** Copy a screenshot, paste (Ctrl+V) with the canvas focused → an image card appears. DB: a new `objects` row (`type='image'`, `source='inbox'`) **and** an `attachments` row. Contrast with pasting *inside a note* (v0.2) → no `objects` row. Select the image card → **Preview** shows it full-size.
17. **Add PDF / bookmark.** **＋ PDF** (file picker) → PDF card; select → **Preview** opens it in your OS viewer. **＋ Bookmark** (prompt for URL), or paste a bare URL onto the canvas → bookmark card; **Preview** opens the URL.
18. **Boxes + pinning.** **▢ Box** → name it (e.g. "Reading") → a dashed box appears. Drag a card so its center is inside → toast "Moved · pinned". DB check: that object's `primary_collection_id` is set and **`pinned = 1`**. Drag it back out to empty space → `primary_collection_id = NULL`, `pinned` **still 1**.
19. **Box move ≠ re-file.** Move/resize the box over a card that was never dragged in → that card's membership is **unchanged** (boxes are visuals, not queries).
20. **Scribbles persist.** Draw freehand with Excalidraw's pencil → relaunch → scribbles, cards, and box positions all reproduce exactly.
21. **Group as Drawing.** Select one or more freehand strokes → **✏️ Group as Drawing** (appears in the toolbar) → a `canvas_drawing` Object card replaces them.
22. **Delete.** Select a card → **Delete** (or press Delete key) → confirm → Object gone from DB. Deleting a bare scribble asks nothing.

### Known deviations in this v0.3 build (please read before testing)
I built this without being able to drive the GUI here, and made three deliberate, flagged departures from the plan's settled decisions — tell me if you want any of them changed:
- **Image cards are rectangle+label, not inline thumbnails** (plan D5 wanted the image drawn on the canvas). Preview is a click-to-open lightbox. Reason: Excalidraw's image file-store is the plan's own flagged risk; rectangle cards are reliable. Inline thumbnails are an easy follow-up.
- **Open/Preview/Delete are toolbar buttons on the selected card**, not double-click (Excalidraw doesn't expose element double-click cleanly). Double-clicking a card enters Excalidraw's label text-edit — harmless (discarded on reload), but ignore it.
- **Capture is paste + explicit ＋ buttons, not drag-drop onto the canvas** (Excalidraw swallows file drops into its own store). Same ADR-0001 boundary, demonstrated via paste.

Also: Excalidraw fetches its fonts from a CDN at runtime, so first render wants a network connection (offline font-vendoring is a later task).

---

## 5. Inspect the database (optional, deeper check)

Open `TesseractVault\tesseract.db` in any SQLite tool (e.g. [DB Browser for SQLite](https://sqlitebrowser.org/), or `sqlite3` CLI):

```sql
PRAGMA user_version;                 -- expect 1
SELECT vec_version();                -- expect a version string (sqlite-vec loaded)
SELECT name FROM sqlite_master WHERE type IN ('table');  -- the schema tables
SELECT id, type, title, list_pinned, pinned, created_at FROM objects;
SELECT id, object_id, file_path, mime_type FROM attachments;   -- inline note images (v0.2)
SELECT id, kind, name FROM canvases;                           -- the Inbox (v0.3)
SELECT id, name, created_by, canvas_box_x, canvas_box_y FROM collections;  -- boxes (v0.3)
SELECT id, type, primary_collection_id, pinned, canvas_x, canvas_y FROM objects;
```

> Note: sqlite-vec is a loadable extension. The `sqlite3` CLI won't have `vec_version()` unless it loads the extension — that check only matters inside the app, which loads it automatically. `PRAGMA user_version` and the `objects` table you can inspect anywhere.

---

## 6. Static checks (no GUI)

Run these anytime to confirm nothing's broken without launching the window:

```powershell
# TypeScript typecheck (shared + desktop)
bun run typecheck

# Rust: builds bundled SQLite, runs the migration + sqlite-vec load test
cd apps/desktop/src-tauri
cargo test
```

Expected: typecheck exits 0; `cargo test` shows `migration_runs_and_vec_loads ... ok`.

---

## 7. Reset / start fresh

To wipe and re-trigger the first-run flow:

1. Delete the vault folder: `C:\Users\<you>\TesseractVault\`
2. Delete the saved config: `%APPDATA%\com.v3sper.tesseract\config.json`
   (full path: `C:\Users\<you>\AppData\Roaming\com.v3sper.tesseract\`)
3. `bun run dev` again → vault picker returns.

---

## 8. Troubleshooting

| Symptom | Cause / fix |
|--------|-------------|
| `bun: command not found: tsc` when running scripts from root | Expected — the root `typecheck` script delegates to the desktop package via `bun run --filter`. Use `bun run typecheck`, not raw `tsc` at root. |
| `cargo` not recognized | See §1 — add `%USERPROFILE%\.cargo\bin` to PATH or open a new terminal. |
| First `bun run dev` seems stuck | It's compiling Rust (bundled SQLite is large). Give it a couple minutes on the first build only. |
| Window opens but stuck on "Loading…" | The Rust core failed to start; check the `bun run dev` terminal for a Rust panic/error. |
| Linker / MSVC errors on `cargo` build | Install "Desktop development with C++" (MSVC build tools). |
| Vault picker keeps reappearing | The chosen folder isn't writable, or config didn't save — check the terminal for a filesystem error, try a different folder. |

---

## What's NOT in v0.3 (don't test for these)

Sync / clustering / automatic boxes (v0.4 — the **Sync** button and auto-organization don't exist yet; all arranging is manual), un-pin affordance (v0.4 — pinning is set now, the release valve ships with Sync), connector arrows → Relationships (v0.6 — you can draw arrows but they're inert), OCR/captioning (v0.5), wikilinks (v0.6), real full-text search (v0.9), Trash (v0.8.5 — canvas delete is a hard delete), bookmark previews/scraping (later — cards show the bare URL), embedded video/PDF viewers (open externally), mobile, and any HTTP API. Deleting still leaves attachment files on disk (cleanup deferred to v0.8.5). The schema already contains later-phase tables (unused), so no future migration has to add them.
