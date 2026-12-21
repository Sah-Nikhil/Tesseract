// v0.37.2 (the user's decision of 2026-12-22) — the one clean-up of deleted memos' leftover audio.
// It deletes recordings for good, so most of these are files it must keep. Runs the real code on
// the phone's real schema, with a folder that is a list of names.

import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";

import { MIGRATIONS } from "../../apps/mobile/src/db/migrations";
import { deletedMemoAudio, MAX_GAP_MS, ORPHAN_AUDIO_SWEPT_KEY, sweepOrphanAudio, type SweepDeps } from "../../apps/mobile/src/db/orphanAudio";

const T = 1_797_890_000_000;
const UUID = "01a29aa2-bd54-7152-ba70-9a567f9a9a41";
const file = (at: number, ext = "wav") => `${at}-my04c1kn.${ext}`;

function phone(names: string[]) {
  const db = new Database(":memory:");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  const folder = new Set(names);
  const deps: SweepDeps = {
    query: async (sql, params = []) => db.query(sql).all(...params) as Record<string, unknown>[],
    list: () => [...folder],
    recorderState: () => "",
    remove: (n) => void folder.delete(n),
  };
  return {
    db,
    folder,
    deps,
    memo(id: string, createdAt: number, opts: { wav?: string; audio?: string; type?: string } = {}) {
      db.run("INSERT INTO objects (id, type, content, source, created_at, modified_at, wav_path) VALUES (?, ?, '', 'capture_stream', ?, 1, ?)", [
        id, opts.type ?? "voice_memo", createdAt, opts.wav ? `file:///data/files/memos/${opts.wav}` : null,
      ]);
      if (opts.audio) db.run("INSERT INTO attachments (id, object_id, file_path, created_at, local_path) VALUES (?, ?, '', 1, ?)", [`a-${id}`, id, `file:///data/files/memos/${opts.audio}`]);
    },
    deleted(id: string, createdAt: number, type = "voice_memo") {
      db.run("INSERT INTO stream_tombstones (object_id, type, created_at, purged_at) VALUES (?, ?, ?, 9)", [id, type, createdAt]);
    },
    swept: () => db.query("SELECT value FROM sync_meta WHERE key = ?").all(ORPHAN_AUDIO_SWEPT_KEY).length === 1,
  };
}

describe("v0_37_2 deleted memos' leftover audio", () => {
  test("v0_37_2 the device run's leftover goes, and so does one dated when its recording ended", async () => {
    const p = phone([file(T), file(T + 600_000), `${UUID}.wav`]);
    p.deleted("same-moment", T + 1);
    p.deleted("ended-later", T + 600_000 + 95_000); // 0.17.0 dates a memo at the stop
    p.deleted(UUID, T + 5_000_000); // a decoded shared recording is named after its Object
    expect(await sweepOrphanAudio(p.deps)).toEqual({ removed: 3, failed: 0, unexplained: 0 });
    expect([...p.folder]).toEqual([]);
    expect(p.swept()).toBe(true);
  });

  test("v0_37_2 every file a memo still uses is kept, as its WAV or as its audio", async () => {
    const p = phone([file(T), file(T, "m4a"), file(T + 60_000)]);
    p.memo("live", T + 10_000, { audio: file(T, "m4a") }); // its WAV is unreferenced
    p.memo("waiting", T + 70_000, { wav: file(T + 60_000) });
    p.deleted("other", T + 5); // nearer to the first file than its own memo
    expect((await sweepOrphanAudio(p.deps))?.removed).toBe(0);
    expect(p.folder.size).toBe(3);
  });

  test("v0_37_2 a recording no marker explains is kept: it may never have become a memo", async () => {
    const lost = phone([file(T)]);
    expect(await sweepOrphanAudio(lost.deps)).toEqual({ removed: 0, failed: 0, unexplained: 1 });
    // The next memo exists, or was deleted but has its own file, or is too far away.
    const next = phone([file(T)]);
    next.memo("live", T + 30_000);
    next.deleted("later", T + 60_000);
    const own = phone([file(T), file(T + 60_000)]);
    own.deleted("d", T + 90_000);
    const far = phone([file(T)]);
    far.deleted("d", T + MAX_GAP_MS + 1);
    const before = phone([file(T)]);
    before.deleted("d", T - 10_000);
    for (const p of [next, own, far, before]) {
      await sweepOrphanAudio(p.deps);
      expect(p.folder.has(file(T))).toBe(true);
    }
    expect(own.folder.has(file(T + 60_000))).toBe(false);
  });

  test("v0_37_2 another type's marker, a memo brought back and an unknown name delete nothing", async () => {
    const p = phone([file(T), `${UUID}.wav`, "notes.wav", `${T}-JOIN.wav`]);
    p.deleted("photo", T + 1, "image");
    p.deleted(UUID, T + 900_000);
    p.memo(UUID, T + 900_000);
    expect((await sweepOrphanAudio(p.deps))?.removed).toBe(0);
    expect(p.folder.size).toBe(4);
  });

  test("v0_37_2 a recording the recorder still holds is kept, and unreadable state stops everything", async () => {
    const p = phone([file(T), file(T, "m4a")]);
    p.deleted("d", T + 1);
    const state = JSON.stringify({ interrupted: [{ id: `${T}-my04c1kn` }] });
    expect((await sweepOrphanAudio({ ...p.deps, recorderState: () => state }))?.removed).toBe(0);

    for (const broken of ["recorderState", "list", "query"] as const) {
      const q = phone([file(T)]);
      q.deleted("d", T + 1);
      const fail = () => { throw new Error("unreadable"); };
      const query: SweepDeps["query"] = (sql, params) => (sql.includes("stream_tombstones") ? Promise.reject(new Error("unreadable")) : q.deps.query(sql, params));
      const deps = broken === "query" ? { ...q.deps, query } : { ...q.deps, [broken]: fail };
      expect(await sweepOrphanAudio(deps).then(() => "ran", () => "stopped")).toBe("stopped");
      expect(q.folder.size).toBe(1);
      expect(q.swept()).toBe(false); // still due
    }
  });

  test("v0_37_2 a memo restored between the decision and the delete keeps its file", async () => {
    const p = phone([file(T)]);
    p.deleted("d", T + 1);
    let reads = 0;
    const query: SweepDeps["query"] = async (sql, params) => {
      if (sql.includes("FROM attachments") && ++reads === 2) p.memo("d", T + 1, { wav: file(T) });
      return p.deps.query(sql, params);
    };
    expect((await sweepOrphanAudio({ ...p.deps, query }))?.removed).toBe(0);
    expect(p.folder.size).toBe(1);
  });

  test("v0_37_2 it runs once; a delete that failed leaves it due", async () => {
    const p = phone([file(T)]);
    p.deleted("d", T + 1);
    const locked = { ...p.deps, remove: () => { throw new Error("busy"); } };
    expect(await sweepOrphanAudio(locked)).toEqual({ removed: 0, failed: 1, unexplained: 0 });
    expect(p.swept()).toBe(false);
    expect((await sweepOrphanAudio(p.deps))?.removed).toBe(1);
    p.folder.add(file(T));
    expect(await sweepOrphanAudio(p.deps)).toBeNull();
    expect(p.folder.size).toBe(1);
  });

  test("v0_37_2 a file in use is kept even when a marker names it", () => {
    const names = [`${UUID}.wav`];
    const memos = [{ id: UUID, createdAt: T, deleted: true }];
    expect(deletedMemoAudio(names, new Set(), memos)).toEqual(names);
    expect(deletedMemoAudio(names, new Set(names), memos)).toEqual([]);
  });

  test("v0_37_2 the order of the folder and of the rows does not matter", () => {
    const memos = [{ id: "b", createdAt: T + 60_001, deleted: true }, { id: "a", createdAt: T + 1, deleted: false }];
    const names = [file(T + 60_000), file(T)];
    expect(deletedMemoAudio(names, new Set([file(T)]), memos)).toEqual([file(T + 60_000)]);
    expect(deletedMemoAudio([...names].reverse(), new Set([file(T)]), [...memos].reverse())).toEqual([file(T + 60_000)]);
  });
});
