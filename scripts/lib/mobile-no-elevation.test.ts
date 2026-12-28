import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// v0.31.32: a glow or shadow on the phone is a `boxShadow` (`glow` / `castShadow` in
// `lib/color.ts`), never `elevation`. On Android only `elevation` draws the old iOS
// `shadow*` props, and it casts from the view's outline, which stayed a rectangle even
// with a numeric `borderRadius`: a pale square behind the round Send button (v0.30.10).
// v0.30.10 converted three views and left six, because a rule written only in a
// CLAUDE.md gets broken; this scan makes it a failing test. It also rejects the lone
// `shadow*` keys, which draw nothing on Android once `elevation` is gone.
//
// Not matched: a variant prop (`<Surface elevation="floating">`, `elevation={...}`),
// the prop's type (`elevation?: SurfaceElevation`), a destructured default
// (`elevation = 'raised'`), or anything in a comment. If a style key is truly needed,
// put `// elevation-ok: <why>` on its line or the line above.

const SRC = join(import.meta.dir, "..", "..", "apps", "mobile", "src");

const STYLE_KEY = /\b(?:elevation|shadowColor|shadowOffset|shadowOpacity|shadowRadius)["']?\s*:/;
const ESCAPE = /\/\/\s*elevation-ok\b/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** `source` with every `/* *\/` block blanked out, newlines kept so line numbers hold. */
function blankBlockComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

/** The `line:text` of each shadow/elevation style key in `source` not under an escape. */
function findShadowKeys(source: string): string[] {
  const raw = source.split("\n");
  const code = blankBlockComments(source).split("\n");
  const found: string[] = [];
  code.forEach((line, i) => {
    const live = line.replace(/(^|\s)\/\/.*$/, "$1");
    if (!STYLE_KEY.test(live)) return;
    if (ESCAPE.test(raw[i]) || (i > 0 && ESCAPE.test(raw[i - 1]))) return;
    found.push(`${i + 1}: ${raw[i].trim()}`);
  });
  return found;
}

describe("v0_31_32 findShadowKeys", () => {
  test("v0_31_32 flags elevation and the shadow* style keys", () => {
    expect(findShadowKeys("style={{ elevation: 4 }}")).toHaveLength(1);
    expect(findShadowKeys("const s = { shadowColor: c,\n shadowRadius: 6 };")).toHaveLength(2);
    expect(findShadowKeys("{ 'elevation': 2 }")).toHaveLength(1);
    expect(findShadowKeys("elevation : focused ? 6 : 0,")).toHaveLength(1);
  });

  test("v0_31_32 leaves a variant prop, its type, a default and comments alone", () => {
    expect(findShadowKeys('<Surface elevation="floating">')).toEqual([]);
    expect(findShadowKeys("<Surface elevation={big ? 'floating' : 'raised'}>")).toEqual([]);
    expect(findShadowKeys("  elevation?: SurfaceElevation;")).toEqual([]);
    expect(findShadowKeys("  elevation = 'raised',")).toEqual([]);
    expect(findShadowKeys("// never elevation: it casts a square")).toEqual([]);
    expect(findShadowKeys("/* shadowColor: x,\n   elevation: 4 */")).toEqual([]);
    expect(findShadowKeys("const a = 1; // elevation: 4")).toEqual([]);
    expect(findShadowKeys("textShadowColor: c,")).toEqual([]);
  });

  test("v0_31_32 honours // elevation-ok on the line or the line above", () => {
    expect(findShadowKeys("elevation: 2, // elevation-ok: a native sheet")).toEqual([]);
    expect(findShadowKeys("// elevation-ok: a native sheet\nelevation: 2,")).toEqual([]);
    expect(findShadowKeys("// elevation-ok: a native sheet\n\nelevation: 2,")).toHaveLength(1);
  });
});

describe("v0_31_32 the phone never glows with elevation", () => {
  const files = sourceFiles(SRC);

  test("v0_31_32 the scan sees the files that were converted", () => {
    const rels = files.map((f) => relative(SRC, f).replaceAll("\\", "/"));
    for (const f of [
      "components/ui/surface.tsx",
      "components/ui/segmented.tsx",
      "components/ui/tab-plate.tsx",
      "components/capture/recording-strip.tsx",
      "app/pairing.tsx",
      "app/search.tsx",
      "app/(tabs)/vault/timeline.tsx",
    ]) {
      expect(rels).toContain(f);
    }
  });

  test("v0_31_32 no file under apps/mobile/src has an elevation or shadow* style key", () => {
    const offenders = files.flatMap((file) =>
      findShadowKeys(readFileSync(file, "utf8")).map(
        (hit) => `${relative(SRC, file).replaceAll("\\", "/")}:${hit}`,
      ),
    );
    expect(offenders).toEqual([]);
  });
});
