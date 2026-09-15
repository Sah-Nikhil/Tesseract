# Fix: drag-and-drop onto the Inbox never fires

> One-off bugfix plan (2026-07-08), companion to `docs/records/KNOWN_ISSUES.md` (v0.3 drag-drop row). Not a version plan — kept here because it's standalone and agent-executable like the rest of `docs/plans/`.

## Context

Native file drag-drop onto the Inbox board has "not worked" through three code-level fix attempts (HTML5 handlers, `getCurrentWebview().onDragDropEvent`, `getCurrentWebviewWindow().onDragDropEvent`). Investigation:

- **Tauri source evidence:** drag events are emitted to `EventTarget::AnyLabel{label}` (`crates/tauri/src/manager/window.rs`), and the emit filter (`crates/tauri/src/manager/mod.rs`) matches listeners of kind `Window` / `Webview` / `WebviewWindow` / `AnyLabel` with that label. So both prior listener variants were valid — the "target-kind mismatch" theory behind the last fix is **disproven**.
- **User diagnostics:** dragging a PNG over the window shows the **🚫 blocked cursor**, and the dev server is launched with `bun run tauri dev` from an **Administrator terminal**.

**Root cause: Windows UIPI.** Explorer (non-elevated) cannot OLE-drag-drop into an elevated process. The OS blocks the drag before Tauri/WebView2 ever sees it. No code change can fix this; the current listener code is likely already correct but has never been exercised.

## Fix

### 1. Environment (the actual fix — user action, documented)
Run the dev server from a **normal (non-elevated) terminal**. Nothing in this project needs admin (bun, cargo, vite, tauri dev all run fine unelevated).

### 2. Code hardening (small, `apps/desktop/src/screens/Board.tsx` only)
The bug hunt exposed two silent-failure holes to close so the *next* issue is diagnosable in one round trip:
- Add `.catch` + `console.error` on the `onDragDropEvent(...)` **registration** promise, and a one-time `console.warn("[tesseract] drag-drop listener registered")` on success.
- Add `.catch` on the `api.importFilesToVault(...)` call inside the drop handler → surface as a board toast (`showToast("Import failed: …")`) instead of vanishing.
- Keep the existing per-event breadcrumb (`[tesseract] drag-drop event: …`) until the flow is confirmed end-to-end; it's cheap and invaluable.
- Keep `getCurrentWebviewWindow()` (valid per the matcher — no churn back).

### 3. Docs
- **`docs/records/KNOWN_ISSUES.md`** (v0.3 drag-drop row + cross-version map): rewrite the resolution — real root cause is admin-elevation UIPI blocking; note the target-kind theory was disproven with source evidence; status ✅ pending user re-test from a non-admin terminal.
- **`docs/records/user_test.md`** troubleshooting table: add row — "Dragging files shows 🚫 and nothing happens → you're running the app elevated; Windows blocks drag-drop from normal Explorer into admin apps. Run `bun run dev` from a regular terminal."

## Files
- `apps/desktop/src/screens/Board.tsx` — hardening (§2)
- `docs/records/KNOWN_ISSUES.md`, `docs/records/user_test.md` — docs (§3)

No Rust/config changes. `dragDropEnabled: true` stays.

## Verification
1. `bun run typecheck` (root) exits 0.
2. Close the admin terminal; from a **normal** terminal run `bun run dev`.
3. Devtools console shows `drag-drop listener registered` on load.
4. Drag a PNG from Downloads over the window → cursor shows **copy** (not 🚫) → console prints `enter`/`over`/`drop` breadcrumbs → image card appears at the drop point; file copied into `TesseractVault\attachments\`; `objects` row created.
5. If step 4's cursor is still 🚫 in a non-admin run, reopen investigation (next suspect: wry 0.55.1 emission bug — but elevation fully explains the current evidence).
