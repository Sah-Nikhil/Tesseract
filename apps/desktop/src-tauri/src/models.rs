use serde::{Deserialize, Deserializer, Serialize};

/// A field that can be absent (`None`, via `#[serde(default)]`), explicitly `null`
/// (`Some(None)`) or set (`Some(Some(v))`). Pair it with `#[serde(default)]`: serde only
/// calls this when the key is present.
fn double_option<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// v0.31.31 (ADR-0054): one Whisper segment of a memo's transcript, in milliseconds
/// from the start of the recording. Mirrors `@tesseract/shared` `TranscriptSegment`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptSegment {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

/// Mirrors `@tesseract/shared` `TesseractObject`. snake_case in Rust/SQL,
/// camelCase over IPC (D8).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TesseractObject {
    pub id: String,
    pub r#type: String,
    pub title: Option<String>,
    pub ai_title: Option<String>,
    pub ai_summary: Option<String>,
    pub content: Option<String>,
    pub source: String,
    pub created_at: i64,
    pub modified_at: i64,
    pub primary_collection_id: Option<String>,
    pub pinned: bool,
    pub list_pinned: bool,
    /// v0.19.1 (ADR-0023): the user pinned this card inside its Collection box, so
    /// the box holds its position and sizes around it instead of flowing it into the
    /// grid. Set only by `set_pinned`; cleared by any membership write.
    pub box_placed: bool,
    /// v0.19.4 (ADR-0024): the user put this Object in its Primary Collection by
    /// hand. Sync must not change its `primary_collection_id` — but unlike `pinned`
    /// that is the *only* thing it stops. Cleared the moment the Object leaves the
    /// Collection, which is what hands it back to Sync.
    pub filed_by_user: bool,
    pub canvas_id: Option<String>,
    pub canvas_x: Option<f64>,
    pub canvas_y: Option<f64>,
    pub deleted_at: Option<i64>,
    pub ai_enriched_by: Option<String>,
    /// v0.13, ADR-0016: 'tiptap' (default) | 'markdown'. Fixed at creation — never
    /// patched (see `ObjectPatch`, which deliberately omits it).
    pub content_format: String,
    /// v0.16.1: recorded length in ms, set by the phone on a Voice Memo capture.
    /// `None` for every other Object Type (and for memos captured before the
    /// column existed — no backfill, see `0006_duration.sql`).
    pub duration_ms: Option<i64>,
    /// v0.31.10 (ADR-0049): who made a voice memo's transcript — `'mobile_draft'`
    /// (the phone's short-window draft, which the desktop replaces), `'desktop'`,
    /// `'user'` (reserved) or `None` (final). Serialised as `null` when unset, on
    /// every read path, so the phone can drop its "Draft" label when it pulls.
    /// v0.31.11 (ADR-0050): also `'desktop_pending'`, a memo the phone captured in
    /// `desktop` mode and left for the desktop to transcribe.
    pub transcript_by: Option<String>,
    /// v0.31.31 (ADR-0054): a voice memo's Whisper segments (`objects.transcript_segments`,
    /// JSON in the column, an array over IPC and the pull). `None` when there are none:
    /// an edited transcript, an older memo the timing job hasn't reached, any other type.
    pub transcript_segments: Option<Vec<TranscriptSegment>>,
    /// v0.37.2: why the desktop could not transcribe this voice memo
    /// (`objects.desktop_transcribe_error`, migration 0035): the reason of its newest
    /// `transcribe` job while that job has failed for good, else `None`. Serialised as `null`
    /// when unset, on every read path, so a phone waiting on the desktop learns of the failure
    /// and of its end. Desktop-owned: `IncomingObject` has no such field, so a push never
    /// writes it (`jobs::refresh_desktop_transcribe_error` is its only writer).
    pub desktop_transcribe_error: Option<String>,
    /// v0.37 (review of 2026-12-09, N-a): the version of a `'user'` transcript's words
    /// (`objects.phone_transcript_at`), attached only for a voice memo whose transcript is the
    /// user's, by the sync pull and the push answer (`transcript_versions_for_objects`). Absent
    /// from the wire otherwise, so every other payload is unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_version: Option<i64>,
    /// v0.37.1 (ADR-0060, 2026-12-10): what the recognizer wrote, in its own script
    /// (`objects.transcript_original`), when it held Devanagari. Attached for voice memos by
    /// `fetch_one` (the memo screen tells an edited Hindi transcript by it) and the sync pull
    /// (the phone re-derives its copy from it). Absent otherwise: absent and `null` both mean
    /// "no original", so every other payload is unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    /// Fix round 1 (B1): `Some(None)` serialises as an explicit `null` — "these words have no
    /// original" — which a capable phone acts on; `None` (any other type, and every caller but
    /// these two) leaves the key out.
    pub transcript_original: Option<Option<crate::ai::romanize::TranscriptOriginal>>,
    /// v0.37.1 round 8: `true` when the stored original no longer matches the words (it is kept,
    /// and served as `null`, so nothing derives over the words from it). Absent otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_original_stale: Option<bool>,
    /// v0.37.1 round 4 (ADR-0060, 2026-12-12): the user's kept edit of the transcript
    /// (`objects.transcript_user_edit`) and which of edit and original the memo shows
    /// (`objects.transcript_view`: `null` = the edit, `"original"`). Attached like
    /// `transcript_original` (every voice memo, `null` included, by `fetch_one` and the pull).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_user_edit: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transcript_view: Option<Option<String>>,
    /// v0.15 Part A2: this Object's tags, attached only by the `GET /objects` sync
    /// pull (`list_since_core`'s post-processing pass) — every other caller
    /// (desktop UI list/get/create/update, canvas listing, `with_tags`'s own
    /// separate join) leaves this `None`, not an empty vec, so their JSON output is
    /// byte-identical to before this field existed. `skip_serializing_if` keeps it
    /// out of the wire payload entirely when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tags: Option<Vec<Tag>>,
    /// v0.15 Part A2: `object_ext_task` row, attached only by the sync pull for
    /// `type = 'task'` objects. `None` for every other type/caller.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ext_task: Option<TaskExt>,
    /// v0.15 Part A2: `object_ext_contact` row, attached only by the sync pull for
    /// `type = 'contact'` objects. `None` for every other type/caller.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ext_contact: Option<ContactExt>,
    /// v0.18.2: `object_ext_bookmark` row — the user's own remark about a link.
    ///
    /// Unlike `ext_task`/`ext_contact` above (sync-pull only), this is attached on
    /// **every** read path that renders a bookmark: `fetch_one` (Inspector),
    /// `list_canvas_objects_core` (cards on both canvases) and `list_since_core`
    /// (the phone). v0.17's stress test found the exact bug of an ext field a card
    /// reads but only the sync pull populates — the checkbox that could never draw
    /// ticked. Don't narrow this without checking who renders it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ext_bookmark: Option<BookmarkExt>,
    /// v0.20.2: an absolute path to this Object's image attachment, for list rows
    /// that draw a thumbnail instead of a type glyph (the Folder view's content rows
    /// and its Recent shelf). Image-typed Objects only — `thumbnails_for_objects` is
    /// the single populator and it filters on `mime_type LIKE 'image/%'`.
    ///
    /// Deliberately NOT the same thing as `CanvasObject::attachment_path`: that is
    /// "the primary attachment, whatever it is" and a canvas card uses it to open a
    /// PDF or play audio. This is narrower — "something safe to put in an `<img>`" —
    /// so a list row can never try to render a PDF as a picture.
    ///
    /// `None` from `row_to_object`, like the three ext fields above.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumbnail_path: Option<String>,
}

/// v0.18.2: mirrors `@tesseract/shared`'s `TesseractObject.extBookmark`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookmarkExt {
    pub comment: Option<String>,
    /// v0.40.4: the page's own description and its saved preview picture (an absolute path),
    /// for the Timeline's rows. Attached by `list_timeline` only, and absent from every other
    /// answer, so the phone's pull is unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub picture_path: Option<String>,
}

impl BookmarkExt {
    pub(crate) fn from_comment(comment: Option<String>) -> Self {
        BookmarkExt { comment, page_description: None, picture_path: None }
    }
}

/// v0.15 Part A2: mirrors `@tesseract/shared`'s `TesseractObject.extTask` — the
/// `object_ext_task` row's non-key columns, carried on the sync pull payload so a
/// desktop-created task's status/due date reach the phone (read-only mirror there).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskExt {
    pub status: String,
    pub due_date: Option<i64>,
}

/// v0.15 Part A2: mirrors `@tesseract/shared`'s `TesseractObject.extContact` — the
/// `object_ext_contact` row's non-key columns.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactExt {
    pub email: Option<String>,
    pub phone: Option<String>,
    pub handle: Option<String>,
}

/// Input for `create_object`. The Rust core owns id/timestamps/defaults (D5).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewObject {
    pub r#type: String,
    pub title: Option<String>,
    pub content: Option<String>,
    pub source: String,
    #[serde(default)]
    pub canvas_id: Option<String>, // v0.3: placement when captured on a Canvas
    #[serde(default)]
    pub canvas_x: Option<f64>,
    #[serde(default)]
    pub canvas_y: Option<f64>,
    /// v0.13: per-note format chosen at creation (D-user-3). Missing/omitted ⇒
    /// 'tiptap' — every pre-v0.13 caller (mobile, HTTP) keeps working unchanged.
    #[serde(default)]
    pub content_format: Option<String>,
}

/// Partial update for `update_object`, shared verbatim by the v0.10 `PATCH
/// /objects/:id` HTTP handler (D8/D11) — a missing field is left unchanged either
/// way. `pinned`/`deleted` are additions beyond the original v0.2 IPC shape: the
/// HTTP side needs them (a phone toggling Sync-pin or soft-deleting an Object rides
/// this same field-update path, ADR-0014), and adding them here as `#[serde(default)]`
/// options is backward compatible with the desktop UI, which simply never sends them.
/// `deleted` is a bool, not a raw timestamp — the server always stamps `now_ms()` on
/// delete/restore itself rather than trusting a client-supplied instant (matches D7's
/// "don't trust client clocks for the sync cursor" reasoning).
///
/// v0.31.1: `title` is a double option. Absent means "leave it", `null` means "clear it"
/// (the shared `PatchRequest` contract), a string sets it. A plain `Option<String>` made
/// `null` and absent identical, so clearing a rename in the Inspector or the card's
/// Rename dialog silently kept the old title while the UI said "Title cleared".
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectPatch {
    #[serde(default, deserialize_with = "double_option")]
    pub title: Option<Option<String>>,
    #[serde(default)]
    pub content: Option<String>,
    #[serde(default)]
    pub list_pinned: Option<bool>, // v0.2: pin-to-top of note list (D1) — not the Sync pin
    #[serde(default)]
    pub pinned: Option<bool>, // v0.10: Sync-classification pin (ADR-0002), phone-writable
    #[serde(default)]
    pub deleted: Option<bool>, // v0.10: true = soft-delete now, false = restore (ADR-0014)
}

/// Input for `POST /objects` (v0.10 D8): the phone pushes a fully-formed,
/// client-generated-UUIDv7 Object (e.g. a Capture Stream entry). Upserted by id —
/// a retried identical POST is a no-op, not a duplicate.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IncomingObject {
    pub id: String,
    pub r#type: String,
    pub title: Option<String>,
    pub content: Option<String>,
    pub source: String,
    pub created_at: i64,
    pub modified_at: i64,
    #[serde(default)]
    pub canvas_id: Option<String>,
    #[serde(default)]
    pub canvas_x: Option<f64>,
    #[serde(default)]
    pub canvas_y: Option<f64>,
    // v0.12 D4-D6: the phone's on-device draft (see `@tesseract/shared`'s
    // `IncomingObject` comment for the pinning/precedence rules). All optional —
    // a plain text/photo capture never sets these.
    #[serde(default)]
    pub ai_title: Option<String>,
    #[serde(default)]
    pub ai_summary: Option<String>,
    #[serde(default)]
    pub ai_enriched_by: Option<String>,
    #[serde(default)]
    pub draft_tags: Option<Vec<String>>,
    /// v0.13: mirrors `NewObject.content_format` — absent ⇒ 'tiptap' (mobile never
    /// creates markdown notes this phase, D-user-3's mobile scope).
    #[serde(default)]
    pub content_format: Option<String>,
    /// v0.16.1: recorded length in ms, sent only on a Voice Memo push. Absent for
    /// every other capture type; a `None` never clears a stored value (the upsert
    /// COALESCEs), so an old client that doesn't send it is harmless.
    #[serde(default)]
    pub duration_ms: Option<i64>,
    /// v0.18.2: the user's remark about a link, sent on a Bookmark push from the
    /// phone. Absent for every other capture type. Like `duration_ms` this is
    /// mobile-authored but genuinely cross-platform, so it is in the push
    /// allowlist; the upsert COALESCEs it, so a client that doesn't send it can
    /// never blank a comment written on the desktop.
    #[serde(default)]
    pub comment: Option<String>,
    /// v0.31.10 (ADR-0049): `'mobile_draft'` on a voice memo the phone transcribed
    /// with a shortened Whisper window; absent otherwise (and from older phones).
    /// `upsert_object_core` never lets it, or its `content`, overwrite a stored
    /// `'desktop'`/`'user'` transcript, whatever `modifiedAt` says.
    /// v0.31.11 (ADR-0050): or `'desktop_pending'` on a memo the phone did not
    /// transcribe (`desktop` mode); guarded the same way.
    /// v0.31.31: or `'user'`, a transcript the user edited on the phone.
    #[serde(default)]
    pub transcript_by: Option<String>,
    /// v0.31.31 (ADR-0054): the transcript's segments. Absent (`None`) keeps what the
    /// desktop has; `null` (`Some(None)`) clears them; a list sets them. Applied only
    /// where the push's `content` is applied, and a `'user'` push clears them anyway.
    #[serde(default, deserialize_with = "double_option")]
    pub transcript_segments: Option<Option<Vec<TranscriptSegment>>>,
    /// v0.37 (ADR-0060): the languages the user had chosen on the phone when this voice memo
    /// was captured (codes, `["en","hi"]`). Stored in `objects.speech_languages` and used by
    /// the transcribe job (`ai::transcribe::decode_language`). Absent from older phones and
    /// non-memo pushes; the upsert COALESCEs, so absent never clears a stored value, and a
    /// memo with none decodes in English as before.
    #[serde(default)]
    pub speech_languages: Option<Vec<String>>,
    /// v0.37 (review of 2026-12-09, N-a): when the pushed `'user'` transcript's words were
    /// last edited (the phone's edit, or the desktop version it pulled). Read only with
    /// `transcript_by = 'user'`. Absent from older phones: the whole-row rule applies.
    #[serde(default)]
    pub transcript_version: Option<i64>,
    /// v0.37.1 (ADR-0060, 2026-12-10): the recognizer's own text and lines for a voice memo
    /// whose transcript holds Devanagari (`objects.transcript_original`). Stored wherever the
    /// push's transcript is stored (`KEEP_TRANSCRIPT` keeps the desktop's); absent from a push
    /// that has none, or from an older phone, which clears it, so a stale original can never
    /// re-derive over newer words.
    ///
    /// Fix round 1 (B1): absent and `null` are different. A v0.37.1 phone sends the field on
    /// every voice memo push — the original, or `null` for "the recognizer's words have none"
    /// — and the desktop stores exactly that. Absent is an older phone, which knows nothing of
    /// originals: its push keeps the stored one while its words are still one of the original's
    /// shown forms (a rename, a pin, an echo of the words it pulled), and clears it otherwise.
    #[serde(default, deserialize_with = "double_option")]
    pub transcript_original: Option<Option<crate::ai::romanize::TranscriptOriginal>>,
    /// v0.37.1 round 8: the phone's original no longer matches its words (sent with a `null`
    /// original). This desktop then keeps its own copy, marked stale. Absent = false.
    #[serde(default)]
    pub transcript_original_stale: Option<bool>,
    /// v0.37.1 round 4: the user's kept edit and the memo's view (`null` = the edit,
    /// `"original"`), sent by a v0.37.1 phone on every voice memo push. The edit is stored
    /// wherever the pushed transcript is (`KEEP_TRANSCRIPT` keeps the stored one); `null` or
    /// absent keep the stored edit while the pushed words are still the edit or the original,
    /// and clear it for new words (`incoming_user_edit_column`). The view follows the row's
    /// last-write-wins; absent (an older phone) keeps the stored view on the same words.
    #[serde(default, deserialize_with = "double_option")]
    pub transcript_user_edit: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub transcript_view: Option<Option<String>>,
}

/// Mirrors `@tesseract/shared` `Tombstone` (v0.10, ADR-0014): `GET /tombstones` —
/// the hard-deletes a phone must also apply so a purged Object doesn't resurrect.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tombstone {
    pub object_id: String,
    pub purged_at: i64,
}

/// Mirrors `@tesseract/shared` `Attachment` (v0.2, ADR-0001). An inline Note image
/// is an attachment file + row, never an Object.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub object_id: String,
    pub file_path: String,
    pub mime_type: Option<String>,
    pub extracted_text: Option<String>,
    pub created_at: i64,
}

/// Mirrors `@tesseract/shared` `Canvas` (v0.3).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Canvas {
    pub id: String,
    pub kind: String,
    pub name: Option<String>,
    pub scene_json: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Serialize)]
pub struct CanvasBox {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Mirrors `@tesseract/shared` `Collection` (v0.3).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    pub id: String,
    pub name: String,
    pub created_by: String,
    pub created_at: i64,
    pub canvas_box: Option<CanvasBox>,
    /// v0.19.4 (ADR-0024): may Sync propose tags for Objects filed into this
    /// Collection? Per-Collection override of `VaultConfig.suggest_tags_for_filed`;
    /// both must be on. Defaults true.
    pub suggest_tags: bool,
    /// v0.20: position on the Folder view's Quick Open shelf, or `None` if this
    /// Collection isn't on it. Dense and 0-based among shelf members — see
    /// `0011_quick_open.sql` for why it is deliberately not called "favorite".
    pub quick_open_rank: Option<i64>,
    /// v0.24.9: the user arranges this box; `layout_box` does not. Not called
    /// "pinned" — CONTEXT.md reserves Pinning for Objects and for claims **Sync**
    /// must respect, and this one's audience is the layout engine. See
    /// `0016_box_layout_lock.sql` for what it does and does not stop.
    pub layout_locked: bool,
    /// v0.46 (ADR-0065): the Collection whose box this one's sits inside.
    pub part_of: Option<String>,
}

/// An Object rendered on a Canvas: the row + its primary attachment path (v0.3).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasObject {
    #[serde(flatten)]
    pub object: TesseractObject,
    pub attachment_path: Option<String>,
}

/// v0.17 (ADR-0020): one step of `get_custom_canvas`'s server-computed breadcrumb.
/// `object_id` is `None` for the root — the Inbox has no host Object. Mirrors
/// `@tesseract/shared`'s `CanvasCrumb`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasCrumb {
    pub object_id: Option<String>,
    pub name: String,
}

/// v0.17: everything the CustomCanvas screen needs to render its chrome. The
/// breadcrumb is walked server-side (`objects.canvas_id` → `object_ext_canvas.canvas_id`
/// → `object_id`) so a deep link from Search lands with a correct trail. Mirrors
/// `@tesseract/shared`'s `CustomCanvasView`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomCanvasView {
    pub canvas: Canvas,
    pub host_object: TesseractObject,
    pub breadcrumb: Vec<CanvasCrumb>,
    /// 1 = hosted on the Inbox. Capped at 2 (D13).
    pub depth: i64,
}

/// One bar of an Object-Type histogram — v0.17's Custom Canvas preview
/// (`CanvasPreview::type_counts`) and v0.20's Collection card
/// (`CollectionSummary::type_counts`) both render it as the same TypeIcon+count
/// chip, so it is deliberately one struct rather than two identical ones. Was
/// `CanvasTypeCount` until v0.20; the wire shape is unchanged.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeCount {
    /// `objects.type`. A plain String, not an enum: `0007_custom_canvas.sql`
    /// removed that column's CHECK, and this is display data — a type this build
    /// doesn't know should render as an unknown glyph, not fail the query.
    pub r#type: String,
    pub count: i64,
}

/// v0.17 D5: a Custom Canvas card's live preview, derived at query time and never
/// stored (a cached raster would need invalidating on every child edit). Keyed by
/// the **host Object's** id, not the canvas id — the Inbox only ever has the host
/// Objects in hand (`objects.canvas_id` points at the *parent* canvas).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CanvasPreview {
    pub object_id: String,
    pub child_count: i64,
    pub type_counts: Vec<TypeCount>,
    pub cover_attachment_path: Option<String>,
    pub sample_titles: Vec<String>,
}

/// A minimal summary of a relationship's peer Object (title/ai_title/type), joined
/// in so the Inspector doesn't need a second round trip per row (v0.6).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationshipPeer {
    pub id: String,
    pub title: Option<String>,
    pub ai_title: Option<String>,
    pub r#type: String,
}

/// Mirrors `@tesseract/shared` `Relationship` (v0.6, ADR-0005): a typed edge, one of
/// three manual creation mechanisms (wikilink / picker this phase; canvas arrows
/// deferred, see ADR-0005 "Revision (v0.6)").
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Relationship {
    pub id: String,
    pub from_object_id: String,
    pub to_object_id: String,
    pub r#type: String,
    pub origin: String,
    pub created_at: i64,
    pub peer: RelationshipPeer,
}

/// Outgoing + incoming edges for an Object's Inspector (v0.6). The Backlinks panel
/// required by ROADMAP v0.6 is `incoming` — no separate backlinks-only surface.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationshipList {
    pub outgoing: Vec<Relationship>,
    pub incoming: Vec<Relationship>,
}

/// Mirrors `@tesseract/shared` `Tag` (v0.6 adds manual CRUD; the row existed since
/// v0.1, written only by Sync's tag-suggestion pass until now). `Clone`/`Deserialize`
/// added in v0.15 Part A2 — `TesseractObject.tags: Option<Vec<Tag>>` needs both for
/// `TesseractObject`'s own derives to compile.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tag {
    pub id: String,
    pub name: String,
}

/// v0.8: a tag + its usage count — global (Tag browser) or scoped to one Collection
/// (a folder's tag-subfolder histogram, D1).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub id: String,
    pub name: String,
    pub count: i64,
}

/// v0.8 D1: a Collection plus its member count and tag histogram, shaped for the
/// Folder tree — one row per Collection, its tags become subfolders.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionSummary {
    #[serde(flatten)]
    pub collection: Collection,
    pub member_count: i64,
    pub tags: Vec<TagCount>,
    /// v0.20: the type histogram over the same members `member_count` counts, so
    /// these always sum to it.
    pub type_counts: Vec<TypeCount>,
}

/// v0.8: the whole Folder tree in one round trip — Collections plus the *Unfiled*
/// pseudo-folder's count (`primary_collection_id IS NULL`, D1).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderOverview {
    pub collections: Vec<CollectionSummary>,
    pub unfiled_count: i64,
}

/// v0.8: an Object plus its tags, for folder/tag content lists that show tag chips
/// per row without an extra round trip per card.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectWithTags {
    #[serde(flatten)]
    pub object: TesseractObject,
    pub tags: Vec<Tag>,
}

/// Mirrors `@tesseract/shared` `Insight` (v0.7, ADR-0003). `payload` is opaque JSON
/// here — the frontend discriminates on `kind` (see `docs/plans/v0.7-insights.md` D4-D6
/// for each kind's shape). Detectors are the only writer (`insights/scan.rs`); approve/
/// dismiss (`insights/actions.rs`) are the only code that flips `status`.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Insight {
    pub id: String,
    pub kind: String,
    pub payload: serde_json::Value,
    pub dedupe_key: String,
    pub status: String,
    pub created_at: i64,
}

/// Input for `approve_insight`. Which fields matter depends on the insight's kind:
/// `duplicate` reads `action` ('link' | 'merge') + `survivor_id` (merge only);
/// `relationship_suggestion` reads `type` (defaults to the payload's `suggestedType`);
/// `tag_duplicate` reads `survivor_id` (defaults to the payload's `defaultSurvivorId`).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApproveOptions {
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub survivor_id: Option<String>,
    #[serde(default)]
    pub r#type: Option<String>,
}
