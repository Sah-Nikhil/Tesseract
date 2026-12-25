//! Search & Timeline (v0.9). Hybrid ranking (D3: BM25 + vector, RRF-fused, no
//! generative synthesis — ADR-0008) plus the shared FilterSpec engine (D4). See
//! `docs/plans/v0.9-search-timeline.md` for the grilled D7/D8/D10/D11 revisions:
//! the results board is client-only (no DB writes), and "saving" a search files
//! its results into a real Collection via the existing v0.8 commands — nothing
//! here needs to know about that; it's plain frontend orchestration.

pub mod filter;

use crate::commands::objects::{row_to_object, COLS};
use crate::models::{BookmarkExt, TesseractObject};
use crate::vault::AppState;
use filter::FilterSpec;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection};
use serde::Serialize;
use std::collections::HashMap;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

/// Candidate pool size per system before RRF fuse + post-filter (§7 risk note:
/// a narrow filter over a broad query can under-return — not a correctness bug,
/// a tuning knob).
const POOL_SIZE: i64 = 100;
/// RRF's k constant (D3).
const RRF_K: f32 = 60.0;
/// Recent-searches cap (CONTEXT.md "Search History" — "capped small").
const HISTORY_LIMIT: i64 = 20;

/// v0.24.3: **the relevance floor the vector half never had.**
///
/// `vec_distance_cosine` returns cosine *distance* (`1 - similarity`), so a smaller
/// number is a closer match and this is a ceiling, not a floor, in the arithmetic.
///
/// Until now the vector half was `ORDER BY vec_distance_cosine(...) LIMIT POOL_SIZE`
/// with no predicate at all — which is a **sort of the whole corpus, not a search**.
/// Any vault smaller than `POOL_SIZE` therefore had every embedded Object returned for
/// every query ever typed: the keyword hits floated to the top (they score from two
/// lists in the RRF fuse) and the entire rest of the vault trailed behind them in
/// cosine order. On a 34-Object vault that reads as "search is broken and returns
/// everything", which is exactly how it was reported.
///
/// Note what this is *not*: `POOL_SIZE` is not a relevance mechanism. Raising the
/// vault above 100 Objects would have hidden the symptom without fixing anything —
/// the 100 nearest would still be 100 unfiltered rows. Exclusion has to be a
/// predicate, and this is it.
///
/// **Measured against named Objects, not bare numbers.** Swept 2026-08-14 on the
/// author's live Vault (36 Objects, all embedded, EmbeddingGemma). The query
/// `mobile app tags and folders` is the one that settled it:
///
/// ```text
/// 0.288  Mobile App Folder and Tag Interface      exact
/// 0.488  Cluly for mobile.                        related
/// 0.490  an image in stream on mobile…            related
/// 0.532  everything is not being properly synced… related (folder view)
/// ---- the gap ----
/// 0.572  tesseract feature issue                  tangential
/// 0.576  Spotlight but Tauri                      tangential
/// 0.608  WhatsApp to Calendar Event Converter     unrelated
/// ```
///
/// There are **three** bands, not two: ~0.29 exact, ~0.49–0.53 related, ~0.57+
/// tangential. `0.55` sits in the gap between the second and third.
///
/// Corroborated by a second query with a *differently placed* gap —
/// `things I want to fix in Tesseract`:
///
/// ```text
/// 0.345  Tesseract Spelling Mistakes           relevant
/// 0.409  Tesseract: Prevent repeated pasting…  relevant
/// 0.460  Tesseract Peer-to-Peer Security…      relevant
/// ---- the gap ----
/// 0.563  Custom Search & AI Tool Integration   mixed from here down
/// 0.584  FluidVoice Voice Synthesis Project    unrelated
/// ```
///
/// A third, `syncing problems between phone and desktop`, gaps at 0.531→0.574.
///
/// The three gaps sit at 0.532→0.572, 0.460→0.563 and 0.531→0.574. **0.55 is inside
/// all three**, which is what makes it a threshold rather than a fit to one query.
/// Note the tails: past ~0.56 the lists *interleave* relevant and irrelevant Objects,
/// which is the real definition of "past the useful cut" — not an absence of true
/// positives, but the loss of any ordering between them.
///
/// Worth knowing that the space genuinely discriminates rather than clustering
/// everything Tesseract-shaped together: *Mobile App Folder and Tag Interface* scores
/// **0.288** against `mobile app tags and folders` and **0.641** against `syncing
/// problems between phone and desktop`. If a future re-sweep finds that spread
/// collapsing, the mean-centring question (see `sync::mean_center`) is the thing to
/// reopen — not this constant.
///
/// **The first attempt at this constant was 0.47, and it was wrong for an instructive
/// reason.** It was swept on distances alone, with no titles attached, so the
/// 0.49–0.53 band was read as noise — a query (`app`) whose *nearest* neighbour was
/// 0.488 looked like a query nothing matched. It was not: those were the genuinely
/// relevant Objects. A distance with no title is unfalsifiable, which is why
/// `debug_label_distances` exists and why a re-sweep must read names, not numbers.
///
/// None of the constants in `sync/config.rs` could be borrowed for this:
/// `ASSIGN_THRESHOLD`, `DBSCAN_EPS` and `TAG_MIN_SIM` operate on **mean-centred
/// document↔document** pairs; this is **raw query↔document**. See `sync::mean_center`
/// on why centring a cross-population comparison subtracts the wrong vector.
///
/// Re-sweep with `TESSERACT_SEARCH_MAX_DISTANCE` if the Vault's character changes.
/// Note what the sweep also revealed about *queries*: a bare category word (`app`,
/// `application`) produces a nearly flat distribution because the query vector lands
/// near the corpus centroid — semantic search here rewards a description, and the
/// keyword half is the right tool for a word the notes literally contain.
///
/// Safety net if this is ever set too tight: the keyword and tag halves are untouched
/// by it, so an exact title/body/tag match is always still returned. A wrong value
/// here degrades semantic recall; it cannot make a literal search return nothing.
const VECTOR_MAX_DISTANCE: f32 = 0.55;

/// v0.31.1: **a query that means nothing gets no semantic results.**
///
/// `VECTOR_MAX_DISTANCE` is per result, and on its own it let gibberish through:
/// "qwxzvbnm" returned 21 results on the 2026-09-28 test Vault. A few near-empty
/// Objects (a bookmark that is only a title, "Goal Setting and Discipline", "BBC -
/// Home") sit close to *every* query, so a contentless query's nearest neighbours land
/// at 0.41–0.55, inside the ceiling and closer than some genuine matches (0.49).
///
/// No distance ceiling separates those two, so this compares against a contentless
/// query instead: the query prefix alone, embedded beside every search. A document
/// that is just as close to the empty query is close because it is generic, not
/// because it matches. The vector half is kept only when its best result is at least
/// this much nearer the query than the empty query is to that same result.
///
/// Swept 2026-09-29 (`docs/records/KNOWN_ISSUES.md` § v0.31.1 search row) on the
/// TesseractTest Vault (192 embedded Objects) and a copy of the author's own (63),
/// 15 queries with a known answer and 9 gibberish or off-topic ones:
///
/// ```text
/// best result's margin over the empty query
///   queries with a real match   0.105 … 0.364   (except "kids superhero tv show", 0.035)
///   loose paraphrases           0.070 … 0.119   ("Funding to study abroad" → DAAD 0.079,
///                                                 "plans for the tech meetup" 0.087)
///   gibberish / off-topic       ≤ 0.058          ("qwxzvbnm" 0.058, "zxqv plorp" 0.050)
/// ```
///
/// **0.065, and the gap is narrow.** The first cut, 0.08, was set before the paraphrases
/// were measured and lost "Funding to study abroad" (the phone run found it empty the
/// same afternoon). Between 0.058 and 0.070 there is nothing else to aim at. If either
/// side moves, a second signal was seen in the same sweep: gibberish's top five margins
/// are flat (0.058 → 0.026) where a real match stands out (0.079 → −0.099), but a query
/// matching a whole cluster is flat too (the tech meetup, 0.087 → 0.060), so it is not
/// a rule on its own. The one real query lost at 0.065 matched only "Power Rangers
/// Jungle Fury" at 0.536. Keyword and tag matches are untouched, as with the ceiling.
const NULL_QUERY_MARGIN: f32 = 0.065;

/// Whether any retrieved Object is nearer the query than the empty query by at least
/// `margin`. Pure, beside `apply_distance_ceiling`, for the same reason: a policy
/// that can reject everything must be testable without a model.
fn query_has_signal(scored: &[(String, f32)], null_dist: &HashMap<String, f32>, margin: f32) -> bool {
    scored
        .iter()
        .any(|(id, d)| null_dist.get(id).is_some_and(|d0| d - d0 <= -margin))
}

/// Every live Object's distance to the empty query, for `query_has_signal`. A full
/// scan like `vector_search` itself; the pool is filtered in Rust (see there for why
/// no predicate goes on a vec0 distance).
fn null_query_distances(conn: &Connection, null_json: &str) -> Result<HashMap<String, f32>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT o.id, vec_distance_cosine(e.embedding, ?1) \
             FROM object_embeddings_text e JOIN objects o ON o.id = e.object_id \
             WHERE o.deleted_at IS NULL",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![null_json], |r| Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)? as f32)))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<HashMap<_, _>>>().map_err(|e| e.to_string())
}

/// Dev-only override for `VECTOR_MAX_DISTANCE`, so the value can be swept across a
/// dozen queries in one session without a recompile per step.
///
/// `#[cfg(debug_assertions)]` is load-bearing: ADR-0026 puts app behaviour in
/// `config.json`, and this must never become a second, invisible configuration
/// surface in a shipped build. A release binary reads the constant and nothing else.
fn vector_max_distance() -> f32 {
    #[cfg(debug_assertions)]
    {
        if let Ok(raw) = std::env::var("TESSERACT_SEARCH_MAX_DISTANCE") {
            if let Ok(v) = raw.trim().parse::<f32>() {
                return v;
            }
        }
    }
    VECTOR_MAX_DISTANCE
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub results: Vec<TesseractObject>,
    /// False when the embedding slot isn't installed — keyword-only mode (D3's
    /// graceful-degradation house style). Frontend can hint this to the user.
    pub vector_used: bool,
    /// v0.31.31: for each result the keyword half found, the words it matched — every
    /// term of the query, since the half ANDs them (`match_terms`). A result found only
    /// by meaning or by a tag has no entry, so the Memo View marks nothing for it.
    pub keyword_matches: HashMap<String, Vec<MatchTerm>>,
}

/// v0.31.31: one word the keyword half matched, as FTS5 matched it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchTerm {
    /// Lowercase letters and digits, one run of them (the tokenizer's unit).
    pub text: String,
    /// `"meet"*`: any word starting with `text` matched. Otherwise the whole word.
    pub prefix: bool,
}

/// v0.31.31: the words `sanitize_fts_query(q)` asks FTS5 for, as FTS5 sees them. A quoted
/// token is a phrase of its letter/digit runs ("ferrari's" is `ferrari` then `s`), and
/// only its last run carries the wildcard, under the same 3-letter rule — so this marks
/// exactly what matched, not a looser guess. Lowercased; the Memo View also ignores
/// accents, as the `unicode61` tokenizer does.
pub(crate) fn match_terms(q: &str) -> Vec<MatchTerm> {
    let mut out: Vec<MatchTerm> = Vec::new();
    for tok in q.split_whitespace() {
        let runs: Vec<String> = tok
            .split(|c: char| !c.is_alphanumeric())
            .filter(|r| !r.is_empty())
            .map(str::to_lowercase)
            .collect();
        let last = runs.len().saturating_sub(1);
        for (i, run) in runs.into_iter().enumerate() {
            let prefix = i == last && run.chars().count() >= FTS_PREFIX_MIN_CHARS;
            let term = MatchTerm { text: run, prefix };
            if !out.contains(&term) {
                out.push(term);
            }
        }
    }
    out
}

/// v0.31.31: `SearchResults::keyword_matches` — the query's terms for each result the
/// keyword half returned, none for the rest.
pub(crate) fn keyword_matches_for(
    results: &[TesseractObject],
    keyword_ids: &[String],
    query: &str,
) -> HashMap<String, Vec<MatchTerm>> {
    let terms = match_terms(query);
    if terms.is_empty() {
        return HashMap::new();
    }
    let hits: std::collections::HashSet<&str> = keyword_ids.iter().map(String::as_str).collect();
    results
        .iter()
        .filter(|o| hits.contains(o.id.as_str()))
        .map(|o| (o.id.clone(), terms.clone()))
        .collect()
}

/// v0.31.7: the shortest word that gets a prefix wildcard in the keyword half.
const FTS_PREFIX_MIN_CHARS: usize = 3;

/// FTS5 query syntax injection guard (§7 risk item): wrap every whitespace-split
/// token as its own quoted string literal (doubling embedded quotes). Adjacent
/// quoted literals default to implicit AND in FTS5 (D3/D6's "F1" + "Ferrari"
/// behavior), and wrapping neutralizes special characters (`-`, `:`, `NEAR`, `*`)
/// a raw token could otherwise be interpreted as.
///
/// v0.31.7: **and a prefix wildcard after the closing quote** (`"meet"*`), so `meet`
/// finds `meeting`, as the phone's own keyword search has since v0.25
/// (`ftsMatchQuery`). Semantic "meet" found nothing while the phone's keyword mode
/// found two notes (2026-09-29): the vector half had nothing for a lone word, and this
/// half matched whole words only. The `*` sits outside the quotes, so it is FTS5's
/// prefix syntax, never anything the user typed. It is added only when the token's
/// **last** run of letters/digits has `FTS_PREFIX_MIN_CHARS` or more, because the
/// tokenizer splits a quoted token at punctuation and the wildcard lands on its last
/// piece: `"c++"*` would be `c*` and `"ferrari's"*` would be `s*`.
fn sanitize_fts_query(q: &str) -> String {
    q.split_whitespace()
        .map(|tok| {
            let quoted = format!("\"{}\"", tok.replace('"', "\"\""));
            // Trailing punctuation ("notes,") is dropped by the tokenizer, so it
            // doesn't move the wildcard; measure the run before it.
            let last_run = tok
                .trim_end_matches(|c: char| !c.is_alphanumeric())
                .split(|c: char| !c.is_alphanumeric())
                .next_back()
                .map_or(0, |run| run.chars().count());
            if last_run >= FTS_PREFIX_MIN_CHARS {
                format!("{quoted}*")
            } else {
                quoted
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn normalize(v: &mut [f32]) {
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

/// D3: Reciprocal Rank Fusion over any number of candidate systems. Ranks are
/// 1-indexed per the standard formula. An id present in more than one system
/// accumulates a term from each — that's the point.
///
/// Takes a slice of lists rather than a fixed pair because v0.22 added a third
/// system (tag names); a fourth costs one more element, not another parameter.
/// Ties break on id so the order is deterministic — `HashMap` iteration is not, and
/// with three systems ties are common enough that an unstable order would show up as
/// results shuffling between identical searches.
fn rrf_fuse(lists: &[&[String]]) -> Vec<String> {
    let mut scores: HashMap<&str, f32> = HashMap::new();
    for list in lists {
        for (rank, id) in list.iter().enumerate() {
            *scores.entry(id.as_str()).or_insert(0.0) += 1.0 / (RRF_K + rank as f32 + 1.0);
        }
    }
    let mut scored: Vec<(&str, f32)> = scores.into_iter().collect();
    scored.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(b.0))
    });
    scored.into_iter().map(|(id, _)| id.to_string()).collect()
}

/// Whitespace-split, lowercased query tokens — the same split `sanitize_fts_query`
/// performs, without the FTS quoting.
fn query_tokens(q: &str) -> Vec<String> {
    q.split_whitespace().map(|t| t.to_lowercase()).collect()
}

/// Escape a user token for `LIKE`, with `\` as the ESCAPE character. Without this a
/// tag search for `100%` matches every tag.
fn escape_like(tok: &str) -> String {
    tok.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// v0.22: **a tag name is not in the FTS index and never was.** `fts_objects` is
/// external-content over `objects` (migration 0002), whose columns are title,
/// ai_title, ai_summary and content_text — there is no tags column to index. So
/// searching for a tag you applied yourself found only the Objects that happened to
/// *spell* it in their own text, and a tag whose name appears nowhere in the body was
/// unreachable from keyword search entirely.
///
/// Tags contribute their own candidate list to the RRF fuse rather than being folded
/// into the FTS table. Folding them in needs a denormalized `objects.tags_text`
/// column plus triggers on `object_tags` **and** `tags` to keep it current, and a
/// denormalized column that drifts is invisible until someone searches; the fuse is
/// already this codebase's mechanism for "another system also thinks these are
/// relevant" and costs no schema.
///
/// A one-word query matches a tag name as a **prefix** (`hacker` finds `hackerhut`,
/// `app` finds `app ideas`): that is Ctrl+K type-ahead, and a tag vocabulary is small,
/// hand-made and hyphenated, so a prefix there is a hit rather than noise. Shorter tag
/// names rank first: they are the closest thing to what was typed.
///
/// v0.31.7: a query of **several words** is a sentence, and "any word is a prefix of the
/// tag" turned it into noise: "mobile app tags and folders" ranked study PDFs 3rd–8th
/// because "and" matched `android-integration` and "app" matched `app ideas`. So with two
/// or more words a tag matches only when **every word of the tag** starts with one of the
/// query's words (`machine learning notes` → `machine-learning`), stopwords and one-letter
/// words don't count, and `app` alone no longer pulls in `app ideas`.
fn tag_search(conn: &Connection, tokens: &[String], limit: i64) -> Result<Vec<String>, String> {
    if tokens.is_empty() {
        return Ok(Vec::new());
    }
    if tokens.len() > 1 {
        return tag_search_sentence(conn, tokens, limit);
    }
    let clauses = tokens
        .iter()
        .map(|_| "t.name LIKE ? ESCAPE '\\'")
        .collect::<Vec<_>>()
        .join(" OR ");
    let sql = format!(
        "SELECT o.id, MIN(LENGTH(t.name)) AS closeness FROM objects o \
         JOIN object_tags ot ON ot.object_id = o.id \
         JOIN tags t ON t.id = ot.tag_id \
         WHERE o.deleted_at IS NULL AND ({clauses}) \
         GROUP BY o.id ORDER BY closeness ASC, o.modified_at DESC LIMIT ?"
    );
    let mut all_params: Vec<Value> = tokens
        .iter()
        .map(|t| Value::from(format!("{}%", escape_like(t))))
        .collect();
    all_params.push(Value::from(limit));

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params_from_iter(all_params.iter()), |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// v0.31.7: words too common to say which tag was meant. Only consulted for queries of
/// several words; a one-word query is taken as typed.
const TAG_STOPWORDS: &[&str] = &[
    "a", "an", "and", "the", "of", "for", "to", "in", "on", "at", "by", "with", "from", "about",
    "into", "or", "is", "are", "was", "were", "be", "been", "it", "its", "this", "that", "these",
    "those", "what", "which", "who", "why", "how", "when", "where", "my", "me", "i", "you",
    "your", "our", "we", "not", "no", "but", "so", "if", "than", "then", "them", "they", "their",
    "there", "all", "any", "some", "more", "most", "very", "just", "also", "only", "can", "will",
    "do", "does", "did", "has", "have", "had", "as", "up", "out", "via", "per",
];

/// The words of a query or a tag name: lowercased runs of letters and digits.
fn words_of(s: &str) -> Vec<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// v0.31.7: `tag_search` for a query of several words. A tag matches when every word of
/// its name starts with one of the query's meaningful words (see `tag_search`).
fn tag_search_sentence(conn: &Connection, tokens: &[String], limit: i64) -> Result<Vec<String>, String> {
    let mut query_words: Vec<String> = tokens
        .iter()
        .flat_map(|t| words_of(t))
        .filter(|w| w.chars().count() >= 2 && !TAG_STOPWORDS.contains(&w.as_str()))
        .collect();
    query_words.sort();
    query_words.dedup();
    if query_words.is_empty() {
        return Ok(Vec::new());
    }
    // Candidates: tags containing any query word anywhere; coverage is decided below.
    let clauses = query_words
        .iter()
        .map(|_| "t.name LIKE ? ESCAPE '\\'")
        .collect::<Vec<_>>()
        .join(" OR ");
    let sql = format!(
        "SELECT o.id, t.name, o.modified_at FROM objects o \
         JOIN object_tags ot ON ot.object_id = o.id \
         JOIN tags t ON t.id = ot.tag_id \
         WHERE o.deleted_at IS NULL AND ({clauses})"
    );
    let bind: Vec<Value> = query_words.iter().map(|w| Value::from(format!("%{}%", escape_like(w)))).collect();
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params_from_iter(bind.iter()), |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    // Per Object: the shortest covered tag name (closest match), then newest.
    let mut best: HashMap<String, (usize, i64)> = HashMap::new();
    for (id, name, modified_at) in rows {
        let tag_words = words_of(&name);
        let covered = !tag_words.is_empty()
            && tag_words.iter().all(|w| query_words.iter().any(|q| w.starts_with(q.as_str())));
        if !covered {
            continue;
        }
        let len = name.chars().count();
        let entry = best.entry(id).or_insert((len, modified_at));
        entry.0 = entry.0.min(len);
    }
    let mut ranked: Vec<(String, usize, i64)> = best.into_iter().map(|(id, (len, m))| (id, len, m)).collect();
    ranked.sort_by(|a, b| a.1.cmp(&b.1).then(b.2.cmp(&a.2)).then(a.0.cmp(&b.0)));
    Ok(ranked.into_iter().take(limit.max(0) as usize).map(|(id, _, _)| id).collect())
}

fn keyword_search(conn: &Connection, sanitized: &str, limit: i64) -> Result<Vec<String>, String> {
    if sanitized.is_empty() {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "SELECT o.id FROM fts_objects f JOIN objects o ON o.rowid = f.rowid \
             WHERE fts_objects MATCH ?1 AND o.deleted_at IS NULL \
             ORDER BY bm25(fts_objects) LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![sanitized, limit], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// v0.24.3: the vector half, extracted from `run_search` so it can be tested.
///
/// It lived inline inside an `async` command that needs an `AppHandle`, which is the
/// mechanical reason it shipped without a relevance floor while its two siblings
/// (`keyword_search`, `tag_search`) were unit-tested from the day they were written.
/// Taking a query vector as JSON rather than an embedder handle is what makes it a
/// plain `Connection` function like the other two.
///
/// Returns **unfiltered** `(id, distance)` pairs in ascending distance. Retrieval and
/// the relevance policy are deliberately two functions: a threshold that rejects
/// everything must still be able to show what it rejected, or a sweep has nothing to
/// read. `apply_distance_ceiling` is the policy half.
///
/// The distance is filtered in Rust rather than in the `WHERE` clause on purpose.
/// `object_embeddings_text` is a `vec0` virtual table, and putting a predicate on the
/// distance expression invites the query planner down a different path than the
/// brute-force scan this JOIN already performs — sqlite-vec has its own opinions about
/// which shapes are KNN queries (see `jobs::write_vec_row` for what happens when a
/// vec0 table is assumed to behave like an ordinary one). Filtering `POOL_SIZE` rows
/// in Rust is free and has no such ambiguity.
fn vector_search(
    conn: &Connection,
    query_json: &str,
    limit: i64,
) -> Result<Vec<(String, f32)>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT o.id, vec_distance_cosine(e.embedding, ?1) AS dist \
             FROM object_embeddings_text e JOIN objects o ON o.id = e.object_id \
             WHERE o.deleted_at IS NULL ORDER BY dist LIMIT ?2",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![query_json, limit], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, f64>(1)? as f32))
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// Dev-only: name the Objects behind a list of `(id, distance)` pairs.
///
/// Distances alone cannot answer the question a sweep actually asks — "*should* this
/// one have matched?" — because a number without a title is unfalsifiable. Reading
/// `0.488` tells you nothing; reading `0.488 Mobile App Folder and Tag Interface`
/// tells you immediately whether the ceiling is too tight or the model simply does
/// not relate the query to that document.
#[cfg(debug_assertions)]
fn debug_label_distances(conn: &Connection, scored: &[(String, f32)], take: usize) -> Vec<String> {
    use rusqlite::OptionalExtension;
    scored
        .iter()
        .take(take)
        .map(|(id, d)| {
            let title: Option<String> = conn
                .query_row(
                    "SELECT COALESCE(NULLIF(title,''), ai_title, type) FROM objects WHERE id = ?1",
                    params![id],
                    |r| r.get(0),
                )
                .optional()
                .ok()
                .flatten();
            format!("{d:.3} {}", title.unwrap_or_else(|| id.clone()))
        })
        .collect()
}

/// The relevance policy: drop every candidate beyond `max_distance`, keeping order.
///
/// Pure and separate from the SQL so the threshold's behaviour is testable without a
/// vec0 table, and so `run_search` can log the full retrieved distribution before this
/// runs. `NaN` distances are dropped rather than kept — a comparison against `NaN` is
/// false either way, and this spells out which side that lands on.
fn apply_distance_ceiling(scored: &[(String, f32)], max_distance: f32) -> Vec<String> {
    scored
        .iter()
        .filter(|(_, d)| *d <= max_distance)
        .map(|(id, _)| id.clone())
        .collect()
}

/// Materialize a set of candidate ids (already filtered) back into full rows,
/// then reorder to match the fused rank order — one query instead of N.
fn materialize_in_order(
    conn: &Connection,
    ranked_ids: &[String],
    filter: &FilterSpec,
    limit: i64,
) -> Result<Vec<TesseractObject>, String> {
    if ranked_ids.is_empty() {
        return Ok(Vec::new());
    }
    let (filter_sql, filter_params) = filter.where_clause();
    let placeholders = ranked_ids.iter().map(|_| "?").collect::<Vec<_>>().join(",");
    let sql = format!("SELECT {COLS} FROM objects o WHERE o.id IN ({placeholders}) AND {filter_sql}");
    let mut all_params: Vec<Value> = ranked_ids.iter().cloned().map(Value::from).collect();
    all_params.extend(filter_params);

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params_from_iter(all_params.iter()), row_to_object)
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    let by_id: HashMap<&str, &TesseractObject> = rows.iter().map(|o| (o.id.as_str(), o)).collect();

    let mut out = Vec::new();
    for id in ranked_ids {
        if let Some(o) = by_id.get(id.as_str()) {
            out.push((*o).clone());
            if out.len() as i64 >= limit {
                break;
            }
        }
    }
    Ok(out)
}

/// D10: fast, synchronous, keyword-only — powers the live Spotlight-style dropdown.
/// Never touches the embedder, so it can't be slowed by a cold subprocess spawn.
#[tauri::command]
pub fn quick_search(state: State<AppState>, query: String, limit: i64) -> Result<Vec<TesseractObject>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let sanitized = sanitize_fts_query(&query);
    let keyword_ids = keyword_search(conn, &sanitized, limit)?;
    // v0.22: the popup is where a tag name gets typed first, so it fuses the tag list
    // too. Still no embedder call — this stays the fast, synchronous half (D10).
    let tag_ids = tag_search(conn, &query_tokens(&query), limit)?;
    let fused = rrf_fuse(&[&keyword_ids, &tag_ids]);
    materialize_in_order(conn, &fused, &FilterSpec::default(), limit)
}

/// D10/D3: full hybrid search for the Search screen's board — FTS5 + vector RRF,
/// post-filtered through FilterSpec (D4). Empty query with filters set falls back
/// to a plain filtered list by `modified_at DESC` (no dead end for "just show me
/// Notes tagged X").
#[tauri::command]
pub async fn run_search(
    app: AppHandle,
    query: String,
    filter: FilterSpec,
    limit: i64,
) -> Result<SearchResults, String> {
    run_search_core(&app, &query, &filter, limit).await
}

/// v0.25: the same pipeline, minus the `#[tauri::command]` wrapper.
///
/// `GET /search` (ADR-0037) has to run **this**, not a copy of it. The fuse is three
/// candidate systems, a distance ceiling and an RRF tie-break rule; a second
/// implementation of that on the HTTP side would be two rankers that agree until they
/// don't, and the phone would be the surface where the disagreement showed up — with
/// no way to tell it apart from a transport fault. Same reason `server/handlers.rs`
/// calls `*_core` fns everywhere else (v0.10 D11).
///
/// It takes an `&AppHandle` rather than a `State`, which is exactly what an axum
/// handler has. The embedder path underneath is thread-agnostic: `ensure_embedder`
/// only constructs the `TextEmbedder` holder, and the actual `llama-server` spawn goes
/// through `models_host::supervisor`, which owns its own child process and port. There
/// is nothing main-thread-bound between here and the model.
pub(crate) async fn run_search_core(
    app: &AppHandle,
    query: &str,
    filter: &FilterSpec,
    limit: i64,
) -> Result<SearchResults, String> {
    let state = app.state::<AppState>();
    let trimmed = query.trim();

    if trimmed.is_empty() {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        let (filter_sql, filter_params) = filter.where_clause();
        let sql = format!("SELECT {COLS} FROM objects o WHERE {filter_sql} ORDER BY o.modified_at DESC LIMIT ?");
        let mut all_params = filter_params;
        all_params.push(Value::from(limit));
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params_from_iter(all_params.iter()), row_to_object)
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        return Ok(SearchResults { results: rows, vector_used: false, keyword_matches: HashMap::new() });
    }

    // Keyword + tag halves — sync DB work, one lock acquisition for both.
    let sanitized = sanitize_fts_query(trimmed);
    let (keyword_ids, tag_ids) = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        (
            keyword_search(conn, &sanitized, POOL_SIZE)?,
            tag_search(conn, &query_tokens(trimmed), POOL_SIZE)?,
        )
    };

    // Vector half — async; graceful skip if the embedding slot isn't installed.
    let mut vector_ids: Vec<String> = Vec::new();
    let mut vector_used = false;
    if crate::jobs::ensure_embedder(app).await {
        let embedded = {
            let g = state.embedder.lock().await;
            match g.as_ref() {
                // v0.31.1: the empty query rides in the same request (`NULL_QUERY_MARGIN`).
                Some(emb) => emb.embed_query_and_null(trimmed).await,
                None => Err("embedder gone".to_string()),
            }
        };
        if let Ok((mut qvec, mut nullvec)) = embedded {
            normalize(&mut qvec);
            normalize(&mut nullvec);
            let json = serde_json::to_string(&qvec).map_err(|e| e.to_string())?;
            let null_json = serde_json::to_string(&nullvec).map_err(|e| e.to_string())?;
            let max_distance = vector_max_distance();
            let (scored, null_dist) = {
                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                (vector_search(conn, &json, POOL_SIZE)?, null_query_distances(conn, &null_json)?)
            };
            vector_ids = if query_has_signal(&scored, &null_dist, NULL_QUERY_MARGIN) {
                apply_distance_ceiling(&scored, max_distance)
            } else {
                Vec::new()
            };
            // Dev-build tuning aid: a sweep needs to see where this vault's real
            // query↔document distances actually fall, and there is no other way to
            // read them — the command returns Objects, not scores. Logged BEFORE the
            // ceiling is reflected in the output, so a threshold that keeps nothing
            // still prints the numbers that would fix it.
            #[cfg(debug_assertions)]
            {
                // Second lock acquisition, dev-only: the first block released it, and a
                // tuning aid must not shape the production path's locking.
                let guard = state.db.lock().unwrap();
                let conn = guard.as_ref().ok_or("vault not initialized")?;
                let best_margin = scored
                    .iter()
                    .filter_map(|(id, d)| null_dist.get(id).map(|d0| d0 - d))
                    .fold(f32::MIN, f32::max);
                eprintln!(
                    "[search] q={trimmed:?} retrieved={} kept={} max_distance={max_distance} best_margin={best_margin:.3} (need {NULL_QUERY_MARGIN})\n  {}",
                    scored.len(),
                    vector_ids.len(),
                    debug_label_distances(conn, &scored, 10).join("\n  ")
                );
            }
            vector_used = true;
        }
    }

    let fused = rrf_fuse(&[&keyword_ids, &vector_ids, &tag_ids]);
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let results = materialize_in_order(conn, &fused, filter, limit)?;
    let keyword_matches = keyword_matches_for(&results, &keyword_ids, trimmed);
    Ok(SearchResults { results, vector_used, keyword_matches })
}

// ---------------------------------------------------------------------------
// v0.25 — the three decisions `GET /search` makes, as pure functions (ADR-0037)
//
// The axum layer is untested by policy (`src-tauri/CLAUDE.md`) because a handler needs
// a live `AppHandle`. Everything in the handler that is a *decision* rather than a
// lock-and-call therefore lives here, where it has tests.
// ---------------------------------------------------------------------------

/// Result cap when the phone doesn't ask for one. Deliberately far below `/objects`'
/// 200: the response is an id list the phone must then resolve locally, and nobody
/// scrolls past fifty search results on a phone.
pub(crate) const REMOTE_SEARCH_LIMIT_DEFAULT: i64 = 50;

/// Same clamp `list_objects` applies to its own `limit` — a client-supplied bound is a
/// hint, never a licence to make the desktop do unbounded work.
pub(crate) fn clamp_remote_limit(raw: Option<i64>) -> i64 {
    raw.unwrap_or(REMOTE_SEARCH_LIMIT_DEFAULT).clamp(1, 500)
}

/// D3: `mode` is **what ran**, not what was asked for.
///
/// `run_search` degrades to keyword-only when the embedding slot isn't installed
/// (`vector_used: false`) rather than erroring, so a request that asked for semantic
/// search and reached a modelless desktop gets `keyword` back. The phone renders what
/// it is told; it must never claim a semantic search happened because it requested one.
pub(crate) fn remote_search_mode(vector_used: bool) -> &'static str {
    if vector_used {
        "hybrid"
    } else {
        "keyword"
    }
}

/// D6: a refusal, not a warning.
///
/// While `allow_lan_fallback` is on, the server is bound to every interface and the
/// local-network path is cleartext (v0.21 D14; ADR-0033 is reserved for encrypting it
/// in v0.22). A search query is a sentence the user typed about what they are looking
/// for — strictly more revealing than the object sync already on that wire — so the
/// route refuses outright rather than offering to proceed. A "proceed anyway" button on
/// a privacy gate is a gate that is always open.
///
/// This is the **server** half of the gate. The phone also refuses before composing the
/// request (it reads `lanFallbackEnabled` off `/health`), which is the half that keeps
/// the query off the wire at all; this half is what stops the policy being enforced
/// only by the party that benefits from skipping it.
pub(crate) fn remote_search_allowed(allow_lan_fallback: bool) -> bool {
    !allow_lan_fallback
}

/// D5: flat, `created_at`-ordered, cursor-paginated. Bucketing (Today/Yesterday/
/// This Week/month/year) is computed client-side — see the plan's §5.3 note on why
/// (local-timezone "Today" is not something SQLite's UTC-only date functions get
/// right without extra plumbing this phase doesn't need).
pub(crate) fn list_timeline_core(
    conn: &Connection,
    filter: &FilterSpec,
    before: Option<i64>,
    limit: i64,
) -> Result<Vec<TesseractObject>, String> {
    let (filter_sql, mut params) = filter.where_clause();
    let mut sql = format!("SELECT {COLS} FROM objects o WHERE {filter_sql}");
    if let Some(b) = before {
        sql.push_str(" AND o.created_at < ?");
        params.push(Value::from(b));
    }
    sql.push_str(" ORDER BY o.created_at DESC LIMIT ?");
    params.push(Value::from(limit));

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params_from_iter(params.iter()), row_to_object)
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_timeline(
    state: State<AppState>,
    filter: FilterSpec,
    before: Option<i64>,
    limit: i64,
) -> Result<Vec<TesseractObject>, String> {
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let mut rows = list_timeline_core(conn, &filter, before, limit)?;
    // v0.20.2: the Folder view's Recent shelf reuses this query and renders the same
    // `ContentRow` as the folder contents, so it needs the same thumbnails or half
    // the screen's image rows would draw a glyph and the other half a picture.
    // Attached in the command rather than in `_core` because `_core` is pure-SQL and
    // has no vault path — the same split `list_canvas_objects` uses.
    crate::commands::objects::attach_thumbnails(conn, &vault, &mut rows)?;
    attach_link_previews(conn, &vault, &mut rows)?;
    Ok(rows)
}

/// v0.40.4: what a Timeline row shows of a link besides its title: the user's comment, the
/// page's description and its saved picture. The picture goes in `ext_bookmark`, not in
/// `thumbnail_path`: that one is for `image` Objects, and the Folder view draws it.
pub(crate) fn attach_link_previews(
    conn: &Connection,
    vault: &std::path::Path,
    rows: &mut [TesseractObject],
) -> Result<(), String> {
    let is_link = |o: &TesseractObject| o.r#type == "bookmark" || o.r#type == "website";
    let ids: Vec<String> = rows.iter().filter(|o| is_link(o)).map(|o| o.id.clone()).collect();
    if ids.is_empty() {
        return Ok(());
    }
    let mut pictures =
        crate::commands::objects::thumbnails_for_objects(conn, vault, &ids).map_err(|e| e.to_string())?;
    let placeholders = vec!["?"; ids.len()].join(",");
    let mut stmt = conn
        .prepare(&format!(
            "SELECT object_id, comment, page_description FROM object_ext_bookmark \
             WHERE object_id IN ({placeholders})"
        ))
        .map_err(|e| e.to_string())?;
    let mut texts = stmt
        .query_map(params_from_iter(ids.iter()), |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?))))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<HashMap<String, (Option<String>, Option<String>)>>>()
        .map_err(|e| e.to_string())?;
    for o in rows.iter_mut().filter(|o| is_link(o)) {
        let (comment, page_description) = texts.remove(&o.id).unwrap_or_default();
        o.ext_bookmark = Some(BookmarkExt { comment, page_description, picture_path: pictures.remove(&o.id) });
    }
    Ok(())
}

/// v0.40.4: one Object as the Timeline counts it.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEntry {
    pub created_at: i64,
    pub r#type: String,
}

/// v0.40.4: when every Object under the filter was made and its type, newest first, and nothing
/// else about it. The Timeline counts its days and months from this, so the counts cover the
/// whole filter and not only the rows loaded so far. The grouping is done in the UI for the
/// reason given on `list_timeline_core`: SQLite's date functions are UTC.
pub(crate) fn timeline_entries_core(conn: &Connection, filter: &FilterSpec) -> Result<Vec<TimelineEntry>, String> {
    let (filter_sql, params) = filter.where_clause();
    let mut stmt = conn
        .prepare(&format!("SELECT o.created_at, o.type FROM objects o WHERE {filter_sql} ORDER BY o.created_at DESC"))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params_from_iter(params.iter()), |r| Ok(TimelineEntry { created_at: r.get(0)?, r#type: r.get(1)? }))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn timeline_entries(state: State<AppState>, filter: FilterSpec) -> Result<Vec<TimelineEntry>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    timeline_entries_core(conn, &filter)
}

// --- Search History (CONTEXT.md) ---

/// Logs a query on explicit submit (Enter → board), not per keystroke.
///
/// v0.31.1: a query already in the history moves to the top instead of adding a second
/// row (compared case-insensitively). Only a back-to-back repeat used to be skipped, so
/// a Vault's Recent searches read "hackerhut" six times out of twenty rows.
pub(crate) fn add_search_history_core(conn: &Connection, query: &str) -> Result<(), String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(());
    }

    conn.execute("DELETE FROM search_history WHERE lower(query) = lower(?1)", [trimmed])
        .map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO search_history (id, query, created_at) VALUES (?1, ?2, ?3)",
        params![Uuid::now_v7().to_string(), trimmed, crate::commands::objects::now_ms()],
    )
    .map_err(|e| e.to_string())?;
    // Cap (CONTEXT.md "capped small") — trim anything beyond HISTORY_LIMIT.
    conn.execute(
        "DELETE FROM search_history WHERE id NOT IN ( \
            SELECT id FROM search_history ORDER BY created_at DESC, id DESC LIMIT ?1)",
        params![HISTORY_LIMIT],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn add_search_history(state: State<AppState>, query: String) -> Result<(), String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    add_search_history_core(conn, &query)
}

#[tauri::command]
pub fn list_search_history(state: State<AppState>) -> Result<Vec<String>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    list_search_history_core(conn)
}

/// Newest first (ids are time-ordered, so they settle a shared millisecond), one row per query (v0.31.1): history written before the move-to-top
/// rule can still hold repeats, and those collapse to their newest use here.
pub(crate) fn list_search_history_core(conn: &Connection) -> Result<Vec<String>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT query FROM search_history h WHERE created_at = \
               (SELECT MAX(created_at) FROM search_history d WHERE lower(d.query) = lower(h.query)) \
             GROUP BY lower(query) ORDER BY created_at DESC, id DESC LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![HISTORY_LIMIT], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{embedding_vec, make_note, make_object, seed_embedding, TestVault};

    #[test]
    fn v0_9_sanitize_neutralizes_fts_syntax() {
        // Injection guard (§7 risk item): special chars land inside a quoted
        // literal, not raw FTS syntax.
        // (v0.31.7 added the prefix `*` after the closing quote of longer words.)
        assert_eq!(sanitize_fts_query("ferrari"), "\"ferrari\"*");
        assert_eq!(sanitize_fts_query("ferrari f1"), "\"ferrari\"* \"f1\"");
        assert_eq!(sanitize_fts_query("NEAR(a b)"), "\"NEAR(a\" \"b)\"");
        assert_eq!(sanitize_fts_query("say \"hi\""), "\"say\"* \"\"\"hi\"\"\"");
        assert_eq!(sanitize_fts_query(""), "");
    }

    /// v0.31.7: a word of three or more letters matches as a prefix, as on the phone;
    /// the wildcard follows the tokenizer, so punctuation inside a token can't turn it
    /// into a one-letter prefix that matches half the Vault.
    #[test]
    fn v0_31_7_keyword_words_match_as_prefixes() {
        assert_eq!(sanitize_fts_query("meet"), "\"meet\"*");
        assert_eq!(sanitize_fts_query("notes,"), "\"notes,\"*", "trailing punctuation doesn't move it");
        assert_eq!(sanitize_fts_query("ai"), "\"ai\"", "too short for a prefix");
        assert_eq!(sanitize_fts_query("c++"), "\"c++\"", "would be c*");
        assert_eq!(sanitize_fts_query("ferrari's"), "\"ferrari's\"", "would be s*");

        let v = TestVault::new();
        let meeting = make_note(&v.conn, "Standup", "the weekly meeting moved to Thursday");
        let other = make_note(&v.conn, "Groceries", "milk and eggs");
        for id in [&meeting, &other] {
            crate::jobs::enqueue_embed(&v.conn, id).unwrap(); // writes content_text for FTS
        }
        let hits = keyword_search(&v.conn, &sanitize_fts_query("meet"), 10).unwrap();
        assert_eq!(hits, vec![meeting], "`meet` finds `meeting`");
    }

    /// v0.31.7: a sentence no longer pulls in every tag one of its words begins; a tag
    /// matches when all of its own words are in the query. One word stays type-ahead.
    #[test]
    fn v0_31_7_a_sentence_matches_whole_tags_only() {
        let v = TestVault::new();
        let mut tagged = HashMap::new();
        for (tid, name) in [("t1", "app ideas"), ("t2", "android-integration"), ("t3", "mobile"), ("t4", "mobile-app")] {
            let id = make_object(&v.conn, "note", name);
            v.conn.execute("INSERT INTO tags (id, name) VALUES (?1, ?2)", params![tid, name]).unwrap();
            v.conn.execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, ?2)", params![id, tid]).unwrap();
            tagged.insert(name, id);
        }

        let hits = tag_search(&v.conn, &query_tokens("mobile app tags and folders"), 10).unwrap();
        assert_eq!(hits, vec![tagged["mobile"].clone(), tagged["mobile-app"].clone()], "shortest covered tag first");

        let hits = tag_search(&v.conn, &query_tokens("ideas for the app"), 10).unwrap();
        assert_eq!(hits, vec![tagged["app ideas"].clone()], "all of a tag's words, in any order");

        let one = tag_search(&v.conn, &query_tokens("app"), 10).unwrap();
        assert!(one.contains(&tagged["app ideas"]), "one word is still a prefix search");
        assert!(tag_search(&v.conn, &query_tokens("and the of"), 10).unwrap().is_empty(), "stopwords alone match nothing");
    }

    #[test]
    fn v0_9_rrf_favors_hits_in_both_systems() {
        // D3/§8 item 4: an id strong in both systems should outrank one strong
        // in only a single system, even if it ranks #1 there.
        let keyword = vec!["a".to_string(), "b".to_string(), "c".to_string()];
        let vector = vec!["b".to_string(), "d".to_string()];
        let fused = rrf_fuse(&[&keyword, &vector]);
        assert_eq!(fused[0], "b", "b appears in both lists, should rank first");
    }

    #[test]
    fn v0_9_rrf_preserves_single_system_hits() {
        let keyword = vec!["a".to_string()];
        let fused = rrf_fuse(&[&keyword, &[]]);
        assert_eq!(fused, vec!["a".to_string()]);
    }

    #[test]
    fn v0_22_rrf_fuses_three_systems_and_is_deterministic() {
        // The tag list is a third system, and an id carried by all three must beat
        // one that only tops a single list.
        let keyword = vec!["a".to_string(), "c".to_string()];
        let vector = vec!["b".to_string(), "c".to_string()];
        let tags = vec!["c".to_string()];
        let fused = rrf_fuse(&[&keyword, &vector, &tags]);
        assert_eq!(fused[0], "c", "c is in all three lists");

        // Ties break on id, not on HashMap iteration order — run it enough times
        // that an unstable order would show up.
        for _ in 0..50 {
            assert_eq!(rrf_fuse(&[&keyword, &vector, &tags]), fused);
        }
    }

    #[test]
    fn v0_22_escape_like_neutralizes_wildcards() {
        // Without this a search for "100%" matches every tag in the Vault.
        assert_eq!(escape_like("100%"), "100\\%");
        assert_eq!(escape_like("a_b"), "a\\_b");
        assert_eq!(escape_like("c:\\x"), "c:\\\\x");
        assert_eq!(escape_like("plain"), "plain");
    }

    #[test]
    fn v0_22_tag_search_finds_an_object_by_a_tag_its_text_never_mentions() {
        // The whole point: `fts_objects` indexes title/ai_title/ai_summary/
        // content_text, so before v0.22 a tag name was reachable only when the
        // Object happened to spell it out in its own text.
        let v = TestVault::new();
        let tagged = make_note(&v.conn, "Quarterly plan", "no mention of the tag here");
        let untagged = make_note(&v.conn, "Something else", "also silent");
        v.conn
            .execute("INSERT INTO tags (id, name) VALUES ('t1', 'hackerhut')", [])
            .unwrap();
        v.conn
            .execute(
                "INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't1')",
                [&tagged],
            )
            .unwrap();

        // FTS alone cannot see it.
        let keyword = keyword_search(&v.conn, &sanitize_fts_query("hackerhut"), 10).unwrap();
        assert!(
            keyword.is_empty(),
            "the FTS index has no tags column — this is the gap tag_search fills"
        );

        let tags = tag_search(&v.conn, &query_tokens("hackerhut"), 10).unwrap();
        assert_eq!(tags, vec![tagged.clone()]);
        assert!(!tags.contains(&untagged), "an untagged Object must not appear");
    }

    #[test]
    fn v0_22_tag_search_matches_a_prefix_and_ranks_the_closest_tag_first() {
        // `hacker` should find `hackerhut` and its hyphenated relatives, shortest
        // (closest to what was typed) first.
        let v = TestVault::new();
        let short = make_object(&v.conn, "note", "short tag");
        let long = make_object(&v.conn, "note", "long tag");
        v.conn
            .execute("INSERT INTO tags (id, name) VALUES ('t1', 'hackerhut')", [])
            .unwrap();
        v.conn
            .execute("INSERT INTO tags (id, name) VALUES ('t2', 'hackerhut-event')", [])
            .unwrap();
        v.conn
            .execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't1')", [&short])
            .unwrap();
        v.conn
            .execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't2')", [&long])
            .unwrap();

        let ids = tag_search(&v.conn, &query_tokens("hacker"), 10).unwrap();
        assert_eq!(ids, vec![short, long], "shorter tag name is the closer match");
    }

    #[test]
    fn v0_22_tag_search_skips_deleted_objects_and_empty_queries() {
        let v = TestVault::new();
        let gone = make_object(&v.conn, "note", "trashed");
        v.conn
            .execute("INSERT INTO tags (id, name) VALUES ('t1', 'hackerhut')", [])
            .unwrap();
        v.conn
            .execute("INSERT INTO object_tags (object_id, tag_id) VALUES (?1, 't1')", [&gone])
            .unwrap();
        v.conn
            .execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&gone])
            .unwrap();

        assert!(tag_search(&v.conn, &query_tokens("hackerhut"), 10).unwrap().is_empty());
        assert!(tag_search(&v.conn, &query_tokens("   "), 10).unwrap().is_empty());
    }

    /// Build a normalized query vector in the same JSON form `run_search` sends.
    fn query_json(entries: &[(usize, f32)]) -> String {
        let mut v = embedding_vec(entries);
        normalize(&mut v);
        serde_json::to_string(&v).unwrap()
    }

    #[test]
    fn v0_24_3_vector_search_returns_the_whole_corpus_unfiltered() {
        // Pins the retrieval half's contract: it ranks, it does not exclude. This is
        // the behaviour that WAS the bug when it was also the last word — every
        // embedded Object came back for every query, because nothing downstream
        // dropped anything. Retrieval staying unfiltered is now correct only because
        // `apply_distance_ceiling` exists; if this ever becomes the whole pipeline
        // again, the bug is back.
        let v = TestVault::new();
        let near = make_note(&v.conn, "Near", "near");
        let far = make_note(&v.conn, "Far", "far");
        seed_embedding(&v.conn, &near, &embedding_vec(&[(0, 1.0)]));
        seed_embedding(&v.conn, &far, &embedding_vec(&[(1, 1.0)]));

        let scored = vector_search(&v.conn, &query_json(&[(0, 1.0)]), 100).unwrap();
        assert_eq!(scored.len(), 2, "retrieval ranks the corpus; it must not filter");
        assert_eq!(scored[0].0, near, "nearest first");
        assert!(scored[0].1 < scored[1].1, "ascending distance");
    }

    #[test]
    fn v0_24_3_distance_ceiling_excludes_an_unrelated_object() {
        // The actual fix. An orthogonal vector sits at cosine distance 1.0; anything
        // at or under the ceiling survives and the rest is dropped.
        let v = TestVault::new();
        let near = make_note(&v.conn, "Near", "near");
        let orthogonal = make_note(&v.conn, "Orthogonal", "unrelated");
        seed_embedding(&v.conn, &near, &embedding_vec(&[(0, 1.0), (1, 0.2)]));
        seed_embedding(&v.conn, &orthogonal, &embedding_vec(&[(5, 1.0)]));

        let scored = vector_search(&v.conn, &query_json(&[(0, 1.0)]), 100).unwrap();
        let kept = apply_distance_ceiling(&scored, VECTOR_MAX_DISTANCE);
        assert_eq!(
            kept,
            vec![near],
            "an orthogonal Object is distance 1.0 and must not be a search result"
        );
    }

    #[test]
    fn v0_24_3_distance_ceiling_keeps_rank_order_and_can_keep_nothing() {
        // Order is preserved (the fuse consumes rank), and a ceiling tight enough to
        // reject everything returns empty rather than falling back to "everything" —
        // the failure direction has to be *fewer* results, never all of them.
        let scored = vec![
            ("a".to_string(), 0.10),
            ("b".to_string(), 0.30),
            ("c".to_string(), 0.90),
        ];
        assert_eq!(apply_distance_ceiling(&scored, 0.60), vec!["a".to_string(), "b".to_string()]);
        assert_eq!(apply_distance_ceiling(&scored, 1.00), vec!["a".to_string(), "b".to_string(), "c".to_string()]);
        assert!(apply_distance_ceiling(&scored, 0.05).is_empty());
    }

    #[test]
    fn v0_24_3_vector_search_skips_deleted_objects() {
        let v = TestVault::new();
        let gone = make_note(&v.conn, "Trashed", "trashed");
        seed_embedding(&v.conn, &gone, &embedding_vec(&[(0, 1.0)]));
        v.conn
            .execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&gone])
            .unwrap();

        let scored = vector_search(&v.conn, &query_json(&[(0, 1.0)]), 100).unwrap();
        assert!(scored.is_empty(), "a trashed Object must not be a candidate");
    }

    #[test]
    fn v0_24_3_a_literal_match_survives_a_ceiling_that_rejects_every_vector() {
        // The safety net that makes a mis-tuned threshold a recall problem and not an
        // outage: the keyword half is not gated by the ceiling, so an exact match is
        // still returned even when the vector half contributes nothing at all.
        let v = TestVault::new();
        let id = make_note(&v.conn, "Ferrari strategy", "early pit stop notes");
        seed_embedding(&v.conn, &id, &embedding_vec(&[(0, 1.0)]));

        let scored = vector_search(&v.conn, &query_json(&[(7, 1.0)]), 100).unwrap();
        let kept = apply_distance_ceiling(&scored, 0.0);
        assert!(kept.is_empty(), "precondition: the vector half rejects everything");

        let keyword = keyword_search(&v.conn, &sanitize_fts_query("ferrari"), 100).unwrap();
        let fused = rrf_fuse(&[&keyword, &kept]);
        assert_eq!(fused, vec![id], "the keyword half still answers");
    }

    #[test]
    fn v0_31_1_a_query_no_nearer_than_the_empty_query_has_no_signal() {
        // "qwxzvbnm" on the 2026-09-28 Vault: its nearest Object (a title-only
        // bookmark) was 0.410 away, but only 0.042 nearer than to the empty query.
        let scored = vec![("goal-setting".to_string(), 0.410_f32), ("bbc".to_string(), 0.474)];
        let null: HashMap<String, f32> =
            [("goal-setting".to_string(), 0.452_f32), ("bbc".to_string(), 0.49)].into();
        assert!(!query_has_signal(&scored, &null, NULL_QUERY_MARGIN));

        // "mobile app tags and folders": 0.288, and 0.297 nearer than the empty query.
        let scored = vec![("tags-screen".to_string(), 0.288_f32)];
        let null: HashMap<String, f32> = [("tags-screen".to_string(), 0.585_f32)].into();
        assert!(query_has_signal(&scored, &null, NULL_QUERY_MARGIN));

        // "Funding to study abroad": a loose paraphrase of the DAAD note, 0.490 away and
        // 0.079 nearer than the empty query. The first margin (0.08) lost it.
        let scored = vec![("daad".to_string(), 0.490_f32)];
        let null: HashMap<String, f32> = [("daad".to_string(), 0.569_f32)].into();
        assert!(query_has_signal(&scored, &null, NULL_QUERY_MARGIN));

        // An Object missing from the null map can't vouch for the query.
        assert!(!query_has_signal(&scored, &HashMap::new(), NULL_QUERY_MARGIN));
    }

    #[test]
    fn v0_31_1_null_query_distances_cover_every_live_embedded_object() {
        let v = TestVault::new();
        let a = make_note(&v.conn, "A", "a");
        let b = make_note(&v.conn, "B", "b");
        let gone = make_note(&v.conn, "Gone", "gone");
        seed_embedding(&v.conn, &a, &embedding_vec(&[(0, 1.0)]));
        seed_embedding(&v.conn, &b, &embedding_vec(&[(1, 1.0)]));
        seed_embedding(&v.conn, &gone, &embedding_vec(&[(0, 1.0)]));
        v.conn
            .execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&gone])
            .unwrap();

        let d = null_query_distances(&v.conn, &query_json(&[(0, 1.0)])).unwrap();
        assert_eq!(d.len(), 2, "trashed Objects are not candidates");
        assert!(d[&a] < 0.01, "same direction is distance 0, got {}", d[&a]);
        assert!((d[&b] - 1.0).abs() < 0.01, "orthogonal is distance 1, got {}", d[&b]);
    }

    // --- v0.25: the three decisions `GET /search` makes (ADR-0037) ---

    /// D6 is a refusal, not a warning, and it is stated one way round only. Getting
    /// this inverted would put a typed query on a cleartext wire on **every** default
    /// install, silently — `allow_lan_fallback` defaults to true, so the wrong sense
    /// here is the sense that never fails visibly.
    #[test]
    fn v0_25_remote_search_is_refused_while_the_lan_fallback_is_on() {
        assert!(!remote_search_allowed(true), "cleartext LAN on ⇒ refuse");
        assert!(remote_search_allowed(false), "Tailscale-only ⇒ allow");
    }

    /// D3: `mode` reports what ran, never what was asked for. A desktop with no
    /// embedding slot answers `keyword` — `run_search` degrades rather than erroring,
    /// and the phone must not claim a semantic search happened because it requested one.
    #[test]
    fn v0_25_mode_reports_what_ran_not_what_was_asked_for() {
        assert_eq!(remote_search_mode(true), "hybrid");
        assert_eq!(remote_search_mode(false), "keyword");
    }

    /// The same clamp `list_objects` applies. A `limit=0` would make the route return
    /// nothing while looking like it worked, and an absent one must not mean unbounded.
    #[test]
    fn v0_25_remote_limit_is_clamped_like_list_objects() {
        assert_eq!(clamp_remote_limit(None), REMOTE_SEARCH_LIMIT_DEFAULT);
        assert_eq!(clamp_remote_limit(Some(0)), 1, "a zero limit is not a valid request");
        assert_eq!(clamp_remote_limit(Some(-5)), 1);
        assert_eq!(clamp_remote_limit(Some(10_000)), 500);
        assert_eq!(clamp_remote_limit(Some(25)), 25);
    }

    #[test]
    fn v0_9_filter_spec_where_clause_composes() {
        let v = TestVault::new();
        let matching = make_object(&v.conn, "note", "match");
        let wrong_type = make_object(&v.conn, "task", "wrong type");
        let wrong_date = make_object(&v.conn, "note", "wrong date");
        v.conn.execute("UPDATE objects SET created_at = 150 WHERE id = ?1", [&matching]).unwrap();
        v.conn.execute("UPDATE objects SET created_at = 150 WHERE id = ?1", [&wrong_type]).unwrap();
        v.conn.execute("UPDATE objects SET created_at = 50 WHERE id = ?1", [&wrong_date]).unwrap();

        let filter = FilterSpec {
            types: vec!["note".to_string()],
            date_from: Some(100),
            date_to: Some(200),
            ..Default::default()
        };
        let (where_sql, filter_params) = filter.where_clause();
        let sql = format!("SELECT id FROM objects o WHERE {where_sql}");
        let mut stmt = v.conn.prepare(&sql).unwrap();
        let ids: Vec<String> = stmt
            .query_map(params_from_iter(filter_params.iter()), |r| r.get::<_, String>(0))
            .unwrap()
            .map(|r| r.unwrap())
            .collect();
        assert_eq!(ids, vec![matching]);
    }

    #[test]
    fn v0_9_keyword_search_hits_title_and_body() {
        let v = TestVault::new();
        let id = make_note(&v.conn, "Ferrari strategy", "early pit stop notes");
        let sanitized = sanitize_fts_query("ferrari");
        let ids = keyword_search(&v.conn, &sanitized, 10).unwrap();
        assert_eq!(ids, vec![id]);
    }

    /// v0.31.31: the terms are what `sanitize_fts_query` asks FTS5 for — punctuation
    /// splits a token into runs, only the last run of 3+ characters is a prefix, and a
    /// repeated word is listed once.
    #[test]
    fn v0_31_31_match_terms_follow_the_fts_query() {
        let t = |text: &str, prefix: bool| MatchTerm { text: text.to_string(), prefix };
        assert_eq!(match_terms("Meet fern"), vec![t("meet", true), t("fern", true)]);
        assert_eq!(match_terms("ferrari's go"), vec![t("ferrari", false), t("s", false), t("go", false)]);
        assert_eq!(match_terms("c++ notes, notes"), vec![t("c", false), t("notes", true)]);
        assert!(match_terms("  -- ").is_empty());
    }

    /// v0.31.31: only results the keyword half returned carry terms; a result found by
    /// meaning or a tag alone has no entry (and so no marks).
    #[test]
    fn v0_31_31_only_keyword_hits_carry_match_terms() {
        let v = TestVault::new();
        let hit = make_note(&v.conn, "Fern", "water the fern on Tuesday");
        let other = make_note(&v.conn, "Unrelated", "nothing to see");
        let keyword_ids = keyword_search(&v.conn, &sanitize_fts_query("water"), 10).unwrap();
        assert_eq!(keyword_ids, vec![hit.clone()]);
        let results =
            materialize_in_order(&v.conn, &[other.clone(), hit.clone()], &FilterSpec::default(), 10).unwrap();
        let m = keyword_matches_for(&results, &keyword_ids, "water");
        assert_eq!(m.len(), 1);
        assert_eq!(m[&hit], vec![MatchTerm { text: "water".into(), prefix: true }]);
        assert!(!m.contains_key(&other));
        let json = serde_json::to_value(&m[&hit][0]).unwrap();
        assert_eq!(json["prefix"], true, "camelCase over IPC");
    }

    #[test]
    fn v0_9_materialize_in_order_preserves_fused_ranking() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let ranked = vec![b.clone(), a.clone()];
        let results = materialize_in_order(&v.conn, &ranked, &FilterSpec::default(), 10).unwrap();
        let ids: Vec<&str> = results.iter().map(|o| o.id.as_str()).collect();
        assert_eq!(ids, vec![b.as_str(), a.as_str()], "output order should follow the fused rank order, not row order");
    }

    #[test]
    fn v0_9_timeline_cursor_pagination_desc() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let c = make_object(&v.conn, "note", "C");
        v.conn.execute("UPDATE objects SET created_at = 100 WHERE id = ?1", [&a]).unwrap();
        v.conn.execute("UPDATE objects SET created_at = 200 WHERE id = ?1", [&b]).unwrap();
        v.conn.execute("UPDATE objects SET created_at = 300 WHERE id = ?1", [&c]).unwrap();

        let page1 = list_timeline_core(&v.conn, &FilterSpec::default(), None, 2).unwrap();
        assert_eq!(page1.iter().map(|o| o.id.clone()).collect::<Vec<_>>(), vec![c.clone(), b.clone()]);

        let page2 = list_timeline_core(&v.conn, &FilterSpec::default(), Some(200), 2).unwrap();
        assert_eq!(page2.iter().map(|o| o.id.clone()).collect::<Vec<_>>(), vec![a.clone()]);
    }

    /// v0.40.4: the Timeline's counts come from here, so this must hold exactly the Objects
    /// `list_timeline` would list under the same filter, however many rows one page shows.
    #[test]
    fn v0_40_4_timeline_entries_cover_the_filter_and_not_the_page() {
        let v = TestVault::new();
        let at = |id: &str, ts: i64| {
            v.conn.execute("UPDATE objects SET created_at = ?2 WHERE id = ?1", params![id, ts]).unwrap();
        };
        for (i, kind) in ["note", "pdf", "note", "note"].iter().enumerate() {
            at(&make_object(&v.conn, kind, "Sample"), 100 * (i as i64 + 1));
        }
        let trashed = make_object(&v.conn, "note", "Trashed");
        at(&trashed, 999);
        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [&trashed]).unwrap();

        let entries = |filter: &FilterSpec| -> Vec<(i64, String)> {
            timeline_entries_core(&v.conn, filter).unwrap().into_iter().map(|e| (e.created_at, e.r#type)).collect()
        };
        let note = |ts: i64| (ts, "note".to_string());
        assert_eq!(
            entries(&FilterSpec::default()),
            vec![note(400), note(300), (200, "pdf".to_string()), note(100)]
        );

        let notes = FilterSpec { types: vec!["note".into()], date_to: Some(300), ..Default::default() };
        assert_eq!(entries(&notes), vec![note(300), note(100)]);
        assert_eq!(list_timeline_core(&v.conn, &notes, None, 1).unwrap().len(), 1, "a page is shorter");
        let json = serde_json::to_value(TimelineEntry { created_at: 1, r#type: "note".into() }).unwrap();
        assert_eq!(json, serde_json::json!({ "createdAt": 1, "type": "note" }));
    }

    /// v0.40.4: a link's row carries its comment, the page's description and its picture; no
    /// other type gets any, and a link's picture is never put in `thumbnail_path`.
    #[test]
    fn v0_40_4_timeline_links_carry_their_description_and_picture() {
        let v = TestVault::new();
        let link = make_object(&v.conn, "bookmark", "Paint guide");
        let bare = make_object(&v.conn, "bookmark", "Bare link");
        let note = make_object(&v.conn, "note", "Packing list");
        v.conn
            .execute(
                "INSERT INTO object_ext_bookmark (object_id, comment, page_description) \
                 VALUES (?1, 'For the hall', 'How to choose paint.')",
                [&link],
            )
            .unwrap();
        for (id, object) in [("att-link", &link), ("att-note", &note)] {
            v.conn
                .execute(
                    "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
                     VALUES (?1, ?2, 'attachments/preview.png', 'image/png', 1)",
                    params![id, object],
                )
                .unwrap();
        }

        let mut rows = list_timeline_core(&v.conn, &FilterSpec::default(), None, 10).unwrap();
        attach_link_previews(&v.conn, std::path::Path::new("vault"), &mut rows).unwrap();
        let row = |id: &str| rows.iter().find(|o| o.id == id).unwrap();

        let ext = row(&link).ext_bookmark.as_ref().unwrap();
        assert_eq!(ext.comment.as_deref(), Some("For the hall"));
        assert_eq!(ext.page_description.as_deref(), Some("How to choose paint."));
        assert!(ext.picture_path.as_deref().unwrap().ends_with("preview.png"));
        assert!(row(&link).thumbnail_path.is_none());

        let ext = row(&bare).ext_bookmark.as_ref().unwrap();
        assert!(ext.comment.is_none() && ext.page_description.is_none() && ext.picture_path.is_none());
        assert!(row(&note).ext_bookmark.is_none());
        let json = serde_json::to_value(row(&link)).unwrap();
        assert_eq!(json["extBookmark"]["pageDescription"], "How to choose paint.", "camelCase over IPC");
        assert!(json["extBookmark"]["picturePath"].is_string());
    }

    #[test]
    fn v0_9_search_history_dedupes_and_caps() {
        let v = TestVault::new();
        add_search_history_core(&v.conn, "ferrari").unwrap();
        add_search_history_core(&v.conn, "ferrari").unwrap(); // back-to-back dup skipped
        let count: i64 = v.conn.query_row("SELECT COUNT(*) FROM search_history", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);

        for i in 0..(HISTORY_LIMIT + 5) {
            add_search_history_core(&v.conn, &format!("query-{i}")).unwrap();
        }
        let count: i64 = v.conn.query_row("SELECT COUNT(*) FROM search_history", [], |r| r.get(0)).unwrap();
        assert_eq!(count, HISTORY_LIMIT, "search history should be capped at HISTORY_LIMIT");
    }

    /// v0.31.1: a repeated query moves to the top instead of adding a row, whatever sat
    /// in between and whatever the case.
    #[test]
    fn v0_31_1_a_repeated_search_moves_to_the_top() {
        let v = TestVault::new();
        for q in ["hackerhut", "application", "HackerHut", "app"] {
            add_search_history_core(&v.conn, q).unwrap();
        }
        let rows: i64 = v.conn.query_row("SELECT COUNT(*) FROM search_history", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 3, "the repeat replaced its older row rather than adding one");
        assert_eq!(list_search_history_core(&v.conn).unwrap(), vec!["app", "HackerHut", "application"]);
    }

    /// macOS port: a fast machine saves two searches in one millisecond; the later one still
    /// comes first. The words are in neither alphabetical order, which SQLite may return by itself.
    #[test]
    fn macos_searches_in_the_same_millisecond_keep_their_order() {
        let v = TestVault::new();
        for (id, q) in [("1", "cherry"), ("2", "apple"), ("3", "banana")] {
            v.conn
                .execute("INSERT INTO search_history (id, query, created_at) VALUES (?1, ?2, 1000)", params![id, q])
                .unwrap();
        }
        assert_eq!(list_search_history_core(&v.conn).unwrap(), vec!["banana", "apple", "cherry"]);
    }

    /// v0.31.1: history written before that rule can still hold repeats; the list shows
    /// each query once, at its newest use.
    #[test]
    fn v0_31_1_the_history_list_collapses_old_repeats() {
        let v = TestVault::new();
        for (i, q) in ["hackerhut", "tauri", "hackerhut", "hackerhut", "tauri"].iter().enumerate() {
            v.conn
                .execute(
                    "INSERT INTO search_history (id, query, created_at) VALUES (?1, ?2, ?3)",
                    params![format!("h{i}"), q, 1000 + i as i64],
                )
                .unwrap();
        }
        assert_eq!(list_search_history_core(&v.conn).unwrap(), vec!["tauri", "hackerhut"]);
    }
}
