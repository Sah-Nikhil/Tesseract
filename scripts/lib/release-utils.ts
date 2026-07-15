// Shared helpers for the local release scripts (release-desktop.ts, release-android.ts,
// release-all.ts). See git-release.md at the repo root for the full release flow.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Spawns `cmd` with stdio inherited (live build output), returns its exit code. */
export function runInherit(cmd: string[], cwd: string): number {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit", stdin: "inherit" });
  return proc.exitCode ?? 1;
}

/** Runs typecheck + the full test suite (bun run test) unless skipped. Exits the
 * process on failure — both apps must be green before a release build starts. */
export function preflight(skip: boolean) {
  if (skip) {
    console.log("Skipping preflight (--skip-preflight).\n");
    return;
  }

  console.log("Preflight: bun run typecheck ...\n");
  const typecheckCode = runInherit(["bun", "run", "typecheck"], ROOT);
  if (typecheckCode !== 0) {
    console.error(`typecheck failed (exit ${typecheckCode})`);
    process.exit(typecheckCode);
  }

  console.log("\nPreflight: bun run test ...\n");
  const testCode = runInherit(["bun", "run", "test"], ROOT);
  if (testCode !== 0) {
    console.error(`test suite failed (exit ${testCode}) — see Errors_Test.md`);
    process.exit(testCode);
  }
}
