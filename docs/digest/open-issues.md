# Open issues — what is actually still open

`docs/records/KNOWN_ISSUES.md` is ~2,400 lines and most of it is resolved history. This page
keeps only what is still open, grouped by how much it should worry you. Full detail and the
fixed history stay in the source file. **Re-checked against the code 2026-09-24** (v0.30.4);
rows that turned out fixed were corrected in the source and dropped here. Release, phone and
CI lines updated 2026-09-26 (v0.30.10).

**Stage B update, 2026-10-20:** Every `ci.yml` job passed locally on Windows, including
710 cargo, 413 bun, 623 jest and 97 Playwright tests. GitHub Actions still did not start
jobs. Draft PR [#46](https://github.com/Sah-Nikhil/Tesseract/pull/46) waits for v0.32.4's
own relay before merge. Open checks include Mac Keychain, the `v032e` v1-upgrade regression,
an optional second Windows profile restore, and the QR hint on a non-Tailscale VPN. The
installer check moved to v0.32.4's first release candidate. Repeated `api-smoke.ps1` runs
against one Vault can fail at the tag step; see `KNOWN_ISSUES.md`.

## Would actually bite a user

| | |
|---|---|
| **GitHub Actions refuses every job** (since 2026-09-25 12:15 UTC) | Account billing: "recent account payments have failed or your spending limit needs to be increased". CI has checked nothing since PR #30, and 0.14.1's tag published nothing, so installed copies stop updating at 0.14.0. Fix in GitHub → Settings → Billing, then `gh run rerun 36209769859`. |
| **Six mobile views still glow with `elevation`** (v0.30.10) | The same mechanism that drew a square behind the Send button: the search field, Timeline, pairing (two), `segmented.tsx`, `surface.tsx`, `tab-plate.tsx`. Look at each on the phone before converting it to `glow()`. |
| **Tauri's installer kills any running `desktop.exe`, by name** (v0.30.2) | **Needs a decision.** Silent and passive installs, including the in-app updater's, close any process of that name without asking. It closed the real Tesseract during a test install. Fix: a unique `mainBinaryName`, which moves the exe path and leaves the old one behind until an uninstall. |
| **Objects filed before v0.20.2 stay stale on the phone** | Bounded and known. Repair: run Sync once on the desktop. |
| **The update prompt is invisible when the app starts hidden** (v0.19.7) | Still true: the prompt is a toast, shown in whatever window exists. |
| **Renaming a Collection does not rename or re-stamp its Collection Tag** (v0.20.6) | By design, but it reads as a bug the first time. |
| **The tail of a memo can be un-resumable** if the stored duration undercounts (v0.18). |
| **Right-click has no spellcheck suggestions, and cannot** (v0.20) | No web API exposes Chromium's suggestion list. Don't re-litigate without reading the section. |
| **Pause has no time limit, and neither does recording** (v0.19.2) | `MEMO_TARGET_MS` is still declared and enforced by nothing. |
| **A login that starts Tesseract hidden has never been observed** (v0.19.7) | v0.30.2 verified the `--minimized` *registration*; the launch itself needs a logout nobody has done. |
| **A stale "Sync failed" survives a re-pair** (v0.30.3, mobile) | Minor; clears on the next sync. |
| **With notifications denied, the recording service outlives the recording** (v0.30.3, mobile) | Minor; nothing in the shade, but the app stays in Android's active-apps list. |

## Latent — invisible until someone changes the code near it

| | |
|---|---|
| **`titleFor` exists seven times** (v0.18, grew since) | It bit in v0.30.4: five copies showed a markdown note's raw `## `. Fixed in each copy; the duplication stands. |
| **The watermark expression is spelled in two places** | `MAX(modified_at, synced_at)` must match `SYNC_WATERMARK` exactly or the pull silently becomes a full table scan. |
| **`attach_thumbnails` is opt-in per read path** | A fourth screen rendering `ContentRow` that forgets it gets glyphs and no error. |
| **The spawn spiral is written twice, in two languages** | `lib/spawn.ts` and `commands/canvas.rs` share constants by comment only. |
| **A card's nominal height is a Rust constant that cannot see the CSS** (v0.24.7) | Change a card's markup and you must change `nominal_card_h`. |
| **`sync_summary_line` duplicates `Board.tsx`'s toast wording, in Rust** | The test pins the Rust string against itself. |
| **The `collection_tag` `dedupe_key` digest must never change** (v0.20.6). |
| **`--accent-subtle` == `--secondary` in dark** (v0.24.1) | Any surface needing "tinted vs neutral" in dark hits the same wall. |
| **The phone decodes long audio without `-mc 0`** (v0.28) | The desktop passes it and the phone does not, so a long memo transcribes differently depending on which machine reaches it. The weights are pinned equal; the decode flags are not. |

## Security, still open

v0.24.11 fixed three findings and 13 of 17 CVEs. `docs/ops/security_findings.md` §4 was
re-checked against the code on 2026-09-24 and every item still stands.

| | |
|---|---|
| **A device token never expires** | No expiry column; a captured token is live until revoked by hand. |
| **DNS is resolved twice, so rebinding is not closed** (ADR-0039) | The guard resolves, then `reqwest` resolves again. |
| **brace-expansion and image-size CVEs are unfixed** | One pinned on purpose, one with no upstream fix; both build-time. |
| **The §4 hardening watchlist** | `"csp": null` over 101 IPC commands, unscoped `opener`, no vault-root containment, no sha256 pins on model downloads, no `nosniff`, `allowBackup="true"`. |
| **The LAN fallback is still cleartext when on** | Default off since v0.24.11; encrypting it is v0.22 (ADR-0033 reserved). |
| **A 401 names the Vault** (v0.30.2) | `x-tesseract-vault-id` lets a phone tell "revoked" from "a different Vault", and tells any caller which Vault is listening. Accepted as interim. |

## Accepted limits that read as bugs

| | |
|---|---|
| **Desktop "Sync now" works only while the phone's app is open** (v0.27) | Android suspends the JS thread. The pill says *unknown*, never *failing*. |
| **A locked box's cards may overlap** (v0.24.9) | Locking freezes what is there; "Tidy up now" runs through the lock on purpose. |
| **A failed transcription leaves the automatic queue** (v0.26) | By design: it waits for an explicit retry. |
| **The desktop picks memos to transcribe by age** (v0.28) | Six hours untranscribed, because it cannot see the phone's queue. v0.29's explicit hand-off replaces it; unbuilt. |

## Tuning values that are estimates, not measurements

| | |
|---|---|
| **`VECTOR_MAX_DISTANCE = 0.55`** | Swept on one 36-Object Vault. Read the titles, not the numbers. |
| **Raw vs mean-centred space for search** | Downgraded, not closed. First thing to check if remote search feels low-recall. |
| **`ASSIGN_THRESHOLD = 0.35` / `DBSCAN_EPS = 0.70`** | Swept optima on one real Vault in mean-centred space (v0.19.6). Changing `mean_center` invalidates both. |
| **`TAG_MIN_SIM` stays raw** deliberately — document↔tag-name is two populations. |
| **The corpus mean is noisy at small Vault sizes** (v0.19.6). |
| **RRF candidate pool fixed at 100 per system** — a knob, not a relevance mechanism. |

## Known simplifications, accepted on purpose

Timeline's "infinite scroll" is a Load More button · attachment upload buffers rather than
streams (~200MB cap) · link-preview fetching is sequential and inside the drain · trailing
punctuation stripping in link capture is heuristic · mobile's `keyboardVerticalOffset` is a
hardcoded 58 · the 10s spawn memory can block a slot · the 120ms canvas settle is a timer,
not a signal · no maximum Quick Open shelf size · a card is both a reorder source and a
filing drop target, kept apart only by two MIME types · a box cannot be resized by hand ·
no Sync progress events, only a final summary · an orphaned `llama-server` survives until
the next launch's sweep.

## Whole surfaces never worked through

These are 🔍 rows, not bugs — they mean nobody has worked the checklist.

- **Every mobile phase from v0.24.5 to v0.26.** Running on the phone since 0.12.3
  (2026-09-24), so a dead launch is no longer the risk; the checklists are unworked, and screen-off transcription
  has not been watched.
- **v0.30.1, v0.30.4, v0.30.6 and v0.30.10 on the phone** — the only evidence is a
  2026-09-25 screenshot of v0.30.4's composer (it caught the Send-button square v0.30.10
  fixes). v0.30.10 is in no published APK.
- **v0.30.7–v0.30.9 in the installed app** — the readable canvas zoom, the in-app confirm and
  the app-drawn tooltips were checked in the browser mock only.
- **v0.24.9** (box menu, locking, the one-time launch pass — the only thing that delivers
  v0.24.7), **v0.24.11** (a redirecting bookmark through the address guard), **v0.27**
  (two devices talking).
- **v0.30's behaviour** — retry actually retrying (which also settles v0.28.2), the badge
  going amber and back, the deep links.
- **v0.28.1–v0.28.3 in the app** — both servers starting from their own directories, the
  engine download finishing.
- **v0.20.5's failure reporting against a real model failure** — the badge has rendered in
  the browser mock; nothing has exercised it end to end.
- **The OTA / updater path between two releases** — possible since 0.12.0; published
  releases now run to 0.14.0.
