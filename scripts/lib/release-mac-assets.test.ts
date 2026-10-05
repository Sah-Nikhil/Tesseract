import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.31.28: a static check, like `release-workflow-caches.test.ts`, because nothing can
// run release.yml locally and both faults below fail silently: the release still goes
// out, just without its Mac files. 0.14.0 and 0.15.0 shipped that way.
//
// 1. The Mac job uploads files from two folders (bundle/dmg, bundle/macos), so its
//    artifact keeps them as folders, and publish's `files: dist/*` takes files only.
//    publish must flatten dist/ before anything reads it.
// 2. createUpdaterArtifacts makes the Mac updater tarball (.app.tar.gz + .sig) from the
//    `app` bundle target only; with `dmg` alone it is never built and latest.json has
//    no darwin-aarch64 entry.

const ROOT = join(import.meta.dir, "..", "..");
const RELEASE = readFileSync(join(ROOT, ".github", "workflows", "release.yml"), "utf8");
const MAC_CONF = JSON.parse(
  readFileSync(join(ROOT, "apps", "desktop", "src-tauri", "tauri.macos.conf.json"), "utf8"),
);
const BASE_CONF = JSON.parse(readFileSync(join(ROOT, "apps", "desktop", "src-tauri", "tauri.conf.json"), "utf8"));

describe("v0_31_28 the Mac build reaches the release", () => {
  test("v0_31_28 publish flattens dist before it lists, builds latest.json or uploads", () => {
    const publish = RELEASE.slice(RELEASE.indexOf("\n  publish:"));
    const flatten = publish.indexOf("find dist -mindepth 2 -type f");
    expect(flatten).toBeGreaterThan(-1);
    expect(flatten).toBeLessThan(publish.indexOf("- run: ls -la dist"));
    expect(flatten).toBeLessThan(publish.indexOf("name: Generate updater latest.json"));
    expect(flatten).toBeLessThan(publish.indexOf("uses: softprops/action-gh-release"));
  });

  test("v0_31_28 the Mac build makes the app bundle the updater tarball comes from", () => {
    expect(BASE_CONF.bundle.createUpdaterArtifacts).toBe(true);
    expect(MAC_CONF.bundle.targets).toContain("app");
    expect(MAC_CONF.bundle.targets).toContain("dmg");
  });
});
