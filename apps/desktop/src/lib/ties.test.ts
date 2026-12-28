import { describe, expect, test } from "bun:test";
import type { InboxTie } from "@tesseract/shared";
import {
  alsoOf,
  deniedBy,
  foundIn,
  litBy,
  pendingIn,
  placeOf,
  saidOr,
  tieDefaults,
  touchesOf,
  touchesOfBox,
  touchesOfCard,
  type Place,
} from "./ties";
import { endsFor, inLanes, pathLength, pillSpot, routeTie, shorten, visiblePart, wordSpot } from "./tieRoute";

const box = (id: string, x: number, y: number, w = 500, h = 400) => ({ id, name: id, x, y, w, h });
const card = (id: string, box: string | null, x: number, y: number) => ({ id, box, x, y, w: 240, h: 100 });
let n = 0;
const tie = (from: string, to: string, more: Partial<InboxTie> = {}): InboxTie => ({
  id: `t${n++}`,
  status: "pending",
  byHand: false,
  from,
  to,
  type: "relatedTo",
  strength: "medium",
  oneWay: false,
  kind: "Same trip",
  reason: null,
  ...more,
});

// Two outer boxes side by side, the left one holding two; a third below; one loose card.
const place = placeOf(
  [
    box("left", 0, 0, 700, 500),
    box("in1", 20, 80, 300, 400),
    box("in2", 360, 80, 300, 400),
    box("mid", 756, 0),
    box("right", 1312, 0),
    box("low", 0, 556),
  ],
  [
    card("a", "in1", 40, 140),
    card("b", "in2", 380, 140),
    card("c", "mid", 780, 80),
    card("d", "right", 1340, 80),
    card("e", "right", 1340, 200),
    card("f", "low", 40, 620),
    card("loose", null, 900, 700),
    card("lost", "gone", 1300, 700),
  ],
);

describe("ties", () => {
  test("v0_44 a box lies in the smallest box around it, and a card in a box that is not drawn is loose", () => {
    expect(place.boxes.get("in1")!.parent).toBe("left");
    expect(place.boxes.get("left")!.kids).toEqual(["in1", "in2"]);
    expect(place.boxes.get("mid")!.parent).toBeNull();
    expect(place.cards.get("lost")!.box).toBeNull();
  });

  test("v0_44 a direction is seen from the picked end, and an unknown one is both ways", () => {
    const ties = [tie("a", "c", { oneWay: true }), tie("a", "d")];
    const dir = (id: string) => touchesOfCard(ties, place, id).map((t) => t.direction);
    expect(touchesOfCard(ties, place, "a").find((t) => t.card === "c")!.direction).toBe("out");
    expect(dir("c")).toEqual(["in"]);
    expect(dir("d")).toEqual(["both"]);
  });

  test("v0_44 rows come strongest first", () => {
    const ties = [tie("a", "c", { strength: "weak" }), tie("a", "d", { strength: "strong" }), tie("f", "a")];
    expect(touchesOfCard(ties, place, "a").map((t) => t.card)).toEqual(["d", "f", "c"]);
  });

  test("v0_44 a box touches the outer box of what its cards are tied to, in one row", () => {
    const ties = [
      tie("d", "a", { oneWay: true, strength: "weak", kind: "Money" }),
      tie("e", "b", { oneWay: true, strength: "strong", kind: "Money" }),
      tie("d", "e"),
      tie("e", "loose"),
    ];
    const rows = touchesOfBox(ties, place, "right");
    expect(rows.map((t) => [t.key, t.ties.length, t.strength, t.direction, t.kinds])).toEqual([
      ["left", 2, "strong", "out", ["Money"]],
      ["loose", 1, "medium", "both", ["Same trip"]],
    ]);
    // Opposite one-way ties in one row go both ways.
    const mixed = touchesOfBox([tie("d", "c", { oneWay: true }), tie("c", "e", { oneWay: true })], place, "right");
    expect(mixed[0].direction).toBe("both");
  });

  test("v0_44 inside one outer box, a box touches its neighbour and not the box around both", () => {
    expect(touchesOfBox([tie("a", "b")], place, "in1").map((t) => t.key)).toEqual(["in2"]);
    expect(touchesOfBox([tie("a", "b")], place, "left")).toEqual([]);
  });

  test("v0_44 a tie made by hand is never in a bulk removal, and ✕ takes only what waits", () => {
    const [pending, approved, own] = [
      tie("a", "c"),
      tie("a", "c", { status: "approved" }),
      tie("a", "c", { status: "approved", byHand: true }),
    ];
    expect(foundIn([pending, approved, own])).toEqual([pending, approved]);
    expect(pendingIn([pending, approved, own])).toEqual([pending]);
    expect(deniedBy({ ties: [pending, approved, own] })).toEqual([pending]);
    expect(deniedBy({ ties: [approved, own] })).toEqual([approved]);
  });

  test("v0_44 'also' names another outer box, never the card's own, and never on a weak tie", () => {
    const also = alsoOf([tie("a", "b"), tie("a", "c", { strength: "weak" }), tie("a", "d"), tie("f", "e", { status: "approved" })], place);
    expect(also.get("a")).toEqual({ box: "right", sure: false });
    expect(also.get("b")).toBeUndefined();
    expect(also.get("c")).toBeUndefined();
    expect(also.get("f")).toEqual({ box: "right", sure: true });
  });

  test("v0_44 an older Relationship says its type, and only a type with a direction has one", () => {
    expect(tieDefaults("mentions")).toEqual({ strength: "strong", oneWay: true, kind: "Mentions" });
    expect(tieDefaults("relatedTo").oneWay).toBe(false);
    const bare = { ...tie("a", "b", { type: "mentions" }), strength: null, oneWay: null, kind: null };
    expect(saidOr(bare)).toMatchObject(tieDefaults("mentions"));
    // A stored "both ways" is an answer, not a gap.
    expect(saidOr({ ...bare, strength: "weak", oneWay: false, kind: "Money" })).toMatchObject({ strength: "weak", oneWay: false, kind: "Money" });
  });

  test("v0_44 picking a card lights it, its boxes and both ends of its ties", () => {
    const lit = litBy(place, { kind: "card", id: "a" }, touchesOfCard([tie("a", "d")], place, "a"));
    expect([...lit.cards].sort()).toEqual(["a", "d"]);
    expect([...lit.boxes].sort()).toEqual(["in1", "left", "right"]);
  });
});

describe("tie lines", () => {
  const ends = (from: string, detail: "boxes" | "inner" | "full", t: InboxTie) =>
    endsFor(place, detail, { kind: "card", id: from }, touchesOfCard([t], place, from)[0]);

  test("v0_44 far out a line joins the outer boxes, close by the cards", () => {
    expect(ends("a", "boxes", tie("a", "d"))!.map((e) => e.key)).toEqual(["left", "right"]);
    expect(ends("a", "inner", tie("a", "d"))!.map((e) => e.key)).toEqual(["left", "right"]);
    expect(ends("a", "inner", tie("a", "b"))!.map((e) => e.key)).toEqual(["in1", "in2"]);
    expect(ends("a", "full", tie("a", "d"))!.map((e) => e.key)).toEqual(["a", "d"]);
    // Nothing to join when both ends are the same tile.
    expect(ends("a", "boxes", tie("a", "b"))).toBeNull();
  });

  test("v0_44 neighbours are joined by one straight piece from edge to edge", () => {
    const [f, t] = ends("c", "boxes", tie("c", "d"))!;
    const path = routeTie(place, "boxes", new Map(), f, t)!;
    expect(path).toHaveLength(2);
    expect(path[0].x).toBe(1256);
    expect(path[1].x).toBe(1312);
    expect(path[0].y).toBe(path[1].y);
  });

  test("v0_44 a line goes round everything between its ends, at every zoom", () => {
    for (const detail of ["boxes", "full"] as const) {
      const [f, t] = ends("a", detail, tie("a", "d"))!;
      const path = routeTie(place, detail, new Map(), f, t)!;
      const others = [
        ...[...place.boxes.values()].filter((b) => ["mid", "low", ...(detail === "full" ? ["in2"] : [])].includes(b.id)),
        ...[...place.cards.values()].filter((c) => !["a", "d"].includes(c.id) && (detail === "full" || !c.box)),
      ];
      for (let i = 1; i < path.length; i++)
        for (let k = 0; k <= 50; k++) {
          const x = path[i - 1].x + ((path[i].x - path[i - 1].x) * k) / 50;
          const y = path[i - 1].y + ((path[i].y - path[i - 1].y) * k) / 50;
          for (const o of others) expect(x > o.x && x < o.x + o.w && y > o.y && y < o.y + o.h).toBe(false);
        }
    }
  });

  test("v0_48 ends that lie on each other have no line, and picking them does not crash", () => {
    const route = (p: Place, from: string, to: string, detail: "boxes" | "inner" | "full", box?: string) => {
      const t = tie(from, to);
      const picked = box ? ({ kind: "box", id: box } as const) : ({ kind: "card", id: from } as const);
      const [f, z] = endsFor(p, detail, picked, touchesOf([t], p, picked)[0])!;
      return routeTie(p, detail, new Map(), f, z);
    };
    // Two loose cards, one on the other; exactly on top; and two in one box.
    expect(route(placeOf([], [card("a", null, 0, 0), card("b", null, 30, 20)]), "a", "b", "full")).toBeNull();
    expect(route(placeOf([], [card("a", null, 0, 0), card("b", null, 0, 0)]), "a", "b", "full")).toBeNull();
    expect(route(placeOf([box("o", 0, 0)], [card("a", "o", 20, 80), card("b", "o", 60, 100)]), "a", "b", "full")).toBeNull();
    // A loose card lying on the picked box.
    const on = placeOf([box("o", 0, 0)], [card("a", "o", 60, 250), card("b", null, 100, 100)]);
    expect(route(on, "a", "b", "full", "o")).toBeNull();
    // Nothing overlaps here, but far out the line would join a box and the box around it.
    const nested = placeOf([box("o", 0, 0, 900, 700), box("i", 20, 80, 300, 300)], [card("a", "i", 40, 120), card("b", "o", 600, 500)]);
    expect(route(nested, "a", "b", "inner")).toBeNull();
    expect(route(nested, "a", "b", "full")!.length).toBeGreaterThan(1);
    // Cards that only touch at a corner still have their line.
    const corner = placeOf([], [card("a", null, 0, 0), card("b", null, 230, 90)]);
    expect(route(corner, "a", "b", "full")!.length).toBeGreaterThan(1);
  });

  test("v0_44 a line from above lands beside a box's name, not on it", () => {
    const [f, t] = [
      { ...box("low", 0, 556), key: "low", box: null, card: false },
      { ...box("left", 0, 0, 700, 500), key: "left", box: null, card: false },
    ];
    const names = new Map([["low", { x: 24, y: 570, w: 250, h: 30 }]]);
    expect(routeTie(place, "boxes", names, f, t)![0].x).toBeGreaterThan(274);
    // A long name leaves less room, but still enough for the number.
    const long = new Map([["low", { x: 24, y: 570, w: 435, h: 30 }]]);
    expect(routeTie(place, "boxes", long, f, t)![0].x).toBeGreaterThan(470);
  });

  test("v0_44 lines through one gap keep apart and never cross", () => {
    // From one point down into a gap, then left: two turn up, two turn down, at different places.
    const go = (x: number, y: number) => [{ x: 500, y: 0 }, { x: 500, y: 20 }, { x, y: 20 }, { x, y }];
    const lanes = inLanes([go(100, 60), go(300, 60), go(200, 5), go(50, 5)], 4, 16);
    const flats = lanes.map((p) => p[1].y);
    expect(new Set(flats).size).toBe(4);
    expect(Math.max(...flats) - Math.min(...flats)).toBeLessThanOrEqual(16);
    const segments = lanes.map((p) => p.slice(1).map((b, i) => [p[i], b] as const));
    for (let i = 0; i < 4; i++)
      for (let j = i + 1; j < 4; j++)
        for (const [a, b] of segments[i])
          for (const [c, d] of segments[j]) {
            const apart =
              Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
              Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y);
            expect(apart).toBe(true);
          }
    // A line alone stays where it is.
    expect(inLanes([go(100, 60)], 4, 16)).toEqual([go(100, 60)]);
  });

  test("v0_44 a path is cut where it leaves the window, and shortened without losing its direction", () => {
    const path = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
    const part = visiblePart(path, (p) => p.y < 50);
    expect(part.cut).toBe(true);
    expect(Math.abs(part.path.at(-1)!.y - 50)).toBeLessThanOrEqual(4);
    expect(visiblePart(path, () => true)).toEqual({ path, cut: false });
    expect(pathLength(shorten(path, 120))).toBeCloseTo(80, 5);
    expect(pathLength(shorten([{ x: 0, y: 0 }, { x: 10, y: 0 }], 40))).toBe(2);
  });

  test("v0_44 the pill of a cut line stays at its end, clear of the cards and the panel", () => {
    // A row of cards above, the picked card left, the panel from 1102: the line leaves at 180.
    const taken = [{ x: 847, y: 96, w: 211, h: 72 }, { x: 618, y: 187, w: 212, h: 74 }];
    const free = { x: 16, y: 58, w: 1082, h: 740 };
    const at = { x: 1102, y: 180 };
    const pill = pillSpot(at, { w: 306, h: 30, min: 136 }, free, taken, []);
    expect(pill.y).toBeLessThanOrEqual(at.y);
    expect(pill.y + pill.h).toBeGreaterThanOrEqual(at.y);
    expect(pill.x + pill.w).toBe(1098);
    for (const t of taken) expect(pill.x >= t.x + t.w || pill.y >= t.y + t.h || pill.x + pill.w <= t.x).toBe(true);
    // Another line across its left part: it gives up some of its name, not its place.
    const line = { x: 838, y: 48, w: 1, h: 175 };
    const shorter = pillSpot(at, { w: 306, h: 30, min: 136 }, free, taken, [line]);
    expect(shorter.x).toBeGreaterThan(838);
    expect(shorter.x + shorter.w).toBe(1098);
    // With room it is whole, around the end.
    expect(pillSpot({ x: 500, y: 600 }, { w: 200, h: 30, min: 100 }, free, taken, [])).toEqual({ x: 400, y: 585, w: 200, h: 30 });
  });

  test("v0_44 the word sits on the longest piece, and is left out when it would hide the line", () => {
    const path = [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 200 }];
    expect(wordSpot(path, 40, 16)).toEqual({ x: 30, y: 100 });
    expect(wordSpot([{ x: 0, y: 0 }, { x: 60, y: 0 }], 40, 16)).toBeNull();
  });
});
