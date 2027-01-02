# Releases — master switch reference

One version counter (`apps/desktop/package.json` etc., synced by `bun run bump`)
feeds both pipelines — there is no separate "local" or "git" version sequence.
The only rule either path enforces: the next versionCode must be strictly greater
than whatever is currently committed. See `docs/ops/local_release.md` (manual/local build)
and `docs/ops/git-release.md` (CI build) for full detail; this file is just the switch-flip
sequences between the two.

---

## The two counters

"One version counter" above means **one across the local and CI release paths**. It does
*not* mean one across the whole repo. There are two, they are deliberately independent,
and they are currently far apart:

| | Value now | Lives in | Moved by |
|---|---|---|---|
| **Release version** | **0.20.0** (2026-12-26, built and published locally; 0.17.0 before it, 2026-12-06) | `apps/desktop/package.json`, `src-tauri/tauri.conf.json`, `Cargo.toml`, `apps/mobile/package.json`, `app.json`, `android/app/build.gradle`'s `versionCode`/`versionName`, `AndroidManifest.xml`'s `EXPO_RUNTIME_VERSION`, `releases/` | `bun run bump <version>` |
| **Working-tree version** | **v0.46** (0.20.0 carries every phase through v0.43.1; what is unbuilt, with a Build? column, is `WHATS_LEFT.md` § "Left to build") | `ROADMAP.md`, `docs/records/KNOWN_ISSUES.md`, `docs/plans/`, `docs/records/user_test.md`, `docs/records/mobile_test.md` | written by hand when a phase lands |

The release version is what a user installs and what the updater compares. The
working-tree version is the build-plan phase — `ROADMAP.md` §v0.9 is "Search & Timeline",
which has nothing to do with the 0.9.x builds.

**The working-tree counter is not even monotonic**, which is the other reason not to read
one as the other: v0.25 was built and shipped *before* v0.24.4 and v0.24.5, because the
v0.24 series is a visual pass that reopens whenever a screen is looked at. `ROADMAP.md`
orders its sections by when they were written, and says so at each out-of-order one.

Which working-tree work is inside which build:

| Release | Date | Adds |
|---|---|---|
| 0.6.0 | 2026-08-02 | everything through v0.20.6 |
| 0.7.0 | 2026-08-06 | v0.20.7, v0.20.8, v0.21, v0.21.1, the per-statement pull fix, type-aware ESLint |
| 0.8.0 | 2026-08-13 | v0.21.2–v0.21.4, the tag-search fix, v0.24 |
| 0.8.1 | 2026-08-13 | v0.24.1 |
| 0.8.2 | 2026-08-14 | v0.24.2 |
| 0.8.3 | 2026-08-15 | v0.24.3, the Alt+1..6 rebind, the Search restyle, the OTA runtime-version fix |
| 0.9.0 | 2026-08-15 | v0.25, v0.24.4 |
| 0.9.1 | 2026-08-15 | v0.24.5 — artifacts archived in `releases/v0.8.2-v0.9.1.7z`, contents unchecked (that archive is gone from disk too; see the note under this table) |
| 0.9.2 | 2026-08-15 | v0.24.6 (the v0.24.5 splash revert) + the doc-accuracy pass — installer **and APK** |
| 0.9.3 | 2026-08-16 | v0.24.7 (desktop card heights from the CSS) — installer **and APK**. Cut from `ab0a299`, so **nothing mobile is new in it**: its APK carries the same v0.24.6 as 0.9.2's. v0.24.8 merged afterwards and is in no build. |
| 0.9.4 | 2026-08-19 | v0.24.8 (the phone's Browse grid), v0.24.9 (the desktop's box menu, locking and the one-time layout pass) and v0.24.10 (the phone's Timeline date filter) — installer **and APK**. Cut from `aa7b119`, i.e. *before* v0.24.11. |
| 0.9.5 | 2026-08-25 | v0.24.11 (the security pass — LAN fallback off by default, the link-preview address guard, `POST /pair` throttling) and v0.24.12 (one mark, one generator — every icon regenerated, the green gone, a two-polarity tray glyph), plus **v0.24.13 on the desktop only** (the plateless window icon). Installer **and APK**, both built locally. **Mobile content is v0.24.12**: the APK was cut from `dc1ef79` and v0.24.13 is desktop-only, so it was deliberately not rebuilt — the only change reaching mobile is one unreferenced exported const in `tokens.ts`. Unpublished: no `v0.9.5` tag, no GitHub Release. |
| 0.10.0 | 2026-09-14 | v0.27 (the desktop stops guessing whether the phone is synced — ADR-0042, migration 0017) and the first half of v0.27.1. **Bumped and pushed to `main` but never tagged**: `--all`'s first run died in the local build, because `release.ts` spawned `powershell` 5.1 rather than `pwsh` 7 and 5.1 read a BOM-less `.ps1` as ANSI. There is no `v0.10.0` tag and no `releases/v0.10.0/` — the artifacts were superseded by 0.10.1. |
| 0.10.1 | 2026-09-14 | the rest of v0.27.1 (`release --all`, the `pwsh` pin, BOMs on all four `.ps1`, `scripts/` joining the typecheck). **Published** — CI built it, and it is the first GitHub Release since `v0.9.0`. |
| 0.11.0 | 2026-09-15 | **v0.26** (the transcription queue outlives the screen — ADR-0041, mobile migration 10, the repo's first hand-written native module). **Published**, installer and APK. Its APK is the first to contain v0.24.8, v0.24.10, v0.24.12 and v0.26, so it carries six unrun mobile phases at once. |
| 0.12.0 | 2026-09-22 | v0.28 (the desktop transcribes what the phone cannot — ADR-0043/0044, migration 0018) and the visual-test layer. **Published** (`1af1324`), installer and APK. |
| 0.12.1 | 2026-09-22 | v0.28.1 (one directory per model server). **Published** (`1c01c7b`), installer and APK; GitHub's "Latest" until 0.13.1. |
| 0.12.2 | 2026-09-22 | v0.28.2 (the retry that retried nothing). Cut by hand; the version bump rode in `11f1f32` (the v0.30 plan commit), so there is no release commit and no tag. Cutting it is what exposed v0.28.3's local-release gaps. |
| 0.12.3 | 2026-09-22 | v0.28.3 (the llama picker; the local release that signs and builds the APK). Local (`96c7855`), installer and APK, the APK built in WSL. **No tag, not published. This is the build on the real phone** (v0.30.4's audit, 2026-09-24). |
| 0.12.4 | 2026-09-23 | v0.30 (an empty feed says why) and v0.30.1 (the queue row renders). Local (`7df80bd`), installer and APK. No tag, not published, not recorded as installed anywhere. |
| 0.13.0 | 2026-09-25 | Bump commit only (`b2f4df4`), pushed. 0.13.1 followed four minutes later with nothing but the version files changed; why 0.13.0 was dropped isn't recorded. No tag, no GitHub Release, no `releases/v0.13.0/`. |
| 0.13.1 | 2026-09-25 | v0.30.2 (the Vault survives a reinstall), v0.30.3 (disconnect from either side) and v0.30.4 (tidier Settings, the composer lines up). **Published** by CI (`79ae857`), installer and APK. No local `releases/v0.13.1/`. |
| 0.14.0 | 2026-09-25 | v0.30.5 (release builds start warm; CI only, nothing in either app), v0.30.6 (a memo shows its transcript at once; a desktop title ends the phone's draft) and v0.30.7 (a canvas opens readable, the Inbox included). **Published** by CI (`c4658df`), GitHub's "Latest"; also built locally (`releases/v0.14.0/`, installer and APK). |
| **0.14.1** | **2026-09-26** | **v0.30.8** (in-app "Are you sure?"), **v0.30.9** (tooltips drawn by the app, ADR-0047) **and v0.30.10** (the Send button's glow is round). Tagged and pushed (`8c5d3ae`), but **CI never ran**: GitHub refused to start the release jobs ("recent account payments have failed or your spending limit needs to be increased", run 36209769859), so there is no GitHub Release and no OTA update. Built locally (`releases/v0.14.1/`, installer and APK). To publish: fix billing, then `gh run rerun 36209769859`. An earlier attempt that morning stopped in preflight with 0 cargo tests run (a cargo build error); its `Errors_Test.md` entry was discarded to get a clean tree, so the error text is lost. The retry passed 1001/1001. |
| **0.14.2** | **2026-09-28** | **v0.30.11** (backup sees a USB SSD, never backs up onto the Vault's own disk, shows snapshot dates) and the centred Settings column (`ec1a00e`). Release commit `261924e` pushed to `main`; **no tag, not published**. Built locally (`releases/v0.14.2/`): installer with `.sig` and `latest.json`, and the APK, release-signed (`CN=Tesseract, O=V3SPER`) and built in WSL from `261924e`. Nothing in `apps/mobile` changed since 0.14.1 except the version. Preflight passed 1010/1010. The first run stopped after a good desktop build because `CARGO_TARGET_DIR` put the installer outside `src-tauri\target`; v0.30.12 fixed the scripts (after the release commit, so it's in no build) and the second run finished. |
| **0.15.0** | **2026-10-05** | **v0.30.12 and v0.31 → v0.31.26** (PR #32: share to Tesseract, the transcription mode, sync hardening, re-tag in the background, AI tags asked once). **Published** by CI (`daf881c`, `bun run release --git`): installer with `.sig` and `latest.json`, and the APK. The first run stopped in preflight on the phone typecheck (`audioCtx`): the main checkout still had whisper.rn 0.6.0 installed, and `bun install --frozen-lockfile` fixed it. **The Mac `.dmg` was attached by hand** (`gh release upload`; its checksum matched CI's) because publish skipped it, as it had for 0.14.0; fixed in v0.31.28 for the next release. **The OTA update failed** ("runtime version policies are not supported" in the bare workflow), as before; this release adds native code, so phones need the APK anyway. |
| **0.16.0** | **2026-10-13** | **v0.21.5 and v0.31.28 → v0.31.35**: AI calls two at a time, the Mac `.dmg` reaches the release, phone fixes (editor toolbar, two-line title, round glows), a Tag opens its Objects on the phone and tag changes reach it (migration 0022, ADR-0053), the memo view's extras (edit a transcript, search marks, tap a sentence, timings for older memos; migrations 0023–0024, phone migration 15, ADR-0054), desktop transcripts back to timestamps off (v0.31.33). Checked before release on the TesseractTest desktop and a test APK, 2026-10-12/13 (`user_test.md` / `mobile_test.md` run logs); a few boxes left (recording strip in dark, the paste box). Released through a PR (#39), then the tag (`bun run release` pushes `main` directly, which the repo's PR rule no longer allows). **CI built all three** (run 38299686489: installer + `.sig`, APK, `.dmg` + `.app.tar.gz` + `.sig`), but **publish failed when the Actions minutes ran out**. Published by hand the same day: `gh run download`, checksums verified, `latest.json` written exactly as the publish job does (Windows + `darwin-aarch64`), `gh release create v0.16.0 --verify-tag` with all ten assets. No OTA update (that job never ran). |
| **0.16.1** | **2026-10-15** | **v0.31.36 and v0.31.37** (PR #41): a double-click in the Tags tab opens images and links, and the re-tag checkboxes appear only in a selection mode. Desktop only in content; the APK changes nothing but the version. Release commit through a PR (#42, `081723f`). **Built and published locally (mode A)**, because the Actions minutes are used up: `bun run release --local --android` passed preflight (617 cargo, 371 bun, 584 jest) and built the signed installer, `.sig` and `latest.json` and the release-signed APK (`CN=Tesseract, O=V3SPER`, versionCode 16001) in WSL, about 8 minutes in all. The same tree passed every `ci.yml` job run locally, recorded as "local / …" commit statuses on `99964a9`. Tag `v0.16.1` pushed, then `gh release create v0.16.1 --verify-tag` with six assets (installer, `.sig`, APK, `latest.json`, both `SHA256SUMS` files). **No Mac `.dmg`** (only CI builds one), so `latest.json` lists `windows-x86_64` only. `SHA256SUMS-android.txt` was written inside WSL and not copied back by `local-android.ps1`; it was copied by hand and verified (`sha256sum -c`). Fixed in v0.31.38. No OTA update. Not checked on the test desktop first (`user_test.md` § v0.31.36–37 unticked); the user chose to publish straight away. |
| **0.17.0** | **2026-12-06** | **v0.31.38, v0.32.1, v0.32.2, v0.33, and v0.34 → v0.36.1** (PRs #44, #45, #47, #53, #54): Markdown note editing and version history on both apps, WhatsApp voice notes, imports that don't hold the database, no Android backup, no OTA. Here v0.34 and v0.35 are the note editor and version history, not the UI polish. Release commit `b300e237` (PR #55). Published with the installer, `.sig`, APK, `latest.json` and both `SHA256SUMS` files; the tag's `release.yml` run was cancelled. **No Mac `.dmg`**. |
| **0.20.0** | **2026-12-26** | **The UI polish (v0.34 and v0.35 of PRs #48 and #49), v0.37.1, v0.37.2, v0.39, v0.40, v0.40.4, v0.42 → v0.42.2, v0.43 and v0.43.1** (PRs #58 to #73): Hindi memos, one AI level, the Graph, desktop onboarding, the Timeline calendar. The user chose 0.20; 0.18 and 0.19 were skipped and can't be used any more. First release with the sync protocol check (ADR-0059), so both apps update together. Release commit `14ef91cb` (PR #75). **Built and published locally (mode A)**: 3,893 tests passed here and the seven `ci.yml` jobs passed on the same tree; the APK has 0.17.0's signing certificate. The tag's `release.yml` run (51924829501) was cancelled on purpose, so it couldn't replace the files. The files themselves were not installed by anyone before publishing. **No Mac `.dmg`**. |

*Checked 2026-09-24:* `releases/` on this machine now holds only `v0.11.0/`, `v0.12.3/` and
`v0.12.4/`. Everything older, including the `.7z` above and the 0.9.x run, is gone from disk.
0.12.0 and 0.12.1 survive as GitHub Releases.

*Checked 2026-09-26:* `releases/` also holds `v0.14.0/` and `v0.14.1/`. GitHub Releases now
run to 0.13.1 and 0.14.0 ("Latest"); 0.14.1 has a tag and no Release. **GitHub has refused
every Actions job since 2026-09-25 12:15 UTC** ("recent account payments have failed…"), so
`ci.yml` hasn't checked anything from PR #30 on either. Until billing is fixed, a tag push
publishes nothing; mode **A** (local build + `gh release create`) is the only way out.

Two consequences worth holding onto:

- **`<version>` everywhere below is the release version.** Never `bun run bump 0.25.0`
  because ROADMAP says v0.25 — that jumps the release counter by sixteen minors for no
  reason, and `versionCode = major*1_000_000 + minor*1_000 + patch`
  (`scripts/bump-version.ts`) is strictly increasing, so it cannot be walked back.
- **A `v<version>` git tag names a release, not a phase**, and the tags record which mode
  each build used. Pushed (mode **B**, CI built and published them): `v0.7.0`, `v0.8.0`,
  `v0.8.2`, `v0.9.0`, **`v0.10.1`, `v0.11.0`, `v0.12.0`, `v0.12.1`, `v0.13.1`, `v0.14.0`** — plus the old
  `v0.1.x`–`v0.3.1` set.
  Local-only (mode **A**, never pushed): `v0.8.1`, `v0.8.3`, `v0.9.1`, `v0.9.2`, `v0.9.3`,
  `v0.9.4`. **0.9.5, 0.12.2, 0.12.3 and 0.12.4 are not even that** — cut with no tag at all,
  and 0.10.0 is a fourth case: bumped and pushed, no tag, no `releases/` directory (0.13.0
  is the same). `v0.14.1` is a fifth: pushed, but CI never started, so nothing was published.
- **Publishing resumed at 0.10.1 (re-checked 2026-09-24 against `git ls-remote --tags origin`
  and `gh release list`).** This bullet said "the newest published GitHub Release is `v0.9.0`
  — three releases behind" for a month. **0.14.0 is now the newest published Release**
  (re-checked 2026-09-26), so the auto-updater (ADR-0018) stops there: 0.14.1 is tagged but
  unpublished, and 0.12.2–0.12.4 were cut locally and reach nobody through it. The 0.9.1–0.9.5 run was never published and is now gone from disk as well — it
  is skipped, not pending. If a mode-A build is
  meant to reach an installed copy, the `gh release create` step in **A** is not optional;
  it is the whole distribution.
- **The APK situation, re-corrected 2026-09-15.** This bullet has been wrong twice in
  opposite directions. The 2026-08-18 correction (0.9.2 and 0.9.3 *do* each hold an APK) was
  right; the half that said **"no mobile change since v0.24.6 is in any APK"** stopped being
  true when 0.11.0 was cut. `releases/v0.11.0/Tesseract_0.11.0_android.apk` is published and
  carries v0.24.8, v0.24.10, v0.24.12 and v0.26 as well. Nothing mobile is waiting on a
  build any more. What stays true is the part that matters: **an APK in a folder is not a
  verification.** *Updated 2026-09-24:* release 0.12.3's APK is now installed on the real
  phone and launches, so the six stacked phases are at least running; their
  `mobile_test.md` sections are still unworked. 0.12.0 and 0.12.1 published APKs too, and
  0.12.4's exists only in `releases/`. *2026-09-26:* 0.13.1 and 0.14.0 published APKs;
  0.14.1's exists only in `releases/v0.14.1/` until its CI run goes through.
  Note that `latest.json` lists `windows-x86_64` only; the updater never carried Android, so
  a phone is always a manual install.

---

## A. Run local-only (CI off)

- `bun run bump <version>`
- `git add -A && git commit -m "Release v<version>"`
- `git push origin main` (needed even locally — WSL's Android build fetches this commit)
- **Do not** create/push a `v<version>` tag — `release.yml` only triggers on `push: tags: ["v*"]`, so skipping the tag push is the entire "CI off" switch
- Confirm `scripts/release.secrets.ps1` is filled in
- `.\scripts\local-release.ps1 -Version <version>` — **or**, since v0.28.3,
  `bun run release --local --android`, which now does the same two things this script
  was previously the only way to get: it signs the installer (so `.sig` + `latest.json`
  land in `releases/`) and builds the APK in WSL2 via `scripts/local-android.ps1`, the
  same script `local-release.ps1` drives. Drop `--android` for the installer alone
  (~80s against 20-40 minutes). Note **`--local` takes no version** — it builds what the
  bump above committed, and a version argument is an error rather than being ignored
- Run the `docs/ops/local_release.md` §6 verification checklist
- `gh release create v<version> releases\v<version>\*.exe releases\v<version>\*.apk releases\v<version>\latest.json --notes-file releases\v<version>\release-notes.md --generate-notes` (CI's auto-publish never ran, so this step is still manual). Both local paths write `release-notes.md` (the paired-update notice from `scripts/release-sync-notice.md`, the same words as the CI release page; ADR-0059) and print this command; never list it as an asset
- No OTA step: `expo-updates` was removed in v0.32.2, so the APK is the only way a phone update ships

## B. Switch to git-only (CI), no local build

- `bun run release --git <version>` — the whole sequence below, in an order that cannot race. It bumps, preflights, commits, pushes `main`, **waits for ci.yml to appear on that commit**, then tags and pushes the tag
- By hand, if you must — and note the wait is not optional:
  - `bun run bump <version>`
  - `git add -A && git commit -m "Release v<version>"`
  - `git push origin main`
  - **Wait for ci.yml to start on that commit.** `release.yml`'s preflight refuses a tag whose commit has no CI run at all (it no longer falls back to running a reduced set of checks inline, which could never cover the Rust core), and pushing commit and tag together can land the tag first
  - `git tag -a v<version> -m "Release v<version>"`
  - `git push origin v<version>` — this is the entire trigger
- Watch GitHub Actions: `preflight` → `build-desktop` + `build-mobile` + `build-desktop-mac` (parallel) → `publish` (auto-creates the GitHub Release + assembles `latest.json` itself). There is no OTA job since v0.32.2
- The macOS (Apple Silicon `.dmg`) build runs here too, automatically — **best-effort only** (`continue-on-error`, ADR-0019): a Mac failure never blocks the Windows + Android release, and its artifact just doesn't appear if it failed. This is the **only** way to get a Mac build — there's no local-mode equivalent (mode A doesn't produce one)
- The Mac `.dmg` is **ad-hoc-signed, not notarized** — a downloaded copy hits Gatekeeper; open it once, then System Settings → Privacy & Security → Open Anyway (right-click → Open stopped working in macOS 15) (see docs/records/KNOWN_ISSUES.md § "macOS (Apple Silicon)")
- Nothing to run locally — no `scripts/release.secrets.ps1`, no WSL, no `local-release.ps1` involved; CI has its own copies of every secret
- Download the published APK for the manual smoke checklist (`docs/records/mobile_test.md` / `docs/records/user_test.md`) — CI can't sideload it for you

## C. Switch back from git to local

- No structural difference from **A** — same steps, run again
- Only check first: did any git-only release leave a **pushed** tag you don't want CI to silently re-run? (It won't re-trigger on its own — `release.yml` only fires on a *new* tag push — but confirm you're not about to push an old tag by habit)
- If you kept local releases tag-less (per **A**'s advice), there's nothing to reconcile — just resume the **A** sequence for the next version

## D. Run git workflow with local also on (local build as a rehearsal before CI ships)

- **`bun run release --all <version>`** is this whole mode as one command: it bumps, preflights, commits, pushes `main`, runs `local-release.ps1` for the signed local pair, and only then waits for CI and pushes the tag. It refuses up front if the host is not Windows or `scripts/release.secrets.ps1` is missing, because the expensive half runs after the push. If the local build fails, the bump is on `main` and no tag exists — nothing published, and it prints both ways forward
- By hand, the same sequence:
- `bun run bump <version>`
- `git add -A && git commit -m "Release v<version>"`
- `git push origin main`
- `.\scripts\local-release.ps1 -Version <version>` — build and sanity-check locally (installer runs, APK sideloads, signing verifies) but **do not run `gh release create`** in this mode
- Once satisfied: `git tag -a v<version> -m "Release v<version>"` then `git push origin v<version>` — CI now does its own from-scratch build and is the one that actually publishes. The `main` push happened several steps ago here, so ci.yml has long since started on that commit and preflight's refusal cannot bite
- `bun run release --git <version>` does **not** fit this mode: it bumps and tags in one run, leaving no gap for the local rehearsal in between. `--all` is that gap, made explicit
- The local build in this mode is a dry run only — CI doesn't reuse its artifacts, it rebuilds independently from the same source commit

---

## Pros / cons

| Mode | Pros | Cons |
|---|---|---|
| **A — Local only** | Works with zero Actions minutes; full control/visibility over each step; fastest to iterate on a signing or packaging bug (no push-and-wait) | Every step manual, including publish; ties up your machine for the ~20-40 min Android build; WSL setup is a prerequisite; easy to forget `gh release create`. The `.sig` copy and `latest.json` stopped being manual in v0.28.3. |
| **B — Git only** | Fully automated (build, publish); matches what a future collaborator or CI-only setup expects; runner disk/RAM is GitHub's problem, not yours; `preflight` re-verifies tag == committed version before anything builds | Costs Actions minutes; a red run means waiting on GitHub before you learn about it; can't watch/interrupt a build as it happens; still requires manual sideload for phone verification |
| **C — Back to local** | Same as A — no extra cost to switching | Only real risk is muscle memory: pushing a stale local tag out of habit and triggering an unintended CI run |
| **D — Both, local as rehearsal** | Catches signing/packaging problems before they're public; CI still ends up the canonical published artifact | Doing the build twice costs the most total time; must remember to skip `gh release create` locally or risk a confusing double-publish to the same tag |

## Versioning — the actual answer to "do I need to skip versions?"

**No.** Both pipelines read the *same* committed `apps/desktop/package.json` /
`tauri.conf.json` / `Cargo.toml` / mobile `package.json` / `app.json` — there's one
version counter, not one per pipeline. `bun run bump` enforces "strictly greater than
whatever's currently committed" regardless of whether the *previous* release was
built locally, on CI, or not published at all. Switching pipelines back and forth
never requires reserving or skipping a version.

The one real collision: **republishing the exact same version through the other
pipeline** after it's already been published once. `gh release create` errors if
the tag's release already exists; CI's `publish` step (`softprops/action-gh-release`)
will instead update an existing release of the same tag, silently overwriting
whatever you hand-published earlier. If you need a genuine do-over, bump to a new
patch version rather than re-running the other pipeline against a version you
already shipped.
