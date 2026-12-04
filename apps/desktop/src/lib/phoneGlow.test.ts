import { describe, expect, test } from "bun:test";
import { getSchema } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  GLOW_FADE_MS,
  GLOW_PEAK,
  GLOW_PULSE_MS,
  GLOW_TOTAL_MS,
  PHONE_GLOW_HIGHLIGHT,
  PHONE_GLOW_PROPERTY,
  changedRange,
  glowSteps,
} from "./phoneGlow";

const schema = getSchema([StarterKit]);
const doc = (...paras: string[]) =>
  schema.nodeFromJSON({
    type: "doc",
    content: paras.map((t) => (t ? { type: "paragraph", content: [{ type: "text", text: t }] } : { type: "paragraph" })),
  });

describe("v0_36 the phone-edit glow", () => {
  test("v0_36 timing is T3 Code's: two pulses, a hold, a fade", () => {
    expect(GLOW_TOTAL_MS).toBe(1.5 * 650 + 1575 + 450);
    const steps = glowSteps(false);
    expect(steps.map((s) => s.opacity)).toEqual([0, GLOW_PEAK, 0, GLOW_PEAK, GLOW_PEAK, 0]);
    expect(steps.map((s) => Math.round(s.offset * GLOW_TOTAL_MS))).toEqual([
      0,
      GLOW_PULSE_MS * 0.5,
      GLOW_PULSE_MS,
      GLOW_PULSE_MS * 1.5,
      GLOW_TOTAL_MS - GLOW_FADE_MS,
      GLOW_TOTAL_MS,
    ]);
  });

  test("v0_36 with reduced motion there is no pulse", () => {
    const steps = glowSteps(true);
    expect(steps.map((s) => s.opacity)).toEqual([GLOW_PEAK, GLOW_PEAK, 0]);
    expect(steps[1].offset).toBeCloseTo((GLOW_TOTAL_MS - GLOW_FADE_MS) / GLOW_TOTAL_MS);
  });

  test("v0_36 the changed span is the new text, prefix and suffix trimmed", () => {
    const before = doc("Alpha beta", "Gamma");
    const after = doc("Alpha PHONE beta", "Gamma");
    const r = changedRange(before, after)!;
    expect(after.textBetween(r.from, r.to).trim()).toBe("PHONE");
    expect(changedRange(before, before)).toBeNull();
  });

  test("v0_36 a deletion glows the paragraph it happened in", () => {
    const before = doc("Alpha beta gamma", "Other");
    const after = doc("Alpha gamma", "Other");
    const r = changedRange(before, after)!;
    expect(after.textBetween(r.from, r.to)).toBe("Alpha gamma");
  });

  test("v0_36 the CSS registers the property and paints the highlight from the token", () => {
    const css = readFileSync(join(import.meta.dir, "..", "editor.css"), "utf8");
    expect(css).toContain(`@property ${PHONE_GLOW_PROPERTY}`);
    expect(css).toContain(`::highlight(${PHONE_GLOW_HIGHLIGHT})`);
    const rule = css.slice(css.indexOf(`::highlight(${PHONE_GLOW_HIGHLIGHT})`));
    expect(rule.slice(0, rule.indexOf("}"))).toContain("var(--primary)");
    expect(rule.slice(0, rule.indexOf("}"))).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
