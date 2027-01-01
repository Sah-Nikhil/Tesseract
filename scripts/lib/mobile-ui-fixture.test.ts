import { describe, expect, it } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { crc32, inflateSync } from "node:zlib";

import { FIXTURE_IMAGES_BASE64 } from "../../apps/mobile/src/mock/ui-fixture-data";
import { inputTextCommand } from "./adb-input-text";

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

  it("its images are whole PNGs, so the seeded photos show", () => {
    for (const [name, base64] of Object.entries(FIXTURE_IMAGES_BASE64)) {
      const png = Buffer.from(base64, "base64");
      expect(png.subarray(0, 8).toString("latin1")).toBe("\x89PNG\r\n\x1a\n");
      const chunks: { type: string; data: Buffer }[] = [];
      for (let at = 8; at < png.length; ) {
        const end = at + 8 + png.readUInt32BE(at);
        expect([name, png.readUInt32BE(end)]).toEqual([name, crc32(png.subarray(at + 4, end))]);
        chunks.push({ type: png.toString("latin1", at + 4, at + 8), data: png.subarray(at + 8, end) });
        at = end + 4;
      }
      const header = chunks[0].data;
      const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[header[9]]!;
      const rowBytes = 1 + Math.ceil((header.readUInt32BE(0) * header[8] * channels) / 8);
      const pixels = inflateSync(Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data)));
      expect(pixels.length).toBeGreaterThan(0);
      expect(pixels.length).toBe(rowBytes * header.readUInt32BE(4));
      expect(chunks.at(-1)!.type).toBe("IEND");
    }
  });

  it("v0_35 the fixture build runs no background work", () => {
    const layout = read("apps/mobile/src/app/_layout.tsx");
    expect(layout).toContain("usePipelineForegroundTrigger(splashDone && !UI_FIXTURE)");
    expect(layout).toContain("useSyncTrigger(splashDone && !UI_FIXTURE)");
    expect(layout).toContain("useCommandChannel(splashDone && !UI_FIXTURE)");
    expect(layout).toContain("useAiSetupStart(splashDone && !UI_FIXTURE)");
    expect(layout).toContain("useHindiScriptRederive(queryClient, splashDone && !UI_FIXTURE)");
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

  it("v0_35 the fixture acts only in the test app, before it changes anything", () => {
    const fixture = read("apps/mobile/src/mock/ui-fixture.ts");
    expect(fixture).toContain("const TEST_PACKAGE_DIR = '/com.v3sper.tesseract.test/';");
    const body = fixture.slice(fixture.indexOf("export async function installUiFixture"));
    const guard = body.indexOf("Paths.document.uri.includes(TEST_PACKAGE_DIR)");
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(body.indexOf("globalThis.fetch ="));
    expect(guard).toBeLessThan(body.indexOf("await seed("));
  });

  it("v0_35 the fixture seeds only a blank test app, all or nothing", () => {
    const fixture = read("apps/mobile/src/mock/ui-fixture.ts");
    for (const table of ["objects", "collections", "tags"]) {
      expect(fixture).toContain(`(SELECT COUNT(*) FROM ${table})`);
    }
    const body = fixture.slice(fixture.indexOf("export async function installUiFixture"));
    const check = body.indexOf("if (!(await isBlank(db)) || (await loadPairing())) return;");
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(body.indexOf("await seed("));
    expect(check).toBeLessThan(body.indexOf("await savePairing("));
    const seed = fixture.slice(fixture.indexOf("async function seed("), fixture.indexOf("export async function installUiFixture"));
    expect(seed).toContain("await db.transaction(");
    expect(seed).not.toContain("await db.execute(");
  });

  it("v0_35 the build stops unless the APK really is the test app", () => {
    expect(read("scripts/build-ui-fixture-apk.sh")).toContain(`grep -q "applicationId 'com.v3sper.tesseract.test'"`);
  });

  it("v0_35 a word to type can't run a command on the phone", () => {
    for (const bad of ["$(pm clear com.v3sper.tesseract)", "`id`", "a;b", "a&b", "a|b", 'a"b', "a'b", "a\nb", "a\\b", ""]) {
      expect(() => inputTextCommand(bad)).toThrow();
    }
    expect(inputTextCommand("funding to study abroad")).toBe('input text "funding%sto%sstudy%sabroad"');
    expect(read("scripts/mobile-screens.ts")).toContain("shell(inputTextCommand(text));");
    expect(read("scripts/mobile-screens.ts")).not.toContain("input text ${");
  });

  it("v0_35 fixture mode refuses video, which can't be cropped before it reaches the PC", () => {
    expect(read("scripts/mobile-screens.ts")).toContain('if (FIXTURE && flag("video"))');
  });

  it("v0_35 the stay-awake setting goes back even when it was never set", () => {
    expect(read("scripts/mobile-screens.ts")).toContain("settings delete global stay_on_while_plugged_in");
  });
});
