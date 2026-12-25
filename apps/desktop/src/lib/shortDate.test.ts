import { describe, expect, test } from "bun:test";
import { endOfDay, shortDate } from "./shortDate";

describe("v0_34 shortDate", () => {
  const now = new Date(2026, 8, 15);

  test("v0_34 this year's date drops the year", () => {
    expect(shortDate(new Date(2026, 2, 4).getTime(), now)).not.toContain("2026");
  });

  test("v0_34 another year's date keeps it", () => {
    expect(shortDate(new Date(2025, 2, 4).getTime(), now)).toContain("2025");
  });
});

test("v0_40_4 a date range runs to the end of its last day", () => {
  const picked = new Date(2026, 8, 15);
  expect(new Date(2026, 8, 15, 23, 59, 59).getTime()).toBeLessThan(endOfDay(picked));
  expect(endOfDay(picked)).toBeLessThan(new Date(2026, 8, 16).getTime());
});
