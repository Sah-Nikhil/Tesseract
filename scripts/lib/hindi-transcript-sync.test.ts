// v0.37.1 (ADR-0060, 2026-12-10) — a voice memo's Hindi transcript through the phone's real
// writes, on bun's SQLite with every phone migration: the transcribe step's apply, the pull, the
// push read and the re-derive. `queries.ts` is the shipping code; its native imports are stubbed
// as in `upsert-from-server.test.ts`.

import { Database } from "bun:sqlite";
import { describe, expect, mock, test } from "bun:test";
import { join } from "node:path";

const MOBILE = join(import.meta.dir, "..", "..", "apps", "mobile", "src");
mock.module("expo-file-system", () => ({ File: class {}, Paths: {}, Directory: class {} }));
mock.module("expo-crypto", () => ({
  getRandomBytes: (n: number) => crypto.getRandomValues(new Uint8Array(n)),
}));
mock.module(join(MOBILE, "db", "index.ts"), () => ({ nowMs: () => Date.now(), getDb: () => null }));
mock.module(join(MOBILE, "ai", "timingLog.ts"), () => ({ recordTiming: () => {} }));

const { MIGRATIONS } = await import("../../apps/mobile/src/db/migrations");
const q = await import("../../apps/mobile/src/db/queries");
const { normalizeDevanagari, recognizerTranscript, transcriptViewOffer } = await import("../../packages/shared/src/hindi-script");
const { wrapPlainText } = await import("../../apps/mobile/src/lib/tiptap");
const { pushedTranscriptOriginal, pushedUserEditAndView } = await import("../../apps/mobile/src/lib/hindi-transcript");
const { transcriptLines } = await import("../../packages/shared/src/transcript");

type Exec = { rows: Record<string, unknown>[]; rowsAffected: number };

/** bun:sqlite behind op-sqlite's `execute` / `transaction` (an UPDATE … RETURNING returns rows). */
function adapter(db: Database) {
  const execute = async (sql: string, params: unknown[] = []): Promise<Exec> => {
    const st = db.prepare(sql);
    if (/^\s*(SELECT|WITH|PRAGMA)/i.test(sql) || /\bRETURNING\b/i.test(sql)) {
      return { rows: st.all(...(params as never[])) as Record<string, unknown>[], rowsAffected: 0 };
    }
    const r = st.run(...(params as never[]));
    return { rows: [], rowsAffected: r.changes };
  };
  type Adapter = { execute: typeof execute; transaction: (fn: (tx: Adapter) => Promise<void>) => Promise<void> };
  const a: Adapter = {
    execute,
    transaction: async (fn) => {
      db.run("BEGIN");
      try {
        await fn(a);
        db.run("COMMIT");
      } catch (e) {
        db.run("ROLLBACK");
        throw e;
      }
    },
  };
  return a as never;
}

function phone(): Database {
  const db = new Database(":memory:");
  for (const [, statements] of MIGRATIONS) for (const sql of statements) db.run(sql);
  return db;
}

const HINDI = "मुझे नहीं पता कल मिलते हैं";
const LATIN = "Mujhe nahi pata kal milte hain";
const SEGMENTS = [
  { startMs: 0, endMs: 900, text: "मुझे नहीं पता" },
  { startMs: 900, endMs: 2000, text: "कल मिलते हैं" },
];

const read = (db: Database, cols: string) => db.query(`SELECT ${cols} FROM objects WHERE id = 'm'`).get() as Record<string, unknown>;

function queued(db: Database, by: string | null = null) {
  db.run(
    "INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push, transcript_by, pending_pipeline, wav_path) " +
      "VALUES ('m', 'voice_memo', NULL, 'capture_stream', 100, 10, 0, ?, 'transcribe', '/memos/m.wav')",
    [by],
  );
}

/** What the pipeline hands `applyTranscript` for a recognizer's output. */
async function transcribe(db: Database, text: string, segments = SEGMENTS) {
  const shown = recognizerTranscript(text, segments, "latin");
  return q.applyTranscript(adapter(db), "m", wrapPlainText(shown.text), null, shown.segments, shown.original);
}

const pulled = (over: Record<string, unknown>) => ({
  id: "m",
  type: "voice_memo",
  title: null,
  aiTitle: null,
  aiSummary: null,
  content: wrapPlainText(HINDI),
  source: "capture_stream",
  createdAt: 100,
  modifiedAt: 3000,
  primaryCollectionId: null,
  pinned: false,
  listPinned: false,
  canvasId: null,
  canvasX: null,
  canvasY: null,
  deletedAt: null,
  aiEnrichedBy: null,
  contentFormat: "tiptap",
  durationMs: 5000,
  transcriptBy: "desktop",
  ...over,
});

describe("v0_37_1 the phone keeps what the recognizer wrote", () => {
  test("v0_37_1 the transcribe step stores the Latin words and lines with the Devanagari original", async () => {
    const db = phone();
    queued(db);
    expect(await transcribe(db, HINDI)).toBe(true);
    const r = read(db, "content_text, transcript_segments, transcript_original, needs_push");
    expect(r.content_text).toBe(LATIN);
    expect(JSON.parse(r.transcript_segments as string).map((s: { text: string }) => s.text)).toEqual(["Mujhe nahi pata", "kal milte hain"]);
    expect(JSON.parse(r.transcript_original as string)).toEqual({ text: HINDI, segments: SEGMENTS });
    expect(r.needs_push).toBe(1);
    // The push carries it.
    const pending = (await q.listPendingPush(adapter(db)))[0];
    expect(pushedTranscriptOriginal(pending.type, pending.transcriptOriginal)).toEqual({ transcriptOriginal: { text: HINDI, segments: SEGMENTS } });
  });

  test("v0_37_1 an English transcript has no original; a kept transcript keeps its own", async () => {
    const db = phone();
    queued(db);
    await transcribe(db, "Water the fern.", [{ startMs: 0, endMs: 900, text: "Water the fern." }]);
    expect(read(db, "content_text, transcript_original")).toEqual({ content_text: "Water the fern.", transcript_original: null });

    const kept = phone();
    queued(kept, "desktop");
    kept.run(`UPDATE objects SET content = '{"w":"D"}', transcript_original = '{"text":"डेस्कटॉप","segments":null}' WHERE id = 'm'`);
    expect(await transcribe(kept, HINDI)).toBe(false);
    expect(read(kept, "transcript_original").transcript_original).toBe('{"text":"डेस्कटॉप","segments":null}');
    // Nor does an incomplete run, whose apply has no "written" answer to go by.
    const shown = recognizerTranscript(HINDI, SEGMENTS, "latin");
    await q.applyIncompleteTranscript(adapter(kept), "m", wrapPlainText(shown.text), shown.segments, "stopped early", shown.original);
    expect(read(kept, "transcript_original").transcript_original).toBe('{"text":"डेस्कटॉप","segments":null}');
  });

  test("v0_37_1 the pull takes the desktop's original with its words; round 8: other words keep it, marked stale", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    expect(JSON.parse(read(db, "transcript_original").transcript_original as string)).toEqual({ text: HINDI, segments: null });
    await q.upsertFromServer(a, pulled({ modifiedAt: 4000, content: wrapPlainText("Water the fern.") }) as never, undefined, true);
    expect(read(db, "transcript_original, transcript_original_stale, content_text")).toEqual({
      transcript_original: JSON.stringify({ text: HINDI, segments: null }),
      transcript_original_stale: 1,
      content_text: "Water the fern.",
    });
  });

  test("v0_37_1 a script change rewrites this phone's copy only: no version, no push, never an edit", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ transcriptOriginal: { text: HINDI, segments: SEGMENTS }, transcriptSegments: SEGMENTS }) as never, undefined, true);
    expect(read(db, "content_text").content_text).toBe(HINDI);
    expect(await q.rederiveTranscripts(a, "latin")).toBe(1);
    const r = read(db, "content_text, transcript_segments, modified_at, needs_push");
    expect(r).toMatchObject({ content_text: LATIN, modified_at: 3000, needs_push: 0 });
    expect(JSON.parse(r.transcript_segments as string)[1].text).toBe("kal milte hain");
    expect(await q.rederiveTranscripts(a, "latin")).toBe(0);
    // Search finds the shown words.
    const hits = db.query("SELECT rowid FROM fts_objects WHERE fts_objects MATCH 'milte'").all();
    expect(hits).toHaveLength(1);

    // A hand edit freezes it; the original stays.
    expect(await q.setMemoTranscript(a, "m", ["mujhe nahi pata, kal milte hain!"])).toBe(true);
    expect(await q.rederiveTranscripts(a, "devanagari")).toBe(0);
    expect(read(db, "content_text").content_text).toBe("mujhe nahi pata, kal milte hain!");
    expect(read(db, "transcript_original").transcript_original).not.toBeNull();
  });

  test("v0_37_1 an older desktop's echo of the same words keeps the phone's original (fix round 1, B1)", async () => {
    const db = phone();
    queued(db);
    await transcribe(db, HINDI);
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'");
    const a = adapter(db);
    // A v0.37 desktop echoes the Latin words it was pushed, with no `transcriptOriginal`.
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptBy: null, modifiedAt: 50 }) as never, undefined, true);
    expect(JSON.parse(read(db, "transcript_original").transcript_original as string).text).toBe(HINDI);
    expect(await q.rederiveTranscripts(a, "devanagari")).toBe(1);
    expect(read(db, "content_text").content_text).toBe(HINDI);
    // Round 8: its own new words keep the original, marked stale: the words show as they came,
    // and a script change no longer touches them.
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Water the fern."), transcriptBy: "desktop", modifiedAt: 60 }) as never, undefined, true);
    expect(JSON.parse(read(db, "transcript_original").transcript_original as string).text).toBe(HINDI);
    expect(read(db, "transcript_original_stale").transcript_original_stale).toBe(1);
    expect(await q.rederiveTranscripts(a, "latin")).toBe(0);
    expect(read(db, "content_text").content_text).toBe("Water the fern.");
    // A later explicit original clears the mark.
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(HINDI), transcriptOriginal: { text: HINDI, segments: null }, modifiedAt: 70 }) as never, undefined, true);
    expect(read(db, "transcript_original_stale").transcript_original_stale).toBe(0);
  });

  test("v0_37_1 phone upgraded first, desktop later: the upgraded desktop's null on the same words keeps the phone's original (fix round 2, NEW-1)", async () => {
    // The reviewer's scenario: a v0.37.1 phone in Phone mode transcribes Hindi in Latin; the
    // original exists only here.
    const db = phone();
    queued(db);
    await transcribe(db, HINDI);
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'");
    const a = adapter(db);
    // A v0.37 desktop echoes it (no field): kept (fix round 1).
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptBy: null, modifiedAt: 50 }) as never, undefined, true);
    // The desktop upgrades (0028 leaves its column empty) and renames the memo: it serves an
    // explicit null with the same Latin words.
    await q.upsertFromServer(
      a,
      pulled({ title: "Renamed", content: wrapPlainText(LATIN), transcriptBy: null, transcriptOriginal: null, modifiedAt: 80 }) as never,
      undefined,
      true,
    );
    expect(read(db, "title").title).toBe("Renamed");
    expect(JSON.parse(read(db, "transcript_original").transcript_original as string).text).toBe(HINDI);
    expect(await q.rederiveTranscripts(a, "devanagari")).toBe(1);
    expect(read(db, "content_text").content_text).toBe(HINDI);
  });

  test("v0_37_1 a pass planned for a script no longer current writes nothing more (fix round 1, S6)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    let current: "latin" | "devanagari" = "latin";
    // The Latin pass has planned; the user switches to Devanagari before it writes.
    const stale = q.rederiveTranscripts(a, "latin", { isCurrent: () => current === "latin" });
    current = "devanagari";
    expect(await stale).toBe(0);
    expect(read(db, "content_text").content_text).toBe(HINDI);
  });

  test("v0_37_1 an ordinary sync re-derives only what it pulled; a new script, everything (fix round 1, S10)", async () => {
    const db = phone();
    const a = adapter(db);
    for (const id of ["m", "n"]) {
      await q.upsertFromServer(a, pulled({ id, transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    }
    let script: "latin" | "devanagari" = "latin";
    // No marker yet (an upgraded phone): the first pass is a full one, and is recorded.
    expect(await q.rederiveForScript(a, () => script, [])).toBe(2);
    expect(await q.getDerivedScript(a)).toBe(q.derivedMarker("latin"));
    // A row put back into Devanagari behind the marker's back is left alone by a sync that did
    // not pull it, and re-derived by one that did.
    db.run(`UPDATE objects SET content_text = '${HINDI}' WHERE id = 'n'`);
    expect(await q.rederiveForScript(a, () => script, [])).toBe(0);
    expect(await q.rederiveForScript(a, () => script, ["n"])).toBe(1);
    // A changed script runs a full pass whatever was pulled.
    script = "devanagari";
    expect(await q.rederiveForScript(a, () => script, [])).toBe(2);
    expect(await q.getDerivedScript(a)).toBe(q.derivedMarker("devanagari"));
    // Fix round 2 (NEW-4): a marker from another romanizer revision (here a pre-revision one)
    // is a reason for a full pass too, so a new spelling reaches every memo.
    db.run("UPDATE sync_meta SET value = 'devanagari' WHERE key = 'tesseract.hindiScriptDerived'");
    db.run(`UPDATE objects SET content_text = 'stale' WHERE id = 'n'`);
    expect(await q.rederiveForScript(a, () => script, [])).toBe(1);
    expect(await q.getDerivedScript(a)).toBe(q.derivedMarker("devanagari"));
  });

  test("v0_37_1 rows taken from the desktop's push answer join the re-derive list (fix round 2, NEW-5)", async () => {
    const { readFileSync } = await import("node:fs");
    const sync = readFileSync(join(MOBILE, "api", "sync.ts"), "utf8").split("\r\n").join("\n");
    const kept = sync.indexOf("for (const { obj, sentModifiedAt } of keptByDesktop) {\n    if (obj.type === 'voice_memo') pulledMemoIds.push(obj.id);");
    const taken = sync.indexOf("for (const { row, current } of pushStep.takeDesktop) {\n    if (current.type === 'voice_memo') pulledMemoIds.push(current.id);");
    const rederive = sync.indexOf("rederiveForScript(db, () => hindiScriptStore.get().value, pulledMemoIds)");
    expect(kept).toBeGreaterThan(0);
    expect(taken).toBeGreaterThan(kept);
    expect(rederive).toBeGreaterThan(taken);
    expect(sync.indexOf("const pulledMemoIds: string[] = [];")).toBeLessThan(kept);
  });

  test("v0_37_1 round 6: a spelling fix is offered, learned only on yes, sent once, and spells new memos only", async () => {
    const db = phone();
    const a = adapter(db);
    // Words the romanizer still spells phonetically (round 5 reads टेलीविजन as English).
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Kal kupan par saphed aaya"), transcriptOriginal: { text: "कल कूपन पर सफेद आया", segments: null } }) as never, undefined, true);
    await q.upsertFromServer(a, pulled({ id: "w", content: wrapPlainText("Kupan dekho"), transcriptOriginal: { text: "कूपन देखो", segments: null } }) as never, undefined, true);
    await q.rederiveForScript(a, () => "latin", []); // this build's first full pass, done
    // "aaya" -> "aayi" is a different word the recognizer misheard: not offered (B-1).
    const edit = "Kal coupon par safed aayi";
    const asked = await q.memoSpellingSuggestions(a, "m", edit);
    expect(asked.map((s) => s.latin).sort()).toEqual(["coupon", "safed"]);
    expect(await q.setMemoTranscript(a, "m", [edit])).toBe(true);
    expect(await q.pendingOverrides(a)).toEqual([]);
    expect((await q.loadOverrides(a)).size).toBe(0);
    // Yes to one of them.
    await q.learnSpelling(a, "कूपन", "coupon", 1_000);
    const pending = await q.pendingOverrides(a);
    expect(pending).toEqual([{ word: normalizeDevanagari("कूपन"), latin: "coupon", updatedAt: 1_000, deleted: false }]);
    // No memo is rewritten when a spelling is learned, not even at the next sync.
    expect(await q.rederiveForScript(a, () => "latin", [])).toBe(0);
    expect(db.query("SELECT content_text FROM objects WHERE id = 'w'").get()).toEqual({ content_text: "Kupan dekho" });
    // The desktop answers with it (same time) and one of its own: ours stops being pending
    // (round 7: the sync acknowledges what it sent, then merges the answer).
    await q.ackSentOverrides(a, pending);
    await q.mergeServedOverrides(a, [...pending, { word: "दिल्ली", latin: "Delhi", updatedAt: 1_000 }]);
    expect(await q.pendingOverrides(a)).toEqual([]);
    expect((await q.loadOverrides(a)).get("दिल्ली")).toBe("Delhi");
    // New memos use it.
    const shown = recognizerTranscript("कूपन दिल्ली गई", [], "latin", await q.loadOverrides(a));
    expect(shown.text).toBe("Coupon Delhi gai");
    // A delete is a tombstone that goes out, and an older served spelling doesn't bring it back.
    await q.forgetSpelling(a, normalizeDevanagari("कूपन"), 2_000);
    expect((await q.loadOverrides(a)).has(normalizeDevanagari("कूपन"))).toBe(false);
    expect(await q.pendingOverrides(a)).toEqual([{ word: normalizeDevanagari("कूपन"), latin: "coupon", updatedAt: 2_000, deleted: true }]);
    await q.mergeServedOverrides(a, [{ word: normalizeDevanagari("कूपन"), latin: "coupon", updatedAt: 1_500 }]);
    expect((await q.loadOverrides(a)).has(normalizeDevanagari("कूपन"))).toBe(false);
    expect((await q.listLearnedSpellings(a)).map((x) => x.word)).toEqual(["दिल्ली"]);
    // A served delete that is newer removes ours.
    await q.mergeServedOverrides(a, [{ word: "दिल्ली", latin: "Delhi", updatedAt: 3_000, deleted: true }]);
    expect(await q.listLearnedSpellings(a)).toEqual([]);
    // A second edit of the now-frozen memo offers nothing, nor an edit of words that are not
    // the derived Latin.
    expect(await q.memoSpellingSuggestions(a, "m", "Kal TV par safed aayi")).toEqual([]);
    expect(await q.memoSpellingSuggestions(a, "w", "Something coopon dekho")).toEqual([]);
  });

  test("v0_37_1 round 3: memos from before v0.37.1 are converted once in the full pass; a hand edit is left alone", async () => {
    const db = phone();
    const a = adapter(db);
    const old = (id: string, words: string, by: string | null) =>
      db.run(
        "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push, transcript_by) VALUES (?, 'voice_memo', ?, ?, 'capture_stream', 1, 40, 0, ?)",
        [id, wrapPlainText(words), words, by],
      );
    old("hindi", HINDI, null);
    old("edited", HINDI, "user");
    old("english", "Water the fern.", null);
    expect(await q.rederiveForScript(a, () => "latin", [])).toBe(1);
    const r = db.query("SELECT content_text, modified_at, needs_push, transcript_original FROM objects WHERE id = 'hindi'").get() as Record<string, unknown>;
    expect(r).toMatchObject({ content_text: LATIN, modified_at: 40, needs_push: 0 });
    expect(JSON.parse(r.transcript_original as string).text).toBe(HINDI);
    expect(db.query("SELECT content_text, transcript_original FROM objects WHERE id = 'edited'").get()).toEqual({ content_text: HINDI, transcript_original: null });
    expect(db.query("SELECT transcript_original FROM objects WHERE id = 'english'").get()).toEqual({ transcript_original: null });
    expect(await q.backfillOriginals(a)).toBe(0);
  });

  test("v0_37_1 round 3: Show original replaces a Latin hand edit with the Devanagari, kept as the user's", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    await q.setMemoTranscript(a, "m", ["mujhe nahi pata, kal milte hain!"]);
    const learnedBefore = (await q.loadOverrides(a)).size;
    await q.setMemoTranscript(a, "m", [HINDI]);
    const r = db.query("SELECT content_text, transcript_by, needs_push FROM objects WHERE id = 'm'").get();
    expect(r).toEqual({ content_text: HINDI, transcript_by: "user", needs_push: 1 });
    expect((await q.loadOverrides(a)).size).toBe(learnedBefore);
  });

  test("v0_37_1 round 6: a learned or pulled spelling is no reason for a full pass (new memos only)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ transcriptOriginal: { text: "कूपन देखो", segments: null }, content: wrapPlainText("कूपन देखो") }) as never, undefined, true);
    expect(await q.rederiveForScript(a, () => "latin", [])).toBe(1);
    expect(read(db, "content_text").content_text).toBe("Kupan dekho");
    await q.mergeServedOverrides(a, [{ word: "कूपन", latin: "coupon", updatedAt: 5 }]);
    expect(await q.rederiveForScript(a, () => "latin", [])).toBe(0);
    expect(read(db, "content_text").content_text).toBe("Kupan dekho");
    // A marker written by round 3 (with a fingerprint) runs one last full pass; round 7 (review
    // B2): it spells the memo with its own pinned spellings (none), so nothing changes.
    db.run("UPDATE sync_meta SET value = 'latin@3#1.abc' WHERE key = 'tesseract.hindiScriptDerived'");
    expect(await q.rederiveForScript(a, () => "latin", [])).toBe(0);
    expect(read(db, "content_text").content_text).toBe("Kupan dekho");
  });

  const kept = (db: Database) =>
    db.query("SELECT content_text, transcript_user_edit AS edit, transcript_view AS view, needs_push, modified_at FROM objects WHERE id = 'm'").get() as Record<string, unknown>;

  test("v0_37_1 round 4: Show the original keeps the Latin edit; Back to my edit restores it exactly; Latin shows the edit", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null }, transcriptBy: null }) as never, undefined, true);
    const edit = ["Mujhe nahi pata!", "Kal milte hain, theek?"];
    await q.setMemoTranscript(a, "m", edit);
    expect(kept(db)).toMatchObject({ edit: edit.join("\n"), view: null });
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'");
    const before = kept(db).modified_at as number;
    expect(await q.setTranscriptView(a, "m", "original", "devanagari")).toBe(true);
    expect(kept(db)).toMatchObject({ content_text: HINDI, edit: edit.join("\n"), view: "original", needs_push: 1 });
    expect(kept(db).modified_at as number).toBeGreaterThan(before);
    // The push carries both.
    const p = (await q.listPendingPush(a))[0];
    expect(pushedUserEditAndView(p.type, p.transcriptUserEdit, p.transcriptView)).toEqual({ transcriptUserEdit: edit.join("\n"), transcriptView: "original" });
    // Latin shows the edit, Devanagari the chosen original again.
    await q.rederiveTranscripts(a, "latin");
    expect(read(db, "content").content).toBe(JSON.stringify({ type: "doc", content: edit.map((t) => ({ type: "paragraph", content: [{ type: "text", text: t }] })) }));
    await q.rederiveTranscripts(a, "devanagari");
    expect(kept(db).content_text).toBe(HINDI);
    // Back to the edit, exactly (its paragraphs too).
    expect(await q.setTranscriptView(a, "m", "edit", "devanagari")).toBe(true);
    expect(read(db, "content").content).toBe(JSON.stringify({ type: "doc", content: edit.map((t) => ({ type: "paragraph", content: [{ type: "text", text: t }] })) }));
    expect(kept(db).view).toBeNull();
    // A new hand edit while the original shows becomes the edit (Devanagari).
    await q.setTranscriptView(a, "m", "original", "devanagari");
    await q.setMemoTranscript(a, "m", ["मुझे पता है"]);
    expect(kept(db)).toMatchObject({ content_text: "मुझे पता है", edit: "मुझे पता है", view: null });
  });

  test("v0_37_1 round 4: an edit from before round 4 is kept the first time its original is shown", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("mujhe nahi pata!"), transcriptBy: "user", transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    db.run("UPDATE objects SET transcript_user_edit = NULL WHERE id = 'm'");
    await q.setTranscriptView(a, "m", "original", "devanagari");
    expect(kept(db)).toMatchObject({ content_text: HINDI, edit: "mujhe nahi pata!", view: "original" });
    await q.setTranscriptView(a, "m", "edit", "devanagari");
    expect(kept(db).content_text).toBe("mujhe nahi pata!");
  });

  test("v0_37_1 round 4: the pull takes a new desktop's edit and view; an older desktop's same words keep them, new words clear them", async () => {
    const db = phone();
    const a = adapter(db);
    const edit = "mujhe nahi pata!";
    await q.upsertFromServer(
      a,
      pulled({ content: wrapPlainText(HINDI), transcriptBy: "user", transcriptOriginal: { text: HINDI, segments: null }, transcriptUserEdit: edit, transcriptView: "original" }) as never,
      undefined,
      true,
    );
    expect(kept(db)).toMatchObject({ edit, view: "original" });
    // An older desktop renames it: no fields, the original's words. Both kept.
    await q.upsertFromServer(a, pulled({ title: "R", content: wrapPlainText(HINDI), transcriptBy: "user", modifiedAt: 4000 }) as never, undefined, true);
    expect(kept(db)).toMatchObject({ edit, view: "original" });
    // A new desktop goes back to the edit (explicit null view).
    await q.upsertFromServer(
      a,
      pulled({ content: wrapPlainText(edit), transcriptBy: "user", transcriptOriginal: { text: HINDI, segments: null }, transcriptUserEdit: edit, transcriptView: null, modifiedAt: 5000 }) as never,
      undefined,
      true,
    );
    expect(kept(db)).toMatchObject({ edit, view: null });
    // An older desktop's new words clear the kept edit.
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Water the fern."), transcriptBy: "user", modifiedAt: 6000 }) as never, undefined, true);
    expect(kept(db)).toMatchObject({ edit: null, view: null });
  });
});

describe("v0_37_1 round 6 on the phone: old memos and the original's lines", () => {
  test("v0_37_1 a Devanagari memo pulled with no original follows the setting at the next ordinary sync (review N-7)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.rederiveForScript(a, () => "latin", []); // the first full pass, done
    // Pushed to the desktop by a v0.37 phone and pulled here as it was: no original.
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(HINDI), transcriptOriginal: null }) as never, undefined, true);
    expect(read(db, "content_text").content_text).toBe(HINDI);
    expect(await q.rederiveForScript(a, () => "latin", ["m"])).toBe(1);
    expect(read(db, "content_text").content_text).toBe(LATIN);
    expect(JSON.parse(read(db, "transcript_original").transcript_original as string).text).toBe(HINDI);
  });

  test("v0_37_1 while an edited memo shows its original, it has the original's timed lines (review N-4)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: SEGMENTS }, transcriptBy: null }) as never, undefined, true);
    await q.setMemoTranscript(a, "m", ["Mujhe nahi pata!"]);
    expect(read(db, "transcript_segments").transcript_segments).toBeNull();
    expect(await q.setTranscriptView(a, "m", "original", "devanagari")).toBe(true);
    expect(JSON.parse(read(db, "transcript_segments").transcript_segments as string)).toEqual(SEGMENTS);
    await q.rederiveTranscripts(a, "latin");
    expect(read(db, "transcript_segments").transcript_segments).toBeNull();
  });
});


// v0.37.1 round 7: the review of rounds 4–6 (tmp/review-v0.37.1-rounds4-6.md), its scenarios on
// the phone's production statements.
describe("v0_37_1 round 7 on the phone", () => {
  /** What the pipeline does for a new memo: queued, then transcribed with the spellings that apply now. */
  const transcribeNew = async (db: Database, id: string, text: string) => {
    db.run(
      "INSERT INTO objects (id, type, content, source, created_at, modified_at, needs_push, pending_pipeline, wav_path) " +
        "VALUES (?, 'voice_memo', NULL, 'capture_stream', 100, 10, 0, 'transcribe', ?)",
      [id, "/memos/" + id + ".wav"],
    );
    const a = adapter(db);
    const shown = recognizerTranscript(text, [], "latin", await q.loadOverrides(a));
    return q.applyTranscript(a, id, wrapPlainText(shown.text), null, shown.segments, shown.original);
  };
  const original = (db: Database, id = "m") =>
    db.query(`SELECT transcript_original FROM objects WHERE id = '${id}'`).get() as { transcript_original: string | null };

  test("v0_37_1 an older desktop's echo of the edited words never erases the original (review B1)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: SEGMENTS }, transcriptBy: null }) as never, undefined, true);
    const edit = "Mujhe nahi pata, kal milte hain!";
    await q.setMemoTranscript(a, "m", [edit]);
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'"); // the older desktop took the push
    // Its rename comes back with the exact edited words and nothing about originals.
    await q.upsertFromServer(a, pulled({ title: "Renamed", content: wrapPlainText(edit), transcriptBy: "user", modifiedAt: 9000 }) as never, undefined, true);
    expect(JSON.parse(original(db).transcript_original as string)).toEqual({ text: HINDI, segments: SEGMENTS });
  });

  test("v0_37_1 an echo spelled with a since-deleted spelling keeps the original (review B1)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.rederiveForScript(a, () => "latin", []);
    await q.learnSpelling(a, "कूपन", "coupon", 1_000);
    // Transcribed here with the spelling: "Coupon dekho", the spelling pinned with it.
    expect(await transcribeNew(db, "m", "कूपन देखो")).toBe(true);
    expect(read(db, "content_text").content_text).toBe("Coupon dekho");
    await q.forgetSpelling(a, normalizeDevanagari("कूपन"), 2_000);
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'");
    await q.upsertFromServer(a, pulled({ title: "Renamed", content: wrapPlainText("Coupon dekho"), modifiedAt: 9000 }) as never, undefined, true);
    expect(JSON.parse(original(db).transcript_original as string).text).toBe("कूपन देखो");
    expect(read(db, "content_text").content_text).toBe("Coupon dekho");
  });

  test("v0_37_1 learning or deleting a spelling never changes a memo already transcribed: pulls, full passes, script round trips (review B2)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Kupan dekho"), transcriptOriginal: { text: "कूपन देखो", segments: null } }) as never, undefined, true);
    await q.rederiveForScript(a, () => "latin", []);
    expect(read(db, "content_text").content_text).toBe("Kupan dekho");
    await q.learnSpelling(a, "कूपन", "coupon", 1_000);
    // A title-only pull, an ordinary sync's re-derive of it, a forced full pass, a round trip.
    await q.upsertFromServer(a, pulled({ title: "Renamed", content: wrapPlainText("Kupan dekho"), transcriptOriginal: { text: "कूपन देखो", segments: null }, modifiedAt: 9000 }) as never, undefined, true);
    await q.rederiveForScript(a, () => "latin", ["m"]);
    db.run("DELETE FROM sync_meta WHERE key = 'tesseract.hindiScriptDerived'");
    await q.rederiveForScript(a, () => "latin", []);
    await q.rederiveTranscripts(a, "devanagari");
    await q.rederiveTranscripts(a, "latin");
    expect(read(db, "content_text").content_text).toBe("Kupan dekho");
    // The other way: a memo transcribed with the spelling keeps it after the spelling is deleted.
    expect(await transcribeNew(db, "n", "कूपन लाओ")).toBe(true);
    const n = () => (db.query("SELECT content_text FROM objects WHERE id = 'n'").get() as { content_text: string }).content_text;
    expect(n()).toBe("Coupon lao");
    await q.forgetSpelling(a, normalizeDevanagari("कूपन"), 2_000);
    await q.rederiveForScript(a, () => "latin", ["n"]);
    db.run("DELETE FROM sync_meta WHERE key = 'tesseract.hindiScriptDerived'");
    await q.rederiveForScript(a, () => "latin", []);
    expect(n()).toBe("Coupon lao");
  });

  test("v0_37_1 a spelling learned elsewhere doesn't hide a question on an older memo (review S3)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Kupan par saphed"), transcriptOriginal: { text: "कूपन पर सफेद", segments: null } }) as never, undefined, true);
    await q.learnSpelling(a, "कूपन", "coupon", 1_000);
    expect(await q.memoSpellingSuggestions(a, "m", "Kupan par safed")).toEqual([{ word: normalizeDevanagari("सफेद"), latin: "safed" }]);
  });
});

describe("v0_37_1 round 7: a confirmed spelling always lands (review S4)", () => {
  test("v0_37_1 a Yes after a tombstone from a clock ahead still lands and goes out", async () => {
    const db = phone();
    const a = adapter(db);
    await q.mergeServedOverrides(a, [{ word: "कूपन", latin: "coupon", updatedAt: 5_000, deleted: true }]);
    await q.learnSpelling(a, "कूपन", "coupon", 3_000);
    expect((await q.loadOverrides(a)).get("कूपन")).toBe("coupon");
    expect(await q.pendingOverrides(a)).toEqual([{ word: "कूपन", latin: "coupon", updatedAt: 5_001, deleted: false }]);
  });

  test("v0_37_1 the reply to a push acknowledges only what was sent; a choice made meanwhile stays pending", async () => {
    const db = phone();
    const a = adapter(db);
    await q.learnSpelling(a, "कूपन", "coupon", 10);
    const sent = await q.pendingOverrides(a);
    // While the push is out, the user changes it here.
    await q.learnSpelling(a, "कूपन", "cupon", 10);
    await q.ackSentOverrides(a, sent);
    await q.mergeServedOverrides(a, sent);
    expect((await q.loadOverrides(a)).get("कूपन")).toBe("cupon");
    expect((await q.pendingOverrides(a)).map((o) => o.latin)).toEqual(["cupon"]);
    // A served spelling from another device at the same time as a pending one here stays out.
    await q.learnSpelling(a, "सफेद", "safed", 20);
    await q.mergeServedOverrides(a, [{ word: "सफेद", latin: "safaid", updatedAt: 20 }]);
    expect((await q.loadOverrides(a)).get("सफेद")).toBe("safed");
    // Once sent and acknowledged, an equal-time served row may replace it.
    await q.ackSentOverrides(a, await q.pendingOverrides(a));
    expect(await q.pendingOverrides(a)).toEqual([]);
  });
});

// v0.37.1 round 8 (tmp/review-v0.37.1-round7.md): a peer never deletes an original; words that
// don't match keep it, marked stale. The reviewer's scenarios on the phone's production statements.
describe("v0_37_1 round 8 on the phone: originals are never deleted by a peer", () => {
  const ORIG = "कलम उठाओ";
  const OLD_SEGS = [{ startMs: 0, endMs: 900, text: "कलम उठाओ" }];
  const state = (db: Database) =>
    db.query("SELECT content_text, transcript_original, transcript_original_stale, transcript_segments FROM objects WHERE id = 'm'").get() as {
      content_text: string;
      transcript_original: string | null;
      transcript_original_stale: number;
      transcript_segments: string | null;
    };
  /** A memo from before revision 4: shown in round 6's loanword spelling ("Column uthao"). */
  const roundSixMemo = (db: Database) => {
    db.run(
      "INSERT INTO objects (id, type, content, content_text, source, created_at, modified_at, needs_push, transcript_original, transcript_segments) " +
        "VALUES ('m', 'voice_memo', ?, 'Column uthao', 'capture_stream', 100, 3000, 0, ?, ?)",
      [wrapPlainText("Column uthao"), JSON.stringify({ text: ORIG, segments: OLD_SEGS }), JSON.stringify([{ startMs: 0, endMs: 900, text: "Column uthao" }])],
    );
    db.run("INSERT INTO sync_meta (key, value) VALUES ('tesseract.hindiScriptDerived', 'latin@3')");
  };

  test("v0_37_1 after the revision-4 pass, an older peer's rename with round 6's words keeps the only original (review finding 1)", async () => {
    const db = phone();
    const a = adapter(db);
    roundSixMemo(db);
    await q.rederiveForScript(a, () => "latin", []);
    expect(state(db).content_text).toBe("Kalam uthao");
    // A pre-original peer renames it, replaying round 6's words, nothing about originals.
    await q.upsertFromServer(a, pulled({ title: "Renamed", content: wrapPlainText("Column uthao"), modifiedAt: 9000 }) as never, undefined, true);
    const s = state(db);
    expect(JSON.parse(s.transcript_original as string)).toEqual({ text: ORIG, segments: OLD_SEGS });
    expect(s.transcript_original_stale).toBe(1);
    expect(s.content_text).toBe("Column uthao");
    // Nothing derives over the peer's words while it is stale, and nothing is lost.
    await q.rederiveTranscripts(a, "devanagari");
    await q.rederiveTranscripts(a, "latin");
    expect(state(db).content_text).toBe("Column uthao");
    expect(JSON.parse(state(db).transcript_original as string).text).toBe(ORIG);
  });

  test("v0_37_1 a round-6 peer's original without the pinned spellings keeps this phone's pins (review finding 2)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(
      a,
      pulled({ content: wrapPlainText("Coupon dekho"), transcriptOriginal: { text: "कूपन देखो", segments: null, spellings: { कूपन: "coupon" } } }) as never,
      undefined,
      true,
    );
    await q.rederiveTranscripts(a, "latin");
    expect(state(db).content_text).toBe("Coupon dekho");
    // The round-6 desktop renames it and serves the same original, rebuilt without `spellings`.
    await q.upsertFromServer(a, pulled({ title: "Renamed", content: wrapPlainText("Coupon dekho"), transcriptOriginal: { text: "कूपन देखो", segments: null }, modifiedAt: 9000 }) as never, undefined, true);
    expect(JSON.parse(state(db).transcript_original as string).spellings).toEqual({ कूपन: "coupon" });
    await q.rederiveTranscripts(a, "devanagari");
    await q.rederiveTranscripts(a, "latin");
    expect(state(db).content_text).toBe("Coupon dekho");
  });

  test("v0_37_1 the same display with new timings is new words: the new timings stay, nothing derives over them (review finding 3)", async () => {
    const db = phone();
    const a = adapter(db);
    roundSixMemo(db);
    const NEW = [{ startMs: 300, endMs: 2300, text: "Column uthao" }];
    // Before this phone's revision pass, a newer Latin-only transcript with the very same words.
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Column uthao"), transcriptOriginal: null, transcriptSegments: NEW, modifiedAt: 9000 }) as never, undefined, true);
    expect(state(db).transcript_original_stale).toBe(1);
    await q.rederiveForScript(a, () => "latin", []);
    await q.rederiveTranscripts(a, "devanagari");
    expect(state(db).content_text).toBe("Column uthao");
    expect(JSON.parse(state(db).transcript_segments as string)).toEqual(NEW);
    expect(JSON.parse(state(db).transcript_original as string).text).toBe(ORIG);
  });

  test("v0_37_1 a stale memo offers no spelling question and no view switch, and pushes its original as stale", async () => {
    const db = phone();
    const a = adapter(db);
    roundSixMemo(db);
    db.run("UPDATE objects SET transcript_original_stale = 1, content_text = 'Kalam uthao', content = ? WHERE id = 'm'", [wrapPlainText("Kalam uthao")]);
    expect(await q.memoSpellingSuggestions(a, "m", "Kalam uthaao")).toEqual([]);
    await q.setMemoTranscript(a, "m", ["Kalam uthaao"]);
    expect(await q.setTranscriptView(a, "m", "original", "devanagari")).toBe(false);
    const p = (await q.listPendingPush(a))[0];
    expect(pushedTranscriptOriginal(p.type, p.transcriptOriginal, p.transcriptOriginalStale)).toEqual({ transcriptOriginal: null, transcriptOriginalStale: true });
  });
});

// v0.37.1 round 9 (tmp/review-v0.37.1-round8.md): the remaining ways a peer's row could cost an
// original or its explanation, on the phone's production statements.
describe("v0_37_1 round 9 on the phone: no pull deletes an original", () => {
  const cols = "type, transcript_original, transcript_original_stale, transcript_segments, transcript_user_edit, transcript_view";

  test("v0_37_1 a row that arrives as another type keeps the memo's original, lines, pins, edit and view (review finding 1)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(
      a,
      pulled({
        content: wrapPlainText("Coupon dekho"),
        transcriptSegments: [{ startMs: 0, endMs: 900, text: "Coupon dekho" }],
        transcriptOriginal: { text: "कूपन देखो", segments: [{ startMs: 0, endMs: 900, text: "कूपन देखो" }], spellings: { कूपन: "coupon" } },
        transcriptUserEdit: null,
        transcriptView: null,
      }) as never,
      undefined,
      true,
    );
    const before = read(db, cols);
    expect(JSON.parse(before.transcript_original as string).spellings).toEqual({ कूपन: "coupon" });
    await q.upsertFromServer(a, pulled({ type: "note", content: wrapPlainText("Some note words"), modifiedAt: 9000 }) as never, undefined, true);
    expect(read(db, cols)).toEqual({ ...before, type: "note" });
  });

  test("v0_37_1 an older desktop's timing lines on the same words keep the original current, and it takes them (review finding 5)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(
      a,
      pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null }, transcriptSegments: null }) as never,
      undefined,
      true,
    );
    expect(read(db, "transcript_segments").transcript_segments).toBeNull();
    // The older desktop timed the memo (no clock moved) and serves its words with lines, no original.
    const LINES = [
      { startMs: 0, endMs: 1000, text: "Mujhe nahi pata" },
      { startMs: 1000, endMs: 2500, text: "kal milte hain" },
    ];
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptSegments: LINES }) as never, undefined, true);
    const s = read(db, "transcript_original, transcript_original_stale");
    expect(s.transcript_original_stale).toBe(0);
    expect(JSON.parse(s.transcript_original as string).segments).toEqual([
      { startMs: 0, endMs: 1000, text: "मुझे नहीं पता" },
      { startMs: 1000, endMs: 2500, text: "कल मिलते हैं" },
    ]);
    // The script switch still works, with the times.
    await q.rederiveTranscripts(a, "devanagari");
    expect(read(db, "content_text").content_text).toBe(HINDI);
    expect(JSON.parse(read(db, "transcript_segments").transcript_segments as string)[1]).toEqual({ startMs: 1000, endMs: 2500, text: "कल मिलते हैं" });
    // A later echo of the same words and lines stays current.
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptSegments: LINES, modifiedAt: 3100 }) as never, undefined, true);
    expect(read(db, "transcript_original_stale").transcript_original_stale).toBe(0);
  });

  test("v0_37_1 a first sync keeps the desktop's stale mark, so the memo explains itself (review finding 6)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(
      a,
      pulled({ content: wrapPlainText("Water the fern."), transcriptOriginal: null, transcriptOriginalStale: true }) as never,
      undefined,
      true,
    );
    expect(read(db, "transcript_original, transcript_original_stale")).toEqual({ transcript_original: null, transcript_original_stale: 1 });
    const memo = (await q.getObject(a, "m")) as never as { transcriptOriginal: unknown; transcriptBy: string; transcriptView: unknown; transcriptOriginalStale: boolean };
    expect(transcriptViewOffer("devanagari", memo.transcriptOriginal, memo.transcriptBy, memo.transcriptView, "Water the fern.", memo.transcriptOriginalStale)).toBe("stale");
    // Pushed back with the mark; a later explicit original clears it.
    expect(pushedTranscriptOriginal("voice_memo", null, true)).toEqual({ transcriptOriginal: null, transcriptOriginalStale: true });
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null }, modifiedAt: 4000 }) as never, undefined, true);
    expect(read(db, "transcript_original_stale").transcript_original_stale).toBe(0);
  });
});

// v0.37.1 round 10 (tmp/review-v0.37.1-round9.md, findings 2 and 3), on the phone's production
// pull and re-derive.
describe("v0_37_1 round 10 on the phone: a returning memo and a loanword timing pass", () => {
  const lines = (db: Database) => {
    const r = read(db, "content_text, transcript_segments");
    const segs = r.transcript_segments ? JSON.parse(r.transcript_segments as string) : null;
    return transcriptLines([r.content_text as string], segs)?.map((s) => s.text) ?? null;
  };

  test("v0_37_1 memo, then a note, then a memo with the note's words: the old original never shows as current (review finding 2)", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    await q.upsertFromServer(a, pulled({ type: "note", content: wrapPlainText("Water the fern."), modifiedAt: 4000 }) as never, undefined, true);
    // The same id returns as a memo with the note's words and no original field (an older desktop).
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Water the fern."), modifiedAt: 5000 }) as never, undefined, true);
    const r = read(db, "type, content_text, transcript_original, transcript_original_stale");
    expect(r.type).toBe("voice_memo");
    expect(r.content_text).toBe("Water the fern.");
    expect(r.transcript_original_stale).toBe(1);
    expect(JSON.parse(r.transcript_original as string).text).toBe(HINDI);
    for (const script of ["latin", "devanagari", "latin"] as const) {
      await q.rederiveTranscripts(a, script);
      expect(read(db, "content_text").content_text).toBe("Water the fern.");
    }
    // A memo that returns with its own original's words is still that original, current.
    const db2 = phone();
    const a2 = adapter(db2);
    await q.upsertFromServer(a2, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    await q.upsertFromServer(a2, pulled({ type: "note", content: wrapPlainText("Water the fern."), modifiedAt: 4000 }) as never, undefined, true);
    await q.upsertFromServer(a2, pulled({ content: wrapPlainText(LATIN), modifiedAt: 5000 }) as never, undefined, true);
    expect(read(db2, "transcript_original_stale").transcript_original_stale).toBe(0);
  });

  test("v0_37_1 an older desktop's lines around a loanword keep timed playback in both scripts (review finding 3)", async () => {
    const db = phone();
    const a = adapter(db);
    const ORIGINAL = "अभी चैट जीपीटी खोलो";
    const WORDS = "Abhi ChatGPT kholo";
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(WORDS), transcriptOriginal: { text: ORIGINAL, segments: null }, transcriptSegments: null }) as never, undefined, true);
    const LINES = [
      { startMs: 0, endMs: 500, text: "Abhi" },
      { startMs: 500, endMs: 1000, text: "ChatGPT kholo" },
    ];
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(WORDS), transcriptSegments: LINES, modifiedAt: 3100 }) as never, undefined, true);
    const s = read(db, "transcript_original, transcript_original_stale");
    expect(s.transcript_original_stale).toBe(0);
    expect(JSON.parse(s.transcript_original as string).segments).toEqual([
      { startMs: 0, endMs: 500, text: "अभी" },
      { startMs: 500, endMs: 1000, text: "चैट जीपीटी खोलो" },
    ]);
    await q.rederiveTranscripts(a, "latin");
    expect(read(db, "content_text").content_text).toBe(WORDS);
    expect(lines(db)).toEqual(["Abhi", "ChatGPT kholo"]);
    await q.rederiveTranscripts(a, "devanagari");
    expect(lines(db)).toEqual(["अभी", "चैट जीपीटी खोलो"]);
  });

  test("v0_37_1 lines that split a loanword become one timed line; the words stay the memo's own (review finding 3)", async () => {
    const db = phone();
    const a = adapter(db);
    const WORDS = "Abhi ChatGPT kholo";
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(WORDS), transcriptOriginal: { text: "अभी चैट जीपीटी खोलो", segments: null }, transcriptSegments: null }) as never, undefined, true);
    // A pre-loanword peer spelled and timed it "Abhi chait" / "jipiti kholo".
    const LINES = [
      { startMs: 0, endMs: 500, text: "Abhi chait" },
      { startMs: 500, endMs: 1000, text: "jipiti kholo" },
    ];
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Abhi chait jipiti kholo"), transcriptSegments: LINES, modifiedAt: 3100 }) as never, undefined, true);
    expect(read(db, "transcript_original_stale").transcript_original_stale).toBe(0);
    await q.rederiveTranscripts(a, "latin");
    expect(read(db, "content_text").content_text).toBe(WORDS);
    expect(lines(db)).toEqual([WORDS]);
  });
});

// v0.37.1 round 10 (review of round 10, finding 2): a hand edit's words and its kept edit are one
// write, so no push can read the new words with the previous kept edit at the new version.
describe("v0_37_1 round 10 on the phone: a hand edit is one write", () => {
  test("v0_37_1 a push read at any point of setMemoTranscript sees the words and the kept edit together", async () => {
    const db = phone();
    const base = adapter(db) as unknown as { execute: (sql: string, p?: unknown[]) => Promise<Exec>; transaction: unknown };
    await q.upsertFromServer(base as never, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    expect(await q.setMemoTranscript(base as never, "m", ["First edit"])).toBe(true);
    db.run("UPDATE objects SET needs_push = 0");
    // Every statement setMemoTranscript sends, followed by what a push would read right then.
    const seen: { words: unknown; edit: unknown; needsPush: unknown }[] = [];
    const watched = {
      ...base,
      execute: async (sql: string, p?: unknown[]) => {
        const r = await base.execute(sql, p);
        if (!/^\s*SELECT/i.test(sql)) {
          const row = (await q.listPendingPush(base as never)).find((o) => o.id === "m") as
            | { contentText?: unknown; content?: unknown; transcriptUserEdit?: unknown }
            | undefined;
          const now = read(db, "content_text, transcript_user_edit, needs_push");
          seen.push({ words: now.content_text, edit: now.transcript_user_edit, needsPush: row ? 1 : 0 });
        }
        return r;
      },
      // Round 11: the edit is one transaction; its statements are watched too.
      transaction: (fn: (tx: unknown) => Promise<void>) =>
        (base.transaction as (f: (tx: unknown) => Promise<void>) => Promise<void>)(() => fn(watched)),
    };
    expect(await q.setMemoTranscript(watched as never, "m", ["Second edit"])).toBe(true);
    const pushable = seen.filter((s) => s.needsPush === 1);
    expect(pushable.length).toBeGreaterThan(0);
    for (const s of pushable) expect(s).toEqual({ words: "Second edit", edit: "Second edit", needsPush: 1 });
    const p = (await q.listPendingPush(base as never))[0] as unknown as { transcriptUserEdit: unknown };
    expect(p.transcriptUserEdit).toBe("Second edit");
  });
});

// v0.37.1 round 10 (review of round 10, finding 3), the phone's half of an upgrade: an edit made
// before migration 17 and still unpushed goes out with no version. The desktop then keeps its own
// stored edit and keeps these words as a Note (Rust:
// `v0_37_1_round10_an_unversioned_phone_edit_never_replaces_a_stored_edit_and_is_kept`). Here: the
// push carries no version, the phone takes the desktop's answer, and the Note the desktop made
// arrives as an ordinary pull, so the phone ends with both sets of words.
describe("v0_37_1 round 10 on the phone: an edit from before migration 17", () => {
  test("v0_37_1 goes out with no version; the desktop's words and the Note with the phone's both end up here", async () => {
    const { desktopKeptItsTranscript, pushedTranscriptVersion } = await import("../../apps/mobile/src/lib/transcription-mode");
    const db = new Database(":memory:");
    for (const [n, statements] of MIGRATIONS) if (n <= 16) for (const sql of statements) db.run(sql);
    // The pre-17 phone: an edited memo, renamed later, never pushed.
    db.run(
      "INSERT INTO objects (id, type, title, content, content_text, source, created_at, modified_at, needs_push, transcript_by) " +
        "VALUES ('m', 'voice_memo', 'Renamed on phone', ?, 'Phone older words', 'capture_stream', 100, 6000, 1, 'user')",
      [wrapPlainText("Phone older words")],
    );
    for (const [n, statements] of MIGRATIONS) if (n > 16) for (const sql of statements) db.run(sql);
    const a = adapter(db);
    expect(read(db, "transcript_edited_at").transcript_edited_at).toBeNull();
    const pending = (await q.listPendingPush(a)).find((o) => o.id === "m")!;
    expect(pushedTranscriptVersion(pending.type, pending.transcriptBy, (pending as { transcriptEditedAt: number | null }).transcriptEditedAt)).toEqual({});
    // The desktop answers with the words it kept.
    const desk = wrapPlainText("Desktop newer words");
    expect(desktopKeptItsTranscript("user", "user", pending.content, desk)).toBe(true);
    // Round 11: the answer is written and the push acknowledged together, for revision 6000.
    expect(
      await q.applyKeptTranscript(
        a,
        pulled({ content: desk, transcriptBy: "user", title: "Renamed on phone", modifiedAt: 6000, transcriptVersion: 5000 }) as never,
        6000,
        true,
      ),
    ).toBe(true);
    expect(read(db, "content_text, transcript_edited_at, needs_push")).toEqual({
      content_text: "Desktop newer words",
      transcript_edited_at: 5000,
      needs_push: 0,
    });
    // The Note with the phone's words, pulled like any other.
    await q.upsertFromServer(
      a,
      pulled({
        id: "kept",
        type: "note",
        title: "Phone edit not applied: Renamed on phone",
        content: wrapPlainText("Phone older words"),
        source: "capture_stream",
        transcriptBy: null,
      }) as never,
      undefined,
      true,
    );
    const note = db.query("SELECT type, content_text FROM objects WHERE id = 'kept'").get() as Record<string, unknown>;
    expect(note).toEqual({ type: "note", content_text: "Phone older words" });
  });
});

// v0.37.1 round 11 (review of round 10, finding 4): an original served again without lines is the
// same recognizer text, so the lines this phone has for it stay.
describe("v0_37_1 round 11 on the phone: the same original without lines keeps its lines", () => {
  test("v0_37_1 a pull of the same original with segments null keeps the timed lines; another original replaces them", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: SEGMENTS } }) as never, undefined, true);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null }, modifiedAt: 4000 }) as never, undefined, true);
    expect(JSON.parse(read(db, "transcript_original").transcript_original as string).segments).toEqual(SEGMENTS);
    await q.rederiveTranscripts(a, "devanagari");
    expect(JSON.parse(read(db, "transcript_segments").transcript_segments as string)).toEqual(SEGMENTS);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Paani lao"), transcriptOriginal: { text: "पानी लाओ", segments: null }, modifiedAt: 5000 }) as never, undefined, true);
    expect(JSON.parse(read(db, "transcript_original").transcript_original as string).segments ?? null).toBeNull();
  });
});

// v0.37.1 round 11 (review of round 10, finding 6): round 10 stopped a note's body counting as an
// echo of the transcript, but the memo's kept hand edit still counted. A memo edited to
// "Water the fern.", then a note, then a desktop-owned memo with those words and no original
// field showed the unrelated Hindi original over them.
describe("v0_37_1 round 11 on the phone: a kept edit is no echo across a type change", () => {
  test("v0_37_1 memo edited, then a note, then a memo with the edit's words: the old original never shows", async () => {
    const db = phone();
    const a = adapter(db);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText(LATIN), transcriptOriginal: { text: HINDI, segments: null } }) as never, undefined, true);
    expect(await q.setMemoTranscript(a, "m", ["Water the fern."])).toBe(true);
    db.run("UPDATE objects SET needs_push = 0 WHERE id = 'm'");
    expect(read(db, "transcript_user_edit").transcript_user_edit).toBe("Water the fern.");
    await q.upsertFromServer(a, pulled({ type: "note", content: wrapPlainText("Water the fern."), transcriptBy: null, modifiedAt: 4000 }) as never, undefined, true);
    await q.upsertFromServer(a, pulled({ content: wrapPlainText("Water the fern."), transcriptBy: "desktop", modifiedAt: 5000 }) as never, undefined, true);
    expect(read(db, "type, transcript_original_stale")).toEqual({ type: "voice_memo", transcript_original_stale: 1 });
    for (const script of ["latin", "devanagari", "latin"] as const) {
      await q.rederiveTranscripts(a, script);
      expect(read(db, "content_text").content_text).toBe("Water the fern.");
    }
  });
});
