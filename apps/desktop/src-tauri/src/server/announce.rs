//! v0.36: the desktop hears phone edits.
//!
//! Every HTTP route that changes an Object, or something a desktop screen draws for one
//! (its tags, attachments, relationships, filing), announces it with the Tauri event
//! [`OBJECTS_CHANGED_EVENT`] carrying the ids that changed. `App.tsx` listens once and
//! refreshes every Object view, and an open note editor reloads (or offers to) when its
//! stored text changed underneath it.
//!
//! Before v0.36 a phone write fired no event at all: the Notes list never refetched while
//! the window kept focus, an open editor kept its first copy, and the next desktop
//! keystroke saved that older text over the phone's (2026-11-18 device run).
//!
//! The rule lives here, in one helper, so a route can't half-follow it:
//!
//! - the write runs under the database guard, between two fingerprints of each named
//!   Object ([`object_fingerprint`]);
//! - the event goes out **after the guard is dropped** (a listener that calls back into
//!   Rust must not find the database locked, and no emit ever runs under a lock);
//! - only the ids whose fingerprint changed are sent, and nothing is sent when none did,
//!   so a retried identical push (the phone resends a page it already sent) is silent.

use rusqlite::types::Value;
use rusqlite::Connection;
use serde::Serialize;
use std::sync::Mutex;
use crate::AppHandle;
use tauri::Emitter;

/// Mirrored as `OBJECTS_CHANGED_EVENT` in `apps/desktop/src/lib/api.ts`.
pub(crate) const OBJECTS_CHANGED_EVENT: &str = "objects-changed";

/// The event's payload: `{ "ids": [...] }`. An empty list means "Objects changed, ids not
/// known" (a phone-started Sync, which can re-file anything); the desktop then refreshes
/// its lists but no single Object's views.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct ObjectsChanged {
    pub(crate) ids: Vec<String>,
}

/// Everything a desktop screen draws for one Object, as raw rows. Two fingerprints differ
/// exactly when some screen would draw the Object differently: its own row (content,
/// title, position, pin, filing, trash, `synced_at`, …), its tag links, a bookmark's
/// comment, its attachments and its relationships in either direction.
///
/// `SELECT *` on purpose: a column added later is covered without anyone remembering this
/// list. An Object that doesn't exist fingerprints as empty rows, so creating it counts as
/// a change.
const FINGERPRINT_QUERIES: &[&str] = &[
    "SELECT * FROM objects WHERE id = ?1",
    "SELECT * FROM object_tags WHERE object_id = ?1 ORDER BY tag_id",
    "SELECT * FROM object_ext_bookmark WHERE object_id = ?1",
    "SELECT id, file_path, mime_type FROM attachments WHERE object_id = ?1 ORDER BY id",
    "SELECT id, from_object_id, to_object_id, type FROM relationships \
     WHERE from_object_id = ?1 OR to_object_id = ?1 ORDER BY id",
];

pub(crate) type Fingerprint = Vec<Vec<Vec<Value>>>;

pub(crate) fn object_fingerprint(conn: &Connection, id: &str) -> Result<Fingerprint, String> {
    let mut out = Vec::with_capacity(FINGERPRINT_QUERIES.len());
    for sql in FINGERPRINT_QUERIES {
        let mut stmt = conn.prepare_cached(sql).map_err(|e| e.to_string())?;
        let cols = stmt.column_count();
        let rows = stmt
            .query_map([id], |r| (0..cols).map(|i| r.get::<_, Value>(i)).collect::<rusqlite::Result<Vec<_>>>())
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        out.push(rows);
    }
    Ok(out)
}

/// Run `write` under the database guard and announce the Objects it changed, after the
/// guard is released. `ids` names the Objects the route may touch; it is read under the
/// same guard, before the write (the insight approval learns them from the insight row).
///
/// `announce` is the emitter — [`to_app`] in a handler, a recorder in a test.
pub(crate) fn write_announced_with<T, E: From<String>>(
    db: &Mutex<Option<Connection>>,
    ids: impl FnOnce(&Connection) -> Result<Vec<String>, String>,
    write: impl FnOnce(&mut Connection) -> Result<T, E>,
    announce: impl FnOnce(ObjectsChanged),
) -> Result<T, E> {
    let (out, changed) = {
        let mut guard = db.lock().unwrap();
        let conn = guard.as_mut().ok_or_else(|| E::from("vault not initialized".to_string()))?;
        let ids = ids(conn).map_err(E::from)?;
        let before = ids
            .iter()
            .map(|id| object_fingerprint(conn, id))
            .collect::<Result<Vec<_>, String>>()
            .map_err(E::from)?;
        // v0.36 review (P3-1): not `?`. Some writes commit and then fail a later step (the
        // upsert's job enqueue, a tag link); the phone gets an error and retries an identical
        // write that changes nothing, so this is the only chance to announce what landed.
        let out = write(conn);
        let mut changed = Vec::new();
        for (id, was) in ids.iter().zip(before) {
            // A failed re-read must not fail a write that has already committed; it only
            // costs the announcement, which the screens' focus refetch still covers.
            match object_fingerprint(conn, id) {
                Ok(now) if now == was => {}
                _ => {
                    if !changed.contains(id) {
                        changed.push(id.clone());
                    }
                }
            }
        }
        (out, changed)
        // The guard drops here, before anyone hears about the write.
    };
    if !changed.is_empty() {
        announce(ObjectsChanged { ids: changed });
    }
    out
}

/// [`write_announced_with`] for a route that knows its ids up front.
pub(crate) fn write_announced<T, E: From<String>>(
    db: &Mutex<Option<Connection>>,
    ids: &[String],
    write: impl FnOnce(&mut Connection) -> Result<T, E>,
    announce: impl FnOnce(ObjectsChanged),
) -> Result<T, E> {
    write_announced_with(db, |_| Ok(ids.to_vec()), write, announce)
}

/// The emitter every handler passes: the Tauri event, to every window.
pub(crate) fn to_app(app: &AppHandle) -> impl FnOnce(ObjectsChanged) + '_ {
    move |payload| emit(app, payload)
}

/// The one place the event is sent.
pub(crate) fn emit(app: &AppHandle, payload: ObjectsChanged) {
    let _ = app.emit(OBJECTS_CHANGED_EVENT, payload);
}

/// A phone-started Sync (`POST /sync/run`) changed what a screen draws when it filed,
/// clustered, named, tagged or cleaned anything. An embedding alone draws nothing (v0.36
/// review P3-4). Its ids aren't collected, so it announces an empty list (refresh the lists).
pub(crate) fn sync_changed_objects(s: &crate::sync::SyncSummary) -> bool {
    s.filed + s.new_clusters + s.named + s.tagged + s.collections_cleaned > 0
}

/// The Objects an insight approval can change, read before it runs: every string in the
/// insight's payload that names an Object, plus every Object carrying a Tag the payload
/// names (a tag merge re-links them). Unknown ids are dropped.
pub(crate) fn insight_object_ids(conn: &Connection, insight_id: &str) -> Result<Vec<String>, String> {
    use rusqlite::OptionalExtension;
    let payload: Option<String> = conn
        .query_row("SELECT payload FROM insights WHERE id = ?1", [insight_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?;
    let Some(payload) = payload else { return Ok(Vec::new()) };
    let json: serde_json::Value = serde_json::from_str(&payload).unwrap_or(serde_json::Value::Null);
    let mut strings = Vec::new();
    fn walk(v: &serde_json::Value, out: &mut Vec<String>) {
        match v {
            serde_json::Value::String(s) => out.push(s.clone()),
            serde_json::Value::Array(a) => a.iter().for_each(|x| walk(x, out)),
            serde_json::Value::Object(m) => m.values().for_each(|x| walk(x, out)),
            _ => {}
        }
    }
    walk(&json, &mut strings);
    let mut ids: Vec<String> = Vec::new();
    for s in strings {
        let is_object: bool = conn
            .query_row("SELECT EXISTS(SELECT 1 FROM objects WHERE id = ?1)", [&s], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if is_object {
            if !ids.contains(&s) {
                ids.push(s);
            }
            continue;
        }
        let mut stmt = conn
            .prepare_cached("SELECT object_id FROM object_tags WHERE tag_id = ?1")
            .map_err(|e| e.to_string())?;
        let carriers = stmt
            .query_map([&s], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        for id in carriers {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::objects::{now_ms, upsert_object_core};
    use crate::models::IncomingObject;
    use crate::server::handlers;
    use crate::test_support::{make_note, make_object, TestVault};
    use std::cell::RefCell;

    /// A second connection to the TestVault's file, behind the same `Mutex<Option<_>>`
    /// the app keeps in `AppState.db`. The TestVault stays alive for its cleanup.
    fn shared_db(v: &TestVault) -> Mutex<Option<Connection>> {
        Mutex::new(Some(crate::db::open(&v.vault_path().join("test.db")).unwrap()))
    }

    fn doc(text: &str) -> String {
        serde_json::json!({
            "type": "doc",
            "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": text }] }]
        })
        .to_string()
    }

    fn phone_push(id: &str, text: &str, modified_at: i64) -> IncomingObject {
        IncomingObject {
            id: id.to_string(),
            r#type: "note".to_string(),
            title: Some(text.to_string()),
            content: Some(doc(text)),
            source: "capture_stream".to_string(),
            created_at: 1,
            modified_at,
            ..Default::default()
        }
    }

    /// Runs a handler's write through the helper and records what it would announce, and
    /// whether the database was free when it did.
    struct Recorder {
        events: RefCell<Vec<(ObjectsChanged, bool)>>,
    }

    impl Recorder {
        fn new() -> Self {
            Self { events: RefCell::new(Vec::new()) }
        }
        fn emitter<'a>(&'a self, db: &'a Mutex<Option<Connection>>) -> impl FnOnce(ObjectsChanged) + 'a {
            move |p| {
                let free = db.try_lock().is_ok();
                self.events.borrow_mut().push((p, free));
            }
        }
        fn take(&self) -> Vec<(ObjectsChanged, bool)> {
            std::mem::take(&mut self.events.borrow_mut())
        }
    }

    fn one(id: &str) -> Vec<(ObjectsChanged, bool)> {
        vec![(ObjectsChanged { ids: vec![id.to_string()] }, true)]
    }

    #[test]
    fn v0_36_a_phone_push_announces_its_id_after_the_guard_and_a_retry_announces_nothing() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let id = uuid::Uuid::now_v7().to_string();
        let push = phone_push(&id, "from phone", now_ms());

        let ids = [id.clone()];
        write_announced(&db, &ids, |c| handlers::create_object_write(c, &push), rec.emitter(&db)).unwrap();
        assert_eq!(rec.take(), one(&id), "a new Object is announced, with the database already free");

        // The phone resends the same page (its push queue retries until it hears back).
        write_announced(&db, &ids, |c| handlers::create_object_write(c, &push), rec.emitter(&db)).unwrap();
        assert_eq!(rec.take(), vec![], "an identical retried push changed nothing and says nothing");

        // A real edit on the phone is announced again.
        let edit = phone_push(&id, "phone edit", push.modified_at + 1);
        write_announced(&db, &ids, |c| handlers::create_object_write(c, &edit), rec.emitter(&db)).unwrap();
        assert_eq!(rec.take(), one(&id));

        // A stale push the LWW check refuses changes nothing.
        let stale = phone_push(&id, "older", 5);
        write_announced(&db, &ids, |c| handlers::create_object_write(c, &stale), rec.emitter(&db)).unwrap();
        assert_eq!(rec.take(), vec![], "a refused stale push is silent");
    }

    #[test]
    fn v0_36_a_phone_patch_announces_and_a_stale_patch_does_not() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let id = make_note(&v.conn, "n", &doc("desk"));
        let modified_at = crate::commands::objects::fetch_one(&v.conn, &id).unwrap().modified_at;
        let ids = [id.clone()];

        let req: handlers::PatchRequest = serde_json::from_value(serde_json::json!({
            "content": doc("phone"), "modifiedAt": modified_at
        }))
        .unwrap();
        let res = write_announced(&db, &ids, |c| handlers::patch_object_write(c, &id, &req), rec.emitter(&db)).unwrap();
        assert_eq!(res.status(), axum::http::StatusCode::OK);
        assert_eq!(rec.take(), one(&id));

        // The phone last saw the old row: 409, nothing written, nothing announced.
        let stale: handlers::PatchRequest =
            serde_json::from_value(serde_json::json!({ "content": doc("late"), "modifiedAt": 1 })).unwrap();
        let res = write_announced(&db, &ids, |c| handlers::patch_object_write(c, &id, &stale), rec.emitter(&db)).unwrap();
        assert_eq!(res.status(), axum::http::StatusCode::CONFLICT);
        assert_eq!(rec.take(), vec![]);
    }

    #[test]
    fn v0_45_1_the_phone_trashes_once_and_says_when_there_is_nothing_to_trash() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let id = make_note(&v.conn, "n", &doc("desk"));
        let trash = |id: &str| {
            write_announced_with(
                &db,
                |_| Ok(vec![id.to_string()]),
                |c| handlers::trash_object_write(c, id),
                rec.emitter(&db),
            )
        };
        let row = || {
            let o = crate::commands::objects::fetch_one(&v.conn, &id).unwrap();
            (o.deleted_at, o.modified_at)
        };
        let before = row().1;

        assert!(trash(&id).unwrap().trashed);
        assert_eq!(rec.take(), one(&id));
        let first = row();
        // In the Trash, and with a newer `modified_at`, so the next pull tells the phone.
        assert!(first.0.is_some() && first.1 >= before);

        // The answer got lost and the phone sends it again: the 15 days don't start over.
        assert!(trash(&id).unwrap().trashed);
        assert_eq!((rec.take(), row()), (vec![], first));

        // Never pushed, or purged: nothing to do, and not an error.
        assert!(!trash("no-such-object").unwrap().trashed);
        assert_eq!(rec.take(), vec![]);

        // A Canvas would take everything on it along, and the phone named only the Canvas.
        let canvas = make_object(&v.conn, "custom_canvas", "c");
        assert_eq!(trash(&canvas).unwrap_err().0, axum::http::StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(crate::commands::objects::fetch_one(&v.conn, &canvas).unwrap().deleted_at, None);
        // Nor one whose type says something else: the delete follows its link to the Canvas.
        let host = make_note(&v.conn, "host", &doc("x"));
        v.conn
            .execute_batch(&format!(
                "INSERT INTO canvases (id, name, kind, created_at) VALUES ('cv', 'c', 'custom', 1);
                 INSERT INTO object_ext_canvas (object_id, canvas_id, depth) VALUES ('{host}', 'cv', 1);"
            ))
            .unwrap();
        assert_eq!(trash(&host).unwrap_err().0, axum::http::StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(rec.take(), vec![]);
    }

    #[test]
    fn v0_36_adding_and_removing_a_tag_announce_and_re_adding_the_same_tag_does_not() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let id = make_object(&v.conn, "note", "n");
        let ids = [id.clone()];

        let tag = write_announced(&db, &ids, |c| crate::commands::tags::add_tag_core(c, &id, "garden"), rec.emitter(&db))
            .unwrap();
        assert_eq!(rec.take(), one(&id));

        write_announced(&db, &ids, |c| crate::commands::tags::add_tag_core(c, &id, "garden"), rec.emitter(&db)).unwrap();
        assert_eq!(rec.take(), vec![], "the tag was already there");

        write_announced(&db, &ids, |c| crate::commands::tags::remove_tag_core(c, &id, &tag.id), rec.emitter(&db))
            .unwrap();
        assert_eq!(rec.take(), one(&id));
    }

    #[test]
    fn v0_36_an_attachment_upload_announces_its_object() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let id = make_object(&v.conn, "image", "p");
        let att = uuid::Uuid::now_v7().to_string();
        let (rel, abs) = crate::commands::attachments::attachment_dest(v.vault_path(), &att, "image/png").unwrap();
        std::fs::write(&abs, b"png").unwrap();
        let ids = [id.clone()];

        write_announced(
            &db,
            &ids,
            |c| crate::commands::attachments::record_attachment(c, &att, &id, &rel, &abs, "image/png"),
            rec.emitter(&db),
        )
        .unwrap();
        assert_eq!(rec.take(), one(&id));

        // The phone retries the same upload: same row, nothing to announce.
        write_announced(
            &db,
            &ids,
            |c| crate::commands::attachments::record_attachment(c, &att, &id, &rel, &abs, "image/png"),
            rec.emitter(&db),
        )
        .unwrap();
        assert_eq!(rec.take(), vec![]);
    }

    #[test]
    fn v0_36_a_phone_restore_announces_and_a_refused_one_does_not() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let id = uuid::Uuid::now_v7().to_string();
        let t = now_ms();
        upsert_object_core(&v.conn, &phone_push(&id, "first", t)).unwrap();
        let version = crate::commands::versions::list_versions_core(&v.conn, &id).unwrap()[0].id.clone();
        upsert_object_core(&v.conn, &phone_push(&id, "second", t + 1)).unwrap();
        let ids = [id.clone()];

        // The phone saw an older row: refused (409), nothing announced.
        write_announced(&db, &ids, |c| handlers::restore_object_version_write(c, &id, &version, 1), rec.emitter(&db))
            .unwrap();
        assert_eq!(rec.take(), vec![]);

        write_announced(
            &db,
            &ids,
            |c| handlers::restore_object_version_write(c, &id, &version, t + 1),
            rec.emitter(&db),
        )
        .unwrap();
        assert_eq!(rec.take(), one(&id));
    }

    #[test]
    fn v0_36_an_insight_approval_announces_the_objects_it_names() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let a = make_object(&v.conn, "note", "a");
        let b = make_object(&v.conn, "note", "b");
        let insight = uuid::Uuid::now_v7().to_string();
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) VALUES (?1, 'relationship_suggestion', ?2, ?1, 'pending', 1)",
                rusqlite::params![
                    insight,
                    serde_json::json!({ "from": a, "to": b, "type": "relatedTo" }).to_string()
                ],
            )
            .unwrap();

        write_announced_with(
            &db,
            |c| insight_object_ids(c, &insight),
            |c| crate::insights::actions::approve_core(c, &insight, &Default::default()),
            rec.emitter(&db),
        )
        .unwrap();
        let events = rec.take();
        assert_eq!(events.len(), 1);
        let mut got = events[0].0.ids.clone();
        got.sort();
        let mut want = vec![a, b];
        want.sort();
        assert_eq!(got, want);
        assert!(events[0].1, "announced after the guard was released");
    }

    #[test]
    fn v0_36_a_failed_write_announces_nothing() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let ids = ["no-such-object".to_string()];
        let r = write_announced(
            &db,
            &ids,
            |c| crate::commands::tags::remove_tag_core(c, "no-such-object", "no-such-tag").and(Err::<(), _>("boom".to_string())),
            rec.emitter(&db),
        );
        assert!(r.is_err());
        assert_eq!(rec.take(), vec![]);
    }

    /// v0.36 review (P3-1): a write that commits and then fails a later step still
    /// announces what landed — the phone's retry is identical and would announce nothing.
    #[test]
    fn v0_36_a_write_that_commits_then_fails_still_announces() {
        let v = TestVault::new();
        let db = shared_db(&v);
        let rec = Recorder::new();
        let id = make_object(&v.conn, "note", "n");
        let ids = [id.clone()];
        let r = write_announced(
            &db,
            &ids,
            |c| {
                crate::commands::tags::add_tag_core(c, &id, "garden")?;
                Err::<(), String>("a later step failed".to_string())
            },
            rec.emitter(&db),
        );
        assert_eq!(r, Err("a later step failed".to_string()));
        assert_eq!(rec.take(), one(&id));
    }

    /// v0.36 review (P3-4): a Sync that only embedded draws nothing new.
    #[test]
    fn v0_36_a_sync_that_only_embedded_announces_nothing() {
        let summary = |embedded: usize, filed: usize| crate::sync::SyncSummary {
            embedded,
            filed,
            new_clusters: 0,
            loose: 3,
            pinned_untouched: 1,
            awaiting_embedding: 2,
            named: 0,
            tagged: 0,
            generative_skipped: true,
            collections_cleaned: 0,
        };
        assert!(!sync_changed_objects(&summary(5, 0)));
        assert!(sync_changed_objects(&summary(0, 1)));
    }

    /// No route forgets: every write route on the authenticated router (POST, PATCH, PUT,
    /// DELETE) goes through this module, unless it is listed here with why it changes no
    /// Object. A new write route fails this until it is announced or listed.
    #[test]
    fn v0_36_every_phone_write_route_announces_or_is_listed() {
        // v0.36 review (P2-4): checked on the files as they are and as a Windows checkout
        // (`core.autocrlf`) writes them, with CRLF line ends.
        let router = include_str!("mod.rs");
        let handlers_src = include_str!("handlers.rs");
        let crlf = |s: &str| s.replace("\r\n", "\n").replace('\n', "\r\n");
        check_write_routes(router, handlers_src);
        check_write_routes(&crlf(router), &crlf(handlers_src));
    }

    fn check_write_routes(router: &str, handlers_src: &str) {
        const NOT_OBJECT_WRITES: &[(&str, &str)] = &[
            ("dismiss_insight", "marks an insight dismissed; no Object changes; emits insights-changed"),
            ("sync_report", "the phone's own queue counts"),
            ("revoke_self", "a device row"),
            ("set_transcription_mode", "config.json; emits settings-changed"),
            ("set_partial_accept_after", "config.json (v0.37); emits settings-changed"),
            (
                "put_romanize_overrides",
                "romanize_overrides (v0.37.1 round 3; round 6 deletes); no transcript is re-derived",
            ),
            (
                "set_hindi_script",
                "config.json (v0.37.1); re-derives transcripts on this desktop with no clock moved; emits settings-changed",
            ),
        ];
        let router = router.replace("\r\n", "\n");
        let handlers_src = handlers_src.replace("\r\n", "\n");
        let (router, handlers_src) = (router.as_str(), handlers_src.as_str());
        let start = router.find("fn authenticated(").expect("authenticated() router");
        let body = &router[start..];
        let end = body.find("\n}\n").unwrap();
        let body = &body[..end];
        let mut writes = Vec::new();
        for method in ["post(handlers::", "patch(handlers::", "put(handlers::", "delete(handlers::"] {
            let mut rest = body;
            while let Some(i) = rest.find(method) {
                let after = &rest[i + method.len()..];
                let name: String = after.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
                writes.push(name);
                rest = after;
            }
        }
        assert!(writes.len() >= 8, "found the write routes: {writes:?}");
        for name in writes {
            if NOT_OBJECT_WRITES.iter().any(|(n, _)| *n == name) {
                continue;
            }
            let sig = format!("pub(crate) async fn {name}(");
            let at = handlers_src.find(&sig).unwrap_or_else(|| panic!("handler {name} not found"));
            let rest = &handlers_src[at + sig.len()..];
            let fn_body = &rest[..rest.find("\npub(crate) ").unwrap_or(rest.len())];
            let code: String = fn_body
                .lines()
                .filter(|l| !l.trim_start().starts_with("//"))
                .collect::<Vec<_>>()
                .join("\n");
            assert!(
                code.contains("announce::"),
                "the write route `{name}` must announce through server::announce (or be listed with a reason)"
            );
        }
    }
}
