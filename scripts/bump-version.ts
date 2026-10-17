#!/usr/bin/env bun
// Bumps Tesseract's single repo-wide version across every file that embeds it —
// desktop (package.json, tauri.conf.json, Cargo.toml, Cargo.lock) and mobile
// (package.json, app.json, android/app/build.gradle) — plus a derived Android
// versionCode. One version, one git tag, releases both apps.
// See docs/adr/0015-release-and-distribution.md for why.
//
// Until v0.32.2 it also rewrote expo-updates' runtime version in
// AndroidManifest.xml. OTA updates were removed then (ADR-0018, amended
// 2026-10-17), so the manifest no longer carries a version.
//
// Usage: bun run bump <major.minor.patch>   e.g. bun run bump 0.12.0
//
// versionCode = major*1_000_000 + minor*1_000 + patch (e.g. 0.12.0 -> 12000).
// Stateless and monotonic as long as semver only ascends (enforced below) —
// requires minor/patch < 1000, far below Play Store's 2.1B cap.

import { readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SCRIPT_DIR, "..");

const rawVersion = process.argv[2];
if (!rawVersion) {
  console.error("Usage: bun run bump <major.minor.patch>   e.g. bun run bump 0.12.0");
  process.exit(1);
}

const versionMatch = rawVersion.match(/^(\d+)\.(\d+)\.(\d+)$/);
if (!versionMatch) {
  console.error(`Invalid version "${rawVersion}" — expected major.minor.patch, e.g. 0.12.0`);
  process.exit(1);
}

const [major, minor, patch] = [versionMatch[1], versionMatch[2], versionMatch[3]].map(Number);
if (minor >= 1000 || patch >= 1000) {
  console.error("minor and patch must each be < 1000 (required by the versionCode encoding)");
  process.exit(1);
}

const newVersion = `${major}.${minor}.${patch}`;
const newVersionCode = major * 1_000_000 + minor * 1_000 + patch;

/** Replaces `pattern` in `relPath`, hard-failing unless it matches exactly once —
 * a silent double-match (or zero-match) would mean the anchor drifted. */
function replaceOnce(relPath: string, pattern: RegExp, replacement: string): string {
  const path = join(ROOT, relPath);
  const content = readFileSync(path, "utf-8");
  const globalPattern = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g");
  const matches = content.match(globalPattern);
  if (!matches || matches.length !== 1) {
    console.error(`${relPath}: expected exactly 1 match for /${pattern.source}/, found ${matches?.length ?? 0}`);
    process.exit(1);
  }
  const oldText = matches[0];
  writeFileSync(path, content.replace(globalPattern, replacement));
  return oldText;
}

// Monotonicity guard: refuse to bump to a versionCode that doesn't strictly
// increase (catches re-running the same version, or a version that sorts lower).
const gradlePath = join(ROOT, "apps/mobile/android/app/build.gradle");
const currentGradle = readFileSync(gradlePath, "utf-8");
const currentCodeMatch = currentGradle.match(/versionCode (\d+)/);
const currentVersionCode = currentCodeMatch ? Number(currentCodeMatch[1]) : 0;
if (newVersionCode <= currentVersionCode) {
  console.error(
    `versionCode ${newVersionCode} (from ${newVersion}) is not greater than the current ${currentVersionCode} — refusing to bump.`,
  );
  process.exit(1);
}

const rows: { file: string; old: string; next: string }[] = [];

const versionJsonPattern = /"version": "[^"]+"/;

rows.push({
  file: "apps/desktop/package.json",
  old: replaceOnce("apps/desktop/package.json", versionJsonPattern, `"version": "${newVersion}"`),
  next: `"version": "${newVersion}"`,
});

rows.push({
  file: "apps/desktop/src-tauri/tauri.conf.json",
  old: replaceOnce("apps/desktop/src-tauri/tauri.conf.json", versionJsonPattern, `"version": "${newVersion}"`),
  next: `"version": "${newVersion}"`,
});

rows.push({
  file: "apps/desktop/src-tauri/Cargo.toml",
  old: replaceOnce("apps/desktop/src-tauri/Cargo.toml", /^version = "[^"]+"$/m, `version = "${newVersion}"`),
  next: `version = "${newVersion}"`,
});

rows.push({
  file: "apps/desktop/src-tauri/Cargo.lock",
  // Cargo.lock is CRLF on Windows; capture the newline so we match \r\n or \n
  // and write back the same terminator instead of forcing a bare \n.
  old: replaceOnce(
    "apps/desktop/src-tauri/Cargo.lock",
    /name = "desktop"(\r?\n)version = "[^"]+"/,
    `name = "desktop"$1version = "${newVersion}"`,
  ),
  next: `name = "desktop"\\nversion = "${newVersion}"`,
});

rows.push({
  file: "apps/mobile/package.json",
  old: replaceOnce("apps/mobile/package.json", versionJsonPattern, `"version": "${newVersion}"`),
  next: `"version": "${newVersion}"`,
});

rows.push({
  file: "apps/mobile/app.json",
  old: replaceOnce("apps/mobile/app.json", versionJsonPattern, `"version": "${newVersion}"`),
  next: `"version": "${newVersion}"`,
});

rows.push({
  file: "apps/mobile/android/app/build.gradle",
  old: replaceOnce("apps/mobile/android/app/build.gradle", /versionCode \d+/, `versionCode ${newVersionCode}`),
  next: `versionCode ${newVersionCode}`,
});

rows.push({
  file: "apps/mobile/android/app/build.gradle",
  old: replaceOnce("apps/mobile/android/app/build.gradle", /versionName "[^"]+"/, `versionName "${newVersion}"`),
  next: `versionName "${newVersion}"`,
});

console.log(`Bumped to ${newVersion} (versionCode ${newVersionCode}):\n`);
for (const r of rows) {
  console.log(`  ${r.file}\n    ${r.old}  ->  ${r.next}`);
}

// Print the exact git commands to finish the release. CI (release.yml) triggers
// on the pushed tag, so this is the whole manual path: commit -> push -> tag -> push.
const tag = `v${newVersion}`;

let branch = "main";
let tagExists = false;
try {
  branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: ROOT }).toString().trim() || "main";
  // rev-parse succeeds (exit 0) only if the tag already exists locally.
  execSync(`git rev-parse -q --verify refs/tags/${tag}`, { cwd: ROOT, stdio: "ignore" });
  tagExists = true;
} catch {
  // not a git repo, or (for the tag check) the tag doesn't exist yet — the common case.
}

// `release --git` calls this script and then does all of the below itself, in an
// order that cannot race (it waits for a CI run to exist on the commit before
// pushing the tag — release.yml refuses a tag whose commit never ran CI). These
// commands stay printed because they are the recovery path when it dies partway.
console.log(`\nNext: 'bun run release --git ${newVersion}' does the rest.`);
console.log(`Or, to finish by hand — and note the tag must be pushed AFTER ci.yml`);
console.log(`has started on the commit, not with it:\n`);
console.log(`  git add -A`);
console.log(`  git commit -m "Release ${tag}"`);
console.log(`  git push origin ${branch}`);
if (tagExists) {
  console.log(`  git tag -f -a ${tag} -m "Release ${tag}"   # tag already exists — moving it`);
  console.log(`  git push origin ${tag} --force`);
  console.log(
    `\n  NOTE: ${tag} already exists. Force-moving it re-triggers CI; if a GitHub Release`,
  );
  console.log(`  for ${tag} was already created, delete that release first so CI can recreate it.`);
} else {
  console.log(`  git tag -a ${tag} -m "Release ${tag}"`);
  console.log(`  git push origin ${tag}`);
}
console.log(`\nPushing the tag is what kicks off .github/workflows/release.yml.`);
