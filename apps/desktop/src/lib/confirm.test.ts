import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { confirmAction, currentConfirm, settleConfirm, subscribeConfirm } from "./confirm";

// v0.30.8. The queue behind `components/ConfirmDialog.tsx`. The dialog itself is
// checked in `tests/visual/confirm.spec.ts`; these cover the order of answers, which a
// screenshot can't see.

const ask = (title: string) => confirmAction({ title, okLabel: "OK" });

let unsubscribe: (() => void) | null = null;
afterEach(() => {
  // Answer anything a failed test left open, so the module's queue starts empty.
  for (let q = currentConfirm(); q; q = currentConfirm()) settleConfirm(q, false);
  unsubscribe?.();
  unsubscribe = null;
});

describe("v0_30_8 confirmAction", () => {
  test("v0_30_8 answers no when no ConfirmDialog is mounted, instead of hanging", async () => {
    const error = spyOn(console, "error").mockImplementation(() => {});
    // Raced against a timer: a promise that never settles hangs `bun test` outright
    // rather than failing it, because nothing else keeps the event loop alive.
    const hung = new Promise((r) => setTimeout(() => r("never answered"), 500));
    expect(await Promise.race([ask("Delete?"), hung])).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  test("v0_30_8 questions wait their turn and each gets its own answer", async () => {
    unsubscribe = subscribeConfirm(() => {});
    const first = ask("First?");
    const second = ask("Second?");
    expect(currentConfirm()?.title).toBe("First?");

    settleConfirm(currentConfirm()!, true);
    expect(currentConfirm()?.title).toBe("Second?");
    settleConfirm(currentConfirm()!, false);

    expect(await first).toBe(true);
    expect(await second).toBe(false);
    expect(currentConfirm()).toBeNull();
  });

  test("v0_30_8 the close Radix fires after the action's click does not answer the next question", async () => {
    unsubscribe = subscribeConfirm(() => {});
    const first = ask("First?");
    const second = ask("Second?");
    const shown = currentConfirm()!;

    settleConfirm(shown, true); // the action's onClick
    settleConfirm(shown, false); // Radix's onOpenChange(false), same event

    expect(await first).toBe(true);
    expect(currentConfirm()?.title).toBe("Second?");
    settleConfirm(currentConfirm()!, true);
    expect(await second).toBe(true);
  });

  test("v0_30_8 the dialog is told about every change", () => {
    let renders = 0;
    unsubscribe = subscribeConfirm(() => renders++);
    void ask("Delete?");
    settleConfirm(currentConfirm()!, false);
    expect(renders).toBe(2);
  });
});
