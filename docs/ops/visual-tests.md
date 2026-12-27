# Visual tests and screenshots

Two ways to get a picture of this app, and they are not the same kind of evidence.

| | Desktop | Mobile |
|---|---|---|
| Command | `bun run test:visual` | `bun run screens:mobile` |
| What it drives | the React UI in a browser, Tauri mocked | the installed APK on a real phone, over ADB |
| Data | the invented fixture Vault in `apps/desktop/src/mock/` | whatever is actually in your Vault |
| Determinism | total — pinned clock, pinned locale, drawn images | none |
| Runs in CI | yes (`visual` job, Windows) | no, and there is no emulator to add |
| Proves | every surface mounts and every command has a handler | that a human looked at the build |

Adapted from `takyon/apps/desktop/tests/visual`, which is where the shape came from:
one Playwright project, a mocked Tauri seam, one screenshot per surface. What is
different here is the seam and the mobile half, both explained below.

## Desktop

```
bun run test:visual                       # every surface, from the repo root
cd apps/desktop && bunx playwright test   # the same thing, with Playwright's own flags
cd apps/desktop && bun run tour           # record a walkthrough video instead
```

Without Playwright's own browser, point it at any Chromium on the machine (v0.48), for example
`TESSERACT_TEST_BROWSER="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`. It opens with an empty profile of its own.

The first run of any working copy writes the baselines and reports each one as a
failure (`A snapshot doesn't exist … writing actual`). That is normal. Run it again
and it passes.

Output lands in `screenshots/desktop/` at the repo root — 48 PNGs plus, after a
`tour`, `desktop-tour.webm`. Output is 1x: `toHaveScreenshot` defaults to `scale: "css"`, which
ignores `deviceScaleFactor`, so a sharper capture must set `scale: "device"` as well.

### How it runs without Tauri

`src/mock/tauri.ts` installs a stand-in for `window.__TAURI_INTERNALS__`, from
`main.tsx`, guarded by `if (!("__TAURI_INTERNALS__" in window))`. Everything the
frontend can do — `invoke`, `listen`, `convertFileSrc`, the dialog, opener, autostart,
clipboard and updater plugins — goes through that one global, so shimming it covers
all of them without touching `lib/api.ts`.

takyon mocks its `api.ts` instead, and that works there because that repo has exactly
one file allowed to talk to Tauri. Here thirteen files import `@tauri-apps/api`
directly. A mock that required reshaping the seam first would be a mock of code that
does not ship.

It is a **runtime** check, not a build flag, for the reason takyon's `api.ts` states:
a flag would make the browser build and the Tauri build different bundles, and a
visual test could then pass against code nobody runs.

`src/mock/vault.ts` is the fixture Vault: a loose card and a filed one, a locked box
and an unlocked one, every Object Type that has its own card body, a Custom Canvas
with children, a Trash with a canvas in it, one Insight of every kind, a phone that is
connected and a phone that is revoked. Every timestamp is an absolute constant and
`tests/visual/fixtures.ts` pins the page clock to the same value, so a row that should
read "40 minutes ago" does, on any day.

### What this does and does not catch

**It cannot catch a bug where the UI is right and the Rust behind it is wrong.**
Fixture data always renders beautifully. `cargo test --lib` covers that side, and
`docs/records/user_test.md` is where a claim about the real app gets settled.

**The baselines are gitignored**, by the same rule that ignores the mobile shots. That
has a cost worth stating plainly: `toHaveScreenshot` compares against a committed
baseline, and with none committed it writes one instead and compares nothing across
machines. So today this is a **generator plus a smoke test** — every surface mounts,
and every command the app issued has a handler — not a cross-machine regression gate.

Committing `screenshots/` is the one change that would turn it into one. Nothing else
would have to move: the config, the CI job and the diff budget are already written for
that. The fixture Vault is invented,
so there is nothing personal in those files; the reason they are ignored is a blanket
decision about screenshots, not about their content.

**Until that happens, a wrong screenshot is a pass — every run, forever — and v0.30 found
the first proven case.** `board-inbox-light.png` was a picture of the *dark* UI from the day
it was added: the `theme` fixture writes the `tesseract-theme` localStorage key, which is only
index.html's no-flash mirror, while `App.tsx:124` re-applies `config.json` as soon as
`get_settings` resolves — and the mock's config was hardcoded dark. The shot was regenerated
on every run and never once compared, so the suite reported green while covering none of the
light palette. (Fixed: `mock/tauri.ts` seeds its settings from that same key, which is what a
real Vault does.)

**The rule that follows: anything in this suite that must be *true* needs an `expect`, not a
picture.** `board.spec.ts`'s light test asserts there is no `.dark` class on `<html>`, that
`--background`'s lightness is above 0.5, and that the rail's computed background equals
`body`'s — and only then photographs. Add the same shape to any new spec whose value depends
on state you cannot see in a thumbnail. (One trap if you write such a check: Chromium does
not serialise a computed colour from an `oklch()` token as `rgb(...)`, so compare two
computed values rather than parsing one.)

Two things the suite asserts besides pixels:

- `unhandledCommands(page)` is empty. An unrouted command resolves `null`, and a
  screen that got `null` renders an empty state that looks deliberate — so a missing
  handler is otherwise invisible in a screenshot. This is the only thing keeping
  `src/mock/tauri.ts` in step with `lib/api.ts` as commands are added.
- The rail reaches every surface. A screen that throws on mount leaves the rail up and
  the pane blank, which photographs as a deliberate empty state on every later shot.

### Adding a shot

A state earns a screenshot when a person can get into it and it looks different. A
Collection with four members and one with five are the same picture.

For a state the fixture data cannot express — First run, an empty Vault, a failing
command — override the command from the spec rather than bending the fixtures:

```ts
await page.addInitScript(() => {
  /* … wait for window.__tesseract_mock, then … */
  mock.setCommand("vault_status", () => false);
});
```

For a surface only an event can reach — the pairing dialog, the failed-jobs toast, a
tray Sync — use `emit(page, "pairing-request", …)` from `tests/visual/fixtures.ts`.

### Traps met while building this

- `bun test apps/desktop` sweeps `tests/visual`, whose specs import
  `@playwright/test`. The scope is `apps/desktop/src` in all three places that declare
  it (`test:ts`, `scripts/run-tests.ts`, `ci.yml`), and the root `CLAUDE.md` rule that
  those three stay equal still holds.
- `tsconfig.json`'s `include` is `["src"]`, so `tsconfig.test.json` covers the specs
  and the desktop `typecheck` script runs it. ESLint needs the same thing said again,
  because `projectService` resolves a file to its *nearest* tsconfig and would
  otherwise report a parse error for every file under `tests/`.
- A rail button's accessible name includes its badge — "Insights 5" — and since v0.30
  that one badge also carries failures, so its `title` becomes "Insights — 1 background
  job failed" whenever a job has. `railButton()` filters on text instead, which survives
  both. (Before v0.30 the *gear* carried the second badge and this note named it; that
  badge is gone, and so is the Job queue pane it compensated for — the Settings spec
  photographs seven panes now, not eight.)
- `test.use({ video })` is file-level and cannot sit in a `describe`; a config-level
  `grepInvert` and a CLI `--grep` are ANDed rather than overridden, which is why the
  tour is gated on a `TOUR` environment variable instead.
- Playwright wipes `test-results/` at the start of every run, so a recorded video has
  to be copied out before the next one.

## Mobile

```
bun run screens:mobile                        # every shot
bun run screens:mobile -- --list              # the shot names
bun run screens:mobile -- --only search-keyword-results
bun run screens:mobile -- --video             # also record an mp4 tour
bun run screens:mobile -- --semantic-query "funding to study abroad"
```

Needs a phone attached with USB debugging authorised and `com.v3sper.tesseract`
installed. `scripts/mobile-screens.ts` navigates by `tesseract://` deep link where a
route has one and by tapping a node found in a live `uiautomator dump` where it does
not — never by hardcoded coordinates, because the next phone has a different density.

Output lands in `screenshots/mobile/`, and the video beside it.

### Mobile review screenshots

For screenshots that go to outside review models (v0.35). `--fixture` drives only "Tesseract Test",
built with an invented Vault, so no real note is on the screen.

```
bun scripts/ui-fixture-request.ts before --main    # origin/main plus only the fixture
bun scripts/ui-fixture-request.ts round-1          # this checkout, edits included

# Builds what's queued, then exits. Without --once it keeps watching until Ctrl+C.
wsl -d Ubuntu-24.04 bash /mnt/c/<this checkout>/scripts/build-ui-fixture-apk.sh --once
# tmp/mobile-polish/out/<label>.status says "done", and <label>.apk is beside it
adb install -r tmp/mobile-polish/out/round-1.apk

bun run screens:mobile -- --fixture --theme dark --out <dir>
bun run screens:mobile -- --fixture --theme light --out <dir>
```

What `--fixture` adds, all of it from the safety rules in `paired-test-runs.md`:

- It refuses any app but the test one, because it clears that app's data first. That reseeds the
  Vault, so "2 hours ago" reads the same every round.
- Before every tap, key, swipe and link, the test app must be focused and on top, the phone unlocked,
  and no notification posted in the last 12 seconds. It waits up to 10 minutes, then stops. It never
  dismisses the lock screen. The gate reads notification times only, never their text.
- The status bar is cropped from `screencap`'s raw pixels, so its icons never reach this machine's disk.
  The gate runs again after each shot, and the shot is retaken if a notification arrived.

It refuses `--video`, because a recording can't be cropped before it reaches this PC. A query may use only
letters, digits, spaces, dots, dashes and underscores, because `adb shell` hands it to a shell on the phone.

Do Not Disturb on the phone keeps the gate from waiting. Look at each shot before it goes anywhere: the
gate can't see an app drawing over the screen on its own. In v0.35 that caught a screen-time overlay
in three rounds and a live sports score in another.

### Search is two machines

`search-keyword-*` runs on the phone (local FTS5). `search-semantic-*` sends the query
to the desktop, which ranks it and returns Object ids (ADR-0037). The two use
deliberately different queries: keyword is a word that is literally in the Vault,
semantic is a phrase that is not — a query whose words appear in the text proves
nothing about which engine answered it.

**Semantic will not run while the desktop's `allowLanFallback` is on.** The phone reads
`lanFallbackEnabled` off `/health` during `resolveBaseUrl` and refuses *before*
composing the request (ADR-0037 D6), falling back to keyword with a sentence that
stays on screen. That refusal is a real state and worth a screenshot; it is just not a
semantic search. To capture an actual one, turn the local-network fallback off in
Settings → Phone sync — which is the v0.24.11 default for a new Vault anyway — and
make sure Tailscale is up on both ends.

### Traps met while building this

- `adb shell uiautomator dump /dev/tty` returns only the trailing
  "UI hierchary dumped to: /dev/tty" line; the XML never arrives. `adb exec-out` gets
  it. The failure is silent and looks exactly like an app with no accessible nodes.
- A placeholder is an attribute, not text, so it disappears the moment anything is
  typed. A settle marker or a tap target that the shot's own actions erase can never
  match — `tapField()` finds the `EditText` instead.
- `input text` takes one token: spaces have to be `%s`.
- Screen timeout photographs the lock screen. The script sets
  `stay_on_while_plugged_in` and restores it unless `--keep-awake`.
- `screenrecord` needs `SIGINT` to flush a playable file; killing the adb client
  leaves a broken one on the device.

## Where the screenshots go

One place, at the repo root, because they are artifacts of the project rather than
source belonging to either app — and because the mobile set has no app directory it
could sensibly live under:

```
screenshots/
  desktop/   41 PNGs + desktop-tour.webm      (bun run test:visual, cd apps/desktop && bun run tour)
  mobile/    15 PNGs + tesseract-mobile-tour.mp4  (bun run screens:mobile [-- --video])
```

The whole directory is gitignored (`.gitignore` § Screenshots). The specs, the fixture
Vault, the ADB script and this page are committed; what they produce is not. The
desktop CI job uploads its output as a build artifact instead, so a run on GitHub still
hands you the pictures.

The desktop path is `snapshotPathTemplate` in `apps/desktop/playwright.config.ts`; the
mobile one is `OUT_DIR` in `scripts/mobile-screens.ts`, overridable per run with
`--out`.
