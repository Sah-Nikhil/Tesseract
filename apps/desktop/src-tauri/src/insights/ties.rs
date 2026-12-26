//! v0.44: the ties the Inbox draws. A tie is no new thing: a found one that waits is a pending
//! `relationship_suggestion` Insight, an approved one is a `relationships` row. So the Insights
//! screen, the Inspector and the Inbox always agree, and ADR-0003 holds.
//!
//! Answers come in bulk ("Approve all", "Remove all") and each call is one savepoint. It returns a
//! [`TieUndo`]: the rows as they were. `restore_ties` puts exactly those back, so nothing the
//! screen doesn't show (when a tie was made, what an older row left empty) is lost in an undo.

use crate::commands::canvas::inbox_id;
use crate::commands::objects::now_ms;
use crate::db::in_savepoint;
use crate::insights::actions::apply_relationship_suggestion;
use crate::insights::scan::relationship_key;
use crate::models::ApproveOptions;
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;
use uuid::Uuid;

/// What a tie says besides its type. `None`: not stored, the screen falls back on the type.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TieSaid {
    pub strength: Option<String>,
    pub one_way: Option<bool>,
    pub kind: Option<String>,
    pub reason: Option<String>,
}

impl TieSaid {
    /// Anything malformed counts as not said: one bad field must not make a tie unapprovable.
    pub(super) fn from_payload(payload: &Value) -> Self {
        let text = |key: &str| {
            payload.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
        };
        Self {
            strength: text("strength").filter(|s| matches!(s.as_str(), "strong" | "medium" | "weak")),
            one_way: payload.get("oneWay").and_then(Value::as_bool),
            kind: text("kind"),
            reason: text("reason"),
        }
    }
}

/// Mirrors `@tesseract/shared` `StoredTie`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxTie {
    pub id: String,
    pub status: &'static str,
    pub by_hand: bool,
    pub from: String,
    pub to: String,
    pub r#type: String,
    #[serde(flatten)]
    pub said: TieSaid,
}

/// A whole `relationships` row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TieRow {
    id: String,
    from: String,
    to: String,
    r#type: String,
    created_at: i64,
    #[serde(flatten)]
    said: TieSaid,
}

/// What an answer changed, as it was before. The screen hands it back untouched to undo.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TieUndo {
    /// How many ties were answered. One that was gone, or made by hand, is not counted.
    pub count: usize,
    /// Insight id and the status it had.
    statuses: Vec<(String, String)>,
    /// Rows the answer added.
    made_insights: Vec<String>,
    made_relationships: Vec<String>,
    /// Relationships it deleted.
    deleted: Vec<TieRow>,
}

macro_rules! conn {
    ($state:expr, $c:ident => $body:block) => {{
        let guard = $state.db.lock().unwrap();
        let $c = guard.as_ref().ok_or("vault not initialized")?;
        $body
    }};
}

/// Every tie with both ends on the Inbox and neither in the Trash.
pub(crate) fn inbox_ties_core(conn: &Connection) -> Result<Vec<InboxTie>, String> {
    let e = |e: rusqlite::Error| e.to_string();
    let Some(inbox) = inbox_id(conn).map_err(e)? else { return Ok(Vec::new()) };
    let mut stmt = conn
        .prepare(
            "SELECT r.id, r.origin <> 'ai_insight', r.from_object_id, r.to_object_id, r.type, \
             r.strength, r.one_way, r.kind, r.reason FROM relationships r \
             JOIN objects f ON f.id = r.from_object_id AND f.canvas_id = ?1 AND f.deleted_at IS NULL \
             JOIN objects t ON t.id = r.to_object_id AND t.canvas_id = ?1 AND t.deleted_at IS NULL \
             ORDER BY r.id",
        )
        .map_err(e)?;
    let mut out = stmt
        .query_map([&inbox], |r| {
            Ok(InboxTie {
                id: r.get(0)?,
                status: "approved",
                by_hand: r.get(1)?,
                from: r.get(2)?,
                to: r.get(3)?,
                r#type: r.get(4)?,
                said: TieSaid { strength: r.get(5)?, one_way: r.get(6)?, kind: r.get(7)?, reason: r.get(8)? },
            })
        })
        .map_err(e)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(e)?;

    let mut stmt = conn
        .prepare("SELECT id, payload FROM insights WHERE kind = 'relationship_suggestion' AND status = 'pending' ORDER BY id")
        .map_err(e)?;
    let pending = stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(e)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(e)?;
    let mut here = conn
        .prepare("SELECT EXISTS(SELECT 1 FROM objects WHERE id = ?1 AND canvas_id = ?2 AND deleted_at IS NULL)")
        .map_err(e)?;
    for (id, payload) in pending {
        let Some(found) = Found::read(&payload) else { continue };
        let mut both = true;
        for end in [&found.from, &found.to] {
            both = both && here.query_row([end, &inbox], |r| r.get::<_, bool>(0)).map_err(e)?;
        }
        if both {
            out.push(InboxTie {
                id,
                status: "pending",
                by_hand: false,
                said: TieSaid::from_payload(&found.payload),
                from: found.from,
                to: found.to,
                r#type: found.r#type,
            });
        }
    }
    Ok(out)
}

/// A `relationship_suggestion`'s payload.
struct Found {
    from: String,
    to: String,
    r#type: String,
    payload: Value,
}

impl Found {
    fn read(text: &str) -> Option<Self> {
        let payload: Value = serde_json::from_str(text).ok()?;
        let get = |key: &str| payload.get(key).and_then(Value::as_str).map(str::to_string);
        Some(Self {
            from: get("from")?,
            to: get("to")?,
            r#type: get("suggestedType").unwrap_or_else(|| "relatedTo".to_string()),
            payload,
        })
    }
}

fn is_live(conn: &Connection, id: &str) -> Result<bool, String> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM objects WHERE id = ?1 AND deleted_at IS NULL)", [id], |r| r.get(0))
        .map_err(|e| e.to_string())
}

fn exists(conn: &Connection, id: &str) -> Result<bool, String> {
    conn.query_row("SELECT EXISTS(SELECT 1 FROM objects WHERE id = ?1)", [id], |r| r.get(0)).map_err(|e| e.to_string())
}

/// The payload of a suggestion that still waits.
fn waiting(conn: &Connection, id: &str) -> Result<Option<Found>, String> {
    let payload: Option<String> = conn
        .query_row(
            "SELECT payload FROM insights WHERE id = ?1 AND kind = 'relationship_suggestion' AND status = 'pending'",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(payload.as_deref().and_then(Found::read))
}

fn set_status(conn: &Connection, id: &str, status: &str) -> Result<(), String> {
    conn.execute("UPDATE insights SET status = ?2 WHERE id = ?1", [id, status]).map(|_| ()).map_err(|e| e.to_string())
}

/// Approve found ties, as approving their Insights does. The phone or the Insights screen may have
/// answered one already, and an end may be in the Trash by now: those are left as they are.
pub(crate) fn approve_ties_core(conn: &Connection, ids: &[String]) -> Result<TieUndo, String> {
    in_savepoint(conn, || {
        let mut undo = TieUndo::default();
        for id in ids {
            let Some(found) = waiting(conn, id)? else { continue };
            if found.from == found.to || !is_live(conn, &found.from)? || !is_live(conn, &found.to)? {
                continue;
            }
            if apply_relationship_suggestion(conn, id, &found.payload, &ApproveOptions::default())? {
                undo.made_relationships.push(id.clone());
            }
            set_status(conn, id, "approved")?;
            undo.statuses.push((id.clone(), "pending".to_string()));
            undo.count += 1;
        }
        Ok(undo)
    })
}

/// Deny ties that wait and delete approved ones, for good: the pair is never suggested again. One
/// made by hand is left alone, whatever the caller asked.
pub(crate) fn remove_ties_core(conn: &Connection, ids: &[String]) -> Result<TieUndo, String> {
    in_savepoint(conn, || {
        let mut undo = TieUndo::default();
        for id in ids {
            let (from, to) = if let Some(found) = waiting(conn, id)? {
                set_status(conn, id, "dismissed")?;
                undo.statuses.push((id.clone(), "pending".to_string()));
                (found.from, found.to)
            } else if let Some(row) = found_row(conn, id)? {
                conn.execute("DELETE FROM relationships WHERE id = ?1", [id]).map_err(|e| e.to_string())?;
                let ends = (row.from.clone(), row.to.clone());
                undo.deleted.push(row);
                ends
            } else {
                continue;
            };
            never_again(conn, &from, &to, &mut undo)?;
            undo.count += 1;
        }
        Ok(undo)
    })
}

/// An approved tie that was found, not made by hand.
fn found_row(conn: &Connection, id: &str) -> Result<Option<TieRow>, String> {
    conn.query_row(
        "SELECT id, from_object_id, to_object_id, type, created_at, strength, one_way, kind, reason \
         FROM relationships WHERE id = ?1 AND origin = 'ai_insight'",
        [id],
        |r| {
            Ok(TieRow {
                id: r.get(0)?,
                from: r.get(1)?,
                to: r.get(2)?,
                r#type: r.get(3)?,
                created_at: r.get(4)?,
                said: TieSaid { strength: r.get(5)?, one_way: r.get(6)?, kind: r.get(7)?, reason: r.get(8)? },
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// The scan skips a pair that has a row under its key. An approved tie may have none (its Objects
/// were merged since, or it was a duplicate the user linked), so it gets a dismissed one here. A
/// suggestion for the pair that still waits is a tie of its own, with its own ✕.
fn never_again(conn: &Connection, from: &str, to: &str, undo: &mut TieUndo) -> Result<(), String> {
    let key = relationship_key(from, to);
    let row: Option<(String, String)> = conn
        .query_row("SELECT id, status FROM insights WHERE dedupe_key = ?1", [&key], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()
        .map_err(|e| e.to_string())?;
    match row {
        Some((id, status)) if status == "approved" => {
            set_status(conn, &id, "dismissed")?;
            undo.statuses.push((id, status));
        }
        Some(_) => {}
        None => {
            let id = Uuid::now_v7().to_string();
            let payload = serde_json::json!({
                "from": from, "to": to, "suggestedType": "relatedTo", "similarity": 0, "evidence": [],
            });
            conn.execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES (?1, 'relationship_suggestion', ?2, ?3, 'dismissed', ?4)",
                params![id, payload.to_string(), key, now_ms()],
            )
            .map_err(|e| e.to_string())?;
            undo.made_insights.push(id);
        }
    }
    Ok(())
}

/// Undo one answer. What changed since wins: an Object purged meanwhile has no tie to come back,
/// and a Relationship made by hand in the same place stays the one there.
pub(crate) fn restore_ties_core(conn: &Connection, undo: &TieUndo) -> Result<(), String> {
    let e = |e: rusqlite::Error| e.to_string();
    in_savepoint(conn, || {
        for id in &undo.made_relationships {
            conn.execute("DELETE FROM relationships WHERE id = ?1 AND origin = 'ai_insight'", [id]).map_err(e)?;
        }
        for id in &undo.made_insights {
            conn.execute("DELETE FROM insights WHERE id = ?1 AND status = 'dismissed'", [id]).map_err(e)?;
        }
        for (id, status) in &undo.statuses {
            set_status(conn, id, status)?;
        }
        for row in &undo.deleted {
            if !exists(conn, &row.from)? || !exists(conn, &row.to)? {
                continue;
            }
            conn.execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at, \
                 strength, one_way, kind, reason) VALUES (?1, ?2, ?3, ?4, 'ai_insight', ?5, ?6, ?7, ?8, ?9) \
                 ON CONFLICT DO NOTHING",
                params![
                    row.id,
                    row.from,
                    row.to,
                    row.r#type,
                    row.created_at,
                    row.said.strength,
                    row.said.one_way,
                    row.said.kind,
                    row.said.reason
                ],
            )
            .map_err(e)?;
        }
        Ok(())
    })
}

#[tauri::command]
pub fn inbox_ties(state: State<AppState>) -> Result<Vec<InboxTie>, String> {
    conn!(state, c => { inbox_ties_core(c) })
}

#[tauri::command]
pub fn approve_ties(state: State<AppState>, ids: Vec<String>) -> Result<TieUndo, String> {
    conn!(state, c => { approve_ties_core(c, &ids) })
}

#[tauri::command]
pub fn remove_ties(state: State<AppState>, ids: Vec<String>) -> Result<TieUndo, String> {
    conn!(state, c => { remove_ties_core(c, &ids) })
}

#[tauri::command]
pub fn restore_ties(state: State<AppState>, undo: TieUndo) -> Result<(), String> {
    conn!(state, c => { restore_ties_core(c, &undo) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::insights::{actions, scan};
    use crate::test_support::{embedding_vec, make_object, seed_embedding, TestVault};

    fn inbox(v: &TestVault) -> String {
        crate::commands::canvas::ensure_inbox(&v.conn).unwrap()
    }
    fn note(v: &TestVault, title: &str) -> String {
        let id = make_object(&v.conn, "note", title);
        v.conn.execute("UPDATE objects SET canvas_id = ?1 WHERE id = ?2", [&inbox(v), &id]).unwrap();
        id
    }
    /// A found tie, as a detector that knows more than the first one writes it.
    fn found(v: &TestVault, id: &str, from: &str, to: &str, more: Value) {
        let mut payload = serde_json::json!({
            "from": from, "to": to, "suggestedType": "relatedTo", "similarity": 0.8, "evidence": [],
        });
        payload.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES (?1, 'relationship_suggestion', ?2, ?3, 'pending', 7)",
                params![id, payload.to_string(), relationship_key(from, to)],
            )
            .unwrap();
    }
    fn related(v: &TestVault, id: &str, from: &str, to: &str, ty: &str, origin: &str) {
        v.conn
            .execute(
                "INSERT INTO relationships (id, from_object_id, to_object_id, type, origin, created_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, 3)",
                [id, from, to, ty, origin],
            )
            .unwrap();
    }
    fn money() -> Value {
        serde_json::json!({ "strength": "medium", "oneWay": true, "kind": "Money", "reason": "It pays for the trip" })
    }
    fn ids(v: &TestVault) -> Vec<(String, &'static str)> {
        inbox_ties_core(&v.conn).unwrap().into_iter().map(|t| (t.id, t.status)).collect()
    }
    fn all(ids: &[&str]) -> Vec<String> {
        ids.iter().map(|s| s.to_string()).collect()
    }
    /// Every column of both tables, to compare a whole Vault before and after.
    fn dump(v: &TestVault) -> Vec<Vec<rusqlite::types::Value>> {
        let mut out = Vec::new();
        for table in ["relationships", "insights"] {
            let mut stmt = v.conn.prepare(&format!("SELECT * FROM {table} ORDER BY id")).unwrap();
            let n = stmt.column_count();
            let rows = stmt.query_map([], |r| (0..n).map(|i| r.get(i)).collect::<rusqlite::Result<Vec<_>>>()).unwrap();
            out.extend(rows.map(|r| r.unwrap()));
        }
        out
    }

    #[test]
    fn v0_44_the_inbox_lists_waiting_and_approved_ties_with_what_they_say() {
        let v = TestVault::new();
        let (a, b, c) = (note(&v, "a"), note(&v, "b"), note(&v, "c"));
        related(&v, "hand", &a, &c, "mentions", "manual_picker");
        found(&v, "new", &a, &b, money());
        let ties = inbox_ties_core(&v.conn).unwrap();
        assert_eq!(ties.len(), 2);
        assert_eq!((ties[0].id.as_str(), ties[0].status, ties[0].by_hand), ("hand", "approved", true));
        assert_eq!(ties[0].said, TieSaid::default(), "an older row says nothing; the screen falls back on its type");
        assert_eq!((ties[1].id.as_str(), ties[1].status, ties[1].by_hand), ("new", "pending", false));
        assert_eq!((ties[1].from.as_str(), ties[1].to.as_str()), (a.as_str(), b.as_str()));
        assert_eq!(
            serde_json::to_value(&ties[1]).unwrap(),
            serde_json::json!({
                "id": "new", "status": "pending", "byHand": false, "from": a, "to": b, "type": "relatedTo",
                "strength": "medium", "oneWay": true, "kind": "Money", "reason": "It pays for the trip",
            })
        );
    }

    #[test]
    fn v0_44_a_trashed_purged_or_moved_end_hides_the_tie() {
        for case in ["trashed", "purged", "moved"] {
            for end in 0..2 {
                let v = TestVault::new();
                let n = [note(&v, "a"), note(&v, "b"), note(&v, "c")];
                found(&v, "waits", &n[0], &n[1], money());
                related(&v, "stored", &n[0], &n[1], "relatedTo", "ai_insight");
                found(&v, "other", &n[1 - end], &n[2], money());
                assert_eq!(ids(&v).len(), 3);
                let sql = match case {
                    "trashed" => "UPDATE objects SET deleted_at = 1 WHERE id = ?1",
                    "purged" => "DELETE FROM objects WHERE id = ?1",
                    _ => "UPDATE objects SET canvas_id = NULL WHERE id = ?1",
                };
                v.conn.execute(sql, [&n[end]]).unwrap();
                assert_eq!(ids(&v), vec![("other".to_string(), "pending")], "{case}, end {end}");
                // Nor can it be approved behind the screen's back.
                if case != "moved" {
                    let undo = approve_ties_core(&v.conn, &all(&["waits", "other"])).unwrap();
                    assert_eq!(undo.count, 1, "{case}, end {end}");
                }
            }
        }
    }

    #[test]
    fn v0_44_approving_keeps_the_id_and_everything_the_tie_said() {
        let v = TestVault::new();
        let (a, b, c) = (note(&v, "a"), note(&v, "b"), note(&v, "c"));
        found(&v, "one", &a, &b, money());
        found(&v, "two", &b, &c, serde_json::json!({ "strength": "huge", "oneWay": "yes", "kind": " " }));
        let before = inbox_ties_core(&v.conn).unwrap();
        assert_eq!(approve_ties_core(&v.conn, &all(&["one", "two", "gone"])).unwrap().count, 2);
        let after = inbox_ties_core(&v.conn).unwrap();
        assert_eq!(after.len(), 2);
        for (was, is) in before.iter().zip(&after) {
            assert_eq!(is, &InboxTie { status: "approved", ..was.clone() });
        }
        assert_eq!(after[0].said, TieSaid::from_payload(&money()));
        assert_eq!(after[1].said, TieSaid::default(), "what can't be stored counts as not said");
        assert!(actions::list_pending_core(&v.conn).unwrap().is_empty(), "Insights agrees");
    }

    /// The Insights screen and the phone approve through `approve_core`.
    #[test]
    fn v0_44_insights_and_the_phone_carry_it_over_too_and_a_chosen_type_drops_the_word() {
        let mut v = TestVault::new();
        let (a, b, c) = (note(&v, "a"), note(&v, "b"), note(&v, "c"));
        found(&v, "same", &a, &b, money());
        found(&v, "blocks", &b, &c, money());
        actions::approve_core(&mut v.conn, "same", &ApproveOptions::default()).unwrap();
        let other = ApproveOptions { r#type: Some("blocks".to_string()), ..Default::default() };
        actions::approve_core(&mut v.conn, "blocks", &other).unwrap();
        let mut ties = inbox_ties_core(&v.conn).unwrap();
        ties.sort_by(|x, y| y.id.cmp(&x.id));
        assert_eq!(ties[0].said, TieSaid::from_payload(&money()));
        let kept = TieSaid { one_way: None, kind: None, ..TieSaid::from_payload(&money()) };
        assert_eq!((ties[1].r#type.as_str(), &ties[1].said), ("blocks", &kept));

        // The same when its type is changed later; setting the type it has changes nothing.
        crate::commands::relationships::update_relationship_type_core(&v.conn, "same", "relatedTo").unwrap();
        assert_eq!(found_row(&v.conn, "same").unwrap().unwrap().said, TieSaid::from_payload(&money()));
        crate::commands::relationships::update_relationship_type_core(&v.conn, "same", "partOf").unwrap();
        assert_eq!(found_row(&v.conn, "same").unwrap().unwrap().said, kept);
    }

    /// Runs the real scan over a pair it does suggest, so the pair can only stay away because of
    /// what the removal left behind.
    #[test]
    fn v0_44_a_removed_or_denied_pair_is_never_suggested_again() {
        for case in ["denied", "approved", "no insight", "a duplicate link"] {
            let v = TestVault::new();
            let (a, b) = (note(&v, "a"), note(&v, "b"));
            seed_embedding(&v.conn, &a, &embedding_vec(&[(0, 1.0)]));
            seed_embedding(&v.conn, &b, &embedding_vec(&[(0, 0.85), (1, 0.5268)]));
            for id in [&a, &b] {
                crate::commands::tags::add_tag_core(&v.conn, id, "goa").unwrap();
                crate::commands::tags::add_tag_core(&v.conn, id, "trip").unwrap();
            }
            let id = match case {
                "denied" | "approved" => {
                    scan::run(&v.conn).unwrap();
                    let id = ids(&v)[0].0.clone();
                    if case == "approved" {
                        approve_ties_core(&v.conn, std::slice::from_ref(&id)).unwrap();
                    }
                    id
                }
                _ => {
                    let ty = if case == "no insight" { "relatedTo" } else { "duplicateOf" };
                    // The other way round than the scan would write it.
                    related(&v, "old", &b, &a, ty, "ai_insight");
                    "old".to_string()
                }
            };
            assert_eq!(remove_ties_core(&v.conn, &[id]).unwrap().count, 1, "{case}");
            assert!(ids(&v).is_empty(), "{case}");
            scan::run(&v.conn).unwrap();
            assert!(ids(&v).is_empty(), "{case}: it came back");
            assert!(actions::list_pending_core(&v.conn).unwrap().is_empty(), "{case}: it came back in Insights");
        }
        // And without a removal the scan does find this pair, or the above proves nothing.
        let v = TestVault::new();
        let (a, b) = (note(&v, "a"), note(&v, "b"));
        seed_embedding(&v.conn, &a, &embedding_vec(&[(0, 1.0)]));
        seed_embedding(&v.conn, &b, &embedding_vec(&[(0, 0.85), (1, 0.5268)]));
        for id in [&a, &b] {
            crate::commands::tags::add_tag_core(&v.conn, id, "goa").unwrap();
            crate::commands::tags::add_tag_core(&v.conn, id, "trip").unwrap();
        }
        scan::run(&v.conn).unwrap();
        assert_eq!(ids(&v).len(), 1);
    }

    #[test]
    fn v0_44_a_tie_made_by_hand_survives_remove_all() {
        let v = TestVault::new();
        let (a, b, c) = (note(&v, "a"), note(&v, "b"), note(&v, "c"));
        related(&v, "picked", &a, &b, "relatedTo", "manual_picker");
        related(&v, "typed", &b, &c, "relatedTo", "manual_wikilink");
        related(&v, "found", &a, &c, "relatedTo", "ai_insight");
        let undo = remove_ties_core(&v.conn, &all(&["picked", "typed", "found"])).unwrap();
        assert_eq!(undo.count, 1);
        assert_eq!(ids(&v), vec![("picked".to_string(), "approved"), ("typed".to_string(), "approved")]);
    }

    /// The undo crosses to the screen and back as JSON, as it does in the app.
    #[test]
    fn v0_44_undo_puts_back_exactly_what_was_there() {
        let v = TestVault::new();
        let n: Vec<String> = ["a", "b", "c", "d", "e"].iter().map(|t| note(&v, t)).collect();
        found(&v, "waits", &n[0], &n[1], money());
        found(&v, "approved", &n[1], &n[2], money());
        approve_ties_core(&v.conn, &all(&["approved"])).unwrap();
        related(&v, "older", &n[2], &n[3], "partOf", "ai_insight"); // says nothing, has no Insight
        related(&v, "hand", &n[3], &n[4], "relatedTo", "manual_picker");
        // Already linked by hand: approving this one makes no second row, and undo must not take the first.
        found(&v, "twice", &n[3], &n[4], money());
        v.conn.execute("UPDATE relationships SET created_at = 5", []).unwrap();
        let before = dump(&v);
        let everything = all(&["waits", "approved", "older", "hand", "twice"]);
        let back = |undo: TieUndo| -> TieUndo { serde_json::from_value(serde_json::to_value(undo).unwrap()).unwrap() };

        let undo = approve_ties_core(&v.conn, &everything).unwrap();
        assert_eq!(undo.count, 2);
        assert_ne!(dump(&v), before);
        restore_ties_core(&v.conn, &back(undo)).unwrap();
        assert_eq!(dump(&v), before, "after Approve all");

        let undo = remove_ties_core(&v.conn, &everything).unwrap();
        assert_eq!(undo.count, 4);
        assert_eq!(ids(&v), vec![("hand".to_string(), "approved")]);
        restore_ties_core(&v.conn, &back(undo)).unwrap();
        assert_eq!(dump(&v), before, "after Remove all");
    }

    #[test]
    fn v0_44_undo_gives_way_to_what_changed_since() {
        let v = TestVault::new();
        let (a, b, c) = (note(&v, "a"), note(&v, "b"), note(&v, "c"));
        related(&v, "purged", &a, &c, "relatedTo", "ai_insight");
        related(&v, "replaced", &a, &b, "relatedTo", "ai_insight");
        let undo = remove_ties_core(&v.conn, &all(&["purged", "replaced"])).unwrap();
        v.conn.execute("DELETE FROM objects WHERE id = ?1", [&c]).unwrap();
        related(&v, "hand", &a, &b, "relatedTo", "manual_picker");
        restore_ties_core(&v.conn, &undo).unwrap();
        assert_eq!(ids(&v), vec![("hand".to_string(), "approved")]);
    }

    #[test]
    fn v0_44_a_bulk_answer_lands_whole_or_not_at_all() {
        let v = TestVault::new();
        let (a, b, c) = (note(&v, "a"), note(&v, "b"), note(&v, "c"));
        found(&v, "one", &a, &b, money());
        found(&v, "two", &b, &c, money());
        related(&v, "three", &a, &c, "relatedTo", "ai_insight");
        let before = dump(&v);
        v.conn
            .execute_batch(
                "CREATE TEMP TRIGGER fail BEFORE UPDATE ON insights WHEN OLD.id = 'two' \
                 BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )
            .unwrap();
        assert!(approve_ties_core(&v.conn, &all(&["one", "two"])).is_err());
        assert_eq!(dump(&v), before, "approve");
        assert!(remove_ties_core(&v.conn, &all(&["one", "three", "two"])).is_err());
        assert_eq!(dump(&v), before, "remove");
        v.conn.execute_batch("DROP TRIGGER fail").unwrap();
        let undo = remove_ties_core(&v.conn, &all(&["one", "three", "two"])).unwrap();
        let removed = dump(&v);
        v.conn
            .execute_batch(
                "CREATE TEMP TRIGGER fail BEFORE INSERT ON relationships BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
            )
            .unwrap();
        assert!(restore_ties_core(&v.conn, &undo).is_err());
        assert_eq!(dump(&v), removed, "undo");
    }

    /// ADR-0059: what the phone reads of a Relationship is what it was before the columns.
    #[test]
    fn v0_44_the_new_columns_do_not_reach_the_phone() {
        let v = TestVault::new();
        let (a, b) = (note(&v, "a"), note(&v, "b"));
        found(&v, "one", &a, &b, money());
        approve_ties_core(&v.conn, &all(&["one"])).unwrap();
        let list = crate::commands::relationships::list_relationships_core(&v.conn, &a).unwrap();
        let json = serde_json::to_value(&list).unwrap();
        let mut keys: Vec<&str> = json["outgoing"][0].as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["createdAt", "fromObjectId", "id", "origin", "peer", "toObjectId", "type"]);
    }

    #[test]
    fn v0_44_migration_0036_leaves_older_relationships_as_they_were() {
        let mut v = TestVault::at_version(35);
        let ends = [make_object(&v.conn, "note", "a"), make_object(&v.conn, "note", "b")];
        related(&v, "old", &ends[0], &ends[1], "blocks", "manual_wikilink");
        found(&v, "waits", &ends[0], &ends[1], serde_json::json!({}));
        assert!(v.conn.prepare("SELECT strength FROM relationships").is_err(), "0036 must be what adds it");
        let before = dump(&v);
        v.migrate_to(36);
        let after = dump(&v);
        assert_eq!(after[0][..6], before[0][..]);
        assert_eq!(after[0][6..], vec![rusqlite::types::Value::Null; 4]);
        assert_eq!(after[1], before[1]);
    }
}
