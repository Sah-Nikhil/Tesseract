import { describe, expect, test } from "bun:test";

import {
  TRANSCRIPTION_MODE_OPTIONS,
  asTranscriptionMode,
  transcriptionModeHint,
} from "./transcriptionMode";

describe("transcriptionMode", () => {
  test("v0_31_11 the select offers exactly the three contract values", () => {
    expect(TRANSCRIPTION_MODE_OPTIONS.map((o) => o.value).sort()).toEqual(["both", "desktop", "phone"]);
    expect(new Set(TRANSCRIPTION_MODE_OPTIONS.map((o) => o.label)).size).toBe(3);
  });

  test("v0_31_11 a missing or unknown value is shown as both", () => {
    expect(asTranscriptionMode(undefined)).toBe("both");
    expect(asTranscriptionMode(null)).toBe("both");
    expect(asTranscriptionMode("laptop")).toBe("both");
    expect(asTranscriptionMode("Desktop")).toBe("both");
    expect(asTranscriptionMode("both")).toBe("both");
    expect(asTranscriptionMode("phone")).toBe("phone");
    expect(asTranscriptionMode("desktop")).toBe("desktop");
  });

  test("v0_31_11 each mode has its own one-line hint", () => {
    const hints = TRANSCRIPTION_MODE_OPTIONS.map((o) => transcriptionModeHint(o.value));
    expect(new Set(hints).size).toBe(3);
    for (const hint of hints) {
      expect(hint.length).toBeGreaterThan(0);
      expect(hint.length).toBeLessThanOrEqual(60);
      expect(hint).not.toContain("\n");
    }
    expect(transcriptionModeHint("both")).toContain("draft");
    expect(transcriptionModeHint("desktop")).toContain("desktop");
    expect(transcriptionModeHint("phone")).toContain("never");
  });
});
