# Open issues — what is actually still open

`docs/records/KNOWN_ISSUES.md` is ~1,520 lines and most of it is resolved history. This page keeps only
the rows still marked 🔴 open / 🟡 partial, grouped by how much they should worry you.
Full detail and the fixed history stay in the source file.

## Would actually bite a user

| | |
|---|---|
| **Objects filed before v0.20.2 stay stale on the phone** | Bounded and known. The watermark fix works forward; rows filed before it never re-enter the pull window. |
| **The update prompt is invisible when the app starts hidden** (v0.19.7) | Start-minimised plus an available update means the prompt is drawn behind nothing. Flagged at the time as "the one that will actually bite". |
| **Renaming a Collection does not rename or re-stamp its Collection Tag** (v0.20.6) | By design — a Collection Tag is a plain Tag — but it reads as a bug the first time. |
| **The tail of a memo can be un-resumable** if the stored duration undercounts (v0.18). |
| **Right-click has no spellcheck suggestions, and cannot** (v0.20) | Killing the WebView's native menu killed its suggestions with it. No cheap fix; don't re-litigate without reading the section. |
| **Pause has no time limit, and neither does recording** (v0.19.2) | A recording left paused stays open indefinitely. |
| **`--minimized` launch has never been observed** (v0.19.7) | Marked "the most likely thing to be wrong" at the time, and still unobserved. |

## Latent — invisible until someone changes the code near it

| | |
|---|---|
| **The watermark expression is spelled in two places** | `MAX(modified_at, synced_at)` must match `commands::objects::SYNC_WATERMARK` exactly or the pull silently becomes a full table scan. |
| **`attach_thumbnails` is opt-in per read path** | A fourth screen rendering `ContentRow` that forgets it gets glyphs and no error. |
| **The spawn spiral is written twice, in two languages** | `lib/spawn.ts` and `commands/canvas.rs` share constants by comment only. |
| **`titleFor` exists three times** (v0.18) | Drift risk, no guard. |
| **A card's nominal height is a Rust constant that cannot see the CSS** (v0.24.7) | `nominal_card_h` is the only height box layout ever gets, and nothing in the build ties it to `object-card.css` / `BookmarkCard.tsx` / `CanvasCardBody.tsx`. Each arm cites the file that draws it — the citation *is* the contract. Change a card's markup and you must change the constant. |
| **`sync_summary_line` duplicates `Board.tsx`'s toast wording, in Rust** | The test pins the Rust string against itself and cannot catch the drift. |
| **The `collection_tag` `dedupe_key` digest must never change** (v0.20.6). |
| **`--accent-subtle` == `--secondary` in dark** (v0.24.1) | Mobile routed around the collision. Any future surface needing "tinted vs neutral" in dark hits the same wall; fixing it is an ADR-0017 change touching both apps. |

**Removed 2026-09-15: "the API token is compared with `==`" (v0.18).** v0.21 deleted the
code it describes — there is no single API token, and `auth_middleware` now goes through
`pairing::device_for_token`, a `token_hash` lookup filtered by `revoked_at IS NULL`. It had
stayed 🔴 Open in the source for three phases after the fact.

## Security, still open after v0.24.11

The pass fixed three findings and 13 of 17 CVEs. These are what it left, and each is
recorded in `docs/records/KNOWN_ISSUES.md` § v0.24.11 with its reasoning:

| | |
|---|---|
| **A device token never expires** | `devices` has no expiry column, so a captured token is live until revoked by hand. Bounding it needs a migration plus renewal on the phone. |
| **DNS is resolved twice, so rebinding is not closed** (ADR-0039) | The address guard resolves the host and `reqwest` resolves it again at connect time. A record answering differently between the two defeats the check. |
| **brace-expansion and image-size CVEs are unfixed** | brace-expansion is pinned on purpose — v1 is a bare `module.exports`, so the bump is not the safe one it looks like. `image-size@1.2.1` has no published fix; it arrives through metro/expo and is build-time only. |
| **The §4 hardening watchlist is untouched** | `tauri.conf.json` still ships `"csp": null` while exposing ~100 IPC commands, `opener` permissions are unscoped, and path-taking commands have no vault-root containment. Next phase, not this one. |
| **The LAN fallback is still cleartext when on** | v0.24.11 made it default *off*; encrypting it is v0.22 (ADR-0033 reserved). |

## Accepted limits that read as bugs

| | |
|---|---|
| **Desktop "Sync now" works only while the phone's app is open** (v0.27) | Android suspends the JS thread, so the parked long-poll dies when the app backgrounds. Refusing to hide this is the whole of that phase's D6 — the pill says *unknown*, never *failing*. |
| **A locked box's cards may overlap** (v0.24.9) | Nothing arranges them; locking freezes what is there rather than tidying on the way in, and "Tidy up now" runs *through* the lock on purpose. |
| **A failed transcription leaves the automatic queue** (v0.26) | By design — it waits for an explicit retry rather than burning attempts. Three auto-retries with backoff come first. |

## Tuning values that are estimates, not measurements

| | |
|---|---|
| **`VECTOR_MAX_DISTANCE = 0.55`** | Swept on one 36-Object Vault. Re-sweep if the Vault's character changes — and read the titles, not the numbers. |
| **Raw vs mean-centred space for search** | Downgraded, not closed. The separation is real but narrow. First thing to check if remote search feels low-recall. |
| **`ASSIGN_THRESHOLD` / `DBSCAN_EPS`** | Swept optima on one real vault, in mean-centred space. Changing `mean_center` invalidates both. |
| **`TAG_MIN_SIM` stays raw** deliberately — document↔tag-name is two populations, so centring subtracts the wrong vector. |
| **The corpus mean is noisy at small Vault sizes** (v0.19.6). |
| **RRF candidate pool fixed at 100 per system** — a knob, not a bug, but not a relevance mechanism either. |

## Known simplifications, accepted on purpose

Timeline's "infinite scroll" is a Load More button · attachment upload buffers rather than
streams (~200MB cap) · link-preview fetching is sequential and inside the drain · trailing
punctuation stripping in link capture is heuristic · mobile's `keyboardVerticalOffset` is a
hardcoded 58 · the 10s spawn memory can block a slot · the 120ms canvas settle is a timer,
not a signal · no maximum Quick Open shelf size · a card is both a reorder source and a
filing drop target, kept apart only by two MIME types.

## Whole surfaces that are GUI-unverified

These are 🔍 rows, not bugs — they mean nobody has worked the checklist.

- **v0.20.5**'s failure-reporting UI (the phase is entirely GUI) and nothing exercising a
  real model failure end to end.
- **v0.20.7 / v0.20.8** — the gesture-driven image viewer and the routing rewrite. Both
  have shipped and been used since, so they are not inert; the checklist is still unrun.
- **Every mobile phase since v0.24.5** — the splash and its revert (v0.24.5/v0.24.6), the
  Browse grid (v0.24.8), the Timeline date filter (v0.24.10), the regenerated launcher icons
  (v0.24.12) and the foreground-service transcription queue (v0.26). **Corrected 2026-09-15:
  the "needs a build first" half of this row is gone** — `releases/v0.11.0/` holds a
  published APK carrying all six, so every one of them is unrun for want of someone running
  it. That also makes it the riskiest single artifact in the project: six phases, one
  install, and a dead launch would have six candidate causes. One question by eye for the
  splash: does the mark hold still across the hand-off?
- **v0.24.9** — the box menu, box locking, box-carries-its-members, and the one-time launch
  pass. Entirely GUI: nothing here can be settled by the suite. It is also the only chance to
  confirm **v0.24.7** ever worked, since that fix reaches a stored box only once something
  lays it out. Three consequences are known and accepted, not bugs: a locked box's cards may
  overlap (nothing arranges them), locking does not tidy on the way in (it freezes what is
  there), and "Tidy up now" runs *through* the lock on purpose.
- **v0.24.11's security pass** — the one genuine regression risk is whether a real
  redirecting bookmark still gets its title through the new address guard. Nothing in the
  suite can settle that; `docs/records/user_test.md` § v0.24.11 can.
- **v0.27** — the sync pill and the command channel. Every exit criterion is two devices
  talking, so none of it is reachable by the suite.
- **The OTA / updater path** — **no longer blocked**: 0.10.1 and 0.11.0 are both published,
  so an installed 0.10.1 is exactly the two-releases-apart case the test needs.
- **The local-release `bun install` fix** — exercised by the 0.9.5 and 0.10.x local cuts;
  what is *not* settled is any of it running correctly, only that it ran.
