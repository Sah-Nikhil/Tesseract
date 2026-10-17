import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// v0.32.2 (ADR-0018, amended 2026-10-17): the phone takes updates only as an APK
// signed with the release keystore. OTA JavaScript updates through expo-updates /
// EAS Update were removed because nothing checked who published a bundle, and the
// phone's JS is what pairs and decides which desktop to trust. Bringing OTA back
// takes any one of these: the dependency, an import, the committed manifest's
// `expo.modules.updates.*` entries (android/ is committed and hand-patched, so
// autolinking does not remove them), app.json's `updates` / `runtimeVersion`, or a
// publish step. Each is checked here so none of them returns quietly.

const ROOT = join(import.meta.dir, "..", "..");
const MOBILE = join(ROOT, "apps", "mobile");
const read = (path: string) => readFileSync(path, "utf8");

/** Every file under `dir` whose name ends in one of `exts`, skipping build output. */
function filesUnder(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "build" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(path);
  }
  return out;
}

const EAS_UPDATE = /\beas(-cli)?(@\S+)?\s+update\b/;

describe("v0_32_2 the phone has no OTA updater", () => {
  test("v0_32_2 apps/mobile/package.json does not depend on expo-updates", () => {
    const pkg = JSON.parse(read(join(MOBILE, "package.json"))) as Record<string, Record<string, string> | undefined>;
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      expect(Object.keys(pkg[field] ?? {})).not.toContain("expo-updates");
    }
  });

  test("v0_32_2 no mobile source file imports expo-updates", () => {
    const sources = [
      ...filesUnder(join(MOBILE, "src"), [".ts", ".tsx", ".js", ".jsx"]),
      ...filesUnder(join(MOBILE, "modules"), [".ts", ".tsx", ".js", ".jsx"]),
      join(MOBILE, "app.config.ts"),
    ];
    expect(sources.length).toBeGreaterThan(50);
    const importing = sources.filter((path) => /['"]expo-updates(\/[^'"]*)?['"]/.test(read(path)));
    expect(importing).toEqual([]);
  });

  test("v0_32_2 the committed manifest has no expo.modules.updates entry", () => {
    const manifest = read(join(MOBILE, "android", "app", "src", "main", "AndroidManifest.xml"));
    expect(manifest).toContain("<application");
    expect(manifest).not.toContain("expo.modules.updates.");
  });

  test("v0_32_2 app.json has no updates block and no runtimeVersion", () => {
    const { expo } = JSON.parse(read(join(MOBILE, "app.json"))) as { expo: Record<string, unknown> };
    expect(expo.version).toBeDefined();
    expect(Object.keys(expo)).not.toContain("updates");
    expect(Object.keys(expo)).not.toContain("runtimeVersion");
  });

  test("v0_32_2 no workflow or script publishes an EAS update", () => {
    const files = [
      ...filesUnder(join(ROOT, ".github"), [".yml", ".yaml"]),
      ...filesUnder(join(ROOT, "scripts"), [".ts", ".sh", ".ps1"]).filter((path) => !path.endsWith(".test.ts")),
    ];
    expect(files.some((path) => path.endsWith("release.yml"))).toBe(true);
    const publishing = files.filter((path) => EAS_UPDATE.test(read(path)));
    expect(publishing).toEqual([]);
  });

  test("v0_32_2 no package.json script publishes an EAS update", () => {
    const packages = [ROOT, MOBILE, join(ROOT, "apps", "desktop"), join(ROOT, "packages", "shared"), join(ROOT, "brand")];
    const publishing: string[] = [];
    for (const dir of packages) {
      const { scripts } = JSON.parse(read(join(dir, "package.json"))) as { scripts?: Record<string, string> };
      for (const [name, command] of Object.entries(scripts ?? {})) {
        if (EAS_UPDATE.test(command)) publishing.push(`${join(dir, "package.json")} scripts.${name}`);
      }
    }
    expect(publishing).toEqual([]);
  });
});
