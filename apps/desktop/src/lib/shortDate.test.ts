import { describe, expect, test } from "bun:test";
import { shortDate } from "./shortDate";

describe("v0_34 shortDate", () => {
  const now = new Date(2026, 8, 15);

  test("v0_34 this year's date drops the year", () => {
    expect(shortDate(new Date(2026, 2, 4).getTime(), now)).not.toContain("2026");
  });

  test("v0_34 another year's date keeps it", () => {
    expect(shortDate(new Date(2025, 2, 4).getTime(), now)).toContain("2025");
  });
});
