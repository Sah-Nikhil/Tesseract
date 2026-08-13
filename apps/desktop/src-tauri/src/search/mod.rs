//! Search & Timeline (v0.9). Hybrid ranking (D3: BM25 + vector, RRF-fused, no
//! generative synthesis — ADR-0008) plus the shared FilterSpec engine (D4). See
//! `docs/plans/v0.9-search-timeline.md` for the grilled D7/D8/D10/D11 revisions:
//! the results board is client-only (no DB writes), and "saving" a search files
//! its results into a real Collection via the existing v0.8 commands — nothing
//! here needs to know about that; it's plain frontend orchestration.

pub mod filter;

use crate::commands::objects::{row_to_object, COLS};
use crate::models::TesseractObject;
use crate::vault::AppState;
use filter::FilterSpec;
use rusqlite::types::Value;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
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

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub results: Vec<TesseractObject>,
    /// False when the embedding slot isn't installed — keyword-only mode (D3's
    /// graceful-degradation house style). Frontend can hint this to the user.
    pub vector_used: bool,
}

/// FTS5 query syntax injection guard (§7 risk item): wrap every whitespace-split
/// token as its own quoted string literal (doubling embedded quotes). Adjacent
/// quoted literals default to implicit AND in FTS5 (D3/D6's "F1" + "Ferrari"
/// behavior), and wrapping neutralizes special characters (`-`, `:`, `NEAR`, `*`)
/// a raw token could otherwise be interpreted as.
fn sanitize_fts_query(q: &str) -> String {
    q.split_whitespace()
        .map(|tok| format!("\"{}\"", tok.replace('"', "\"\"")))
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
/// A token matches a tag name as a **prefix** (`hacker` finds `hackerhut`), which the
/// FTS half deliberately does not do for body text — a tag vocabulary is small,
/// hand-made and hyphenated, so a prefix there is a hit rather than noise. Shorter
/// tag names rank first: they are the closest thing to what was typed.
fn tag_search(conn: &Connection, tokens: &[String], limit: i64) -> Result<Vec<String>, String> {
    if tokens.is_empty() {
        return Ok(Vec::new());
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
        return Ok(SearchResults { results: rows, vector_used: false });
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
    if crate::jobs::ensure_embedder(&app).await {
        let embedded = {
            let g = state.embedder.lock().await;
            match g.as_ref() {
                Some(emb) => emb.embed_query(trimmed).await,
                None => Err("embedder gone".to_string()),
            }
        };
        if let Ok(mut qvec) = embedded {
            normalize(&mut qvec);
            let json = serde_json::to_string(&qvec).map_err(|e| e.to_string())?;
            let guard = state.db.lock().unwrap();
            let conn = guard.as_ref().ok_or("vault not initialized")?;
            let mut stmt = conn
                .prepare(
                    "SELECT o.id FROM object_embeddings_text e JOIN objects o ON o.id = e.object_id \
                     WHERE o.deleted_at IS NULL ORDER BY vec_distance_cosine(e.embedding, ?1) LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![json, POOL_SIZE], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            vector_ids = rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?;
            vector_used = true;
        }
    }

    let fused = rrf_fuse(&[&keyword_ids, &vector_ids, &tag_ids]);
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let results = materialize_in_order(conn, &fused, &filter, limit)?;
    Ok(SearchResults { results, vector_used })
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
    Ok(rows)
}

// --- Search History (CONTEXT.md) ---

/// Logs a query on explicit submit (Enter → board), not per keystroke. Skips a
/// back-to-back duplicate of the most recent entry rather than re-inserting it.
pub(crate) fn add_search_history_core(conn: &Connection, query: &str) -> Result<(), String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(());
    }

    let last: Option<String> = conn
        .query_row("SELECT query FROM search_history ORDER BY created_at DESC LIMIT 1", [], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    if last.as_deref() == Some(trimmed) {
        return Ok(());
    }

    conn.execute(
        "INSERT INTO search_history (id, query, created_at) VALUES (?1, ?2, ?3)",
        params![Uuid::now_v7().to_string(), trimmed, crate::commands::objects::now_ms()],
    )
    .map_err(|e| e.to_string())?;
    // Cap (CONTEXT.md "capped small") — trim anything beyond HISTORY_LIMIT.
    conn.execute(
        "DELETE FROM search_history WHERE id NOT IN ( \
            SELECT id FROM search_history ORDER BY created_at DESC LIMIT ?1)",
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
    let mut stmt = conn
        .prepare("SELECT query FROM search_history ORDER BY created_at DESC LIMIT ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![HISTORY_LIMIT], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_note, make_object, TestVault};

    #[test]
    fn v0_9_sanitize_neutralizes_fts_syntax() {
        // Injection guard (§7 risk item): special chars land inside a quoted
        // literal, not raw FTS syntax.
        assert_eq!(sanitize_fts_query("ferrari"), "\"ferrari\"");
        assert_eq!(sanitize_fts_query("ferrari f1"), "\"ferrari\" \"f1\"");
        assert_eq!(sanitize_fts_query("NEAR(a b)"), "\"NEAR(a\" \"b)\"");
        assert_eq!(sanitize_fts_query("say \"hi\""), "\"say\" \"\"\"hi\"\"\"");
        assert_eq!(sanitize_fts_query(""), "");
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
}
