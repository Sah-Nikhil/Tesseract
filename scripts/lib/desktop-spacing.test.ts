import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// v0.40: the sibling of `desktop-text-scale.test.ts`, for the space around the text.
//
// Padding, margins and gaps on the desktop are steps of Tailwind's rem scale: `px-4`, or
// `0.75rem` in plain CSS and inline styles. A pixel number is how the same kind of row came
// to be 6, 7, 8 and 10px apart on four screens. The steps each role uses are in
// `apps/desktop/CLAUDE.md` § Components and styling.

const ROOT = join(import.meta.dir, "..", "..", "apps", "desktop", "src");

/** By file and the exact text. */
const ALLOWED: { path: string; text: string; why: string }[] = [
  { path: "components/ui/tabs.tsx", text: "p-[3px]", why: "the track around a segmented control's 26px thumb" },
  { path: "lib/utils.ts", text: "p-[3px]", why: "the same track (`segmentedGroup`)" },
  { path: "styles/global.css", text: "margin-top: -2px", why: "centres the tick drawn inside a 15px checkbox" },
  { path: "components/audio-player.css", text: "margin-top: -3px", why: "centres the seek bar's 10px thumb on its 4px track" },
  {
    path: "screens/Notes.tsx",
    text: 'padding: "0 0.75rem 0 max(1.5rem, calc((100% - 660px) / 2))"',
    why: "lines the header up with the editor's 660px column",
  },
];

const PROPERTY = "(?:padding|margin|gap|rowGap|columnGap)(?:Top|Right|Bottom|Left|Inline|Block)?(?:Start|End)?";
// `p-[7px]`, `-mt-[3px]`, `gap-x-[5px]`, `space-y-[6px]`.
const UTILITY = /(?<![\w-])-?(?:[mp][trblxyse]?|gap(?:-[xy])?|space-[xy])-\[[^\]\s]*\dpx[^\]\s]*\]/g;
// `gap: 10`, `marginTop: open ? 4 : 8`, `padding: "6px 8px"`. Zero has no unit to get wrong.
const INLINE = new RegExp(`\\b${PROPERTY}\\s*:\\s*(?:-?(?!0\\b)\\d[\\d.]*|"[^"]*\\dpx[^"]*"|\`[^\`]*\\dpx[^\`]*\`|[^,"}\\n]*\\?[^,}\\n]*:\\s*-?\\d+)`, "g");
const CSS = /(?<![\w-])(?:padding|margin|gap|row-gap|column-gap)(?:-[\w-]+)?\s*:[^;}\n]*\dpx[^;}\n]*/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|css)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** Comments blanked out, line numbers kept. */
const withoutComments = (text: string, css: boolean) => {
  const blocks = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " "));
  return css ? blocks : blocks.replace(/(^|[^:])\/\/.*$/gm, "$1");
};

/** `file:line: text` for every padding, margin or gap in pixels. */
export function findPixelSpacing(files: { path: string; text: string }[]): string[] {
  const hits: string[] = [];
  for (const { path, text } of files) {
    const css = path.endsWith(".css");
    const code = withoutComments(text, css);
    for (const pattern of css ? [CSS] : [UTILITY, INLINE]) {
      for (const m of code.matchAll(pattern)) {
        const found = m[0].trim();
        if (ALLOWED.some((a) => a.path === path && a.text === found)) continue;
        hits.push(`${path}:${code.slice(0, m.index).split("\n").length}: ${found}`);
      }
    }
  }
  return hits;
}

const desktopSource = () =>
  sourceFiles(ROOT)
    .map((p) => ({ path: relative(ROOT, p).replaceAll("\\", "/"), text: readFileSync(p, "utf-8") }))
    .filter((f) => !f.path.startsWith("mock/"));

describe("v0_40 desktop spacing comes from the rem scale", () => {
  test("v0_40 apps/desktop/src has no padding, margin or gap in pixels", () => {
    const files = desktopSource();
    expect(files.length).toBeGreaterThan(100);
    expect(findPixelSpacing(files)).toEqual([]);
  });

  test("v0_40 every allowed exception is still there", () => {
    const files = desktopSource();
    for (const a of ALLOWED) {
      expect(files.find((f) => f.path === a.path)?.text.includes(a.text) ? "" : `${a.path}: ${a.text}`).toBe("");
    }
  });

  test("v0_40 the checker finds each shape that shipped", () => {
    const tsx = [
      "<div style={{ gap: 10, color: x }} />",
      '<div style={{ padding: "6px 8px" }} />',
      "<div style={{ marginInline: -8 }} />",
      "<div style={{ marginTop: open ? 4 : 8 }} />",
      '<div className="flex gap-[5px]" />',
      '<div className="-mt-[3px]" />',
    ];
    for (const text of tsx) expect(findPixelSpacing([{ path: "a.tsx", text }])).toHaveLength(1);
    for (const text of ["a { padding: 7px 8px; }", "a { margin-inline: -8px; }", "a { gap: 5px; }"]) {
      expect(findPixelSpacing([{ path: "a.css", text }])).toHaveLength(1);
    }
  });

  test("v0_40 the checker lets steps, zero, sizes and comments through", () => {
    const tsx = [
      '<div className="gap-2.5 px-4 leading-[17px] w-[132px] max-w-[468px]" />',
      '<div style={{ gap: "0.5rem", margin: 0, padding: "0 1rem", height: 44, marginLeft: "auto" }} />',
      "// was gap: 5",
    ].join("\n");
    const css = "a { padding: 0.5rem 0; margin: 0; height: 28px; scroll-padding: 1rem; }\n/* gap: 5px; */";
    expect(findPixelSpacing([{ path: "a.tsx", text: tsx }, { path: "a.css", text: css }])).toEqual([]);
  });
});
