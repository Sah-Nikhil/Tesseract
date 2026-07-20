//! Detectors (v0.7 D4/D5/D6). One full-Vault pass per `insight_scan` job (D1) —
//! brute-force pairwise cosine, fine at personal-Vault scale (§7 risk note).
//!
//! D2's guarantee made mechanical: `InsightScanCtx` is the only thing detector code
//! touches, and it exposes nothing but `SELECT` helpers plus `insert_insight`. There
//! is no path from this module to `relationships`/`object_tags`/`tags`/`objects`
//! writes — grep for `.execute(` below and every hit is inside `InsightScanCtx`.

use super::config;
use rusqlite::{params, Connection, OptionalExtension};

pub struct InsightScanCtx<'a> {
    conn: &'a Connection,
}

impl<'a> InsightScanCtx<'a> {
    pub fn new(conn: &'a Connection) -> Self {
        Self { conn }
    }

    pub fn text_embeddings(&self) -> rusqlite::Result<Vec<(String, Vec<f32>)>> {
        self.embeddings("object_embeddings_text")
    }

    pub fn image_embeddings(&self) -> rusqlite::Result<Vec<(String, Vec<f32>)>> {
        self.embeddings("object_embeddings_image")
    }

    fn embeddings(&self, table: &str) -> rusqlite::Result<Vec<(String, Vec<f32>)>> {
        let sql = format!(
            "SELECT o.id, vec_to_json(e.embedding) FROM objects o \
             JOIN {table} e ON e.object_id = o.id WHERE o.deleted_at IS NULL"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut out = Vec::new();
        for row in rows {
            let (id, json) = row?;
            let vec: Vec<f32> = serde_json::from_str(&json).unwrap_or_default();
            out.push((id, vec));
        }
        Ok(out)
    }

    /// (tag_id, name, embedding) — embedding is `None` for tags never grounded (v0.5 D7).
    pub fn tag_vocab(&self) -> rusqlite::Result<Vec<(String, String, Option<Vec<f32>>)>> {
        let mut stmt = self.conn.prepare(
            "SELECT t.id, t.name, (SELECT vec_to_json(te.embedding) FROM tag_embeddings te \
             WHERE te.tag_id = t.id) FROM tags t",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, name, json) = row?;
            let vec = json.and_then(|j| serde_json::from_str::<Vec<f32>>(&j).ok());
            out.push((id, name, vec));
        }
        Ok(out)
    }

    pub fn tag_usage_count(&self, tag_id: &str) -> rusqlite::Result<i64> {
        self.conn.query_row(
            "SELECT COUNT(*) FROM object_tags WHERE tag_id = ?1",
            [tag_id],
            |r| r.get(0),
        )
    }

    /// Any edge at all between the pair, either direction/type (D5: "already directly linked").
    pub fn has_relationship(&self, a: &str, b: &str) -> rusqlite::Result<bool> {
        self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM relationships WHERE \
             (from_object_id = ?1 AND to_object_id = ?2) OR (from_object_id = ?2 AND to_object_id = ?1))",
            params![a, b],
            |r| r.get(0),
        )
    }

    /// Specifically a `duplicateOf` edge (D4: "pairs already connected ... are skipped").
    pub fn has_duplicate_edge(&self, a: &str, b: &str) -> rusqlite::Result<bool> {
        self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM relationships WHERE type = 'duplicateOf' AND \
             ((from_object_id = ?1 AND to_object_id = ?2) OR (from_object_id = ?2 AND to_object_id = ?1)))",
            params![a, b],
            |r| r.get(0),
        )
    }

    pub fn shared_collection(&self, a: &str, b: &str) -> rusqlite::Result<bool> {
        self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM objects x, objects y WHERE x.id = ?1 AND y.id = ?2 \
             AND x.primary_collection_id IS NOT NULL AND x.primary_collection_id = y.primary_collection_id)",
            params![a, b],
            |r| r.get(0),
        )
    }

    pub fn shared_tag_names(&self, a: &str, b: &str) -> rusqlite::Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT t.name FROM object_tags x JOIN object_tags y ON x.tag_id = y.tag_id \
             JOIN tags t ON t.id = x.tag_id WHERE x.object_id = ?1 AND y.object_id = ?2",
        )?;
        let rows = stmt.query_map(params![a, b], |r| r.get::<_, String>(0))?;
        rows.collect()
    }

    /// Title of one Object `c` (≠ a, b) with an edge to both a and b, if any (D5 boost signal).
    pub fn common_third_object_title(&self, a: &str, b: &str) -> rusqlite::Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT COALESCE(o.title, o.ai_title) FROM objects o WHERE o.id IN ( \
                   SELECT pa.peer FROM \
                     (SELECT CASE WHEN from_object_id = ?1 THEN to_object_id ELSE from_object_id END AS peer \
                      FROM relationships WHERE from_object_id = ?1 OR to_object_id = ?1) pa \
                   JOIN \
                     (SELECT CASE WHEN from_object_id = ?2 THEN to_object_id ELSE from_object_id END AS peer \
                      FROM relationships WHERE from_object_id = ?2 OR to_object_id = ?2) pb \
                   ON pa.peer = pb.peer WHERE pa.peer NOT IN (?1, ?2) \
                 ) LIMIT 1",
                params![a, b],
                |r| r.get(0),
            )
            .optional()
            .map(|o| o.flatten())
    }

    /// The scan's only write (D2). Returns whether a new row was inserted (false ⇒
    /// `dedupe_key` collision, i.e. already pending/approved/dismissed — D3).
    pub fn insert_insight(
        &self,
        kind: &str,
        payload: &serde_json::Value,
        dedupe_key: &str,
    ) -> rusqlite::Result<bool> {
        let payload_text = serde_json::to_string(payload).unwrap_or_else(|_| "{}".to_string());
        let changed = self.conn.execute(
            "INSERT OR IGNORE INTO insights (id, kind, payload, dedupe_key, status, created_at) \
             VALUES (?1, ?2, ?3, ?4, 'pending', ?5)",
            params![
                uuid::Uuid::now_v7().to_string(),
                kind,
                payload_text,
                dedupe_key,
                crate::commands::objects::now_ms()
            ],
        )?;
        Ok(changed > 0)
    }
}

fn normalize(v: &mut [f32]) {
    let norm: f32 = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

fn sort_pair(a: &str, b: &str) -> (String, String) {
    if a <= b {
        (a.to_string(), b.to_string())
    } else {
        (b.to_string(), a.to_string())
    }
}

/// One full pass: D4 (both spaces) + D5 + D6. Returns count of newly-inserted insights.
pub fn run(conn: &Connection) -> Result<usize, String> {
    let ctx = InsightScanCtx::new(conn);
    let mut inserted = 0usize;
    inserted += detect_duplicates(&ctx, "text", config::DUPLICATE_THRESHOLD_TEXT).map_err(|e| e.to_string())?;
    // Inert until SigLIP2 lands (image space unpopulated) — KNOWN_ISSUES v0.7.
    inserted += detect_duplicates(&ctx, "image", config::DUPLICATE_THRESHOLD_IMAGE).map_err(|e| e.to_string())?;
    inserted += detect_relationships(&ctx).map_err(|e| e.to_string())?;
    inserted += detect_tag_duplicates(&ctx).map_err(|e| e.to_string())?;
    Ok(inserted)
}

/// D4.
fn detect_duplicates(ctx: &InsightScanCtx, space: &str, threshold: f32) -> rusqlite::Result<usize> {
    let mut vecs = if space == "text" { ctx.text_embeddings()? } else { ctx.image_embeddings()? };
    for (_, v) in vecs.iter_mut() {
        normalize(v);
    }
    let mut inserted = 0usize;
    for i in 0..vecs.len() {
        for j in (i + 1)..vecs.len() {
            let sim = dot(&vecs[i].1, &vecs[j].1);
            if sim < threshold {
                continue;
            }
            if ctx.has_duplicate_edge(&vecs[i].0, &vecs[j].0)? {
                continue;
            }
            let (a, b) = sort_pair(&vecs[i].0, &vecs[j].0);
            let key = format!("duplicate:{a}:{b}");
            let payload = serde_json::json!({ "objectIds": [a, b], "similarity": sim, "space": space });
            if ctx.insert_insight("duplicate", &payload, &key)? {
                inserted += 1;
            }
        }
    }
    Ok(inserted)
}

/// D5. Text space only; requires the similarity band AND ≥1 corroborating signal.
fn detect_relationships(ctx: &InsightScanCtx) -> rusqlite::Result<usize> {
    let mut vecs = ctx.text_embeddings()?;
    for (_, v) in vecs.iter_mut() {
        normalize(v);
    }
    let mut inserted = 0usize;
    for i in 0..vecs.len() {
        for j in (i + 1)..vecs.len() {
            let sim = dot(&vecs[i].1, &vecs[j].1);
            if !(config::RELATIONSHIP_BAND_LOW..config::RELATIONSHIP_BAND_HIGH).contains(&sim) {
                continue;
            }
            let (a, b) = (vecs[i].0.clone(), vecs[j].0.clone());
            if ctx.has_relationship(&a, &b)? {
                continue;
            }

            let mut evidence: Vec<String> = Vec::new();
            if ctx.shared_collection(&a, &b)? {
                evidence.push("same Collection".to_string());
            }
            let shared_tags = ctx.shared_tag_names(&a, &b)?;
            if shared_tags.len() >= config::RELATIONSHIP_MIN_SHARED_TAGS {
                evidence.push(format!("shares tags: {}", shared_tags.join(", ")));
            }
            if let Some(peer_title) = ctx.common_third_object_title(&a, &b)? {
                evidence.push(format!("both linked to \"{peer_title}\""));
            }
            if evidence.is_empty() {
                continue; // similarity alone is noise (D5 rationale)
            }

            let (sa, sb) = sort_pair(&a, &b);
            let key = format!("relationship_suggestion:{sa}:{sb}");
            let payload = serde_json::json!({
                "from": a, "to": b, "suggestedType": "relatedTo",
                "similarity": sim, "evidence": evidence,
            });
            if ctx.insert_insight("relationship_suggestion", &payload, &key)? {
                inserted += 1;
            }
        }
    }
    Ok(inserted)
}

/// D6. Either signal (embedding cosine or normalized Levenshtein on names) qualifies.
fn detect_tag_duplicates(ctx: &InsightScanCtx) -> rusqlite::Result<usize> {
    let mut tags = ctx.tag_vocab()?;
    for (_, _, v) in tags.iter_mut() {
        if let Some(vec) = v {
            normalize(vec);
        }
    }
    let mut inserted = 0usize;
    for i in 0..tags.len() {
        for j in (i + 1)..tags.len() {
            let (id_a, name_a, vec_a) = &tags[i];
            let (id_b, name_b, vec_b) = &tags[j];
            let cosine_hit = matches!((vec_a, vec_b), (Some(x), Some(y)) if dot(x, y) >= config::TAG_DUP_COSINE);
            let name_hit = strsim::normalized_levenshtein(name_a, name_b) >= config::TAG_DUP_LEVENSHTEIN;
            if !cosine_hit && !name_hit {
                continue;
            }

            let count_a = ctx.tag_usage_count(id_a)?;
            let count_b = ctx.tag_usage_count(id_b)?;
            // D6: survivor defaults to higher usage; tie-break by id for determinism.
            let default_survivor = if count_a > count_b || (count_a == count_b && id_a <= id_b) {
                id_a.clone()
            } else {
                id_b.clone()
            };

            let (sa, sb) = sort_pair(id_a, id_b);
            let key = format!("tag_duplicate:{sa}:{sb}");
            let mut counts = serde_json::Map::new();
            counts.insert(id_a.clone(), serde_json::json!(count_a));
            counts.insert(id_b.clone(), serde_json::json!(count_b));
            let payload = serde_json::json!({
                "tagIds": [id_a, id_b],
                "counts": counts,
                "defaultSurvivorId": default_survivor,
            });
            if ctx.insert_insight("tag_duplicate", &payload, &key)? {
                inserted += 1;
            }
        }
    }
    Ok(inserted)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{embedding_vec, make_object, seed_embedding, TestVault};

    #[test]
    fn v0_7_scan_detects_duplicate_pair() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        // Identical vectors ⇒ cosine similarity 1.0, well above DUPLICATE_THRESHOLD_TEXT.
        let vec = embedding_vec(&[(0, 1.0)]);
        seed_embedding(&v.conn, &a, &vec);
        seed_embedding(&v.conn, &b, &vec);

        let inserted = run(&v.conn).unwrap();
        assert_eq!(inserted, 1);

        let count: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM insights WHERE kind = 'duplicate' AND status = 'pending'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn v0_7_dedupe_key_blocks_reinsert() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let vec = embedding_vec(&[(0, 1.0)]);
        seed_embedding(&v.conn, &a, &vec);
        seed_embedding(&v.conn, &b, &vec);

        let first = run(&v.conn).unwrap();
        let second = run(&v.conn).unwrap();
        assert_eq!(first, 1);
        assert_eq!(second, 0, "dedupe_key UNIQUE should block a repeat insert (D3)");

        let count: i64 = v.conn.query_row("SELECT COUNT(*) FROM insights", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn v0_7_dismissed_insight_stays_dismissed() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        let vec = embedding_vec(&[(0, 1.0)]);
        seed_embedding(&v.conn, &a, &vec);
        seed_embedding(&v.conn, &b, &vec);

        run(&v.conn).unwrap();
        let id: String = v.conn.query_row("SELECT id FROM insights LIMIT 1", [], |r| r.get(0)).unwrap();
        crate::insights::actions::dismiss_core(&v.conn, &id).unwrap();

        run(&v.conn).unwrap(); // a re-scan must not resurrect it
        let status: String = v.conn.query_row("SELECT status FROM insights WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
        assert_eq!(status, "dismissed");
    }

    #[test]
    fn v0_7_relationship_detector_requires_band_and_boost_signal() {
        let v = TestVault::new();
        let a = make_object(&v.conn, "note", "A");
        let b = make_object(&v.conn, "note", "B");
        // Unit vectors with cosine similarity exactly 0.85 — inside [0.80, 0.92).
        seed_embedding(&v.conn, &a, &embedding_vec(&[(0, 1.0)]));
        seed_embedding(&v.conn, &b, &embedding_vec(&[(0, 0.85), (1, 0.5268)]));

        // No boost signal yet (no shared Collection/tags/third link) — similarity alone is noise (D5).
        let inserted = run(&v.conn).unwrap();
        assert_eq!(inserted, 0, "band similarity without a corroborating signal must not suggest a relationship");

        // Give them a shared Collection — now it should fire.
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Box', 'user', 0)", [])
            .unwrap();
        v.conn
            .execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id IN (?1, ?2)", params![a, b])
            .unwrap();

        let inserted = run(&v.conn).unwrap();
        assert_eq!(inserted, 1);
        let kind: String = v.conn.query_row("SELECT kind FROM insights LIMIT 1", [], |r| r.get(0)).unwrap();
        assert_eq!(kind, "relationship_suggestion");
    }
}
