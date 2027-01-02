//! Requests through the production `router()`: its real route table, `auth_middleware`,
//! `compat_middleware` and handlers, over a real Vault. Tauri's mock runtime stands in for the
//! window (`crate::AppRuntime`), and `oneshot` for the socket.
//!
//! A new route is covered without touching this file: the table is read from the router itself
//! (`routes_of`).

use super::*;
use crate::test_support::TestVault;
use axum::body::{to_bytes, Body};
use axum::extract::ConnectInfo;
use axum::http::request::Builder;
use futures_util::FutureExt;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex};
use tauri::Listener;
use tower::ServiceExt;

const VAULT_ID: &str = "vault-under-test";

/// The routes an incompatible phone may still use, spelled out here so that opening another one
/// is a decision somebody makes twice.
const OPEN_TO_ANY_PROTOCOL: [(&str, &str); 4] = [
    ("GET", "/health"),
    ("POST", "/devices/me/sync-report"),
    ("GET", "/devices/me/commands"),
    ("DELETE", "/devices/me"),
];

struct Desktop {
    app: tauri::App<crate::AppRuntime>,
    router: Router,
    vault: TestVault,
}

impl Desktop {
    fn new() -> Self {
        Self::with_lan_fallback(false)
    }

    fn with_lan_fallback(allow: bool) -> Self {
        let vault = TestVault::new();
        // Tauri joins the identifier onto %APPDATA%. An absolute one replaces it, which keeps
        // `config.json` and the Vault pointer inside this test's own folder.
        let home = vault.vault_path().join("app");
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().identifier = home.to_string_lossy().into_owned();
        let app = tauri::test::mock_builder()
            .manage(AppState::new())
            .manage(presence::Presence::new())
            .build(context)
            .unwrap();
        assert_eq!(app.path().app_config_dir().unwrap(), home, "never the real app's folder");
        let config = serde_json::from_value(json!({
            "vaultPath": vault.vault_path(),
            "vaultId": VAULT_ID,
            "allowLanFallback": allow,
        }))
        .unwrap();
        crate::vault::write_config(app.handle(), &config).unwrap();
        {
            let state = app.state::<AppState>();
            *state.db.lock().unwrap() = Some(crate::db::open(&vault.vault_path().join("test.db")).unwrap());
            *state.vault.lock().unwrap() = Some(vault.vault_path().to_path_buf());
        }
        let router = router(app.handle().clone());
        Self { app, router, vault }
    }

    /// Pairs a phone; its device id and token.
    fn pair(&self) -> (String, String) {
        let (device, token) = crate::pairing::register_device_core(&self.vault.conn, "phone", "android", 1).unwrap();
        (device.id, token)
    }

    fn sync_status(&self, device: &str) -> Option<String> {
        self.vault
            .conn
            .query_row("SELECT last_sync_status FROM devices WHERE id = ?1", [device], |r| r.get(0))
            .unwrap()
    }

    async fn send(&self, request: Request) -> Response {
        self.router.clone().oneshot(request).await.unwrap()
    }

    /// How many times `event` has been emitted since this call.
    fn count_events(&self, event: &str) -> Arc<Mutex<usize>> {
        let count = Arc::new(Mutex::new(0));
        let seen = count.clone();
        self.app.listen_any(event, move |_| *seen.lock().unwrap() += 1);
        count
    }
}

impl Drop for Desktop {
    fn drop(&mut self) {
        // Windows will not delete the Vault's folder while its database is open.
        self.app.state::<AppState>().db.lock().unwrap().take();
    }
}

/// A request from some phone at `10.0.0.<last>`, with no credential and no protocol.
fn bare_from(last: u8, method: &str, path: &str) -> Builder {
    Request::builder()
        .method(method)
        .uri(path)
        .extension(ConnectInfo(SocketAddr::from(([10, 0, 0, last], 5000))))
}

fn bare(method: &str, path: &str) -> Builder {
    bare_from(1, method, path)
}

/// The same from an up-to-date, paired phone.
fn phone(token: &str, method: &str, path: &str) -> Builder {
    bare(method, path)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(compat::SYNC_PROTOCOL_HEADER, compat::SYNC_PROTOCOL)
}

fn empty(request: Builder) -> Request {
    request.body(Body::empty()).unwrap()
}

fn with_json(request: Builder, body: Value) -> Request {
    request.header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap()
}

async fn json_of(response: Response) -> Value {
    serde_json::from_slice(&to_bytes(response.into_body(), 1 << 20).await.unwrap()).unwrap()
}

/// Every `(method, path)` the router answers, read from its `Debug` output: axum has no other way
/// to list them, and a list kept by hand is one a new route can be missing from. If an axum update
/// changes that output, the check at the end fails rather than returning a shorter list.
fn routes_of(router: &Router) -> BTreeSet<(String, String)> {
    let text = format!("{router:?}");
    let table = text.split("fallback_router").next().unwrap();
    let (endpoints, paths) = table.split_once("node: Node").expect("axum's Debug output names its paths");
    let id_and_rest = |s: &str| -> Option<(u32, String)> {
        let (id, rest) = s.split_once(')')?;
        Some((id.parse().ok()?, rest.to_string()))
    };
    let paths: BTreeMap<u32, String> = paths
        .split("RouteId(")
        .filter_map(id_and_rest)
        .filter_map(|(id, rest)| Some((id, rest.split('"').nth(1)?.to_string())))
        .collect();
    let mut routes = BTreeSet::new();
    let mut listed = 0;
    for (id, endpoint) in endpoints.split("RouteId(").filter_map(id_and_rest) {
        listed += 1;
        let path = &paths[&id];
        for method in ["get", "post", "put", "patch", "delete"] {
            let (_, handler) = endpoint.split_once(&format!("{method}: ")).expect("each endpoint lists every method");
            if !handler.starts_with("None") {
                routes.insert((method.to_uppercase(), path.clone()));
            }
        }
    }
    assert!(listed > 0 && listed == paths.len(), "{listed} endpoints, {} paths", paths.len());
    for (method, path) in OPEN_TO_ANY_PROTOCOL.into_iter().chain([
        ("POST", "/pair"),
        ("GET", "/objects"),
        ("POST", "/objects"),
        ("PATCH", "/objects/:id"),
        ("PUT", "/attachments/:id"),
    ]) {
        assert!(routes.contains(&(method.into(), path.into())), "{method} {path} not found in {routes:?}");
    }
    routes
}

/// The table without `/pair`, with each `:parameter` filled in.
fn routes_behind_auth(desktop: &Desktop) -> Vec<(String, String)> {
    let mut routes = routes_of(&desktop.router);
    assert!(routes.remove(&("POST".into(), "/pair".into())));
    routes
        .into_iter()
        .map(|(method, path)| {
            let path: Vec<&str> = path.split('/').map(|part| if part.starts_with(':') { "x" } else { part }).collect();
            (method, path.join("/"))
        })
        .collect()
}

/// The one thing between the network and the Vault. Sent without a sync protocol too, so a 426 here
/// would mean the protocol gate had moved outside auth.
#[tokio::test]
async fn every_route_but_pair_refuses_a_request_without_a_live_token() {
    let desktop = Desktop::new();
    let (_, live) = desktop.pair();
    let (gone, revoked) = desktop.pair();
    crate::pairing::revoke_device_core(&desktop.vault.conn, &gone, 2).unwrap();
    let credentials = [
        ("no token", None),
        ("a live token under another scheme", Some(format!("Basic {live}"))),
        ("an unknown token", Some("Bearer guess".to_string())),
        ("a revoked token", Some(format!("Bearer {revoked}"))),
    ];
    for (method, path) in routes_behind_auth(&desktop) {
        for (what, credential) in &credentials {
            let mut request = bare(&method, &path);
            if let Some(value) = credential {
                request = request.header(header::AUTHORIZATION, value);
            }
            let response = desktop.send(empty(request)).await;
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{method} {path} with {what}");
            // Without the id the phone takes any 401 for its own Vault's, and deletes its token.
            assert_eq!(response.headers()[VAULT_ID_HEADER], VAULT_ID, "{method} {path} with {what}");
        }
    }
}

#[tokio::test]
async fn a_live_token_gets_past_auth_and_the_protocol_gate_on_every_route() {
    let desktop = Desktop::new();
    for (method, path) in routes_behind_auth(&desktop) {
        // Its own phone each time: one of these routes revokes the caller.
        let (device, token) = desktop.pair();
        let mut answer = Box::pin(desktop.send(empty(phone(&token, &method, &path))));
        if path == "/devices/me/commands" {
            // Parked until the desktop has something to say, so being connected is its answer.
            assert!(answer.as_mut().now_or_never().is_none());
            assert!(desktop.app.state::<presence::Presence>().is_connected(&device));
            continue;
        }
        let status = answer.await.status();
        assert!(
            ![StatusCode::UNAUTHORIZED, StatusCode::UPGRADE_REQUIRED, StatusCode::METHOD_NOT_ALLOWED].contains(&status),
            "{method} {path} answered {status}"
        );
    }
}

/// ADR-0059. The refusal is also written on the phone's own row, the only place the desktop can
/// show which of the two needs the update.
#[tokio::test]
async fn a_phone_on_another_sync_protocol_reaches_only_the_routes_about_itself() {
    let desktop = Desktop::new();
    let newer = (compat::SYNC_PROTOCOL + 1).to_string();
    for (protocol, needs_update, sentence) in [
        (None, "phone", "update Tesseract on this phone"),
        (Some(newer.as_str()), "desktop", "update Tesseract on this desktop"),
    ] {
        for (method, path) in routes_behind_auth(&desktop) {
            let (device, token) = desktop.pair();
            let mut request = bare(&method, &path).header(header::AUTHORIZATION, format!("Bearer {token}"));
            if let Some(protocol) = protocol {
                request = request.header(compat::SYNC_PROTOCOL_HEADER, protocol);
            }
            // `None` is a parked `/devices/me/commands`: it got through.
            let answer = Box::pin(desktop.send(empty(request)));
            if OPEN_TO_ANY_PROTOCOL.contains(&(method.as_str(), path.as_str())) {
                let status = match path.as_str() {
                    "/devices/me/commands" => answer.now_or_never().map(|r| r.status()),
                    _ => Some(answer.await.status()),
                };
                assert_ne!(status, Some(StatusCode::UPGRADE_REQUIRED), "{method} {path}");
                assert_eq!(desktop.sync_status(&device), None, "{method} {path} is not a refusal");
                continue;
            }
            let response = answer.await;
            assert_eq!(response.status(), StatusCode::UPGRADE_REQUIRED, "{method} {path}");
            let body = json_of(response).await;
            assert_eq!((&body["error"], &body["update"]), (&json!(compat::SYNC_PROTOCOL_REFUSED), &json!(needs_update)));
            let status = desktop.sync_status(&device).unwrap();
            assert!(status.contains(sentence), "{method} {path}: {status}");
        }
    }
}

/// An older phone can only report "API error 426", so the desktop's own sentence is stored in its
/// place; the phone learns the desktop's protocol from `/health`.
#[tokio::test]
async fn an_older_phones_report_is_stored_as_the_update_it_needs() {
    let desktop = Desktop::new();
    let (device, token) = desktop.pair();
    let report = json!({ "pendingObjects": 3, "pendingAttachments": 1, "status": "API error 426" });
    let older = bare("POST", "/devices/me/sync-report").header(header::AUTHORIZATION, format!("Bearer {token}"));
    assert_eq!(desktop.send(with_json(older, report.clone())).await.status(), StatusCode::OK);
    let status = desktop.sync_status(&device).unwrap();
    assert!(status.contains("update Tesseract on this phone"), "{status}");

    let current = phone(&token, "POST", "/devices/me/sync-report");
    assert_eq!(desktop.send(with_json(current, report)).await.status(), StatusCode::OK);
    assert_eq!(desktop.sync_status(&device).as_deref(), Some("API error 426"), "a current phone speaks for itself");

    let health = json_of(desktop.send(empty(phone(&token, "GET", "/health"))).await).await;
    assert_eq!((&health["syncProtocol"], &health["vaultId"]), (&json!(compat::SYNC_PROTOCOL), &json!(VAULT_ID)));
}

#[tokio::test]
async fn an_uploaded_file_comes_back_byte_for_byte() {
    let desktop = Desktop::new();
    let (_, token) = desktop.pair();
    let object = json!({ "id": "photo-1", "type": "image", "source": "mobile", "createdAt": 1, "modifiedAt": 1 });
    assert_eq!(desktop.send(with_json(phone(&token, "POST", "/objects"), object)).await.status(), StatusCode::OK);

    let bytes: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
    let upload = phone(&token, "PUT", "/attachments/file-1?objectId=photo-1")
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(bytes.clone()))
        .unwrap();
    assert_eq!(desktop.send(upload).await.status(), StatusCode::OK);

    let row: (String, String, String) = desktop
        .vault
        .conn
        .query_row("SELECT object_id, file_path, mime_type FROM attachments WHERE id = 'file-1'", [], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .unwrap();
    assert_eq!(row, ("photo-1".into(), "attachments/file-1.png".into(), "image/png".into()));
    let files: Vec<_> = std::fs::read_dir(desktop.vault.vault_path().join("attachments"))
        .unwrap()
        .map(|f| f.unwrap().file_name().into_string().unwrap())
        .collect();
    assert_eq!(files, ["file-1.png"], "the half-written copy is gone");

    let download = desktop.send(empty(phone(&token, "GET", "/attachments/file-1"))).await;
    assert_eq!((download.status(), &download.headers()[header::CONTENT_TYPE]), (StatusCode::OK, &"image/png".parse().unwrap()));
    assert!(to_bytes(download.into_body(), 1 << 20).await.unwrap() == bytes, "the bytes that were sent");
}

#[tokio::test]
async fn a_phone_that_disconnects_is_out_at_once_and_alone() {
    let desktop = Desktop::new();
    let (_, leaving) = desktop.pair();
    let (_, staying) = desktop.pair();
    assert_eq!(desktop.send(empty(phone(&leaving, "DELETE", "/devices/me"))).await.status(), StatusCode::NO_CONTENT);

    let refused = desktop.send(empty(phone(&leaving, "GET", "/health"))).await;
    assert_eq!((refused.status(), &refused.headers()[VAULT_ID_HEADER]), (StatusCode::UNAUTHORIZED, &VAULT_ID.parse().unwrap()));
    assert_eq!(desktop.send(empty(phone(&staying, "GET", "/health"))).await.status(), StatusCode::OK);
}

/// The one route without a token: a code buys a question on the desktop, and only a yes there
/// buys a token.
#[tokio::test]
async fn pairing_gives_out_a_token_only_after_the_desktop_says_yes() {
    let desktop = Desktop::new();
    let ask = |code: &str| {
        let body = json!({ "code": code, "deviceName": "New phone", "platform": "android" });
        desktop.send(with_json(bare_from(2, "POST", "/pair"), body))
    };
    let show_code = || {
        let code = crate::pairing::PairingCode::issue(crate::commands::objects::now_ms());
        *desktop.app.state::<AppState>().pairing_code.lock().unwrap() = Some(code.clone());
        code.code
    };
    let answer = |yes: bool| {
        let waiting = crate::pairing::pending_pairing(desktop.app.handle().clone()).expect("the desktop is asked");
        crate::pairing::answer_pairing(desktop.app.handle().clone(), waiting.request_id, yes).unwrap();
    };
    let devices = || crate::pairing::active_device_count(&desktop.vault.conn).unwrap();

    assert_eq!(ask("guess").await.status(), StatusCode::UNAUTHORIZED, "no code is on screen");
    show_code();
    assert_eq!(ask("guess").await.status(), StatusCode::UNAUTHORIZED, "the wrong code");

    let mut waiting = Box::pin(ask(&show_code()));
    assert!(waiting.as_mut().now_or_never().is_none(), "nothing is given out before the answer");
    answer(false);
    assert_eq!(waiting.await.status(), StatusCode::FORBIDDEN);
    assert_eq!(devices(), 0);

    let code = show_code();
    let mut waiting = Box::pin(ask(&code));
    assert!(waiting.as_mut().now_or_never().is_none());
    answer(true);
    let paired = waiting.await;
    assert_eq!(paired.status(), StatusCode::OK);
    let token = json_of(paired).await["token"].as_str().unwrap().to_string();
    assert_eq!(desktop.send(empty(phone(&token, "GET", "/health"))).await.status(), StatusCode::OK);
    assert_eq!(ask(&code).await.status(), StatusCode::CONFLICT, "a code works once");
    assert_eq!(devices(), 1);
}

/// The two limits on the route anyone can reach.
#[tokio::test]
async fn pairing_requests_are_limited_in_size_and_in_number_per_address() {
    let desktop = Desktop::new();
    let ask = |from: u8, code: String| {
        let body = json!({ "code": code, "deviceName": "p", "platform": "android" });
        desktop.send(with_json(bare_from(from, "POST", "/pair"), body))
    };
    assert_eq!(ask(3, "x".repeat(5_000)).await.status(), StatusCode::PAYLOAD_TOO_LARGE);
    for _ in 1..PAIR_BURST {
        assert_eq!(ask(3, "guess".into()).await.status(), StatusCode::UNAUTHORIZED);
    }
    assert_eq!(ask(3, "guess".into()).await.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(ask(4, "guess".into()).await.status(), StatusCode::UNAUTHORIZED, "another address has its own budget");
}

/// A note made by the phone, its stored row and the id of its only version.
async fn note_with_a_version(desktop: &Desktop, token: &str) -> (Value, String) {
    let text = json!({ "type": "doc", "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": "first" }] }] });
    let note = json!({ "id": "note-1", "type": "note", "content": text.to_string(), "source": "mobile", "createdAt": 1, "modifiedAt": 1 });
    let row = json_of(desktop.send(with_json(phone(token, "POST", "/objects"), note)).await).await;
    let version = desktop
        .vault
        .conn
        .query_row("SELECT id FROM object_versions WHERE object_id = 'note-1'", [], |r| r.get(0))
        .unwrap();
    (row, version)
}

/// ADR-0055: the phone matches one 403 for both, so history and search refuse alike while the
/// unencrypted fallback is on.
#[tokio::test]
async fn history_and_search_are_refused_while_the_unencrypted_fallback_is_on() {
    for allow in [true, false] {
        let desktop = Desktop::with_lan_fallback(allow);
        let (_, token) = desktop.pair();
        let (note, version) = note_with_a_version(&desktop, &token).await;
        let restore = format!("/objects/note-1/versions/{version}/restore");
        for request in [
            empty(phone(&token, "GET", "/objects/note-1/versions")),
            empty(phone(&token, "GET", &format!("/objects/note-1/versions/{version}"))),
            with_json(phone(&token, "POST", &restore), json!({ "modifiedAt": note["modifiedAt"] })),
            empty(phone(&token, "GET", "/search?q=")),
        ] {
            let what = format!("{} {}", request.method(), request.uri());
            let response = desktop.send(request).await;
            if allow {
                assert_eq!(response.status(), StatusCode::FORBIDDEN, "{what}");
                assert_eq!(json_of(response).await, json!({ "error": "lan-fallback-is-cleartext" }), "{what}");
            } else {
                assert_eq!(response.status(), StatusCode::OK, "{what}");
            }
        }
    }
}

/// The phone has one parser for a 409: the current row, with an `error` beside it.
#[tokio::test]
async fn a_stale_edit_and_a_stale_restore_get_the_same_409() {
    let desktop = Desktop::new();
    let (_, token) = desktop.pair();
    let (row, version) = note_with_a_version(&desktop, &token).await;
    let stale = json!({ "modifiedAt": row["modifiedAt"].as_i64().unwrap() - 1, "title": "late" });
    let restore = format!("/objects/note-1/versions/{version}/restore");
    let mut bodies = Vec::new();
    for (method, path) in [("PATCH", "/objects/note-1"), ("POST", restore.as_str())] {
        let response = desktop.send(with_json(phone(&token, method, path), stale.clone())).await;
        assert_eq!(response.status(), StatusCode::CONFLICT, "{method} {path}");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/json");
        bodies.push(json_of(response).await);
    }
    assert!(bodies[0]["error"].is_string());
    assert_eq!((&bodies[0]["id"], &bodies[0]["content"]), (&row["id"], &row["content"]));
    // A restore's row also carries the tags; an edit's leaves them out.
    bodies[1].as_object_mut().unwrap().remove("tags");
    assert_eq!(bodies[0], bodies[1]);
}

/// An open Settings list refreshes on this event, and a phone re-sends the same spellings on
/// every sync.
#[tokio::test]
async fn learned_spellings_from_the_phone_are_announced_once() {
    let desktop = Desktop::new();
    let (_, token) = desktop.pair();
    let announced = desktop.count_events(crate::vault::SETTINGS_CHANGED_EVENT);
    let body = json!({ "overrides": [{ "word": "कूपन", "latin": "coupon", "updatedAt": 5_000, "deleted": false }] });
    for _ in 0..2 {
        let sent = with_json(phone(&token, "PUT", "/romanize-overrides"), body.clone());
        assert_eq!(json_of(desktop.send(sent).await).await, body, "answers with every spelling");
        assert_eq!(*announced.lock().unwrap(), 1);
    }
}
