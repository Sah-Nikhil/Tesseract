//! v0.42: the whole Vault as one read, for the desktop's Graph view.
//!
//! `list_relationships_core` answers for one Object, so calling it per point would cost a
//! query and an IPC round trip each. This reads everything in a fixed number of statements,
//! whatever the Vault's size, and returns ids and names only: no bodies, drawing scenes,
//! file bytes or embeddings.

use crate::commands::canvas::inbox_id;
use crate::vault::AppState;
use rusqlite::Connection;
use serde::Serialize;
use std::collections::HashMap;
use tauri::State;

/// The longest name sent, in UTF-16 units: `titleFor` cuts a Note's at the same length. The
/// other types are cut too, so one pasted `data:` link can't make the graph heavy.
const LABEL_MAX: usize = 240;

/// Mirrors `VaultGraph` in `apps/desktop/src/lib/api.ts`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultGraph {
    pub inbox_id: Option<String>,
    pub objects: Vec<GraphObject>,
    pub collections: Vec<GraphCollection>,
    pub relationships: Vec<GraphRelationship>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphObject {
    pub id: String,
    pub r#type: String,
    pub label: String,
    pub canvas_id: Option<String>,
    pub primary_collection_id: Option<String>,
    /// The surface this Object hosts (`object_ext_canvas`), for a Custom Canvas.
    pub hosted_canvas_id: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct GraphCollection {
    pub id: String,
    pub name: String,
}

/// A stored `relationships` row, without the peer summary `Relationship` carries.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphRelationship {
    pub id: String,
    pub from_object_id: String,
    pub to_object_id: String,
    pub r#type: String,
    pub origin: String,
    pub created_at: i64,
}

/// An Object as read, before its name is worked out.
struct Header {
    id: String,
    r#type: String,
    title: Option<String>,
    ai_title: Option<String>,
    content: Option<String>,
    content_format: String,
    canvas_id: Option<String>,
    primary_collection_id: Option<String>,
    hosted_canvas_id: Option<String>,
}

/// What one read transaction returned. Turning it into a `VaultGraph` parses every Note's
/// body, so that happens after the database lock is released.
pub(crate) struct Snapshot {
    inbox_id: Option<String>,
    headers: Vec<Header>,
    /// Object id -> its first attachment's stored path, for Objects named after their file.
    files: HashMap<String, String>,
    collections: Vec<GraphCollection>,
    relationships: Vec<GraphRelationship>,
}

/// Five statements in one deferred transaction that is never committed: it only reads.
/// `inbox_id`, never `ensure_inbox`, which writes.
pub(crate) fn read_snapshot(conn: &Connection) -> rusqlite::Result<Snapshot> {
    let tx = conn.unchecked_transaction()?;
    let inbox_id = inbox_id(&tx)?;

    // Only a Note or a Bookmark is named after its content.
    let headers = tx
        .prepare(
            "SELECT o.id, o.type, o.title, o.ai_title, \
             CASE WHEN o.type IN ('note', 'bookmark') THEN o.content END, \
             o.content_format, o.canvas_id, o.primary_collection_id, x.canvas_id \
             FROM objects o LEFT JOIN object_ext_canvas x ON x.object_id = o.id \
             WHERE o.deleted_at IS NULL ORDER BY o.id",
        )?
        .query_map([], |r| {
            Ok(Header {
                id: r.get(0)?,
                r#type: r.get(1)?,
                title: r.get(2)?,
                ai_title: r.get(3)?,
                content: r.get(4)?,
                content_format: r.get(5)?,
                canvas_id: r.get(6)?,
                primary_collection_id: r.get(7)?,
                hosted_canvas_id: r.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    // The card's attachment (`list_canvas_objects_core`): the oldest, never a drawing's
    // picture or photos. One pass, because `attachments` has no index on `object_id` alone.
    let mut files = HashMap::new();
    let mut stmt = tx.prepare(
        "SELECT a.object_id, a.file_path FROM attachments a JOIN objects o ON o.id = a.object_id \
         WHERE o.deleted_at IS NULL AND o.type NOT IN ('note', 'bookmark', 'voice_memo') \
         AND COALESCE(o.title, '') = '' AND COALESCE(o.ai_title, '') = '' \
         AND a.rendered_from IS NULL AND a.drawing_file_id IS NULL \
         ORDER BY a.created_at, a.rowid",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        files.entry(r.get(0)?).or_insert(r.get(1)?);
    }
    drop(rows);
    drop(stmt);

    let collections = tx
        .prepare("SELECT id, name FROM collections ORDER BY name COLLATE NOCASE, id")?
        .query_map([], |r| Ok(GraphCollection { id: r.get(0)?, name: r.get(1)? }))?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let relationships = tx
        .prepare(
            "SELECT r.id, r.from_object_id, r.to_object_id, r.type, r.origin, r.created_at \
             FROM relationships r \
             JOIN objects f ON f.id = r.from_object_id \
             JOIN objects t ON t.id = r.to_object_id \
             WHERE f.deleted_at IS NULL AND t.deleted_at IS NULL ORDER BY r.id",
        )?
        .query_map([], |r| {
            Ok(GraphRelationship {
                id: r.get(0)?,
                from_object_id: r.get(1)?,
                to_object_id: r.get(2)?,
                r#type: r.get(3)?,
                origin: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(Snapshot { inbox_id, headers, files, collections, relationships })
}

impl Snapshot {
    pub(crate) fn into_graph(self) -> VaultGraph {
        let files = self.files;
        let objects = self
            .headers
            .into_iter()
            .map(|h| GraphObject {
                label: label_for(&h, files.get(&h.id).map(String::as_str)),
                id: h.id,
                r#type: h.r#type,
                canvas_id: h.canvas_id,
                primary_collection_id: h.primary_collection_id,
                hosted_canvas_id: h.hosted_canvas_id,
            })
            .collect();
        VaultGraph {
            inbox_id: self.inbox_id,
            objects,
            collections: self.collections,
            relationships: self.relationships,
        }
    }
}

/// `(async)` runs it off the window's thread: a large Vault takes long enough to notice.
#[tauri::command(async)]
pub fn vault_graph(state: State<AppState>) -> Result<VaultGraph, String> {
    let snapshot = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        read_snapshot(conn).map_err(|e| e.to_string())?
    };
    Ok(snapshot.into_graph())
}

// --- Names -------------------------------------------------------------------
//
// A port of the desktop's `titleFor` (`lib/objectTitle.ts`) and the parts of `lib/tiptap.ts`
// it uses, so a point has the same name as its card without its body crossing IPC. Change
// them together: `fixtures/graph-labels.json` holds the cases.

fn label_for(h: &Header, file_path: Option<&str>) -> String {
    let named = || [&h.title, &h.ai_title].into_iter().flatten().find(|s| !s.is_empty()).cloned();
    let content = h.content.as_deref().unwrap_or("");
    let name = match h.r#type.as_str() {
        "note" => Some(first_block(content, &h.content_format)),
        "bookmark" => named().or_else(|| Some(content.to_string())),
        // Never its file name, which is the attachment's id (ADR-0041).
        "voice_memo" => named(),
        _ => named().or_else(|| file_path.and_then(|p| p.rsplit(['/', '\\']).next()).map(str::to_string)),
    };
    match name {
        Some(n) if !n.is_empty() => cap_with_ellipsis(&n, LABEL_MAX),
        _ => untitled_label(&h.r#type),
    }
}

/// `UNTITLED_LABEL` (`packages/shared/src/untitled.ts`).
fn untitled_label(ty: &str) -> String {
    match ty {
        "note" => "New note",
        "voice_memo" => "Voice memo",
        "pdf" => "PDF",
        "image" => "Image",
        "video" => "Video",
        "bookmark" => "Bookmark",
        "website" => "Website",
        "canvas_drawing" => "Drawing",
        "task" => "Task",
        "project" => "Project",
        "contact" => "Contact",
        "idea" => "Idea",
        "code_snippet" => "Code snippet",
        "research_paper" => "Research paper",
        "custom_canvas" => "Canvas",
        other => return other.replace('_', " "),
    }
    .to_string()
}

/// JavaScript's `\s` and `trim()`: Unicode white space, plus the BOM, less U+0085.
fn js_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

/// `capWithEllipsis`: `max` counts UTF-16 units, as `String.length` does.
fn cap_with_ellipsis(s: &str, max: usize) -> String {
    if s.encode_utf16().count() <= max {
        return s.to_string();
    }
    let mut units = 0;
    let end = s
        .char_indices()
        .find(|(_, c)| {
            units += c.len_utf16();
            units > max - 1
        })
        .map_or(s.len(), |(i, _)| i);
    format!("{}…", s[..end].trim_end_matches(js_space))
}

/// `contentBlocks(raw, format)[0]`: the first block with any text in it.
fn first_block(raw: &str, format: &str) -> String {
    if format == "markdown" {
        return raw.split('\n').map(strip_markdown_line).find(|l| !l.is_empty()).unwrap_or_default();
    }
    let plain = || raw.trim_matches(js_space).to_string();
    match serde_json::from_str::<serde_json::Value>(raw) {
        Ok(doc) if doc["type"] == "doc" => doc["content"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|block| {
                let mut text = String::new();
                block_text(block, &mut text);
                text.trim_matches(js_space).to_string()
            })
            .find(|t| !t.is_empty())
            .unwrap_or_default(),
        // serde refuses some JSON a browser reads (nesting past 128 levels). Better an
        // untitled Note than a point named with raw JSON.
        Err(_) if raw.starts_with("{\"type\":\"doc\"") => String::new(),
        _ => plain(),
    }
}

/// `blockText`: the text nodes only. A wikilink chip carries its name in an attribute.
fn block_text(node: &serde_json::Value, out: &mut String) {
    if node["type"] == "text" {
        out.push_str(node["text"].as_str().unwrap_or(""));
    } else if let Some(children) = node["content"].as_array() {
        for child in children {
            block_text(child, out);
        }
    }
}

/// `stripMarkdownLine`, one step per regex and in the same order.
fn strip_markdown_line(line: &str) -> String {
    // /^#{1,6}\s+/
    let hashes = line.bytes().take_while(|b| *b == b'#').count();
    let mut s = if (1..=6).contains(&hashes) { after_spaces(&line[hashes..]).unwrap_or(line) } else { line };
    // /^>\s?/
    if let Some(rest) = s.strip_prefix('>') {
        s = rest.strip_prefix(js_space).unwrap_or(rest);
    }
    // /^[-*+]\s+(\[[ xX]\]\s+)?/
    if let Some(rest) = s.strip_prefix(['-', '*', '+']).and_then(after_spaces) {
        s = ["[ ]", "[x]", "[X]"]
            .iter()
            .find_map(|tick| rest.strip_prefix(tick))
            .and_then(after_spaces)
            .unwrap_or(rest);
    }
    // /^\d+\.\s+/
    let digits = s.bytes().take_while(u8::is_ascii_digit).count();
    if digits > 0 {
        s = s[digits..].strip_prefix('.').and_then(after_spaces).unwrap_or(s);
    }
    // /^```.*$/ — `.` stops at a line terminator, so a CRLF fence isn't matched.
    if s.starts_with("```") && !s.contains(['\r', '\u{2028}', '\u{2029}']) {
        return String::new();
    }
    let s = replace_all(s, match_wikilink);
    let s = replace_all(&s, |s| s.strip_prefix('!').and_then(match_link).map(|(label, len)| (label, len + 1)));
    let s = replace_all(&s, match_link);
    s.replace(['*', '_', '~', '`'], "").trim_matches(js_space).to_string()
}

/// `\s+` at the start of `s`: what follows it, or `None` with no space there.
fn after_spaces(s: &str) -> Option<&str> {
    let rest = s.trim_start_matches(js_space);
    (rest.len() < s.len()).then_some(rest)
}

/// Replace every match with its label. `at` answers for a match starting exactly at the
/// front of what it is given: the label and the match's length in bytes.
fn replace_all(input: &str, at: impl Fn(&str) -> Option<(&str, usize)>) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(c) = rest.chars().next() {
        // Every pattern starts with one of these.
        let found = if matches!(c, '[' | '!') { at(rest) } else { None };
        match found {
            Some((label, len)) => {
                out.push_str(label);
                rest = &rest[len..];
            }
            None => {
                out.push(c);
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    out
}

/// `[[tsr:<id>|<label>]]`
fn match_wikilink(s: &str) -> Option<(&str, usize)> {
    let body = s.strip_prefix("[[tsr:")?;
    let bar = body.find(['|', ']']).filter(|&i| i > 0 && body.as_bytes()[i] == b'|')?;
    let after = &body[bar + 1..];
    let end = after.find(']')?;
    after[end..].starts_with("]]").then(|| (&after[..end], "[[tsr:".len() + bar + 1 + end + 2))
}

/// `[<label>](<target>)`
fn match_link(s: &str) -> Option<(&str, usize)> {
    let body = s.strip_prefix('[')?;
    let end = body.find(']')?;
    let target = body[end + 1..].strip_prefix('(')?;
    let close = target.find(')')?;
    Some((&body[..end], 1 + end + 2 + close + 1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::canvas::{create_custom_canvas_core, ensure_inbox};
    use crate::commands::objects::list_objects_core;
    use crate::commands::relationships::{create_relationship_core, list_relationships_core};
    use crate::test_support::{make_note, make_object, TestVault};
    use rusqlite::params;
    use std::collections::BTreeSet;

    fn graph(v: &TestVault) -> VaultGraph {
        read_snapshot(&v.conn).unwrap().into_graph()
    }

    fn object<'a>(g: &'a VaultGraph, id: &str) -> &'a GraphObject {
        g.objects.iter().find(|o| o.id == id).unwrap_or_else(|| panic!("{id} is missing"))
    }

    fn collection(v: &TestVault, id: &str, name: &str) {
        v.conn
            .execute(
                "INSERT INTO collections (id, name, created_by, created_at) VALUES (?1, ?2, 'user', 0)",
                params![id, name],
            )
            .unwrap();
    }

    fn trash(v: &TestVault, id: &str) {
        v.conn.execute("UPDATE objects SET deleted_at = 1 WHERE id = ?1", [id]).unwrap();
    }

    /// The shared corpus: `lib/vaultGraph.test.ts` runs the same cases through `titleFor`.
    #[test]
    fn v0_42_graph_labels_match_title_for() {
        let corpus: serde_json::Value =
            serde_json::from_str(include_str!("../../fixtures/graph-labels.json")).unwrap();
        let cases = corpus["cases"].as_array().unwrap();
        assert!(cases.len() > 40);
        for c in cases {
            let text = |key: &str| c[key].as_str().map(str::to_string);
            let header = Header {
                id: String::new(),
                r#type: text("type").unwrap(),
                title: text("title"),
                ai_title: text("aiTitle"),
                content: text("content"),
                content_format: text("contentFormat").unwrap(),
                canvas_id: None,
                primary_collection_id: None,
                hosted_canvas_id: None,
            };
            assert_eq!(label_for(&header, c["attachmentPath"].as_str()), c["label"], "{}", c["name"]);
        }
    }

    /// Names that can be any length are cut, and a doc serde can't read isn't shown as JSON.
    #[test]
    fn v0_42_graph_labels_stay_short_and_readable() {
        let v = TestVault::new();
        let long = make_object(&v.conn, "bookmark", &"x".repeat(5000));
        let deep = format!("{{\"type\":\"doc\",\"content\":{}{}}}", "[".repeat(300), "]".repeat(300));
        let nested = make_note(&v.conn, "Nested", &deep);
        let g = graph(&v);
        assert_eq!(object(&g, &long).label.encode_utf16().count(), LABEL_MAX);
        assert_eq!(object(&g, &nested).label, "New note");
    }

    /// A Vault with one of everything the graph has to place: a nested Custom Canvas, an
    /// unfiled and unplaced Note, an empty Collection, a Tag named like a Collection, a
    /// trashed Object, a reversed pair, two types between one pair, and a pending Insight.
    #[test]
    fn v0_42_vault_graph_matches_the_screens_it_draws() {
        let v = TestVault::new();
        let inbox = ensure_inbox(&v.conn).unwrap();
        let studio = create_custom_canvas_core(&v.conn, "Studio", &inbox, 0.0, 0.0).unwrap().object.id;
        let surface = |id: &str| -> String {
            v.conn
                .query_row("SELECT canvas_id FROM object_ext_canvas WHERE object_id = ?1", [id], |r| r.get(0))
                .unwrap()
        };
        let studio_surface = surface(&studio);
        let nook = create_custom_canvas_core(&v.conn, "Nook", &studio_surface, 0.0, 0.0).unwrap().object.id;
        collection(&v, "col-e", "Ergonomics");
        collection(&v, "col-empty", "empty");
        v.conn.execute("INSERT INTO tags (id, name) VALUES ('t1', 'Ergonomics')", []).unwrap();

        let desk = make_note(&v.conn, "stale", "Desk height");
        v.conn
            .execute(
                "UPDATE objects SET canvas_id = ?1, primary_collection_id = 'col-e' WHERE id = ?2",
                params![studio_surface, desk],
            )
            .unwrap();
        let loose = make_note(&v.conn, "", "Unlinked");
        v.conn.execute("INSERT INTO object_tags (object_id, tag_id, source) VALUES (?1, 't1', 'user')", [&loose]).unwrap();
        let pdf = make_object(&v.conn, "pdf", "");
        for (id, path, at) in [("a2", "attachments/later.pdf", 2), ("a1", "attachments/Chair.pdf", 1)] {
            v.conn
                .execute(
                    "INSERT INTO attachments (id, object_id, file_path, created_at) VALUES (?1, ?2, ?3, ?4)",
                    params![id, pdf, path, at],
                )
                .unwrap();
        }
        let gone = make_object(&v.conn, "note", "Gone");
        for (from, to, ty) in [
            (&desk, &pdf, "mentions"),
            (&desk, &pdf, "relatedTo"),
            (&pdf, &desk, "mentions"),
            (&desk, &gone, "relatedTo"),
            (&gone, &pdf, "relatedTo"),
            (&studio, &desk, "partOf"),
        ] {
            create_relationship_core(&v.conn, from, to, ty, "manual_picker").unwrap();
        }
        trash(&v, &gone);
        v.conn
            .execute(
                "INSERT INTO insights (id, kind, payload, dedupe_key, status, created_at) \
                 VALUES ('i1', 'relationship_suggestion', ?1, 'k', 'pending', 0)",
                [format!("{{\"from\":\"{loose}\",\"to\":\"{pdf}\"}}")],
            )
            .unwrap();

        let g = graph(&v);
        assert_eq!(g.inbox_id.as_deref(), Some(inbox.as_str()));
        let ids: BTreeSet<_> = g.objects.iter().map(|o| o.id.clone()).collect();
        let listed: BTreeSet<_> = list_objects_core(&v.conn, None).unwrap().into_iter().map(|o| o.id).collect();
        assert_eq!(ids, listed);
        assert_eq!(g.objects.len(), ids.len(), "one point per Object");

        assert_eq!(object(&g, &studio).hosted_canvas_id.as_deref(), Some(studio_surface.as_str()));
        assert_eq!(object(&g, &studio).canvas_id.as_deref(), Some(inbox.as_str()));
        assert_eq!(object(&g, &nook).canvas_id.as_deref(), Some(studio_surface.as_str()));
        assert_eq!(object(&g, &nook).hosted_canvas_id, Some(surface(&nook)));
        let d = object(&g, &desk);
        assert_eq!((d.label.as_str(), d.primary_collection_id.as_deref()), ("Desk height", Some("col-e")));
        assert_eq!(d.canvas_id.as_deref(), Some(studio_surface.as_str()));
        assert_eq!(object(&g, &loose).primary_collection_id, None, "a Tag is not a membership");
        assert_eq!(object(&g, &pdf).label, "Chair.pdf", "the first attachment, as its card shows");
        let names: Vec<_> = g.collections.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(names, ["empty", "Ergonomics"]);

        // The same rows the Inspector lists, each once.
        assert_eq!(g.relationships.len(), 4);
        for id in &ids {
            let list = list_relationships_core(&v.conn, id).unwrap();
            let want: BTreeSet<_> = list.outgoing.into_iter().chain(list.incoming).map(|r| r.id).collect();
            let got: BTreeSet<_> = g
                .relationships
                .iter()
                .filter(|r| &r.from_object_id == id || &r.to_object_id == id)
                .map(|r| r.id.clone())
                .collect();
            assert_eq!(got, want, "Relationships of {id}");
        }
    }

    /// The shape `lib/api.ts` declares, and nothing heavier.
    #[test]
    fn v0_42_vault_graph_json_has_exactly_the_declared_fields() {
        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        collection(&v, "c", "C");
        let a = make_note(&v.conn, "", &format!("Title\n{}", "body ".repeat(50_000)));
        v.conn.execute("UPDATE objects SET content_format = 'markdown' WHERE id = ?1", [&a]).unwrap();
        let b = make_object(&v.conn, "canvas_drawing", "Sketch");
        v.conn.execute("UPDATE objects SET content = ?1 WHERE id = ?2", params!["[]".repeat(50_000), b]).unwrap();
        create_relationship_core(&v.conn, &a, &b, "relatedTo", "manual_picker").unwrap();

        let json = serde_json::to_value(graph(&v)).unwrap();
        let keys = |value: &serde_json::Value| -> BTreeSet<String> { value.as_object().unwrap().keys().cloned().collect() };
        let set = |names: &[&str]| -> BTreeSet<String> { names.iter().map(|s| s.to_string()).collect() };
        assert_eq!(keys(&json), set(&["inboxId", "objects", "collections", "relationships"]));
        assert_eq!(
            keys(&json["objects"][0]),
            set(&["id", "type", "label", "canvasId", "primaryCollectionId", "hostedCanvasId"])
        );
        assert_eq!(keys(&json["collections"][0]), set(&["id", "name"]));
        assert_eq!(
            keys(&json["relationships"][0]),
            set(&["id", "fromObjectId", "toObjectId", "type", "origin", "createdAt"])
        );
        assert!(json.to_string().len() < 2_000, "no bodies or scenes in the graph");
    }

    /// Reading a Vault whose Inbox was never opened doesn't create it, or change anything.
    #[test]
    fn v0_42_reading_the_graph_writes_nothing() {
        let v = TestVault::new();
        make_note(&v.conn, "", "Unplaced");
        let changes = v.conn.total_changes();
        let g = graph(&v);
        assert_eq!(g.inbox_id, None);
        assert_eq!((g.objects.len(), g.objects[0].canvas_id.as_deref()), (1, None));
        assert_eq!(v.conn.total_changes(), changes);
        assert!(v.conn.is_autocommit(), "the read transaction must be closed");
        let canvases: i64 = v.conn.query_row("SELECT COUNT(*) FROM canvases", [], |r| r.get(0)).unwrap();
        assert_eq!(canvases, 0);
        // It also works where writing is refused outright.
        v.conn.pragma_update(None, "query_only", "ON").unwrap();
        assert_eq!(graph(&v).objects.len(), 1);
    }

    /// The number of SQL statements doesn't grow with the Vault.
    #[test]
    fn v0_42_vault_graph_runs_a_fixed_number_of_statements() {
        use rusqlite::ffi;
        use std::os::raw::{c_int, c_uint, c_void};

        unsafe extern "C" fn count(_: c_uint, counter: *mut c_void, _: *mut c_void, _: *mut c_void) -> c_int {
            // SAFETY: `counter` is the `statements` value below, alive until tracing is off.
            unsafe { *counter.cast::<usize>() += 1 };
            0
        }
        fn statements(v: &TestVault) -> usize {
            let mut statements = 0usize;
            // SAFETY: the connection outlives both calls, the callback runs only inside
            // `graph`, on this thread, and tracing is off before `statements` is read.
            unsafe {
                let db = v.conn.handle();
                ffi::sqlite3_trace_v2(db, ffi::SQLITE_TRACE_STMT as c_uint, Some(count), (&raw mut statements).cast());
                graph(v);
                ffi::sqlite3_trace_v2(db, 0, None, std::ptr::null_mut());
            }
            statements
        }

        let v = TestVault::new();
        ensure_inbox(&v.conn).unwrap();
        let empty = statements(&v);
        assert!(empty >= 5, "the trace counted {empty}");
        let ids: Vec<String> = (0..60).map(|i| make_object(&v.conn, "pdf", &format!("P{i}"))).collect();
        for pair in ids.windows(2) {
            create_relationship_core(&v.conn, &pair[0], &pair[1], "relatedTo", "manual_picker").unwrap();
        }
        assert_eq!(statements(&v), empty);
    }
}
