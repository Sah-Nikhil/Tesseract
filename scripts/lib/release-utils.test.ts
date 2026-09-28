import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { BUMP_COMMIT_FILES, ROOT, nsisBundleDir, parseReleaseArgs, writeChecksum } from "./release-utils";

describe("v0_30_12 nsisBundleDir", () => {
  const nsis = (target: string) => join(target, "release", "bundle", "nsis");

  test("v0_30_12 with no CARGO_TARGET_DIR the installer is under src-tauri/target", () => {
    expect(nsisBundleDir({})).toBe(nsis(join(ROOT, "apps/desktop/src-tauri/target")));
  });

  test("v0_30_12 an absolute CARGO_TARGET_DIR is where the installer is", () => {
    const elsewhere = resolve(tmpdir(), "cargo-target");
    expect(nsisBundleDir({ CARGO_TARGET_DIR: elsewhere })).toBe(nsis(elsewhere));
  });

  test("v0_30_12 a relative CARGO_TARGET_DIR counts from src-tauri", () => {
    expect(nsisBundleDir({ CARGO_TARGET_DIR: "../../../build" })).toBe(nsis(join(ROOT, "build")));
  });
});

describe("v0_27 parseReleaseArgs", () => {
  test("v0_27 --local builds here and may skip preflight or debug-sign", () => {
    expect(parseReleaseArgs(["--local"], "linux")).toEqual({
      mode: "local",
      skipPreflight: false,
      allowDebugSigning: false,
      android: true,
      unsigned: false,
    });
    expect(parseReleaseArgs(["--local", "--skip-preflight", "--allow-debug-signing"], "linux")).toEqual({
      mode: "local",
      skipPreflight: true,
      allowDebugSigning: true,
      android: true,
      unsigned: false,
    });
  });

  /**
   * v0.28.3. `--unsigned` is the escape hatch for a smoke-test build on a machine with
   * no updater key. It is local-only for the same reason `--allow-debug-signing` is:
   * without a `.sig` there is no `latest.json`, so nothing an installed copy could ever
   * update to — a publishing mode that accepted it would produce a release no one can
   * receive (ADR-0018).
   */
  /**
   * The bug that prompted this: `bun run release --local 0.12.3` built **0.12.2**, the
   * committed version, and said so only in a compile line nobody reads. A release
   * command that accepts a version and quietly cuts a different one is the worst
   * available shape, so it is refused and the error names the command that would work.
   */
  test("v0_28_3 --local refuses a version instead of silently ignoring it", () => {
    expect(() => parseReleaseArgs(["--local", "0.12.3"], "win32")).toThrow(/--local takes no version/);
    expect(() => parseReleaseArgs(["--local", "v0.12.3"], "win32")).toThrow(/bump 0\.12\.3/);
    // The suggestion must be actionable, not just a complaint.
    expect(() => parseReleaseArgs(["--local", "0.12.3"], "win32")).toThrow(/release --git 0\.12\.3/);
    // A bare --local is still fine, and so are its own flags.
    expect(parseReleaseArgs(["--local", "--no-android"], "win32")).toMatchObject({ mode: "local" });
  });

  /**
   * v0.28.3 changed what `--android` *means* on Windows rather than when it applies.
   * It used to force a native assembleRelease that cannot work here; it now hands off
   * to WSL2 (scripts/local-android.ps1). It stays opt-in on Windows purely on cost —
   * 20-40 minutes against the installer's ~80 seconds — so a bare --local must not
   * quietly become a forty-minute command.
   */
  test("v0_28_3 --android is opt-in on Windows and default elsewhere", () => {
    expect(parseReleaseArgs(["--local"], "win32")).toMatchObject({ android: false });
    expect(parseReleaseArgs(["--local", "--android"], "win32")).toMatchObject({ android: true });
    expect(parseReleaseArgs(["--local"], "linux")).toMatchObject({ android: true });
    expect(parseReleaseArgs(["--local", "--no-android"], "linux")).toMatchObject({ android: false });
  });

  test("v0_28_3 --unsigned is local-only", () => {
    expect(parseReleaseArgs(["--local", "--unsigned"], "win32")).toMatchObject({
      mode: "local",
      unsigned: true,
    });
    expect(() => parseReleaseArgs(["--git", "0.12.3", "--unsigned"], "win32")).toThrow(/local-only/);
    expect(() => parseReleaseArgs(["--all", "0.12.3", "--unsigned"], "win32")).toThrow(/local-only/);
  });

  /**
   * The rule this encodes is not a preference: a Windows host CANNOT run
   * assembleRelease (CMake object-path limit, lightningcss — docs/ops/git-release.md), so
   * the old unconditional Android step could only ever fail there.
   */
  test("v0_27 --local skips Android on Windows and builds it elsewhere", () => {
    const androidOf = (argv: string[], platform: string) => {
      const args = parseReleaseArgs(argv, platform);
      if (args.mode !== "local") throw new Error("expected local");
      return args.android;
    };

    expect(androidOf(["--local"], "win32")).toBe(false);
    expect(androidOf(["--local"], "linux")).toBe(true);
    expect(androidOf(["--local"], "darwin")).toBe(true);
    // Both overrides beat the platform default, in both directions.
    expect(androidOf(["--local", "--android"], "win32")).toBe(true);
    expect(androidOf(["--local", "--no-android"], "linux")).toBe(false);
    expect(() => parseReleaseArgs(["--local", "--android", "--no-android"], "linux")).toThrow("at most one");
  });

  test("v0_27 --git needs a major.minor.patch version", () => {
    expect(parseReleaseArgs(["--git", "0.9.6"])).toEqual({ mode: "git", version: "0.9.6" });
    expect(() => parseReleaseArgs(["--git"])).toThrow("version");
    // The tag carries the `v`, the argument does not — passing the tag would
    // produce `vv0.9.6` everywhere the script builds one.
    expect(() => parseReleaseArgs(["--git", "v0.9.6"])).toThrow("version");
    expect(() => parseReleaseArgs(["--git", "0.9"])).toThrow("version");
  });

  test("v0_27 --git refuses every local-only flag", () => {
    expect(() => parseReleaseArgs(["--git", "0.9.6", "--skip-preflight"])).toThrow("preflight");
    expect(() => parseReleaseArgs(["--git", "0.9.6", "--allow-debug-signing"])).toThrow("debug-signed");
    expect(() => parseReleaseArgs(["--git", "0.9.6", "--no-android"])).toThrow("local-only");
    expect(() => parseReleaseArgs(["--git", "0.9.6", "--android"])).toThrow("local-only");
  });

  /** A command that can push must never run by default. */
  test("v0_27 no mode, or more than one, is refused", () => {
    expect(() => parseReleaseArgs([])).toThrow("exactly one");
    expect(() => parseReleaseArgs(["--local", "--git", "0.9.6"])).toThrow("exactly one");
    expect(() => parseReleaseArgs(["--git", "0.9.6", "--all", "0.9.6"])).toThrow("exactly one");
    expect(() => parseReleaseArgs(["--local", "--all", "0.9.6"])).toThrow("exactly one");
  });

  /**
   * `--all` is `--git` plus a local build, so it inherits every one of --git's
   * refusals rather than being a softer alias for it.
   */
  test("v0_27_1 --all takes a version and refuses the local-only flags", () => {
    expect(parseReleaseArgs(["--all", "0.9.6"])).toEqual({ mode: "all", version: "0.9.6" });
    expect(() => parseReleaseArgs(["--all"])).toThrow("--all needs a version");
    expect(() => parseReleaseArgs(["--all", "v0.9.6"])).toThrow("--all needs a version");
    expect(() => parseReleaseArgs(["--all", "0.9.6", "--skip-preflight"])).toThrow("preflight");
    expect(() => parseReleaseArgs(["--all", "0.9.6", "--allow-debug-signing"])).toThrow("debug-signed");
    expect(() => parseReleaseArgs(["--all", "0.9.6", "--no-android"])).toThrow("local-only");
  });

  /** The error names the flag the caller actually typed, not the other one. */
  test("v0_27_1 a bad version is reported against its own flag", () => {
    expect(() => parseReleaseArgs(["--git"])).toThrow("--git needs a version");
    expect(() => parseReleaseArgs(["--all"])).toThrow("--all needs a version");
  });
});

describe("v0_27 writeChecksum", () => {
  test("v0_27 writes sha256sum format: digest, two spaces, name", () => {
    const dir = mkdtempSync(join(tmpdir(), "tesseract-sums-"));
    const artefact = join(dir, "Tesseract_9.9.9_x64-setup.exe");
    writeFileSync(artefact, "installer bytes");
    const sums = join(dir, "SHA256SUMS.txt");

    const digest = writeChecksum(artefact, sums, "Tesseract_9.9.9_x64-setup.exe");

    // Two spaces exactly: one space is BSD format and `sha256sum -c` rejects it.
    expect(readFileSync(sums, "utf-8")).toBe(`${digest}  Tesseract_9.9.9_x64-setup.exe\n`);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("v0_27_1 PowerShell scripts survive both editions", () => {
  const scriptsDir = join(import.meta.dir, "..");
  const ps1 = readdirSync(scriptsDir).filter((f) => f.endsWith(".ps1"));

  /**
   * Windows PowerShell 5.1 reads a .ps1 with no byte-order mark as ANSI, so any
   * non-ASCII character in it decodes to mojibake. In local-release.ps1 the em
   * dashes inside its own error strings were enough to stop the file parsing —
   * three errors, the first "The string is missing the terminator: '", none of
   * them near the real problem. pwsh 7 parsed the identical file with zero.
   *
   * The repo is written for pwsh and `release --all` now pins it, but these
   * scripts are also run by hand, and a file that only parses under one shell is
   * a trap. A BOM makes both editions read it as UTF-8.
   */
  test("v0_27_1 a .ps1 with non-ASCII carries a UTF-8 BOM", () => {
    expect(ps1.length).toBeGreaterThan(0);
    for (const name of ps1) {
      const bytes = readFileSync(join(scriptsDir, name));
      if (!bytes.some((b) => b > 127)) continue;
      const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
      expect(`${name}: ${bom ? "has BOM" : "non-ASCII with NO BOM"}`).toBe(`${name}: has BOM`);
    }
  });

  /** 5.1 is not a substitute, so the spawn must not quietly fall back to it. */
  test("v0_27_1 release.ts spawns pwsh, never bare powershell", () => {
    const source = readFileSync(join(scriptsDir, "release.ts"), "utf-8");
    expect(source).toContain('"pwsh"');
    expect(source).not.toContain('"powershell"');
  });
});

describe("v0_27 BUMP_COMMIT_FILES", () => {
  /**
   * Non-vacuity guard for the list itself. `release --git` both decides the tree
   * is clean and stages the bump from this array, so a file that bump-version.ts
   * writes and this forgets is committed by neither — the release would carry a
   * version that only some of the files agree on. Reading the real script keeps
   * the two in step without duplicating the paths by hand.
   */
  test("v0_27 lists every file bump-version.ts rewrites", () => {
    const bump = readFileSync(join(import.meta.dir, "..", "bump-version.ts"), "utf-8");
    const written = new Set(
      [...bump.matchAll(/replaceOnce\(\s*"([^"]+)"/g)].map((m) => m[1]),
    );
    for (const file of written) expect(BUMP_COMMIT_FILES).toContain(file);
    // And nothing in the list that the bump does not touch.
    for (const file of BUMP_COMMIT_FILES) expect(written.has(file)).toBe(true);
  });
});
