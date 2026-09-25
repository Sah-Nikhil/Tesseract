import { describe, expect, test } from "bun:test";
import { placeTip, TIP_ARROW_INSET, TIP_GAP, TIP_MARGIN, type Box } from "./tooltipPosition";

// v0.30.9 (ADR-0047). The window is the app's default 1100×720.
const VIEW = { width: 1100, height: 720 };
const TIP = { width: 120, height: 28 };
const box = (left: number, top: number, width: number, height: number): Box => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe("v0_30_9 placeTip", () => {
  test("v0_30_9 below and centred on the element when there is room", () => {
    const p = placeTip(box(500, 100, 40, 20), TIP, VIEW, "bottom");
    expect(p.side).toBe("bottom");
    expect(p.y).toBe(120 + TIP_GAP);
    expect(p.x).toBe(520 - TIP.width / 2);
    expect(p.arrow).toBe(TIP.width / 2);
  });

  test("v0_30_9 flips above an element near the bottom edge", () => {
    // The two status pills sit 12px above the window's bottom edge.
    const p = placeTip(box(900, 680, 150, 28), TIP, VIEW, "bottom");
    expect(p.side).toBe("top");
    expect(p.y + TIP.height).toBe(680 - TIP_GAP);
  });

  test("v0_30_9 stays below when neither side fits but below has more room", () => {
    const tall = { width: 120, height: 400 };
    const p = placeTip(box(500, 300, 40, 20), tall, VIEW, "bottom");
    expect(p.side).toBe("bottom");
  });

  test("v0_30_9 slides inside the window near a side edge, with the arrow still on the element", () => {
    const p = placeTip(box(1080, 100, 16, 16), TIP, VIEW, "bottom");
    expect(p.x).toBe(VIEW.width - TIP_MARGIN - TIP.width);
    // The element's centre is x=1088: 116px into a 120px bubble, clamped to the inset.
    expect(p.arrow).toBe(TIP.width - TIP_ARROW_INSET);
  });

  test("v0_30_9 the rail opens to the right, vertically centred", () => {
    const p = placeTip(box(4, 200, 60, 52), TIP, VIEW, "right");
    expect(p.side).toBe("right");
    expect(p.x).toBe(64 + TIP_GAP);
    expect(p.y).toBe(226 - TIP.height / 2);
    expect(p.arrow).toBe(TIP.height / 2);
  });

  test("v0_30_9 a right-side tooltip flips left at the right edge", () => {
    const p = placeTip(box(1040, 200, 50, 20), TIP, VIEW, "right");
    expect(p.side).toBe("left");
    expect(p.x + TIP.width).toBe(1040 - TIP_GAP);
  });

  test("v0_30_9 a bubble wider than the window sticks to the left margin", () => {
    const wide = { width: 1200, height: 28 };
    expect(placeTip(box(500, 100, 40, 20), wide, VIEW, "bottom").x).toBe(TIP_MARGIN);
  });
});
