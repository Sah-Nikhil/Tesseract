# 0054 — A transcript's timings travel with its words

**Status:** accepted (2026-10-11, the user's decisions on ROADMAP § v0.31.31: 3a–3e and 3g as
recommended, 3f changed). Builds on [ADR-0043](0043-the-phone-transcribes-what-it-hears.md),
[ADR-0049](0049-the-phone-drafts-the-desktop-finalises.md) (a `'user'` transcript wins over both
devices) and [ADR-0050](0050-who-transcribes-a-phone-memo-is-a-setting.md). Number 0053 is
v0.31.30's.

## Context

v0.18 postponed "tap a transcript line to jump the audio there" because nothing stored where a
line is in the recording. Both engines know: whisper.rn returns segments with `t0`/`t1`
(centiseconds), which the phone used only to drop repeated segments; whisper-server returns them
in `verbose_json`. A transcript can be made by the phone, the desktop, or edited by the user on
either, and memos from before this phase have no timings at all.

## Decision

**Timings are Whisper segments, stored beside the transcript and owned by whoever made it.**

- **Shape.** A line is a Whisper segment (about a sentence), not a word: word timings are bigger,
  noisier, and a different option on each engine. `objects.transcript_segments` is a nullable
  TEXT column on both apps holding JSON `[{ "startMs", "endMs", "text" }]` (desktop migration
  0023, phone `MIGRATION_15`). NULL means no timings; never `[]`. **Invariant:** the segments'
  texts joined by spaces are the transcript's words (whitespace aside). A screen draws lines
  only when that holds (`transcriptLines`), otherwise paragraphs with nothing to tap, so a
  mismatch can never seek to the wrong place.
- **Who writes them.** The device that made the transcript, at the same moment: the phone from
  the segments it kept after the repeat filter (clamped to the audio's length, because a short
  window stamps past it); the desktop from `verbose_json`, asked per request with
  `no_timestamps=false` (the server keeps its measured `-nt` spawn flag), and the transcript's
  text is then the segments joined.
- **Sync.** A push and pull field beside the transcript, under the same guard: wherever the
  desktop keeps its transcript against a push (`KEEP_TRANSCRIPT`), it keeps its timings; a push
  that carries none keeps what is stored (older phones); `null` clears. The phone sends them only
  when it has some, never `null`, so a phone that hasn't pulled the desktop's timings yet can't
  clear them. A pull from an older desktop (no field) leaves the phone's own.
- **An edit clears them.** After a user edit no line can be trusted to match the audio, so
  `set_memo_transcript` (desktop), the phone's edit and a `'user'` push all set NULL. An edited
  memo shows paragraphs and doesn't seek. The edit then re-makes the AI title and summary
  (`title_summary`) from the new words, on either app's edit.
- **Older memos get timings, by a run the user starts.** Settings → AI models → Memo timings
  shows how many memos, how much audio and about how long, and Start queues one `segment_memo`
  job per eligible memo (a new job type, migration 0023), drained in the background like a re-tag
  run (`sync/retag.rs`: a run is its jobs' shared `created_at`, visible in Insights → Background
  work, cancellable, never started automatically). Eligible: a live memo with a transcript, its
  audio on the desktop, no timings, not `'user'`, no `transcribe` job about to redo it. The job
  runs Whisper on the stored audio **only for the timings**: the stored transcript never changes.
  The re-run's words are aligned onto the stored words (a banded longest common subsequence), and
  the timings are kept only when at least **90%** of the words match in order — at most one word
  in ten differs, so a line is at worst a word or two off; a test pins a one-word fix as kept and
  a four-in-thirty difference as refused. Kept segments carry the **stored** words grouped by the
  re-run's segments, so the invariant above holds. A refused memo is a done job with its reason
  (counted as "skipped" and logged), not a failure. Stored only over the content the job read, as
  a phone-visible change (`synced_at`, not `modified_at`); the phone gets them by the pull.
- **Screens.** The desktop Memo View first, then the phone's memo screen: one line per segment, a
  tap plays from its start, the line playing is lit.

## Consequences

- The desktop now decodes with timestamps on, as the phone always has. The 28:30 memo's `-mc 0`
  measurement was taken with them off; the change is unmeasured on that memo (`user_test.md`
  § v0.31.31 has the check).
- A run costs laptop time for memos whose words don't change; the estimate is
  `TIMING_SECONDS_PER_MEMO` + `TIMING_SECONDS_PER_AUDIO_SECOND` × audio (an assumed 10× realtime,
  slower than the one measurement), labelled "about".
- A memo whose re-run hears less than 90% of the same words keeps no timings. A memo with no audio
  on the desktop, or an edited one, has none, honestly.
- The desktop needs migration 0023 after v0.31.30's 0022: merge `v0.31.30-phone-tag-browse` first.

## Amendment, 2026-10-12: the desktop's timings come from a second pass (v0.31.33)

**What changed.** The desktop's transcript request is back to exactly what it was before
v0.31.31: `response_format=json`, temperature 0, no `no_timestamps` field, so the server's `-nt`
spawn flag holds (`ai::transcribe::inference_fields(false)`, with a test). The transcript arrives
without timings: new desktop words set `transcript_segments` to NULL (the old ones timed other
words) and same words keep theirs. After a successful desktop transcription,
`jobs::finish_transcribe_job` queues **one `segment_memo` job** for that memo
(`memo_timings::enqueue_after_transcript`), the same job the Settings run uses: Whisper re-runs
with timestamps on for the timings only, aligned onto the stored words, kept only at 90% or more,
otherwise a skip with its reason. The bullet "the desktop from `verbose_json` … the transcript's
text is then the segments joined" above no longer holds; the phone's side is unchanged (it still
writes its own segments with its transcript).

**Why.** Measured on the test desktop on 2026-10-12: with timestamps on for the transcript, the
28:30 memo came back at 14,938 characters against 10,460 before, the extra being junk quoted
fragments, and the Settings timing run then skipped that memo at 63% of words in common. The
`-mc 0` quality `whisper_args` documents was measured with timestamps off, so v0.31.31 had
silently traded transcript quality for timings, the wrong way round. A second pass costs Whisper
time; it never costs words.

**How the automatic jobs behave.**
- They are marked `sync_jobs.auto = 1` (desktop migration 0024) and are **no run's**: the Settings
  bar neither shows one as a run nor counts it, and Cancel leaves them, since such a job is that
  memo's only way to its timings. A run started while one waits adopts it (`auto = 0`, the run's
  `created_at`), so the run counts every memo its preview counted.
- At most one waits per memo (`idx_sync_jobs_dedup`), none for a `'user'` transcript or a memo
  that kept its timings (`ELIGIBLE_FROM_WHERE`), none after a failed transcription.
- The timing phase now runs after titles and captions (phase 5b, before re-tags), so the second
  pass never holds a new memo's title back; it costs a reload of the audio slot when jobs wait.
  Like re-tags it is skipped by a Sync's drain and stops at the next job once a Sync starts, and a
  Sync waits for it to yield (`wait_for_retag_to_yield`).
- "Never started automatically" above now means the Settings run only.

**Consequences.** A desktop transcript's lines become tappable a drain or two after its words
arrive, not with them. A memo whose second pass hears under 90% of the same words keeps no
timings, as an older memo would; the 28:30 memo's 63% says long memos may often land there. That
is the honest result, not a regression of the transcript.
