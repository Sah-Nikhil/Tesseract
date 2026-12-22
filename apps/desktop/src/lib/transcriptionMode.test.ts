import { describe, expect, test } from "bun:test";

import {
  TRANSCRIPTION_MODE_OPTIONS,
  asTranscriptionMode,
  transcriptionModeHint,
} from "./transcriptionMode";

describe("transcriptionMode", () => {
  test("v0_37_2 the select offers Phone and Desktop, and no Both", () => {
    expect(TRANSCRIPTION_MODE_OPTIONS.map((o) => o.value)).toEqual(["phone", "desktop"]);
    expect(TRANSCRIPTION_MODE_OPTIONS.map((o) => o.label)).toEqual(["Phone", "Desktop"]);
  });

  test("v0_37_2 the retired both, a missing or an unknown value is shown as phone", () => {
    expect(asTranscriptionMode("both")).toBe("phone");
    expect(asTranscriptionMode(undefined)).toBe("phone");
    expect(asTranscriptionMode(null)).toBe("phone");
    expect(asTranscriptionMode("laptop")).toBe("phone");
    expect(asTranscriptionMode("Desktop")).toBe("phone");
    expect(asTranscriptionMode("phone")).toBe("phone");
    expect(asTranscriptionMode("desktop")).toBe("desktop");
  });

  test("v0_31_11 each mode has its own one-line hint", () => {
    const hints = TRANSCRIPTION_MODE_OPTIONS.map((o) => transcriptionModeHint(o.value));
    expect(new Set(hints).size).toBe(2);
    for (const hint of hints) {
      expect(hint.length).toBeGreaterThan(0);
      expect(hint.length).toBeLessThanOrEqual(60);
      expect(hint).not.toContain("\n");
    }
    expect(transcriptionModeHint("desktop")).toContain("desktop");
    expect(transcriptionModeHint("phone")).toContain("final");
  });
});
