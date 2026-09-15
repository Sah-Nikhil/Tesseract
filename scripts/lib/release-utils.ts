// Shared helpers for the local release scripts (release.ts, release-desktop.ts,
// release-android.ts). See docs/ops/release-flow.md for the two flows and docs/ops/git-release.md
// for the one-time secrets setup.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * Every file `bun run bump` rewrites, which is exactly what a version-bump commit
 * contains. Kept here rather than inside bump-version.ts because release.ts needs
 * the same list twice: once to decide whether the tree is dirty in a way that
 * matters, and once to `git add` the bump without sweeping up anything else.
 *
 * If bump-version.ts gains a file, add it here in the same edit — otherwise
 * `release --git` either refuses a clean tree or commits a partial bump.
 */
export const BUMP_COMMIT_FILES = [
  "apps/desktop/package.json",
  "apps/desktop/src-tauri/tauri.conf.json",
  "apps/desktop/src-tauri/Cargo.toml",
  "apps/desktop/src-tauri/Cargo.lock",
  "apps/mobile/package.json",
  "apps/mobile/app.json",
  "apps/mobile/android/app/build.gradle",
  "apps/mobile/android/app/src/main/AndroidManifest.xml",
];

export type ReleaseArgs =
  | { mode: "local"; skipPreflight: boolean; allowDebugSigning: boolean; android: boolean }
  | { mode: "git"; version: string }
  | { mode: "all"; version: string };

/**
 * Three modes, and the difference between them is what they publish:
 *
 *   --local <no version>   builds here, publishes nothing, touches no git
 *   --git <version>        bumps, checks, commits, pushes, tags — CI builds
 *   --all <version>        --git with a full signed local build wedged in the
 *                          middle, as a rehearsal, before the tag is pushed
 *
 * No default mode on purpose: a command that can push must never run because
 * someone forgot a flag.
 *
 * `platform` is a parameter rather than a read of `process.platform` so the
 * Android default below is testable on whichever host the suite happens to run.
 */
export function parseReleaseArgs(argv: string[], platform: string = process.platform): ReleaseArgs {
  const local = argv.includes("--local");
  const git = argv.includes("--git");
  const all = argv.includes("--all");
  const modes = [local, git, all].filter(Boolean).length;
  if (modes !== 1) throw new Error("Pass exactly one of --local, --git <version> or --all <version>.");

  const skipPreflight = argv.includes("--skip-preflight");
  const allowDebugSigning = argv.includes("--allow-debug-signing");
  const forceAndroid = argv.includes("--android");
  const refuseAndroid = argv.includes("--no-android");
  if (forceAndroid && refuseAndroid) throw new Error("Pass at most one of --android and --no-android.");

  if (local) {
    /*
      Off by default on Windows, and this is not caution: a local Windows
      `assembleRelease` is *known impossible* — the CMake object-path limit and
      lightningcss both wall it, with no local workaround (docs/ops/git-release.md, "Why
      Android builds on CI"). The old `release-all.ts` ran it unconditionally and
      so could only ever fail on the machine it was written for. WSL2 and CI both
      report a non-Windows platform, and inside WSL2 this is exactly the right
      command — which is what `local-release.ps1` invokes.

      `--android` forces the attempt anyway, so the wall can be re-tested without
      editing this file.
    */
    const android = forceAndroid || (!refuseAndroid && platform !== "win32");
    return { mode: "local", skipPreflight, allowDebugSigning, android };
  }

  const flag = git ? "--git" : "--all";
  const version = argv[argv.indexOf(flag) + 1];
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`${flag} needs a version: bun run release ${flag} 0.9.6`);
  }
  // Each refusal is about what the flag would mean here, not tidiness: release.yml
  // refuses a red tree anyway; a debug-signed APK can never be published because it
  // carries a different signing certificate from every install already out there;
  // and CI builds the APK from the tag whatever this host can manage.
  if (skipPreflight) throw new Error(`${flag} never skips preflight: release.yml would refuse a red tree anyway.`);
  if (allowDebugSigning) throw new Error("--allow-debug-signing is a local-only escape hatch; a debug-signed APK cannot be published.");
  if (forceAndroid || refuseAndroid) throw new Error("--android/--no-android are local-only: release.yml always builds the APK from the tag.");

  return git ? { mode: "git", version } : { mode: "all", version };
}

/** Spawns `cmd` with stdio inherited (live build output), returns its exit code. */
export function runInherit(cmd: string[], cwd: string): number {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit", stdin: "inherit" });
  return proc.exitCode ?? 1;
}

/**
 * Writes `<name>  <sha256>` beside an artefact in `sha256sum` format (two spaces),
 * so `sha256sum -c <file>` verifies the download directly. Returns the digest.
 *
 * The same file release.yml writes on a tag build. It answers a different question
 * from the updater's `.sig`: the signature says the bytes were signed by this
 * project's key, the sum says the bytes that arrived are the bytes that were
 * built — and the sum is the one a person can check by hand.
 */
export function writeChecksum(artefactPath: string, sumsPath: string, artefactName: string): string {
  const digest = createHash("sha256").update(readFileSync(artefactPath)).digest("hex");
  writeFileSync(sumsPath, `${digest}  ${artefactName}\n`);
  return digest;
}

/**
 * The full pre-release gate, in the order that fails cheapest first.
 *
 * All five, matching CLAUDE.md's definition of done plus the two generated-output
 * checks it asks for before a release: a stale `tokens.css` or icon set compiles
 * perfectly and ships the wrong colour. Exits the process on the first failure —
 * a release built from a red tree is the one artefact you cannot take back once
 * it is installed somewhere.
 *
 * The same five run in CI (ci.yml), so `--git` failing here is a preview of
 * release.yml refusing the tag, several hours earlier.
 */
export function preflight(skip: boolean) {
  if (skip) {
    console.log("Skipping preflight (--skip-preflight).\n");
    return;
  }

  for (const step of ["typecheck", "lint", "tokens:check", "brand:check", "test"]) {
    console.log(`\nPreflight: bun run ${step} ...\n`);
    const code = runInherit(["bun", "run", step], ROOT);
    if (code !== 0) {
      const hint = step === "test" ? " — see docs/records/Errors_Test.md" : "";
      console.error(`\n${step} failed (exit ${code})${hint}. Nothing was built, committed or pushed.`);
      process.exit(code);
    }
  }
}
