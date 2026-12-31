import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// v0.31.17: the note editor's formatting toolbar never appeared on the phone
// (2026-10-02). Its `KeyboardAvoidingView` had `behavior={Platform.OS === 'ios' ?
// 'padding' : undefined}`, tentap's README form, written for a window that resizes for
// the keyboard. Expo SDK 54+ draws edge-to-edge, where it no longer does, so on
// Android the box did nothing and the toolbar sat under the keyboard. The capture box and
// Search use `behavior="padding"` on both platforms for the same reason
// (hooks/use-keyboard-open.ts). Every KeyboardAvoidingView in the app must avoid on Android.

const SRC = join(import.meta.dir, "..", "..", "apps", "mobile", "src");

const EXPECTED = [
  "app/(tabs)/chat.tsx",
  "app/memo/[id].tsx",
  "app/note/[id].tsx",
  "app/profile.tsx",
  "app/search.tsx",
  "components/capture/capture-host.tsx",
  "components/onboarding/tour.tsx",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The props text of each `<KeyboardAvoidingView …>` opening tag in `source`. */
function kavTags(source: string): string[] {
  const tags: string[] = [];
  const re = /<KeyboardAvoidingView\b([^>]*)>/g;
  for (let m = re.exec(source); m; m = re.exec(source)) tags.push(m[1]);
  return tags;
}

describe("v0_31_17 every KeyboardAvoidingView avoids the keyboard on Android", () => {
  const found = sourceFiles(SRC).flatMap((file) =>
    kavTags(readFileSync(file, "utf8")).map((props) => ({
      file: relative(SRC, file).replaceAll("\\", "/"),
      props,
    })),
  );

  // By name: a screen that loses its view fails here instead of hiding its field on a phone.
  test("v0_31_17 every screen with a text field at the bottom has one", () => {
    expect([...new Set(found.map((k) => k.file))].sort()).toEqual(EXPECTED);
  });

  test("v0_31_17 each one says behavior=\"padding\", never a platform split", () => {
    const wrong = found.filter((k) => !/\bbehavior="padding"/.test(k.props));
    expect(wrong).toEqual([]);
  });
});
