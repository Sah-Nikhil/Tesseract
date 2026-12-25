#!/usr/bin/env bun
/**
 * Build the Mac app and its disk image on this Mac: `bun run build:macos`. Extra arguments go
 * to `tauri build`, e.g. `--bundles app`.
 *
 * The same build as release.yml's Mac job, without the updater files: those are signed with
 * the release key, which lives in GitHub and on the release machine only.
 */

import { join, resolve } from "node:path";
import { buildWhisperServer } from "./build-whisper-server-macos";

const APP = join(resolve(import.meta.dir, ".."), "apps/desktop");

console.log(`whisper-server: ${buildWhisperServer()}`);
const build = Bun.spawnSync(
  [
    "bun", "run", "tauri", "build",
    "--target", "aarch64-apple-darwin",
    "--config", "src-tauri/tauri.bundle.conf.json",
    "--config", "src-tauri/tauri.bundle.macos.conf.json",
    "--config", JSON.stringify({ bundle: { createUpdaterArtifacts: false } }),
    ...process.argv.slice(2),
  ],
  { cwd: APP, stdio: ["inherit", "inherit", "inherit"] },
);
process.exit(build.exitCode ?? 1);
