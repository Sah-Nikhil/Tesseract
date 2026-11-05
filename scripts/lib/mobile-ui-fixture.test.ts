import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// The UI fixture replaces a phone's Vault with invented data and turns its network off.
// In a build someone relies on, that would look like lost notes and a dead sync. So the
// flag that enables it must reach only the test build, and the code only behind the flag.

const ROOT = join(import.meta.dir, "..", "..");
const FLAG = "EXPO_PUBLIC_UI_FIXTURE";
const read = (path: string) => readFileSync(join(ROOT, path), "utf-8");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

describe("v0_35 the mobile UI fixture stays out of real builds", () => {
  it("v0_35 no release path sets the flag", () => {
    const paths = [
      "apps/mobile/app.json",
      "apps/mobile/eas.json",
      "apps/mobile/app.config.ts",
      ...walk(join(ROOT, ".github")).map((p) => p.slice(ROOT.length + 1)),
    ];
    for (const path of paths) expect(`${path}: ${read(path).includes(FLAG)}`).toBe(`${path}: false`);
  });

  it("v0_35 only the root layout reaches the fixture, and only behind the flag", () => {
    const src = join(ROOT, "apps", "mobile", "src");
    const importers = walk(src)
      .filter((p) => /\.tsx?$/.test(p) && !p.includes(join("src", "mock")))
      .filter((p) => readFileSync(p, "utf-8").includes("mock/ui-fixture"))
      .map((p) => p.slice(src.length + 1).replaceAll("\\", "/"));
    expect(importers).toEqual(["app/_layout.tsx"]);

    const layout = read("apps/mobile/src/app/_layout.tsx");
    expect(layout).toContain(`const UI_FIXTURE = process.env.${FLAG} === '1';`);
    // A plain `import` would run the module in every build.
    expect(layout).not.toMatch(/^import .*mock\/ui-fixture/m);
    expect(layout).toMatch(/if \(UI_FIXTURE\) \{[\s\S]{0,200}?require\('@\/mock\/ui-fixture'\)/);
  });

  it("v0_35 the fixture build runs no background work", () => {
    const layout = read("apps/mobile/src/app/_layout.tsx");
    expect(layout).toContain("usePipelineForegroundTrigger(splashDone && !UI_FIXTURE)");
    expect(layout).toContain("useSyncTrigger(splashDone && !UI_FIXTURE)");
    expect(layout).toContain("useCommandChannel(splashDone && !UI_FIXTURE)");
  });

  it("v0_35 the fixture turns the network off before anything else", () => {
    const fixture = read("apps/mobile/src/mock/ui-fixture.ts");
    const body = fixture.slice(fixture.indexOf("export async function installUiFixture"));
    expect(body.indexOf("globalThis.fetch =")).toBeGreaterThan(-1);
    expect(body.indexOf("globalThis.fetch =")).toBeLessThan(body.indexOf("await seed("));
  });

  it("v0_35 the capture script refuses the real app in fixture mode", () => {
    const script = read("scripts/mobile-screens.ts");
    expect(script).toContain('if (FIXTURE && PACKAGE !== "com.v3sper.tesseract.test")');
  });
});
