//! The lines the organiser finds between notes of different boxes (v0.47, ADR-0066). Each is a
//! pending `relationship_suggestion` like any other found tie, so it waits for the user's answer
//! in the Inbox and in Insights, and a pair answered once is never suggested again (ADR-0003).

use super::grouping::Line;
use crate::insights::scan::{relationship_key, InsightScanCtx};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;

/// `ids` are the notes `lines` counts; `was` the box each was in.
pub(super) fn suggest<'a>(conn: &Connection, ids: &[&str], lines: &[Line], was: impl Fn(usize) -> Option<&'a str>) -> rusqlite::Result<usize> {
    let ctx = InsightScanCtx::new(conn);
    let mut made = 0;
    for l in lines {
        let (a, b) = (ids[l.from], ids[l.to]);
        if ctx.has_relationship(a, b)? {
            continue;
        }
        let shared = l.word.as_ref().map(|w| format!("Both mention “{w}”."));
        let (kind, reason) = if l.left {
            let from: Option<String> = match was(l.from) {
                Some(c) => conn.query_row("SELECT name FROM collections WHERE id = ?1", [c], |r| r.get(0)).optional()?,
                None => None,
            };
            let left = format!("It moved out of {}, but still has to do with this.", from.as_deref().unwrap_or("this box"));
            ("Moved from here", shared.map_or(left.clone(), |s| format!("{left} {s}")))
        } else {
            ("Related", shared.unwrap_or_else(|| "They are about much the same thing.".into()))
        };
        let payload = json!({
            "from": a, "to": b, "suggestedType": "relatedTo", "similarity": l.likeness(), "evidence": [reason],
            "strength": l.strength(), "oneWay": l.left, "kind": kind, "reason": reason, "by": "organiser",
        });
        made += usize::from(ctx.insert_insight("relationship_suggestion", &payload, &relationship_key(a, b))?);
    }
    Ok(made)
}

/// Drops the unanswered lines between notes that now share a box: the box says it already.
pub(super) fn drop_needless(conn: &Connection) -> rusqlite::Result<usize> {
    conn.execute(
        "DELETE FROM insights WHERE kind = 'relationship_suggestion' AND status = 'pending' \
         AND json_extract(payload, '$.by') = 'organiser' AND EXISTS ( \
            SELECT 1 FROM objects a JOIN objects b ON b.primary_collection_id = a.primary_collection_id \
            WHERE a.id = json_extract(payload, '$.from') AND b.id = json_extract(payload, '$.to'))",
        params![],
    )
}
