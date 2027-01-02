# Visual tests and screenshots

Two ways to get a picture of this app, and they are not the same kind of evidence.

| | Desktop | Mobile |
|---|---|---|
| Command | `bun run test:visual` | `bun run screens:mobile` |
| What it drives | the React UI in a browser, Tauri mocked | the installed APK on a real phone, over ADB |
| Data | the invented fixture Vault in `apps/desktop/src/mock/` | whatever is actually in your Vault |
| Determinism | pinned clock, pinned locale, drawn images | none |
| Runs in CI | yes (`visual` job, Linux) | no, and there is no emulator to add |
| Proves | every screen draws, and what only a real browser can show works | that a human looked at the build |

## Desktop

```
bun run test:visual                              # everything, from the repo root
cd apps/desktop && bunx playwright test timeline # one spec; all of Playwright's own flags work
cd apps/desktop && bun run tour                  # record a walkthrough video instead
```

In PowerShell, set `$env:PW_DEV = "1"` first to run against the Vite dev server instead of a built app,
for editing the app and running again without a build.

### How it runs

- `playwright.config.ts` builds the app once per run, as a **development** bundle, and serves that. React
  mounts everything twice in it, which has caught real bugs; the app in the installer doesn't. One thing
  that hides: an editor's first mount also runs its cleanup.
- **Every checkout has a port of its own**, worked out from its path, and a server already on it is never
  reused. Two checkouts can run at once. Two runs in one checkout can't.
- `src/mock/tauri.ts` stands in for `window.__TAURI_INTERNALS__`, from `main.tsx`, when that global isn't
  there. Everything the UI can do (`invoke`, `listen`, file URLs, every plugin) goes through it, so nothing
  in the app knows. It is a check at run time and not a build flag, so the tested code is the shipped code.
- `src/mock/vault.ts` is the fixture Vault. All of it is invented, and every time in it is fixed, as is the
  page's clock, so "40 minutes ago" is true on any day.

**It can't catch a bug where the screen is right and the Rust behind it is wrong.** That is `cargo test`,
and then `docs/records/user_test.md` on the real app. Where the mock copies a Rust rule (a refused save, the
queue of closes) a test proves what the screen does with the answer, never the rule.

### When a browser test is justified

Write a bun test unless the thing needs a real browser: **focus, layout, CSS, TipTap's or Excalidraw's own
behaviour, real pointer and key events, or the order in which React mounts and cleans up.** A rule that can
be called as a function is tested as one, and it usually already is; the specs name the bun tests they lean on.

- Merge into a case that already has the page open. A page load is the main cost, so a second small check is
  a `test.step` or a line, not a test.
- One theme. Only run both where what is right differs between them.
- Name the rule, not the version or the review round.
- **Prove it can fail**: break the line it guards, see it go red, put the line back.
- **A picture proves nothing.** `shot(page, name)` writes one to look at, and it is compared with nothing.
  Anything that must be true needs an `expect`. `board-inbox-light.png` was a picture of the dark app for
  weeks, and a screen that crashed once passed every test here.

### What every test gets (`tests/visual/fixtures.ts`)

- **After each test the `page` fixture checks that nothing crashed and that the app asked for no command the
  mock doesn't know.** An unknown command answers `null`, and a screen that got `null` draws an empty state
  that looks deliberate. A test that breaks the app on purpose says so: `test.use({ appErrors: "expected" })`.
- `smoke.spec.ts` walks through every screen, in dark, in light and with an empty Vault. **A new screen or a
  new page of Settings goes in its list**, with something only that screen draws. The rail's caption isn't
  that: it is there when the screen has crashed.
- `beforeBoot(page, (mock, arg) => …)` changes the mock before the app sends its first command: first run, an
  empty Vault, a command that fails from the start. Never wait for the mock from an init script with a
  timer; the app can be faster.
- `withMock(page, (mock, arg) => …)` does the same on a page that is open. Both functions run in the page, so
  they see nothing from the spec but `arg`.
- `sent(page, command)` is what the app has sent, in order. `hold(page, command)` keeps a command waiting
  until `release()`, and `fail(page, command)` refuses it until `heal()`. Errors arrive as plain strings, as
  Tauri's do.
- `emit(page, "pairing-request", …)` is an event from Rust.

### Waiting

**There is no `waitForTimeout` here.** It is too short on a busy computer and wasted on a fast one.

| You wait for | Use |
|---|---|
| something to happen | `await expect(…)`, or `expect.poll(…)` for what isn't on the page |
| a debounce, an autosave, a timeout to run out | `pass(page, 1000)`, which runs the page's timers at once |
| "and then nothing more happens" | `pass(page, 1000)`, then a plain check |
| a late answer, or an order of events | `hold(…)`, then `reached()` and `release()` |
| a CSS animation to be over, before measuring | `settled(locator)` |

`pass` doesn't move CSS transitions, and `Date.now()` stays pinned, so a deadline counted with `Date.now()`
never runs out in here. Those are bun's (`lib/quitFlow.test.ts`).

An `expect` already retries for 10 s. Write a shorter time only where the time is what you are testing.

### Other traps

- `bun test apps/desktop` sweeps `tests/visual`, whose specs import `@playwright/test`. Bun's own list
  is `test:ts` in the root `package.json`, and names `apps/desktop/src`.
- `tsconfig.json` includes only `src`; `tsconfig.test.json` covers the specs, and ESLint needs it named again.
- A rail button's accessible name includes its badge ("Insights 5"). `railButton()` goes by the caption.
- `locator.hover()` and `click()` scroll the page to the element first, by a few pixels if need be. Read a
  scroll position after them, not before.
- A key pressed straight after Home or End acts on the old caret, because an editor hears of a new one a
  moment later. `typeAtEnd` in `notes.ts` and `press` in `editor.spec.ts` wait for it.
- `test.use({ video })` is for a whole file, and a config's `grepInvert` and a `--grep` are both applied, so
  the tour is switched on by the `TOUR` variable.
- Playwright empties `test-results/` at the start of every run. Copy a video out first.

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
  desktop/   PNGs + desktop-tour.webm             (bun run test:visual, cd apps/desktop && bun run tour)
  mobile/    PNGs + tesseract-mobile-tour.mp4     (bun run screens:mobile [-- --video])
```

The whole directory is gitignored (`.gitignore` § Screenshots). The specs, the fixture
Vault, the ADB script and this page are committed; what they produce is not. The
desktop CI job uploads its output as a build artifact instead, so a run on GitHub still
hands you the pictures.

The desktop path is in `shot()` (`apps/desktop/tests/visual/fixtures.ts`); the
mobile one is `OUT_DIR` in `scripts/mobile-screens.ts`, overridable per run with
`--out`.
