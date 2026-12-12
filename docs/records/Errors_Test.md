# docs/records/Errors_Test.md

Append-only log of automated test failures, written by `bun run test`
(scripts/run-tests.ts). Newest run at the bottom. Tick a box once the failure
is triaged (fixed, or filed in docs/records/KNOWN_ISSUES.md). Never rewrite past entries;
add notes under "Triage:" instead. The line below is the only part this
script overwrites — it always reflects the most recent run, pass or fail.

**Last run:** 2026-12-08T21:50:39.833Z — 2230/2230 passed, 0 failed

---
## Run 2026-07-13T17:21:46.215Z — 1 failed / 51 passed (cargo 0/0, bun 0/12, jest 0/39)

- [x] **[unphased]** `[build]` (cargo)
  - Error:
    ```text
       Compiling desktop v0.1.0 (C:\Programming\SELF\01MonoRepos\tesseract\apps\desktop\src-tauri)
    error[E0063]: missing field `theme` in initializer of `vault::VaultConfig`
       --> src\vault.rs:252:15
        |
    252 |     let cfg = VaultConfig {
        |               ^^^^^^^^^^^ missing `theme`
    
    For more information about this error, try `rustc --explain E0063`.
    error: could not compile `desktop` (lib test) due to 1 previous error
    
    ```
  - Triage: fixed same session (UI overhaul) — `choose_vault`'s struct literal gained `theme: default_theme()`.

## Run 2026-07-13T17:22:43.977Z — 1 failed / 135 passed (cargo 1/85, bun 0/12, jest 0/39)

- [x] **[unphased]** `vault::tests::ui_theme_defaults_to_system_on_old_config` (cargo)
  - Error:
    ```text
    thread 'vault::tests::ui_theme_defaults_to_system_on_old_config' (7828) panicked at src\vault.rs:275:58:
    called `Result::unwrap()` on an `Err` value: Error("invalid escape", line: 1, column: 18)
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage: fixed same session — the test fixture's JSON path had a bad `\v` escape; switched to `C:/vault`.

## Run 2026-07-26T15:14:31.631Z — 1 failed / 357 passed (cargo 1/201, bun 0/85, jest 0/72)

- [x] **[v0.1]** `commands::objects::tests::v0_1_unknown_object_type_rejected` (cargo)
  - Error:
    ```text
    thread 'commands::objects::tests::v0_1_unknown_object_type_rejected' (14820) panicked at src\commands\objects.rs:536:9:
    ADR-0004's fixed type CHECK should reject unknown types
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage: **Resolved by v0.17, triaged 2026-09-24 by the docs sync.** Migration 0007 removed
    `objects.type`'s CHECK (ADR-0004's v0.17 Revision) and moved enforcement into
    `validate_object_type`, called by both write funnels. The test still exists
    (`commands/objects.rs`) and passed in the 957/957 run of 2026-09-24.

## Run 2026-07-27T12:42:38.111Z — 1 failed / 407 passed (cargo 0/231, bun 0/98, jest 1/79)

- [x] **[v0.17]** `v0_17 MIGRATION_7 (objects rebuild without the type CHECK) v0_17 is registered at key 7 and is the highest migration` (jest)
  - Error:
    ```text
    Error: expect(received).toBe(expected) // Object.is equality
    Expected: 7
    Received: 8
        at Object.toBe (C:\Programming\SELF\01MonoRepos\tesseract\apps\mobile\src\db\migrations.test.ts:69:55)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:121:9)
        at run (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:71:3)
        at runAndTransformResultsToJestFormat (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapterInit.js:122:21)
    ```
  - Triage: **Resolved, triaged 2026-09-24 by the docs sync.** A later migration (8) made the
    "is the highest" half false, as it should. The test was renamed to
    `v0_17 is registered at key 7, exactly once, in ascending order`, and the "is now the
    highest" claim moved to one describe at a time; it is v0_26's (key 10) today.

## Run 2026-07-28T22:28:16.375Z — 1 failed / 462 passed (cargo 1/258, bun 0/114, jest 0/91)

- [x] **[v0.19]** `sync::tests::v0_19_4_sync_respects_user_filing_without_freezing_everything_else` (cargo)
  - Error:
    ```text
    thread 'sync::tests::v0_19_4_sync_respects_user_filing_without_freezing_everything_else' (37372) panicked at src\sync\mod.rs:1449:9:
    assertion `left == right` failed: an untouched card is still filed by Sync — the feature must keep working
      left: Some("c1")
     right: Some("c2")
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage: **Resolved — bad test fixture, not a product bug.** Both Collections were seeded on the same embedding axis, so their centroids were identical and the winner came down to HashMap iteration order. Fixed by giving c1 ballast on a different axis so c2 is unambiguously the better match. Passes 3/3 full-suite runs since.

## Run 2026-07-28T22:29:16.509Z — 1 failed / 462 passed (cargo 1/258, bun 0/114, jest 0/91)

- [x] **[v0.19]** `sync::tests::v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync` (cargo)
  - Error:
    ```text
    thread 'sync::tests::v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync' (11076) panicked at src\sync\mod.rs:1527:9:
    assertion `left == right` failed: leaving a box hands the card back to Sync — it must not be stranded unfiled forever
      left: Some("c1")
     right: Some("c2")
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage: **Resolved — same bad-fixture cause as the run above** (identical centroids on one axis); the second test needed the same ballast, because the first pass was otherwise free to re-file the c2 anchor into c1. Passes 3/3 full-suite runs since.
## Run 2026-08-10T18:14:18.310Z — 1 failed / 655 passed (cargo 1/367, bun 0/130, jest 0/159)

- [ ] **[v0.19]** `sync::tests::v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync` (cargo)
  - Error:
    ```text
    thread 'sync::tests::v0_19_4_dragging_a_card_out_of_a_box_returns_it_to_sync' (41152) panicked at src\sync\mod.rs:2073:9:
    assertion `left == right` failed: leaving a box hands the card back to Sync — it must not be stranded unfiled forever
      left: Some("c1")
     right: Some("c2")
    ```
  - Triage: **Not reproduced, 2026-09-28.** Passed in two full `bun run test` runs that day
    (1047 and 1055 tests) and 30/30 times run alone (`cargo test --lib` with the test's name,
    one compiled binary). The 07-28 failures of this test came from tied centroids (the
    ballast fix above); this one's `c1` instead of `c2` fits the same shape, so a remaining
    tie that only breaks badly under full-suite timing is the likely cause. Left open, and
    still listed as the known flaky test in `CLAUDE.md`.

## Run 2026-09-29T20:13:48.914Z — 1 failed / 1161 passed (cargo 1/519, bun 0/270, jest 0/373)

- [ ] **[v0.31]** `commands::objects::tests::v0_31_3_a_comment_and_a_page_description_share_the_row` (cargo)
  - Error:
    ```text
    thread 'commands::objects::tests::v0_31_3_a_comment_and_a_page_description_share_the_row' (30628) panicked at src\commands\objects.rs:1582:9:
    assertion `left == right` failed: saving a comment re-embeds the bookmark
      left: 0
     right: 1
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage:

## Run 2026-11-17T10:59:27.292Z — 16 failed / 1742 passed (cargo 0/664, bun 0/429, jest 16/665)

- [ ] **[v0.35]** `v0_35 note content epoch bumps per note and tells subscribers, so an open editor is rebuilt` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteContentEpoch.subscribeNoteContentEpoch) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\note-restore.test.ts:192:50)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:121:9)
        at run (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:71:3)
        at runAndTransformResultsToJestFormat (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\legacy-code-todo-rewrite\jestAdapterInit.js:122:21)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) saves a pending debounce before the restore asks anything of the desktop` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:102:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) waits for a suspended getJSON before checking needs_push or sending` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:122:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) waits for a suspended SQLite write the same way` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:137:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) abandons the restore, draft kept, when a save never finishes` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:157:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore flushes the open editor first (final review F2) abandons the restore when the save is rejected, keeps the draft and saves it again after` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:171:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) blocks typing-saves, joins a reopened screen, refuses another version, and frees the note after` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:201:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) drops every later save from the replaced editor (the fence)` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:233:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) drops a save whose WebView read was still out when the note advanced` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:246:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) never runs a save that was queued before the note advanced but had not started` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:262:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 restore owns the note while it runs (final review F2) unlocks on every ending that is not a replacement` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:284:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 rebuild only from a verified row (final review F3) a rejected refetch leaves the old body in a real QueryClient, so it is never trusted` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:307:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 rebuild only from a verified row (final review F3) seeds the verified row into the cache before the editor rebuilds` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:323:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 rebuild only from a verified row (final review F3) after a 409 pull, rebuilds from the read row, or asks to reload when the read fails` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:336:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 title draft across a restore (final review F5) rename, restore, then focus and blur without typing writes nothing and shows the restored title` (jest)
  - Error:
    ```text
    TypeError: (0 , _noteSession.createNoteSessions) is not a function
        at Object.<anonymous> (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:352:40)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

- [ ] **[v0.35]** `v0_35 title draft across a restore (final review F5) still saves a title typed after the restore` (jest)
  - Error:
    ```text
    Error: expect(received).toEqual(expected) // deep equality
    - Expected  - 1
    + Received  + 4
      Object {
    -   "title": "C",
    +   "title": Object {
    +     "generation": 1,
    +     "value": "C",
    +   },
        "write": true,
      }
        at Object.toEqual (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\phone-restore.test.ts:367:65)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
    ```
  - Triage:

## Run 2026-11-22T06:24:24.581Z — 3 failed / 1883 passed (cargo 0/704, bun 3/492, jest 0/690)

- [ ] **[v0.36]** `v0_36 a slow save that lands quits once it has, without asking [5001.43ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    apps\desktop\src\lib\quitFlow.test.ts:
    ```
  - Triage:

- [ ] **[v0.36]** `v0_36 a failing save asks; Try again saves and quits [5003.53ms]` (bun)
  - Error:
    ```text
      ^ this test timed out after 5000ms.
    ```
  - Triage:

- [ ] **[v0.36]** `v0_36 a quit also waits for writes no open editor owns (a left note's save or its draft) [5001.43ms]` (bun)
  - Error:
    ```text
      ^ this test timed out after 5000ms.
    ```
  - Triage:

## Run 2026-11-22T20:53:38.111Z — 1 failed / 1931 passed (cargo 0/720, bun 0/518, jest 1/694)

- [ ] **[v0.35]** `v0_35 round 10: History saves the open note first and pushes only it waits for the open body and title to be saved before it looks at what to send (P2)` (jest)
  - Error:
    ```text
    ReferenceError: deferred is not defined
        at Object.deferred (C:\Users\sahni\.t3\worktrees\tesseract\t3-19271edc-ca87e79262371a97\apps\mobile\src\lib\note-history.test.ts:556:19)
        at Generator.next (<anonymous>)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:3:17)
        at asyncGeneratorStep (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:17:9)
        at _next (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:22:7)
        at new Promise (<anonymous>)
        at Object.<anonymous> (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\@babel+runtime@7.29.7\node_modules\@babel\runtime\helpers\asyncToGenerator.js:14:12)
        at Promise.then.completed (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:298:28)
        at new Promise (<anonymous>)
        at callAsyncCircusFn (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\utils.js:231:10)
        at _callCircusTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:316:40)
        at processTicksAndRejections (node:internal/process/task_queues:104:5)
        at _runTest (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:252:3)
        at _runTestsForDescribeBlock (C:\Programming\SELF\01MonoRepos\tesseract\node_modules\.bun\jest-circus@29.7.0\node_modules\jest-circus\build\run.js:126:9)
    ```
  - Triage:

## Run 2026-12-04T22:37:57.564Z — 1 failed / 2069 passed (cargo 0/740, bun 1/572, jest 0/758)

- [ ] **[v0.36]** `v0_36 every query that can draw an Object is refreshed by a phone edit [31.93ms]` (bun)
  - Error:
    ```text
    bun test v1.4.5 (a7733435c)
    apps\desktop\src\lib\objectsChanged.test.ts:
    72 |     // The scan found the screens' queries at all (a regex that matched nothing would pass).
    73 |     expect(roots.has("objects")).toBe(true);
    74 |     expect(roots.has("noteVersions")).toBe(true);
    75 |     const covered = new Set<string>([...OBJECT_QUERY_ROOTS, ...PER_ID_QUERY_ROOTS]);
    76 |     const missing = [...roots.keys()].filter((r) => !covered.has(r) && !(r in NOT_OBJECT_QUERY_KEYS));
    77 |     expect(missing).toEqual([]);
                             ^
    error: expect(received).toEqual(expected)
    - []
    + [
    +   "third-party-licences",
    + ]
    - Expected  - 1
    ```
  - Triage: 2026-12-05, merging v0.36.1 onto main's v0.36. The licences view's query key `third-party-licences` was neither refreshed nor listed; added to `NOT_OBJECT_QUERY_KEYS` (the bundled list is fixed for the build). Fixed; 572/572 after.

