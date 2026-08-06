import { beforeEach, describe, expect, it } from "bun:test";
import { clearUndo, forgetObject, peekUndo, popUndo, pushUndo, undoDepth } from "./undo";

describe("v0_16 undo stack", () => {
  beforeEach(clearUndo);

  it("v0_16 pops entries last-in-first-out", async () => {
    const order: string[] = [];
    pushUndo({ route: "board", label: "first", undo: () => void order.push("first") });
    pushUndo({ route: "board", label: "second", undo: () => void order.push("second") });

    expect(await popUndo("board")).toBe("second");
    expect(await popUndo("board")).toBe("first");
    expect(order).toEqual(["second", "first"]);
  });

  it("v0_16 returns null and runs nothing when the stack is empty", async () => {
    expect(await popUndo("board")).toBeNull();
  });

  it("v0_16 refuses to undo an entry belonging to another view", async () => {
    // D4: a Board card move must not be silently reversed from the Notes screen.
    let ran = false;
    pushUndo({ route: "board", label: "Move", undo: () => void (ran = true) });

    expect(await popUndo("notes")).toBeNull();
    expect(ran).toBe(false);
    expect(undoDepth()).toBe(1); // still there for when you go back to the Board

    expect(await popUndo("board")).toBe("Move");
    expect(ran).toBe(true);
  });

  it("v0_16 peeks only at an entry from the current view", () => {
    pushUndo({ route: "board", label: "Move", undo: () => {} });
    expect(peekUndo("board")?.label).toBe("Move");
    expect(peekUndo("notes")).toBeNull();
    expect(undoDepth()).toBe(1); // peek does not consume
  });

  it("v0_16 awaits an async inverse before reporting success", async () => {
    let done = false;
    pushUndo({
      route: "board",
      label: "Delete",
      undo: async () => {
        await Promise.resolve();
        done = true;
      },
    });
    expect(await popUndo("board")).toBe("Delete");
    expect(done).toBe(true);
  });

  it("v0_16 consumes an entry whose inverse threw, so Ctrl+Z can't wedge", async () => {
    pushUndo({ route: "board", label: "broken", undo: () => Promise.reject(new Error("gone")) });

    // The `await` is correct at runtime and must stay — `.rejects.toThrow()` settles
    // asynchronously, and dropping it would make this assert nothing. bun:test types
    // the matcher as returning `void`, so the rule cannot see that. A types gap
    // upstream, not a bug here.
    // eslint-disable-next-line @typescript-eslint/await-thenable
    await expect(popUndo("board")).rejects.toThrow("gone");
    expect(undoDepth()).toBe(0);
  });

  it("v0_16 caps depth at 50, dropping the oldest entries", () => {
    for (let i = 0; i < 60; i++) {
      pushUndo({ route: "board", label: `e${i}`, undo: () => {} });
    }
    expect(undoDepth()).toBe(50);
    expect(peekUndo("board")?.label).toBe("e59");
  });

  it("v0_16 forgets entries for a purged object", () => {
    pushUndo({ route: "board", label: "Move", objectId: "a", undo: () => {} });
    pushUndo({ route: "board", label: "Move", objectId: "b", undo: () => {} });
    pushUndo({ route: "board", label: "Move", objectId: "a", undo: () => {} });

    forgetObject("a");
    expect(undoDepth()).toBe(1);
    expect(peekUndo("board")?.objectId).toBe("b");
  });
});
