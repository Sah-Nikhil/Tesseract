import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// v0.37.2 fix round (review S2) — a memo no installed model covers is not a dead end.
//
// The Stream bubble says why it waits and offers one tap ("Add Hindi in AI setup") that opens
// AI setup with the missing language picked. The rules are the pure `uncoveredMemoPrompt` /
// `parseAddLanguagesParam` / `withLanguagesAdded` (`ai/setup/memoCoverage.ts`, jest-tested);
// the screens import native modules jest cannot load, so this reads their source to pin the
// wiring: the bubble pushes the route parameter, and the setup screen reads it into the picked
// languages without storing anything before Apply.
//
// Assertions go through `has(...)`: a failing `toContain` would print the whole file.

const MOBILE = join(import.meta.dir, "../../apps/mobile/src");
const bubble = readFileSync(join(MOBILE, "components/stream/CaptureBubble.tsx"), "utf8");
const setup = readFileSync(join(MOBILE, "app/ai-setup.tsx"), "utf8");

const has = (source: string, snippet: string) => source.includes(snippet);

describe("v0_37_2 the uncovered-memo prompt is wired from the bubble to AI setup", () => {
  test("v0_37_2 the bubble builds its prompt from the memo's and setup's languages", () => {
    expect(has(bubble, "uncoveredMemoPrompt(object.speechLanguages, setupLanguages)")).toBe(true);
    expect(has(bubble, "speechWaitAction: speechWait?.actionLabel ?? null")).toBe(true);
  });

  test("v0_37_2 its action opens AI setup with the missing languages as the route parameter", () => {
    expect(has(bubble, "params: { [ADD_LANGUAGES_PARAM]: speechWait.addLanguages.join(',') }")).toBe(true);
    expect(has(bubble, "accessibilityLabel={status.action}")).toBe(true);
  });

  test("v0_37_2 the setup screen pre-selects them, derived each render, stored only on Apply", () => {
    expect(has(setup, "parseAddLanguagesParam(params[ADD_LANGUAGES_PARAM])")).toBe(true);
    expect(has(setup, "withLanguagesAdded(state.languages, addLanguages)")).toBe(true);
    // Not copied into a stored record or React state on mount: the screen's own Apply does that.
    expect(has(setup, "useState<string[] | null>(null)")).toBe(true);
    expect(/useEffect\([^)]*addLanguages/.test(setup)).toBe(false);
  });
});
