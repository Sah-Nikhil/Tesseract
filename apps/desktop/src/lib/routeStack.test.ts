import { describe, expect, test } from "bun:test";

import { popIfTop } from "./routeStack";

describe("v0_39 a screen's Back pops only its own route", () => {
  test("v0_39 Back on the top route pops it", () => {
    const board: object = { kind: "board" };
    const a: object = { kind: "drawing", id: "A" };
    expect(popIfTop(a)([board, a])).toEqual([board]);
  });

  // Both completions in one React batch: B's push is queued, then A's late Back runs. React
  // applies the updaters in order, so A's pop sees B on top and leaves the stack alone.
  test("v0_39 a push and an older screen's Back in the same batch keep the new screen", () => {
    const board = { kind: "board" };
    const a = { kind: "drawing", id: "A" };
    const b = { kind: "drawing", id: "B" };
    const queued: ((s: object[]) => object[])[] = [(s) => [...s, b], popIfTop<object>(a)];
    const after = queued.reduce((s, update) => update(s), [board, a] as object[]);
    expect(after).toEqual([board, a, b]);
  });

  test("v0_39 the last route is never popped", () => {
    const a = { kind: "drawing", id: "A" };
    expect(popIfTop(a)([a])).toEqual([a]);
  });
});
