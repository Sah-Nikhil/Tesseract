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

    /// v0.20.6 (ADR-0031): Objects that **Sync** filed into a Collection whose name is
    /// not yet a Tag on them — the candidates for a `collection_tag` suggestion.
    /// Returns `(collection_id, collection_name, object_id)` ordered so the caller can
    /// group by Collection in one sweep.
    ///
    /// Three exclusions, each load-bearing:
    ///   * `filed_by_user = 0` — a hand-filed Object was stamped at the moment it was
    ///     filed (`assign_to_collection_core`). Proposing a tag it already carries, or
    ///     re-proposing one the user removed afterward, is noise.
    ///   * `pinned = 0` — Pinning means "never re-file it, **never propose Tags for
    ///     it**" (CONTEXT.md). It is the strongest claim a user can make and this
    ///     detector is exactly the kind of thing it exists to silence.
    ///   * an existing `object_tag_optouts` row — the user already said no to this
    ///     exact pair, whether by removing the tag or by dismissing this same card.
    ///
    /// The `LEFT JOIN` is deliberate: a Collection whose name has never been used as a
    /// Tag has no `tags` row at all, and every Object in it is a candidate. The Tag is
    /// created on approval (`tag_for_name`), never by the scan — this module writes
    /// nothing but `insights` rows (D2).
    pub fn collection_tag_candidates(&self) -> rusqlite::Result<Vec<(String, String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT c.id, c.name, o.id FROM objects o \
             JOIN collections c ON c.id = o.primary_collection_id \
             LEFT JOIN tags t ON t.name = lower(trim(c.name)) \
             WHERE o.deleted_at IS NULL AND o.filed_by_user = 0 AND o.pinned = 0 \
               AND trim(c.name) <> '' \
               AND (t.id IS NULL OR ( \
                     NOT EXISTS (SELECT 1 FROM object_tags ot \
                                 WHERE ot.object_id = o.id AND ot.tag_id = t.id) \
                 AND NOT EXISTS (SELECT 1 FROM object_tag_optouts x \
                                 WHERE x.object_id = o.id AND x.tag_id = t.id))) \
             ORDER BY c.id, o.id",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))
        })?;
        rows.collect()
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

/// The one `dedupe_key` of a pair, whichever way round it is found. A row under it, whatever its
/// status, stops the pair being suggested again (`ties::remove_ties_core` relies on that).
pub(crate) fn relationship_key(a: &str, b: &str) -> String {
    let (a, b) = sort_pair(a, b);
    format!("relationship_suggestion:{a}:{b}")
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
    inserted += detect_collection_tags(&ctx).map_err(|e| e.to_string())?;
    Ok(inserted)
}

/// v0.20.6 (ADR-0031). One card per Collection, never one per Object: a Sync pass
/// files dozens at a time and thirty identical cards is not a feed, it is a chore.
/// Same batching decision as v0.13's `import_placement` (D8), for the same reason.
///
/// The `dedupe_key` carries a hash of the *set* of Objects proposed, so re-running
/// the scan over an unchanged Vault re-derives the same key and inserts nothing,
/// while a Collection that has since gained a member produces a genuinely new card.
/// That is also why dismissal writes opt-outs rather than relying on the key
/// (`actions::dismiss_collection_tag`) — the key is by construction unstable across
/// exactly the event that should not re-ask.
fn detect_collection_tags(ctx: &InsightScanCtx) -> rusqlite::Result<usize> {
    let rows = ctx.collection_tag_candidates()?;
    let mut inserted = 0usize;
    let mut i = 0usize;
    while i < rows.len() {
        let (cid, name) = (rows[i].0.clone(), rows[i].1.clone());
        let mut object_ids = Vec::new();
        while i < rows.len() && rows[i].0 == cid {
            object_ids.push(rows[i].2.clone());
            i += 1;
        }
        // `collection_tag_candidates` already orders by object id within a Collection,
        // so the digest is stable without a re-sort.
        let key = format!("collection_tag:{cid}:{}", digest(&object_ids));
        let payload = serde_json::json!({
            "collectionId": cid,
            "collectionName": name,
            "objectIds": object_ids,
        });
        if ctx.insert_insight("collection_tag", &payload, &key)? {
            inserted += 1;
        }
        // v0.31.1: the card for the current set replaces the Collection's older pending
        // cards. A Collection that gained a member produced a new key and a second card
        // beside the first (Rust Exploration showed twice, 4 items and 3), breaking "one
        // card per Collection". Only when this set's card is pending: a set the user
        // dismissed or approved inserts nothing, and the older card is then kept.
        ctx.conn.execute(
            "DELETE FROM insights WHERE kind = 'collection_tag' AND status = 'pending' \
             AND dedupe_key != ?1 AND dedupe_key LIKE ?2 \
             AND EXISTS (SELECT 1 FROM insights WHERE dedupe_key = ?1 AND status = 'pending')",
            params![key, format!("collection_tag:{cid}:%")],
        )?;
    }
    Ok(inserted)
}

/// FNV-1a over the joined ids. Deliberately not `DefaultHasher`: these digests are
/// persisted in `insights.dedupe_key`, and `DefaultHasher`'s output is explicitly not
/// guaranteed stable across Rust releases — a toolchain bump would silently re-open
/// every card the user had already dismissed.
fn digest(ids: &[String]) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for id in ids {
        for byte in id.as_bytes().iter().chain(std::iter::once(&b',')) {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    format!("{hash:016x}")
}

/// D4.
fn detect_duplicates(ctx: &InsightScanCtx, space: &str, threshold: f32) -> rusqlite::Result<usize> {
    let mut vecs = if space == "text" { ctx.text_embeddings()? } else { ctx.image_embeddings()? };
    for (_, v) in &mut vecs {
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
    for (_, v) in &mut vecs {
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

            let key = relationship_key(&a, &b);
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
    for (_, _, v) in &mut tags {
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

    /// v0.20.6 (ADR-0031). One card per Collection covering every Object Sync filed
    /// there, and only those: a hand-filed Object was already stamped at filing time,
    /// and a Pinned one is off limits to tag suggestions entirely (CONTEXT.md).
    #[test]
    fn v0_20_6_collection_tag_detector_batches_per_collection() {
        let v = TestVault::new();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Formula 1', 'sync', 0)",
                [],
            )
            .unwrap();
        let sync_filed_a = make_object(&v.conn, "note", "A");
        let sync_filed_b = make_object(&v.conn, "note", "B");
        let hand_filed = make_object(&v.conn, "note", "C");
        let pinned = make_object(&v.conn, "note", "D");
        for id in [&sync_filed_a, &sync_filed_b, &hand_filed, &pinned] {
            v.conn
                .execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [id])
                .unwrap();
        }
        v.conn.execute("UPDATE objects SET filed_by_user = 1 WHERE id = ?1", [&hand_filed]).unwrap();
        v.conn.execute("UPDATE objects SET pinned = 1 WHERE id = ?1", [&pinned]).unwrap();

        let rows = InsightScanCtx::new(&v.conn).collection_tag_candidates().unwrap();
        let ids: Vec<&str> = rows.iter().map(|(_, _, o)| o.as_str()).collect();
        assert_eq!(ids.len(), 2, "only Sync's own unpinned filings are candidates");
        assert!(ids.contains(&sync_filed_a.as_str()) && ids.contains(&sync_filed_b.as_str()));

        assert_eq!(detect_collection_tags(&InsightScanCtx::new(&v.conn)).unwrap(), 1, "one card, not two");
        let (kind, payload): (String, String) = v
            .conn
            .query_row("SELECT kind, payload FROM insights", [], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap();
        assert_eq!(kind, "collection_tag");
        let payload: serde_json::Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(payload["collectionName"], "Formula 1");
        assert_eq!(payload["objectIds"].as_array().unwrap().len(), 2);

        // Re-running over an unchanged Vault re-derives the same dedupe_key and inserts
        // nothing — the scan is idempotent (D3).
        assert_eq!(detect_collection_tags(&InsightScanCtx::new(&v.conn)).unwrap(), 0);
    }

    /// v0.31.1: when Sync files another Object into a Collection that already has a
    /// pending card, the new card replaces it — still one card per Collection.
    #[test]
    fn v0_31_1_a_grown_collection_keeps_one_pending_card() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Rust Exploration', 'sync', 0)", [])
            .unwrap();
        let file = |title: &str| {
            let id = make_object(&v.conn, "note", title);
            v.conn.execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [&id]).unwrap();
            id
        };
        file("A");
        file("B");
        file("C");
        assert_eq!(detect_collection_tags(&InsightScanCtx::new(&v.conn)).unwrap(), 1);
        file("D");
        assert_eq!(detect_collection_tags(&InsightScanCtx::new(&v.conn)).unwrap(), 1, "a card for the new set");

        let pending: Vec<String> = v
            .conn
            .prepare("SELECT payload FROM insights WHERE kind = 'collection_tag' AND status = 'pending'")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(pending.len(), 1, "the older card is gone");
        let payload: serde_json::Value = serde_json::from_str(&pending[0]).unwrap();
        assert_eq!(payload["objectIds"].as_array().unwrap().len(), 4, "the survivor names all four");
    }

    /// v0.31.1: a set the user already dismissed inserts nothing, so the Collection's
    /// other pending card is left alone rather than deleted with nothing in its place.
    #[test]
    fn v0_31_1_a_dismissed_set_does_not_delete_the_pending_card() {
        let v = TestVault::new();
        v.conn
            .execute("INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Takyon', 'sync', 0)", [])
            .unwrap();
        let id = make_object(&v.conn, "note", "A");
        v.conn.execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [&id]).unwrap();
        let key = format!("collection_tag:c1:{}", digest(&[id.clone()]));
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) VALUES \
                 ('seen', 'collection_tag', '{}', ?1, 'dismissed', 0), \
                 ('older', 'collection_tag', '{}', 'collection_tag:c1:older', 'pending', 0)",
                [&key],
            )
            .unwrap();
        assert_eq!(detect_collection_tags(&InsightScanCtx::new(&v.conn)).unwrap(), 0);
        let older: i64 = v.conn.query_row("SELECT COUNT(*) FROM insights WHERE id = 'older'", [], |r| r.get(0)).unwrap();
        assert_eq!(older, 1);
    }

    /// An Object already carrying the tag, or one carrying an opt-out for it, is not a
    /// candidate — otherwise a dismissed card would come straight back.
    #[test]
    fn v0_20_6_collection_tag_detector_skips_tagged_and_opted_out() {
        let v = TestVault::new();
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES ('c1', 'Formula 1', 'sync', 0)",
                [],
            )
            .unwrap();
        let tagged = make_object(&v.conn, "note", "A");
        let opted_out = make_object(&v.conn, "note", "B");
        let fresh = make_object(&v.conn, "note", "C");
        for id in [&tagged, &opted_out, &fresh] {
            v.conn
                .execute("UPDATE objects SET primary_collection_id = 'c1' WHERE id = ?1", [id])
                .unwrap();
        }
        let tag = crate::commands::tags::add_tag_core(&v.conn, &tagged, "Formula 1").unwrap();
        v.conn
            .execute(
                "INSERT INTO object_tag_optouts (object_id, tag_id, created_at) VALUES (?1, ?2, 0)",
                params![opted_out, tag.id],
            )
            .unwrap();

        let rows = InsightScanCtx::new(&v.conn).collection_tag_candidates().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].2, fresh);
    }

    /// The digest is persisted in `insights.dedupe_key`, so it has to be a fixed
    /// function of the id list forever — order-sensitive (the query supplies a stable
    /// order) and not a `DefaultHasher`, whose output Rust does not promise to keep
    /// stable across releases.
    #[test]
    fn v0_20_6_digest_is_stable_and_order_sensitive() {
        let a = vec!["one".to_string(), "two".to_string()];
        assert_eq!(digest(&a), digest(&a.clone()));
        assert_ne!(digest(&a), digest(&["two".to_string(), "one".to_string()]));
        assert_ne!(digest(&a), digest(&["one".to_string()]));
        // A separator is what stops ["ab","c"] and ["a","bc"] colliding.
        assert_ne!(
            digest(&["ab".to_string(), "c".to_string()]),
            digest(&["a".to_string(), "bc".to_string()])
        );
    }

    #[test]
    fn v0_31_1_the_digest_value_never_changes() {
        // KNOWN_ISSUES § v0.20.6: every dismissed card's `dedupe_key` is this digest.
        // A different value for the same ids — a reimplementation, a switch to
        // `DefaultHasher` — would reopen every card the user ever dismissed. The value
        // is FNV-1a 64 of "one,two,", computed outside Rust (a BigInt script).
        assert_eq!(digest(&["one".to_string(), "two".to_string()]), "374ad68ed495e483");
    }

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

        // v0.20.6 (ADR-0031): two now, not one. Filing the pair into 'Box' is also the
        // trigger for a `collection_tag` suggestion — Sync put them there (`filed_by_user`
        // is 0) and 'box' is not yet a Tag on either. The relationship detector's own
        // behaviour is unchanged; the fixture simply satisfies two detectors at once.
        let inserted = run(&v.conn).unwrap();
        assert_eq!(inserted, 2);
        let mut kinds: Vec<String> = {
            let mut stmt = v.conn.prepare("SELECT kind FROM insights ORDER BY kind").unwrap();
            let rows = stmt.query_map([], |r| r.get::<_, String>(0)).unwrap();
            rows.map(|r| r.unwrap()).collect()
        };
        kinds.sort();
        assert_eq!(kinds, vec!["collection_tag".to_string(), "relationship_suggestion".to_string()]);
    }
}
