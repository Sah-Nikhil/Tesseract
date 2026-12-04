// v0.35 round 11: the phone's own version of a note, kept after "Take the desktop's version",
// is a `sync_meta` row per copy (`apps/mobile/src/db/phoneCopySql.ts`). It holds text the
// desktop never got, so the statements run here against a real SQLite engine with the
// phone's own schema (every migration in `apps/mobile/src/db/migrations.ts`): a key that
// matched another note's copies, or an order that offered an older copy first, would only
// show up in a real engine.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import {
  DELETE_PHONE_COPY_SQL,
  GET_PHONE_COPY_SQL,
  LIST_PHONE_COPIES_SQL,
  PUT_PHONE_COPY_SQL,
  phoneCopyKey,
  phoneCopyKeyPrefix,
} from "../../apps/mobile/src/db/phoneCopySql";
import { encodePhoneCopy, parsePhoneCopy, withoutPart, type PhoneCopy } from "../../apps/mobile/src/lib/phone-copy";

function phoneDb(): Database {
  const db = new Database(":memory:");
  db.run("PRAGMA foreign_keys = OFF");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  db.run("PRAGMA foreign_keys = ON");
  return db;
}

function copy(at: number, text: string): PhoneCopy {
  return { setAsideAt: at, desktopModifiedAt: 900, title: { value: `title ${text}` }, body: { content: text, format: "tiptap" } };
}

function put(db: Database, noteId: string, c: PhoneCopy) {
  db.query(PUT_PHONE_COPY_SQL).run(phoneCopyKey(noteId, c.setAsideAt), encodePhoneCopy(c));
}

function list(db: Database, noteId: string): { key: string; copy: PhoneCopy | null }[] {
  const prefix = phoneCopyKeyPrefix(noteId);
  return (db.query(LIST_PHONE_COPIES_SQL).all(prefix.length, prefix) as { key: string; value: string }[]).map((r) => ({
    key: r.key,
    copy: parsePhoneCopy(r.value),
  }));
}

describe("v0_35 round 11: phone copies in sync_meta", () => {
  test("a note's copies come back newest first, and only that note's", () => {
    const db = phoneDb();
    put(db, "n1", copy(1_000, "first"));
    put(db, "n1", copy(20_000, "second")); // more digits: the padding must still sort it last-in, first-out
    put(db, "n10", copy(30_000, "another note")); // "n1" is a prefix of "n10"
    db.run("INSERT INTO sync_meta (key, value) VALUES ('tesseract.syncCursor', '5')");
    const n1 = list(db, "n1");
    expect(n1.map((r) => r.copy?.body?.content)).toEqual(["second", "first"]);
    expect(list(db, "n10").map((r) => r.copy?.body?.content)).toEqual(["another note"]);
  });

  test("using one part keeps the other; using the last part removes the row", () => {
    const db = phoneDb();
    const c = copy(1_000, "words");
    put(db, "n1", c);
    const key = phoneCopyKey("n1", c.setAsideAt);
    // The read-modify-write `removePhoneCopyPart` runs, in one transaction.
    const removePart = (part: "title" | "body") =>
      db.transaction(() => {
        const row = db.query(GET_PHONE_COPY_SQL).get(key) as { value: string } | null;
        const current = parsePhoneCopy(row?.value);
        if (!current) return;
        const next = withoutPart(current, part);
        if (next) db.query(PUT_PHONE_COPY_SQL).run(key, encodePhoneCopy(next));
        else db.query(DELETE_PHONE_COPY_SQL).run(key);
      })();
    removePart("title");
    expect(list(db, "n1")[0]?.copy).toEqual({ setAsideAt: 1_000, desktopModifiedAt: 900, body: c.body });
    removePart("body");
    expect(list(db, "n1")).toEqual([]);
  });
});
