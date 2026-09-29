import { describe, expect, test } from "bun:test";

import { draftChanged } from "./settingsDraft";

describe("draftChanged", () => {
  test("v0_31_1 an untouched or unchanged field has nothing to apply", () => {
    expect(draftChanged(null, "7415")).toBe(false);
    expect(draftChanged("7415", "7415")).toBe(false);
    expect(draftChanged(" 7415 ", "7415")).toBe(false);
  });

  test("v0_31_1 a new value has something to apply", () => {
    expect(draftChanged("7416", "7415")).toBe(true);
  });

  test("v0_31_1 an empty field applies only where empty is a real setting", () => {
    expect(draftChanged("", "2")).toBe(false);
    expect(draftChanged("  ", "2")).toBe(false);
    expect(draftChanged("", "tags, topic", { allowEmpty: true })).toBe(true);
    expect(draftChanged("", "", { allowEmpty: true })).toBe(false);
  });
});
