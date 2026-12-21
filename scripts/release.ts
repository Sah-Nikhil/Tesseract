#!/usr/bin/env bun
/**
 * Cut a release, one of two ways.
 *
 *   bun run release --local [--skip-preflight] [--allow-debug-signing] [--android|--no-android] [--unsigned]
 *   bun run release --git <major.minor.patch>
 *   bun run release --all <major.minor.patch>
 *
 * `--all` is `--git` with a full signed local build wedged between the push and the
 * tag: bump, preflight, commit, push, then scripts/local-release.ps1 (signed
 * installer here, signed APK out of WSL2, latest.json), and only if that succeeds,
 * tag. Windows only, and it does NOT produce a macOS build — nothing local can.
 *
 * `--local` builds into `releases/v{version}/` with checksum files and publishes
 * nothing: no push, no tag, so release.yml (tag-triggered) never fires. It takes no
 * version — it builds whatever is committed, and a version argument is refused rather
 * than ignored (v0.28.3; `--local 0.12.3` used to quietly build 0.12.2).
 *
 * v0.28.3 closed the two gaps that made `scripts/local-release.ps1` the only real local
 * path: this one now **signs** (loadSigningEnv reads release.secrets.ps1, so it writes
 * the .sig and latest.json), and `--android` on Windows hands off to WSL2 through
 * `scripts/local-android.ps1` instead of attempting a native build that cannot work.
 * `--unsigned` opts out of signing for a smoke-test build. local-release.ps1 remains
 * the one-command full local release and drives the same Android script.
 *
 * `--git` builds nothing here: it bumps, runs preflight, commits, pushes, waits
 * for CI to exist on that commit and then pushes the tag, which is what starts
 * release.yml. It commits and pushes, so an agent never runs it (CLAUDE.md, Git).
 *
 * See docs/ops/release-flow.md for which to use when.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUMP_COMMIT_FILES,
  ROOT,
  localPublishCommand,
  parseReleaseArgs,
  preflight,
  runInherit,
  writeChecksum,
  writeReleaseNotes,
  type ReleaseArgs,
} from "./lib/release-utils";

let args: ReleaseArgs;
try {
  args = parseReleaseArgs(process.argv.slice(2));
} catch (e) {
  console.error((e as Error).message);
  console.error("\n  bun run release --local [--skip-preflight] [--allow-debug-signing] [--android|--no-android] [--unsigned]");
  console.error("      (--local takes no version: it builds what is committed. --android uses WSL2 on Windows.)");
  console.error("  bun run release --git <major.minor.patch>");
  console.error("  bun run release --all <major.minor.patch>   (--git plus a signed local build first)");
  process.exit(1);
}

if (args.mode === "local") local(args);
else await git(args.version, args.mode === "all");

// --- local --------------------------------------------------------------------

function local(args: Extract<ReleaseArgs, { mode: "local" }>) {
  // Once, here, rather than in each build script: they are handed --skip-preflight
  // below so a 40-minute Android build does not re-run the suite the desktop build
  // just proved green.
  preflight(args.skipPreflight);

  // Read before anything builds: the Android hand-off below needs it too. It comes from
  // the committed version files and never from an argument — `--local` takes no version
  // (parseReleaseArgs refuses one), because the artifact must match what is committed.
  const version = (
    JSON.parse(readFileSync(join(ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf-8")) as {
      version: string;
    }
  ).version;

  console.log("\n=== Desktop ===\n");
  const desktopCode = runInherit(
    [
      "bun",
      "scripts/release-desktop.ts",
      "--skip-preflight",
      ...(args.unsigned ? ["--unsigned"] : []),
    ],
    ROOT,
  );
  if (desktopCode !== 0) process.exit(desktopCode);

  if (args.android) {
    console.log("\n=== Android ===\n");
    // v0.28.3: on Windows this hands off to WSL2 rather than running assembleRelease
    // here, because here it *cannot* run — the CMake object-path limit and lightningcss
    // both wall it, with no local workaround. Until now `--android` on Windows forced an
    // attempt at that impossible path, so the flag effectively meant "try the thing that
    // never works". It now means "build the APK", and the host decides how.
    //
    // The orchestration is local-android.ps1, not a second copy in TS: it syncs the WSL
    // repo from origin/main, installs with --frozen-lockfile, copies the keystore in and
    // refuses a debug-signed result. local-release.ps1 calls the same script. A third
    // spelling of one rule is exactly what this repo has twice paid for.
    //
    // It reads release.secrets.ps1 itself, so no secret passes through this process.
    const viaWsl = process.platform === "win32";
    const androidCode = viaWsl
      ? runInherit(
          [
            "pwsh",
            "-NoProfile",
            "-File",
            join(ROOT, "scripts", "local-android.ps1"),
            "-Version",
            version,
            "-ReleaseDir",
            join(ROOT, "releases", `v${version}`),
          ],
          ROOT,
        )
      : runInherit(
          [
            "bun",
            "scripts/release-android.ts",
            "--skip-preflight",
            ...(args.allowDebugSigning ? ["--allow-debug-signing"] : []),
          ],
          ROOT,
        );
    if (androidCode !== 0) process.exit(androidCode);
    if (viaWsl && args.allowDebugSigning) {
      // Said out loud rather than silently dropped: the WSL script verifies signing
      // itself (exit 12), and that refusal is the only thing between a local build and
      // an APK that cannot be installed over any copy already out there.
      console.log("\nNote: --allow-debug-signing does not apply on the WSL2 path — it verifies signing itself.");
    }
  }

  // v0.37.1 round 12 (ADR-0059; review of round 11, finding 8): the paired-update notice, as on a
  // CI release and from local-release.ps1, for the publish command printed below.
  writeReleaseNotes(join(ROOT, "releases", `v${version}`));

  const androidLines = args.android
    ? `  Tesseract_${version}_android.apk    +  SHA256SUMS-android.txt`
    : `  (no APK — Android was skipped. On Windows 'bun run release --local --android'
   builds it in WSL2 (scripts/local-android.ps1, 20-40 min); scripts/local-release.ps1
   does the same as part of a full local release. See docs/ops/git-release.md.)`;

  console.log(`
=== Built into releases/v${version}/ ===

  Tesseract_${version}_x64-setup.exe  +  SHA256SUMS.txt${args.unsigned ? "" : "  +  .sig  +  latest.json"}
${androidLines}

Nothing was pushed and no tag was written, so release.yml never runs. Publish by
hand when you are ready, or cut a CI release instead with
'bun run release --git ${version}':

  ${localPublishCommand(version, { android: args.android, unsigned: args.unsigned })}

release-notes.md is the paired-update notice (ADR-0059: update the desktop and every
paired phone together); --notes-file puts it above the generated notes. Not an asset.

${args.unsigned
    ? `No latest.json: --unsigned writes no .sig, and the updater manifest is built from
it — so this installer is a manual download only (ADR-0018).`
    : `latest.json and the .sig are in releases/v${version}/, so this build can be
published as an update (ADR-0018). Android is the one piece a Windows host cannot make.`}

=== Smoke-test checklist (docs/plans/v1.0-polish.md §5.5) ===

Desktop installer:
  [ ] Vault-picker first run
  [ ] Asset-protocol scope
  [ ] llama-server download-to-app-data + spawn (Settings > AI models > Download recommended)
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

/**
 * The signed local build, run between the push and the tag when `--all` asked for
 * it. Delegates to `scripts/local-release.ps1` rather than reimplementing it: that
 * script owns the updater key handling, the WSL2 Android build and the
 * `latest.json` assembly, and all three are things you want in exactly one place.
 *
 * It is called AFTER the bump has been pushed, and that order is not a preference.
 * The WSL half does `git fetch origin && git merge --ff-only origin/main` in its
 * own long-lived checkout and then refuses if the version it finds there is not
 * the one being built (exit 11). An unpushed bump fails it every time.
 */
function localRehearsal(version: string) {
  console.log(`\n=== Local build (scripts/local-release.ps1 -Version ${version}) ===`);
  console.log("Signed installer here, signed APK out of WSL2, latest.json assembled.");
  console.log("Expect 20-40 minutes for the Android half; it must run in the foreground.\n");

  const code = runInherit(
    [
      // `pwsh` (PowerShell 7), never `powershell` (Windows PowerShell 5.1).
      //
      // 5.1 reads a .ps1 with no byte-order mark as ANSI, so the em dashes in
      // local-release.ps1's own error messages decode to mojibake and the file
      // stops parsing — three errors, the first "The string is missing the
      // terminator: '", none of them anywhere near the real problem. The script
      // is fine; 5.1 cannot read it. Parsed under both to confirm: 5.1 gives 3
      // errors, 7.6.5 gives 0.
      //
      // The file now carries a BOM as well, so a hand-run under 5.1 works too,
      // but this stays pinned to pwsh because that is the shell the repo is
      // written for and the one the script has actually been released with.
      "pwsh",
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      "scripts/local-release.ps1",
      "-Version",
      version,
      // Preflight already ran, before the commit. Running it again here would add
      // several minutes and could only tell us what we already know.
      "-SkipPreflight",
    ],
    ROOT,
  );

  if (code !== 0) {
    fail(
      `local-release.ps1 failed (exit ${code}). The bump is committed and pushed; NO TAG was written, so nothing published.`,
      `Fix the local build, then either rerun the local half alone:\n` +
        `  .\\scripts\\local-release.ps1 -Version ${version}\n` +
        `or skip the rehearsal and cut the CI release from the commit that is already on main:\n` +
        `  git tag -a v${version} -m "Release v${version}" && git push origin v${version}`,
    );
  }

  // The WSL half copies the APK and (since v0.31.38) its checksum file back to
  // Windows. Recomputing it here is now a same-content rewrite from the APK on disk,
  // kept so a local `--all` and a CI release always put a matching pair of files in
  // releases/v<version>/.
  const releaseDir = join(ROOT, "releases", `v${version}`);
  const apkName = `Tesseract_${version}_android.apk`;
  const apk = join(releaseDir, apkName);
  if (existsSync(apk)) {
    writeChecksum(apk, join(releaseDir, "SHA256SUMS-android.txt"), apkName);
    console.log(`\nWrote releases/v${version}/SHA256SUMS-android.txt`);
  }
}

async function git(version: string, withLocalBuild: boolean) {
  const tag = `v${version}`;

  // Everything that can refuse, refused before anything is written. The order is
  // deliberate: the checks that need no network first, then the ones that do.
  //
  // `--all`'s own prerequisites come first of all, because the expensive half runs
  // after a push: discovering then that the secrets file is missing would leave a
  // bump on main with no release behind it.
  if (withLocalBuild) {
    if (process.platform !== "win32") {
      fail(
        "--all runs scripts/local-release.ps1, which is PowerShell and drives WSL2 — Windows only.",
        `On any other host: bun run release --git ${version}, and let CI build everything.`,
      );
    }
    if (!existsSync(join(ROOT, "scripts/release.secrets.ps1"))) {
      fail(
        "--all needs scripts/release.secrets.ps1 (updater key path + password, keystore paths, WSL distro and repo path).",
        "Copy scripts/release.secrets.example.ps1 and fill it in — see docs/ops/local_release.md § 0.",
      );
    }
    // Checked here, with the other prerequisites, rather than discovered when the
    // build is spawned — by then the bump is committed and pushed. The first run
    // of --all died exactly one step later than this, for a PowerShell reason.
    if (!Bun.which("pwsh")) {
      fail(
        "--all runs scripts/local-release.ps1 under pwsh (PowerShell 7) and pwsh is not on PATH.",
        "Install PowerShell 7 (winget install Microsoft.PowerShell). Windows PowerShell 5.1 is not a substitute: it reads the script's non-ASCII characters as ANSI and fails to parse it.",
      );
    }
  }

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
      "Re-cutting the same version means deleting the GitHub Release and force-moving the tag by hand — see docs/ops/release-flow.md. This script will not do it for you.",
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

  // Between the push and the tag, deliberately. Everything up to here is cheap and
  // reversible; the tag is the point of no return, because pushing it starts a
  // publish. A rehearsal that runs after the tag would be a post-mortem.
  if (withLocalBuild) localRehearsal(version);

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

  if (withLocalBuild) {
    console.log(`
The local artefacts in releases/${tag}/ are a rehearsal and are NOT what ships.
CI rebuilds from this same commit and publishes its own — do not 'gh release
create' them on top. Keep them to smoke-test now, while CI runs.

The macOS .dmg exists only on the CI side: Tauri cannot cross-compile to macOS
from Windows and there is no Mac here, so the local half never produces one
(docs/ops/local_release.md). It is best-effort there too and can never block the release.`);
  }
}
