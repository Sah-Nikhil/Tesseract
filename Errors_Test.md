# Errors_Test.md

Append-only log of automated test failures, written by `bun run test`
(scripts/run-tests.ts). Newest run at the bottom. Tick a box once the failure
is triaged (fixed, or filed in KNOWN_ISSUES.md). Never rewrite past entries;
add notes under "Triage:" instead. The line below is the only part this
script overwrites — it always reflects the most recent run, pass or fail.

**Last run:** 2026-07-28T01:55:50.319Z — 444/444 passed, 0 failed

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

- [ ] **[v0.1]** `commands::objects::tests::v0_1_unknown_object_type_rejected` (cargo)
  - Error:
    ```text
    thread 'commands::objects::tests::v0_1_unknown_object_type_rejected' (14820) panicked at src\commands\objects.rs:536:9:
    ADR-0004's fixed type CHECK should reject unknown types
    note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
    ```
  - Triage:

## Run 2026-07-27T12:42:38.111Z — 1 failed / 407 passed (cargo 0/231, bun 0/98, jest 1/79)

- [ ] **[v0.17]** `v0_17 MIGRATION_7 (objects rebuild without the type CHECK) v0_17 is registered at key 7 and is the highest migration` (jest)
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
  - Triage:

