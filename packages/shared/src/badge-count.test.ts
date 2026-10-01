import { describe, expect, test } from "bun:test";

import { BADGE_MAX, formatBadgeCount } from "./badge-count";

describe("v0_31_15 badge counts", () => {
  test("v0_31_15 up to 99 the badge shows the number", () => {
    expect(formatBadgeCount(1)).toBe("1");
    expect(formatBadgeCount(27)).toBe("27");
    expect(formatBadgeCount(BADGE_MAX)).toBe("99");
  });

  test("v0_31_15 past 99 it reads 99+", () => {
    // The desktop's Insights badge read "508" (2026-10-01).
    expect(formatBadgeCount(100)).toBe("99+");
    expect(formatBadgeCount(508)).toBe("99+");
  });

  test("v0_31_15 nothing odd reaches the badge", () => {
    expect(formatBadgeCount(0)).toBe("0");
    expect(formatBadgeCount(-3)).toBe("0");
    expect(formatBadgeCount(Number.NaN)).toBe("0");
    expect(formatBadgeCount(4.7)).toBe("4");
  });
});
