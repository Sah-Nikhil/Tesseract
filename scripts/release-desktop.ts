#!/usr/bin/env bun
// Builds the Windows desktop installer (Tauri NSIS bundle, see tauri.conf.json's
// bundle.targets) and copies it into releases/v{version}/. See git-release.md for
// the full release flow.
//
// Usage: bun run release:desktop [--skip-preflight]

import { readFileSync, mkdirSync, copyFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { ROOT, runInherit, preflight } from "./lib/release-utils";

const skipPreflight = process.argv.includes("--skip-preflight");

preflight(skipPreflight);

console.log("\nBuilding desktop installer (bun --cwd apps/desktop run tauri build)...");
console.log("Note: first build fetches onnxruntime binaries at build time (ort crate) — needs network.\n");

const buildCode = runInherit(["bun", "--cwd=apps/desktop", "run", "tauri", "build"], ROOT);
if (buildCode !== 0) {
  console.error(`tauri build failed (exit ${buildCode})`);
  process.exit(buildCode);
}

const tauriConf = JSON.parse(readFileSync(join(ROOT, "apps/desktop/src-tauri/tauri.conf.json"), "utf-8"));
const version = tauriConf.version as string;

const nsisDir = join(ROOT, "apps/desktop/src-tauri/target/release/bundle/nsis");
// Match this build's version explicitly: the bundle dir accumulates every release
// ever built locally, and a bare "exactly one *-setup.exe" check both fails on the
// second local release and could copy an older installer if it sorted first.
const installerName = `Tesseract_${version}_x64-setup.exe`;
const installers = readdirSync(nsisDir).filter((f) => f === installerName);
if (installers.length !== 1) {
  const found = readdirSync(nsisDir).filter((f) => f.endsWith("-setup.exe"));
  console.error(`Expected ${installerName} in ${nsisDir}, found: ${found.join(", ") || "(none)"}`);
  process.exit(1);
}

const releaseDir = join(ROOT, "releases", `v${version}`);
mkdirSync(releaseDir, { recursive: true });
const destName = `Tesseract_${version}_x64-setup.exe`;
const dest = join(releaseDir, destName);
copyFileSync(join(nsisDir, installers[0]), dest);

const hash = createHash("sha256").update(readFileSync(dest)).digest("hex");
console.log(`\nDesktop installer ready: releases/v${version}/${destName}`);
console.log(`SHA-256: ${hash}`);
