# CLAUDE.md

Guidance for Claude Code in this repository.

Always use the /homonid skill in every chat of this repository (for all responses).

## What this is

Tesseract is a personal knowledge system: notes, an infinite canvas, a filing system and a
knowledge graph in one app. One user per Vault, no collaboration. The desktop app (Tauri +
React + Rust) is also the server; the Android app (Expo) pairs with it and is mainly for
capture.

`CONTEXT.md`, `docs/adr/` and `IMPLEMENTATION_PLAN.md` were written first and are the source
of truth.

## Where things stand

- Build progress lives in `ROADMAP.md`, one section per version, newest last. Read the last
  two or three sections at the start of a session. Don't copy that history into this file.
- What is unbuilt, half-built or unchecked lives in `WHATS_LEFT.md`.
- As of 2026-10-12: newest phase **v0.31.32** (the phone's last `elevation` glows are `boxShadow`, with a scan test), after **v0.31.31** (memo view: edit a transcript on both apps, search marks, tap a line to play, older memos' timings from Settings; ADR-0054), **v0.31.30** (a Tag in the phone's Browse opens its Objects; every desktop tag-link writer moves `synced_at`, migration 0022 re-pulls tagged Objects once; ADR-0053) and **v0.21.5** (AI calls two at a time, 1.28× on the tag pass, accepted); all merged 2026-10-12 by PRs 34–38; only v0.21.5 was run on the test desktop (2026-10-11), the rest are unchecked on a phone and the test desktop. Before them, **v0.31.29** (from the 2026-10-08 phone run of 0.15.0: the note editor's toolbar themed on every surface, a title that opens at its start, the transcription queue traced to logcat; needs a phone build). Before it, **v0.31.28** (the Mac `.dmg` and its updater files reach the release; CI only). Before it, **v0.31.26** (AI tags: asked once per version of a note, a higher bar and room for a new tag, a word in the note isn't proof; ADR-0052; tag test partly met: real notes 28% → 18% unrelated, `KNOWN_ISSUES.md` § "2026-10-05 tag test"). Before it, **v0.31.25** (Cancel stops a re-tag run, and its toast counts that run; the rail's Folders opens the start page even from inside a Collection; found and checked on the test desktop by the run of v0.31.23, whose 10 boxes all pass). Before it, **v0.31.24** (Back to the open Collection, a stalled upload gives up, a restart refusal says so and the phone resends, a new or pasted card never lands inside a box; from the 2026-10-04 desktop run of v0.31.16–22, where 15 of 21 boxes passed; its own desktop boxes pass on the test desktop, the phone's resend is unchecked). Before that, **v0.31.23** (re-tag what you choose, in the background: one `suggest_tags` job per Object, a range picker with an estimate, Re-tag on Search/Timeline/a card, a filling bar with Cancel; plan `v0.31.23-retag-what-you-choose.md`; checked on the test desktop 2026-10-04, `user_test.md` § v0.31.23). Before that, **v0.31.19–v0.31.22**, merged from PR 33 (review fixes, built in another session, not checked): **v0.31.20** (a memo's transcription mode is fixed when it is captured, `MIGRATION_14`; built, not checked), after **v0.31.22** (the newer transcription-mode change wins, ADR-0050 amended; built, not checked) and **v0.31.21** (the desktop streams an attachment upload to disk, closing the v0.10 §7 revisit; built, not checked). Before those, **v0.31.19** (five fixes from a review of this branch: a stale sync run can't mark an unsent edit as synced, the pull's repair point is written before its cursor, one lock and an atomic write for `config.json`, the phone's route check refreshes the desktop's cleartext-fallback flag, and a multi-file share is capped; built, not yet checked; the two findings left to the user then became v0.31.20 and v0.31.22); and before them, built in this session, **v0.31.18** (AI tags that fit: a picked tag must fit the Object better than its average tag, at most 3 AI tags, a box's hint from the tags people chose, one spelling per tag; plan `v0.31.4-tags-that-fit.md`, changes 5–7 left for later; unchecked on the test desktop), after **v0.31.17** (fixes from the 2026-10-02 run of every open checklist box: desktop titles reach the phone, a cleared link comment stays cleared, the note editor toolbar, list refresh, Back in Browse, comment search, memo length, readable selection, a Settings field flush right; tests only, phone and test desktop checks pending), after **v0.31.16** (a note opened from a Custom Canvas, Folders or Search has a Back; browser mock checked, test desktop pending), after **v0.31.15** (Disconnect warns on both apps while a phone is working; pairing with another Vault asks first what happens to the phone's notes, ADR-0051; checked on a test phone and the test desktop 2026-10-01/02), after **v0.31.14** (a sync run with no progress for 90 s is abandoned, every sync step traced to logcat, one walk of the transports at a time, mDNS's missing permission; checked on a test phone 2026-10-01; the 4-minute offline hang's likely cause, a download blocking every Expo call, was fixed in v0.31.15), after **v0.31.13** (the composer's Attach button: Android's file picker, several files at once, the share path; checked on a test phone 2026-10-01, `mobile_test.md` § v0.31.13), after **v0.31.12** (five fixes from that evening's phone run, among
  them attachments sent from disk and the Rename sheet above the keyboard; checked on a test
  phone except the orphaned-recording recovery), after **v0.31.11** (who transcribes a phone memo is a setting: both,
  phone or desktop, ADR-0050), after **v0.31.10** (a short memo's phone transcript is a draft the
  desktop re-transcribes on the full window, ADR-0049), **v0.31.9** (one shared memo player) and
  **v0.31.8** (offline sync fails fast). All four were checked on a test APK and the test
  desktop on 2026-09-30 (`mobile_test.md` / `user_test.md` § v0.31.8–11); a fresh pairing and a
  re-pair were checked by QR on 2026-10-01. **v0.31.2** (the phone's Whisper encodes a shorter window for memos up to 14 s; whisper.rn
  0.7.4 plus a patch) was checked on a test phone 2026-09-30; its 10 s window can loop, which
  v0.31.10 answers. Before those, **v0.31.1** (fixes from the v0.31 test run; desktop checked live, phone half mostly checked
  on a test APK) and **v0.31** (share to Tesseract; built, run paired on a test phone);
  newest release **0.15.0** (published 2026-10-05 by CI;
  carries every phase through v0.31.26; the Mac `.dmg` was attached by hand). Unbuilt (audited against the code 2026-10-09): v0.17.1,
  v0.22, v0.23, v0.29, v0.31.5, v0.31.6, v0.31.4's changes 5–7, v0.31.27 (options not yet chosen) and
  more; v0.21.5 (AI calls two at a time) is merged, 1.28× accepted 2026-10-12. The full list, each with a **Build?** column
  for the user's yes/no: `WHATS_LEFT.md` § "Left to build".

**Two version numbers — don't mix them up.**

- **Phase number** (v0.30.12, also called the *working-tree version*): a step in the build
  plan. Used by `ROADMAP.md`, `docs/plans/` and `docs/records/`.
- **Release number** (0.14.2): what ships. Lives in `apps/desktop/package.json`,
  `tauri.conf.json`, `Cargo.toml`, `apps/mobile/package.json`, `app.json` and `releases/`, and
  changes only through `bun run bump`.
- They are unrelated: release 0.9.0 contains phase v0.25. **Never `bun run bump` to a phase
  number.** Which release contains which phases: `docs/ops/releases-master.md`.

## Checking that things work is the main risk

- **Tests prove arithmetic, not that a feature works.** Box layout passed a green suite four
  times while still wrong on screen. Always say what you checked and what you didn't.
- A feature counts as checked only when its section in `docs/records/user_test.md` (desktop)
  or `docs/records/mobile_test.md` (phone) has been worked through. Add a section there for
  each version. Daily use doesn't count: it only exercises what you happen to use.
- Current state (details in `WHATS_LEFT.md`, "First: check what's already built"):
  - **2026-09-28 run** (Claude, over ADB and the desktop's debug port): a "Tesseract Test"
    phone app paired to a TesseractTest desktop (a copy of the real Vault). v0.31 was worked
    through on the phone (four bugs found and fixed there), and so were most of the phone's
    v0.26, v0.28, v0.30.1, v0.30.4, v0.30.6 and v0.30.10 lines (a memo did transcribe with the
    app swiped away), and most desktop sections from v0.30.9 back to v0.1 that a script can
    reach. Results: the dated run logs at the end of `user_test.md` and `mobile_test.md`; the
    ~25 bugs found in older phases: `KNOWN_ISSUES.md` § "2026-09-28 test run: older phases".
    v0.31.1 (2026-09-29) fixed most of them; the desktop fixes were re-checked on the test
    desktop (`user_test.md` § v0.31.1), 6 of 7 phone fixes on a test APK (`mobile_test.md`
    § v0.31.1). The tray, native tooltips, the Windows theme and pairing a second device were
    then checked with the real mouse and keyboard (`user_test.md` § "Run log, 2026-09-29").
    A second phone run the same day (85 `mobile_test.md` boxes, 63 passed) found ~10 more;
    two are fixed in code but not yet on a phone (the queue's step deadline, the sync
    sheet's double count), the rest are open in `KNOWN_ISSUES.md`.
    Still unchecked: the installer, login items, a phone scanning a fresh pairing code.
  - v0.30.2 and v0.30.3 were checked on test builds of both apps earlier.
  - v0.30.11 (backup sees a USB SSD) was checked by calling the Rust directly on the user's
    machine and in the browser mock, not in the app.
  - There is no Android emulator in CI, and the phone's database, network and sync code has
    no automated tests. "It works on the phone" is always a person (or an ADB run) saying so.
- **Before touching phone pairing (ADR-0032):** tokens are stored hashed, which protects the
  database file, not the network. The local-Wi-Fi fallback is unencrypted while
  `allowLanFallback` is on (off by default since v0.24.11, `vault.rs:146`, default at `:470`); v0.22 fixes that.
  **Every token lookup must filter `revoked_at IS NULL`**, or revoked phones get back in.

## Documents

The repo root has six project docs — `README.md`, `CLAUDE.md`, `CONTEXT.md`, `ROADMAP.md`,
`IMPLEMENTATION_PLAN.md`, `WHATS_LEFT.md`. Everything else is under `docs/`:

| Folder | Holds | Treat as |
|---|---|---|
| `docs/adr/` | numbered decisions | settled — read, don't re-decide |
| `docs/plans/` | one build plan per version, plus seven standalone plans (one is `after-v0.31-backlog.md`, the open items from the 2026-09-28 → 30 test runs) | the "how" for a phase |
| `docs/records/` | `KNOWN_ISSUES.md`, `user_test.md`, `mobile_test.md`, `Errors_Test.md` | add to them; don't rewrite history |
| `docs/ops/` | build, run, release and test guides; models; security findings; screenshots | how-to |
| `docs/digest/` | short summaries of everything above | not the source; the source wins |
| `docs/research/` | six dated research notes (`JEV_*.md`, `LAYA_RESEARCH.md`, `TAILSCALE_RESEARCH.md`, `WHISPER_WINDOW_RESEARCH.md`) | decide nothing; an ADR wins |

- `CONTEXT.md` defines the domain words (Object, Canvas, Inbox, Collection, Pinning, Filing,
  Sync, Insights, …) and the words to avoid. Use them exactly.
- `IMPLEMENTATION_PLAN.md` holds the SQLite schema, the HTTP API and `config.json`. Add to it;
  never contradict it.
- ADRs: 51 written, numbered 0001–0054 (0053: a tag-link writer moves the pull clock; 0054: a transcript's timings travel with its words). **ADR-0050 carries a dated amendment (2026-10-03)**: the
  conflict rule for the transcription mode is now "the newer change wins", tracked by a stored
  timestamp, because its original reasoning ("the latest thing the user did") was not true of a
  phone change made before a newer desktop one. **0021, 0033 and 0034 are reserved** for unbuilt work
  (v0.17.1 ink overlay, v0.22 encrypted transport, v0.23 mobile draft is a title) — never
  reuse or renumber them. **Next free number: 0055.** One-line summaries of every ADR:
  `docs/digest/decisions.md`.

## Rules for working here

- Don't re-decide what `CONTEXT.md` or an ADR already settles. If the docs have a real gap,
  ask instead of guessing.
- Any schema or API change goes into `IMPLEMENTATION_PLAN.md` in the same session.
- New version plans follow the template in `docs/plans/`. Put the user's decisions into one
  AskUserQuestion, recommended option first.
- Tick `ROADMAP.md` checkboxes when items are done.
- **Never** create worktrees without explicit instructions or permissions.

## Colours, fonts and icons (ADR-0017, ADR-0040)

- **Colours live only in `packages/shared/src/tokens.ts`.** After editing it, run
  `bun run tokens`. That regenerates `apps/desktop/src/styles/tokens.css`,
  `apps/mobile/src/styles/tokens.css` and a marked block in `apps/desktop/index.html`. Never
  edit those by hand; `bun run tokens:check` fails if they are stale.
- **Never hardcode a hex colour.** Desktop: `var(--token)` or a Tailwind class. Mobile: a
  Tailwind class, or `useTokens()` where a raw string is required (Ionicons `color`,
  `shadowColor`, the editor theme), because React Native can't read CSS variables from JS.
- Dark mode: desktop toggles a `.dark` class on `<html>` (`src/lib/theme.ts`; `config.json`'s
  `theme` is the source, and localStorage `tesseract-theme` keeps a copy so the first frame
  doesn't flash). Mobile follows `prefers-color-scheme`, forced with
  `Appearance.setColorScheme` (`src/lib/theme-preference.tsx`).
- Fonts are per app: desktop bundles Geist, mobile bundles Switzer
  (`apps/mobile/assets/fonts/`). Mobile's `global.css` maps `.font-medium`, `.font-semibold`
  and `.font-bold` to different font *files*, because React Native never fakes a weight —
  without that, every heading renders at normal weight.
- **The logo and every icon are generated.** `brand/geometry.ts` holds the shape;
  `bun run brand` writes all 48 icon files (desktop icons, both tray icons,
  `apps/desktop/public/`, the mobile launcher and splash images and their `res/` copies, and
  `packages/shared/src/mark.ts`). Never edit them by hand; `bun run brand:check` fails if they
  are stale. **Never run `tauri icon`** — it replaces the whole `icons/` folder and deletes
  the tray icons.
- The logo gradient (`MARK_GRADIENT`) is for the app icon only. The tray icon is one flat
  colour, Android's monochrome icon keeps only transparency, and the splash images must match
  `tokens.primary` exactly or the screen flashes at startup.
- `board.css`, `editor.css` and `folders.css` use extra colour names (`--warn`, `--success`,
  `--accent-subtle`, `--box-fill`, …). Don't drop one when restyling. (`rail.css` is commented
  out since the Tailwind clean-up and imported by nothing.)

## Per-app notes (loaded when you work in that folder)

- `apps/desktop/CLAUDE.md` — desktop UI rules, tray and startup.
- `apps/desktop/src-tauri/CLAUDE.md` — the Rust core: AI jobs, model servers, search, sync,
  migrations.
- `apps/mobile/CLAUDE.md` — mobile styling traps, the recorder, pairing, background
  transcription, tests.

## Testing

- **Run `bun run test`**, not bare `bun test`, `cargo test` or `jest` — only the full command
  logs failures to `docs/records/Errors_Test.md`. It runs `cargo test --lib` (Rust),
  `bun test` over `apps/desktop/src`, `packages/shared` and `scripts`, and `jest` in
  `apps/mobile`. One suite alone: `bun run test:rust`, `test:ts` or `test:mobile`.
- Point `bun test` at `apps/desktop/src`, not `apps/desktop`: `apps/desktop/tests/` holds
  Playwright tests that fail under `bun test`.
- The list of test folders appears in three places — `test:ts` in `package.json`,
  `scripts/run-tests.ts`, and the `bun test` step in `ci.yml`. Keep them identical, or a
  folder silently drops out of the suite.
- Name each test after the phase it checks: Rust `v0_30_3_...`, TypeScript `'v0_30 ...'`
  (space, not underscore). Then `cargo test --lib v0_30_` runs one phase.
- Size on 2026-10-12: **1566 tests** (611 Rust, 371 bun, 584 jest), all passing. One known
  flaky test: `v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync`. Each ROADMAP section
  records what its phase added.
- **Prove a new test can fail:** break the code it covers and watch it go red. Several tests
  here passed no matter what the code did, until someone tried. When you put the file back
  from a backup, touch it (or edit it): `Copy-Item` keeps the backup's old timestamp, cargo
  then skips the rebuild and the next run still tests the broken copy (2026-09-30).
- **A test that builds its own input can't catch a missing dependency.** Use a real file, like
  the committed `.m4a` fixtures in `ai::audio`.
- **Some rules are checked by tests that scan whole folders** (`scripts/lib/*.test.ts`): no
  `className` on third-party mobile components, no `window.confirm`/`alert`/`prompt` or dialog-plugin
  message box in the desktop app, the Android service manifest matching its plugin, the same Whisper model on
  both apps, the whisper.rn patch registered for the exact pinned version (v0.31.2), and `release.yml` never saving a CI cache (a tag can't read another tag's cache;
  v0.30.5). A rule written only in a CLAUDE.md gets broken; prefer a test like these.
- **Screenshots** (`docs/ops/visual-tests.md`): `bun run test:visual` renders 41 desktop
  screens in a browser with fake data (`apps/desktop/src/mock/`, which fakes
  `window.__TAURI_INTERNALS__`); `bun run screens:mobile` captures 15 screens from the phone
  over ADB. Both write to the gitignored `screenshots/`. The desktop mock can't see a bug
  where the screen is right and the Rust behind it is wrong, and because the reference images
  aren't committed it compares nothing — it only proves each screen renders.
- Per-app test details (migrations, `TestVault`, the untested HTTP handlers, mobile's jest
  setup) are in the per-app files.
