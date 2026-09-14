#!/usr/bin/env bun
/**
 * Cut a release, one of two ways.
 *
 *   bun run release --local [--skip-preflight] [--allow-debug-signing] [--android|--no-android]
 *   bun run release --git <major.minor.patch>
 *
 * `--local` builds into `releases/v{version}/` with checksum files and publishes
 * nothing: no push, no tag, so release.yml (tag-triggered) never fires. The
 * desktop installer always; the Android APK only where `assembleRelease` can
 * actually run, which is not the Windows host (git-release.md). Use
 * `scripts/local-release.ps1` when the build has to be signed for the updater and
 * the APK has to come out of WSL2 — this path is the unsigned one.
 *
 * `--git` builds nothing here: it bumps, runs preflight, commits, pushes, waits
 * for CI to exist on that commit and then pushes the tag, which is what starts
 * release.yml. It commits and pushes, so an agent never runs it (CLAUDE.md, Git).
 *
 * See release-flow.md for which to use when.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUMP_COMMIT_FILES,
  ROOT,
  parseReleaseArgs,
  preflight,
  runInherit,
  type ReleaseArgs,
} from "./lib/release-utils";

let args: ReleaseArgs;
try {
  args = parseReleaseArgs(process.argv.slice(2));
} catch (e) {
  console.error((e as Error).message);
  console.error("\n  bun run release --local [--skip-preflight] [--allow-debug-signing] [--android|--no-android]");
  console.error("  bun run release --git <major.minor.patch>");
  process.exit(1);
}

if (args.mode === "local") local(args);
else await git(args.version);

// --- local --------------------------------------------------------------------

function local(args: Extract<ReleaseArgs, { mode: "local" }>) {
  // Once, here, rather than in each build script: they are handed --skip-preflight
  // below so a 40-minute Android build does not re-run the suite the desktop build
  // just proved green.
  preflight(args.skipPreflight);

  console.log("\n=== Desktop ===\n");
  const desktopCode = runInherit(["bun", "scripts/release-desktop.ts", "--skip-preflight"], ROOT);
  if (desktopCode !== 0) process.exit(desktopCode);

  if (args.android) {
    console.log("\n=== Android ===\n");
    const androidCode = runInherit(
      [
        "bun",
        "scripts/release-android.ts",
        "--skip-preflight",
        ...(args.allowDebugSigning ? ["--allow-debug-signing"] : []),
      ],
      ROOT,
    );
    if (androidCode !== 0) process.exit(androidCode);
  }

  const version = (
    JSON.parse(readFileSync(join(ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf-8")) as {
      version: string;
    }
  ).version;

  const androidLines = args.android
    ? `  Tesseract_${version}_android.apk    +  SHA256SUMS-android.txt`
    : `  (no APK — Android was skipped: a Windows host cannot run assembleRelease.
   Build it in WSL2 with 'bun run release --local --android', or use
   scripts/local-release.ps1, which drives WSL2 for you. See git-release.md.)`;

  console.log(`
=== Built into releases/v${version}/ ===

  Tesseract_${version}_x64-setup.exe  +  SHA256SUMS.txt
${androidLines}

Nothing was pushed and no tag was written, so release.yml never runs. Publish by
hand with 'gh release create' when you are ready, or cut a CI release instead with
'bun run release --git ${version}'.

No latest.json here: the updater manifest needs the installer's minisign .sig,
which this unsigned build does not produce. scripts/local-release.ps1 is the
signed local path (ADR-0018).

=== Smoke-test checklist (docs/plans/v1.0-polish.md §5.5) ===

Desktop installer:
  [ ] Vault-picker first run
  [ ] Asset-protocol scope
  [ ] llama-server download-to-app-data + spawn (Settings > Download all defaults)
  [ ] Migrations run clean on a fresh app-data dir
  [ ] Firewall prompt appears (axum local API server)

Android release APK:
  [ ] Sideload install (uninstall any dev-client build first — different signing cert)
  [ ] Desktop pairing / sync
  [ ] Model download + inference
  [ ] Voice memo pipeline end-to-end
`);
}

// --- git ----------------------------------------------------------------------

/** Runs a command for its output. A failure stops the release with what it said. */
function capture(cmd: string[]): string {
  const proc = Bun.spawnSync(cmd, { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) fail(`${cmd.join(" ")} failed:\n${proc.stderr.toString().trim()}`);
  return proc.stdout.toString().trim();
}

function step(cmd: string[], recovery?: string) {
  console.log(`\n> ${cmd.join(" ")}`);
  if (runInherit(cmd, ROOT) !== 0) fail(`${cmd.join(" ")} failed.`, recovery);
}

function fail(message: string, recovery?: string): never {
  console.error(`\n${message}`);
  if (recovery) console.error(`\n${recovery}`);
  process.exit(1);
}

async function git(version: string) {
  const tag = `v${version}`;

  // Everything that can refuse, refused before anything is written. The order is
  // deliberate: the checks that need no network first, then the ones that do.
  capture(["gh", "auth", "status"]);
  const repo = capture(["gh", "repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"]);

  if (capture(["git", "branch", "--show-current"]) !== "main") fail("Release from main.");
  step(["git", "fetch", "origin", "main", "--tags"]);
  if (capture(["git", "rev-parse", "HEAD"]) !== capture(["git", "rev-parse", "origin/main"])) {
    fail("main is not level with origin/main. Pull or push first, so the tag lands on what CI tested.");
  }

  // Dirty in a way that matters: a half-applied bump from an earlier attempt is
  // expected and will be overwritten by the bump below, anything else would ride
  // into the release commit unreviewed.
  const dirty = capture(["git", "status", "--porcelain"])
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3).trim())
    .filter((file) => !BUMP_COMMIT_FILES.includes(file));
  if (dirty.length > 0) fail(`Uncommitted changes outside the version files:\n  ${dirty.join("\n  ")}`);

  if (capture(["git", "tag", "--list", tag]) || capture(["git", "ls-remote", "--tags", "origin", tag])) {
    fail(
      `${tag} already exists.`,
      "Re-cutting the same version means deleting the GitHub Release and force-moving the tag by hand — see release-flow.md. This script will not do it for you.",
    );
  }

  // The keystore is not needed here (release.yml builds the APK from the secret),
  // but its absence usually means this checkout has never cut a release, and the
  // more likely mistake is running this on the wrong machine.
  if (!existsSync(join(ROOT, "apps/mobile/android/keystore.properties"))) {
    console.log(
      "\nNote: no local keystore.properties. That is fine for --git (CI signs the APK from ANDROID_KEYSTORE_BASE64), but check you meant --git and not --local.\n",
    );
  }

  step(["bun", "run", "bump", version]);
  // After the bump, never before: the version files are what the suite and the
  // generated-output checks now read, and lint's cargo run rewrites Cargo.lock.
  preflight(false);

  step(["git", "add", "--", ...BUMP_COMMIT_FILES]);
  step(["git", "commit", "-m", `Release ${tag}`]);
  step(
    ["git", "push", "origin", "main"],
    "The bump is committed locally. Fix the push, then rerun from `git push origin main`.",
  );

  // release.yml refuses a tag whose commit has no CI run at all, so wait for
  // ci.yml to register one before tagging. Pushing both at once is the race this
  // avoids: the tag can otherwise arrive first and be refused outright.
  const sha = capture(["git", "rev-parse", "HEAD"]);
  console.log(`\nWaiting for a CI run to appear on ${sha.slice(0, 7)} ...`);
  const deadline = Date.now() + 3 * 60_000;
  for (;;) {
    const runs = capture(["gh", "api", `repos/${repo}/commits/${sha}/check-runs`, "--jq", ".total_count"]);
    if (Number(runs) > 0) break;
    if (Date.now() > deadline) {
      fail(
        `No CI run appeared on ${sha} within 3 minutes.`,
        `Once one has, finish by hand:\n  git tag -a ${tag} -m "Release ${tag}"\n  git push origin ${tag}`,
      );
    }
    await Bun.sleep(5_000);
  }

  step(["git", "tag", "-a", tag, "-m", `Release ${tag}`]);
  step(["git", "push", "origin", tag], `The tag exists locally. Retry: git push origin ${tag}`);

  console.log(`\nRelease ${tag} pushed, ${tag} tagged.`);
  console.log(`release.yml waits for CI on ${sha.slice(0, 7)}, then publishes:`);
  console.log(`  https://github.com/${repo}/actions/workflows/release.yml`);
}
