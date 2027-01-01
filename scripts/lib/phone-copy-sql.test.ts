// v0.35 round 11: the phone's own version of a note, kept after "Take the desktop's version", is a
// `sync_meta` row per copy. It holds text the desktop never got, so the app's own functions run here
// on a real SQLite engine: a key that matched another note's copies, or an order that offered an older
// copy first, would only show up in one.

import { describe, expect, test } from "bun:test";

import { PUT_PHONE_COPY_SQL, phoneCopyKey, phoneCopyRescueKey } from "../../apps/mobile/src/db/phoneCopySql";
import { encodePhoneCopy, type PhoneCopy } from "../../apps/mobile/src/lib/phone-copy";
import { encodePhoneCopyRescue } from "../../apps/mobile/src/lib/phone-copy-rescue";
import { openPhone, stubNativeModules, type Phone } from "./phone-db.testkit";

stubNativeModules();
const q = await import("../../apps/mobile/src/db/queries");

function copy(at: number, text: string): PhoneCopy {
  return { setAsideAt: at, desktopModifiedAt: 900, title: { value: `title ${text}` }, body: { content: text, format: "tiptap" } };
}
const put = (p: Phone, noteId: string, c: PhoneCopy) => p.db.execute(PUT_PHONE_COPY_SQL, [phoneCopyKey(noteId, c.setAsideAt), encodePhoneCopy(c)]);
const note = (p: Phone, id: string) => q.createCapture(p.db, { id, type: "note", title: null, content: null });
const bodies = async (p: Phone, noteId: string) => (await q.listPhoneCopies(p.db, noteId)).map((r) => r.copy.body?.content);

describe("v0_35 round 11: phone copies in sync_meta", () => {
  test("a note's copies come back newest first, and only that note's", async () => {
    const p = await openPhone();
    await put(p, "n1", copy(1_000, "first"));
    await put(p, "n1", copy(20_000, "second")); // more digits: the padding must still sort it last-in, first-out
    await put(p, "n10", copy(30_000, "another note")); // "n1" is a prefix of "n10"
    p.sqlite.run("INSERT INTO sync_meta (key, value) VALUES ('tesseract.syncCursor', '5')");
    expect(await bodies(p, "n1")).toEqual(["second", "first"]);
    expect(await bodies(p, "n10")).toEqual(["another note"]);
  });

  test("using one part keeps the other; using the last part removes the row", async () => {
    const p = await openPhone();
    await note(p, "n1");
    const c = copy(1_000, "words");
    await put(p, "n1", c);
    const key = phoneCopyKey("n1", c.setAsideAt);
    expect(await q.removePhoneCopyPart(p.db, "n1", key, "title")).toBe(true);
    expect((await q.listPhoneCopies(p.db, "n1"))[0]?.copy).toEqual({ setAsideAt: 1_000, desktopModifiedAt: 900, body: c.body });
    expect(await q.removePhoneCopyPart(p.db, "n1", key, "body")).toBe(true);
    expect(await q.listPhoneCopies(p.db, "n1")).toEqual([]);
  });

  test("a part used on a note that is gone stays, because the save wrote nothing; Discard removes it", async () => {
    const p = await openPhone();
    await put(p, "gone", copy(1_000, "words"));
    const key = phoneCopyKey("gone", 1_000);
    expect(await q.removePhoneCopyPart(p.db, "gone", key, "body")).toBe(false);
    expect(await bodies(p, "gone")).toEqual(["words"]);
    expect(await q.removePhoneCopyPart(p.db, "gone", key, null)).toBe(true);
    expect(await bodies(p, "gone")).toEqual([]);
  });

  test("dismissing a rescued note's strip forgets that one and no other", async () => {
    const p = await openPhone();
    for (const id of ["kept", "dismissed"]) {
      const marker = encodePhoneCopyRescue({ fromNoteId: "old", reason: "deleted", at: 5 });
      await p.db.execute(PUT_PHONE_COPY_SQL, [phoneCopyRescueKey(id), marker]);
    }
    expect(await q.getPhoneCopyRescue(p.db, "dismissed")).not.toBeNull();
    await q.dismissPhoneCopyRescue(p.db, "dismissed");
    expect(await q.getPhoneCopyRescue(p.db, "dismissed")).toBeNull();
    expect(await q.getPhoneCopyRescue(p.db, "kept")).not.toBeNull();
  });
});
