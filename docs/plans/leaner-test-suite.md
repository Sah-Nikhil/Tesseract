# A faster test suite that catches more

**Status (2027-01-02):** stages 1 to 3 are built on branch `leaner-test-suite`, with the Clippy rule
and the three app bugs (user, 2027-01-01: "go for all"). GitHub has not run it yet. Stage 4 is not
approved.

**Goal.** The user asked for a 20x better suite. This plan says what that can mean in numbers, and
what to do in which order. No test is removed before the user approves its stage.

## Where things stand

Measured on 2027-01-01 at `c6cb3fe0`. "Breaks caught" means: one line of product code was broken
at random in a throwaway copy, and the tests were run to see whether any went red (60 breaks, ten
per area). Ten per area is a small sample, so read it as strong or weak, not as a percentage.

| | Now |
|---|---|
| Test lines / product lines | about 80,000 / 144,000 |
| Rust tests, run only | 60 s here, 325 s on GitHub |
| Browser (Playwright) tests | 453 cases, 34–39 min on GitHub |
| One full GitHub run | about 46 Windows minutes and 5 Linux minutes, about $0.49 |
| Breaks caught: shared code | 10 of 10 |
| Breaks caught: phone logic | 7 of 10 |
| Breaks caught: phone database, sync and pairing | 6 of 10 |
| Breaks caught: desktop logic (unit tests) | 6 of 10 |
| Breaks caught: phone screens | 1 of 10 |
| Breaks caught: desktop screens (unit tests) | 0 of 10 |
| Breaks caught: the 14 desktop breaks unit tests missed, by the browser tests | 5 of 14 |

What the audit found:

- **Most tests are good.** Few are obsolete or copies. The logic is well covered.
- **The suite is blind in a few important places.** With the desktop server's login check
  disabled, all 1,067 Rust tests stay green (tried). A desktop screen that crashes passes the
  browser tests (tried).
- **The time goes on setup, not on testing.** Every Rust test replays all 35 migrations, and every
  browser test reloads the whole app from the development server.
- **`CLAUDE.md` is out of date** where it says the phone's database and sync code has no automated
  tests: about 20 files in `scripts/lib` run its real SQL on SQLite. The sync run as a whole, and
  several of the wrappers around that SQL, are still untested.

## What is reachable

| | Now | After stages 1–4 | Basis |
|---|---|---|---|
| Waiting for a full GitHub run | 34–39 min | about 8–10 min | estimate |
| Cost of a full GitHub run | $0.49 | about $0.16–0.20 | estimate, from GitHub's prices |
| Rust tests, run only, here | 60 s | 10 s | measured |
| Browser cases | 453 | about 205 | counted in the audit |
| Test lines | 80,000 | about 75,000 | estimate |
| Blind spots listed below | 6 | 0 | each proven by a test seen to fail |

**No single number improves 20 times.** Time and cost improve about 3 to 6 times. The line count
falls only about 6%: going further would mean deleting tests that protect notes, sync and
recordings.

## Stages

Each stage is its own set of small commits, reviewed before the next.

### 1. Faster, with nothing removed

- `TestVault::new` copies one migrated database instead of replaying the migrations (tried: 60 s to
  10 s, all 1,067 pass). Tests that start from an old version are unchanged.
- The browser tests run against the built app instead of the development server (tried: 452 of 453
  pass, a third faster) and on Linux, which costs 40% less per minute than Windows. Linux is not
  tried yet; layout tests may need a look there. The one failure is a race in the test's own setup
  (`onboarding.spec.ts:214`), fixed here.
- One 10 s limit for browser checks instead of 56 separate 3 s ones, and no more fixed port that
  could reuse another checkout's server.
- The bun tests that scan folders share one cached scan (three of the slow tests timed out today on a busy
  computer).

### 2. Close the blind spots

1. Every server route against a missing, unknown and revoked token, through the real router.
2. Browser walks through every screen that fail if one crashes or sends an unknown command.
3. `lib/keepTyping.ts` and `lib/keptOnHide.ts`, which decide where unsaved typing goes.
4. The phone's whole sync run on a real SQLite: a failed page, a newer edit during a push, a
   restart. Then the attachment and Trash wrappers.
5. One upgrade of a filled, old Vault to the newest version.
6. Saving a finished recording to the phone's database when a step fails halfway.

### 3. Remove copies and tests that cannot fail

- Rust: 28 tests (about 500 lines), two of them rewritten so they can fail.
- Browser: 453 cases to about 205. 42 only take a picture that is compared with nothing, 23 repeat
  the same behaviour in dark and light, 22 in `phone-edits.spec.ts` are copies with a named
  surviving test, and the rest merge into a case that already loads the same page.
- Before a data-loss test goes, its surviving test is seen to fail on the same break.

### 4. Shorter Rust test code

- Merge about 215 near-identical tests into about 70 tables and add a few shared helpers (about
  2,200–2,400 lines).
- Move the eight largest test modules into files of their own.

### Not recommended now

- Moving the save logic out of the two note editors, which would free 27 more browser cases. It
  changes the code that protects unsaved typing.
- Running only the affected tests per pull request: 17 of the 29 merges since November touched
  both the Rust code and the desktop screens or shared code, so little would be skipped.

## Problems in the app found on the way

Found by reading the code, not reproduced. None is fixed by this plan unless the user says so.

1. **"Back up now" blocks the app.** `backup_db` copies 5 pages, then waits 250 ms, while holding
   the database lock. An 11.6 MB database takes at least 2 minutes 20 seconds, and it grows with the
   Vault.
2. **A phone upload can lose its file** if the 30-day Trash clean-up runs in the moment between the
   file being stored and its row being written (`put_attachment`, `sweep_orphans`). The phone is
   told that it worked.
3. **The Trash clean-up deletes an Object's files before its database change is final**
   (`purge_one`). If that change fails, the Object returns without its files.

## Checks done

- Clippy with test code: 18 errors, now 0. All 1,067 Rust tests pass.
- Login check disabled, device limit unclamped, a migration that loses suggestions, and a setting
  that never saves, all four at once: all 1,067 Rust tests stay green.
- The Trash screen made to throw an error: both tests that cover it stay green.
- Breaks that no test noticed include adding a tag in the details panel, opening a linked note from
  that panel, and starting the AI engine's download. Stage 2's screen walks should cover these too.
- Two flaky browser tests: `editor.spec.ts:205` failed 1 of 30 runs on unchanged code, and
  `drawing.spec.ts:401` failed once in a run whose break had nothing to do with drawings (15 clean
  runs passed afterwards). Both are fixed in stage 1.

The four audits with every test named are in `tmp/test-audit/` of this branch's worktree (not in git).

## What came out of it (2027-01-02)

| | Before | After |
|---|---|---|
| Rust tests, run only, here | 60 s | 7 s |
| Rust, bun and jest together, here | about 2 min | 27 s (before the later stages) |
| Browser cases | 453 | 198 |
| Browser suite, here | 6.6 min (4 at a time, built app) | 3.5 to 4.3 min (3 at a time, build included) |
| Rust / jest tests | 1,067 / 1,461 | 1,050 / 1,404 |

- **Rust** runs its real router in the tests: every route against a missing, unknown and revoked token.
  One test upgrades a filled version 6 Vault. 36 tests removed.
- **Browser:** every test fails if the app crashes or sends an unknown command, none sleeps, and each of
  the 198 was seen to fail on a break.
- **Phone:** the whole sync run, upgrades, attachments, the Trash and finished recordings on a real
  SQLite. `db/migrations.test.ts` (51 tests that read SQL as text) gave way to real upgrades.
- **Rules for tests** are in the root `CLAUDE.md` § Testing. They follow T3 Code's testing guide: keep a
  test only for a realistic mistake that matters, test at the lowest level, never sleep. Also from
  there: a port per checkout, jobs skipped when a pull request can't affect them, and
  `bun run test:changed`.
- **App bugs** found and fixed or left open: `KNOWN_ISSUES.md` § "2027-01-02".

- **Linux:** all 198 browser tests pass there too: 11 min with two at a time, 14 with one, on two cores.
- **Still thin: the phone's data code.** Twenty fresh random breaks in its database, sync and pairing code:
  the old tests caught 9, the new ones 11, both new ones in `api/sync.ts`. What was missed includes the
  consent check of a Vault switch when nothing was confirmed (`vaultSwitchSql.ts:192`), releasing a memo's
  WAV (`wavRelease.ts`) and the connection checks in `api/client.ts`.

Left: those, stage 4, the migration tests in `db/mod.rs` that could become one table, and the restart between
the two stores of a re-pairing on the phone.
