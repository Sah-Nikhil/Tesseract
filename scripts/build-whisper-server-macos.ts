#!/usr/bin/env bun
/**
 * Compile `whisper-server` for Apple Silicon. whisper.cpp publishes Windows and Linux
 * servers and an iOS/macOS framework, but no macOS server, so the Mac app carries one built
 * here (docs/plans/macos-port.md, D4).
 *
 * The result is one file with Metal's shaders inside it and no library outside macOS, at
 * `apps/desktop/src-tauri/binaries/whisper-server-aarch64-apple-darwin` (gitignored). A dev
 * build finds it there; `tauri.bundle.macos.conf.json` puts it in the app. That config is
 * passed only when bundling, because a missing external binary fails every cargo build.
 *
 * Usage: `bun run whisper:macos`. Needs git, CMake and Xcode's command line tools.
 */

import { existsSync, mkdirSync, copyFileSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";
import { WHISPER_CPP } from "./lib/third-party-notices";

const ROOT = resolve(import.meta.dir, "..");
const TAURI = join(ROOT, "apps/desktop/src-tauri");
/** Not under `src-tauri/target`: `bun test apps/desktop/src` matches that path too, and whisper.cpp has tests. */
const WORK = join(ROOT, "tmp/whisper-server-macos");
const SRC = join(WORK, "src");
const BUILD = join(WORK, "build");
const OUT = join(TAURI, "binaries/whisper-server-aarch64-apple-darwin");

/** Same as `minimumSystemVersion` in `tauri.macos.conf.json`; llama.cpp's Mac build needs it too. */
const MIN_MACOS = "13.3";

function run(cmd: string[], cwd = ROOT): string {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) {
    throw new Error(`${cmd.join(" ")} failed (${p.exitCode}):\n${p.stdout.toString().slice(-2000)}${p.stderr.toString().slice(-2000)}`);
  }
  return p.stdout.toString();
}

export function buildWhisperServer(): string {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("whisper-server for the Mac app is built on an Apple Silicon Mac");
  }
  if (!existsSync(join(SRC, ".git"))) {
    mkdirSync(SRC, { recursive: true });
    run(["git", "init", "-q"], SRC);
  }
  const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: SRC }).stdout.toString().trim();
  if (head !== WHISPER_CPP.commit) {
    // By commit, not by tag: a tag can be moved.
    run(["git", "fetch", "-q", "--depth", "1", "https://github.com/ggml-org/whisper.cpp.git", WHISPER_CPP.commit], SRC);
    run(["git", "checkout", "-q", "--force", "FETCH_HEAD"], SRC);
  }

  run([
    "cmake", "-S", SRC, "-B", BUILD,
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_OSX_ARCHITECTURES=arm64",
    `-DCMAKE_OSX_DEPLOYMENT_TARGET=${MIN_MACOS}`,
    "-DBUILD_SHARED_LIBS=OFF",
    // Any Apple Silicon Mac, not just the one that builds it.
    "-DGGML_NATIVE=OFF",
    // Homebrew's libomp would become a library the user doesn't have.
    "-DGGML_OPENMP=OFF",
    "-DGGML_METAL=ON",
    "-DGGML_METAL_EMBED_LIBRARY=ON",
    "-DWHISPER_BUILD_TESTS=OFF",
  ]);
  run(["cmake", "--build", BUILD, "--target", "whisper-server", "-j", "4"]);

  const built = join(BUILD, "bin/whisper-server");
  const foreign = run(["otool", "-L", built])
    .split("\n")
    .slice(1)
    .map((l) => l.trim().split(" ")[0]!)
    .filter((l) => l && !l.startsWith("/usr/lib/") && !l.startsWith("/System/Library/"));
  if (foreign.length > 0) throw new Error(`whisper-server needs libraries a user's Mac won't have: ${foreign.join(", ")}`);

  mkdirSync(join(TAURI, "binaries"), { recursive: true });
  copyFileSync(built, OUT);
  chmodSync(OUT, 0o755);
  // Apple Silicon refuses to run a file with a broken signature. Tauri signs it again.
  run(["codesign", "--force", "--sign", "-", OUT]);
  return OUT;
}

if (import.meta.main) console.log(`whisper-server ${WHISPER_CPP.tag}: ${buildWhisperServer()}`);
