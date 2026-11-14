//! v0.32 (ADR-0055): the API smoke test's client. Since v0.32 the desktop serves nothing
//! but iroh, so `curl` can't reach it; this pairs as a throwaway device against a running
//! **test** desktop and exercises the routes `scripts/api-smoke.ps1` always covered, over
//! the same transport the phone uses (one HTTP/1.1 request per QUIC stream, the send half
//! finished after the body).
//!
//! Run it through `scripts/api-smoke.ps1`, which passes these flags on:
//!
//! ```text
//! cargo run --example iroh_smoke -- --endpoint-id <desktop key> --code <pairing code>
//!     [--addr <ip:port>]... [--relay <url>] [--keep-device]
//!     [--key-file <path> --token <token>]
//! ```
//!
//! `--endpoint-id`, `--addr` and `--relay` are what the pairing QR carries (Settings →
//! Phone sync → Show pairing code). Without `--token` it pairs first: approve the request
//! on the desktop, checking the short code it prints matches the dialog. `--key-file`
//! keeps the throwaway key between runs, so a `--token` from an earlier `--keep-device` run
//! can be used again (a token only works from the key it paired with).
//!
//! It leaves a device row named "api-smoke". The last step disconnects it unless
//! `--keep-device` is given.

use desktop_lib::iroh_smoke_support::{client, short_code, ALPN, NOT_PAIRED_CODE};
use http_body_util::{BodyExt, Full};
use hyper::body::Bytes;
use hyper::header::{HeaderMap, AUTHORIZATION, CONTENT_TYPE, HOST};
use hyper::{Method, StatusCode};
use iroh::endpoint::{presets, Connection, ConnectionError};
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayMode, RelayUrl, SecretKey};
use serde_json::{json, Value};
use std::time::{Duration, Instant};

const VAULT_ID_HEADER: &str = "x-tesseract-vault-id";

#[derive(Default)]
struct Args {
    endpoint_id: Option<String>,
    addrs: Vec<String>,
    relay: Option<String>,
    code: Option<String>,
    token: Option<String>,
    key_file: Option<String>,
    keep_device: bool,
}

fn parse_args() -> Result<Args, String> {
    let mut args = Args::default();
    let mut it = std::env::args().skip(1);
    while let Some(flag) = it.next() {
        let mut value = || it.next().ok_or(format!("{flag} needs a value"));
        match flag.as_str() {
            "--endpoint-id" => args.endpoint_id = Some(value()?),
            "--addr" => args.addrs.push(value()?),
            "--relay" => args.relay = Some(value()?).filter(|v| !v.is_empty()),
            "--code" => args.code = Some(value()?).filter(|v| !v.is_empty()),
            "--token" => args.token = Some(value()?).filter(|v| !v.is_empty()),
            "--key-file" => args.key_file = Some(value()?).filter(|v| !v.is_empty()),
            "--keep-device" => args.keep_device = true,
            other => return Err(format!("unknown flag {other}")),
        }
    }
    Ok(args)
}

/// The throwaway device key: read from `--key-file` if it holds one, else new (and saved
/// there, when a path was given).
fn device_key(path: Option<&str>) -> Result<SecretKey, String> {
    if let Some(path) = path {
        if let Ok(bytes) = std::fs::read(path) {
            let bytes: [u8; 32] = bytes.try_into().map_err(|_| format!("{path} is not a 32-byte key"))?;
            return Ok(SecretKey::from_bytes(&bytes));
        }
    }
    let key = SecretKey::generate();
    if let Some(path) = path {
        std::fs::write(path, key.to_bytes()).map_err(|e| format!("could not save the key to {path}: {e}"))?;
    }
    Ok(key)
}

async fn endpoint(secret: SecretKey, relay: Option<&RelayUrl>) -> Result<Endpoint, String> {
    let mode = match relay {
        Some(url) => RelayMode::custom([url.clone()]),
        None => RelayMode::Default,
    };
    Endpoint::builder(presets::Minimal)
        .secret_key(secret)
        .relay_mode(mode)
        .bind()
        .await
        .map_err(|e| e.to_string())
}

struct Reply {
    status: StatusCode,
    headers: HeaderMap,
    body: Vec<u8>,
}

impl Reply {
    fn json(&self) -> Result<Value, String> {
        serde_json::from_slice(&self.body).map_err(|e| format!("not JSON ({e}): {}", self.text()))
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    fn expect(self, want: StatusCode) -> Result<Self, String> {
        if self.status == want {
            Ok(self)
        } else {
            Err(format!("expected {want}, got {}: {}", self.status, self.text()))
        }
    }
}

struct Desktop {
    conn: Connection,
    token: Option<String>,
}

impl Desktop {
    async fn call(&self, method: Method, path: &str, auth: Auth<'_>, body: Option<(&str, Vec<u8>)>) -> Result<Reply, String> {
        let mut req = hyper::Request::builder().method(method).uri(path).header(HOST, "desktop");
        let token = match auth {
            Auth::Mine => self.token.as_deref(),
            Auth::None => None,
            Auth::This(t) => Some(t),
        };
        if let Some(token) = token {
            req = req.header(AUTHORIZATION, format!("Bearer {token}"));
        }
        let bytes = match body {
            Some((content_type, bytes)) => {
                req = req.header(CONTENT_TYPE, content_type);
                bytes
            }
            None => Vec::new(),
        };
        let res = client::send(&self.conn, req.body(Full::new(Bytes::from(bytes))).map_err(|e| e.to_string())?).await?;
        let (parts, body) = res.into_parts();
        let body = body.collect().await.map_err(|e| e.to_string())?.to_bytes().to_vec();
        Ok(Reply { status: parts.status, headers: parts.headers, body })
    }

    async fn get(&self, path: &str) -> Result<Reply, String> {
        self.call(Method::GET, path, Auth::Mine, None).await
    }

    async fn send_json(&self, method: Method, path: &str, auth: Auth<'_>, body: &Value) -> Result<Reply, String> {
        self.call(method, path, auth, Some(("application/json", body.to_string().into_bytes()))).await
    }
}

#[derive(Clone, Copy)]
enum Auth<'a> {
    Mine,
    None,
    This(&'a str),
}

async fn step<F: std::future::Future<Output = Result<(), String>>>(name: &str, body: F) -> Result<(), String> {
    println!("== {name} ==");
    body.await.map_err(|e| format!("{name}: {e}"))?;
    println!("  ok");
    Ok(())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64
}

fn has_vault_id(reply: &Reply) -> bool {
    reply.headers.contains_key(VAULT_ID_HEADER)
}

/// A connection the desktop refused or cut off with `NOT_PAIRED_CODE`.
async fn closed_as_not_paired(conn: &Connection) -> bool {
    match tokio::time::timeout(Duration::from_secs(10), conn.closed()).await {
        Ok(ConnectionError::ApplicationClosed(close)) => close.error_code.into_inner() == NOT_PAIRED_CODE as u64,
        _ => false,
    }
}

#[tokio::main]
async fn main() {
    if let Err(e) = run().await {
        eprintln!("\nFAILED: {e}");
        std::process::exit(1);
    }
    println!("\nAll scripted checks passed.");
}

async fn run() -> Result<(), String> {
    let args = parse_args()?;
    let desktop_id: EndpointId = args
        .endpoint_id
        .as_deref()
        .ok_or("pass --endpoint-id <the desktop key from the pairing pane>")?
        .parse()
        .map_err(|e| format!("--endpoint-id isn't a key: {e}"))?;
    let relay = args.relay.as_deref().map(str::parse::<RelayUrl>).transpose().map_err(|e| format!("--relay: {e}"))?;
    let mut addr = EndpointAddr::new(desktop_id);
    if let Some(url) = &relay {
        addr = addr.with_relay_url(url.clone());
    }
    for a in &args.addrs {
        addr = addr.with_ip_addr(a.parse().map_err(|e| format!("--addr {a}: {e}"))?);
    }

    let secret = device_key(args.key_file.as_deref())?;
    println!("This device's key: {} (short code {})", secret.public(), short_code(&secret.public()));
    let me = endpoint(secret, relay.as_ref()).await?;
    let conn = tokio::time::timeout(Duration::from_secs(30), me.connect(addr.clone(), ALPN))
        .await
        .map_err(|_| "no connection to the desktop within 30 s (is Phone sync on, and the code showing?)")?
        .map_err(|e| format!("could not connect to the desktop: {e}"))?;
    let mut desktop = Desktop { conn, token: args.token.clone() };

    // --- Pair (v0.21, v0.32 D5) --------------------------------------------------------
    if desktop.token.is_none() {
        let code = args.code.clone().ok_or("pass --code <pairing code>, or --token with --key-file from an earlier run")?;
        step("POST /pair -> waits for desktop approval", async {
            println!("  Approve on the desktop now; the dialog should show {}.", short_code(&me.id()));
            let body = json!({ "code": code, "deviceName": "api-smoke", "platform": "android" });
            let r = desktop.send_json(Method::POST, "/pair", Auth::None, &body).await?.expect(StatusCode::OK)?.json()?;
            let token = r["token"].as_str().ok_or("no token in the answer")?;
            println!("  paired as deviceId={} (it disconnects itself at the end)", r["deviceId"]);
            desktop.token = Some(token.to_string());
            Ok(())
        })
        .await?;

        step("POST /pair again from the paired key -> 409", async {
            let body = json!({ "code": code, "deviceName": "api-smoke-second", "platform": "android" });
            desktop.send_json(Method::POST, "/pair", Auth::None, &body).await?.expect(StatusCode::CONFLICT)?;
            Ok(())
        })
        .await?;

        step("POST /pair with a bogus code -> refused", async {
            let body = json!({ "code": "00000000000000000000000000000000", "deviceName": "nope", "platform": "ios" });
            let r = desktop.send_json(Method::POST, "/pair", Auth::None, &body).await?;
            if ![StatusCode::UNAUTHORIZED, StatusCode::CONFLICT, StatusCode::GONE].contains(&r.status) {
                return Err(format!("expected 401/409/410, got {}", r.status));
            }
            Ok(())
        })
        .await?;
    }

    // --- The transport's own gates (v0.32 D2, D3) ---------------------------------------
    step("An unknown key is refused at the handshake (0x7401)", async {
        let stranger = endpoint(SecretKey::generate(), relay.as_ref()).await?;
        match stranger.connect(addr.clone(), ALPN).await {
            Err(_) => Ok(()),
            Ok(conn) => {
                let _ = client::send(&conn, hyper::Request::get("/health").header(HOST, "desktop").body(Full::new(Bytes::new())).unwrap()).await;
                if closed_as_not_paired(&conn).await {
                    Ok(())
                } else {
                    Err("a stranger's connection stayed open; is a pairing code still on screen?".into())
                }
            }
        }
    })
    .await?;

    step("GET /health (with token): irohAddrs and relayUrl, no lanFallbackEnabled", async {
        let r = desktop.get("/health").await?.expect(StatusCode::OK)?.json()?;
        if r["ok"] != true || r["vaultId"].as_str().is_none() {
            return Err(format!("unexpected body {r}"));
        }
        if !r["irohAddrs"].is_array() || r.get("relayUrl").is_none() {
            return Err(format!("irohAddrs/relayUrl missing (D7 address refresh): {r}"));
        }
        if r.get("lanFallbackEnabled").is_some() {
            return Err("lanFallbackEnabled is still served".into());
        }
        println!("  vaultId={} irohAddrs={} relayUrl={}", r["vaultId"], r["irohAddrs"], r["relayUrl"]);
        Ok(())
    })
    .await?;

    step("GET /health (no token) -> 401 naming the Vault", async {
        let r = desktop.call(Method::GET, "/health", Auth::None, None).await?.expect(StatusCode::UNAUTHORIZED)?;
        if !has_vault_id(&r) {
            return Err("the 401 to a paired key is missing x-tesseract-vault-id".into());
        }
        Ok(())
    })
    .await?;

    step("GET /health (wrong token) -> 401 naming the Vault", async {
        let r = desktop.call(Method::GET, "/health", Auth::This("wrong"), None).await?.expect(StatusCode::UNAUTHORIZED)?;
        if !has_vault_id(&r) {
            return Err("the 401 is missing x-tesseract-vault-id".into());
        }
        Ok(())
    })
    .await?;

    // --- Objects -----------------------------------------------------------------------
    step("GET /objects?since=0 (paginated envelope)", async {
        let r = desktop.get("/objects?since=0&limit=500").await?.expect(StatusCode::OK)?.json()?;
        if r["serverTime"].is_null() {
            return Err("serverTime missing".into());
        }
        println!("  {} object(s)", r["objects"].as_array().map_or(0, Vec::len));
        Ok(())
    })
    .await?;

    let smoke_id = uuid::Uuid::now_v7().to_string();
    let now = now_ms();
    let note = json!({ "id": smoke_id, "type": "note", "title": "api-smoke", "content": "hello from iroh_smoke",
        "source": "capture_stream", "createdAt": now, "modifiedAt": now });
    let mut smoke_modified = 0;
    step("POST /objects (idempotent upsert), visible in the next pull", async {
        let r1 = desktop.send_json(Method::POST, "/objects", Auth::Mine, &note).await?.expect(StatusCode::OK)?.json()?;
        let r2 = desktop.send_json(Method::POST, "/objects", Auth::Mine, &note).await?.expect(StatusCode::OK)?.json()?;
        if r1["id"] != r2["id"] {
            return Err("a repeat POST made a different id".into());
        }
        let pull = desktop.get(&format!("/objects?since={}&limit=500", now - 1)).await?.json()?;
        if !pull["objects"].as_array().is_some_and(|o| o.iter().any(|x| x["id"] == smoke_id.as_str())) {
            return Err("the pushed Object is not in the next pull".into());
        }
        smoke_modified = r1["modifiedAt"].as_i64().unwrap_or_default();
        Ok(())
    })
    .await?;

    step("PATCH /objects/:id (fresh applies, stale -> 409)", async {
        let patch = json!({ "title": "api-smoke (edited)", "modifiedAt": smoke_modified });
        let path = format!("/objects/{smoke_id}");
        let r = desktop.send_json(Method::PATCH, &path, Auth::Mine, &patch).await?.expect(StatusCode::OK)?.json()?;
        if r["title"] != "api-smoke (edited)" {
            return Err("the title did not change".into());
        }
        desktop.send_json(Method::PATCH, &path, Auth::Mine, &patch).await?.expect(StatusCode::CONFLICT)?;
        Ok(())
    })
    .await?;

    step("PATCH deleted=true -> deletedAt in the next pull; GET /tombstones answers", async {
        let all = desktop.get("/objects?since=0&limit=500").await?.json()?;
        let row = all["objects"].as_array().and_then(|o| o.iter().find(|x| x["id"] == smoke_id.as_str()).cloned()).ok_or("the Object is gone")?;
        let modified = row["modifiedAt"].as_i64().unwrap_or_default();
        desktop.send_json(Method::PATCH, &format!("/objects/{smoke_id}"), Auth::Mine, &json!({ "deleted": true, "modifiedAt": modified })).await?.expect(StatusCode::OK)?;
        let pull = desktop.get(&format!("/objects?since={}&limit=500", modified - 1)).await?.json()?;
        let deleted = pull["objects"].as_array().and_then(|o| o.iter().find(|x| x["id"] == smoke_id.as_str()).cloned()).ok_or("not in the pull")?;
        if deleted["deletedAt"].is_null() {
            return Err("deletedAt missing".into());
        }
        desktop.get("/tombstones?since=0").await?.expect(StatusCode::OK)?;
        Ok(())
    })
    .await?;

    step("GET /collections, GET /insights?status=pending", async {
        desktop.get("/collections").await?.expect(StatusCode::OK)?;
        desktop.get("/insights?status=pending").await?.expect(StatusCode::OK)?;
        Ok(())
    })
    .await?;

    step("POST /sync/run", async {
        let r = desktop.call(Method::POST, "/sync/run", Auth::Mine, None).await?.expect(StatusCode::OK)?.json()?;
        println!("  filed={} newClusters={}", r["filed"], r["newClusters"]);
        Ok(())
    })
    .await?;

    let inbox_id = uuid::Uuid::now_v7().to_string();
    step("POST /objects with no canvasId -> lands on the Inbox", async {
        let now = now_ms();
        let body = json!({ "id": inbox_id, "type": "note", "title": "api-smoke (D8)", "content": "from the phone",
            "source": "capture_stream", "createdAt": now, "modifiedAt": now });
        let r = desktop.send_json(Method::POST, "/objects", Auth::Mine, &body).await?.expect(StatusCode::OK)?.json()?;
        if r["canvasId"].is_null() || r["canvasX"].is_null() {
            return Err(format!("expected an Inbox position: {r}"));
        }
        Ok(())
    })
    .await?;

    step("GET /tags, POST/DELETE /objects/:id/tags", async {
        let before = desktop.get("/tags").await?.json()?.as_array().map_or(0, Vec::len);
        let name = format!("api-smoke-tag-{}", &uuid::Uuid::now_v7().to_string()[..8]);
        let tag = desktop.send_json(Method::POST, &format!("/objects/{inbox_id}/tags"), Auth::Mine, &json!({ "name": name })).await?.expect(StatusCode::OK)?.json()?;
        if tag["name"] != name.as_str() {
            return Err("the tag name did not round-trip".into());
        }
        let after = desktop.get("/tags").await?.json()?.as_array().map_or(0, Vec::len);
        if after != before + 1 {
            return Err(format!("expected one new tag, {before} -> {after}"));
        }
        let id = tag["id"].as_str().ok_or("tag has no id")?;
        desktop.call(Method::DELETE, &format!("/objects/{inbox_id}/tags/{id}"), Auth::Mine, None).await?.expect(StatusCode::OK)?;
        Ok(())
    })
    .await?;

    // --- Search (v0.25; v0.32: no cleartext gate any more) -------------------------------
    step("GET /search (no token) -> 401", async {
        desktop.call(Method::GET, "/search?q=test", Auth::None, None).await?.expect(StatusCode::UNAUTHORIZED)?;
        Ok(())
    })
    .await?;

    step("GET /search -> ranked ids and the mode that ran", async {
        let r = desktop.get("/search?q=api-smoke&limit=10").await?.expect(StatusCode::OK)?.json()?;
        let ids = r["ids"].as_array().ok_or("no ids array")?;
        if !["hybrid", "keyword"].contains(&r["mode"].as_str().unwrap_or("")) || ids.len() > 10 {
            return Err(format!("unexpected answer {r}"));
        }
        println!("  {} id(s), mode={}", ids.len(), r["mode"]);
        Ok(())
    })
    .await?;

    step("GET /search with an empty q -> no ids; a hostile limit is clamped", async {
        let r = desktop.get("/search?q=").await?.expect(StatusCode::OK)?.json()?;
        if r["ids"].as_array().map_or(1, Vec::len) != 0 {
            return Err("a blank query returned ids".into());
        }
        let r = desktop.get("/search?q=api-smoke&limit=99999").await?.expect(StatusCode::OK)?.json()?;
        if r["ids"].as_array().map_or(0, Vec::len) > 500 {
            return Err("the limit clamp did not apply".into());
        }
        Ok(())
    })
    .await?;

    step("GET /objects/:id/relationships", async {
        let r = desktop.get(&format!("/objects/{inbox_id}/relationships")).await?.expect(StatusCode::OK)?.json()?;
        if !r["outgoing"].is_array() || !r["incoming"].is_array() {
            return Err("expected outgoing/incoming arrays".into());
        }
        Ok(())
    })
    .await?;

    // --- The device's own routes (v0.27) -------------------------------------------------
    step("POST /devices/me/sync-report and GET /devices/me/commands (no token) -> 401", async {
        desktop.send_json(Method::POST, "/devices/me/sync-report", Auth::None, &json!({})).await?.expect(StatusCode::UNAUTHORIZED)?;
        desktop.call(Method::GET, "/devices/me/commands", Auth::None, None).await?.expect(StatusCode::UNAUTHORIZED)?;
        Ok(())
    })
    .await?;

    step("POST /devices/me/sync-report: ok, a failure string, an oversized status", async {
        for status in ["ok".to_string(), "api-smoke: a deliberate failure string".into(), "x".repeat(2000)] {
            let body = json!({ "pendingObjects": 1, "pendingAttachments": 0, "status": status });
            desktop.send_json(Method::POST, "/devices/me/sync-report", Auth::Mine, &body).await?.expect(StatusCode::OK)?;
        }
        Ok(())
    })
    .await?;

    step("POST /devices/me/sync-report past its own 4 KB limit -> 413", async {
        let body = json!({ "pendingObjects": 0, "pendingAttachments": 0, "status": "y".repeat(8192) });
        desktop.send_json(Method::POST, "/devices/me/sync-report", Auth::Mine, &body).await?.expect(StatusCode::PAYLOAD_TOO_LARGE)?;
        Ok(())
    })
    .await?;

    step("PUT /attachments/:id streams a file in, and GET brings the same bytes back", async {
        let object = uuid::Uuid::now_v7().to_string();
        let host = json!({ "id": object, "type": "note", "title": "api-smoke attachment host", "content": "x",
            "source": "mobile", "createdAt": 1, "modifiedAt": 1 });
        desktop.send_json(Method::POST, "/objects", Auth::Mine, &host).await?.expect(StatusCode::OK)?;
        let att = uuid::Uuid::now_v7().to_string();
        let bytes: Vec<u8> = (1..=2048u32).map(|i| (i % 251) as u8).collect();
        let put = desktop
            .call(Method::PUT, &format!("/attachments/{att}?objectId={object}"), Auth::Mine, Some(("application/octet-stream", bytes.clone())))
            .await?
            .expect(StatusCode::OK)?
            .json()?;
        if put["filePath"].is_null() {
            return Err("no filePath in the answer".into());
        }
        let back = desktop.get(&format!("/attachments/{att}")).await?.expect(StatusCode::OK)?;
        if back.body != bytes {
            return Err(format!("got {} bytes back, sent {}", back.body.len(), bytes.len()));
        }
        Ok(())
    })
    .await?;

    step("PUT /attachments with a traversal in the id -> 400 or 404", async {
        let r = desktop
            .call(Method::PUT, "/attachments/..%5C..%5Cevil?objectId=x", Auth::Mine, Some(("application/octet-stream", vec![1, 2, 3])))
            .await?;
        if r.status != StatusCode::BAD_REQUEST && r.status != StatusCode::NOT_FOUND {
            return Err(format!("expected 400 or 404, got {}", r.status));
        }
        Ok(())
    })
    .await?;

    step("GET /devices/me/commands BLOCKS, then returns an empty list", async {
        let started = Instant::now();
        let r = desktop.get("/devices/me/commands").await?.expect(StatusCode::OK)?.json()?;
        let waited = started.elapsed().as_secs_f32();
        if r["commands"].as_array().map_or(1, Vec::len) != 0 {
            return Err(format!("expected an empty list: {r}"));
        }
        if waited < 20.0 {
            return Err(format!("answered after {waited:.1} s: it is not parking"));
        }
        println!("  parked for {waited:.1} s");
        Ok(())
    })
    .await?;

    // --- The transcription mode (v0.31.11) ------------------------------------------------
    let mut mode = String::new();
    step("GET /health reports transcriptionMode", async {
        let r = desktop.get("/health").await?.json()?;
        mode = r["transcriptionMode"].as_str().unwrap_or("").to_string();
        if !["both", "phone", "desktop"].contains(&mode.as_str()) {
            return Err(format!("transcriptionMode was {mode:?}"));
        }
        Ok(())
    })
    .await?;

    step("PUT /settings/transcription-mode: no token -> 401; bad bodies -> 400, nothing written", async {
        desktop.send_json(Method::PUT, "/settings/transcription-mode", Auth::None, &json!({ "mode": "phone" })).await?.expect(StatusCode::UNAUTHORIZED)?;
        for bad in [r#"{"mode":"laptop"}"#, r#"{"mode":"Desktop"}"#, r#"{"mode":1}"#, "{}", "not json"] {
            desktop
                .call(Method::PUT, "/settings/transcription-mode", Auth::Mine, Some(("application/json", bad.as_bytes().to_vec())))
                .await?
                .expect(StatusCode::BAD_REQUEST)
                .map_err(|e| format!("{bad}: {e}"))?;
        }
        let r = desktop.get("/health").await?.json()?;
        if r["transcriptionMode"] != mode.as_str() {
            return Err("a refused body changed the mode".into());
        }
        Ok(())
    })
    .await?;

    step("PUT /settings/transcription-mode -> 200 with the winner, then restored", async {
        let other = if mode == "desktop" { "phone" } else { "desktop" };
        let set = desktop.send_json(Method::PUT, "/settings/transcription-mode", Auth::Mine, &json!({ "mode": other })).await;
        let restore = desktop.send_json(Method::PUT, "/settings/transcription-mode", Auth::Mine, &json!({ "mode": mode })).await;
        let won = set?.expect(StatusCode::OK)?.json()?;
        if won["mode"] != other {
            return Err(format!("the answer says {} won, expected {other}", won["mode"]));
        }
        restore?.expect(StatusCode::OK)?;
        let r = desktop.get("/health").await?.json()?;
        if r["transcriptionMode"] != mode.as_str() {
            return Err("the mode was not restored".into());
        }
        Ok(())
    })
    .await?;

    step("DELETE /devices/me (no token) -> 401", async {
        desktop.call(Method::DELETE, "/devices/me", Auth::None, None).await?.expect(StatusCode::UNAUTHORIZED)?;
        Ok(())
    })
    .await?;

    // Last, because it revokes the token every step above used.
    if args.keep_device {
        println!("\nKept the device. Run again with --key-file {} --token <token> to reuse it.", args.key_file.as_deref().unwrap_or("<path>"));
        if args.key_file.is_none() {
            println!("(This run's key was not saved: pass --key-file next time to keep one.)");
        }
        println!("token: {}", desktop.token.as_deref().unwrap_or(""));
    } else {
        step("DELETE /devices/me -> 204, then the desktop cuts this key off", async {
            desktop.call(Method::DELETE, "/devices/me", Auth::Mine, None).await?.expect(StatusCode::NO_CONTENT)?;
            // Within a moment the connection is closed with 0x7401; a request that sneaks in
            // first is refused with 401.
            match desktop.get("/health").await {
                Ok(r) if r.status == StatusCode::UNAUTHORIZED => {}
                Ok(r) => return Err(format!("the token still works after the device revoked itself ({})", r.status)),
                Err(_) => {}
            }
            if !closed_as_not_paired(&desktop.conn).await {
                return Err("the revoked device's connection was not closed with 0x7401".into());
            }
            let again = me.connect(addr.clone(), ALPN).await;
            if let Ok(conn) = again {
                if !closed_as_not_paired(&conn).await {
                    return Err("a revoked key could connect again".into());
                }
            }
            Ok(())
        })
        .await?;
    }

    println!("\nNot covered here: the phone itself (pairing screen, share sheet), a second network path, the");
    println!("210 MB refusal (it would mean sending 210 MB), and whether a desktop 'Sync now' reaches a real phone.");
    Ok(())
}
