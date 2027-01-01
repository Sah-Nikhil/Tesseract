use crate::commands::objects::now_ms;
use crate::models::Attachment;
use crate::vault::AppState;
use rusqlite::{params, Connection};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_opener::OpenerExt;
use uuid::Uuid;

/// A Content-Type without its parameters, lowercased: `audio/ogg; codecs=opus` →
/// `audio/ogg`. WhatsApp labels every shared voice note that way, and the parameters
/// fell through `ext_for_mime` into the file extension, where the path check refused
/// them (400 on every upload, 2026-12-05). Empty when nothing is left.
pub(crate) fn bare_mime(mime: &str) -> String {
    mime.split(';').next().unwrap_or("").trim().to_ascii_lowercase()
}

/// The type a phone upload is stored under: [`bare_mime`], with `application/ogg` read
/// as `audio/ogg`. Some apps label an Ogg Opus voice note `application/ogg`, and the
/// phone files those as voice memos (`objectTypeForMime`), but every desktop query that
/// finds a memo's audio filters `mime_type LIKE 'audio/%'` (the transcript queue, the
/// decoder, the Inspector's player), so under its own label the note would never be
/// transcribed or played. Empty becomes `application/octet-stream`.
pub(crate) fn upload_mime(content_type: Option<&str>) -> String {
    match content_type.map(bare_mime).as_deref() {
        None | Some("") => "application/octet-stream".to_string(),
        Some("application/ogg") => "audio/ogg".to_string(),
        Some(m) => m.to_string(),
    }
}

pub(crate) fn ext_for_mime(mime: &str) -> &str {
    match mime {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        "image/avif" => "avif",
        "application/pdf" => "pdf",
        // Videos a phone sends. Their subtypes are not file endings Windows knows (v0.40.4).
        "video/quicktime" => "mov",
        "video/3gpp" => "3gp",
        "video/x-matroska" => "mkv",
        "video/x-msvideo" => "avi",
        "video/x-ms-wmv" => "wmv",
        "video/x-m4v" => "m4v",
        "video/3gpp2" => "3g2",
        // fall back to the subtype (e.g. "image/tiff" -> "tiff")
        _ => mime.rsplit('/').next().unwrap_or("bin"),
    }
}

/// A single path component that is safe to interpolate into a Vault-relative path:
/// alphanumerics, `.`, `_`, `-` only, non-empty, and never `.`/`..`. Deliberately an
/// allowlist — a denylist of `/`, `\` and `..` has to be right about every platform's
/// separator set, and this only ever has to admit a UUID and a file extension.
pub(crate) fn is_safe_component(s: &str) -> bool {
    !s.is_empty()
        && s != "."
        && s != ".."
        && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-')
}

/// Resolve a stored (Vault-relative) attachment path to an absolute path for the
/// frontend. `stored` is always written with `/` separators (`persist_attachment`/
/// `persist_attachment_from_path`/`put_with_id_core` all build it as
/// `format!("attachments/{id}.{ext}")`) — pushing it onto the vault `PathBuf` one
/// `/`-split component at a time, rather than a single `vault.join(stored)`, keeps
/// every path this returns in uniform OS separators. That matters on Windows: a
/// naive `join` yields mixed separators (`C:\vault\attachments/x.png`), which can
/// mismatch the asset-protocol scope glob built from `vault.join("attachments")`
/// (backslash-only) and silently 403 the `asset.localhost` request — see Part B of
/// the v0.15 image-preview fix.
///
/// Old rows stored an **absolute** path (pre-ADR-0009, before paths went
/// Vault-relative). Windows absolute paths (`C:\...`) contain no `/`, so
/// `.split('/')` yields the whole string as a single component; `PathBuf::push`
/// with an absolute component replaces the base entirely (documented `Path::push`
/// behavior) — so `resolve_attachment(vault, "C:\\vault\\attachments\\x.png")`
/// still returns that absolute path unchanged, same fallback as before this
/// rewrite (regression-tested below).
pub(crate) fn resolve_attachment(vault: &Path, stored: &str) -> String {
    let mut path = vault.to_path_buf();
    for part in stored.split('/') {
        if !part.is_empty() {
            path.push(part);
        }
    }
    path.to_string_lossy().to_string()
}

pub(crate) fn insert_attachment(
    conn: &Connection,
    id: &str,
    object_id: &str,
    rel: &str,
    mime: &str,
    now: i64,
) -> Result<(), String> {
    conn.execute(
        "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![id, object_id, rel, mime, now],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Write bytes to `attachments/<uuid>.<ext>`; store the path **relative to the Vault
/// root** (ADR-0009 backup portability), return the absolute path for immediate UI use.
pub(crate) fn persist_attachment(
    conn: &Connection,
    vault: &Path,
    object_id: &str,
    bytes: &[u8],
    mime: &str,
) -> Result<Attachment, String> {
    let id = Uuid::now_v7().to_string();
    let rel = format!("attachments/{id}.{}", ext_for_mime(mime));
    let abs = vault.join(&rel);

    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&abs, bytes).map_err(|e| e.to_string())?;
    let now = now_ms();
    insert_attachment(conn, &id, object_id, &rel, mime, now)?;

    Ok(Attachment {
        id,
        object_id: object_id.to_string(),
        file_path: abs.to_string_lossy().to_string(),
        mime_type: Some(mime.to_string()),
        extracted_text: None,
        created_at: now,
    })
}

/// Copy an existing file on disk into the Vault (native drag-drop / file-picker
/// import) — disk-to-disk, no bytes through IPC. Preserves the source extension.
pub(crate) fn persist_attachment_from_path(
    conn: &Connection,
    vault: &Path,
    object_id: &str,
    src: &Path,
    mime: &str,
) -> Result<Attachment, String> {
    let id = Uuid::now_v7().to_string();
    let ext = src
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| ext_for_mime(mime).to_string());
    let rel = format!("attachments/{id}.{ext}");
    let abs = vault.join(&rel);

    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::copy(src, &abs).map_err(|e| e.to_string())?;
    let now = now_ms();
    insert_attachment(conn, &id, object_id, &rel, mime, now)?;

    Ok(Attachment {
        id,
        object_id: object_id.to_string(),
        file_path: abs.to_string_lossy().to_string(),
        mime_type: Some(mime.to_string()),
        extracted_text: None,
        created_at: now,
    })
}

/// v0.10 D-attachments: `GET /objects/:id/attachments` — metadata only, resolved to
/// absolute paths the same way every other attachment-serving path in this codebase
/// does (`resolve_attachment`).
pub(crate) fn list_for_object_core(
    conn: &Connection,
    vault: &Path,
    object_id: &str,
) -> Result<Vec<Attachment>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, object_id, file_path, mime_type, extracted_text, created_at \
             FROM attachments WHERE object_id = ?1 ORDER BY created_at",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([object_id], |r| {
            Ok(Attachment {
                id: r.get(0)?,
                object_id: r.get(1)?,
                file_path: r.get(2)?,
                mime_type: r.get(3)?,
                extracted_text: r.get(4)?,
                created_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|mut a| {
            a.file_path = resolve_attachment(vault, &a.file_path);
            a
        })
        .collect())
}

/// v0.10 D-attachments: `GET /attachments/:id` — row lookup backing the streamed
/// download handler (which reads the resolved path itself).
pub(crate) fn get_by_id_core(conn: &Connection, vault: &Path, id: &str) -> Result<Attachment, String> {
    conn.query_row(
        "SELECT id, object_id, file_path, mime_type, extracted_text, created_at FROM attachments WHERE id = ?1",
        [id],
        |r| {
            Ok(Attachment {
                id: r.get(0)?,
                object_id: r.get(1)?,
                file_path: r.get(2)?,
                mime_type: r.get(3)?,
                extracted_text: r.get(4)?,
                created_at: r.get(5)?,
            })
        },
    )
    .map(|mut a| {
        a.file_path = resolve_attachment(vault, &a.file_path);
        a
    })
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => "not found".to_string(),
        _ => e.to_string(),
    })
}

/// v0.10 D-attachments: `PUT /attachments/:id` — the phone pushes a captured photo/
/// audio file with a client-generated UUIDv7 id (mirrors `POST /objects`'s upsert-by-id
/// idempotency: a retried identical PUT overwrites the same file/row, not a duplicate).
/// v0.31.21: where an upload is going, decided before a single byte is read.
///
/// v0.18 stress test: `id` is a raw URL path segment and `mime` a raw `Content-Type`
/// header, and both land in a filesystem path. Neither was checked.
/// `PUT /attachments/..%5C..%5Cevil` (or a `Content-Type: audio/..\..\x`) gave
/// `vault.join("attachments/../../evil.bin")` — an arbitrary file write outside the Vault,
/// for anyone holding the API token on the LAN the server binds to. The two sibling
/// writers can't hit this (they mint their own UUID), which is exactly why the gap was
/// easy to miss. Split out of `put_with_id_core` so the streaming upload refuses a bad id
/// or content type without spooling 200 MB first.
///
/// The two sibling writers `create_dir_all` first; this one didn't. `open_vault`
/// self-heals `attachments/` on every open so it is normally there, but a first push into
/// a Vault whose folder was deleted underneath the running app would fail with a bare OS
/// error instead of just working.
pub(crate) fn attachment_dest(vault: &Path, id: &str, mime: &str) -> Result<(String, PathBuf), String> {
    let ext = ext_for_mime(mime);
    if !is_safe_component(id) || !is_safe_component(ext) {
        return Err("invalid attachment id or content type".to_string());
    }
    let rel = format!("attachments/{id}.{ext}");
    let abs = vault.join(&rel);
    if let Some(parent) = abs.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    Ok((rel, abs))
}

/// v0.31.21: the row and the follow-up job for a file that is already on disk at `abs`.
/// The bytes may have arrived as one buffer (`put_with_id_core`, the desktop's own
/// writers) or been streamed there by the HTTP upload; from here on they are the same.
pub(crate) fn record_attachment(
    conn: &Connection,
    id: &str,
    object_id: &str,
    rel: &str,
    abs: &Path,
    mime: &str,
) -> Result<Attachment, String> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) \
         VALUES (?1, ?2, ?3, ?4, ?5) \
         ON CONFLICT(id) DO UPDATE SET file_path = excluded.file_path, mime_type = excluded.mime_type",
        params![id, object_id, rel, mime, now],
    )
    .map_err(|e| e.to_string())?;
    // v0.31.10 (ADR-0049): a phone draft memo's audio usually arrives after its push, so
    // this is where the desktop's full-window `transcribe` job is normally enqueued.
    crate::jobs::queue_desktop_transcript(conn, object_id).map_err(|e| e.to_string())?;
    Ok(Attachment {
        id: id.to_string(),
        object_id: object_id.to_string(),
        file_path: abs.to_string_lossy().to_string(),
        mime_type: Some(mime.to_string()),
        extracted_text: None,
        created_at: now,
    })
}

/// A finished phone upload: `temp` gets its final name and its row, under the one database lock
/// the caller holds. Renamed before taking that lock, the file had no row for a moment, and a
/// Trash clean-up running just then deleted it (`trash::sweep_orphans`) while the phone was told
/// the upload had worked.
pub(crate) fn place_upload(
    conn: &Connection,
    temp: &Path,
    id: &str,
    object_id: &str,
    rel: &str,
    abs: &Path,
    mime: &str,
) -> Result<Attachment, String> {
    if let Err(e) = fs::rename(temp, abs) {
        let _ = fs::remove_file(temp);
        return Err(e.to_string());
    }
    record_attachment(conn, id, object_id, rel, abs, mime)
}

/// Persist a pasted image as a Vault attachment inside a Note (ADR-0001): a file +
/// `attachments` row, never an Object. Paste has no source path, so it ships bytes.
#[tauri::command]
pub fn save_attachment(
    state: State<AppState>,
    object_id: String,
    bytes: Vec<u8>,
    mime: String,
) -> Result<Attachment, String> {
    let vault = state
        .vault
        .lock()
        .unwrap()
        .clone()
        .ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    persist_attachment(conn, &vault, &object_id, &bytes, &mime)
}

/// v0.13: desktop IPC wrapper around the v0.10 HTTP-only `list_for_object_core` —
/// the markdown codec (`src/lib/markdown.ts`) needs an object's attachments to
/// resolve `tsr-att:` image URIs when loading a markdown note.
#[tauri::command]
pub fn list_attachments(state: State<AppState>, object_id: String) -> Result<Vec<Attachment>, String> {
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    list_for_object_core(conn, &vault, &object_id)
}

/// What `open_attachment` hands to the system: documents and media, by file extension. Opening is
/// what a double-click in Explorer does, so a program or a script must never get here, whoever
/// put it in the Vault (an import, or a paired phone).
const OPENABLE: [&str; 29] = [
    "pdf", "mp4", "m4v", "mov", "webm", "mkv", "avi", "mpg", "mpeg", "3gp", "3gpp", "3g2", "wmv", "mp3", "m4a", "aac", "wav", "ogg",
    "opus", "flac", "png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "avif", "txt",
];

/// The file `open_attachment` may open for this Object: its first attachment, on disk, inside the
/// Vault, and of a kind in [`OPENABLE`].
fn openable_file(files: Vec<Attachment>, vault: &Path) -> Result<PathBuf, String> {
    let first = files.into_iter().next();
    let path = PathBuf::from(first.ok_or("its file isn't on this computer")?.file_path);
    let kind = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !OPENABLE.contains(&kind.as_str()) {
        return Err("Tesseract doesn't open this kind of file".into());
    }
    // Both canonical, so `..` or a link in the stored path can't lead out of the Vault.
    let real = path.canonicalize().map_err(|_| "its file is missing")?;
    let root = vault.canonicalize().map_err(|e| e.to_string())?;
    if !real.is_file() || !real.starts_with(&root) {
        return Err("its file is not in the Vault".into());
    }
    Ok(path)
}

/// v0.40.4: open an Object's file in the computer's own program for it. The UI used the opener
/// plugin's `open_path`, whose permission named no paths, so it refused every file: no PDF opened
/// from the Inbox or a Canvas, and nothing said so. By Object rather than by path, so the UI can't
/// ask for anything outside the Vault.
#[tauri::command]
pub fn open_attachment(app: AppHandle, state: State<AppState>, object_id: String) -> Result<(), String> {
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;
    let files = {
        let guard = state.db.lock().unwrap();
        list_for_object_core(guard.as_ref().ok_or("vault not initialized")?, &vault, &object_id)?
    };
    // After the lock: a Vault on a drive that has gone away can take long to answer.
    let path = openable_file(files, &vault)?;
    app.opener().open_path(path.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// Decode an image file on disk to raw RGBA + its dimensions.
///
/// The system clipboard takes uncompressed RGBA on every platform, so *something*
/// has to decode the file. This is deliberately the Rust side: the `image` crate is
/// already a dependency (v0.4 SigLIP2 captioning) with png/jpeg/webp/gif/bmp on, and
/// the alternative — decoding in the WebView and shipping the pixels down — puts a
/// 40MB `number[]` through the JSON IPC for an ordinary phone photo. Reading the file
/// twice (once for `<img src>`, once for this) is far cheaper than that.
pub(crate) fn decode_rgba(path: &Path) -> Result<(Vec<u8>, u32, u32), String> {
    let img = image::open(path).map_err(|e| e.to_string())?.to_rgba8();
    let (width, height) = img.dimensions();
    Ok((img.into_raw(), width, height))
}

/// v0.20 follow-up: put an image attachment on the system clipboard. Reached only from the
/// lightbox's right-click menu — `lib/native-menu.ts` suppresses the WebView's own
/// menu app-wide, so "Copy image" has to be ours, and an Object card deliberately
/// does not offer it (an image card's meaning there is the Object, not the pixels).
#[tauri::command]
pub fn copy_image_to_clipboard(app: AppHandle, path: String) -> Result<(), String> {
    let (rgba, width, height) = decode_rgba(Path::new(&path))?;
    app.clipboard()
        .write_image(&tauri::image::Image::new(&rgba, width, height))
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    /// v0.40.4: only documents and media, only from inside the Vault, and only when the file is there.
    #[test]
    fn v0_40_4_only_the_vaults_own_documents_and_media_are_opened() {
        let v = TestVault::new();
        let root = std::env::temp_dir().join(format!("tsr-open-{}", Uuid::now_v7()));
        let vault = root.join("vault");
        fs::create_dir_all(vault.join("attachments")).unwrap();
        let with_file = |stored: &str, on_disk: bool| {
            let id = make_object(&v.conn, "pdf", "Sample");
            v.conn
                .execute(
                    "INSERT INTO attachments (id, object_id, file_path, mime_type, created_at) VALUES (?1, ?2, ?3, 'x', 1)",
                    params![Uuid::now_v7().to_string(), id, stored],
                )
                .unwrap();
            if on_disk {
                fs::write(vault.join(stored), b"x").unwrap();
            }
            openable_file(list_for_object_core(&v.conn, &vault, &id).unwrap(), &vault)
        };
        assert!(with_file("attachments/a.pdf", true).unwrap().ends_with("a.pdf"));
        assert!(with_file("attachments/clip.MP4", true).is_ok());
        // The usual kinds of video a phone shares get an ending that opens.
        for mime in [
            "video/mp4", "video/webm", "video/quicktime", "video/3gpp", "video/3gpp2", "video/x-matroska", "video/x-msvideo",
            "video/x-ms-wmv", "video/x-m4v",
        ] {
            assert!(with_file(&format!("attachments/v.{}", ext_for_mime(mime)), true).is_ok(), "{mime}");
        }
        for bad in ["attachments/run.exe", "attachments/run.bat", "attachments/link.lnk", "attachments/page.html", "attachments/none"] {
            assert_eq!(with_file(bad, true).unwrap_err(), "Tesseract doesn't open this kind of file", "{bad}");
        }
        assert_eq!(with_file("attachments/gone.pdf", false).unwrap_err(), "its file is missing");
        assert_eq!(with_file("../outside.pdf", true).unwrap_err(), "its file is not in the Vault");
        let bare = make_object(&v.conn, "pdf", "No file");
        assert_eq!(openable_file(list_for_object_core(&v.conn, &vault, &bare).unwrap(), &vault).unwrap_err(), "its file isn't on this computer");
        fs::remove_dir_all(&root).unwrap();
    }

    /// The clipboard's decode step is the whole reason this isn't
    /// `tauri::image::Image::from_path` — that one is png/ico only (and needs a Cargo
    /// feature we don't enable). A Vault is full of phone photos, so JPEG has to work.
    #[test]
    fn v0_20_decode_rgba_handles_png_and_jpeg() {
        let dir = std::env::temp_dir().join(format!("tsr-decode-{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();

        let png = dir.join("a.png");
        image::RgbaImage::from_pixel(3, 2, image::Rgba([255, 0, 0, 255])).save(&png).unwrap();
        let (rgba, w, h) = decode_rgba(&png).unwrap();
        assert_eq!((w, h), (3, 2));
        assert_eq!(rgba.len(), 3 * 2 * 4, "raw RGBA, 4 bytes per pixel");
        assert_eq!(&rgba[..4], &[255, 0, 0, 255]);

        // JPEG is lossy and has no alpha channel — only the shape is worth asserting.
        let jpg = dir.join("a.jpg");
        image::RgbImage::from_pixel(4, 1, image::Rgb([0, 0, 255])).save(&jpg).unwrap();
        let (rgba, w, h) = decode_rgba(&jpg).unwrap();
        assert_eq!((w, h), (4, 1));
        assert_eq!(rgba.len(), 4 * 4);
        assert_eq!(rgba[3], 255, "an alpha-less format is filled in opaque");

        assert!(decode_rgba(&dir.join("missing.png")).is_err());
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn v0_2_ext_for_mime_mapping() {
        assert_eq!(ext_for_mime("image/png"), "png");
        assert_eq!(ext_for_mime("image/jpeg"), "jpg");
        assert_eq!(ext_for_mime("application/pdf"), "pdf");
        assert_eq!(ext_for_mime("image/tiff"), "tiff", "unknown mimes fall back to the subtype");
    }

    /// v0.31.21: what `handlers::put_attachment` does, minus the streaming — the path
    /// check, the bytes on disk, the row. The handler itself needs a running app, so it
    /// has no unit test (`scripts/api-smoke.ps1` covers the route).
    fn write_attachment(
        conn: &Connection,
        vault: &Path,
        id: &str,
        object_id: &str,
        bytes: &[u8],
        mime: &str,
    ) -> Attachment {
        let (rel, abs) = attachment_dest(vault, id, mime).unwrap();
        fs::write(&abs, bytes).unwrap();
        record_attachment(conn, id, object_id, &rel, &abs, mime).unwrap()
    }

    #[test]
    fn v0_18_put_attachment_rejects_traversal_in_id_and_mime() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "voice_memo", "memo");

        // `id` is a raw URL path segment. A backslash needs no percent-encoding to
        // survive routing, and on Windows it is a separator.
        for bad in ["../../evil", r"..\..\evil", "a/b", "..", ""] {
            let r = attachment_dest(v.vault_path(), bad, "audio/m4a");
            assert!(r.is_err(), "id {bad:?} must be rejected, not written to disk");
        }

        // `mime` is a raw Content-Type header, and `ext_for_mime` falls through to
        // the subtype for anything unknown — so it lands in the path too.
        let r = attachment_dest(v.vault_path(), "ok-id", r"audio/..\..\evil");
        assert!(r.is_err(), "a Content-Type whose subtype is a traversal must be rejected");

        // Nothing escaped the Vault, and the ordinary case still works.
        assert!(!v.vault_path().join("../evil.m4a").exists());
        let att = write_attachment(&v.conn, v.vault_path(), "0198-abc_def", &object_id, b"x", "audio/m4a");
        assert!(att.file_path.ends_with("0198-abc_def.m4a"));
    }

    /// What `handlers::put_attachment` does with a WhatsApp voice note's Content-Type:
    /// strip the parameters, then pass the path check. Before the strip, the subtype
    /// `ogg; codecs=opus` became the extension and every upload got a 400.
    #[test]
    fn v0_36_1_content_type_parameters_never_reach_the_file_name() {
        assert_eq!(bare_mime("audio/ogg; codecs=opus"), "audio/ogg");
        assert_eq!(bare_mime(" Audio/OGG ;codecs=opus"), "audio/ogg");
        assert_eq!(bare_mime("image/png"), "image/png");
        assert_eq!(bare_mime("; codecs=opus"), "");

        // What the handler actually calls.
        assert_eq!(upload_mime(Some("audio/ogg; codecs=opus")), "audio/ogg");
        assert_eq!(upload_mime(Some("Application/Ogg; codecs=opus")), "audio/ogg");
        assert_eq!(upload_mime(Some("; codecs=opus")), "application/octet-stream");
        assert_eq!(upload_mime(None), "application/octet-stream");
        assert_eq!(upload_mime(Some("image/png")), "image/png");

        let v = TestVault::new();
        let object_id = make_object(&v.conn, "voice_memo", "memo");
        let mime = upload_mime(Some("audio/ogg; codecs=opus"));
        let att = write_attachment(&v.conn, v.vault_path(), "0198-wa", &object_id, b"x", &mime);
        assert!(att.file_path.ends_with("0198-wa.ogg"), "got {}", att.file_path);
        assert_eq!(att.mime_type.as_deref(), Some("audio/ogg"));
    }

    /// An Ogg voice note labelled `application/ogg` must still count as the memo's audio,
    /// or `queue_desktop_transcript` (which looks for `audio/%`) never queues its job.
    #[test]
    fn v0_36_1_an_application_ogg_voice_note_queues_the_desktop_transcript() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "voice_memo", "memo");
        v.conn
            .execute("UPDATE objects SET transcript_by = 'desktop_pending' WHERE id = ?1", [&object_id])
            .unwrap();
        let mime = upload_mime(Some("application/ogg; codecs=opus"));
        write_attachment(&v.conn, v.vault_path(), "0198-ao", &object_id, b"x", &mime);
        let jobs: i64 = v
            .conn
            .query_row(
                "SELECT COUNT(*) FROM sync_jobs WHERE object_id = ?1 AND job_type = 'transcribe'",
                [&object_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(jobs, 1, "the upload must queue the desktop's transcribe job");
    }

    #[test]
    fn v0_2_persist_attachment_writes_file_and_row() {
        let v = TestVault::new();
        let object_id = make_object(&v.conn, "note", "with image");
        let att = persist_attachment(&v.conn, v.vault_path(), &object_id, b"fake png bytes", "image/png").unwrap();

        assert!(att.file_path.ends_with(".png"));
        assert_eq!(std::fs::read(&att.file_path).unwrap(), b"fake png bytes");

        let row_count: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM attachments WHERE object_id = ?1", [&object_id], |r| r.get(0))
            .unwrap();
        assert_eq!(row_count, 1);
    }

    /// v0.15 Part B: a `/`-separated stored path must resolve to the exact same
    /// path the OS's own component-wise `Path::join` would produce — that's what
    /// makes it match the asset-protocol scope glob (built the same way from
    /// `vault.join("attachments")`).
    #[test]
    fn v0_15_resolve_attachment_normalizes_forward_slash_separators() {
        let vault = Path::new("C:/vault");
        let resolved = resolve_attachment(vault, "attachments/abc.png");
        let expected = vault.join("attachments").join("abc.png").to_string_lossy().to_string();
        assert_eq!(resolved, expected);
    }

    /// v0.15 Part B regression guard: old rows stored an absolute path
    /// (pre-ADR-0009) — `resolve_attachment` must still return it unchanged after
    /// the component-wise rewrite, exactly like the old `vault.join(stored)` did.
    #[test]
    fn v0_15_resolve_attachment_old_absolute_path_still_resolves() {
        let vault = Path::new("C:/vault");
        let absolute = "D:\\other-drive\\attachments\\legacy.png";
        assert_eq!(resolve_attachment(vault, absolute), absolute);
    }
}
