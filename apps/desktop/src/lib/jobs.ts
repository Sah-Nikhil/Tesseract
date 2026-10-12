/**
 * `sync_jobs.job_type` is a database enum (migration 0018's CHECK lists every legal
 * value). This is the one place it becomes English.
 *
 * It lives in `lib/` rather than next to either screen because three surfaces render
 * a job type — Insights' Background work panel, the Inbox's Background work pill, and
 * the Inspector's "Background work failed" panel (v0.30; the list was the Job queue,
 * that panel, and Settings' failed-job list, and the first and third were one page
 * that no longer exists) — and two copies of one fact is a mistake this repo has
 * already paid for twice (`MARK_DP`/`0.4507`, and `tray::sync_summary_line` against
 * the Board's toast wording).
 *
 * An unknown type falls back to its raw identifier rather than to a guess: a job type
 * added in Rust and forgotten here should look obviously unfinished, not plausible.
 */
const JOB_LABEL: Record<string, string> = {
  embed_text: "Text embeddings",
  embed_image: "Image embeddings",
  classify: "Classification",
  caption: "Image captions",
  title_summary: "Titles & summaries",
  suggest_tags: "Re-tagging", // v0.31.23: a re-tag run, one job per Object
  extract_text: "Text extraction",
  insight_scan: "Insight scan",
  mold_transcript: "Transcript cleanup",
  name_cluster: "Collection naming",
  purge_trash: "Trash purge",
  fetch_link_preview: "Link previews",
  transcribe: "Voice transcripts",
  // v0.31.31 (ADR-0054): one job per older memo, from Settings; v0.31.33: and one after
  // each desktop transcript, for its timings.
  segment_memo: "Memo timings",
};

export function jobLabel(jobType: string): string {
  return JOB_LABEL[jobType] ?? jobType;
}
