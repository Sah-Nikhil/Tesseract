import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { titleFor } from "./objectTitle";

const base = { title: null, aiTitle: null, content: null, contentFormat: "tiptap" } as const;

describe("titleFor", () => {
  test("v0_31_1 a bookmark shows its fetched page title before its URL", () => {
    const url = "https://www.youtube.com/watch?v=abc";
    expect(titleFor({ ...base, type: "bookmark", content: url, aiTitle: "A video" })).toBe("A video");
    expect(titleFor({ ...base, type: "bookmark", content: url, aiTitle: "A video", title: "Mine" })).toBe("Mine");
    expect(titleFor({ ...base, type: "bookmark", content: url })).toBe(url);
    expect(titleFor({ ...base, type: "bookmark" })).toBe("Bookmark");
  });

  test("v0_31_1 an untitled voice memo is 'Voice memo' on every screen", () => {
    expect(titleFor({ ...base, type: "voice_memo", attachmentPath: "attachments/0199.m4a" })).toBe("Voice memo");
    expect(titleFor({ ...base, type: "voice_memo" })).toBe("Voice memo");
    expect(titleFor({ ...base, type: "voice_memo", aiTitle: "Groceries" })).toBe("Groceries");
  });

  test("v0_31_1 other types fall back to the file name, then the type", () => {
    expect(titleFor({ ...base, type: "image", attachmentPath: "C:\\v\\attachments\\cat.png" })).toBe("cat.png");
    expect(titleFor({ ...base, type: "image" })).toBe("Image");
    expect(titleFor({ ...base, type: "code_snippet" })).toBe("Code snippet");
    // The phone's word too (`UNTITLED_LABEL`), not "(note)".
    expect(titleFor({ ...base, type: "note" })).toBe("New note");
    expect(titleFor({ ...base, type: "pdf", aiTitle: "Tax form" })).toBe("Tax form");
  });

  // Six screens each had a private copy, and all six had the bookmark bug. A second
  // copy is how that happens again.
  test("v0_31_1 titleFor is defined once in the desktop app", () => {
    const root = join(import.meta.dir, "..");
    const files = (function walk(dir: string): string[] {
      return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) return walk(path);
        return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
      });
    })(root);
    const defining = files
      .filter((f) => /\bfunction titleFor\b|\btitleFor\s*=\s*\(/.test(readFileSync(f, "utf8")))
      .map((f) => relative(root, f).replace(/\\/g, "/"));
    expect(defining).toEqual(["lib/objectTitle.ts"]);
  });
});
