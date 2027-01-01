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
//! **The fetch happens from the desktop's network position, and that is the whole
//! security question (v0.24.11, ADR-0039).** A bookmark's URL is just a string in
//! `objects.content`, and a paired phone can write one — so an unguarded fetcher lets
//! whoever holds a device token aim the *laptop* at addresses the phone could never
//! reach, and read the answer back out of `ai_title`. `ensure_previewable` is the
//! guard, and it runs on every hop, not just the first: see `fetch_and_follow`.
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
use crate::AppHandle;
use tauri::Manager;

/// v0.31.1: the page is read until `</head>` or this cap, whichever comes first. It was a
/// flat 64 KB, and YouTube's `<title>` sits at byte ~708,000 of a 1.3 MB page (inline
/// scripts first), so every YouTube bookmark finished "done" with no title and no image.
/// Stopping at `</head>` keeps the ordinary case as cheap as before.
const MAX_HTML: usize = 2 * 1024 * 1024;
const MAX_IMAGE: usize = 5 * 1024 * 1024;
const TIMEOUT_SECS: u64 = 10;
const MAX_TITLE_CHARS: usize = 300;
/// v0.31.3: a page description is a sentence or two; anything longer is body text a site
/// stuffed into the tag, and it would crowd the name out of the embedding input.
const MAX_DESCRIPTION_CHARS: usize = 600;

/// v0.24.11: how many redirects a preview will follow **itself**. reqwest's own
/// follower is switched off (see `client`), because a hop it follows internally is a
/// hop `ensure_previewable` never sees. Five is above what real sites need
/// (`http`→`https`→`www`→locale is three) and far below reqwest's default ten.
const MAX_REDIRECTS: usize = 5;

/// What the page advertised about itself. Every field is optional — plenty of pages
/// have no Open Graph tags at all, and a preview with just a title is still better
/// than a card showing a raw URL.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Preview {
    pub title: Option<String>,
    pub image_url: Option<String>,
    /// v0.31.3: `og:description`, else `twitter:description`, else `<meta name=description>`.
    pub description: Option<String>,
}

/// The fetched result: a title, a description, and the image **bytes** (already
/// downloaded, so the caller only has to write them to the Vault).
pub struct Fetched {
    pub title: Option<String>,
    pub image: Option<(Vec<u8>, String)>, // (bytes, mime)
    pub description: Option<String>,
}

impl Fetched {
    /// Whether the page gave anything worth storing.
    pub fn is_empty(&self) -> bool {
        self.title.is_none() && self.image.is_none() && self.description.is_none()
    }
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
    let mut og_desc = None;
    let mut tw_desc = None;
    let mut meta_desc = None;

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
            "og:description" => og_desc.get_or_insert(content),
            "twitter:description" => tw_desc.get_or_insert(content),
            "description" => meta_desc.get_or_insert(content),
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

    let clip = |max: usize| move |s: String| s.chars().take(max).collect::<String>().trim().to_string();
    Preview {
        title: og_title.or(tw_title).or(doc_title).map(clip(MAX_TITLE_CHARS)),
        image_url: og_image.or(tw_image),
        description: og_desc
            .or(tw_desc)
            .or(meta_desc)
            .map(|d| d.split_whitespace().collect::<Vec<_>>().join(" "))
            .map(clip(MAX_DESCRIPTION_CHARS))
            .filter(|d| !d.is_empty()),
    }
}

/// v0.31.3: whether a page title is really an error or bot-check page that answered
/// 200 ("soft 404"). A real 4xx/5xx already fails the fetch (`fetch_preview`); these got
/// through and became the card's name and the tag model's only evidence. Matches the
/// title's first segment (split on " | ", " - ", " — ", " · ") so a site name after the
/// separator doesn't hide it, and only as a whole segment or a leading status code, so
/// "Not Found: A Memoir" or "The 404 Project" pass.
pub fn error_page_title(title: &str) -> bool {
    let low = title.trim().to_lowercase();
    let first = [" | ", " - ", " — ", " – ", " · "]
        .iter()
        .fold(low.as_str(), |acc, sep| acc.split(sep).next().unwrap_or(acc))
        .trim()
        .trim_end_matches(['.', '…', '!', '?'])
        .trim();
    // "404", "404 Not Found", "Error 404", "HTTP 503 Service Unavailable".
    let code = first
        .strip_prefix("error ")
        .or_else(|| first.strip_prefix("http "))
        .unwrap_or(first);
    let leading_status = code.len() >= 3
        && code.as_bytes()[..3].iter().all(u8::is_ascii_digit)
        && matches!(code.as_bytes()[0], b'4' | b'5')
        && code.as_bytes().get(3).is_none_or(|b| !b.is_ascii_alphanumeric());
    leading_status
        || matches!(
            first,
            "not found"
                | "page not found"
                | "file not found"
                | "access denied"
                | "forbidden"
                | "error"
                | "something went wrong"
                | "just a moment"
                | "attention required"
                | "are you a robot"
                | "security check"
                | "service unavailable"
                | "bad gateway"
        )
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
        // v0.24.11 (ADR-0039): reqwest follows up to ten redirects by default, and it
        // does it *inside* `send()` — so every hop after the first would be a fetch
        // `ensure_previewable` never got to look at, and a public URL bouncing to
        // `http://127.0.0.1/` would walk straight around the guard. Redirects are
        // followed by `fetch_and_follow` instead, which re-validates each hop.
        // This must not be relaxed back to `Policy::limited`: reqwest's policy
        // callback is synchronous and cannot resolve a hostname, so it can only ever
        // check literal-IP targets.
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())
}

/// Append one chunk of an HTML response to `buf`, never past `cap`, and say whether
/// reading can stop: the cap is reached or `</head` has arrived (everything a preview
/// reads is in the head). The search starts a few bytes back so a tag split across two
/// chunks is still found.
fn push_html_chunk(buf: &mut Vec<u8>, chunk: &[u8], cap: usize) -> bool {
    const END: &[u8] = b"</head";
    let from = buf.len().saturating_sub(END.len() - 1);
    let room = cap.saturating_sub(buf.len());
    buf.extend_from_slice(&chunk[..chunk.len().min(room)]);
    buf.len() >= cap || buf[from..].windows(END.len()).any(|w| w.eq_ignore_ascii_case(END))
}

/// Read an HTML page's head: chunk by chunk, stopping at `</head>` or `cap`.
async fn read_html_head(mut resp: reqwest::Response, cap: usize) -> Result<Vec<u8>, String> {
    let mut buf: Vec<u8> = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        if push_html_chunk(&mut buf, &chunk, cap) {
            break;
        }
    }
    Ok(buf)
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

/// Where a preview URL actually points, once parsing has normalised it. Pure, so the
/// interesting half of the guard is testable without a socket or a network.
///
/// The split matters: an IP **literal** is decided on the spot, a **domain** needs a
/// resolution, and only the second can go stale between the check and the connection.
#[derive(Debug, PartialEq, Eq)]
pub enum PreviewHost {
    Ip(std::net::IpAddr),
    /// Host and port, ready to hand to a resolver.
    Domain(String, u16),
}

/// Would fetching this address turn the desktop into a proxy for its own network
/// position? Pure and exhaustively tested — every range here is one the requester
/// could not otherwise reach.
///
/// Note the CGNAT arm: `100.64.0.0/10` is Tailscale's range, so a tailnet-hosted page
/// is refused too. That is deliberate, and is what the Settings opt-out is for.
pub fn is_forbidden_preview_target(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            let o = v4.octets();
            // 100.64.0.0/10. Spelled as a range rather than the bit-twiddle it is —
            // `server::detect_lan_addr` spells the same range the same way, and the
            // one published version of this check written as a mask had it wrong.
            let cgnat = o[0] == 100 && (64..=127).contains(&o[1]);
            v4.is_loopback()
                || v4.is_unspecified()
                || v4.is_private()
                || v4.is_link_local() // 169.254.0.0/16 — includes cloud metadata
                || v4.is_broadcast()
                || v4.is_multicast()
                || cgnat
        }
        std::net::IpAddr::V6(v6) => {
            let seg = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (seg[0] & 0xffc0) == 0xfe80 // fe80::/10 link-local
                || (seg[0] & 0xfe00) == 0xfc00 // fc00::/7 unique-local
                // `::ffff:a.b.c.d` and `::a.b.c.d` are the same address wearing a
                // different notation — check the v4 rules against what they mean.
                || matches!(
                    v6.to_ipv4(),
                    Some(v4) if is_forbidden_preview_target(std::net::IpAddr::V4(v4))
                )
        }
    }
}

/// Parse a preview URL and say what it points at. Pure.
///
/// **Parsing, not prefix-matching, is the point.** The old check was
/// `url.starts_with("http://")`, which says nothing about the host — and a host can be
/// written as `2130706433`, `0x7f.0.0.1` or `[::ffff:127.0.0.1]` and still mean
/// loopback. `Url` normalises every one of those to the address it denotes before we
/// look at it.
pub fn preview_host_of(raw: &str) -> Result<PreviewHost, String> {
    let url = reqwest::Url::parse(raw.trim())
        .map_err(|_| "that is not a URL this can preview".to_string())?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("only http(s) URLs can be previewed".to_string());
    }
    let host = url.host_str().filter(|h| !h.is_empty()).ok_or("that URL has no host")?;
    // A trailing dot is a legal FQDN ("example.com.") and an IPv6 literal arrives
    // bracketed ("[::1]") — strip both before trying to read the host as an address.
    let bare = host.trim_end_matches('.');
    let bare = bare.strip_prefix('[').and_then(|h| h.strip_suffix(']')).unwrap_or(bare);
    if let Ok(ip) = bare.parse::<std::net::IpAddr>() {
        return Ok(PreviewHost::Ip(ip));
    }
    if bare.is_empty() {
        return Err("that URL has no host".to_string());
    }
    Ok(PreviewHost::Domain(bare.to_string(), url.port_or_known_default().unwrap_or(80)))
}

/// The guard itself: refuse anything the requester could not have reached on its own.
///
/// `allow_private` is the Settings opt-out (`allow_private_link_previews`). It relaxes
/// the **address** check only — the scheme allowlist holds either way, because
/// `file://` was never a preview target under any setting.
///
/// **DNS is resolved here, and reqwest resolves it again at connect time.** That gap
/// is real (a rebinding record could answer differently the second time) and is
/// accepted: closing it needs a pinned custom resolver, which is a larger change than
/// this finding warrants for a single-user local app. What it does close is the whole
/// wildcard-DNS family — `127.0.0.1.nip.io` and its relatives resolve here, and are
/// refused here.
async fn ensure_previewable(raw: &str, allow_private: bool) -> Result<(), String> {
    let host = preview_host_of(raw)?;
    if allow_private {
        return Ok(()); // scheme already checked above; only the address check relaxes
    }
    match host {
        PreviewHost::Ip(ip) if is_forbidden_preview_target(ip) => Err(format!(
            "refusing to preview {ip}: that address is on your own machine or network"
        )),
        PreviewHost::Ip(_) => Ok(()),
        PreviewHost::Domain(host, port) => {
            let mut addrs = tokio::net::lookup_host((host.as_str(), port))
                .await
                .map_err(|e| format!("could not look up {host}: {e}"))?
                .peekable();
            if addrs.peek().is_none() {
                return Err(format!("{host} has no address"));
            }
            // EVERY answer, not just the first: a name that resolves to one public
            // address and one loopback address is the interesting case, not an edge one.
            for addr in addrs {
                if is_forbidden_preview_target(addr.ip()) {
                    return Err(format!(
                        "refusing to preview {host}: it resolves to {}, on your own \
                         machine or network",
                        addr.ip()
                    ));
                }
            }
            Ok(())
        }
    }
}

/// Resolve a `Location` header against the URL that produced it. Pure.
///
/// A `Location` may be relative (`/en/`, `../x`) as well as absolute, so this is
/// `Url::join` rather than a string concat — and joining is what makes a relative hop
/// inherit the current host instead of quietly becoming a different one.
pub fn redirect_target(current: &str, location: &str) -> Result<String, String> {
    reqwest::Url::parse(current)
        .map_err(|e| e.to_string())?
        .join(location.trim())
        .map(|u| u.to_string())
        .map_err(|_| format!("redirected to something that is not a URL: {location}"))
}

/// GET a URL, validating **every** hop, and return the response together with the URL
/// it finally came from.
///
/// The final URL is returned because `absolutize` needs it: an `og:image` written as
/// `/hero.png` on a page that redirected from `example.com` to `cdn.example.com`
/// resolves against the *second* host. Before v0.24.11 reqwest followed the redirect
/// internally and the original URL was still used as the base, which was quietly wrong
/// even before it was a security question.
async fn fetch_and_follow(
    client: &reqwest::Client,
    url: &str,
    allow_private: bool,
) -> Result<(String, reqwest::Response), String> {
    let mut current = url.trim().to_string();
    // `MAX_REDIRECTS + 1` attempts: the original request, plus that many hops.
    for _ in 0..=MAX_REDIRECTS {
        ensure_previewable(&current, allow_private).await?;
        let resp = client.get(&current).send().await.map_err(|e| e.to_string())?;
        if !resp.status().is_redirection() {
            return Ok((current, resp));
        }
        let location = resp
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| format!("{current} redirected without saying where to"))?;
        current = redirect_target(&current, location)?;
    }
    Err(format!("{url} redirected more than {MAX_REDIRECTS} times"))
}

/// Fetch a URL's preview: page metadata, plus the `og:image` bytes when there is one.
/// Network-touching half — kept thin, with every decision that can be tested pushed
/// into `parse_preview` / `absolutize` / `preview_host_of` / `redirect_target` above.
///
/// `allow_private` comes from `VaultConfig::allow_private_link_previews` and is passed
/// in rather than read here, so this stays callable without an `AppHandle`.
pub async fn fetch_preview(url: &str, allow_private: bool) -> Result<Fetched, String> {
    let client = client()?;
    let (final_url, resp) = fetch_and_follow(&client, url, allow_private).await?;
    if !resp.status().is_success() {
        return Err(format!("{url} returned {}", resp.status()));
    }
    let html_bytes = read_html_head(resp, MAX_HTML).await?;
    let html = String::from_utf8_lossy(&html_bytes);
    let preview = parse_preview(&html);
    // v0.31.3: an error or bot-check page that answered 200 is a failed fetch, not a
    // name. Failing (rather than storing nothing) tells the user why the card has no
    // title, and lets the normal retry try again later (a bot check can clear).
    if let Some(t) = preview.title.as_deref().filter(|t| error_page_title(t)) {
        return Err(format!("{url} answered with an error page (\"{t}\")"));
    }

    let mut image = None;
    // The og:image target comes out of the fetched page, i.e. from whoever controls
    // that page — so it is exactly as untrusted as the URL we were handed, and goes
    // through the same guard rather than inheriting the first hop's verdict.
    if let Some(abs) = preview.image_url.as_deref().and_then(|c| absolutize(&final_url, c)) {
        // Best-effort: a page whose thumbnail 404s (or points somewhere refused) still
        // yields a titled card.
        if let Ok((_, r)) = fetch_and_follow(&client, &abs, allow_private).await {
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

    Ok(Fetched { title: preview.title, image, description: preview.description })
}

/// Write a fetched preview into the Vault.
///
/// The title goes to **`ai_title`, never `title`** — `title` is the user-owned field
/// (v0.16.1's whole lesson: a machine-written `title` permanently masks everything
/// below it in the display chain). So a bookmark you renamed keeps your name, and a
/// refresh updates the thumbnail without arguing with you about the title.
///
/// v0.31.17: the row's `synced_at` is bumped too. The phone pulls by
/// `MAX(modified_at, synced_at)` and had already pulled past the capture, so a fetched
/// title written without the bump never reached it (2026-10-02 phone run: no reply
/// bubble hours later), the bug `apply_title_summary` fixed for memos in v0.31.1.
pub fn apply_preview(
    conn: &Connection,
    vault: &Path,
    object_id: &str,
    fetched: &Fetched,
) -> Result<(), String> {
    if let Some(t) = fetched.title.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        conn.execute(
            "UPDATE objects SET ai_title = ?1, synced_at = ?3 WHERE id = ?2",
            params![t, object_id, crate::commands::objects::next_watermark(conn)?],
        )
        .map_err(|e| e.to_string())?;
    }
    set_page_description(conn, object_id, fetched.description.as_deref())?;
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

/// v0.31.3: store the page's own description beside the user's comment. A refresh that
/// finds none keeps the old one, the same rule as the thumbnail below: a page served
/// without its meta tags once shouldn't blank what the bookmark already had.
fn set_page_description(conn: &Connection, object_id: &str, description: Option<&str>) -> Result<(), String> {
    let Some(d) = description.map(str::trim).filter(|d| !d.is_empty()) else {
        return Ok(());
    };
    conn.execute(
        "INSERT INTO object_ext_bookmark (object_id, page_description) VALUES (?1, ?2) \
         ON CONFLICT(object_id) DO UPDATE SET page_description = excluded.page_description",
        params![object_id, d],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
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

    // v0.24.11: the manual path reads the same switch the drain does. A right-click
    // is a stronger signal of intent than an automatic job, but it is not proof the
    // user typed the URL — a bookmark pushed by a phone is refreshed by the same menu.
    let allow_private =
        crate::vault::read_config(&app).is_some_and(|c| c.allow_private_link_previews);
    let fetched = fetch_preview(&url, allow_private).await?;
    if fetched.is_empty() {
        return Err("no title, description or image at that URL".to_string());
    }

    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    apply_preview(conn, &vault, &object_id, &fetched)?;
    // The card's displayed name just changed, so its embedding input did too.
    let _ = crate::jobs::enqueue_embed(conn, &object_id);
    // v0.31.1: this fetch is the preview job's work done by hand. Without closing the
    // job, a failed automatic attempt kept its reason in Background work and on the
    // badge after the card had its title.
    crate::jobs::settle_jobs(conn, &object_id, "fetch_link_preview");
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

    /// Feeds `html` through `push_html_chunk` in `size`-byte chunks, as the network would.
    fn read_in_chunks(html: &[u8], size: usize, cap: usize) -> Vec<u8> {
        let mut buf = Vec::new();
        for chunk in html.chunks(size) {
            if push_html_chunk(&mut buf, chunk, cap) {
                break;
            }
        }
        buf
    }

    /// v0.31.1: a YouTube watch page carries ~700 KB of inline script before its
    /// `<title>` and `og:` tags. The old flat 64 KB read never reached them, so every
    /// YouTube bookmark ended "done" with no title and no thumbnail.
    #[test]
    fn v0_31_1_the_head_is_read_past_64_kb() {
        let page = format!(
            "<html><head><script>{}</script><title>Rick Astley - Never Gonna Give You Up - YouTube</title>\
             <meta property=\"og:title\" content=\"Never Gonna Give You Up\">\
             <meta property=\"og:image\" content=\"https://i.ytimg.com/vi/x/maxresdefault.jpg\"></head>\
             <body>{}</body></html>",
            "x".repeat(710_000),
            "y".repeat(500_000),
        );
        let buf = read_in_chunks(page.as_bytes(), 16 * 1024, MAX_HTML);
        let p = parse_preview(&String::from_utf8_lossy(&buf));
        assert_eq!(p.title.as_deref(), Some("Never Gonna Give You Up"));
        assert_eq!(p.image_url.as_deref(), Some("https://i.ytimg.com/vi/x/maxresdefault.jpg"));
        assert!(buf.len() < page.len() - 400_000, "reading stops at </head>, not at the end of the body");
    }

    #[test]
    fn v0_31_1_the_head_scan_stops_at_a_split_tag_and_never_passes_the_cap() {
        // "</head>" split across two chunks is still the end.
        let mut buf = Vec::new();
        assert!(!push_html_chunk(&mut buf, b"<head><title>t</title></HE", 1024));
        assert!(push_html_chunk(&mut buf, b"AD><body>", 1024));
        // A head that never ends stops exactly at the cap.
        let endless = "z".repeat(10_000);
        assert_eq!(read_in_chunks(endless.as_bytes(), 777, 4096).len(), 4096);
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
            description: None,
        };
        let synced = |v: &TestVault| -> i64 {
            v.conn.query_row("SELECT synced_at FROM objects WHERE id = ?1", [&id], |r| r.get(0)).unwrap()
        };
        let synced_before = synced(&v);
        apply_preview(&v.conn, v.vault_path(), &id, &first).unwrap();
        // v0.31.17: the phone must pull the fetched title, so the watermark moves.
        assert!(synced(&v) > synced_before, "a fetched title must bump synced_at");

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
            description: None,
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
            &Fetched {
                title: Some("T".into()),
                image: Some((b"thumb".to_vec(), "image/png".into())),
                description: None,
            },
        )
        .unwrap();
        apply_preview(
            &v.conn,
            v.vault_path(),
            &id,
            &Fetched { title: Some("T2".into()), image: None, description: None },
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


    // ---- v0.24.11 (ADR-0039): the preview target guard ---------------------

    /// Every range here is one the *requester* could not have reached — which is the
    /// whole definition of the hole. Spelled out address by address rather than
    /// re-deriving the predicate, for the same reason v0.24.7's box test spells CSS
    /// heights out: a test written in terms of the function agrees with whatever the
    /// function says.
    #[test]
    fn v0_24_11_forbidden_preview_targets_cover_what_the_requester_cannot_reach() {
        let forbid = |s: &str| is_forbidden_preview_target(s.parse().unwrap());

        // v4: loopback, unspecified, RFC1918, link-local (incl. cloud metadata),
        // CGNAT/tailnet, broadcast, multicast.
        for addr in [
            "127.0.0.1",
            "127.1.2.3",
            "0.0.0.0",
            "10.0.0.5",
            "172.16.0.1",
            "172.31.255.254",
            "192.168.1.1",
            "169.254.1.1",
            "169.254.169.254", // the cloud-metadata address specifically
            "100.64.0.1",      // CGNAT / Tailscale, low end
            "100.127.255.254", // CGNAT / Tailscale, high end
            "255.255.255.255",
            "224.0.0.1",
        ] {
            assert!(forbid(addr), "{addr} must be refused");
        }

        // v6: loopback, unspecified, link-local, unique-local, multicast, and the two
        // notations that write a v4 address inside a v6 one.
        for addr in [
            "::1",
            "::",
            "fe80::1",
            "febf::1",
            "fc00::1",
            "fd12:3456::1",
            "ff02::1",
            "::ffff:127.0.0.1", // IPv4-mapped loopback
            "::ffff:192.168.0.1",
            "::127.0.0.1", // IPv4-compatible loopback
        ] {
            assert!(forbid(addr), "{addr} must be refused");
        }

        // And the public internet, which is the entire point of the feature, is not.
        for addr in [
            "1.1.1.1",
            "8.8.8.8",
            "142.250.190.78",
            "172.32.0.1",    // just outside 172.16/12
            "172.15.255.255", // just below it
            "100.63.255.255", // just below CGNAT
            "100.128.0.1",    // just above CGNAT
            "2606:4700::1111",
            "::ffff:8.8.8.8",
        ] {
            assert!(!forbid(addr), "{addr} must be allowed");
        }
    }

    /// The reason the check parses instead of prefix-matching. Each of these is a
    /// legal way to write an address the old `starts_with("http://")` test waved
    /// through, and `Url` folds them all back to what they denote.
    #[test]
    fn v0_24_11_preview_host_normalises_the_ways_an_address_can_be_written() {
        let host = |s: &str| preview_host_of(s).unwrap();
        let loopback: std::net::IpAddr = "127.0.0.1".parse().unwrap();

        assert_eq!(host("http://127.0.0.1/"), PreviewHost::Ip(loopback));
        assert_eq!(host("http://2130706433/"), PreviewHost::Ip(loopback), "decimal");
        assert_eq!(host("http://0x7f000001/"), PreviewHost::Ip(loopback), "hex");
        assert_eq!(host("http://0177.0.0.1/"), PreviewHost::Ip(loopback), "octal");
        assert_eq!(
            host("http://[::1]:8080/x"),
            PreviewHost::Ip("::1".parse().unwrap()),
            "an IPv6 literal arrives bracketed and must not be read as a domain",
        );

        // A domain keeps its port, defaulted from the scheme when absent — that pair
        // is what the resolver is handed.
        assert_eq!(
            host("https://example.com/a/b?c=d"),
            PreviewHost::Domain("example.com".into(), 443),
        );
        assert_eq!(host("http://example.com/"), PreviewHost::Domain("example.com".into(), 80));
        assert_eq!(host("http://example.com:8080/"), PreviewHost::Domain("example.com".into(), 8080));
        assert_eq!(
            host("http://example.com./"),
            PreviewHost::Domain("example.com".into(), 80),
            "a trailing dot is a legal FQDN and must not become a different host",
        );

        // Case that motivates resolving rather than pattern-matching the *name*: this
        // is a public-looking hostname whose whole purpose is resolving to loopback.
        // It is a Domain here; `ensure_previewable` is what refuses it, after lookup.
        assert!(matches!(host("http://127.0.0.1.nip.io/"), PreviewHost::Domain(..)));
    }

    /// The scheme allowlist is not a setting, and a URL with no host is not a target.
    #[test]
    fn v0_24_11_preview_host_rejects_non_http_schemes_and_hostless_urls() {
        for raw in ["file:///C:/Windows/win.ini", "ftp://example.com/x", "data:text/html,hi"] {
            assert!(preview_host_of(raw).is_err(), "{raw} must not be previewable");
        }
        assert!(preview_host_of("not a url at all").is_err());
        assert!(preview_host_of("").is_err());
        assert!(preview_host_of("http://").is_err(), "a scheme with no authority is not a target");

        // Not an error, and worth pinning: the URL parser skips the extra slash and
        // reads `no-host` as the authority, so this is `http://no-host/` and not a
        // hostless URL. Checked rather than assumed — the first version of this test
        // asserted the opposite and was wrong about which half was broken.
        assert_eq!(
            preview_host_of("http:///no-host").unwrap(),
            PreviewHost::Domain("no-host".into(), 80),
        );
    }

    /// A `Location` may be relative, and joining is what keeps a relative hop on the
    /// host it came from instead of letting a bare path become a new origin.
    #[test]
    fn v0_24_11_redirect_target_joins_relative_and_absolute_locations() {
        let from = "https://example.com/posts/1?x=2";
        assert_eq!(redirect_target(from, "/en/").unwrap(), "https://example.com/en/");
        assert_eq!(redirect_target(from, "2").unwrap(), "https://example.com/posts/2");
        assert_eq!(
            redirect_target(from, "https://cdn.example.com/a").unwrap(),
            "https://cdn.example.com/a",
        );
        assert_eq!(
            redirect_target(from, "//other.test/a").unwrap(),
            "https://other.test/a",
            "protocol-relative inherits the scheme, not the host",
        );
        // The hop that motivates re-validating rather than trusting the first check.
        assert_eq!(
            redirect_target("https://evil.test/", "http://127.0.0.1:8080/admin").unwrap(),
            "http://127.0.0.1:8080/admin",
        );
        assert!(redirect_target(from, "http://[not-an-address/").is_err());
    }

    /// The guard end to end, on the paths that need no resolver: an IP literal is
    /// decided on the spot, and the opt-out relaxes the **address** check only.
    ///
    /// Deliberately no hostname case — that would put a live DNS lookup in the suite,
    /// which is a network dependency, not a test. `preview_host_of` above covers the
    /// parsing half and `is_forbidden_preview_target` covers the deciding half; the
    /// resolve-and-check loop between them is the part `docs/records/user_test.md` settles.
    #[tokio::test]
    async fn v0_24_11_ensure_previewable_refuses_literals_and_honours_the_opt_out() {
        // Off (the default): a private literal is refused, and the message says where
        // the address is rather than just "forbidden" — a failed job has to explain
        // itself (ADR-0030).
        let err = ensure_previewable("http://127.0.0.1:8080/", false).await.unwrap_err();
        assert!(err.contains("127.0.0.1"), "the reason must name the address: {err}");
        assert!(ensure_previewable("http://169.254.169.254/latest/meta-data/", false)
            .await
            .is_err());
        assert!(ensure_previewable("http://192.168.1.1/", false).await.is_err());
        assert!(ensure_previewable("http://[::1]/", false).await.is_err());

        // On: the same addresses pass...
        assert!(ensure_previewable("http://127.0.0.1:8080/", true).await.is_ok());
        assert!(ensure_previewable("http://192.168.1.1/", true).await.is_ok());

        // ...but the scheme allowlist is not part of the bargain. `file://` is refused
        // at every setting, because it was never a preview target under any of them.
        assert!(ensure_previewable("file:///C:/Windows/win.ini", true).await.is_err());
        assert!(ensure_previewable("ftp://example.com/", true).await.is_err());
    }

    /// The wiring, not the policy: `fetch_preview` must refuse **before** it opens a
    /// socket. Hermetic because that is the claim — nothing is listening on
    /// `127.0.0.1:9` in the suite, so a version of this that reached the network would
    /// fail with a connection error instead of the refusal, and the assertion on the
    /// message is what tells the two apart.
    ///
    /// This is the non-vacuity check for the whole guard: every other test here calls
    /// the validator directly, and a validator nothing calls passes them all.
    #[tokio::test]
    async fn v0_24_11_fetch_preview_refuses_a_private_target_without_touching_the_network() {
        // `unwrap_err` is avoided on purpose: `Fetched` carries up to 5MB of image
        // bytes and deriving `Debug` on it to satisfy the assertion would put them in
        // a panic message.
        let Err(err) = fetch_preview("http://127.0.0.1:9/", false).await else {
            panic!("a loopback target must be refused, not fetched");
        };
        assert!(
            err.contains("your own machine or network"),
            "must be the guard's refusal, not a connection error: {err}"
        );

        // Same for the scheme half — `fetch_and_follow` validates before it sends, so
        // a refused scheme never becomes a request either.
        let Err(err) = fetch_preview("file:///C:/Windows/win.ini", false).await else {
            panic!("file:// must be refused");
        };
        assert!(err.contains("http(s)"), "{err}");
    }

    #[test]
    fn v0_17_2_absolutize_handles_protocol_and_root_relative_images() {
        let base = "https://example.com/posts/1?x=2";
        assert_eq!(absolutize(base, "https://cdn.x/a.png").as_deref(), Some("https://cdn.x/a.png"));
        assert_eq!(absolutize(base, "//cdn.x/a.png").as_deref(), Some("https://cdn.x/a.png"));
        assert_eq!(absolutize(base, "/img/a.png").as_deref(), Some("https://example.com/img/a.png"));
        assert_eq!(absolutize(base, "a.png"), None, "path-relative is skipped, not guessed");
    }

    /// v0.31.3: the page's own description, from the first source present, decoded,
    /// with its whitespace collapsed and its length capped.
    #[test]
    fn v0_31_3_parse_preview_reads_the_description() {
        let all = r#"<head><meta name="description" content="Meta text.">
            <meta name="twitter:description" content="Card text.">
            <meta property="og:description" content="Open Graph &amp; friends,
                on two lines."></head>"#;
        assert_eq!(parse_preview(all).description.as_deref(), Some("Open Graph & friends, on two lines."));

        let tw = r#"<meta name="description" content="Meta text."><meta name="twitter:description" content="Card text.">"#;
        assert_eq!(parse_preview(tw).description.as_deref(), Some("Card text."), "twitter beats plain meta");

        let meta = r#"<META NAME="Description" CONTENT="Plain meta.">"#;
        assert_eq!(parse_preview(meta).description.as_deref(), Some("Plain meta."));

        let long = format!(r#"<meta name="description" content="{}">"#, "word ".repeat(400));
        let d = parse_preview(&long).description.unwrap();
        assert!(d.chars().count() <= MAX_DESCRIPTION_CHARS, "{} chars", d.chars().count());

        assert_eq!(parse_preview(r#"<meta name="description" content="   ">"#).description, None);
        assert_eq!(parse_preview("<title>Only a title</title>").description, None);
    }

    /// v0.31.3: soft 404s and bot checks answer 200; their titles must not become a
    /// bookmark's name. Real titles that merely contain the words must pass.
    #[test]
    fn v0_31_3_error_page_titles_are_recognised() {
        for t in [
            "404",
            "404 Not Found",
            "Error 404",
            "503 Service Unavailable",
            "HTTP 403 - Forbidden",
            "Page Not Found | BBC",
            "Not Found",
            "Access denied",
            "Just a moment...",
            "Just a moment…",
            "Attention Required! | Cloudflare",
            "Are you a robot?",
            "Something went wrong - Example",
            "Error",
        ] {
            assert!(error_page_title(t), "{t} is an error page");
        }
        for t in [
            "Not Found: A Memoir",
            "The 404 Project",
            "Error correction codes explained",
            "4040 Main Street",
            "Rick Astley - Never Gonna Give You Up - YouTube",
            "Tesseract - Wikipedia",
            "Access Denied (2023 film) - Wikipedia",
        ] {
            assert!(!error_page_title(t), "{t} is a real title");
        }
    }

    /// v0.31.3: a preview stores the description beside the user's comment without
    /// touching it, and a refresh that finds none keeps the old one (like the thumbnail).
    #[test]
    fn v0_31_3_apply_preview_stores_the_description_beside_the_comment() {
        let v = TestVault::new();
        let id = make_bookmark(&v.conn, "https://example.com/talk");
        crate::commands::objects::set_bookmark_comment_core(&v.conn, &id, Some("for the study group")).unwrap();

        let fetched = Fetched { title: Some("A talk".into()), image: None, description: Some("On spaced repetition.".into()) };
        apply_preview(&v.conn, v.vault_path(), &id, &fetched).unwrap();
        let row = || -> (Option<String>, Option<String>) {
            v.conn
                .query_row(
                    "SELECT comment, page_description FROM object_ext_bookmark WHERE object_id = ?1",
                    [&id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .unwrap()
        };
        assert_eq!(row(), (Some("for the study group".into()), Some("On spaced repetition.".into())));

        let refresh = Fetched { title: Some("A talk".into()), image: None, description: None };
        apply_preview(&v.conn, v.vault_path(), &id, &refresh).unwrap();
        assert_eq!(row().1.as_deref(), Some("On spaced repetition."), "a refresh without one keeps it");
    }
}
