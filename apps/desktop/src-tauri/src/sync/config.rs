//! All Sync/embedding tunables in one place (v0.4 D7). Tune by feel during the
//! §8 verification; every value here is a starting point, not a settled fact.

/// EmbeddingGemma-300m output dimension (must match the vec0 tables in 0001).
#[allow(dead_code)] // used for validation in v0.5
pub const EMBED_DIM: usize = 768;

// --- v0.19.6: both of these are now read in MEAN-CENTRED space ---
//
// `sync::mean_center` removes the corpus mean before any comparison, so these two
// constants moved with it and the old values are meaningless against the new metric.
// They were measured on a real 21-Object vault, not guessed — see KNOWN_ISSUES
// § v0.19.6 for the sweep. If you change `mean_center`, both must be re-measured.

/// Cosine similarity required to join an existing Collection's centroid (D7).
///
/// Was 0.60 against raw cosine, where the nearest *unrelated* Object scored 0.635 —
/// a job-hunting bookmark was one pass from being filed into a project Collection.
/// Centred, that Collection's real members sit at +0.577..+0.723 and every outsider
/// is **negative** (worst −0.219), so 0.35 has ~0.55 of margin on both sides.
pub const ASSIGN_THRESHOLD: f32 = 0.35;

/// Minimum members for a discovered cluster to become a Collection (D6).
pub const MIN_CLUSTER_SIZE: usize = 3;

/// DBSCAN neighborhood radius in **cosine distance** (1 - cosine similarity).
/// eps = 0.70 ⇒ points within 0.30 centred-cosine similarity are neighbors.
///
/// A measured optimum, with the failure modes bracketing it on both sides: at 0.65
/// the target group under-clusters (3 of 4 members), at 0.75 a spurious cluster
/// appears (goal-setting + a TV show + job sites). 0.70 was the only value that
/// recovered the whole real group and produced nothing else.
pub const DBSCAN_EPS: f32 = 0.70;

/// Kill the llama-server subprocess after this long idle (ADR-0009 RAM budget).
pub const IDLE_KILL_MS: u64 = 60_000;

/// Embedding request batch size to llama-server.
pub const EMBED_BATCH: usize = 16;

/// llama-server's **physical** batch (`-b`/`-ub`) for the embedding slot (v0.20.3).
///
/// This is the real ceiling on one embed input, and it is not `-c`. An embedding
/// model is non-causal with pooling, so llama.cpp must hold the whole sequence in a
/// single ubatch and rejects anything longer with a 500:
/// `input (3983 tokens) is too large to process. increase the physical batch size
/// (current batch size: 512)`. We passed `-c 2048` and left `-ub` at its default
/// **512**, so three quarters of the context we asked for was unreachable and any
/// Object over ~2000 characters could never be embedded. Keep this equal to the
/// `-c` value passed in `TextEmbedder::new` — they are one number in two places.
pub const EMBED_UBATCH: usize = 2048;

/// Hard character cap on one embed input (v0.20.3), applied in
/// `TextEmbedder::embed_with_prefix` — the single choke point every embedding call
/// passes through.
///
/// **Not** applied in `jobs::embed_input_for`: that same string is also written to
/// `objects.content_text` for FTS5 (v0.9 D1), and truncating there would quietly
/// shorten the search index to match the embedder's limit.
///
/// 4000 chars is ~750 tokens of English against `EMBED_UBATCH`'s 2048 (measured:
/// 4000 chars of real caption text tokenised to 765), leaving room for scripts that
/// tokenise far denser than English. A tail that doesn't fit is dropped rather than
/// chunked-and-averaged: one Object is one vector everywhere in this codebase, and
/// mean-of-chunks is a different retrieval model, not a bigger limit.
pub const EMBED_MAX_CHARS: usize = 4000;

/// v0.39: the shortest cut `models_host::embed_via` shrinks a refused input to before it
/// gives up (halving from `EMBED_MAX_CHARS`: 4000, 2000, 1000, 500). 500 characters of even
/// the densest text is far under the 2048-token batch, so reaching it means something other
/// than length is wrong.
pub const EMBED_MIN_CHARS: usize = 500;

/// The cap only means anything relative to the batch it has to fit inside, so the
/// relationship is checked at **compile** time rather than by a test: raising
/// `EMBED_MAX_CHARS` past 2 chars/token of headroom fails the build, where a test
/// would only fail if someone ran it.
const _: () = assert!(
    EMBED_MAX_CHARS <= EMBED_UBATCH * 2,
    "EMBED_MAX_CHARS has no headroom against the physical batch ceiling"
);

/// Max embed-job attempts before giving up (retried on next drain).
pub const MAX_ATTEMPTS: i64 = 3;

/// v0.17.2: link-preview fetches claimed per pass. Small on purpose — these are
/// sequential outbound HTTP requests to third-party hosts, not local model calls,
/// so a big batch just means a long stretch of the drain spent on the network.
pub const LINK_PREVIEW_BATCH: usize = 4;

/// llama-server bind port for the embedding slot.
///
/// v0.19.5 (ADR-0025): a *preference*, not a requirement. If something already holds
/// it — almost always an orphaned llama-server from an earlier run — the supervisor
/// takes an ephemeral port instead of spawning a child that cannot bind. The host is
/// `supervisor::HOST`; it was never configurable and doesn't belong in this file.
pub const LLAMA_PORT: u16 = 51737;

/// Hard ceiling on one job-drain pass (v0.19.5). A backstop, not a schedule: the
/// RAII guard in `jobs::drain_embeddings` is what actually guarantees the `draining`
/// flag is released, and this only bounds a drain that has stopped making progress
/// without erroring. Generous enough for a cold 8B model plus a full
/// `MAX_TAG_OBJECTS_PER_SYNC` batch; jobs it cancels stay `pending` and retry.
pub const DRAIN_TIMEOUT_MS: u64 = 600_000;

/// Bundled llama-server binary name (resolved from the app's resources/bin).
#[cfg(windows)]
pub const LLAMA_SERVER_BIN: &str = "llama-server.exe";
#[cfg(not(windows))]
pub const LLAMA_SERVER_BIN: &str = "llama-server";

/// v0.28 (ADR-0044): the audio slot's `whisper-server` binary, fetched at runtime
/// into the same `{ai_root}/bin` as llama-server. Named separately because the two
/// are different upstream projects on different release cadences — see
/// `download_whisper_server` for why the *release selection* differs too.
#[cfg(windows)]
pub const WHISPER_SERVER_BIN: &str = "whisper-server.exe";
#[cfg(not(windows))]
pub const WHISPER_SERVER_BIN: &str = "whisper-server";

/// Preferred port for the audio slot. Same "preference, not requirement" contract as
/// `LLAMA_PORT` — `pick_port` falls back to an ephemeral one. Deliberately not
/// adjacent to `LLAMA_PORT`: both slots can be live at once (the audio slot is
/// unloaded by the same idle clock, not by mutual exclusion), and a neighbouring
/// port makes an orphan from one look like the other in `netstat`.
pub const WHISPER_PORT: u16 = 51749;

/// Whisper's fixed input rate. Not a tunable — `whisper.cpp` resamples nothing and
/// the log-mel front end is defined at 16 kHz. A decoder that emits any other rate
/// produces a transcript that is confidently wrong rather than an error, which is
/// why `ai::audio` asserts this and why its test does too.
pub const WHISPER_SAMPLE_RATE: u32 = 16_000;

/// How long the audio slot may take to load its model and start listening. Much
/// longer than the embedding slot's 30s: large-v3-turbo is 574 MB and a cold read
/// off a spinning disk or a cold page cache is genuinely slow, and a timeout here
/// surfaces as "transcription is broken" rather than "transcription is starting".
pub const WHISPER_READY_TIMEOUT_MS: u64 = 180_000;

/// Ceiling on one `/inference` request. A 28-minute memo is the real case that
/// motivated v0.28 and it must not be cut off halfway; this is sized for several
/// times that on a CPU-only machine, because the CPU path is the one nobody will
/// have tested (ADR-0044 § Consequences).
pub const WHISPER_REQUEST_TIMEOUT_MS: u64 = 3_600_000;

/// v0.28 (ADR-0043): how long a voice memo must have sat without a transcript before
/// the desktop treats it as abandoned and transcribes it itself.
///
/// **This is a heuristic and it is deliberately temporary.** `wav_path` and
/// `pending_pipeline` are mobile-local and never pushed (`api/sync.ts`'s allowlist),
/// so the desktop cannot see whether a phone is mid-transcribe — its whole view is
/// "has audio, has no content", which is *also* true of a memo recorded ninety
/// seconds ago. Enqueuing that one would mean two devices decoding the same audio
/// and racing to write `content` under last-write-wins.
///
/// Six hours because a memo the phone intends to finish is minutes old and one that
/// is genuinely stranded is days old; nothing in between is worth optimising for.
/// v0.29 replaces this with ADR-0043's explicit one-owner state, after which it
/// survives only as the fallback for a phone that has never reported.
pub const TRANSCRIBE_ABANDONED_AFTER_MS: i64 = 6 * 60 * 60 * 1000;

/// EmbeddingGemma document-embedding prompt prefix. VERIFY against the model card
/// before trusting clustering quality — mixing prefixed/unprefixed inputs silently
/// degrades results and would require a full re-embed to fix (v0.4 risk note).
pub const DOC_PREFIX: &str = "title: none | text: ";

/// EmbeddingGemma *query*-embedding prompt prefix (v0.9 D3) — deliberately
/// different from `DOC_PREFIX`; the doc/query asymmetry is intentional to the
/// model family (same "title: ... | text: " convention, query side). Same
/// unverified-against-the-model-card caveat as `DOC_PREFIX`.
pub const QUERY_PREFIX: &str = "task: search result | query: ";

/// Canvas layout: card cell pitch for the free-canvas backfill grid. Single source of
/// truth (v0.15.3).
///
/// **v0.19.1: no longer used for BOX layout.** A box now reserves the card's real
/// footprint (`CARD_W` + `CARD_GAP` below) instead of this 300x200 cell, because a
/// 240px card in a 300px cell left a 60px gap on every side and a box ended up ~40%
/// dead space — "the box is way bigger than its cards". These stay for laying loose
/// Objects out on open canvas, where breathing room is the point.
pub const CELL_W: f64 = 300.0;
pub const CELL_H: f64 = 200.0;
pub const BOX_PAD: f64 = 24.0;
/// Box header height (name label strip) reserved above the member grid.
pub const HEADER: f64 = 40.0;

// --- v0.19.1: box layout (ADR-0023) ---

/// `.board-card`'s real CSS width. A box reserves exactly this per column.
pub const CARD_W: f64 = 240.0;
/// Space between cards inside a box. Enough to read the boundary, not a whole column.
pub const CARD_GAP: f64 = 20.0;
/// Cards per row before wrapping. Matches `materialize`'s long-standing 4 so Sync and
/// every membership change produce the same shape — two layout engines disagreeing
/// about the same box is what KNOWN_ISSUES § v0.19 was about.
pub const MAX_COLS: usize = 4;

// --- v0.24.7: card heights, read off the CSS instead of guessed ---
//
// `commands::canvas::nominal_card_h` is how tall a box believes a card is, and it is
// the only height the layout ever gets: a card's real height is content-driven, and
// the DOM that knows it is in another process. v0.19.1 picked one number per Object
// Type by eye and rounded *down* toward the cards, which is why an image card hung out
// of the bottom of its box — the image alone is capped at 260px and the type row under
// it is another 27.
//
// The constants below are upper bounds read off the stylesheet that draws each piece,
// so the estimate can now only ever be too generous. A bound exists for all of them
// because every element on a card is either `max-height`-capped or line-clamped. Text
// at the browser's `normal` line-height is costed at ~1.35x its font size — nothing
// sets a line-height (see apps/desktop/CLAUDE.md), so the true figure is Geist's own
// metrics and this rounds past them.
//
// **These track CSS and nothing in the build ties the two together.** Changing
// `object-card.css`, `canvas-card.css` or `BookmarkCard.tsx`'s classes means changing
// these in the same session, or boxes quietly go back to clipping their contents.

/// `.card-kind` — the type row every card carries, whatever its body: 11px text beside
/// a 12px icon on one line, 5px padding above and below, 1px top border.
pub const KIND_ROW_H: f64 = 27.0;
/// `.card-body`'s 10px padding top and bottom, plus `.card-title` at 14px/1.3 clamped
/// to 2 lines.
pub const BODY_TITLE_H: f64 = 20.0 + 37.0;
/// `.card-snippet`'s 4px margin plus 3 clamped lines at 12px. **Notes only** —
/// `snippetFor` (ObjectCard.tsx) returns "" for every other Object Type.
pub const BODY_SNIPPET_H: f64 = 4.0 + 49.0;

/// A note card: the tallest thing `.card-body` can draw, and therefore the unit the
/// box floor is expressed in.
pub const NOMINAL_NOTE_H: f64 = BODY_TITLE_H + BODY_SNIPPET_H + KIND_ROW_H;

/// The floor a box will not shrink below: one card's footprint plus the chrome. Small
/// on purpose (v0.19.1) — the old 480x360 floor meant a box holding one note card was
/// sized for four, which is most of what "bigger than its cards" meant.
///
/// v0.24.7: the height half is `NOMINAL_NOTE_H` rather than a second copy of the note
/// height. The two were the same literal `120.0` in two files and had to agree, since
/// this floor is defined as "room for one note".
pub const MIN_BOX_W: f64 = CARD_W + 2.0 * BOX_PAD;
pub const MIN_BOX_H: f64 = HEADER + 2.0 * BOX_PAD + NOMINAL_NOTE_H;

// --- v0.5 generative tail ---

/// Only Objects with fewer than this many **AI-applied** tags get tag suggestions in a
/// Sync pass.
///
/// 2026-08-10: `source = 'ai'` rows only. It counted every provenance until then, so one
/// hand-typed tag plus one AI tag excluded an Object from tagging permanently — the
/// threshold was reading as "does this have enough tags?" when its job is "has the AI
/// already had a go at this?". See the long note at the candidate query in `sync/mod.rs`.
pub const TAG_SPARSE_THRESHOLD: i64 = 2;

/// Ceiling on how many tags one Object may carry, counting every provenance.
///
/// Mirrors `SUGGEST_TAGS_SYSTEM`'s "At most 5 tags total" — the prompt asks and this
/// enforces. It became load-bearing when `TAG_SPARSE_THRESHOLD` stopped counting user
/// tags: without it, an Object the user had tagged four times could still be handed a
/// full five more, since the application loop previously capped only what *this pass*
/// applied. A full Object is not a frozen one — deleting a tag makes room again.
pub const MAX_TAGS_PER_OBJECT: usize = 5;

/// v0.31.18: ceiling on the AI's own tags on one Object (the user's choice, 2026-10-03,
/// from the 2026-09-29 measurement: Objects with 4–5 AI tags were 45% unrelated, with 2
/// 16%). `MAX_TAGS_PER_OBJECT` still bounds every provenance together.
pub const MAX_AI_TAGS_PER_OBJECT: usize = 3;

/// v0.31.18: how much better than the Object's average tag a picked tag must fit
/// (`gate_existing_picks`): raw similarity minus the mean over the whole vocabulary.
/// 0.08 kept 74/89 related and dropped 43/57 unrelated on the real-Vault sample; 0.09
/// kept 68 and dropped 48 (the user chose 0.08, 2026-10-03). Tuned on 180 rows by one
/// judge: re-sweep while reading titles if the vocabulary grows a lot.
///
/// v0.31.26 (ADR-0052): raised to 0.10, the plan's starting point. At 0.08 the 2026-10-03
/// tag test still found 6 of 36 AI tags unrelated (17%, target under 10%), and weak
/// existing tags took the places the one exact new tag needed (nine recipes, no food
/// tag). A new tag now has a place of its own (`split_tag_budget`), so an existing tag
/// has to fit more clearly to take one. To be re-tuned on the hand labels of the next
/// tag test (`KNOWN_ISSUES.md` § "2026-10-03 tag test").
///
/// 2026-10-05: 0.09, the user's choice after a simulation on the real Vault's 180 labelled
/// pairs (`KNOWN_ISSUES.md` § "2026-10-05 real-Vault simulation"): with partial word matches
/// needing `TAG_LITERAL_EXTRA_MARGIN` more, 0.09 kept 52 of 89 related and 7 of 57 unrelated
/// (9.9% of what it kept); 0.10 kept 47 and 4, losing related tags for little.
pub const TAG_OBJECT_MARGIN: f32 = 0.09;

/// v0.31.26 (ADR-0052): a tag whose name is a word in the note is judged with that word
/// taken out, but only while at least this many words are left; below it the note is
/// mostly the tag's name and the re-embedded text says little (`TAG_LITERAL_EXTRA_MARGIN`
/// applies instead). Words are runs of letters and digits, counted in the text the tag
/// model read (title + body). The plan's starting value, not measured yet: tune it on
/// the hand labels with `TAG_LITERAL_EXTRA_MARGIN`.
pub const TAG_MASK_MIN_WORDS: usize = 8;

/// v0.31.26 (ADR-0052): what a word-match tag on a note too short to mask must clear on
/// top of `TAG_OBJECT_MARGIN`. The note's embedding contains the tag's name, so the tag
/// scores high whatever the note is about (`v0315chk keep` on every `v0315chk …` note,
/// 2026-10-03 tag test). The plan's starting value, to be tuned on the hand labels.
pub const TAG_LITERAL_EXTRA_MARGIN: f32 = 0.04;

/// The most new tags one answer may mint. Mirrors `SUGGEST_TAGS_SCHEMA`'s `new.maxItems`,
/// as a defence in case a model ignores the schema. v0.15 Part C tightened it from 2 to 1
/// because the model minted junk one-off tags.
///
/// v0.31.26 (ADR-0052 and its 2026-10-05 amendment): briefly 2, when fewer than two
/// existing tags fit; the 2026-10-04 tag test then minted 110 new names, 40 of them junk,
/// so it is 1 again. `split_tag_budget` still keeps a place for that one.
pub const MAX_NEW_TAGS: usize = 1;

/// v0.31.26 (ADR-0052, amended 2026-10-05): a proposed new tag whose name embeds this
/// close (or closer) to an existing tag's name reuses that tag instead, as an existing pick
/// that must pass the same gate (`nearest_reusable_tag`). Cosine of the two names' vectors,
/// embedded alike (`TextEmbedder::embed`, normalised).
///
/// Measured on the TesseractTest copy after the 2026-10-04 run (281 tags; each of the 110
/// names it minted against its nearest other tag). At or above 0.85, merged:
/// `hill-run-fuel-management` → `running-fuel-management` 0.856,
/// `tempo-run-fuel-management` → `running-fuel-management` 0.853, `fuel-strategy` →
/// `fuel-management` 0.853, `tree-terminology` → `tree-structures` 0.861,
/// `composting-kitchen-scraps` → `composting` 0.896, `hackerhut-event-location` →
/// `hackerhut-event` 0.920. Below it, kept apart:
/// `pill-check` / `v027-pill-check` 0.847, `tesseract-mobile-edit` /
/// `tesseract-browse-view-mobile` 0.844, `long-run-fuel-management` /
/// `running-fuel-management` 0.844 (it reuses `fuel-management`, 0.872, instead),
/// `v0322chk-photo` / `v0322chk-pdf` 0.840, `cross-site-segmentation` /
/// `cross-site-generalization` 0.837, `rust-learn` / `rust-async` 0.829,
/// `cooking-tomato-soup` / `gardening-tomato-care` 0.764. Sibling tags
/// the user already keeps apart sit just under it too (`sourdough-starter` /
/// `sourdough-schedule` 0.848, `plumbing-appointment` / `plumbing-repair` 0.840). Wrong
/// merges above it are all test-code names, where the shared code dominates the vector
/// (`v0315chk-banana-bread` → `v0315chk-pancake` 0.862, `v0315chk-dal-tadka` →
/// `v0315chk-manual` 0.852, `wiki-target-0929` → `wiki-source-0929` 0.910); the gate still
/// judges those against the note. Replayed in minting order, 0.85 reuses 15 of the 110
/// (0.84: 20, 0.86: 13, 0.90: 6). One vocabulary, one embedder: re-measure on a real
/// Vault's tags.
pub const TAG_NEW_REUSE_SIM: f32 = 0.85;

/// v0.31.18: a Collection's tags are offered as a hint only from this many members.
pub const COLLECTION_HINT_MIN_MEMBERS: i64 = 3;

/// Cap on tag-suggestion calls per Sync (bounds Sync duration; §7 risk note).
pub const MAX_TAG_OBJECTS_PER_SYNC: usize = 40;

/// v0.31.23: the estimate a re-tag run shows before it starts, in seconds per Object,
/// until a run has timed itself (`VaultConfig::retag_seconds_per_object`). Measured
/// 2026-10-03 on the TesseractTest copy: 315 Objects in 19 minutes.
pub const RETAG_SECONDS_PER_OBJECT: f64 = 3.6;

/// v0.31.23: how long one drain spends on re-tag jobs before it hands the background
/// loop back (new captures' embeddings, titles, the idle unloads). The loop comes back
/// after `RETAG_LOOP_PAUSE_SECS` rather than its usual 20 s while a run is going. Well
/// under `DRAIN_TIMEOUT_MS`; a drain cut short by that timeout loses nothing, because a
/// re-tag writes its tags in one step after the model answers.
pub const RETAG_PHASE_BUDGET_MS: u64 = 120_000;

/// v0.31.23: the background loop's pause between drains while re-tag jobs are waiting.
/// v0.31.31: and while memo-timing jobs are.
pub const RETAG_LOOP_PAUSE_SECS: u64 = 2;

/// v0.31.31 (ADR-0054): the memo-timing run's estimate, per memo — reading and decoding
/// the m4a and one request to whisper-server, which is already loaded after the first.
pub const TIMING_SECONDS_PER_MEMO: f64 = 2.0;

/// v0.31.31: … plus this per second of audio. The only desktop measurement is the 28:30
/// memo in 12.3 s on an RTX 4060 (`whisper_args`), about 140× realtime; 0.1 (10×) is
/// deliberately slower than that, so a laptop without that GPU isn't promised too little.
/// An estimate, labelled "about" in the dialog.
pub const TIMING_SECONDS_PER_AUDIO_SECOND: f64 = 0.1;

/// v0.31.31: a memo with no stored length counts as this many seconds in the estimate.
pub const TIMING_ASSUMED_MEMO_SECONDS: f64 = 30.0;

/// v0.31.31: how long one drain spends on memo-timing jobs before handing the loop back,
/// as `RETAG_PHASE_BUDGET_MS` does for re-tags.
pub const TIMING_PHASE_BUDGET_MS: u64 = 120_000;

/// v0.31.23: a drain's timing is stored for the next estimate only from this many
/// Objects; one card's re-tag includes the model's start-up and would read as 10 s each.
pub const RETAG_TIMING_MIN_SAMPLE: u32 = 5;

/// v0.31.23: how long a Sync waits for the background drain to finish the re-tag job
/// it is on (it stops at the next one once `sync_running` is set), so the Sync's own
/// embedding drain still runs. Only while a re-tag run is going.
pub const RETAG_SYNC_WAIT_MS: u64 = 15_000;

/// Upper bound on how many nearest existing tags ground the suggestion prompt (D7).
///
/// v0.19.6: an *upper* bound now, not a fixed count — see `tag_shortlist_len`. A flat
/// 15 was fine against a mature vocabulary and actively harmful against a small one:
/// with 20 tags in the Vault it handed the model 75% of everything under the heading
/// "Existing tags nearest to this note", which necessarily included every tag of the
/// one big Collection. A bookmark called "Creative Problem-Solving Demo" came back
/// tagged `hh-essentials, social-network, hackerhut`. The list was not a shortlist; it
/// was the vocabulary with a misleading label.
pub const TAG_TOP_K: usize = 15;

/// v0.19.6: the shortlist may never exceed this fraction of the whole vocabulary
/// (1/3), so "nearest" always means a genuine minority of what exists.
pub const TAG_SHORTLIST_DIVISOR: usize = 3;

/// v0.19.6: raw-cosine floor for a tag to appear in the shortlist at all.
///
/// Deliberately raw, not centred: this compares a *document* embedding against a
/// *tag-name* embedding — two different populations, so the corpus mean computed over
/// documents does not apply. The floor is the cruder tool that does work across
/// populations. An Object whose nearest tag is below this gets an **empty** shortlist,
/// which is the correct answer for something genuinely unlike anything filed so far.
pub const TAG_MIN_SIM: f32 = 0.45;

/// Member samples fed to the cluster-naming prompt.
pub const NAME_SAMPLE_MEMBERS: usize = 16;
/// How much of each of them it reads.
pub const NAME_SAMPLE_CHARS: usize = 140;
