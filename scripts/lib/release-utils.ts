// Shared helpers for the local release scripts (release.ts, release-desktop.ts,
// release-android.ts). See docs/ops/release-flow.md for the two flows and docs/ops/git-release.md
// for the one-time secrets setup.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
];

export type ReleaseArgs =
  | { mode: "local"; skipPreflight: boolean; allowDebugSigning: boolean; android: boolean; unsigned: boolean }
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

  // v0.28.3: refused, not ignored. `bun run release --local 0.12.3` silently built
  // 0.12.2 — the committed version — because only --git/--all read a version argument.
  // A release command that accepts a version and quietly cuts a different one is the
  // worst shape available, so a bare version beside --local is now an error naming the
  // command that would have worked.
  if (local) {
    const stray = argv.find((a) => /^v?\d+\.\d+\.\d+$/.test(a));
    if (stray) {
      throw new Error(
        `--local takes no version (got "${stray}"): it builds whatever is committed. ` +
          `Run 'bun run bump ${stray.replace(/^v/, "")}' first, or use 'bun run release --git ${stray.replace(/^v/, "")}'.`,
      );
    }
  }

  const skipPreflight = argv.includes("--skip-preflight");
  const allowDebugSigning = argv.includes("--allow-debug-signing");
  const unsigned = argv.includes("--unsigned");
  const forceAndroid = argv.includes("--android");
  const refuseAndroid = argv.includes("--no-android");
  if (forceAndroid && refuseAndroid) throw new Error("Pass at most one of --android and --no-android.");

  if (local) {
    /*
      Still off by default on Windows, but for a different reason than before, and the
      difference matters. It used to be off because a native `assembleRelease` here is
      *impossible* (CMake object-path limit, lightningcss — docs/ops/git-release.md, "Why
      Android builds on CI"), so `--android` on Windows forced an attempt at something
      that could only fail.

      v0.28.3: `--android` on Windows now hands off to WSL2 via `scripts/local-android.ps1`,
      the same script `local-release.ps1` drives, so the flag finally does what it says.
      It stays opt-in only because of cost, not capability: the WSL build takes 20-40
      minutes against the desktop installer's ~80 seconds, and a bare
      `bun run release --local` should not silently become a forty-minute command.

      Elsewhere (WSL2, CI, Linux) it stays on by default — there, this is simply the
      right command to run.
    */
    const android = forceAndroid || (!refuseAndroid && platform !== "win32");
    return { mode: "local", skipPreflight, allowDebugSigning, android, unsigned };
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
  if (unsigned) throw new Error("--unsigned is local-only: an unsigned build has no .sig, so latest.json cannot be assembled and no installed copy could ever update to it.");
  if (forceAndroid || refuseAndroid) throw new Error("--android/--no-android are local-only: release.yml always builds the APK from the tag.");

  return git ? { mode: "git", version } : { mode: "all", version };
}

/** Spawns `cmd` with stdio inherited (live build output), returns its exit code. */
export function runInherit(cmd: string[], cwd: string, env?: Record<string, string>): number {
  const proc = Bun.spawnSync(cmd, {
    cwd,
    stdout: "inherit",
    stderr: "inherit",
    stdin: "inherit",
    ...(env ? { env: { ...process.env, ...env } } : {}),
  });
  return proc.exitCode ?? 1;
}

/** The two variables `tauri build` needs to produce an updater `.sig`. */
export type SigningEnv = {
  TAURI_SIGNING_PRIVATE_KEY: string;
  TAURI_SIGNING_PRIVATE_KEY_PASSWORD: string;
};

/**
 * The updater signing key, from the environment or from `scripts/release.secrets.ps1`.
 *
 * v0.28.3. `bun run release --local` could not produce a signed build: the secrets file
 * is PowerShell, and only `local-release.ps1` ever read it (it sets these two variables
 * at its line 48 and clears them afterwards). The TS path set no environment at all, so
 * `tauri build` found the public key in `tauri.conf.json`, no private key, and failed —
 * **sixty seconds after a successful compile**, which is the expensive place to learn it.
 * `releases-master.md` mode A lists `bun run release --local` as the wrapper, so the one
 * documented one-command path was the one that could not sign.
 *
 * Order matters. The environment wins, because that is how CI supplies it
 * (`release.yml` puts the key in the job's env from a GitHub secret) and a file on a
 * developer's disk must never silently override what CI was told to use.
 *
 * Returns null when neither source has it — the caller decides whether that is fatal,
 * because an unsigned build is legitimate for a smoke test and fatal for a release.
 */
export function loadSigningEnv(): SigningEnv | null {
  const fromEnv = process.env.TAURI_SIGNING_PRIVATE_KEY;
  if (fromEnv) {
    return {
      TAURI_SIGNING_PRIVATE_KEY: fromEnv,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ?? "",
    };
  }

  const secrets = join(ROOT, "scripts", "release.secrets.ps1");
  if (!existsSync(secrets) || process.platform !== "win32") return null;

  // Dot-source it rather than parsing it: the file is PowerShell and its values may use
  // $PSScriptRoot, so a regex over the text would be a second, worse implementation of
  // PowerShell. The delimiter keeps a password containing spaces intact.
  const probe = Bun.spawnSync(
    [
      "pwsh",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `. '${secrets}'; Write-Output "$DesktopKeyPath"; Write-Output '---'; Write-Output "$DesktopKeyPassword"`,
    ],
    { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
  );
  if (probe.exitCode !== 0) return null;

  const [keyPath, password] = probe.stdout.toString().split(/\r?\n---\r?\n/);
  if (!keyPath?.trim() || !existsSync(keyPath.trim())) return null;

  return {
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(keyPath.trim(), "utf-8"),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: (password ?? "").replace(/\r?\n$/, ""),
  };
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
 * v0.37.1 round 12 (ADR-0059; review of round 11, finding 8): the paired-update notice a release
 * published by hand carries, written to `releases/v{version}/release-notes.md` from
 * `scripts/release-sync-notice.md` — the words release.yml's `body` carries on a CI release and
 * `local-release.ps1` writes too. UTF-8 with no byte-order mark. Returns the file's path.
 */
export function writeReleaseNotes(releaseDir: string, root: string = ROOT): string {
  const notes = readFileSync(join(root, "scripts", "release-sync-notice.md"), "utf-8");
  mkdirSync(releaseDir, { recursive: true });
  const path = join(releaseDir, "release-notes.md");
  writeFileSync(path, notes, { encoding: "utf-8" });
  return path;
}

/**
 * The `gh release create` a local build prints for publishing it by hand: its assets (never the
 * notes file) and `--notes-file` with the paired-update notice above the generated notes. The
 * same command `local-release.ps1` prints and `docs/ops/releases-master.md` mode A lists.
 */
export function localPublishCommand(version: string, opts: { android: boolean; unsigned: boolean }): string {
  const dir = `releases\\v${version}`;
  const assets = [
    `${dir}\\Tesseract_${version}_x64-setup.exe`,
    ...(opts.android ? [`${dir}\\Tesseract_${version}_android.apk`] : []),
    ...(opts.unsigned ? [] : [`${dir}\\latest.json`]),
  ];
  return [`gh release create v${version}`, ...assets, `--notes-file ${dir}\\release-notes.md`, "--generate-notes"].join(" `\n  ");
}

/**
 * v0.30.12: where `tauri build` leaves the NSIS installer and its `.sig`. Cargo builds
 * into `CARGO_TARGET_DIR` when it is set, and a relative one counts from `src-tauri`,
 * where Tauri runs Cargo. This machine sets it for the user (`D:\cargo-target`), so
 * 0.14.2's installer was built there while this path still said `src-tauri/target`,
 * and the release stopped after a good build. CI sets nothing and builds in `target`.
 */
export function nsisBundleDir(env: Record<string, string | undefined> = process.env): string {
  const srcTauri = join(ROOT, "apps/desktop/src-tauri");
  const target = env.CARGO_TARGET_DIR ? resolve(srcTauri, env.CARGO_TARGET_DIR) : join(srcTauri, "target");
  return join(target, "release", "bundle", "nsis");
}

/**
 * v0.37 (review of 2026-12-09, S1): the gate's steps, in order. `downloads:check` asks every
 * model and runtime URL the apps download for an anonymous answer
 * (`scripts/check-download-urls.ts`), so a pin in a private repo (401) cannot ship.
 */
export const PREFLIGHT_STEPS = ["typecheck", "lint", "tokens:check", "brand:check", "downloads:check", "test"] as const;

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
 * release.yml refusing the tag, several hours earlier. The sixth, `downloads:check` (v0.37), needs
 * the network and runs only here: it is the release's own question ("can a phone download every
 * file we pin?"), not a property of the tree.
 */
export function preflight(skip: boolean) {
  if (skip) {
    console.log("Skipping preflight (--skip-preflight).\n");
    return;
  }

  for (const step of PREFLIGHT_STEPS) {
    console.log(`\nPreflight: bun run ${step} ...\n`);
    const code = runInherit(["bun", "run", step], ROOT);
    if (code !== 0) {
      const hint = step === "test" ? " — see docs/records/Errors_Test.md" : "";
      console.error(`\n${step} failed (exit ${code})${hint}. Nothing was built, committed or pushed.`);
      process.exit(code);
    }
  }
}
