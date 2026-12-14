import { describe, expect, test } from "bun:test";

import { onPicturePublished, pictureAfterLeave, picturePass, type PictureDeps } from "./drawingPicture";

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** A scene with one element named after the drawing (and its version). */
const scene = (name: string) => JSON.stringify([{ id: `el-${name}` }]);
const nameOf = (elements: unknown[]) => String((elements[0] as { id: string }).id).replace("el-", "");

/** Stand-ins for the commands and the export, logging what ran. */
function deps(over: Partial<PictureDeps> = {}) {
  const log: string[] = [];
  let rendering = 0;
  let overlapped = false;
  const d: PictureDeps = {
    list: () => Promise.resolve([]),
    source: (id) => (log.push(`source:${id}`), Promise.resolve(null)),
    files: (id) => (log.push(`files:${id}`), Promise.resolve({})),
    render: async (elements) => {
      rendering += 1;
      if (rendering > 1) overlapped = true;
      log.push(`render:${nameOf(elements)}`);
      await tick(15);
      rendering -= 1;
      return [137, 80, 78, 71];
    },
    save: (id, fp) => (log.push(`save:${id}:${fp}`), Promise.resolve(true)),
    ...over,
  };
  return { log, deps: d, overlapped: () => overlapped };
}

describe("v0_39 a drawing's picture is drawn only when its shapes changed", () => {
  test("v0_39 leaving an unchanged drawing renders nothing", async () => {
    const { log, deps: d } = deps();
    expect(await pictureAfterLeave("d1", d)).toBe("current");
    expect(log).toEqual(["source:d1"]);
  });

  test("v0_39 leaving a changed drawing renders the scene Rust returned, under its fingerprint", async () => {
    const { log, deps: d } = deps();
    d.source = (id) => (log.push(`source:${id}`), Promise.resolve({ fingerprint: "fp-1", content: scene("d1") }));
    expect(await pictureAfterLeave("d1", d)).toBe("saved");
    expect(log).toEqual(["source:d1", "files:d1", "render:d1", "save:d1:fp-1"]);
  });

  test("v0_39 a picture Rust refuses as stale is dropped", async () => {
    const { deps: d } = deps({
      source: () => Promise.resolve({ fingerprint: "fp-old", content: scene("x") }),
      save: () => Promise.resolve(false),
    });
    expect(await pictureAfterLeave("d1", d)).toBe("stale");
  });

  // Review P2-7, made real by fix round 2 (review R14): the list sees A, the source read sees B
  // (an edit landed in between), and Undo restores A before the save. The PNG of B must go out
  // under B's fingerprint — and so be refused as stale — never under A's, which would accept it.
  test("v0_39 A → B → A: the picture of B is sent with B's fingerprint and refused", async () => {
    const fingerprintOf = (content: string) => `fp(${content})`;
    let stored = scene("A");
    const sent: { fp: string; drawn: string; accepted: boolean }[] = [];
    let drawn = "";
    const { deps: d } = deps({
      list: () => Promise.resolve([{ id: "d", fingerprint: fingerprintOf(stored) }]), // sees A
      source: () => {
        stored = scene("B"); // the edit lands before the source read
        const snap = { fingerprint: fingerprintOf(stored), content: stored };
        stored = scene("A"); // ...and Undo restores A before the save
        return Promise.resolve(snap);
      },
      render: (elements) => ((drawn = JSON.stringify(elements)), Promise.resolve([1])),
      save: (_id, fp) => {
        const accepted = fp === fingerprintOf(stored); // Rust's recheck against what is stored now
        sent.push({ fp, drawn, accepted });
        return Promise.resolve(accepted);
      },
    });
    const report = await picturePass(d);
    expect(sent).toEqual([{ fp: fingerprintOf(scene("B")), drawn: scene("B"), accepted: false }]);
    expect(report.stale).toEqual(["d"]);
    expect(report.saved).toEqual([]);
  });

  // Fix round 2 (review R6): an open editor hears about a new picture of its drawing.
  test("v0_39 a saved picture is announced with its drawing's id; a stale one isn't", async () => {
    const heard: string[] = [];
    const stop = onPicturePublished((id) => heard.push(id));
    const { deps: d } = deps({ source: (id) => Promise.resolve({ fingerprint: `f${id}`, content: scene(id) }) });
    await pictureAfterLeave("p1", d);
    d.save = () => Promise.resolve(false);
    await pictureAfterLeave("p2", d);
    stop();
    d.save = () => Promise.resolve(true);
    await pictureAfterLeave("p3", d);
    expect(heard).toEqual(["p1"]);
  });
});

describe("v0_39 the startup pass", () => {
  const three = () =>
    Promise.resolve([
      { id: "a", fingerprint: "fa" },
      { id: "b", fingerprint: "fb" },
      { id: "c", fingerprint: "fc" },
    ]);
  const sourceOf = (id: string) => Promise.resolve({ fingerprint: `f${id}`, content: scene(id) });

  test("v0_39 renders one drawing at a time, in order", async () => {
    const t = deps({ list: three, source: sourceOf });
    const report = await picturePass(t.deps);
    expect(report).toEqual({ saved: ["a", "b", "c"], stale: [], current: [], failed: [] });
    expect(t.log.filter((l) => l.startsWith("render") || l.startsWith("save"))).toEqual([
      "render:a",
      "save:a:fa",
      "render:b",
      "save:b:fb",
      "render:c",
      "save:c:fc",
    ]);
    expect(t.overlapped()).toBe(false);
  });

  test("v0_39 a failed export skips that drawing and the pass goes on", async () => {
    const t = deps({ list: three, source: sourceOf });
    const render = t.deps.render;
    t.deps.render = (elements, files) =>
      nameOf(elements) === "b" ? Promise.reject(new Error("canvas lost")) : render(elements, files);
    const report = await picturePass(t.deps);
    expect(report.saved).toEqual(["a", "c"]);
    expect(report.failed).toEqual([{ id: "b", error: "canvas lost" }]);
    expect(t.log).not.toContain("save:b:fb");
  });

  // Review P2-6: a stored live photo that can't be read fails that drawing (no placeholder
  // picture under the full fingerprint); the next pass, with the photo readable, draws it.
  test("v0_39 an unreadable photo fails that drawing this pass; the next pass draws it", async () => {
    let photoReadable = false;
    const t = deps({ list: three, source: sourceOf });
    t.deps.files = (id) =>
      id === "b" && !photoReadable ? Promise.reject(new Error("couldn't read photo p1")) : Promise.resolve({});
    const first = await picturePass(t.deps);
    expect(first.saved).toEqual(["a", "c"]);
    expect(first.failed).toEqual([{ id: "b", error: "couldn't read photo p1" }]);
    expect(t.log).not.toContain("render:b");
    photoReadable = true;
    const second = await picturePass(t.deps);
    expect(second.saved).toContain("b");
  });

  test("v0_39 a leave and the pass never render at the same time", async () => {
    const t = deps({
      list: () =>
        Promise.resolve([
          { id: "a", fingerprint: "fa" },
          { id: "b", fingerprint: "fb" },
        ]),
      source: sourceOf,
    });
    await Promise.all([picturePass(t.deps), pictureAfterLeave("x", t.deps)]);
    expect(t.log.filter((l) => l.startsWith("render")).sort()).toEqual(["render:a", "render:b", "render:x"]);
    expect(t.overlapped()).toBe(false);
  });
});
