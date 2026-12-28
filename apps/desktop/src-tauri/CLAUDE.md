# apps/desktop/src-tauri — Rust core conventions

Loaded when working under `apps/desktop/src-tauri/`. Desktop UI rules are in
`apps/desktop/CLAUDE.md`; repo-wide rules are in the root `CLAUDE.md`. The story behind each
rule is in `docs/records/KNOWN_ISSUES.md` under the version named.

Most bugs here fail **silently**: the code compiles, the tests pass, and the job reports
success while doing nothing. The rules below are the ones that have already caused that.

## The AI job queue (`jobs/`, ADR-0025, ADR-0030)

- **Never write `INSERT OR REPLACE` or `ON CONFLICT` against a `vec0` (vector) table.**
  sqlite-vec ignores the clause and fails once the row exists. Use `jobs::write_vec_row`
  (delete, then insert) for every vector table.
- **Inside a drain, a failed job is marked and skipped — never `?`.** One `?` once stopped the
  whole drain, and with it every later phase, for ten days.
- **`jobs::mark` is the only thing that finishes a job, and it takes a `Result`**, so a failure
  can't be recorded without its reason. `last_error` is capped at `ERROR_MAX_CHARS` and
  cleared **only by success** — not by "Retry failed" or the retry at launch
  (`retry_failed_on_launch`), or the reason vanishes while the user is reading it. Failures are reported as a notification when the window is hidden, a toast
  when it isn't, never both.
- **A new `job_type` needs a migration.** `sync_jobs.job_type` has a CHECK constraint, and
  `insert_job` uses `INSERT OR IGNORE`, which swallows a CHECK failure silently. The rebuild
  must keep `last_error` and `last_failed_at`. A test for a new job type must check that the
  **row exists**, not what the call returned.
- **A partial unique index only covers the rows in its `WHERE`.** `idx_sync_jobs_dedup` allows
  a failed and a pending job for the same Object, so moving a job back to `pending` can collide
  with its twin (v0.28.2). Write such statements as if the index applies to the destination.
- **Any flag guarding a background pass must clear itself on drop** (`jobs::FlagGuard`).
  Clearing it on the next line means one stuck drain blocks every later one.
- **A phone draft transcript waits for the desktop's** (v0.31.10, ADR-0049; kept by ADR-0061 for
  phones older than v0.37.2 and drafts in flight — a v0.37.2 phone makes none). A push or audio
  upload for a `transcript_by = 'mobile_draft'` memo goes through `queue_desktop_transcript`,
  which enqueues `transcribe` once audio exists and says "hold": skip `enqueue_embed` /
  `enqueue_enrichment`. Only `finish_transcribe_job` releases them, on success **and**
  failure, so every path that finishes a `transcribe` job (the slot-missing branch too) must
  use it. The upsert's `KEEP_TRANSCRIPT` guard sits outside the LWW `WHERE` on purpose.
- **`'desktop_pending'` is handled exactly like a draft** (v0.31.11, ADR-0050): same
  function, same hold, same guard. The desktop acts on the memo's `transcript_by`, never
  on `transcriptionMode`; that setting is only stored, served on `/health` and changed by
  `PUT /settings/transcription-mode`, which emits `settings-changed` when it writes.
- **A transcription that failed for good is told to the phone** (v0.37.2, migration 0035):
  `objects.desktop_transcribe_error` is derived by one rule, `jobs::DESKTOP_TRANSCRIBE_ERROR_RULE`
  (a `desktop_pending` memo with no pending transcribe job of any age → its latest failed job's
  reason), which migration 0035 spells word for word (a test compares them). Never write it by
  hand. Anything that changes a memo's `transcribe` jobs or its `transcript_by` calls
  `refresh_desktop_transcribe_error` **in the same savepoint or transaction**
  (`finish_transcribe_job`, `insert_job`, `queue_retranscribe`, `queue_desktop_transcript`,
  `set_memo_transcript_core`, and `refresh_all_transcribe_errors` inside `retry_failed_where` /
  `wake_waiting_jobs`); a new path that re-queues or deletes such a job must too. Its clock is
  `next_watermark_after` (strictly above now; plain `next_watermark` can equal a pull's
  `serverTime`, KNOWN_ISSUES 2026-12-21), never `modified_at`. It is in `COLS` (index 23):
  append after it, never before. A rebuild of `sync_jobs` must recreate `idx_sync_jobs_transcribe`.
- **`transcriptionMode` is `phone` or `desktop`** (v0.37.2, ADR-0061). `"both"` is read as
  `Phone` everywhere (`TranscriptionMode::parse`, serde alias) — an older phone's PUT included,
  which must stay a write of `phone`, never a 400 — and is never served or written;
  `migrate_retired_both_mode` rewrites an old `config.json` once at launch, stamp kept.
- **An incomplete phone transcript is never titled** (v0.37, ADR-0058 2026-12-08):
  `transcript_by = 'mobile_partial'`. `KEEP_TRANSCRIPT` keeps a `'desktop'` transcript against it;
  `enqueue_enrichment` and `drain_title_summary` (`title_held_for_partial`) make no title while it
  stands; a push without `transcriptBy` clears it, and clearing it any way (that, the desktop's own
  transcript via `transcribe_memo_again` → `queue_retranscribe`, or `accept_stale_partials` in the
  20 s loop after `partialAcceptAfter`, counted from `transcript_flagged_at`) queues a
  `title_summary` outright, as does a phone push that changes the words of a titled memo. When the
  upsert's last-write-wins refuses a voice memo push, its transcript fields alone are applied if
  newer than `phone_transcript_at` (migration 0027), so a rename here is neither undone by the
  phone's title nor allowed to swallow its complete re-run. `phone_transcript_at` is the transcript version:
  stamped by the first push and by `set_memo_transcript_core`, so a phone edit made before a
  desktop hand edit never replaces it (fix round 4). `accept_stale_partials` starts the clock of
  a mark that has none (an older desktop stored it). A `'user'` push carries `transcriptVersion`
  (fix round 6): `KEEP_TRANSCRIPT` keeps stored `'user'` words when it is not newer than
  `phone_transcript_at`, even when the push wins LWW for a rename; the pull and the push answer
  serve it (`transcript_versions_for_objects`, attached outside `COLS`, which `canvas.rs` extends
  by position).
- **A memo's timings travel with its words** (v0.31.31, ADR-0054). Anything that writes a voice
  memo's `content` must set `transcript_segments` to the segments of those words or NULL — never
  leave the old ones (`write_desktop_transcript`, `set_memo_transcript_core`, the upsert).
  Their texts joined are the transcript; the screens check it and draw no lines otherwise. The
  timing run (`memo_timings`, job `segment_memo`) never changes `content`.
- **The desktop's transcript request has timestamps off** (v0.31.33, ADR-0054 amended
  2026-10-12): `ai::transcribe::inference_fields(false, language)` is the pre-v0.31.31 request
  plus a trailing `language`, pinned by a test. Timestamps on that request changed the words (the 28:30 memo grew 43% with junk). Timings
  come only from `Transcriber::transcribe_timed`, inside a `segment_memo` job;
  `finish_transcribe_job` queues one on success (`memo_timings::enqueue_after_transcript`,
  `sync_jobs.auto = 1`). Such a job is **no run's**: every run query (`current_run_start`,
  `progress_core`, `cancel_core`) filters `auto = 0`; the drain and the loop go by
  `jobs_waiting`. A rebuild of `sync_jobs` must carry `auto` (and `attempt_rev`, v0.39).
- **A job's attempts belong to a revision** (v0.39 fix round 3): `embed_text`, `title_summary` and
  `caption` start through `begin_attempt`, which resets attempts when the input or picture changed
  since they were spent (`caption` binds at dispatch, `bind_caption_attempt`, never at claim: a
  picture can change while earlier slots of its batch are read), and finish through `settle` (an attempt whose revision changed meanwhile is left
  pending, uncharged; anything else goes to `try_mark`). Never "mark done, then insert a
  successor": two commits that can split.
- **A re-tag job (`suggest_tags`, v0.31.23, `sync/retag.rs`) replaces an Object's AI tags in the
  step that writes the new ones** (`apply_tag_picks`), never strip-first: a strip before the model
  answers leaves the Object bare when the model fails or the drain is cut short. The phase never
  runs under `sync_running`, and Sync's tag pass keeps `TAG_SKIP_QUEUED_RETAG` so the two never
  tag one Object at once. A run is its jobs' shared `created_at` (the progress bar counts it), so
  queue them only through `retag::enqueue_retag`, never `insert_job`. **The drain reads each job
  fresh (`retag::next_retag`)**: a batch held in memory kept running after Cancel had deleted it
  (v0.31.25). Anything that can be cancelled must look again before each item.
- **Sync can't see Objects that have no embedding yet** — both passes join
  `object_embeddings_text`. `SyncSummary.awaiting_embedding` is the only thing that tells a
  stalled queue from an empty Vault. Any new count over that join needs the same.
- **A memo is decoded in its own languages** (v0.37, ADR-0060). The phone fixes them at
  capture and pushes them (`objects.speech_languages`, migration 0034); `jobs::memo_decode_language`
  turns them into whisper-server's per-request `language` (one code forced, several `auto`,
  NULL `en`) for both the transcribe job and the timing pass. `-l en` stays the spawn default.
  Only `ai::transcribe::SPEECH_LANGUAGE_CODES` is ever sent (whisper-server checks `-l` at start,
  never a request's field); `scripts/lib/speech-languages-at-capture.test.ts` keeps it equal to
  the phone's `SPEECH_LANGUAGES`.
- **A wrong language is a fluent answer, not an error** (v0.37.2, `ai::heard_language`): Hindi
  decoded as English comes back as an English paraphrase that passes every text check. English
  picked with a probability under 0.9 is checked against the memo's other language, by confidence.
  Try any change to those thresholds on recordings with no speech too: forced to Hindi, Whisper
  writes a confident invented word for silence, where English writes "." and the job rightly fails.
- **A Hindi transcript is shown in the Vault's script, derived from what Whisper wrote** (v0.37.1,
  ADR-0060 amended 2026-12-10). `objects.transcript_original` keeps the recognizer's text and
  lines (only when they hold Devanagari); `content` / `transcript_segments` hold them as shown
  (`ai::romanize`, Latin by default). Any writer of a memo's transcript must store both, or call
  `romanize::rederive_one` after it, and read the script from `vault_meta`
  (`romanize::current_script`), never from `config.json` directly. Re-deriving never moves
  `modified_at` or `synced_at`: the phone re-derives its own copy. A `'user'` transcript is
  frozen. The rules are `packages/shared/romanize/hi-latin.json`, shared with the TypeScript
  copy; after changing either copy run `bun run romanize:parity` (the parity test fails
  otherwise).

## Model servers (`models_host/`, `ai/`)

- **Every model process is started by `models_host::supervisor::LlamaServer`**, never by hand.
  A configured port is a preference (`pick_port` falls back to a free one); the supervisor
  calls `try_wait()` before every readiness probe, so an answer from some other process can't
  count as ready. Kills are time-limited. `sweep_orphans` kills leftovers from earlier runs at
  startup.
- **Only one large model is loaded at a time** — `make_room_for` unloads the others first. The
  audio slot takes part too.
- **Five slots:** text embedding, generative, captioning (all `llama-server`), image embedding
  (in-process ONNX), and audio (`whisper-server`, v0.28, ADR-0044). Whisper has no health
  route, so the readiness probe is a parameter (`ReadyProbe`).
- **Hindi memos have an engine of their own** (v0.40, `ai::hindi_engine`): `speech-server` with
  SraVaani 1.5, inside the audio slot's `Transcriber`. Whisper is still required: it picks the
  language, writes every other one, and writes Hindi when this engine is off or fails.
  - The model is `Slot::HindiSpeech` (`models/hindi-speech/`), never a second model of
    `Slot::Audio`: `audio_model_path` takes the first `.bin` it finds there. Its file is pinned in
    `packages/shared/ai-setup/sravaani-1.5.json` and nowhere else.
  - The engine ships in `resources/bin` as `speech-server-avx2.exe` and `speech-server-x64.exe`
    (`pick_server`). An installed app has them under `{resource_dir}/resources/bin`. With neither
    file (a Mac, a dev build) the engine is off and nothing about it is offered.
  - **Whatever decodes a memo calls `use_hindi_engine(hindi_engine::files(app))` first**: the
    transcriber lives as long as the app, and this is how an install or a delete takes effect
    without a restart. A test scans both callers for it.
  - **The user picks languages, never a model** (`speechLanguages`, `ai::speech_models`): a language
    with a model of its own is a row of `SPECIALISTS`. The languages decide what is offered and
    downloaded; an installed model writes its language's memos whether or not it is ticked.
  - **A pause alone never ends a sentence** (`ai::cleanup::sentence_ends_at`, ADR-0062 amended 2026-12-24): the
    grammar on both sides must say so, and in doubt there is no full stop. The phone runs the same rules
    (`packages/shared/src/cleanup.ts`, lists in `hi-cleanup.json`); `cleanup-parity.json` keeps them equal (`bun run
    romanize:parity`).
  - **A memo follows the AI level of the device that transcribed it** (ADR-0062, 2026-12-24). The desktop's
    `memoCleanup` is only for its own memos; a phone memo at Accurate arrives with `clean.pending = 0` and
    `memo_cleanup` finishes it whatever the level here. Never read `memoCleanup` for a phone memo.
  - **`accept` is all the AI model may change**: its full stop counts only at a pause of the recording (between
    pauses a quarter were wrong), its comma only where there is none, its capital only at a sentence's start. An
    engine with marks of its own (`has_own_marks`: Whisper) keeps them. The prompt never mentions pauses.
  - **Whisper's pauses come from its timing job**, so `drain_inner` runs that job for a memo waiting for the model
    before `memo_cleanup` (phase 1c'), and `LINES_COMING` keeps the model off it until then.
  - A refined memo moves `synced_at`, never `modified_at`; `serve_again_if_newer` serves it once more when a phone
    pushed its older version over it.
  - A phone's English memo can have a `transcript_original` (words as heard beside a `clean`): "has an original"
    does not mean Hindi.
  - `TESSERACT_HINDI_SPEECH_SERVER` and `TESSERACT_HINDI_SPEECH_MODEL` each replace one file, for
    tests.
- **One server, one folder:** `bin/llama` and `bin/whisper`. Both ship `ggml.dll` from
  different, incompatible builds, and sharing a folder broke the other one (v0.28.1). A new
  server gets its own folder. The old shared `bin/` is read only as a fallback, and ignored if
  it holds both servers.
- **Unzipping a server must stage and then swap** (`extract_server_zip`). Checking only that
  the exe exists passes for a stale copy.
- **On a Mac** the pins are in `desktop-macos.json` (same models, llama.cpp's Metal build); a test keeps the
  models equal to Windows'. There is no `whisper-server` to download: the app carries one
  (`scripts/build-whisper-server-macos.ts`, `models_host::whisper_server_path`). `extract_server_tar` must keep the
  libraries' links, set the run permission and copy bytes unchanged: macOS kills an edited, signed file at launch.
- **Mac-only code sits behind `#[cfg(target_os = "macos")]`**, most of it in `macos.rs` (quitting, disks). Never
  change a Windows branch to make the Mac compile.
- **Keep the server's error output.** `StderrTail` keeps the last 8 lines (600 characters)
  for the job's error. Never guess the cause of a crash in the message.
- **Runtimes download from pinned, hashed archives** (one-tap AI setup, `ai::catalog`,
  `packages/shared/ai-setup/desktop-windows.json`): llama.cpp `b11247` Vulkan and
  whisper.cpp `b5130` cuBLAS/CPU. The in-app release walkers are gone; only
  `scripts/fetch-llama-server.ps1` still walks the list (v0.28.3). Every recommended model
  URL names a HuggingFace revision with its sha256 and bytes; the audio model is read from
  `packages/shared/ai-setup/whisper-turbo.json`. Changing a pin means re-checking the hash
  against a full download.
- **Every download goes through `ai::download::install_model` / `install_runtime`**: one
  writer per file (`AiFileLocks`, also refused during `set_ai_data_dir`), size + sha256
  before rename/unzip, a short `.part` kept for resume, a bad one deleted. They call
  `jobs::wake_ready_jobs`, which revives only jobs whose `last_error` is a missing-model
  reason (`AUDIO_ENGINE_MISSING`, `AUDIO_MODEL_MISSING`, `TRANSCRIBER_START_FAILED`,
  `GENERATIVE_MISSING`) — use those constants, never a new literal, at those sites.
- **The one-tap installer (`ai::setup`) is app-lifetime**, on Windows and Apple Silicon Macs
  (`setup::SUPPORTED`); its status is `AppState.ai_setup`. Done means every item installed, not zero bytes left.
- **Bound every model input and output.** The embedding limit is the batch size (`-b`/`-ub`,
  from `EMBED_UBATCH`), not `-c`. `EMBED_MAX_CHARS` is applied in
  `TextEmbedder::embed_with_prefix`, not in `jobs::embed_input_for` (that string also feeds
  the search index). New generative calls get a `max_tokens` unless their output is
  grammar-constrained. Put the server's response body in the error.
- **The generative slot's `-c` is a budget shared by its slots** (v0.21.5, `ai::chat::chat_args`):
  `-c = SLOT_CTX × GENERATIVE_PARALLEL` with `-np GENERATIVE_PARALLEL`, so each slot holds 4096.
  Change `-np` without `-c` and every title job overflows. The captioning slot gets neither.
  **Every generative call goes through `ai::chat::generative_stream`** (client limit = `-np`),
  under one guard per batch; a guard taken per item makes the calls one at a time again (a test
  scans the three passes for that). Write each answer as it lands, with the database lock taken
  after the await, never across it.
- **`whisper_args` is a pure function with a test.** It includes `-mc 0`, which stops long
  memos degrading into repeated lines. The phone doesn't pass it yet, so the two devices
  transcribe long audio differently.
- **Audio decoding (`ai::audio`) is a pure function over bytes.** It uses `symphonia` with the
  `isomp4` and `aac` features — drop either and decoding silently stops working, which only
  the committed `.m4a` fixtures catch — plus `wav` and `pcm` (v0.37): a recording the phone
  rescued after an app kill uploads its WAV (`audio/wav` → `attachments/<id>.wav`), tested on
  the committed `scripts/lib/fixtures/crashed-recording.wav`. Phone recordings are already 16 kHz mono. AAC decoding
  can exceed ±1.0, so `to_wav_16bit_mono` must clamp.
- **A voice memo's `content` is Tiptap JSON, not text.** Anything reading `objects.content`
  must check `content_format` and type first.

## Search (`search/`)

- **The search index (`fts_objects`) has no tags column.** Tags are a third result list
  (`search::tag_search`) merged by `rrf_fuse`. If you ever add a tags column instead, it needs
  triggers on both `object_tags` and `tags`.
- `rrf_fuse` takes a list of result lists; ties break on id so results don't shuffle.
- **Both halves match prefixes now, differently** (v0.31.7). Text search: a word of 3+ letters
  gets `*` after its closing quote (`"meet"*`, `sanitize_fts_query`), judged on the word's last
  run of letters, because the tokenizer splits a quoted token at punctuation and `"c++"*` would
  be `c*`. Tag search: one word is a prefix of the tag name (`hacker` finds `hackerhut`); a query
  of several words is a sentence, so a tag matches only when every word of the tag starts with
  a query word, ignoring `TAG_STOPWORDS` (`tag_search_sentence`). Escape user text with
  `escape_like` before a `LIKE`.
- `quick_search` (Ctrl+K) also merges tags, but never calls the embedding model, so it stays
  fast.
- **Vector search needs a distance cut-off** (`VECTOR_MAX_DISTANCE = 0.55`), or it returns the
  whole Vault ranked. `POOL_SIZE` is not a relevance filter. When re-tuning, read the Object
  *titles* beside the distances (`debug_label_distances`); the first tuning read bare numbers
  and cut off the good matches. Dev builds can override it with `TESSERACT_SEARCH_MAX_DISTANCE`.
- Keep `vector_search` (ranking) and `apply_distance_ceiling` (filtering) separate, so a
  debug build can print what the cut-off rejected.
- The cut-off applies only to the vector list; exact keyword and tag matches always come
  back. Keep it that way.
- **A query must mean something** (`NULL_QUERY_MARGIN`, v0.31.1). Near-empty Objects sit close
  to every query, so gibberish passed the per-result cut-off. The query is embedded beside an
  empty one (`embed_query_and_null`), and the vector list is dropped unless its best result is
  0.065 nearer the query than the empty query is; the gap to gibberish (0.058) is narrow, see the constant's doc. Re-sweep both numbers together, reading titles.
- **A bookmark is embedded by its card's name** (`title`, else the preview's `ai_title`) plus
  the URL. Embedded from the URL alone, unrelated bookmarks clustered and drew gibberish.

## Sync's vector space (v0.19.6)

- **Sync subtracts the average vector before comparing** (`sync::mean_center`, once per pass).
  `ASSIGN_THRESHOLD` and `DBSCAN_EPS` were tuned in that space; changing `mean_center` means
  re-tuning both. New comparisons in `algorithmic_pass` must use the centred vectors.
- **Comparing a document with a tag name is never corpus-centred** (`TAG_MIN_SIM`, the
  shortlist floor), on purpose: the documents' mean doesn't describe tag names. **The pick
  gate is centred on the Object instead** (v0.31.18, `gate_existing_picks`): a tag applies only
  if its similarity minus the Object's mean over the whole vocabulary reaches
  `TAG_OBJECT_MARGIN` (0.09 since v0.31.26, was 0.08), which separated related from unrelated
  far better (AUC 0.85 vs 0.76). Every `existing` pick goes through it, wherever the model got
  the name, and names are compared with `normalize_tag`; since v0.31.26 so does a "new" name
  an embedded tag already has (`split_new_names`), and, since the 2026-10-05 amendment, a new
  name whose embedding is within `TAG_NEW_REUSE_SIM` (0.85) of an existing tag's: it becomes
  that tag (`reuse_near_names`) and must join the picks before `word_match_checks`. At most
  `MAX_AI_TAGS_PER_OBJECT` (3) AI tags, shared by `split_tag_budget`: one place kept for a new
  tag, and at most one new tag (`MAX_NEW_TAGS`, the schema's `new.maxItems`; a second was
  tried and minted junk). A Collection's hint counts only non-AI tags (`collection_tag_context`).
- **A tag whose name is a word in the note is judged without that word** (v0.31.26,
  ADR-0052, `word_match`): its text is re-embedded with the words removed and the margin is
  taken on that vector; a short note (under `TAG_MASK_MIN_WORDS` words left) or a failed
  embedding needs `TAG_LITERAL_EXTRA_MARGIN` more instead, and so does a tag sharing only some of its words with the note (`WordMatch::Partial`, 2026-10-05; not masked, because the real Vault's shared words are project names). Never fail the pass over it.
- **Sync asks the model once per version of an Object's text** (v0.31.26,
  `objects.ai_tags_seen_hash`, `TAG_SKIP_SEEN` in Sync's tail): `apply_tag_picks` writes the
  hash the candidate query read whenever the model answered, never on an error. Re-tag jobs
  ignore it. Writing it anywhere else, or before the model answers, makes Sync skip Objects
  it never asked about.
- The tag shortlist is capped at a third of the tag list (`tag_shortlist_len`) and may be
  empty.
- Fixing the tag pass doesn't repair tags it already wrote. "Rebuild AI tags" does (v0.31.23:
  re-tag jobs, below), and only ever replaces `source='ai'` rows.
- **Who gets tagged is one SQL string, `TAG_CANDIDATE_FROM_WHERE`**, and what the model reads is
  `TAG_CANDIDATE_BODY`; both have tests that run them. A bookmark that is only its URL (no
  title, page title, page description or comment) is not a candidate (v0.31.1, v0.31.3), nor
  is one whose link preview is still pending or running while previews are on (v0.31.3; the
  third bound flag). Exclude in that SQL, not after the query, or the excluded rows keep
  filling the per-Sync cap. Every binder of that string binds three values, in order;
  Sync-only clauses (`TAG_SKIP_QUEUED_RETAG`, `TAG_SKIP_SEEN`) go in `tag_candidate_tail`.
- **A bookmark's extras share `object_ext_bookmark`** (v0.31.3): the user's `comment` and the
  page's `page_description`. The row lives while either is set; "has a comment" is
  `comment IS NOT NULL`, never "the row exists". A comment change re-embeds the bookmark.
  A page that answers 200 with an error or bot-check title fails its preview
  (`link_preview::error_page_title`).

## Which box a note goes in (v0.45–v0.49, ADR-0064–0068)

- **The routes are at the top of `sync/mod.rs`; the first that applies decides.** Nothing is written to the Canvas before
  the temporary groups have been checked. In doubt a note stays loose: any change here is judged by the share of boxed
  notes in the *wrong* box first, and by how many are boxed second.
- **Never let the generative model say which box a note belongs in.** Tried and worse (ADR-0065). It says which names are
  projects, names boxes, and its state after a note is a clue (`minds`).
- **A sort files a note somewhere new only when it is sure** (`grouping::only_sure`); the user is offered boxes for the rest
  (`choices`). Never store what is offered: working it out anew is how the answers teach it.
- **Nothing about boxes or parts may be a fixed list.** `ideas.txt` only shows the model how exact a name should be.
- **An event starts a whole sort** (`events::follow`), never a partial one: tried and worse. The events come from triggers
  (migration 0040); a migration that rebuilds `objects`, `object_tags`, `collections`, `sync_jobs` or `note_minds` must make
  them again.
- **Two 8B servers don't fit in 16 GB**: the second fails with "Compute error". Anything that loads one goes through
  `make_room_for`.
- **A box can be inside another** (`collections.part_of`, one level). Code that sizes, moves, counts, sweeps or deletes a
  box must take its parts along; call `layout_box`, which lays out the whole.
- **Group cards are worked out, never stored** (`sync/cards.rs`, v0.49). Stored are only the answers: `unchecked_boxes`,
  `kept_out`, `refused_groups`. Anything new that puts a note in a box asks `RuledOut` first, and any new way of making a box says
  whether it is unchecked. `grouping::Reading::proposals` is the one place that picks the group finder.
- **An answer's undo is what differs before and after** (`answers::Everything`). An answer that touches another table or column
  needs it added there, or undo leaves it changed; `dump` in the tests must have it too.
- **`generative_stream` rests between calls on a Mac** (`REST`). Don't call the model around it.

## The phone's pull (v0.20.2, ADR-0028)

- **`modified_at` means the content changed; `synced_at` means something the phone shows
  changed.** The phone pulls on `MAX(modified_at, synced_at)`, spelled exactly as
  `commands::objects::SYNC_WATERMARK`, or the index isn't used.
- **A new write picks its clock:** content edits bump `modified_at`; other phone-visible
  changes bump `synced_at` (via `next_watermark`); anything else, neither. Bumping
  `modified_at` for a filing would re-date the Object on four screens. Filing sets
  `synced_at` (`assign_to_collection_core`, Sync's apply loop, `merge_collections_core`,
  `delete_collection_core`), and so does **every machine-written field the phone shows**:
  a title and summary (`jobs::apply_title_summary`, every type since v0.31.17, so a photo's
  caption-made title and a note's reply reach the phone), a fetched link title
  (`link_preview::apply_preview`, v0.31.17), a decoded length. A new one that forgets the
  bump compiles, passes and never reaches the phone (2026-10-02: no reply bubble for hours).
- **A tag-link writer moves `synced_at`** (v0.31.30, ADR-0053). Any function that inserts or
  deletes `object_tags` rows calls `commands::objects::touch_tag_links` (the Objects it changed)
  or `touch_tag_members` (every Object carrying a tag, before the links go), and only when a
  link really changed. Without it a pinned or hand-filed Object kept its old tags on the phone
  for good. `v0_31_30_every_tag_link_writer_moves_synced_at` scans the crate (test modules and
  comments skipped) and fails on a writer without the call.
- **A memo with no `duration_ms` gets the length the desktop decoded** (v0.31.12,
  `jobs::fill_missing_duration`, called by `transcribe_one`): only ever over a NULL, and on
  `synced_at`, because a length is phone-visible but not a content edit.
- `synced_at` can run ahead of the clock; never show it as a date.
- The pull cursor is a `(watermark, id)` pair; a missing `sinceId` keeps the old behaviour.
- Migration 0012 backfills nothing, on purpose — so no phone re-downloads the Vault. Migration
  0022 (v0.31.30) is the one deliberate exception: every live tagged Object rides one more pull,
  with values that are unique, above every watermark and at or above now.
- `attach_thumbnails` must be called by each read path that shows image rows (currently
  `list_collection_members`, `list_tag_members`, `list_timeline`), taking the vault lock
  before the database lock.

## Placing cards and laying out boxes (`commands/canvas.rs`)

- **Where an unaimed card lands:** `arrival_spot` (v0.31.1) fills the lowest row of cards left
  to right, `GRID_COLS` wide, when that row sits clear below every box; otherwise
  `spawn_anchor_of` starts a new row under the existing content, never the top-left corner.
  Its callers are `ensure_inbox` (phone captures, one card at a time) and `next_spawn_spot`
  (the desktop's off-canvas creates). Re-reading only the anchor per card stacks one-at-a-time
  arrivals into a column. Unlike the TypeScript copy, the Rust spiral avoids Collection boxes
  — a card inside a box frame must really be filed there.
- `row_to_collection` reads columns by position — always select `COLLECTION_COLS`.
- **`commands::objects::COLS` names its columns bare.** Select it from `objects o` alone and
  filter with `EXISTS (…)`; a top-level `JOIN` with `object_tags` (or any table sharing a
  column name, e.g. `source`) fails "ambiguous column" and the screen shows an empty list
  (v0.31.1, the Tags tab).
- **Sync's tag pass is capped** (`MAX_TAG_OBJECTS_PER_SYNC`) and takes phone drafts first,
  then the newest (`TAG_CANDIDATE_ORDER_LIMIT`). Without that order the same rows filled
  every pass and new phone memos stayed `mobile_draft` for ever.
- `collections.quick_open_rank` must stay 0, 1, 2… with no gaps. Every path that removes a
  Collection goes through `densify_quick_open`.
- **Changing box-layout maths does nothing to boxes already saved** — `layout_box` only runs
  when a box changes. `db::open` re-lays out every box once when the database is older than
  `BOX_RELAYOUT_VERSION`; bump that constant with any layout change. It must never make
  opening the Vault fail.
- `layout_box` respects a locked box; `layout_box_core` doesn't and is only for the "Tidy up
  now" menu item. Automatic code must never call `_core`.

## Network safety (v0.24.11, ADR-0039)

- **Link previews don't follow redirects automatically** (`Policy::none()`).
  `fetch_and_follow` runs `ensure_previewable` on every hop itself, five at most. Don't switch back to reqwest's
  redirect policies — they can't check hostnames.
- **Both fetches are checked**, the page and its `og:image`.
- `preview_host_of` parses the address properly (decimal, hex and IPv6 forms of 127.0.0.1 all
  count as local) and checks every address a hostname resolves to, using async
  `tokio::net::lookup_host`.
- `allow_private_link_previews` only relaxes the address check, never the http/https rule. It
  is read once per drain, not per job.
- The `/pair` rate limit (`server::pair_rate_limit`) is on the public router only — on the
  authenticated one it would throttle normal sync. Its arithmetic is in the pure
  `spend_pair_budget` / `prune_pair_budgets`.
- Never hold a lock across `next.run(...)`.
- **A body read must have an idle limit** (v0.31.24, `stream_to_file`): a phone in airplane
  mode sends nothing, not even a close, and an unbounded `stream.next()` waited for ever on a
  growing `.part`. Anything new that reads a raw `Body` wraps each read in a timeout.

## The phone's status and connection (v0.27, ADR-0042)

- **`devices.last_seen_at` only says the phone spoke**, not what it did. Sync state comes only
  from `POST /devices/me/sync-report`. Empty report columns mean **unknown**, never failure,
  and there is no backfill.
- **A parked request marks the phone as connected** (`server::presence`). The registration
  frees itself on drop, and carries a sequence number so a late drop can't disconnect a newer
  connection. One parked request per phone; revoking a phone drops it.
- The parked handler holds no database lock.
- `GET /devices/me/commands` stays a plain blocking GET (~25 s): React Native has no
  `EventSource`, and v0.22's pinned HTTPS client will carry a GET unchanged.
- `record_sync_report` clamps the status to 500 **characters** (not bytes) and floors counts at
  zero. The sync-report route has its own 4 KB body limit.
- **Every 401 goes through `unauthorized(app)`**, which adds `x-tesseract-vault-id` so the phone
  can tell "revoked" from "a different Vault".
- **Start the server only through `server::keep_trying`** or with the error reported. A
  `let _ = start()` left Phone sync "on" with nothing listening.
- Handlers get the caller from `CallerDevice` (set by `auth_middleware`); never look a device
  up from the token again.

## Testing (Rust)

- **Migrations that rebuild a table** run with `PRAGMA foreign_keys` off and a
  `foreign_key_check` before commit (`db/mod.rs::run_migrations_to`, mirrored in
  `apps/mobile/src/db/index.ts`). With it on, `DROP TABLE objects` silently empties every
  table that cascades from it. `PRAGMA defer_foreign_keys` does not prevent that.
- Tests sit inline in `#[cfg(test)] mod tests`, using `test_support::TestVault` (a real
  migrated temp database). Seed embeddings with `test_support::seed_embedding`; never run the
  real model.
- The HTTP handlers have no unit tests (they need a running app). Use
  `scripts/api-smoke.ps1`, and **add a step there for every new route**. Its long-poll step
  checks the request blocks for at least 20 s, and since v0.31.21 it covers attachment
  PUT/GET with a real file.

## Uploads and the attachment route (v0.31.21)

- **`PUT /attachments/:id` takes a raw `Body` and streams it to disk.** Never change it back to
  `Bytes`: a 200 MB file is then 200 MB of heap, and two overlapping uploads are 400 (v0.31.14
  frees the sync slot while an abandoned run keeps going).
- **A raw `Body` is not bounded by `DefaultBodyLimit`** — that layer bounds the extractors that
  buffer. The cap is counted in the read loop against `server::MAX_ATTACHMENT_BYTES`, as a running
  total; a per-chunk check lets a 200 MB body through in 64 KB pieces, and a test fails on that.
- **The temp file is `<id>.<uuid>.part`, never `<id>.part`.** Two uploads of the same attachment
  can overlap and would interleave their bytes into one file, which then renames into place.
- **`attachment_dest` holds v0.18's path check and runs before anything is read**;
  `record_attachment` writes the row and queues the desktop transcript. Those two, in that order,
  are the whole write — there is no buffered `put_with_id_core` any more.
- **Never copy a file while holding `AppState.db`** (v0.33). A canvas import copies to
  `<id>.<uuid>.part` with no lock (`stage_imports`), then takes the lock for one short
  transaction that inserts the rows and renames each `.part` into place before the commit
  (`record_imports`); any failure removes every file the import placed. The command is async
  and runs on `spawn_blocking`. A 200 MB copy under the lock froze the window and every phone
  request. `import_obsidian_vault` still copies under the lock (`WHATS_LEFT.md`). A `.part`
  has no row, so anything that sweeps `attachments/` for orphans must leave a young one alone
  (`trash::sweep_orphans`, `ORPHAN_PART_MIN_AGE`). The copy writes a new file
  (`canvas::copy_file`), never `std::fs::copy`: on Windows that keeps the source's modified
  time and read-only bit, and an old photo's `.part` then looks abandoned to the sweeps.

## The transcription mode's conflict rule (v0.31.22, ADR-0050 amended)

- **The newer change wins, and `config.json` records when** (`transcriptionModeChangedAt`). The
  rule is the pure `vault::mode_change_wins`; a tie goes to the phone, and a write of the value
  already stored is not a write at all.
- **`PUT /settings/transcription-mode` answers with the value that won** (200, was 204). A phone
  whose change lost needs that answer to stop re-sending it on every probe.
- A phone that sends no `changedAt` gets the arrival time stamped for it, which is its old
  behaviour. Two clocks are compared, knowingly — the reasoning is in the ADR's amendment.
