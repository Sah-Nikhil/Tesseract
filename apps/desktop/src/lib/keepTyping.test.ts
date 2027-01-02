import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { keepTypingOnLeave } from "./keepTyping";
import { forgetNoteWritesForTests, settleNoteWritesFully } from "./noteWrites";
import { contentHash } from "./phoneEdits";
import { failedRescues, forgetHeldForTests, heldCount, heldFailure, retryHeld } from "./unsaved";

// Where a Note's unsaved typing goes once its editor is leaving and the phone changed the Note:
// kept as the Note, or a version in its history, or the clipboard, and never nowhere. Driven at the
// IPC boundary, so what is asserted is what Rust would be sent.

interface Args {
  id: string;
  patch: object;
}
let rust: Record<string, (args: Args) => unknown>;
let sent: { cmd: string; args: Record<string, unknown> }[];
const named = (cmd: string) => sent.filter((s) => s.cmd === cmd).map((s) => s.args);

const g = globalThis as { window?: unknown };
const before = g.window;
const fail = (why: string) => () => {
  throw new Error(why);
};
/** A command answered by hand. */
function held<T>() {
  let answer!: (v: T) => void;
  return { promise: new Promise<T>((r) => (answer = r)), answer: (v: T) => answer(v) };
}

beforeEach(() => {
  forgetHeldForTests();
  forgetNoteWritesForTests();
  toast.dismiss();
  sent = [];
  rust = {
    keep_desktop_typing: ({ id, patch }) => ({ object: { id, type: "note", ...patch }, phoneVersionId: "ver-phone" }),
    record_draft_version: () => "ver-draft",
    get_object: ({ id }) => ({ id, type: "note", title: "Plan", content: "PHONE" }),
    list_pending_link_reconciles: () => [],
    "plugin:clipboard-manager|write_text": () => null,
  };
  const invoke = (cmd: string, args: Args) => {
    sent.push({ cmd, args: { ...args } });
    return new Promise((resolve) => resolve(rust[cmd](args)));
  };
  g.window = Object.assign(typeof before === "object" && before ? before : {}, { __TAURI_INTERNALS__: { invoke } });
});
afterEach(() => forgetHeldForTests());
afterAll(() => {
  if (before === undefined) delete g.window;
  else delete (before as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

/** The caches a screen reads the Note from, holding the phone's text. */
function caches(id: string) {
  const qc = new QueryClient();
  const row = { id, type: "note", title: "Plan", content: "PHONE" };
  qc.setQueryData(["object", id], row);
  qc.setQueryData(["objects", "note"], [row]);
  return { qc, shows: () => [qc.getQueryData<typeof row>(["object", id])!.content, qc.getQueryData<(typeof row)[]>(["objects", "note"])![0].content] };
}
const notices = () => toast.getToasts().map((t) => ("title" in t && typeof t.title === "string" ? t.title : ""));

describe("typing left behind when the phone changed the Note", () => {
  test("the keep is sent before the call returns, and every screen shows the typing before Rust answers", async () => {
    const { qc, shows } = caches("n1");
    const keep = keepTypingOnLeave(qc, "n1", { content: "TYPED" }, "TYPED", { expected: ["base"] });
    expect(named("keep_desktop_typing")).toEqual([{ id: "n1", patch: { content: "TYPED" }, expected: ["base"] }]);
    expect(shows()).toEqual(["TYPED", "TYPED"]);
    expect(heldCount()).toBe(1); // a quit now still knows about it
    expect(await keep).toMatchObject({ ok: true, phoneVersionId: "ver-phone" });
    expect(heldCount()).toBe(0);
  });

  test("a second keep of the Note waits for the first, and may replace exactly what the first wrote", async () => {
    const { qc } = caches("n2");
    const first = held<unknown>();
    const answer = rust.keep_desktop_typing;
    rust.keep_desktop_typing = () => first.promise;
    const a = keepTypingOnLeave(qc, "n2", { content: "A" }, "A", { expected: ["base"] });
    const b = keepTypingOnLeave(qc, "n2", { content: "A B" }, "A B", { expected: ["base"] });
    await Promise.resolve();
    expect(named("keep_desktop_typing")).toHaveLength(1);
    rust.keep_desktop_typing = answer;
    first.answer({ object: { id: "n2", type: "note", content: "A" }, phoneVersionId: null });
    await Promise.all([a, b]);
    expect(named("keep_desktop_typing")[1]).toEqual({ id: "n2", patch: { content: "A B" }, expected: ["base", contentHash("A")] });
  });

  test("refused because the Note changed again: the stored text stays, and the typing is in History, an emptied Note's too", async () => {
    for (const typed of ["TYPED", ""]) {
      const { qc, shows } = caches("n3");
      sent = [];
      rust.keep_desktop_typing = fail("note-changed-elsewhere");
      rust.get_object = () => ({ id: "n3", type: "note", title: "Plan", content: "PHONE AGAIN" });
      expect(await keepTypingOnLeave(qc, "n3", { content: typed }, typed)).toEqual({ ok: false });
      expect(named("record_draft_version")).toEqual([{ id: "n3", content: typed }]);
      expect(shows()).toEqual(["PHONE AGAIN", "PHONE AGAIN"]);
      expect(heldCount()).toBe(0);
    }
    expect(notices()).toContain(
      "Couldn't save your typing as the note (the note changed again meanwhile). It's in the note's history as Unsaved typing.",
    );
  });

  test("the typing reaches History also when the stored Note can't be read", async () => {
    rust.keep_desktop_typing = fail("note-changed-elsewhere");
    rust.get_object = fail("read failed");
    await keepTypingOnLeave(caches("n4").qc, "n4", { content: "TYPED" }, "TYPED");
    expect(named("record_draft_version")).toEqual([{ id: "n4", content: "TYPED" }]);
    expect(heldCount()).toBe(0);
  });

  test("with History failing too it goes to the clipboard, with every other text in the same trouble, and stays held", async () => {
    rust.keep_desktop_typing = fail("disk full");
    rust.record_draft_version = fail("disk full");
    await keepTypingOnLeave(caches("n5").qc, "n5", { content: "{one}", title: "Plan" }, "ONE");
    await keepTypingOnLeave(caches("n6").qc, "n6", { content: "{two}", title: "Shopping" }, "TWO");
    const clipboard = named("plugin:clipboard-manager|write_text").map((a) => String(a.text));
    expect(clipboard[0]).toBe("=== Plan ===\n\nONE");
    expect(clipboard[1]).toContain("=== Plan ===\n\nONE");
    expect(clipboard[1]).toContain("=== Shopping ===\n\nTWO");
    expect(notices().join("\n")).toContain("It's on the clipboard, with the text of 1 other note.");
    // The next copy replaces the clipboard, so a quit still asks.
    expect(heldFailure()).toContain("disk full");
  });

  test("with nothing left to hold it the typing stays held, and Try again puts it in History", async () => {
    rust.keep_desktop_typing = fail("disk full");
    rust.record_draft_version = fail("disk full");
    rust["plugin:clipboard-manager|write_text"] = fail("clipboard busy");
    expect(await keepTypingOnLeave(caches("n7").qc, "n7", { content: "TYPED" }, "TYPED")).toEqual({ ok: false });
    expect(failedRescues().map((r) => r.text)).toEqual(["TYPED"]);
    expect(notices().at(-1)).toBe("Couldn't keep your typing: Error: disk full");

    rust.record_draft_version = () => "ver-draft";
    await retryHeld();
    expect(heldCount()).toBe(0);
    expect(named("record_draft_version").at(-1)).toEqual({ id: "n7", content: "TYPED" });
    await settleNoteWritesFully("n7");
  });
});
