#!/usr/bin/env bun
// Builds the signed Android release APK (local Gradle, no EAS) and copies it into
// releases/v{version}/. See docs/ops/git-release.md for one-time keystore setup and the
// full release flow.
//
// Usage: bun run release:android [--skip-preflight] [--allow-debug-signing]

import { readFileSync, mkdirSync, copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { ROOT, runInherit, preflight, writeChecksum } from "./lib/release-utils";

const args = process.argv.slice(2);
const skipPreflight = args.includes("--skip-preflight");
const allowDebugSigning = args.includes("--allow-debug-signing");

preflight(skipPreflight);

const keystorePropsPath = join(ROOT, "apps/mobile/android/keystore.properties");
if (!existsSync(keystorePropsPath) && !allowDebugSigning) {
  console.error(
    "apps/mobile/android/keystore.properties not found — release build would be DEBUG-signed (not distributable).\n" +
      "See docs/ops/git-release.md to generate a release keystore, or pass --allow-debug-signing to build anyway.",
  );
  process.exit(1);
}

if (!Bun.which("node")) {
  console.error("node not found on PATH — required by android/app/build.gradle's react {} block (JS bundling via Gradle).");
  process.exit(1);
}

const androidDir = join(ROOT, "apps/mobile/android");
const gradlewPath = join(androidDir, process.platform === "win32" ? "gradlew.bat" : "gradlew");

console.log("\nBuilding Android release APK (gradlew assembleRelease)...\n");
const buildCode = runInherit([gradlewPath, "assembleRelease"], androidDir);
if (buildCode !== 0) {
  console.error(`assembleRelease failed (exit ${buildCode})`);
  process.exit(buildCode);
}

const appJson = JSON.parse(readFileSync(join(ROOT, "apps/mobile/app.json"), "utf-8"));
const version = appJson.expo.version as string;

const apkPath = join(androidDir, "app/build/outputs/apk/release/app-release.apk");
if (!existsSync(apkPath)) {
  console.error(`Expected APK not found at ${apkPath}`);
  process.exit(1);
}

const releaseDir = join(ROOT, "releases", `v${version}`);
mkdirSync(releaseDir, { recursive: true });
const destName = `Tesseract_${version}_android.apk`;
const dest = join(releaseDir, destName);
copyFileSync(apkPath, dest);

// Its own filename, not SHA256SUMS.txt: the desktop installer's sums file already
// takes that name in the same directory, and release.yml flattens every artifact
// into one folder before publishing, where a shared name would overwrite.
// A sideloaded APK has no store vouching for it, so this is the only check a
// person can make before installing.
const hash = writeChecksum(dest, join(releaseDir, "SHA256SUMS-android.txt"), destName);

console.log(`\nAndroid APK ready: releases/v${version}/${destName}`);
console.log(`SHA-256: ${hash}`);
console.log(`  recorded in releases/v${version}/SHA256SUMS-android.txt`);
if (!existsSync(keystorePropsPath)) {
  console.log("WARNING: this APK is DEBUG-signed (--allow-debug-signing) — do not distribute.");
}
