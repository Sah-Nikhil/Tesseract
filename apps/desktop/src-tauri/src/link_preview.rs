//! v0.17.2 sub-phase (c), ADR-0022: static, locally-cached link previews.
//!
//! A Bookmark Object's card gets a title and a thumbnail by fetching the URL **once**
//! and storing the results locally: `og:title` into `ai_title`, the `og:image` bytes
//! into a real `attachments` row. The card then renders offline forever from that
//! file, and clicking it still hands the URL to the system browser.
//!
//! **Not an embed.** ADR-0022/D15: a live `<iframe>` would mean third-party JS running
//! in-process, a widened Tauri CSP, outbound tracking on every render, and a blank
//! card offline — a change to the app's security posture, not a UI feature.
//!
//! **No HTML parser dependency.** Open Graph tags live in `<head>`, so this reads the
//! first 64KB and scans for `<meta>` tags rather than pulling in a DOM. That is a
//! deliberate trade: it is not a correct HTML parser and never needs to be, because
//! the only thing it must find is a handful of `<meta property="og:*">` attributes.
//! The parsing half is pure and unit-tested; only `fetch_preview` touches the network.

use crate::commands::attachments::persist_attachment;
use crate::vault::AppState;
use rusqlite::{params, Connection, OptionalExtension};
use std::path::Path;
use tauri::{AppHandle, Manager};

const MAX_HTML: usize = 64 * 1024;
const MAX_IMAGE: usize = 5 * 1024 * 1024;
const TIMEOUT_SECS: u64 = 10;
const MAX_TITLE_CHARS: usize = 300;

/// What the page advertised about itself. Both fields are optional — plenty of pages
/// have no Open Graph tags at all, and a preview with just a title is still better
/// than a card showing a raw URL.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Preview {
    pub title: Option<String>,
    pub image_url: Option<String>,
}

/// The fetched result: a title, and the image **bytes** (already downloaded, so the
/// caller only has to write them to the Vault).
pub struct Fetched {
    pub title: Option<String>,
    pub image: Option<(Vec<u8>, String)>, // (bytes, mime)
}

/// Decode the handful of HTML entities that actually show up in `og:title`
/// (ampersands and quotes in headlines, mostly) plus decimal numeric refs. Not a
/// general entity table — an unknown entity is left verbatim rather than dropped,
/// which degrades to "slightly ugly title" instead of "mangled title".
fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] != b'&' {
            let ch_len = s[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
            out.push_str(&s[i..i + ch_len]);
            i += ch_len;
            continue;
        }
        let Some(semi) = s[i..].find(';').filter(|&n| n <= 10) else {
            out.push('&');
            i += 1;
            continue;
        };
        let ent = &s[i + 1..i + semi];
        let replacement = match ent {
            "amp" => Some("&".to_string()),
            "lt" => Some("<".to_string()),
            "gt" => Some(">".to_string()),
            "quot" => Some("\"".to_string()),
            "apos" | "#39" => Some("'".to_string()),
            "nbsp" => Some(" ".to_string()),
            _ => ent
                .strip_prefix('#')
                .and_then(|n| n.parse::<u32>().ok())
                .and_then(char::from_u32)
                .map(|c| c.to_string()),
        };
        match replacement {
            Some(r) => {
                out.push_str(&r);
                i += semi + 1;
            }
            None => {
                out.push('&');
                i += 1;
            }
        }
    }
    out
}

/// Read one attribute out of a single tag's source. `low` is the ASCII-lowercased
/// twin of `tag` — `to_ascii_lowercase` is length-preserving, so byte offsets found
/// in one index correctly into the other (`to_lowercase` is NOT, which would corrupt
/// every non-ASCII page).
fn attr(tag: &str, low: &str, name: &str) -> Option<String> {
    let mut from = 0;
    loop {
        let at = low[from..].find(name)? + from;
        // Must be a whole attribute name: preceded by whitespace or `<meta`, and
        // followed by `=` — otherwise `name` matches inside `property="og:name"`.
        let before_ok = at > 0 && low.as_bytes()[at - 1].is_ascii_whitespace();
        let after = low[at + name.len()..].trim_start();
        if before_ok && after.starts_with('=') {
            let val_start = at + name.len() + (low[at + name.len()..].len() - after.len()) + 1;
            let rest = tag[val_start..].trim_start();
            let quote = rest.chars().next()?;
            let value = if quote == '"' || quote == '\'' {
                rest[1..].split(quote).next()?
            } else {
                rest.split(|c: char| c.is_ascii_whitespace() || c == '>').next()?
            };
            return Some(decode_entities(value).trim().to_string());
        }
        from = at + name.len();
    }
}

/// Scan `<meta>` tags (and `<title>`) for Open Graph / Twitter Card metadata. Pure.
pub fn parse_preview(html: &str) -> Preview {
    let low = html.to_ascii_lowercase();
    let mut og_title = None;
    let mut tw_title = None;
    let mut og_image = None;
    let mut tw_image = None;

    let mut from = 0;
    while let Some(rel) = low[from..].find("<meta") {
        let start = from + rel;
        let end = low[start..].find('>').map(|n| start + n).unwrap_or(low.len());
        let tag = &html[start..end];
        let tag_low = &low[start..end];
        from = end.max(start + 5);

        let key = attr(tag, tag_low, "property")
            .or_else(|| attr(tag, tag_low, "name"))
            .map(|k| k.to_ascii_lowercase());
        let Some(key) = key else { continue };
        let Some(content) = attr(tag, tag_low, "content").filter(|c| !c.is_empty()) else {
            continue;
        };

        match key.as_str() {
            "og:title" => og_title.get_or_insert(content),
            "twitter:title" => tw_title.get_or_insert(content),
            // `og:image:secure_url` is preferred by the spec where both exist, but
            // it appears *after* `og:image`, so take the first of either and stop.
            "og:image" | "og:image:secure_url" => og_image.get_or_insert(content),
            "twitter:image" | "twitter:image:src" => tw_image.get_or_insert(content),
            _ => continue,
        };
    }

    // `<title>` is the fallback: a page with no OG tags at all still gets a name.
    let doc_title = low.find("<title").and_then(|s| {
        let open = low[s..].find('>').map(|n| s + n + 1)?;
        let close = low[open..].find("</title").map(|n| open + n)?;
        let t = decode_entities(html[open..close].trim());
        (!t.is_empty()).then_some(t)
    });

    let clip = |s: String| s.chars().take(MAX_TITLE_CHARS).collect::<String>();
    Preview {
        title: og_title.or(tw_title).or(doc_title).map(clip),
        image_url: og_image.or(tw_image),
    }
}

/// `scheme://host` of an absolute http(s) URL.
fn origin(url: &str) -> Option<&str> {
    let after_scheme = url.find("://")? + 3;
    let end = url[after_scheme..].find('/').map(|n| after_scheme + n).unwrap_or(url.len());
    Some(&url[..end])
}

/// Resolve an `og:image` value against the page URL. Protocol-relative and
/// root-relative are both common in the wild; a *path*-relative one is rare enough
/// that resolving it properly isn't worth a URL-parser dependency — those are
/// skipped, which costs a thumbnail, never correctness.
pub fn absolutize(base: &str, candidate: &str) -> Option<String> {
    let c = candidate.trim();
    if c.starts_with("http://") || c.starts_with("https://") {
        return Some(c.to_string());
    }
    if let Some(rest) = c.strip_prefix("//") {
        let scheme = base.split("://").next()?;
        return Some(format!("{scheme}://{rest}"));
    }
    if c.starts_with('/') {
        return Some(format!("{}{}", origin(base)?, c));
    }
    None
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(TIMEOUT_SECS))
        // An honest UA. Some sites 403 anything they don't recognise — that is an
        // accepted failure (the card keeps its URL), not something to defeat by
        // impersonating a browser.
        .user_agent(concat!("Tesseract/", env!("CARGO_PKG_VERSION"), " (local link preview)"))
        .build()
        .map_err(|e| e.to_string())
}

/// Read at most `cap` bytes of a response body, chunk by chunk. A preview must never
/// be able to pull a multi-GB response into memory because a URL pointed at one.
async fn read_capped(mut resp: reqwest::Response, cap: usize) -> Result<Vec<u8>, String> {
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        let room = cap.saturating_sub(buf.len());
        if room == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..chunk.len().min(room)]);
    }
    Ok(buf)
}

/// Fetch a URL's preview: page metadata, plus the `og:image` bytes when there is one.
/// Network-touching half — kept thin, with every decision that can be tested pushed
/// into `parse_preview` / `absolutize` above.
pub async fn fetch_preview(url: &str) -> Result<Fetched, String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("only http(s) URLs can be previewed".to_string());
    }
    let client = client()?;
    let resp = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("{} returned {}", url, resp.status()));
    }
    let html_bytes = read_capped(resp, MAX_HTML).await?;
    let html = String::from_utf8_lossy(&html_bytes);
    let preview = parse_preview(&html);

    let mut image = None;
    if let Some(abs) = preview.image_url.as_deref().and_then(|c| absolutize(url, c)) {
        // Best-effort: a page whose thumbnail 404s still yields a titled card.
        if let Ok(r) = client.get(&abs).send().await {
            let mime = r
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .map(|v| v.split(';').next().unwrap_or(v).trim().to_string())
                .unwrap_or_default();
            if r.status().is_success() && mime.starts_with("image/") {
                let bytes = read_capped(r, MAX_IMAGE).await?;
                if !bytes.is_empty() {
                    image = Some((bytes, mime));
                }
            }
        }
    }

    Ok(Fetched { title: preview.title, image })
}

/// Write a fetched preview into the Vault.
///
/// The title goes to **`ai_title`, never `title`** — `title` is the user-owned field
/// (v0.16.1's whole lesson: a machine-written `title` permanently masks everything
/// below it in the display chain). So a bookmark you renamed keeps your name, and a
/// refresh updates the thumbnail without arguing with you about the title.
pub fn apply_preview(
    conn: &Connection,
    vault: &Path,
    object_id: &str,
    fetched: &Fetched,
) -> Result<(), String> {
    if let Some(t) = fetched.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        conn.execute("UPDATE objects SET ai_title = ?1 WHERE id = ?2", params![t, object_id])
            .map_err(|e| e.to_string())?;
    }
    if let Some((bytes, mime)) = &fetched.image {
        // Replace, don't stack. `list_canvas_objects_core` resolves `attachmentPath`
        // to the OLDEST attachment (`ORDER BY created_at LIMIT 1`), so a second
        // thumbnail appended on refresh would be written, stored, and never rendered.
        let old: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT file_path FROM attachments WHERE object_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([object_id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?
        };
        conn.execute("DELETE FROM attachments WHERE object_id = ?1", [object_id])
            .map_err(|e| e.to_string())?;
        for p in &old {
            let _ = std::fs::remove_file(vault.join(p)); // best-effort, same as purge
        }
        persist_attachment(conn, vault, object_id, bytes, mime)?;
    }
    Ok(())
}

/// The bookmark's URL — for a Bookmark Object, `content` *is* the URL (that is what
/// `inbox-paste.ts` writes and what `openUrl(o.content)` reads).
fn bookmark_url(conn: &Connection, object_id: &str) -> Result<String, String> {
    let row: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT type, content FROM objects WHERE id = ?1 AND deleted_at IS NULL",
            [object_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match row {
        Some((t, Some(url))) if t == "bookmark" && !url.trim().is_empty() => {
            Ok(url.trim().to_string())
        }
        Some((t, _)) if t == "bookmark" => Err("this bookmark has no URL".to_string()),
        Some(_) => Err("not a bookmark".to_string()),
        None => Err("not found".to_string()),
    }
}

/// v0.17.2: the card context menu's **Refresh preview** — runs the fetch now rather
/// than queueing it, so the user gets a result (or an error toast) from the click
/// they just made. Also the retry path when the automatic job failed, and the only
/// way to get a preview at all with the Settings switch off.
#[tauri::command]
pub async fn refresh_link_preview(app: AppHandle, object_id: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let url = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        bookmark_url(conn, &object_id)?
    };
    let vault = state.vault.lock().unwrap().clone().ok_or("vault not initialized")?;

    let fetched = fetch_preview(&url).await?;
    if fetched.title.is_none() && fetched.image.is_none() {
        return Err("no title or image metadata at that URL".to_string());
    }

    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    apply_preview(conn, &vault, &object_id, &fetched)?;
    // The card's displayed name just changed, so its embedding input did too.
    let _ = crate::jobs::enqueue_embed(conn, &object_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{make_object, TestVault};

    /// A Bookmark Object as the app actually creates one: `title` NULL, the URL in
    /// `content` (`inbox-paste.ts`). `make_object` fills `title` instead, which is
    /// the opposite of the shape under test.
    fn make_bookmark(conn: &Connection, url: &str) -> String {
        let id = make_object(conn, "bookmark", "placeholder");
        conn.execute(
            "UPDATE objects SET title = NULL, content = ?1 WHERE id = ?2",
            params![url, id],
        )
        .unwrap();
        id
    }

    #[test]
    fn v0_17_2_parse_preview_reads_open_graph_tags() {
        let html = r#"<html><head>
            <meta charset="utf-8">
            <title>Fallback title</title>
            <meta property="og:title" content="Ferrari&#39;s pit stop &amp; strategy">
            <meta property="og:image" content="https://cdn.example.com/a.jpg">
        </head><body>ignored</body></html>"#;
        let p = parse_preview(html);
        assert_eq!(p.title.as_deref(), Some("Ferrari's pit stop & strategy"));
        assert_eq!(p.image_url.as_deref(), Some("https://cdn.example.com/a.jpg"));
    }

    #[test]
    fn v0_17_2_parse_preview_falls_back_through_twitter_then_title_tag() {
        let tw = r#"<head><title>Doc</title><meta name="twitter:title" content="Card title">
                    <meta name="twitter:image" content="/img/hero.png"></head>"#;
        let p = parse_preview(tw);
        assert_eq!(p.title.as_deref(), Some("Card title"), "twitter beats <title>");
        assert_eq!(p.image_url.as_deref(), Some("/img/hero.png"));

        let bare = "<html><head><title>  Just a page  </title></head></html>";
        assert_eq!(parse_preview(bare).title.as_deref(), Some("Just a page"));
        assert_eq!(parse_preview(bare).image_url, None);

        assert_eq!(parse_preview("<html><body>nothing</body></html>"), Preview::default());
    }

    #[test]
    fn v0_17_2_parse_preview_is_case_insensitive_and_length_safe_on_non_ascii() {
        // Uppercase attributes are legal HTML. And the lowercasing must be ASCII-only:
        // `to_lowercase` on 'İ' yields 2 chars, which would shift every byte offset
        // after it and slice the wrong substring out of the original.
        let html = r#"<HEAD><META PROPERTY="OG:TITLE" CONTENT="Ünïcode İstanbul">
                      <META PROPERTY="og:image" CONTENT='https://x.test/é.png'></HEAD>"#;
        let p = parse_preview(html);
        assert_eq!(p.title.as_deref(), Some("Ünïcode İstanbul"));
        assert_eq!(p.image_url.as_deref(), Some("https://x.test/é.png"));
    }

    #[test]
    fn v0_17_2_parse_preview_does_not_match_an_attribute_name_inside_a_value() {
        // `attr(.., "name")` must not fire on the "name" inside `property="og:name"`.
        let html = r#"<meta property="og:site_name" content="Example"><meta property="og:title" content="Real">"#;
        assert_eq!(parse_preview(html).title.as_deref(), Some("Real"));
    }

    #[test]
    fn v0_17_2_apply_preview_writes_ai_title_and_replaces_the_thumbnail() {
        let v = TestVault::new();
        let id = make_bookmark(&v.conn, "https://example.com/post");
        // A user rename must survive a preview fetch — hence ai_title, not title.
        v.conn
            .execute("UPDATE objects SET title = 'My name for it' WHERE id = ?1", [&id])
            .unwrap();

        let first = Fetched {
            title: Some("Original page title".into()),
            image: Some((b"first-thumb".to_vec(), "image/png".into())),
        };
        apply_preview(&v.conn, v.vault_path(), &id, &first).unwrap();

        let (title, ai_title): (Option<String>, Option<String>) = v
            .conn
            .query_row("SELECT title, ai_title FROM objects WHERE id = ?1", [&id], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .unwrap();
        assert_eq!(title.as_deref(), Some("My name for it"), "user title untouched");
        assert_eq!(ai_title.as_deref(), Some("Original page title"));

        // Refresh: exactly ONE attachment must remain. `attachmentPath` resolves to
        // the oldest, so a stacked second thumbnail would be stored and never shown.
        let second = Fetched {
            title: Some("Updated title".into()),
            image: Some((b"second-thumb".to_vec(), "image/png".into())),
        };
        apply_preview(&v.conn, v.vault_path(), &id, &second).unwrap();

        let paths: Vec<String> = {
            let mut stmt = v
                .conn
                .prepare("SELECT file_path FROM attachments WHERE object_id = ?1")
                .unwrap();
            let rows = stmt.query_map([&id], |r| r.get::<_, String>(0)).unwrap();
            rows.map(|r| r.unwrap()).collect()
        };
        assert_eq!(paths.len(), 1, "refresh replaces the thumbnail, never stacks");
        assert_eq!(
            std::fs::read(v.vault_path().join(&paths[0])).unwrap(),
            b"second-thumb",
            "the surviving file is the new one",
        );
    }

    #[test]
    fn v0_17_2_apply_preview_without_an_image_keeps_the_existing_thumbnail() {
        // A refresh where the page dropped its og:image shouldn't blank the card.
        let v = TestVault::new();
        let id = make_bookmark(&v.conn, "https://example.com/post");
        apply_preview(
            &v.conn,
            v.vault_path(),
            &id,
            &Fetched { title: Some("T".into()), image: Some((b"thumb".to_vec(), "image/png".into())) },
        )
        .unwrap();
        apply_preview(
            &v.conn,
            v.vault_path(),
            &id,
            &Fetched { title: Some("T2".into()), image: None },
        )
        .unwrap();

        let n: i64 = v
            .conn
            .query_row("SELECT COUNT(*) FROM attachments WHERE object_id = ?1", [&id], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn v0_17_2_bookmark_url_rejects_non_bookmarks_and_empty_urls() {
        let v = TestVault::new();
        let note = make_object(&v.conn, "note", "not a bookmark");
        assert!(bookmark_url(&v.conn, &note).is_err());
        assert!(bookmark_url(&v.conn, "no-such-id").is_err());

        let bm = make_bookmark(&v.conn, "https://example.com/x");
        assert_eq!(bookmark_url(&v.conn, &bm).unwrap(), "https://example.com/x");

        let empty = make_bookmark(&v.conn, "   ");
        assert!(bookmark_url(&v.conn, &empty).is_err());
    }

    #[test]
    fn v0_17_2_absolutize_handles_protocol_and_root_relative_images() {
        let base = "https://example.com/posts/1?x=2";
        assert_eq!(absolutize(base, "https://cdn.x/a.png").as_deref(), Some("https://cdn.x/a.png"));
        assert_eq!(absolutize(base, "//cdn.x/a.png").as_deref(), Some("https://cdn.x/a.png"));
        assert_eq!(absolutize(base, "/img/a.png").as_deref(), Some("https://example.com/img/a.png"));
        assert_eq!(absolutize(base, "a.png"), None, "path-relative is skipped, not guessed");
    }
}
