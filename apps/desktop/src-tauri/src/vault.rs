use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

/// One user, one writer (ADR-0012): a single connection behind a Mutex (D4).
/// The DB is `None` until a Vault is chosen on first run.
pub struct AppState {
    pub db: Mutex<Option<Connection>>,
    pub vault: Mutex<Option<PathBuf>>,
    /// v0.4: lazily-created text embedder (llama-server subprocess owner).
    pub embedder: tokio::sync::Mutex<Option<crate::models_host::TextEmbedder>>,
    /// v0.5: generative (Qwen3) and captioning (SmolVLM2) chat hosts.
    pub generative: tokio::sync::Mutex<Option<crate::ai::chat::LlamaChat>>,
    pub captioner: tokio::sync::Mutex<Option<crate::ai::chat::LlamaChat>>,
    /// v0.28 (ADR-0044): the audio slot. Its own field rather than a third
    /// `LlamaChat` because it is a different server binary with a different
    /// readiness contract and a file-upload request shape — the supervision is
    /// shared, the protocol is not.
    pub transcriber: tokio::sync::Mutex<Option<crate::ai::transcribe::Transcriber>>,
    /// v0.47 (ADR-0066): the generative model as a reader. Set only while Sync reads new notes.
    pub reader: tokio::sync::Mutex<Option<crate::models_host::NoteReader>>,
    /// v0.4 D2 / v0.7.5: in-process SigLIP2 vision encoder (no subprocess).
    pub image_embedder: tokio::sync::Mutex<Option<crate::models_host::ImageEmbedder>>,
    pub sync_running: std::sync::atomic::AtomicBool,
    pub draining: std::sync::atomic::AtomicBool,
    /// v0.13: guards `import_obsidian_vault` (mirrors `sync_running`'s swap-and-check)
    /// so a second import can't start mid-transaction.
    pub import_running: std::sync::atomic::AtomicBool,
    /// v0.10 D1: the running axum server task, if "Phone sync" is enabled — aborted
    /// by the Settings toggle / app shutdown.
    pub server_handle: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    /// v0.30.2: why the last `server::start` failed, while Phone sync is on and not
    /// listening. `None` once it binds or is switched off. The pill reads it, so
    /// "on in Settings, unreachable from the phone" is never a silent state.
    pub server_error: Mutex<Option<String>>,
    /// v0.30.2: a `server::keep_trying` loop is running. At most one at a time.
    pub server_retrying: std::sync::atomic::AtomicBool,
    /// v0.10 D5: the mDNS advertisement handle, torn down alongside the server.
    pub mdns_daemon: Mutex<Option<mdns_sd::ServiceDaemon>>,
    /// v0.10 D10: removable-drive mount points seen on the last poll — diffed each
    /// tick so `backup::poll_removable_drives` only fires the banner event on a
    /// genuinely *new* connection, not every 5s while one stays plugged in.
    pub known_removable: Mutex<std::collections::HashSet<String>>,
    /// Model downloads the user has asked to abort, keyed "{slot}:{model_id}"
    /// (e.g. "text:embeddinggemma-300m-q8", "server:llama-server"). Set by
    /// `cancel_download`; the streaming download loop drains its own key each
    /// chunk and bails, so the flag never lingers into a later re-download.
    pub cancel_downloads: Mutex<std::collections::HashSet<String>>,
    /// One-tap AI setup: which files are being written under the AI folder, and
    /// whether it is being moved (`ai::download::AiFileLocks`). Downloads and
    /// `set_ai_data_dir` each refuse while the other runs.
    pub ai_files: Mutex<crate::ai::download::AiFileLocks>,
    /// One-tap AI setup: the installer's status, app-lifetime so it outlives any
    /// screen (`ai::setup`), and its Stop flag.
    pub ai_setup: Mutex<crate::ai::setup::SetupStatus>,
    pub ai_setup_stop: std::sync::atomic::AtomicBool,
    /// v0.21 D2 (ADR-0032): the pairing code currently displayed as a QR, if any.
    /// **In memory on purpose** — a code must not survive a restart, and there is
    /// never more than one outstanding, so there is nothing to persist and nowhere
    /// for a stale one to hide. Issuing a new code replaces whatever was here.
    pub pairing_code: Mutex<Option<crate::pairing::PairingCode>>,
    /// v0.21 D6/D7: the one in-flight `POST /pair` awaiting an Approve/Deny, holding
    /// the `oneshot::Sender` the handler is parked on. `Some` for at most 90s, and
    /// at most one at a time — a second concurrent pairing attempt is refused rather
    /// than queued (single-user Vault, ADR-0009).
    pub pending_pair: Mutex<Option<crate::pairing::PendingPairing>>,
}

impl AppState {
    pub fn new() -> Self {
        Self {
            db: Mutex::new(None),
            vault: Mutex::new(None),
            embedder: tokio::sync::Mutex::new(None),
            generative: tokio::sync::Mutex::new(None),
            captioner: tokio::sync::Mutex::new(None),
            transcriber: tokio::sync::Mutex::new(None),
            reader: tokio::sync::Mutex::new(None),
            image_embedder: tokio::sync::Mutex::new(None),
            sync_running: std::sync::atomic::AtomicBool::new(false),
            draining: std::sync::atomic::AtomicBool::new(false),
            import_running: std::sync::atomic::AtomicBool::new(false),
            server_handle: Mutex::new(None),
            server_error: Mutex::new(None),
            server_retrying: std::sync::atomic::AtomicBool::new(false),
            mdns_daemon: Mutex::new(None),
            known_removable: Mutex::new(std::collections::HashSet::new()),
            cancel_downloads: Mutex::new(std::collections::HashSet::new()),
            ai_files: Mutex::new(crate::ai::download::AiFileLocks::default()),
            ai_setup: Mutex::new(crate::ai::setup::SetupStatus::idle()),
            ai_setup_stop: std::sync::atomic::AtomicBool::new(false),
            pairing_code: Mutex::new(None),
            pending_pair: Mutex::new(None),
        }
    }
}

/// v0.10: Settings persisted alongside the Vault path. `vault_id` is generated
/// lazily (see `ensure_vault_id`) rather than at struct-construction time, so old
/// configs upgrade in place (D-none, just a plain additive field set — see the
/// plan's §6 "Config additions").
///
/// **v0.21 removed `api_token` (ADR-0032).** A credential is now a `devices` row,
/// not a config field, because one shared string could not be counted, named, told
/// apart or revoked individually. The key survives in already-written `config.json`
/// files until the next write and is ignored on read; nothing may read it again.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultConfig {
    pub vault_path: String,
    /// UUIDv7, minted on first Vault creation or backfilled on load (D3 QR payload
    /// identity check).
    #[serde(default)]
    pub vault_id: Option<String>,
    /// D1: server only runs while this is true; off by default (zero exposure
    /// before the feature is used).
    #[serde(default)]
    pub server_enabled: bool,
    /// D1: fixed default, Settings-editable — QR payload stability.
    #[serde(default = "default_server_port")]
    pub server_port: u16,
    /// v0.21 D11 (ADR-0032): how many phones may hold a live credential at once.
    /// Checked *before* the approval prompt is raised — never ask the user to approve
    /// something that must then be refused. Clamped to >= 1 on write, like
    /// `backup_retention`; a cap of 0 would be a Vault no phone can ever reach.
    #[serde(default = "default_max_devices")]
    pub max_devices: u32,
    /// v0.21 D14: may a phone reach this Vault over the local network when Tailscale
    /// isn't available?
    ///
    /// **Defaults off since v0.24.11.** The fallback is unencrypted (plain HTTP —
    /// Android needs `usesCleartextTraffic` to permit it at all), so while it is on,
    /// anyone able to intercept traffic on that network reads the sync *and* lifts a
    /// bearer token that never expires. Tailscale's path is WireGuard and unaffected.
    ///
    /// v0.21 defaulted it **on** because "defaulting it off would break every working
    /// setup on upgrade". That reasoning was wrong on its own terms and is now
    /// retired: `write_config` serialises every field, so an existing `config.json`
    /// already carries an explicit `allowLanFallback`, and `#[serde(default)]` fires
    /// only for a *missing* one. No upgrade is affected. What the old default did buy
    /// was silence — a fresh Vault put the cleartext port on the Wi-Fi without anyone
    /// choosing it. Turning it on is now a decision with a warning attached.
    ///
    /// Off ⇒ `server::start` binds the Tailscale address alone and skips the mDNS
    /// advertisement, so the port is not present on the LAN at all — refusing
    /// strangers at an open door is strictly worse than having no door. ADR-0033
    /// (v0.22) encrypts the path and makes this an ordinary convenience switch; until
    /// then, off is the only configuration in which a token cannot be sniffed.
    ///
    /// Deferred with it: **token expiry**. `devices` has no expiry column, so a
    /// captured token is valid until manually revoked. Bounding that needs a
    /// migration plus renewal on the phone — see ADR-0032 § Consequences for the two
    /// failure modes to design around before building it.
    #[serde(default = "default_allow_lan_fallback")]
    pub allow_lan_fallback: bool,
    /// D9: user-configurable snapshot retention count, default 3, min 1.
    #[serde(default = "default_backup_retention")]
    pub backup_retention: u32,
    /// UI theme preference: "dark" | "light" | "system". Additive like every
    /// other field — configs written before the UI overhaul deserialize to
    /// "system".
    #[serde(default = "default_theme")]
    pub theme: String,
    /// v0.17.2 (ADR-0022): fetch a Bookmark's title + thumbnail once, on paste.
    /// Defaults **on** — every other Object type enriches itself automatically
    /// (image → caption, note → title_summary), and a bookmark needing a right-click
    /// would be the odd one out. It is nonetheless the app's only *outbound* network
    /// call that isn't an explicit download, hence a switch rather than a constant.
    /// Turning it off does not cancel queued jobs; it stops the drain phase, so
    /// switching it back on later previews everything pasted in the meantime.
    #[serde(default = "default_fetch_link_previews")]
    pub fetch_link_previews: bool,
    /// v0.24.11 (ADR-0039): may a link preview be fetched from an address on this
    /// machine or this network — loopback, RFC1918, unique-local, link-local, or the
    /// CGNAT range Tailscale uses?
    ///
    /// Defaults **off**, and unlike `allow_lan_fallback` that costs almost nothing:
    /// every public URL is unaffected, because a public URL does not resolve to a
    /// private address. What it refuses is the case that made this a finding — a
    /// bookmark whose URL the *desktop* can reach and whoever wrote it cannot, with
    /// the page's title handed back through `ai_title`.
    ///
    /// On, it relaxes the address check only; the http(s) scheme allowlist is not a
    /// setting. Turn it on to preview a self-hosted page — a NAS, a local dev server,
    /// something on your tailnet — and accept that a bookmark pushed by a paired
    /// device can then aim this machine at its own network.
    #[serde(default = "default_allow_private_link_previews")]
    pub allow_private_link_previews: bool,
    /// v0.47 (ADR-0066): sort the Inbox again by itself when something changed
    /// (`sync::events`), instead of only when Sync is pressed. Off by default (ADR-0003).
    #[serde(default)]
    pub organise_by_itself: bool,
    /// v0.19.4 (ADR-0024): may a Sync pass suggest tags for an Object the user has
    /// filed into a Collection by hand? Defaults **on** — filing something should not
    /// cost you the AI, which is the whole premise of separating `filed_by_user` from
    /// `pinned`. Off silences tag suggestions for every filed Object in the Vault.
    ///
    /// Narrower than it reads: `TAG_SPARSE_THRESHOLD` already excludes anything with
    /// 2+ tags from the candidate query, so this governs the remaining 0- and
    /// 1-tag filed Objects. Objects not in any Collection are unaffected either way,
    /// and an explicit Pin still silences suggestions on its own.
    ///
    /// Per-Collection override lives in `collections.suggest_tags`; this is the
    /// global gate and both must be on.
    #[serde(default = "default_suggest_tags_for_filed")]
    pub suggest_tags_for_filed: bool,
    /// v0.14 D2: frontmatter keys the Obsidian importer also mints as tags (beyond
    /// the literal `tags:` key) — Obsidian's common grouping convention
    /// (`group: [[hackerhut]]`) otherwise vanishes on import. Empty list disables
    /// mapping entirely.
    #[serde(default = "default_import_tag_keys")]
    pub import_tag_keys: Vec<String>,
    /// v0.14.5: root for AI artifacts (models/, bin/) — `None` keeps the original
    /// `app_data_dir` behavior (old configs upgrade in place). `Some(path)` moves
    /// them off the C: drive: either `{vault}\ai` or a fully custom folder. See
    /// `ai_root`/`set_ai_data_dir`.
    #[serde(default)]
    pub ai_data_dir: Option<String>,
    /// v0.16 D1: keyboard-shortcut **overrides only** — action id → combo (e.g.
    /// `{"nav.settings": "Ctrl+9"}`), containing just the rows the user rebound.
    /// Anything absent falls back to the frontend's `defaultCombo`, so shipping a
    /// better default later isn't blocked by every config having pinned the old
    /// one. Deliberately untyped here: the action set lives in the UI layer
    /// (`src/lib/shortcuts.ts`) and the Rust core never interprets these.
    #[serde(default)]
    pub shortcuts: HashMap<String, String>,
    /// v0.19.7 D2/D8 (ADR-0026): does ✕ hide the window to the tray instead of
    /// quitting? Default **false** — an app that doesn't quit when told to quit is
    /// user-hostile as a silent default, so the behaviour only ever appears because
    /// someone asked for it (at FirstRun, or in Settings → Phone sync).
    ///
    /// A `VaultConfig` field and not OS state, unlike `launch_at_startup`: nothing
    /// outside Tesseract can change what ✕ does, so there is nothing to drift
    /// against. **Windows-only in the UI** (D17 revision) — on macOS the last window
    /// closing already leaves the app running, so the switch would be explaining the
    /// operating system to its own users. The Rust side is deliberately
    /// platform-agnostic: it reads this bool wherever it runs, and phase 3 decides
    /// what sets it on macOS.
    #[serde(default)]
    pub close_to_tray: bool,
    /// v0.19.7 D9/D10: the login launch goes straight to the tray instead of showing
    /// the window. Inert unless autostart is on — the flag is only consulted when the
    /// process was started with `--minimized`, which only the login registration
    /// passes.
    #[serde(default)]
    pub start_minimized: bool,
    /// v0.19.7 D4: has the one-time "still running in the tray" notification fired?
    /// Not user-facing. Set once, ever, the first time ✕ hides the window.
    #[serde(default)]
    pub close_to_tray_notice_shown: bool,
    /// v0.19.7 D2b (second half): has the user been *asked* whether ✕ should keep the
    /// app running? Distinct from `close_to_tray_notice_shown`, which records the
    /// notification fired *after* the behaviour was already on — this one records the
    /// question, and the two fire in opposite orders (ask, then behave; behave, then
    /// explain).
    ///
    /// Set by FirstRun whichever way the switch was left — the question was asked, and
    /// "no" is an answer — and by the prompt that appears the first time Phone sync is
    /// enabled. Whichever comes first; never both. D2b's point is that default-off
    /// costs discoverability, and at FirstRun `server_enabled` is still false, so
    /// "keep running so your phone can sync" is describing a feature the user hasn't
    /// set up yet. Enabling Phone sync is the moment that sentence becomes true.
    #[serde(default)]
    pub close_to_tray_prompt_shown: bool,
    /// v0.20.5: notify when a background job fails for good.
    ///
    /// App behaviour, so it lives here and not in the OS (ADR-0026) — contrast
    /// launch-at-startup, which has deliberately no field at all. Defaults to
    /// **on**: the entire point of the phase is that a permanently-failed job used
    /// to be invisible, and shipping the fix switched off would preserve exactly the
    /// silence being fixed. `serde(default)` makes an upgrading config read `false`,
    /// so `default_notify_job_failures` supplies the true default instead.
    #[serde(default = "default_notify_job_failures")]
    pub notify_job_failures: bool,
    /// v0.30.7: how a canvas (the Inbox and every Custom Canvas) frames itself when
    /// it opens. `"readable"` fits everything but never zooms out past
    /// `canvas_readable_zoom`, centred on the content, so a spread-out Vault in a
    /// laptop window opens legible with its edges off screen. `"all"` is v0.19.8's
    /// plain fit: everything on screen, however small. Defaults to readable — plain
    /// fit is what made card titles unreadable in a normal window.
    #[serde(default = "default_canvas_open_mode")]
    pub canvas_open_mode: String,
    /// v0.30.7: the readable floor, as a zoom factor (0.75 = 75%). Clamped by
    /// `normalize_canvas_readable_zoom`; a canvas never fits in past 1:1 anyway.
    #[serde(default = "default_canvas_readable_zoom")]
    pub canvas_readable_zoom: f64,
    /// v0.42.1: the screen the app opens on and the first one in the sidebar, `"inbox"`
    /// or `"graph"`. The other one has no sidebar entry. It decides nothing about where
    /// Objects live: captures land on the Inbox either way. Defaults to the Inbox, so an
    /// upgrade changes nothing.
    #[serde(default = "default_main_view")]
    pub main_view: String,
    /// v0.31.11 (ADR-0050): who transcribes a memo recorded on the phone. The
    /// desktop is the source of truth: it serves this on `/health`, and either the
    /// Settings screen (`update_settings`) or the phone
    /// (`PUT /settings/transcription-mode`) may change it.
    ///
    /// Read leniently: a missing, unknown or non-string value is the default (`phone`
    /// since v0.37.2, was `both`), and the retired `"both"` is `phone`. A strict read
    /// would fail the whole file, and `read_config` returning `None` sends the app to
    /// FirstRun.
    #[serde(default, deserialize_with = "lenient_transcription_mode")]
    pub transcription_mode: TranscriptionMode,
    /// v0.31.22: when `transcription_mode` was last chosen, in epoch ms, by whichever
    /// device chose it. The phone can hold a change made while the desktop was
    /// unreachable, and without this the phone's change won on reconnect even when the
    /// desktop had been changed more recently — ADR-0050's "it is the latest thing the
    /// user did" was simply not true of that case.
    ///
    /// Two clocks are being compared, so a phone whose clock is behind can lose a change
    /// it really did make later. That is the accepted cost of ordering a setting at all;
    /// the alternative (a revision counter) orders causally and would make the desktop win
    /// every conflict, which is not what was asked for.
    ///
    /// `0` on a config written before this phase, so the first stamped change wins.
    #[serde(default)]
    pub transcription_mode_changed_at: u64,
    /// v0.37 (ADR-0058, 2026-12-08 amendment): how long an incomplete phone transcript
    /// (`transcript_by = 'mobile_partial'`) waits for "Transcribe again" or "Keep this text"
    /// before the desktop keeps it as it is (`jobs::accept_stale_partials`): `"1h"`, `"6h"`,
    /// `"24h"` (the default), `"3d"` or `"never"`. Vault-level, like the transcription mode:
    /// served on `/health`, changed by Settings or `PUT /settings/partial-accept-after`, the
    /// newer change wins. Read leniently (anything else is the default).
    #[serde(default = "default_partial_accept_after", deserialize_with = "lenient_partial_accept_after")]
    pub partial_accept_after: String,
    /// v0.37: when `partial_accept_after` was last chosen, epoch ms (`0`: never).
    #[serde(default)]
    pub partial_accept_after_changed_at: u64,
    /// v0.37.1 (ADR-0060, 2026-12-10 amendment): the script a Hindi transcript is shown in,
    /// `"latin"` (the default: "kya kar rahe ho") or `"devanagari"`. Vault-level like the
    /// transcription mode: served on `/health`, changed by Settings or `PUT
    /// /settings/hindi-script`, the newer change wins. Mirrored into the database's
    /// `vault_meta` (`ai::romanize::apply_script`), where the transcript writers read it.
    /// Read leniently (anything else is Latin).
    #[serde(default = "default_hindi_script", deserialize_with = "lenient_hindi_script")]
    pub hindi_script: String,
    /// v0.37.1: when `hindi_script` was last chosen, epoch ms (`0`: never).
    #[serde(default)]
    pub hindi_script_changed_at: u64,
    /// v0.40: how much a Hindi memo is cleaned up when it is transcribed here: `"fast"` (not at
    /// all), `"balanced"` (rules, the default) or `"accurate"` (the generative model too). See
    /// `ai::cleanup`. Read leniently (anything else is Balanced).
    #[serde(default, deserialize_with = "lenient_memo_cleanup")]
    pub memo_cleanup: crate::ai::cleanup::CleanupLevel,
    /// v0.40: the languages the user speaks, as codes (`["en","hi"]`), asked at first run and changed
    /// in Settings. They decide which speech models are offered (`ai::speech_models`), not what a
    /// memo may be in: that is each memo's own `speech_languages`, fixed on the phone. `null` (or
    /// missing) means never answered, and the Vault's memos then answer. Read by the rules of
    /// `parseSpeechLanguages`: anything else unreadable is English.
    #[serde(default, deserialize_with = "lenient_speech_languages")]
    pub speech_languages: Option<Vec<String>>,
    /// v0.31.23: how long the last re-tag run took per Object, in seconds, for the
    /// estimate Rebuild AI tags shows before it starts. Written by the drain
    /// (`jobs::drain_retags`) from `RETAG_TIMING_MIN_SAMPLE` Objects or more; `None`
    /// until then, when `sync::config::RETAG_SECONDS_PER_OBJECT` is used. Not a setting.
    #[serde(default)]
    pub retag_seconds_per_object: Option<f64>,
    /// v0.35 (ADR-0055): how many days of Note version history to keep — 7, 30, 90 or
    /// 365, or `null` for forever. Default 30. The daily prune drops versions older than
    /// this (`commands::versions::prune_versions_core`). A plain number, so a future plan
    /// gate can cap it without a schema change.
    ///
    /// Missing reads as 30, not as forever (`null` is a choice the user made); anything
    /// that isn't a positive whole number or `null` also reads as 30, because a strict
    /// read failing the whole file would send the app to FirstRun.
    #[serde(default = "default_version_history_days", deserialize_with = "lenient_version_history_days")]
    pub version_history_days: Option<u32>,
}

/// v0.35: the choices Settings offers. `None` (forever) is the fifth.
pub const VERSION_HISTORY_DAY_CHOICES: [u32; 4] = [7, 30, 90, 365];

pub fn default_version_history_days() -> Option<u32> {
    Some(30)
}

fn lenient_version_history_days<'de, D>(d: D) -> Result<Option<u32>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let v = serde_json::Value::deserialize(d)?;
    Ok(match v {
        serde_json::Value::Null => None,
        serde_json::Value::Number(n) => match n.as_u64() {
            Some(days) if days > 0 => Some(u32::try_from(days).unwrap_or(u32::MAX)),
            _ => default_version_history_days(),
        },
        _ => default_version_history_days(),
    })
}

/// v0.35: a Settings write of `versionHistoryDays`. Refused unless it is one of the
/// offered choices or forever: the setting will be capped by a plan one day, and a
/// write path that stored any number would be the hole in that cap.
fn apply_version_history_days(cfg: &mut VaultConfig, days: Option<u32>) -> Result<(), String> {
    if let Some(d) = days {
        if !VERSION_HISTORY_DAY_CHOICES.contains(&d) {
            return Err(format!("unsupported version history length: {d} days"));
        }
    }
    cfg.version_history_days = days;
    Ok(())
}

/// `Option<Option<T>>` for a patch field where `null` is a value: absent → `None`,
/// `null` → `Some(None)`.
fn present_option<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// v0.31.11 (ADR-0050): the values of `VaultConfig::transcription_mode`.
///
/// The desktop only stores and serves the setting. What it transcribes is decided
/// per memo, by the mark the phone put on it at capture (`objects.transcript_by`:
/// NULL or `desktop_pending`; `mobile_draft` from a phone that still drafts), so a memo
/// captured before a mode change keeps the treatment it was captured with.
///
/// v0.37.2 (ADR-0061): two values. The third, `both` (the phone drafted a short memo's
/// transcript and this desktop replaced it, ADR-0049), is retired: `"both"` is read as
/// `Phone` wherever it arrives — `config.json` (rewritten once by
/// `migrate_retired_both_mode`), an older phone's `PUT /settings/transcription-mode` —
/// and is never written or served again. The draft handling itself stays
/// (`jobs::queue_desktop_transcript`): older phones keep sending drafts for weeks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TranscriptionMode {
    /// The phone's transcript is final, short window included. The default since
    /// v0.37.2 (it was `both`).
    #[default]
    #[serde(alias = "both")]
    Phone,
    /// The phone transcribes nothing; the desktop does, once the audio arrives.
    Desktop,
}

/// v0.37.2: the retired value's spelling, still found in older `config.json` files and sent
/// by phones that have not been updated.
pub const RETIRED_TRANSCRIPTION_MODE: &str = "both";

impl TranscriptionMode {
    /// Strict: `None` for anything but the known spellings. Writers (the patch and
    /// the HTTP route) refuse an unknown value; only reading the file is lenient.
    /// v0.37.2: the retired `"both"` is known, and is `Phone` (ADR-0061).
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "phone" | RETIRED_TRANSCRIPTION_MODE => Some(Self::Phone),
            "desktop" => Some(Self::Desktop),
            _ => None,
        }
    }
}

/// v0.31.11: `config.json`'s read of `transcriptionMode`. See the field.
fn lenient_transcription_mode<'de, D>(d: D) -> Result<TranscriptionMode, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(d)?;
    Ok(raw.as_str().and_then(TranscriptionMode::parse).unwrap_or_default())
}

/// v0.31.11: the body of `PUT /settings/transcription-mode`, `{ "mode": "…" }`.
///
/// Pure, and over the raw bytes, because the axum layer has no unit tests: every
/// way the body can be wrong (not JSON, no `mode`, a non-string, an unknown value)
/// comes back as an `Err` the handler turns into one `400`, where axum's own `Json`
/// extractor would answer 400, 415 or 422 depending on which.
pub fn transcription_mode_from_body(body: &[u8]) -> Result<(TranscriptionMode, Option<u64>), String> {
    // v0.37.2: `"both"` is still accepted (an older phone sends it) and read as `"phone"`.
    const EXPECTED: &str = "expected { \"mode\": \"phone\" | \"desktop\" }";
    let json: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| format!("the body is not JSON; {EXPECTED}"))?;
    let mode = json
        .get("mode")
        .and_then(|m| m.as_str())
        .ok_or_else(|| format!("no mode given; {EXPECTED}"))?;
    let mode = TranscriptionMode::parse(mode).ok_or_else(|| format!("unknown mode; {EXPECTED}"))?;
    // v0.31.22: `changedAt` is optional. A phone older than this phase sends none, and the
    // caller stamps the arrival time instead, which keeps that phone's behaviour exactly
    // as it was: its change wins unless the desktop is changed after the request lands.
    let changed_at = json.get("changedAt").and_then(|v| v.as_u64());
    Ok((mode, changed_at))
}

/// v0.31.11: fired when `config.json` was changed by something other than the
/// Settings screen (today: the phone's `PUT /settings/transcription-mode`). The
/// frontend re-reads `get_settings` on it. Mirrored as `SETTINGS_CHANGED_EVENT` in
/// `apps/desktop/src/lib/api.ts`.
pub const SETTINGS_CHANGED_EVENT: &str = "settings-changed";

/// v0.31.11: the phone's write of the mode. Returns whether the stored value
/// changed, so the caller emits `SETTINGS_CHANGED_EVENT` only when it did. Saved
/// through `write_config`, like every config write (ADR-0046's mirror).
/// What the stored config says about the mode after a write was attempted: the value that
/// won and whether this call is what changed it (the caller emits `SETTINGS_CHANGED_EVENT`
/// only when it did). v0.31.22: the phone is answered with this, so a change of its own
/// that lost is replaced by the winner rather than being sent again for ever.
pub struct StoredMode {
    pub mode: TranscriptionMode,
    pub changed_at: u64,
    pub changed: bool,
}

/// v0.31.22: whether an incoming mode change replaces the stored one.
///
/// Newest wins. A tie goes to the **incoming** change — the phone's — because a tie means
/// the two choices cannot be ordered, and answering the phone "you lost" would leave its
/// change pending for ever, re-sent on every probe. A change to the value already stored is
/// never a write: nothing would differ, and a write would re-stamp the time and rewrite
/// ADR-0046's mirror inside the Vault for nothing.
///
/// Pure, so it has a test without an `AppHandle`.
fn mode_change_wins(
    stored: (TranscriptionMode, u64),
    incoming: (TranscriptionMode, u64),
) -> bool {
    let ((stored_mode, stored_at), (incoming_mode, incoming_at)) = (stored, incoming);
    incoming_at >= stored_at && incoming_mode != stored_mode
}

pub fn set_transcription_mode(
    app: &AppHandle,
    mode: TranscriptionMode,
    changed_at: u64,
) -> Result<StoredMode, String> {
    // v0.31.19: through `mutate_config`, so this one field cannot be written on top of a
    // Settings save that landed in the same moment — this call arrives on the server's
    // runtime while the Settings screen writes from the Tauri command thread.
    let (cfg, changed) = mutate_config(app, |cfg| {
        if !mode_change_wins((cfg.transcription_mode, cfg.transcription_mode_changed_at), (mode, changed_at)) {
            return Ok(Mutation::Keep(false));
        }
        cfg.transcription_mode = mode;
        cfg.transcription_mode_changed_at = changed_at;
        Ok(Mutation::Write(true))
    })?;
    Ok(StoredMode {
        mode: cfg.transcription_mode,
        changed_at: cfg.transcription_mode_changed_at,
        changed,
    })
}

/// v0.37.2 (ADR-0061): the one-time migration of the retired `both` mode. Run at every
/// launch (`init_from_config`); it writes only when `config.json` still says `"both"`, so
/// it is idempotent. The read already turns `"both"` into `Phone`; this makes the file say
/// so, through `mutate_config` like every config write (the phone's PUT may land at the same
/// moment), so `"both"` never reaches the Vault's mirror or a later reader again.
///
/// The stamp (`transcriptionModeChangedAt`) is **kept**: a migration stamped now would beat
/// a newer real choice made on a phone that was away (and the phone maps its own `both` to
/// `phone` without re-stamping either, so equal stamps never disagree). Returns whether it
/// wrote.
pub fn migrate_retired_both_mode(app: &AppHandle) -> bool {
    let Ok(path) = config_path(app) else { return false };
    migrate_retired_both_mode_at(&path, |cfg| remember_vault(app, cfg))
}

/// The migration over an explicit path, so a test runs it on a real file.
fn migrate_retired_both_mode_at(path: &Path, mirror: impl FnOnce(&VaultConfig)) -> bool {
    let says_both = |path: &Path| {
        fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
            .is_some_and(|json| json.get("transcriptionMode").and_then(|v| v.as_str()) == Some(RETIRED_TRANSCRIPTION_MODE))
    };
    if !says_both(path) {
        return false;
    }
    // Checked again under the lock: another writer may have rewritten the file meanwhile.
    mutate_config_at(
        path,
        |_cfg| {
            // `cfg` was read through the lenient reader, so its mode is already `Phone`.
            Ok(if says_both(path) { Mutation::Write(true) } else { Mutation::Keep(false) })
        },
        mirror,
    )
    .map(|(_, wrote)| wrote)
    .unwrap_or(false)
}

/// v0.37 (ADR-0058, 2026-12-08): the values of `VaultConfig::partial_accept_after`, in the
/// order the controls show them. Mirrored by `packages/shared/src/partial-transcript.ts`.
pub const PARTIAL_ACCEPT_AFTER_VALUES: [&str; 5] = ["1h", "6h", "24h", "3d", "never"];
pub const DEFAULT_PARTIAL_ACCEPT_AFTER: &str = "24h";

fn default_partial_accept_after() -> String {
    DEFAULT_PARTIAL_ACCEPT_AFTER.to_string()
}

/// Strict: `None` for anything but the five spellings (writers refuse; the file reads leniently).
pub fn parse_partial_accept_after(s: &str) -> Option<&'static str> {
    PARTIAL_ACCEPT_AFTER_VALUES.iter().copied().find(|v| *v == s)
}

fn lenient_partial_accept_after<'de, D>(d: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(d)?;
    Ok(raw.as_str().and_then(parse_partial_accept_after).unwrap_or(DEFAULT_PARTIAL_ACCEPT_AFTER).to_string())
}

/// The wait in milliseconds; `None` for `"never"` (and, defensively, anything unknown).
pub fn partial_accept_after_ms(v: &str) -> Option<i64> {
    const HOUR: i64 = 60 * 60 * 1000;
    match v {
        "1h" => Some(HOUR),
        "6h" => Some(6 * HOUR),
        "24h" => Some(24 * HOUR),
        "3d" => Some(72 * HOUR),
        _ => None,
    }
}

/// v0.37: the body of `PUT /settings/partial-accept-after`, `{ "value": "…", "changedAt"?: n }`.
/// Pure over the raw bytes, like `transcription_mode_from_body`: every bad body is one `400`.
pub fn partial_accept_after_from_body(body: &[u8]) -> Result<(String, Option<u64>), String> {
    const EXPECTED: &str = "expected { \"value\": \"1h\" | \"6h\" | \"24h\" | \"3d\" | \"never\" }";
    let json: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| format!("the body is not JSON; {EXPECTED}"))?;
    let value = json
        .get("value")
        .and_then(|m| m.as_str())
        .ok_or_else(|| format!("no value given; {EXPECTED}"))?;
    let value = parse_partial_accept_after(value).ok_or_else(|| format!("unknown value; {EXPECTED}"))?;
    Ok((value.to_string(), json.get("changedAt").and_then(|v| v.as_u64())))
}

/// v0.37: the stored threshold after a phone write, as `/settings/partial-accept-after` answers.
pub struct StoredPartialAcceptAfter {
    pub value: String,
    pub changed_at: u64,
    pub changed: bool,
}

/// v0.37: the same conflict rule as the transcription mode (`mode_change_wins`): the newer
/// change wins, a tie goes to the incoming (phone) change, the value already stored is no write.
fn setting_change_wins(stored: (&str, u64), incoming: (&str, u64)) -> bool {
    incoming.1 >= stored.1 && incoming.0 != stored.0
}

pub fn set_partial_accept_after(app: &AppHandle, value: &str, changed_at: u64) -> Result<StoredPartialAcceptAfter, String> {
    let value = parse_partial_accept_after(value).ok_or_else(|| format!("unknown value: {value}"))?;
    let (cfg, changed) = mutate_config(app, |cfg| {
        if !setting_change_wins((&cfg.partial_accept_after, cfg.partial_accept_after_changed_at), (value, changed_at)) {
            return Ok(Mutation::Keep(false));
        }
        cfg.partial_accept_after = value.to_string();
        cfg.partial_accept_after_changed_at = changed_at;
        Ok(Mutation::Write(true))
    })?;
    Ok(StoredPartialAcceptAfter {
        value: cfg.partial_accept_after.clone(),
        changed_at: cfg.partial_accept_after_changed_at,
        changed,
    })
}

/// v0.37.1 (ADR-0060, 2026-12-10): the values of `VaultConfig::hindi_script`. Mirrored by
/// `packages/shared/src/hindi-script.ts`.
pub const HINDI_SCRIPT_VALUES: [&str; 2] = ["latin", "devanagari"];

fn default_hindi_script() -> String {
    "latin".to_string()
}

/// Strict: `None` for anything but the two spellings (writers refuse; the file reads leniently).
pub fn parse_hindi_script(s: &str) -> Option<&'static str> {
    HINDI_SCRIPT_VALUES.iter().copied().find(|v| *v == s)
}

fn lenient_memo_cleanup<'de, D>(d: D) -> Result<crate::ai::cleanup::CleanupLevel, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(d)?;
    Ok(serde_json::from_value(raw).unwrap_or_default())
}

fn lenient_speech_languages<'de, D>(d: D) -> Result<Option<Vec<String>>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    Ok(crate::ai::speech_models::parse_stored(&serde_json::Value::deserialize(d)?))
}

fn lenient_hindi_script<'de, D>(d: D) -> Result<String, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = serde_json::Value::deserialize(d)?;
    Ok(raw.as_str().and_then(parse_hindi_script).unwrap_or("latin").to_string())
}

/// v0.37.1: the body of `PUT /settings/hindi-script`, `{ "value": "latin" | "devanagari",
/// "changedAt"?: n }`. Pure over the raw bytes: every bad body is one `400`.
pub fn hindi_script_from_body(body: &[u8]) -> Result<(String, Option<u64>), String> {
    const EXPECTED: &str = "expected { \"value\": \"latin\" | \"devanagari\" }";
    let json: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| format!("the body is not JSON; {EXPECTED}"))?;
    let value = json
        .get("value")
        .and_then(|m| m.as_str())
        .ok_or_else(|| format!("no value given; {EXPECTED}"))?;
    let value = parse_hindi_script(value).ok_or_else(|| format!("unknown value; {EXPECTED}"))?;
    Ok((value.to_string(), json.get("changedAt").and_then(|v| v.as_u64())))
}

/// v0.37.1: the stored script after a phone write, as `/settings/hindi-script` answers.
pub struct StoredHindiScript {
    pub value: String,
    pub changed_at: u64,
    pub changed: bool,
}

/// v0.37.1 fix round 1 (S5): what an incoming choice of the script does to the stored one.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ScriptUpdate {
    /// Older than the stored choice: nothing changes.
    Keep,
    /// The value already stored, chosen again later: only its time moves, so an older choice
    /// of the other value arriving afterwards (another phone, offline) still loses.
    Stamp,
    /// A newer choice of the other value: stored, and every memo is re-derived.
    Change,
}

/// The transcription mode's order (newer wins, a tie to the incoming change), except that a
/// newer choice of the same value advances the stored time (`ScriptUpdate::Stamp`).
pub(crate) fn hindi_script_update(stored: (&str, u64), incoming: (&str, u64)) -> ScriptUpdate {
    if incoming.1 < stored.1 {
        ScriptUpdate::Keep
    } else if incoming.0 != stored.0 {
        ScriptUpdate::Change
    } else if incoming.1 > stored.1 {
        ScriptUpdate::Stamp
    } else {
        ScriptUpdate::Keep
    }
}

/// v0.37.1: the phone's change, ordered by `hindi_script_update`. A change that won is
/// mirrored into the database and re-derives every memo (`apply_hindi_script_to_db`).
pub fn set_hindi_script(app: &AppHandle, value: &str, changed_at: u64) -> Result<StoredHindiScript, String> {
    let value = parse_hindi_script(value).ok_or_else(|| format!("unknown value: {value}"))?;
    let (cfg, changed) = mutate_config(app, |cfg| {
        match hindi_script_update((&cfg.hindi_script, cfg.hindi_script_changed_at), (value, changed_at)) {
            ScriptUpdate::Keep => Ok(Mutation::Keep(false)),
            ScriptUpdate::Stamp => {
                cfg.hindi_script_changed_at = changed_at;
                Ok(Mutation::Write(false))
            }
            ScriptUpdate::Change => {
                cfg.hindi_script = value.to_string();
                cfg.hindi_script_changed_at = changed_at;
                Ok(Mutation::Write(true))
            }
        }
    })?;
    if changed {
        apply_hindi_script_to_db(app);
    }
    Ok(StoredHindiScript { value: cfg.hindi_script.clone(), changed_at: cfg.hindi_script_changed_at, changed })
}

/// v0.37.1: mirror the script into the open Vault's database and bring every memo that follows
/// it in line. Best effort: no Vault open (first run) is nothing to do, and a failure leaves the
/// memos as they were, which is never wrong, only not yet converted (the next Vault open runs it
/// again).
///
/// Fix round 1 (S4): the script applied is the one `config.json` holds *now*, read while the
/// database lock is held, never a caller's snapshot. Two writers that committed in one order
/// can reach here in the other; each applies whatever was committed last, so the later of the
/// two leaves the mirror and the memos on the final setting.
pub fn apply_hindi_script_to_db(app: &AppHandle) {
    let state = app.state::<AppState>();
    let guard = state.db.lock().unwrap();
    if let Some(conn) = guard.as_ref() {
        if let Err(e) = apply_committed_script(conn, || read_config(app).map(|c| c.hindi_script)) {
            eprintln!("hindi script: re-deriving transcripts failed: {e}");
        }
    }
}

/// `apply_hindi_script_to_db`'s body over a connection: reads the committed script and applies
/// it. Fix round 2 (NEW-2): a config that can't be read (a locked or half-written file) applies
/// nothing — never Latin by default, which would rewrite a Devanagari Vault. The mirror and the
/// memos stay as they are, which is never wrong; the next change or Vault open applies again.
pub(crate) fn apply_committed_script(
    conn: &Connection,
    committed: impl FnOnce() -> Option<String>,
) -> Result<usize, String> {
    let Some(script) = committed() else {
        return Ok(0);
    };
    crate::ai::romanize::apply_script(conn, crate::ai::romanize::HindiScript::parse(&script))
}

/// v0.30.7: see `VaultConfig::canvas_open_mode`.
pub const CANVAS_OPEN_MODES: [&str; 2] = ["readable", "all"];

/// v0.42.1: see `VaultConfig::main_view`.
pub const MAIN_VIEWS: [&str; 2] = ["inbox", "graph"];

fn check_main_view(v: &str) -> Result<(), String> {
    if MAIN_VIEWS.contains(&v) {
        Ok(())
    } else {
        Err(format!("unknown main view: {v}"))
    }
}

fn default_main_view() -> String {
    "inbox".into()
}

fn default_canvas_open_mode() -> String {
    "readable".to_string()
}

/// v0.30.7: 75% keeps a 13px card title near 10px on screen.
fn default_canvas_readable_zoom() -> f64 {
    0.75
}

/// v0.30.7: the floor the Settings list offers is 50–100%. Anything outside the
/// canvas's own zoom range is meaningless (below 0.2 the wheel can't reach it; above
/// 1 a fit never zooms in), so it is clamped rather than refused, and a non-number
/// falls back to the default.
pub fn normalize_canvas_readable_zoom(v: f64) -> f64 {
    if v.is_finite() {
        v.clamp(0.2, 1.0)
    } else {
        default_canvas_readable_zoom()
    }
}

fn default_server_port() -> u16 {
    crate::server::DEFAULT_PORT
}

fn default_backup_retention() -> u32 {
    3
}

/// v0.21 D11: a phone and a spare. Low enough that a device you don't recognise is
/// noticed, high enough that the common case never meets the cap.
fn default_max_devices() -> u32 {
    2
}

/// v0.24.11: **off**. See `VaultConfig::allow_lan_fallback` — an existing config
/// spells the field out, so this fires only for a Vault that has never chosen, and a
/// Vault that has never chosen should not be serving a cleartext port to the Wi-Fi.
fn default_allow_lan_fallback() -> bool {
    false
}

fn default_theme() -> String {
    "system".into()
}

fn default_fetch_link_previews() -> bool {
    true
}

/// v0.24.11: off. See `VaultConfig::allow_private_link_previews`.
fn default_allow_private_link_previews() -> bool {
    false
}

fn default_suggest_tags_for_filed() -> bool {
    true
}

/// v0.20.5: notify on a permanently-failed background job. Default **on** — see
/// `VaultConfig::notify_job_failures` for why shipping this off would preserve the
/// exact silence the phase exists to end.
fn default_notify_job_failures() -> bool {
    true
}

/// v0.14 D2: Obsidian's common grouping/organizing frontmatter keys. `pub(crate)`
/// so `obsidian::run_import` can fall back to it when no config exists yet.
pub(crate) fn default_import_tag_keys() -> Vec<String> {
    vec!["group".into(), "project".into(), "area".into(), "category".into(), "topic".into()]
}

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("config.json"))
}

/// Read the persisted config. `None` if it doesn't exist yet or fails to parse
/// (first run — `choose_vault` writes the first real one).
pub fn read_config(app: &AppHandle) -> Option<VaultConfig> {
    read_config_at(&config_path(app).ok()?)
}

/// v0.31.19: the same read over an explicit path, for `mutate_config_at`.
fn read_config_at(path: &Path) -> Option<VaultConfig> {
    let text = fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// v0.31.19: every read-modify-write of `config.json` holds this.
///
/// Two paths each change one field and write the whole file: the Settings screen
/// (`update_settings`, on the Tauri command thread) and the phone's
/// `PUT /settings/transcription-mode` (`set_transcription_mode`, on the server's
/// runtime). Unlocked, the loser reads before the winner writes and then serialises its
/// own stale copy over it, reverting every field the winner had changed — silently,
/// because both writes succeed and neither caller is wrong.
///
/// A poisoned lock is recovered rather than propagated: one panicking mutation must not
/// make every later Settings change fail for the life of the process.
static CONFIG_MUTATION: Mutex<()> = Mutex::new(());

/// What a mutation decided. `Keep` writes nothing: the stored config already said what
/// the caller wanted, and a pointless write would also touch ADR-0046's mirror inside the
/// Vault, which may be a drive that has to spin up for it.
pub enum Mutation<T> {
    Write(T),
    Keep(T),
}

/// Read `config.json`, apply `change`, write it back, with no other writer in between.
/// Returns the config as stored plus whatever `change` reported.
///
/// `change` must not `.await`: the guard is a `std::sync::Mutex` and would be held across
/// the suspension point. Callers that await (the server lifecycle in `update_settings`,
/// the model shutdowns in `move_ai_data`) do it outside this call.
pub fn mutate_config<T>(
    app: &AppHandle,
    change: impl FnOnce(&mut VaultConfig) -> Result<Mutation<T>, String>,
) -> Result<(VaultConfig, T), String> {
    let path = config_path(app)?;
    mutate_config_at(&path, change, |cfg| remember_vault(app, cfg))
}

/// The lock, the read, the mutation and the write, over an explicit path — so a test can
/// run two of them at once without an `AppHandle`. `mirror` runs inside the lock too: a
/// mirror written after the lock released could record an older config than the file it
/// is the recovery copy of.
fn mutate_config_at<T>(
    path: &Path,
    change: impl FnOnce(&mut VaultConfig) -> Result<Mutation<T>, String>,
    mirror: impl FnOnce(&VaultConfig),
) -> Result<(VaultConfig, T), String> {
    let _guard = CONFIG_MUTATION.lock().unwrap_or_else(|e| e.into_inner());
    let mut cfg = read_config_at(path).ok_or("vault not initialized")?;
    match change(&mut cfg)? {
        Mutation::Keep(out) => Ok((cfg, out)),
        Mutation::Write(out) => {
            write_config_to(path, &cfg)?;
            mirror(&cfg);
            Ok((cfg, out))
        }
    }
}

pub fn write_config(app: &AppHandle, cfg: &VaultConfig) -> Result<(), String> {
    let _guard = CONFIG_MUTATION.lock().unwrap_or_else(|e| e.into_inner());
    write_config_locked(app, cfg)
}

/// The write itself. `CONFIG_MUTATION` is already held — `std::sync::Mutex` is not
/// reentrant, so nothing holding it may call `write_config`.
fn write_config_locked(app: &AppHandle, cfg: &VaultConfig) -> Result<(), String> {
    write_config_to(&config_path(app)?, cfg)?;
    // v0.30.2 (ADR-0046): best-effort, after the real write. A Vault on a drive
    // that is unplugged right now must not make a Settings change fail.
    remember_vault(app, cfg);
    Ok(())
}

/// v0.30.2 (ADR-0046): the copy of `config.json` that lives inside the Vault. It
/// is what makes the Vault self-describing — its `vaultId`, its phone-sync and
/// tray settings travel with the folder instead of with the install.
pub(crate) const VAULT_CONFIG_MIRROR: &str = "tesseract.config.json";

/// v0.30.2 (ADR-0046): where the "which folder was my Vault" pointer lives —
/// `%APPDATA%\com.v3sper.tesseract.vault\location.json` on Windows.
///
/// Deliberately **not** inside `app_config_dir()`. The NSIS uninstaller's "Delete
/// the application data" box runs `RmDir /r "$APPDATA\${BUNDLEID}"` and the same for
/// `$LOCALAPPDATA` — exactly those two paths and nothing else — and "Uninstall before
/// installing" is the pre-selected answer when an older version is found. Until
/// v0.30.2 the Vault's location existed only inside that directory, so one tick
/// in that box sent the user back to FirstRun and minted a new `vaultId`, which
/// orphaned every paired phone. A sibling directory is outside `RmDir`'s reach.
fn pointer_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(breadcrumb_dir(app)?.join("location.json"))
}

/// v0.30.2: the machine-local directory that outlives "Delete the application data"
/// — `%APPDATA%\com.v3sper.tesseract.vault`. Holds the Vault pointer, and the
/// uninstaller's one-shot autostart hand-off (`installer-hooks.nsh` writes it as
/// `%APPDATA%\${BUNDLEID}.vault`, so the two spellings must stay equal).
pub(crate) fn breadcrumb_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join(pointer_dir_name(&app.config().identifier)))
}

/// A sibling of the bundle-id directory, never a child of it: `RmDir /r` on
/// `$APPDATA\com.v3sper.tesseract` takes everything beneath that path and nothing
/// beside it.
pub(crate) fn pointer_dir_name(identifier: &str) -> String {
    format!("{identifier}.vault")
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VaultPointer {
    vault_path: String,
}

/// Refresh both breadcrumbs. Failures are logged, never returned: they are a
/// safety net for a later reinstall, not part of the write the caller asked for.
fn remember_vault(app: &AppHandle, cfg: &VaultConfig) {
    let dir = PathBuf::from(&cfg.vault_path);
    if !dir.is_dir() {
        return;
    }
    if let Err(e) = write_config_to(&dir.join(VAULT_CONFIG_MIRROR), cfg) {
        eprintln!("[tesseract] could not mirror config.json into the Vault: {e}");
    }
    let written = pointer_path(app).and_then(|p| write_pointer(&p, &dir));
    if let Err(e) = written {
        eprintln!("[tesseract] could not record the Vault's location: {e}");
    }
}

fn write_pointer(pointer: &Path, vault: &Path) -> Result<(), String> {
    if let Some(parent) = pointer.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(&VaultPointer {
        vault_path: vault.to_string_lossy().to_string(),
    })
    .map_err(|e| e.to_string())?;
    // v0.31.19: atomic for the same reason the config is — once app data has been
    // deleted this file is the only record of where the Vault lives.
    write_json_atomically(pointer, &json)
}

/// What is left of `path` below `root`, or `None` when it is not in there. Windows ignores case and
/// has a second spelling for every path (`\\?\`), and a stored path can be in either.
fn path_inside(path: &str, root: &str) -> Option<PathBuf> {
    fn plain(p: &str) -> PathBuf {
        match (p.strip_prefix(r"\\?\UNC\"), p.strip_prefix(r"\\?\")) {
            (Some(share), _) => PathBuf::from(format!(r"\\{share}")),
            (None, Some(rest)) => PathBuf::from(rest),
            _ => PathBuf::from(p),
        }
    }
    let same = |a: &std::ffi::OsStr, b: &std::ffi::OsStr| {
        a == b || (cfg!(windows) && a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase())
    };
    let (path, root) = (plain(path), plain(root));
    let mut parts = path.components();
    for want in root.components() {
        if !parts.next().is_some_and(|got| same(got.as_os_str(), want.as_os_str())) {
            return None;
        }
    }
    Some(parts.as_path().to_path_buf())
}

/// The mirror inside `dir`, if `dir` is a real Vault (holds `tesseract.db`) and the
/// mirror parses. `vault_path` is rewritten to `dir` — the folder may have been
/// moved or copied since the mirror was written, and where it is now is the only
/// answer that matters. An `ai_data_dir` that no longer exists falls back to the
/// AppData default rather than pointing every model slot at a missing folder.
fn read_vault_mirror(dir: &Path) -> Option<VaultConfig> {
    if !dir.join("tesseract.db").is_file() {
        return None;
    }
    let text = fs::read_to_string(dir.join(VAULT_CONFIG_MIRROR)).ok()?;
    let mut cfg: VaultConfig = serde_json::from_str(&text).ok()?;
    let was = std::mem::replace(&mut cfg.vault_path, dir.to_string_lossy().to_string());
    // v0.43: models kept inside the Vault moved with it, so follow them to where they are now.
    if let Some(moved) = cfg.ai_data_dir.as_deref().and_then(|ai| path_inside(ai, &was)).map(|inside| dir.join(inside)) {
        if moved.is_dir() {
            cfg.ai_data_dir = Some(moved.to_string_lossy().to_string());
        }
    }
    if cfg.ai_data_dir.as_deref().is_some_and(|ai| !Path::new(ai).is_dir()) {
        cfg.ai_data_dir = None;
    }
    Some(cfg)
}

/// v0.30.2: `config.json` is missing (or unreadable) — rebuild it from the pointer.
/// Pointer → a folder holding `tesseract.db` → that folder's mirror if it has one,
/// otherwise a fresh config for it (a Vault last opened by a build older than
/// v0.30.2 has a pointer only after its first launch on this one, so in practice
/// the mirror is there whenever the pointer is). `None` means FirstRun, as before.
fn recover_config_from(pointer: &Path) -> Option<VaultConfig> {
    let text = fs::read_to_string(pointer).ok()?;
    let p: VaultPointer = serde_json::from_str(&text).ok()?;
    let dir = PathBuf::from(&p.vault_path);
    if !dir.join("tesseract.db").is_file() {
        return None;
    }
    Some(read_vault_mirror(&dir).unwrap_or_else(|| fresh_config(&dir, None)))
}

/// v0.10 D9: used by `backup::backup_now` to write a redacted `config.json` into a
/// snapshot folder — the same serialization, an explicit path instead of the app's
/// own config location.
pub fn write_config_to(path: &Path, cfg: &VaultConfig) -> Result<(), String> {
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    write_json_atomically(path, &json)
}

/// v0.31.19: write beside the target, then one rename over it.
///
/// `fs::write` truncates first, so a crash or a power cut mid-write leaves a
/// `config.json` that is empty or half an object. `read_config` answers `None` for
/// anything that does not parse, and `None` reads as "vault not initialized" — the
/// FirstRun screen, a freshly minted `vaultId`, and every paired phone orphaned, which is
/// the exact failure ADR-0046's pointer and mirror were added to survive. Leaning on that
/// recovery for something a rename prevents outright is the wrong way round.
///
/// The temp file is a sibling, so the rename is never a cross-volume move, and it is
/// flushed before the rename: without that the rename can be committed ahead of the bytes
/// and leave an empty file behind, which is the same failure by another route.
///
/// v0.37.2: a file that already holds these bytes is left alone. `remember_vault` runs at every
/// launch, and rewriting an unchanged mirror moved its modified time inside the user's folder,
/// which a backup or sync tool watching the Vault takes for a change (device runs, 2026-12-20).
fn write_json_atomically(path: &Path, json: &str) -> Result<(), String> {
    if fs::read(path).is_ok_and(|current| current == json.as_bytes()) {
        return Ok(());
    }
    let tmp = path.with_extension("tmp");
    let write = || -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(json.as_bytes())?;
        file.sync_all()
    };
    if let Err(e) = write() {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

/// v0.14.5: root for AI artifacts (`models/`, `bin/`) — the config override if one
/// is set, else the original `app_data_dir` default. Every AI path (`models_host`,
/// `ai::slot_dir`, the `model_status` display dir) resolves through this single
/// helper so a Settings-driven move only has to update `config.json`.
pub fn ai_root(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = read_config(app).and_then(|c| c.ai_data_dir) {
        return Ok(PathBuf::from(dir));
    }
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// D3: backfill `vault_id` for configs written before v0.10 (idempotent, same
/// one-shot-backfill pattern as `commands::canvas::ensure_inbox`). Returns the id.
pub fn ensure_vault_id(app: &AppHandle) -> Result<String, String> {
    // v0.31.19: under the config lock like every other read-modify-write. Two callers
    // racing here would each mint an id, and the one that lost would hand a phone a
    // `vaultId` the stored config no longer carries.
    let (_, id) = mutate_config(app, |cfg| {
        if let Some(id) = &cfg.vault_id {
            return Ok(Mutation::Keep(id.clone()));
        }
        let id = Uuid::now_v7().to_string();
        cfg.vault_id = Some(id.clone());
        Ok(Mutation::Write(id))
    })?;
    Ok(id)
}

#[tauri::command]
pub fn get_settings(app: AppHandle) -> Result<VaultConfig, String> {
    read_config(&app).ok_or_else(|| "vault not initialized".to_string())
}

/// Partial update for the Settings screen (server toggle/port, backup retention).
/// `vault_id` is never set through this path — it has its own dedicated mutation
/// (`ensure_vault_id`), as do devices (`pairing::revoke_device` and friends).
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    #[serde(default)]
    pub server_enabled: Option<bool>,
    #[serde(default)]
    pub server_port: Option<u16>,
    /// v0.21 D11: the device cap. Lowering it below the number of live devices does
    /// **not** revoke anything — it only refuses the next pairing. Revoking is an
    /// explicit act with a name attached to it.
    #[serde(default)]
    pub max_devices: Option<u32>,
    /// v0.21 D14: the local-network fallback switch. Changing it rebinds the server,
    /// because the value decides which address it listens on.
    #[serde(default)]
    pub allow_lan_fallback: Option<bool>,
    #[serde(default)]
    pub backup_retention: Option<u32>,
    #[serde(default)]
    pub theme: Option<String>,
    /// v0.17.2: the Settings switch for automatic link previews.
    #[serde(default)]
    pub fetch_link_previews: Option<bool>,
    /// v0.24.11: the Settings switch for previewing addresses on your own network.
    #[serde(default)]
    pub allow_private_link_previews: Option<bool>,
    /// v0.47: the Settings switch for sorting without the Sync button.
    #[serde(default)]
    pub organise_by_itself: Option<bool>,
    /// v0.19.4: the Settings switch for tag suggestions on hand-filed Objects.
    #[serde(default)]
    pub suggest_tags_for_filed: Option<bool>,
    /// v0.14 D2: replaces the whole list. Lowercased/trimmed, empties dropped —
    /// an empty list is valid (disables mapped-key import entirely).
    #[serde(default)]
    pub import_tag_keys: Option<Vec<String>>,
    /// v0.16: replaces the whole overrides map (same whole-value semantics as
    /// `import_tag_keys`) — an empty map is valid and means "all defaults".
    #[serde(default)]
    pub shortcuts: Option<HashMap<String, String>>,
    /// v0.19.7 D8: ✕ hides to the tray. See `VaultConfig::close_to_tray`.
    #[serde(default)]
    pub close_to_tray: Option<bool>,
    /// v0.19.7 D9: the login launch starts hidden in the tray.
    #[serde(default)]
    pub start_minimized: Option<bool>,
    /// v0.19.7 D4: the one-time notification's fired flag. Written by the close
    /// handler itself, not by a user control — it goes through the patch so there is
    /// still exactly one config write path.
    #[serde(default)]
    pub close_to_tray_notice_shown: Option<bool>,
    /// v0.19.7 D2b: written by FirstRun and by the first-Phone-sync-enable prompt.
    #[serde(default)]
    pub close_to_tray_prompt_shown: Option<bool>,
    /// v0.20.5: see `VaultConfig::notify_job_failures`.
    #[serde(default)]
    pub notify_job_failures: Option<bool>,
    /// v0.30.7: `"readable"` or `"all"`. See `VaultConfig::canvas_open_mode`.
    #[serde(default)]
    pub canvas_open_mode: Option<String>,
    /// v0.40: see `VaultConfig::memo_cleanup`. An unknown level is refused by serde.
    pub memo_cleanup: Option<crate::ai::cleanup::CleanupLevel>,
    /// v0.40: see `VaultConfig::speech_languages`. An unknown code or an empty list is refused.
    #[serde(default)]
    pub speech_languages: Option<Vec<String>>,
    /// v0.30.7: the readable floor, clamped on write.
    #[serde(default)]
    pub canvas_readable_zoom: Option<f64>,
    /// v0.42.1: `"inbox"` or `"graph"`. See `VaultConfig::main_view`.
    #[serde(default)]
    pub main_view: Option<String>,
    /// v0.31.11 (ADR-0050): `"both"`, `"phone"` or `"desktop"`. A `String`, not the
    /// enum, so an unknown value is refused by `apply_transcription_mode` with a
    /// sentence instead of failing the whole patch inside serde.
    #[serde(default)]
    pub transcription_mode: Option<String>,
    /// v0.37: `"1h"`, `"6h"`, `"24h"`, `"3d"` or `"never"`; refused otherwise.
    #[serde(default)]
    pub partial_accept_after: Option<String>,
    /// v0.37.1: `"latin"` or `"devanagari"`; refused otherwise.
    #[serde(default)]
    pub hindi_script: Option<String>,
    /// v0.35 (ADR-0055): 7, 30, 90, 365, or `null` for forever. Absent leaves it alone.
    #[serde(default, deserialize_with = "present_option")]
    pub version_history_days: Option<Option<u32>>,
}

/// v0.31.11: the patch's write of the mode, split out so it has a test without an
/// `AppHandle`. Refused rather than read as `both`: a write that names a mode the
/// app doesn't have is a bug in the caller, and storing the default would hide it.
fn apply_transcription_mode(cfg: &mut VaultConfig, raw: &str) -> Result<(), String> {
    cfg.transcription_mode =
        TranscriptionMode::parse(raw).ok_or_else(|| format!("unknown transcription mode: {raw}"))?;
    Ok(())
}

/// v0.31.19: what the caller still has to do once the write is done, decided while the
/// patch is in hand. The server lifecycle runs outside the config lock because it awaits,
/// and the patch itself is consumed by the mutation.
pub struct SettingsEffects {
    /// Phone sync as it stood before this patch.
    was_enabled: bool,
    /// Either of the two fields that decide which address `server::start` binds.
    rebind_requested: bool,
    /// v0.37.1: the Hindi script changed, so the memos are re-derived after the write.
    script_changed: bool,
}

/// v0.31.19: the patch applied to a config in memory, split out of `update_settings` so
/// it can run inside `mutate_config`'s lock — and so it has a test without an
/// `AppHandle`, the same reason `apply_transcription_mode` is its own function.
fn apply_settings_patch(
    cfg: &mut VaultConfig,
    patch: SettingsPatch,
) -> Result<SettingsEffects, String> {
    let mut effects = SettingsEffects {
        was_enabled: cfg.server_enabled,
        rebind_requested: patch.server_port.is_some() || patch.allow_lan_fallback.is_some(),
        script_changed: false,
    };
    if let Some(v) = patch.server_enabled {
        cfg.server_enabled = v;
    }
    if let Some(v) = patch.server_port {
        cfg.server_port = v;
    }
    if let Some(v) = patch.max_devices {
        cfg.max_devices = v.max(1); // v0.21 D11: a cap of 0 locks every phone out
    }
    if let Some(v) = patch.allow_lan_fallback {
        cfg.allow_lan_fallback = v;
    }
    if let Some(v) = patch.backup_retention {
        cfg.backup_retention = v.max(1); // D9: min 1
    }
    if let Some(v) = patch.theme {
        cfg.theme = v;
    }
    if let Some(v) = patch.fetch_link_previews {
        cfg.fetch_link_previews = v;
    }
    if let Some(v) = patch.allow_private_link_previews {
        cfg.allow_private_link_previews = v;
    }
    if let Some(v) = patch.organise_by_itself {
        cfg.organise_by_itself = v;
    }
    if let Some(v) = patch.suggest_tags_for_filed {
        cfg.suggest_tags_for_filed = v;
    }
    if let Some(v) = patch.import_tag_keys {
        cfg.import_tag_keys = v
            .into_iter()
            .map(|k| k.trim().to_lowercase())
            .filter(|k| !k.is_empty())
            .collect();
    }
    if let Some(v) = patch.shortcuts {
        // v0.16: whole-map replace. The frontend sends only the rows that differ
        // from the shipped default (`toOverrides`), so "reset all" is an empty map.
        cfg.shortcuts = v;
    }
    if let Some(v) = patch.close_to_tray {
        cfg.close_to_tray = v;
    }
    if let Some(v) = patch.start_minimized {
        cfg.start_minimized = v;
    }
    if let Some(v) = patch.close_to_tray_notice_shown {
        cfg.close_to_tray_notice_shown = v;
    }
    if let Some(v) = patch.close_to_tray_prompt_shown {
        cfg.close_to_tray_prompt_shown = v;
    }
    if let Some(v) = patch.notify_job_failures {
        cfg.notify_job_failures = v;
    }
    if let Some(v) = patch.memo_cleanup {
        cfg.memo_cleanup = v;
    }
    if let Some(v) = patch.speech_languages {
        cfg.speech_languages = Some(crate::ai::speech_models::parse_choice(&v)?);
    }
    if let Some(v) = patch.canvas_open_mode {
        // Refused rather than stored: an unknown mode would read as "readable" in
        // one place and "all" in another, depending on how each caller defaulted.
        if !CANVAS_OPEN_MODES.contains(&v.as_str()) {
            return Err(format!("unknown canvas open mode: {v}"));
        }
        cfg.canvas_open_mode = v;
    }
    if let Some(v) = patch.canvas_readable_zoom {
        cfg.canvas_readable_zoom = normalize_canvas_readable_zoom(v);
    }
    if let Some(v) = patch.main_view {
        check_main_view(&v)?;
        cfg.main_view = v;
    }
    if let Some(v) = patch.transcription_mode.as_deref() {
        // v0.31.22: stamped with this machine's clock, so a phone holding an older change
        // adopts this one instead of overwriting it on reconnect.
        let before = cfg.transcription_mode;
        apply_transcription_mode(cfg, v)?;
        if cfg.transcription_mode != before {
            cfg.transcription_mode_changed_at = crate::commands::objects::now_ms() as u64;
        }
    }
    if let Some(v) = patch.partial_accept_after.as_deref() {
        // v0.37: stamped like the mode, so the phone adopts this one on its next probe.
        let v = parse_partial_accept_after(v).ok_or_else(|| format!("unknown partial accept value: {v}"))?;
        if cfg.partial_accept_after != v {
            cfg.partial_accept_after = v.to_string();
            cfg.partial_accept_after_changed_at = crate::commands::objects::now_ms() as u64;
        }
    }
    if let Some(v) = patch.hindi_script.as_deref() {
        // v0.37.1: stamped like the mode, so the phone adopts this one on its next probe.
        let v = parse_hindi_script(v).ok_or_else(|| format!("unknown Hindi script: {v}"))?;
        if cfg.hindi_script != v {
            cfg.hindi_script = v.to_string();
            cfg.hindi_script_changed_at = crate::commands::objects::now_ms() as u64;
            effects.script_changed = true;
        }
    }
    if let Some(days) = patch.version_history_days {
        apply_version_history_days(cfg, days)?;
    }
    Ok(effects)
}

#[tauri::command]
pub async fn update_settings(app: AppHandle, patch: SettingsPatch) -> Result<VaultConfig, String> {
    // v0.31.19: read, apply and write under one lock, so a phone's `PUT
    // /settings/transcription-mode` arriving in the middle of this cannot be reverted by
    // this write, nor this patch by it. The lock is released before the awaits below.
    let (cfg, effects) =
        mutate_config(&app, |cfg| apply_settings_patch(cfg, patch).map(Mutation::Write))?;
    if effects.script_changed {
        apply_hindi_script_to_db(&app);
    }

    // D1: toggling (or port-changing while on) drives the server lifecycle.
    // v0.21 D14: `allow_lan_fallback` joins that list, because it decides which
    // address `server::start` binds — changing it without a rebind would leave the
    // switch describing a listener that isn't there.
    if cfg.server_enabled && (!effects.was_enabled || effects.rebind_requested) {
        crate::server::stop(&app).await;
        // v0.30.2: the error still reaches the switch that caused it, and the retry
        // loop takes over so a Tailscale that comes up a minute later is enough —
        // the user does not have to toggle the switch again to find out.
        if let Err(e) = crate::server::start(&app).await {
            crate::server::keep_trying(&app);
            return Err(e);
        }
    } else if !cfg.server_enabled && effects.was_enabled {
        crate::server::stop(&app).await;
    }
    Ok(cfg)
}

/// Fix round 1 (S3): `hindi_script` is the script of the Vault being opened — the config it is
/// opened with, which for a Vault adopted on first run is its mirror's, not the app's previous
/// (or default) config.
fn open_vault(app: &AppHandle, state: &AppState, dir: &Path, hindi_script: &str) -> Result<(), String> {
    // Self-heal: only first-run choose_vault created `attachments/`. A vault opened from
    // a saved config (or made by an older build / by hand) may lack it, which would make
    // every file import fail on a missing directory. Ensure it exists on every open.
    let _ = fs::create_dir_all(dir.join("attachments"));
    let conn = crate::db::open(&dir.join("tesseract.db")).map_err(|e| e.to_string())?;
    // Bootstrap the Inbox canvas + backfill canvas-less Objects (v0.3, D2). Idempotent.
    crate::commands::canvas::ensure_inbox(&conn).map_err(|e| e.to_string())?;
    // v0.5 §5.7: enqueue enrichment for the existing corpus (idempotent — jobs are
    // condition-guarded and deduped; drained opportunistically in the background).
    crate::jobs::enqueue_backlog(&conn).map_err(|e| e.to_string())?;
    // v0.20.5: give last session's failed jobs one more go. Deliberately here, on
    // Vault open, rather than on a timer — see `retry_failed_on_launch` for why a
    // repeating version would be the wrong shape. The failure reason survives the
    // reset, so anything that fails again is still visible and still explained.
    let _ = crate::jobs::retry_failed_on_launch(&conn);
    // v0.37.2: and re-send the phone every memo the desktop still gave up on (after the retry,
    // which re-queues the ordinary failures).
    let _ = crate::jobs::restamp_failed_waiting_memos(&conn);
    // v0.7 D1: app-start trigger — enqueue an Insights scan if the last one is stale.
    let _ = crate::insights::maybe_enqueue_on_start(&conn);
    // v0.8.5 D6: ditto for the Trash purge.
    let _ = crate::trash::maybe_enqueue_on_start(&conn);
    // v0.37.1 (ADR-0060, 2026-12-10): mirror the Hindi script into the database (its writers
    // read it there) and finish any re-derive a crash or an older build left undone.
    if let Err(e) = crate::ai::romanize::apply_script(&conn, crate::ai::romanize::HindiScript::parse(hindi_script)) {
        eprintln!("hindi script: re-deriving transcripts on open failed: {e}");
    }
    *state.db.lock().unwrap() = Some(conn);
    *state.vault.lock().unwrap() = Some(dir.to_path_buf());
    // Let the asset protocol serve inline Note images from this Vault (v0.2, D5).
    // v0.15 Part B: was `let _ =` — a failure here means every image on Board/
    // lightbox/inline-note silently 403s with no signal anywhere. Log instead of
    // discarding so a future recurrence is at least visible in the console.
    let attachments_dir = dir.join("attachments");
    if let Err(e) = app.asset_protocol_scope().allow_directory(&attachments_dir, true) {
        eprintln!("failed to register asset-protocol scope for {attachments_dir:?}: {e}");
    }
    Ok(())
}

/// Startup: if a saved config points at a valid Vault directory, open it.
/// Otherwise leave state uninitialized — the frontend shows the first-run screen.
///
/// v0.30.2 (ADR-0046): a missing `config.json` is no longer the end of it. The
/// pointer outside the app-data directory and the mirror inside the Vault rebuild
/// it, so an uninstall that deleted app data reopens the same Vault with the same
/// `vaultId` instead of asking where it is.
pub fn init_from_config(app: &AppHandle, state: &AppState) {
    let cfg = match read_config(app) {
        Some(cfg) => cfg,
        None => {
            let Some(cfg) = pointer_path(app).ok().and_then(|p| recover_config_from(&p)) else {
                return;
            };
            if write_config(app, &cfg).is_err() {
                return;
            }
            cfg
        }
    };
    // v0.37.2 (ADR-0061): a config still on the retired `both` mode says `phone` from now on.
    migrate_retired_both_mode(app);
    let dir = PathBuf::from(&cfg.vault_path);
    if !dir.is_dir() {
        return;
    }
    if open_vault(app, state, &dir, &cfg.hindi_script).is_err() {
        return;
    }
    // v0.30.2: a config written by an older build has neither breadcrumb yet, and
    // nothing else rewrites config.json on an ordinary launch.
    remember_vault(app, &cfg);
    // D3 backfill for pre-v0.10 configs; D1: resume the server if it was left on.
    let _ = ensure_vault_id(app);
    // v0.30.2: was a single `let _ = start()`. At login — the launch autostart makes
    // — Tailscale often has no address yet, so that one attempt failed, the error was
    // dropped, and Phone sync sat "on" with nothing listening until the next manual
    // toggle. The phone saw a desktop that had stopped answering.
    if cfg.server_enabled {
        crate::server::keep_trying(app);
    }
}

#[tauri::command]
pub fn vault_status(state: State<AppState>) -> bool {
    state.db.lock().unwrap().is_some()
}

/// What a Vault already in a folder has stored, for the first-run answers it would replace.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExistingVault {
    /// `None` is the app data folder.
    pub ai_dir: Option<String>,
    /// `None` was never answered.
    pub speech_languages: Option<Vec<String>>,
    pub memo_cleanup: crate::ai::cleanup::CleanupLevel,
    pub keep_running: bool,
}

/// v0.43: the Vault in `path`, or `null` for a folder that is not one. First run asks before
/// anything is created, so that an answer nobody gave does not replace what the Vault has
/// (ADR-0046, amended). Reads only.
///
/// An error is a folder that could not be read, which is not the same as one without a Vault.
/// Off the main thread: a network drive that is gone can take many seconds to say so.
#[tauri::command]
pub async fn inspect_vault(path: String) -> Result<Option<ExistingVault>, String> {
    tauri::async_runtime::spawn_blocking(move || existing_vault(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())?
}

fn existing_vault(dir: &Path) -> Result<Option<ExistingVault>, String> {
    if !dir.join("tesseract.db").try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    // A Vault without a readable mirror is adopted with the defaults, so that is what it has.
    let cfg = read_vault_mirror(dir).unwrap_or_else(|| fresh_config(dir, None));
    Ok(Some(ExistingVault {
        ai_dir: cfg.ai_data_dir,
        speech_languages: cfg.speech_languages,
        memo_cleanup: cfg.memo_cleanup,
        keep_running: cfg.close_to_tray,
    }))
}

/// First-run setup. `path` is a user-picked directory (via the dialog plugin) or
/// `None` for the default `%USERPROFILE%\TesseractVault`. Creates the Vault folder
/// + `attachments/`, opens the DB, and persists the config. (D2)
///
/// `ai_dir` (v0.14.5): where the first-run "Where should AI models go?" step sent
/// the user — `None` keeps the original AppData default, `Some(path)` is either
/// `{vault}\ai` or a fully custom folder (both already resolved by the caller).
/// Created up front so the very first model download has somewhere to land.
///
/// `main_view` (v0.43.1): `None` leaves it as it is, the Inbox or what an existing Vault had.
#[tauri::command]
pub fn choose_vault(
    app: AppHandle,
    state: State<AppState>,
    path: Option<String>,
    ai_dir: Option<String>,
    main_view: Option<String>,
) -> Result<String, String> {
    if let Some(v) = &main_view {
        check_main_view(v)?; // before anything is created
    }
    let dir: PathBuf = match path {
        Some(p) => PathBuf::from(p),
        None => {
            let home = app.path().home_dir().map_err(|e| e.to_string())?;
            home.join("TesseractVault")
        }
    };

    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(dir.join("attachments")).map_err(|e| e.to_string())?;

    if let Some(ai) = &ai_dir {
        fs::create_dir_all(ai).map_err(|e| e.to_string())?;
    }

    // v0.30.2 (ADR-0046): a folder that already is a Vault keeps its own identity.
    // Minting a fresh config here is what orphaned every paired phone when an
    // uninstall deleted app data and the user pointed FirstRun back at the same
    // folder — the `vaultId` those phones check against is in the mirror.
    // v0.37.1 fix round 1 (S3): decided before the open, so the open derives the adopted
    // Vault's memos in its own Hindi script, not the previous or default one.
    let cfg = adopt_or_create(&dir, ai_dir);
    let cfg = with_main_view(cfg, main_view);
    open_vault(&app, &state, &dir, &cfg.hindi_script)?;
    if let Err(e) = write_config(&app, &cfg) {
        // v0.43: first run reports this and stays, so `vault_status` must not say there is a Vault.
        *state.db.lock().unwrap() = None;
        *state.vault.lock().unwrap() = None;
        return Err(e);
    }
    // v0.30.2: an adopted Vault can arrive with Phone sync already on, and nothing
    // else starts the server until the next launch — `init_from_config` found no config
    // and returned before reaching its own start. Found by running the installed
    // build: the switch read "on", nothing listened, and the paired phone's token
    // could not reach a Vault that still honoured it.
    if cfg.server_enabled {
        crate::server::keep_trying(&app);
    }

    Ok(dir.to_string_lossy().to_string())
}

/// v0.43.1: first run's Board or Map, in the first config that is written. Saved with a second
/// command it would come too late: the app opens on the setting as soon as the Vault exists. Nothing
/// is preselected on that page, so an answer is always meant and also wins over an adopted Vault's.
fn with_main_view(mut cfg: VaultConfig, main_view: Option<String>) -> VaultConfig {
    if let Some(v) = main_view {
        cfg.main_view = v;
    }
    cfg
}

/// v0.30.2: FirstRun's config for `dir`. An existing Vault's mirror wins over the
/// defaults; the AI-folder answer FirstRun just collected wins over the mirror's
/// only when it names a folder. "Default (app data folder)" is the first button
/// and the one a returning user clicks without reading, so letting it overwrite a
/// mirror that points at a folder full of multi-GB models would cost a re-download
/// to answer a question nobody meant to change.
fn adopt_or_create(dir: &Path, ai_dir: Option<String>) -> VaultConfig {
    match read_vault_mirror(dir) {
        Some(mut cfg) => {
            if ai_dir.is_some() {
                cfg.ai_data_dir = ai_dir;
            }
            cfg
        }
        None => fresh_config(dir, ai_dir),
    }
}

/// A brand-new Vault's config: every field at its default and a new `vaultId`.
fn fresh_config(dir: &Path, ai_dir: Option<String>) -> VaultConfig {
    VaultConfig {
        vault_path: dir.to_string_lossy().to_string(),
        vault_id: Some(Uuid::now_v7().to_string()),
        server_enabled: false,
        server_port: default_server_port(),
        max_devices: default_max_devices(),
        allow_lan_fallback: default_allow_lan_fallback(),
        backup_retention: default_backup_retention(),
        theme: default_theme(),
        fetch_link_previews: default_fetch_link_previews(),
        allow_private_link_previews: default_allow_private_link_previews(),
        organise_by_itself: false,
        suggest_tags_for_filed: default_suggest_tags_for_filed(),
        import_tag_keys: default_import_tag_keys(),
        ai_data_dir: ai_dir,
        // v0.16: no overrides on a fresh Vault — every shortcut is at its default.
        shortcuts: HashMap::new(),
        // v0.19.7 D2: ✕ quits, exactly as it always has. FirstRun's checkbox writes
        // this immediately afterwards via `update_settings` if the user ticked it —
        // `choose_vault` has enough jobs already (plan §4 item 6).
        close_to_tray: false,
        start_minimized: false,
        close_to_tray_notice_shown: false,
        // FirstRun sets this immediately after, on the platforms where the switch is
        // rendered. A fresh Vault on macOS therefore stays `false` and will get the
        // prompt on first Phone-sync enable — except the prompt is Windows-only too,
        // so in practice macOS is never asked. Correct: ✕ there always hides the window
        // and the app keeps running, so there is nothing to ask about.
        close_to_tray_prompt_shown: false,
        notify_job_failures: default_notify_job_failures(),
        canvas_open_mode: default_canvas_open_mode(),
        memo_cleanup: Default::default(),
        speech_languages: None,
        canvas_readable_zoom: default_canvas_readable_zoom(),
        main_view: default_main_view(),
        transcription_mode: TranscriptionMode::default(),
        transcription_mode_changed_at: 0,
        partial_accept_after: default_partial_accept_after(),
        partial_accept_after_changed_at: 0,
        hindi_script: default_hindi_script(),
        hindi_script_changed_at: 0,
        retag_seconds_per_object: None,
        version_history_days: default_version_history_days(),
    }
}

/// v0.14.5 Settings control: move the AI tree (`models/`, `bin/`) to a new root
/// and persist it. `path: None` resets to the AppData default. Dedicated command
/// (like `pairing::revoke_device`) rather than a `SettingsPatch` field — it has
/// heavy side effects (subprocess shutdown, multi-GB file move) a plain field
/// write shouldn't trigger silently.
#[tauri::command]
pub async fn set_ai_data_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    path: Option<String>,
) -> Result<VaultConfig, String> {
    let cfg = read_config(&app).ok_or("vault not initialized")?;
    let old_root = ai_root(&app)?;
    let new_root = match &path {
        Some(p) => PathBuf::from(p),
        None => app.path().app_data_dir().map_err(|e| e.to_string())?,
    };
    if old_root == new_root {
        return Ok(cfg); // no-op — already there
    }
    // One-tap AI setup: refused while any model or runtime is downloading (the move
    // would copy a half-written `.part` and the download would carry on into the old
    // folder), and no download can start until the move ends. Released on every exit.
    let _move = crate::ai::download::claim_move(&app)?;

    // Windows file locks: every AI host must release its handle on the model/bin
    // files before we try to move them. Set back to `None` (not just shut down) —
    // the lazy-init call sites (`ensure_embedder`/`make_generative`/`make_captioner`)
    // rebuild from the new root on next use.
    {
        let mut g = state.embedder.lock().await;
        if let Some(e) = g.as_ref() {
            e.shutdown().await;
        }
        *g = None;
    }
    {
        let mut g = state.generative.lock().await;
        if let Some(c) = g.as_ref() {
            c.shutdown().await;
        }
        *g = None;
    }
    {
        let mut g = state.captioner.lock().await;
        if let Some(c) = g.as_ref() {
            c.shutdown().await;
        }
        *g = None;
    }
    {
        let mut g = state.transcriber.lock().await;
        if let Some(t) = g.as_ref() {
            t.shutdown().await;
        }
        *g = None;
    }
    {
        // No subprocess to kill — dropping the session releases the ONNX file handle.
        let mut g = state.image_embedder.lock().await;
        *g = None;
    }

    fs::create_dir_all(&new_root).map_err(|e| e.to_string())?;

    // Disk-space preflight (5% headroom, same margin as the per-model download
    // check in ai::download::download_model).
    let need = dir_size(&old_root.join("models")) + dir_size(&old_root.join("bin"));
    let free = crate::ai::download::free_space_bytes(&new_root);
    if (free as f64) < need as f64 * 1.05 {
        return Err(format!(
            "not enough disk space at the new location: need ~{} MB, have {} MB",
            (need as f64 * 1.05 / 1_048_576.0) as u64,
            free / 1_048_576
        ));
    }

    // On failure, old files are left in place and config is never written —
    // the caller can retry, or the user can delete + re-download per the
    // Settings error toast.
    move_ai_tree(&old_root, &new_root)?;

    // v0.31.19: re-read under the config lock rather than writing back the copy taken
    // before the move. Minutes of file copying have passed, and a Settings save or a
    // phone's mode PUT in that window would be reverted by a whole-file write of it.
    let (cfg, ()) = mutate_config(&app, |cfg| {
        cfg.ai_data_dir = path;
        Ok(Mutation::Write(()))
    })?;
    Ok(cfg)
}

/// Sum of file sizes under `dir` (recursive). Missing/unreadable dirs count as 0
/// — used only for the disk-space preflight's "how much are we moving" estimate.
fn dir_size(dir: &Path) -> u64 {
    let mut total = 0u64;
    let Ok(entries) = fs::read_dir(dir) else { return 0 };
    for entry in entries.flatten() {
        if let Ok(ty) = entry.file_type() {
            if ty.is_dir() {
                total += dir_size(&entry.path());
            } else if let Ok(meta) = entry.metadata() {
                total += meta.len();
            }
        }
    }
    total
}

/// v0.14.5: move `models/` and `bin/` from `old_root` to `new_root`. Pure fs, no
/// Tauri/AppHandle — takes plain paths so it's unit-testable with temp dirs
/// (house pattern: isolate pure logic, same as `moldParse.ts` on mobile). A
/// missing source subdir is a no-op, not an error (a fresh install may have no
/// `bin/` yet, e.g.).
pub(crate) fn move_ai_tree(old_root: &Path, new_root: &Path) -> Result<(), String> {
    for sub in ["models", "bin"] {
        move_dir(&old_root.join(sub), &new_root.join(sub))?;
    }
    Ok(())
}

fn move_dir(src: &Path, dst: &Path) -> Result<(), String> {
    if !src.exists() {
        return Ok(());
    }
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // Same-volume fast path. Cross-volume rename fails on Windows (ERROR_NOT_SAME_DEVICE
    // surfaces as a generic io::Error here) — fall back to recursive copy + delete.
    if fs::rename(src, dst).is_ok() {
        return Ok(());
    }
    copy_dir_recursive(src, dst)?;
    fs::remove_dir_all(src).map_err(|e| e.to_string())
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let ty = entry.file_type().map_err(|e| e.to_string())?;
        let target = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// UI overhaul (post-v0.12): configs written before the `theme` field
    /// existed must deserialize with the "system" default.
    #[test]
    fn ui_theme_defaults_to_system_on_old_config() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":false,"serverPort":7423,"backupRetention":3}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert_eq!(cfg.theme, "system");
    }

    #[test]
    fn ui_theme_roundtrips_through_settings_patch() {
        let patch: SettingsPatch = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        assert_eq!(patch.theme.as_deref(), Some("dark"));
        // and absent stays None (other fields untouched)
        let empty: SettingsPatch = serde_json::from_str("{}").unwrap();
        assert!(empty.theme.is_none());
    }

    /// v0.14 D2: configs written before `importTagKeys` existed must deserialize
    /// with the default mapping keys, not an empty list.
    #[test]
    fn v0_14_import_tag_keys_defaults_on_old_config() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":false,"serverPort":7423,"backupRetention":3}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert_eq!(cfg.import_tag_keys, vec!["group", "project", "area", "category", "topic"]);
    }

    #[test]
    fn v0_14_settings_patch_import_tag_keys_roundtrip() {
        let patch: SettingsPatch = serde_json::from_str(r#"{"importTagKeys":["Group"," Project "]}"#).unwrap();
        assert_eq!(patch.import_tag_keys, Some(vec!["Group".to_string(), " Project ".to_string()]));
        let empty: SettingsPatch = serde_json::from_str("{}").unwrap();
        assert!(empty.import_tag_keys.is_none());
    }

    /// v0.40: "never answered" is kept apart from an answer. A damaged value reads as English (a
    /// strict read would fail the whole file and open FirstRun); a write of an unknown code is refused.
    #[test]
    fn v0_40_speech_languages_read_leniently_and_write_strictly() {
        let read = |field: &str| {
            let json = format!(r#"{{"vaultPath":"C:/vault","serverEnabled":false,"serverPort":7423,"backupRetention":3{field}}}"#);
            serde_json::from_str::<VaultConfig>(&json).unwrap().speech_languages.map(|l| l.join(" "))
        };
        assert_eq!(read(""), None);
        assert_eq!(read(r#","speechLanguages":null"#), None);
        for (raw, want) in [(r#"["hi","en","hi","xx",3]"#, "en hi"), ("[]", "en"), (r#""hi""#, "en"), (r#"["ja"]"#, "ja")] {
            assert_eq!(read(&format!(r#","speechLanguages":{raw}"#)).as_deref(), Some(want), "{raw}");
        }

        let mut cfg = fresh_config(Path::new("C:/vault"), None);
        assert_eq!(cfg.speech_languages, None);
        let mut apply = |patch: &str| {
            let result = apply_settings_patch(&mut cfg, serde_json::from_str(patch).unwrap()).map(|_| ());
            (result.is_ok(), serde_json::to_value(&cfg).unwrap()["speechLanguages"].clone())
        };
        assert_eq!(apply(r#"{"theme":"light"}"#), (true, serde_json::Value::Null), "another setting is no answer");
        assert_eq!(apply(r#"{"speechLanguages":["hi","en"]}"#), (true, serde_json::json!(["en", "hi"])));
        assert_eq!(apply(r#"{"speechLanguages":["en","xx"]}"#), (false, serde_json::json!(["en", "hi"])));
        assert_eq!(apply(r#"{"speechLanguages":[]}"#), (false, serde_json::json!(["en", "hi"])));
    }

    /// v0.14.5: configs written before `aiDataDir` existed must deserialize with
    /// `None` — the app_data_dir default, not an error or an empty string.
    #[test]
    fn v0_14_5_ai_data_dir_defaults_none_on_old_config() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":false,"serverPort":7423,"backupRetention":3}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert!(cfg.ai_data_dir.is_none());
    }

    /// v0.16: configs written before `shortcuts` existed deserialize to an empty
    /// override map (⇒ every shortcut at its shipped default), not an error.
    #[test]
    fn v0_16_shortcuts_defaults_empty_on_old_config() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":false,"serverPort":7423,"backupRetention":3}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert!(cfg.shortcuts.is_empty());
    }

    /// v0.16: the patch carries the whole map, and an explicitly empty one is
    /// meaningful ("reset all to defaults") — distinct from an absent field.
    #[test]
    fn v0_16_shortcuts_patch_distinguishes_empty_from_absent() {
        let set: SettingsPatch =
            serde_json::from_str(r#"{"shortcuts":{"nav.settings":"Ctrl+9"}}"#).unwrap();
        assert_eq!(set.shortcuts.unwrap().get("nav.settings").unwrap(), "Ctrl+9");

        let reset: SettingsPatch = serde_json::from_str(r#"{"shortcuts":{}}"#).unwrap();
        assert_eq!(reset.shortcuts.unwrap().len(), 0);

        let absent: SettingsPatch = serde_json::from_str("{}").unwrap();
        assert!(absent.shortcuts.is_none());
    }

    /// v0.16: overrides survive a write/read round-trip through the config file.
    #[test]
    fn v0_16_shortcuts_roundtrip_through_config_file() {
        let tmp = std::env::temp_dir().join(format!("tsr_shortcuts_{}", Uuid::now_v7()));
        fs::create_dir_all(&tmp).unwrap();
        let path = tmp.join("config.json");

        let mut cfg: VaultConfig =
            serde_json::from_str(r#"{"vaultPath":"C:/vault","serverEnabled":false}"#).unwrap();
        cfg.shortcuts.insert("nav.notes".into(), "Ctrl+Shift+2".into());
        write_config_to(&path, &cfg).unwrap();

        let back: VaultConfig = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(back.shortcuts.get("nav.notes").unwrap(), "Ctrl+Shift+2");
        let _ = fs::remove_dir_all(&tmp);
    }

    /// v0.19.7 (ADR-0026): a config written before this phase must upgrade in place
    /// to today's behaviour — ✕ quits, nothing starts hidden, the one-time notice
    /// has not been shown. Same additive pattern as `fetchLinkPreviews` and
    /// `suggestTagsForFiled`.
    #[test]
    fn v0_30_7_old_config_opens_canvases_readable_at_75_percent() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":false,"serverPort":7423,"backupRetention":3}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert_eq!(cfg.canvas_open_mode, "readable");
        assert_eq!(cfg.canvas_readable_zoom, 0.75);
        // A fresh Vault agrees with an upgraded one.
        let fresh = fresh_config(Path::new("C:/vault"), None);
        assert_eq!(fresh.canvas_open_mode, cfg.canvas_open_mode);
        assert_eq!(fresh.canvas_readable_zoom, cfg.canvas_readable_zoom);
        assert!(CANVAS_OPEN_MODES.contains(&cfg.canvas_open_mode.as_str()));
    }

    #[test]
    fn v0_42_1_old_config_keeps_the_inbox_as_its_main_view() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":false}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert_eq!(cfg.main_view, "inbox");
        assert_eq!(fresh_config(Path::new("C:/vault"), None).main_view, "inbox");
    }

    #[test]
    fn v0_43_1_first_runs_view_lands_in_the_first_config() {
        let fresh = || fresh_config(Path::new("C:/vault"), None);
        assert_eq!(with_main_view(fresh(), Some("graph".into())).main_view, "graph");
        assert_eq!(with_main_view(fresh(), None).main_view, "inbox");
        let mut adopted = fresh();
        adopted.main_view = "graph".into();
        assert_eq!(with_main_view(adopted.clone(), None).main_view, "graph");
        assert_eq!(with_main_view(adopted, Some("inbox".into())).main_view, "inbox");
        assert!(check_main_view("timeline").is_err());
        // The command needs an app to run, so its order is read: refused before anything is made,
        // and in the config before that is written.
        let src = include_str!("vault.rs").replace("\r\n", "\n");
        let body = &src[src.find("pub fn choose_vault(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let at = |line: &str| body.find(line).unwrap_or_else(|| panic!("{line}"));
        assert!(at("check_main_view(v)?;") < at("fs::create_dir_all(&dir)"));
        assert!(at("with_main_view(cfg, main_view)") < at("write_config(&app, &cfg)"));
    }

    #[test]
    fn v0_42_1_main_view_takes_the_two_views_and_nothing_else() {
        let mut cfg = fresh_config(Path::new("C:/vault"), None);
        let patch = |v: &str| -> SettingsPatch {
            serde_json::from_value(serde_json::json!({ "mainView": v })).unwrap()
        };
        assert!(apply_settings_patch(&mut cfg, patch("graph")).is_ok());
        assert_eq!(cfg.main_view, "graph");
        let json = serde_json::to_value(&cfg).unwrap();
        assert_eq!(json["mainView"], "graph"); // the name the frontend reads
        assert!(apply_settings_patch(&mut cfg, patch("timeline")).is_err());
        assert_eq!(cfg.main_view, "graph");
    }

    #[test]
    fn v0_30_7_readable_zoom_is_clamped_to_what_a_canvas_can_show() {
        assert_eq!(normalize_canvas_readable_zoom(0.6), 0.6);
        assert_eq!(normalize_canvas_readable_zoom(3.0), 1.0);
        assert_eq!(normalize_canvas_readable_zoom(0.01), 0.2);
        assert_eq!(normalize_canvas_readable_zoom(f64::NAN), 0.75);
    }

    #[test]
    fn v0_19_7_tray_fields_default_off_on_old_config() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":false,"serverPort":7423,"backupRetention":3}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert!(!cfg.close_to_tray, "an old config must keep ✕ quitting");
        assert!(!cfg.start_minimized);
        assert!(!cfg.close_to_tray_notice_shown);
        // D2b: a Vault that predates this phase has never been asked, so it is
        // eligible for the prompt the next time Phone sync is enabled. Defaulting
        // this to *true* would silently swallow the only ask an existing install
        // ever gets.
        assert!(!cfg.close_to_tray_prompt_shown);
    }

    /// v0.19.7 D2b: the "asked" flag and the "explained" flag are separate, and
    /// setting one must not set the other. They fire in opposite orders — the prompt
    /// asks *before* the behaviour is on, the notification explains *after* it has
    /// already happened — so collapsing them into one bool would mean either the
    /// prompt suppresses the notification for someone who said yes, or the
    /// notification suppresses the prompt for someone who was never asked.
    #[test]
    fn v0_19_7_prompt_and_notice_flags_are_independent() {
        let asked: SettingsPatch =
            serde_json::from_str(r#"{"closeToTrayPromptShown":true}"#).unwrap();
        assert_eq!(asked.close_to_tray_prompt_shown, Some(true));
        assert!(asked.close_to_tray_notice_shown.is_none());

        let explained: SettingsPatch =
            serde_json::from_str(r#"{"closeToTrayNoticeShown":true}"#).unwrap();
        assert_eq!(explained.close_to_tray_notice_shown, Some(true));
        assert!(explained.close_to_tray_prompt_shown.is_none());
    }

    /// v0.19.7 D2b: declining the prompt still records that it was asked. Otherwise
    /// "Not now" means "ask me again every time I toggle Phone sync", which is the
    /// behaviour a one-time prompt exists to avoid.
    #[test]
    fn v0_19_7_declining_the_prompt_still_marks_it_asked() {
        let mut cfg: VaultConfig =
            serde_json::from_str(r#"{"vaultPath":"C:/vault","serverEnabled":false}"#).unwrap();
        let patch: SettingsPatch =
            serde_json::from_str(r#"{"closeToTrayPromptShown":true}"#).unwrap();

        // The shape `update_settings` applies, without needing an AppHandle.
        if let Some(v) = patch.close_to_tray_prompt_shown {
            cfg.close_to_tray_prompt_shown = v;
        }
        if let Some(v) = patch.close_to_tray {
            cfg.close_to_tray = v;
        }

        assert!(cfg.close_to_tray_prompt_shown, "declining is still an answer");
        assert!(!cfg.close_to_tray, "declining must not turn the behaviour on");
    }

    /// v0.19.7: both switches round-trip through `SettingsPatch`, and an absent
    /// field stays `None` so a patch for one never silently resets the other.
    #[test]
    fn v0_19_7_tray_fields_roundtrip_through_settings_patch() {
        let patch: SettingsPatch =
            serde_json::from_str(r#"{"closeToTray":true,"startMinimized":true}"#).unwrap();
        assert_eq!(patch.close_to_tray, Some(true));
        assert_eq!(patch.start_minimized, Some(true));
        assert!(patch.close_to_tray_notice_shown.is_none());

        let empty: SettingsPatch = serde_json::from_str("{}").unwrap();
        assert!(empty.close_to_tray.is_none());
        assert!(empty.start_minimized.is_none());
    }

    /// v0.19.7 D4: the one-time notice flag survives a write/read round-trip. It is
    /// written by the ✕ handler rather than by a control, so nothing in the UI would
    /// reveal it silently failing to persist — the notification would just fire on
    /// every close, which is exactly the behaviour D4 exists to prevent.
    #[test]
    fn v0_19_7_close_to_tray_notice_flag_persists() {
        let tmp = std::env::temp_dir().join(format!("tsr_tray_cfg_{}", Uuid::now_v7()));
        fs::create_dir_all(&tmp).unwrap();
        let path = tmp.join("config.json");

        let mut cfg: VaultConfig =
            serde_json::from_str(r#"{"vaultPath":"C:/vault","serverEnabled":false}"#).unwrap();
        cfg.close_to_tray = true;
        cfg.close_to_tray_notice_shown = true;
        write_config_to(&path, &cfg).unwrap();

        let back: VaultConfig = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert!(back.close_to_tray);
        assert!(back.close_to_tray_notice_shown);
        let _ = fs::remove_dir_all(&tmp);
    }

    /// v0.19.7 D7 (ADR-0026): launch-at-startup is deliberately NOT a config field —
    /// the OS owns it. This test is the guard against a future session "completing"
    /// the set by adding one, which would then confidently display the wrong state
    /// after any change made from Task Manager or System Settings.
    #[test]
    fn v0_19_7_launch_at_startup_is_not_a_config_field() {
        let cfg: VaultConfig =
            serde_json::from_str(r#"{"vaultPath":"C:/vault","serverEnabled":false}"#).unwrap();
        let json = serde_json::to_value(&cfg).unwrap();
        assert!(
            json.get("launchAtStartup").is_none(),
            "autostart state belongs to the OS (ADR-0026), not to config.json"
        );
    }

    /// v0.21 D12 (ADR-0032): the shared `api_token` is gone, and a config written
    /// while it existed must not resurrect it. The read half matters as much as the
    /// write half — a config on disk still carries the key until the next save, and
    /// anything that started reading it again would quietly restore a credential the
    /// device list cannot see, count, name or revoke.
    #[test]
    fn v0_21_api_token_is_not_a_config_field() {
        let legacy = r#"{"vaultPath":"C:/vault","serverEnabled":true,
            "apiToken":"deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"}"#;
        let cfg: VaultConfig = serde_json::from_str(legacy).unwrap();
        let json = serde_json::to_value(&cfg).unwrap();
        assert!(
            json.get("apiToken").is_none(),
            "a credential is a `devices` row now, not a config field (ADR-0032)"
        );
        assert!(
            !serde_json::to_string(&cfg).unwrap().contains("deadbeef"),
            "and the legacy value must not survive a read/write round trip"
        );
    }

    /// v0.21 D11: the device cap has to survive an upgrade from a config written
    /// before it existed, and land somewhere a working setup keeps working.
    ///
    /// v0.24.11 splits the LAN fallback out of this test, because the two fields no
    /// longer want the same answer — see the test below.
    #[test]
    fn v0_21_device_cap_defaults_on_old_config() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":true,"serverPort":7414}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert_eq!(cfg.max_devices, 2);
    }

    /// v0.24.11: the cleartext LAN fallback is opt-in, and **an existing choice
    /// outranks the default**. Both halves are the test: flipping the default would
    /// be a breaking change if a written `false`/`true` did not survive the read, and
    /// it is precisely because it does survive that flipping it costs no upgrade.
    #[test]
    fn v0_24_11_lan_fallback_is_off_by_default_but_a_written_value_wins() {
        let unset = r#"{"vaultPath":"C:/vault","serverEnabled":true,"serverPort":7414}"#;
        let cfg: VaultConfig = serde_json::from_str(unset).unwrap();
        assert!(
            !cfg.allow_lan_fallback,
            "a Vault that never chose must not serve a cleartext port to the Wi-Fi"
        );

        // The upgrade path: every config `write_config` has ever produced spells the
        // field out, so nobody's working setup is narrowed by the line above.
        let written_on = r#"{"vaultPath":"C:/vault","allowLanFallback":true}"#;
        let cfg: VaultConfig = serde_json::from_str(written_on).unwrap();
        assert!(cfg.allow_lan_fallback, "an explicit opt-in must survive the new default");

        let written_off = r#"{"vaultPath":"C:/vault","allowLanFallback":false}"#;
        let cfg: VaultConfig = serde_json::from_str(written_off).unwrap();
        assert!(!cfg.allow_lan_fallback);
    }

    /// D11: a cap of 0 is a Vault no phone can ever reach again, and the Settings
    /// input is a free-text number. Same clamp `backup_retention` carries.
    #[test]
    fn v0_21_max_devices_clamps_to_at_least_one() {
        let patch: SettingsPatch = serde_json::from_str(r#"{"maxDevices":0}"#).unwrap();
        assert_eq!(patch.max_devices.map(|v| v.max(1)), Some(1));
    }

    /// v0.14.5: `move_ai_tree` relocates both `models/` and `bin/`, leaving
    /// nothing behind at the old root.
    #[test]
    fn v0_14_5_move_ai_tree_moves_models_and_bin() {
        let tmp = std::env::temp_dir().join(format!("tsr_move_ai_tree_{}", Uuid::now_v7()));
        let old_root = tmp.join("old");
        let new_root = tmp.join("new");
        fs::create_dir_all(old_root.join("models").join("text")).unwrap();
        fs::create_dir_all(old_root.join("bin")).unwrap();
        fs::write(old_root.join("models").join("text").join("model.gguf"), b"fake").unwrap();
        fs::write(old_root.join("bin").join("llama-server.exe"), b"fake").unwrap();

        move_ai_tree(&old_root, &new_root).unwrap();

        assert!(new_root.join("models").join("text").join("model.gguf").exists());
        assert!(new_root.join("bin").join("llama-server.exe").exists());
        assert!(!old_root.join("models").exists());
        assert!(!old_root.join("bin").exists());

        fs::remove_dir_all(&tmp).ok();
    }

    /// v0.14.5: a fresh install may have no `bin/` yet (llama-server not
    /// downloaded) or no `models/` at all — `move_ai_tree` must no-op, not error.
    #[test]
    fn v0_14_5_move_ai_tree_ok_when_source_missing() {
        let tmp = std::env::temp_dir().join(format!("tsr_move_ai_tree_missing_{}", Uuid::now_v7()));
        let old_root = tmp.join("old"); // never created
        let new_root = tmp.join("new");

        let result = move_ai_tree(&old_root, &new_root);

        assert!(result.is_ok());
        fs::remove_dir_all(&tmp).ok();
    }

    // --- v0.30.2 (ADR-0046): the Vault's location outlives the app-data directory ---

    fn v0_30_2_tmp(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tsr_{tag}_{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// A folder `read_vault_mirror` accepts as a Vault: it only asks whether
    /// `tesseract.db` is a file, so the bytes do not matter.
    fn v0_30_2_vault_in(root: &Path) -> PathBuf {
        let vault = root.join("My Vault");
        fs::create_dir_all(&vault).unwrap();
        fs::write(vault.join("tesseract.db"), b"").unwrap();
        vault
    }

    #[test]
    fn v0_30_2_the_pointer_is_not_inside_the_directory_the_uninstaller_deletes() {
        let appdata = Path::new(r"C:\Users\u\AppData\Roaming");
        let wiped = appdata.join("com.v3sper.tesseract");
        let pointer = appdata.join(pointer_dir_name("com.v3sper.tesseract")).join("location.json");
        assert!(!pointer.starts_with(&wiped), "{pointer:?} would be deleted with {wiped:?}");
    }

    /// The whole fix: config.json gone, pointer + mirror left, and the rebuilt config
    /// is the same Vault — same id, same settings — not a fresh one.
    #[test]
    fn v0_30_2_a_deleted_config_is_rebuilt_from_the_pointer_and_the_mirror() {
        let root = v0_30_2_tmp("recover");
        let vault = v0_30_2_vault_in(&root);
        let ai = root.join("ai");
        fs::create_dir_all(&ai).unwrap();

        let mut before = fresh_config(&vault, Some(ai.to_string_lossy().to_string()));
        before.server_enabled = true;
        before.close_to_tray = true;
        write_config_to(&vault.join(VAULT_CONFIG_MIRROR), &before).unwrap();
        let pointer = root.join("pointer").join("location.json");
        write_pointer(&pointer, &vault).unwrap();

        let after = recover_config_from(&pointer).expect("recovered");
        assert_eq!(after.vault_id, before.vault_id);
        assert_eq!(after.vault_path, vault.to_string_lossy());
        assert!(after.server_enabled && after.close_to_tray);
        assert_eq!(after.ai_data_dir, before.ai_data_dir);
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn v0_30_2_a_pointer_at_a_folder_with_no_database_is_first_run() {
        let root = v0_30_2_tmp("nodb");
        let empty = root.join("gone");
        fs::create_dir_all(&empty).unwrap();
        let pointer = root.join("location.json");
        write_pointer(&pointer, &empty).unwrap();
        assert!(recover_config_from(&pointer).is_none());
        assert!(recover_config_from(&root.join("never-written.json")).is_none());
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn v0_43_first_run_sees_what_a_vault_already_has_and_creates_nothing() {
        let root = v0_30_2_tmp("inspect");
        let empty = root.join("not there yet");
        assert_eq!(existing_vault(&empty), Ok(None));
        assert!(!empty.exists(), "looking must not create the folder");

        let vault = v0_30_2_vault_in(&root);
        let bare = existing_vault(&vault).unwrap().expect("a Vault without a mirror");
        assert_eq!((bare.ai_dir, bare.speech_languages, bare.keep_running), (None, None, false));

        let ai = root.join("ai");
        fs::create_dir_all(&ai).unwrap();
        let mut cfg = fresh_config(&vault, Some(ai.to_string_lossy().to_string()));
        cfg.speech_languages = Some(vec!["hi".into()]);
        cfg.memo_cleanup = crate::ai::cleanup::CleanupLevel::Accurate;
        cfg.close_to_tray = true;
        write_config_to(&vault.join(VAULT_CONFIG_MIRROR), &cfg).unwrap();
        assert_eq!(
            existing_vault(&vault),
            Ok(Some(ExistingVault {
                ai_dir: cfg.ai_data_dir,
                speech_languages: cfg.speech_languages,
                memo_cleanup: cfg.memo_cleanup,
                keep_running: true,
            }))
        );
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    #[cfg(windows)]
    fn v0_43_a_path_is_inside_another_however_windows_writes_it() {
        let inside = |path: &str, root: &str| path_inside(path, root).map(|p| p.to_string_lossy().replace('/', r"\"));
        assert_eq!(inside(r"D:\vault\ai", r"D:\Vault"), Some("ai".into()));
        assert_eq!(inside("d:/Vault/AI/models/", r"D:\Vault\"), Some(r"AI\models".into()));
        assert_eq!(inside(r"\\?\D:\Vault\ai", r"D:\Vault"), Some("ai".into()));
        assert_eq!(inside(r"\\nas\share\Vault\ai", r"\\?\UNC\NAS\Share\vault"), Some("ai".into()));
        assert_eq!(inside(r"D:\Vault2\ai", r"D:\Vault"), None, "a sibling with the same start");
        assert_eq!(inside(r"E:\Vault\ai", r"D:\Vault"), None);
        assert_eq!(inside(r"D:\", r"D:\Vault"), None);
    }

    /// The AI folder is inside the Vault by default now, so moving the Vault moves the models.
    #[test]
    fn v0_43_models_inside_a_vault_are_found_after_it_moves() {
        let root = v0_30_2_tmp("moved_ai");
        let vault = v0_30_2_vault_in(&root);
        fs::create_dir_all(vault.join("ai")).unwrap();
        let old = root.join("old place");
        let cfg = fresh_config(&old, Some(old.join("ai").to_string_lossy().to_string()));
        write_config_to(&vault.join(VAULT_CONFIG_MIRROR), &cfg).unwrap();
        let ai = read_vault_mirror(&vault).expect("mirror").ai_data_dir;
        assert_eq!(ai.map(PathBuf::from), Some(vault.join("ai")));
        fs::remove_dir_all(&root).ok();
    }

    /// v0.37.2 (D4967): every launch refreshes the mirror, and an unchanged one keeps its modified
    /// time; a changed setting still writes it.
    #[test]
    fn v0_37_2_an_unchanged_mirror_is_not_rewritten() {
        let dir = std::env::temp_dir().join(format!("tesseract-mirror-{}", uuid::Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(VAULT_CONFIG_MIRROR);
        let mut cfg = fresh_config(&dir, None);
        write_config_to(&path, &cfg).unwrap();
        let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
        fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
        let modified = || fs::metadata(&path).unwrap().modified().unwrap();
        write_config_to(&path, &cfg).unwrap();
        assert_eq!(modified(), old, "the same settings must not touch the file");
        cfg.vault_id = Some("another".into());
        write_config_to(&path, &cfg).unwrap();
        assert_ne!(modified(), old);
        assert_eq!(fs::read_to_string(&path).unwrap(), serde_json::to_string_pretty(&cfg).unwrap());
        fs::remove_dir_all(&dir).unwrap();
    }

    /// The folder moved after the mirror was written, and the AI folder it named no
    /// longer exists: where the Vault is now wins, and the models fall back to the
    /// AppData default instead of pointing every slot at nothing.
    #[test]
    fn v0_30_2_the_mirror_is_corrected_to_where_the_vault_is_now() {
        let root = v0_30_2_tmp("moved");
        let vault = v0_30_2_vault_in(&root);
        let mut stale = fresh_config(Path::new(r"E:\old place"), Some(r"E:\old place\ai".into()));
        stale.theme = "dark".into();
        write_config_to(&vault.join(VAULT_CONFIG_MIRROR), &stale).unwrap();

        let cfg = read_vault_mirror(&vault).expect("mirror");
        assert_eq!(cfg.vault_path, vault.to_string_lossy());
        assert_eq!(cfg.ai_data_dir, None);
        assert_eq!(cfg.theme, "dark");
        fs::remove_dir_all(&root).ok();
    }

    /// FirstRun pointed at an existing Vault adopts it; an explicit AI folder still
    /// wins, "Default" does not erase the mirror's, and a new folder gets a new id.
    #[test]
    fn v0_30_2_first_run_on_an_existing_vault_keeps_its_identity() {
        let root = v0_30_2_tmp("adopt");
        let vault = v0_30_2_vault_in(&root);
        let ai = root.join("ai");
        fs::create_dir_all(&ai).unwrap();
        let original = fresh_config(&vault, Some(ai.to_string_lossy().to_string()));
        write_config_to(&vault.join(VAULT_CONFIG_MIRROR), &original).unwrap();

        let kept = adopt_or_create(&vault, None);
        assert_eq!(kept.vault_id, original.vault_id);
        assert_eq!(kept.ai_data_dir, original.ai_data_dir);

        let custom = adopt_or_create(&vault, Some(r"F:\models".into()));
        assert_eq!(custom.vault_id, original.vault_id);
        assert_eq!(custom.ai_data_dir.as_deref(), Some(r"F:\models"));

        let other = root.join("brand new");
        fs::create_dir_all(&other).unwrap();
        let fresh = adopt_or_create(&other, None);
        assert_ne!(fresh.vault_id, original.vault_id);
        assert!(fresh.vault_id.is_some());
        fs::remove_dir_all(&root).ok();
    }

    // --- v0.31.11 (ADR-0050): who transcribes a phone memo is a setting ---

    /// A config written before the field existed, and a fresh Vault, are both
    /// `phone` since v0.37.2 (ADR-0061; they were `both`, which is retired).
    #[test]
    fn v0_37_2_transcription_mode_defaults_to_phone() {
        let old = r#"{"vaultPath":"C:/vault","serverEnabled":false,"serverPort":7423,"backupRetention":3}"#;
        let cfg: VaultConfig = serde_json::from_str(old).unwrap();
        assert_eq!(cfg.transcription_mode, TranscriptionMode::Phone);
        assert_eq!(fresh_config(Path::new("C:/vault"), None).transcription_mode, TranscriptionMode::Phone);
    }

    /// v0.37.2 (ADR-0061): a config on the retired `both` reads as `phone`, stamp kept, and is
    /// never written back as `both`.
    #[test]
    fn v0_37_2_a_stored_both_reads_as_phone_and_is_written_as_phone() {
        let text = r#"{"vaultPath":"C:/vault","transcriptionMode":"both","transcriptionModeChangedAt":1234}"#;
        let cfg: VaultConfig = serde_json::from_str(text).unwrap();
        assert_eq!(cfg.transcription_mode, TranscriptionMode::Phone);
        assert_eq!(cfg.transcription_mode_changed_at, 1234);
        assert_eq!(serde_json::to_value(&cfg).unwrap()["transcriptionMode"], "phone");
        // The derived reader (used by nothing today) agrees with the lenient one.
        assert_eq!(serde_json::from_str::<TranscriptionMode>(r#""both""#).unwrap(), TranscriptionMode::Phone);
    }

    /// An unknown value must not fail the file: `read_config` would return `None`
    /// and the app would open FirstRun on a Vault that is fine. It reads as the default
    /// (`phone` since v0.37.2), whatever JSON type it is, and the rest of the config still
    /// loads.
    #[test]
    fn v0_31_11_an_unknown_transcription_mode_reads_as_the_default() {
        for bad in [r#""laptop""#, r#""Desktop""#, r#""""#, "7", "null", "true", r#"{"mode":"phone"}"#] {
            let text = format!(r#"{{"vaultPath":"C:/vault","theme":"dark","transcriptionMode":{bad}}}"#);
            let cfg: VaultConfig = serde_json::from_str(&text)
                .unwrap_or_else(|e| panic!("transcriptionMode {bad} failed the whole config: {e}"));
            assert_eq!(cfg.transcription_mode, TranscriptionMode::Phone, "{bad}");
            assert_eq!(cfg.theme, "dark", "the other fields still load");
        }
    }

    /// v0.37 (ADR-0058, 2026-12-08): the incomplete-transcript threshold — five values,
    /// 24 h by default, an unknown value reads as the default without failing the file, the
    /// body parser refuses anything else, the newer change wins and the patch stamps it.
    #[test]
    fn v0_37_partial_accept_after_reads_writes_and_orders_like_the_mode() {
        let fresh = fresh_config(Path::new("C:/vault"), None);
        assert_eq!(fresh.partial_accept_after, "24h");
        for bad in [r#""2h""#, "7", "null", r#""""#] {
            let text = format!(r#"{{"vaultPath":"C:/vault","theme":"dark","partialAcceptAfter":{bad}}}"#);
            let cfg: VaultConfig = serde_json::from_str(&text).unwrap();
            assert_eq!(cfg.partial_accept_after, "24h", "{bad}");
        }
        let cfg: VaultConfig = serde_json::from_str(r#"{"vaultPath":"C:/vault","partialAcceptAfter":"3d"}"#).unwrap();
        assert_eq!(cfg.partial_accept_after, "3d");
        assert_eq!(partial_accept_after_ms("1h"), Some(3_600_000));
        assert_eq!(partial_accept_after_ms("never"), None);

        assert_eq!(partial_accept_after_from_body(br#"{"value":"6h","changedAt":5}"#).unwrap(), ("6h".to_string(), Some(5)));
        assert_eq!(partial_accept_after_from_body(br#"{"value":"never"}"#).unwrap(), ("never".to_string(), None));
        for bad in [&br#"{"value":"2h"}"#[..], br#"{"value":1}"#, b"{}", b"not json"] {
            assert!(partial_accept_after_from_body(bad).is_err());
        }

        assert!(setting_change_wins(("24h", 10), ("1h", 10)), "a tie goes to the incoming change");
        assert!(!setting_change_wins(("24h", 10), ("1h", 9)), "an older change loses");
        assert!(!setting_change_wins(("24h", 10), ("24h", 99)), "the stored value is no write");

        let mut cfg = fresh_config(Path::new("C:/vault"), None);
        let patch: SettingsPatch = serde_json::from_str(r#"{"partialAcceptAfter":"6h"}"#).unwrap();
        apply_settings_patch(&mut cfg, patch).unwrap();
        assert_eq!(cfg.partial_accept_after, "6h");
        assert!(cfg.partial_accept_after_changed_at > 0, "stamped, so the phone adopts it");
        let patch: SettingsPatch = serde_json::from_str(r#"{"partialAcceptAfter":"2h"}"#).unwrap();
        assert!(apply_settings_patch(&mut cfg, patch).is_err());
        let json = serde_json::to_value(&cfg).unwrap();
        assert_eq!(json["partialAcceptAfter"], "6h");
    }

    /// v0.37.1 fix round 1 (S5): a newer choice of the value already stored advances its time,
    /// so an older choice of the other value (another phone, delayed) still loses; only a
    /// change of value re-derives.
    #[test]
    fn v0_37_1_a_newer_choice_of_the_same_script_advances_its_clock() {
        assert_eq!(hindi_script_update(("latin", 100), ("latin", 300)), ScriptUpdate::Stamp);
        assert_eq!(hindi_script_update(("latin", 300), ("devanagari", 200)), ScriptUpdate::Keep, "the delayed older choice loses");
        assert_eq!(hindi_script_update(("latin", 100), ("devanagari", 200)), ScriptUpdate::Change);
        assert_eq!(hindi_script_update(("latin", 100), ("devanagari", 100)), ScriptUpdate::Change, "a tie goes to the phone");
        assert_eq!(hindi_script_update(("latin", 100), ("latin", 100)), ScriptUpdate::Keep);
        assert_eq!(hindi_script_update(("latin", 100), ("latin", 50)), ScriptUpdate::Keep);
    }

    /// v0.37.1 fix round 1 (S4): the mirror takes the committed setting, not the caller's
    /// snapshot. A phone write committed Devanagari, then a Settings change committed Latin and
    /// applied it; the phone write's late apply must leave Latin, as `config.json` says.
    #[test]
    fn v0_37_1_a_late_apply_uses_the_committed_script_not_its_snapshot() {
        use crate::ai::romanize::{current_script, HindiScript};
        let v = crate::test_support::TestVault::new();
        apply_committed_script(&v.conn, || Some("latin".to_string())).unwrap();
        // The late, stale apply: its own value was "devanagari"; what is committed is "latin".
        apply_committed_script(&v.conn, || Some("latin".to_string())).unwrap();
        assert_eq!(current_script(&v.conn), HindiScript::Latin);
        apply_committed_script(&v.conn, || Some("devanagari".to_string())).unwrap();
        assert_eq!(current_script(&v.conn), HindiScript::Devanagari);
        // Fix round 2 (NEW-2): a config that can't be read changes nothing — not Latin.
        assert_eq!(apply_committed_script(&v.conn, || None).unwrap(), 0);
        assert_eq!(current_script(&v.conn), HindiScript::Devanagari, "an unreadable config applies nothing");
        // And `apply_hindi_script_to_db` reads it under the database lock, not from a parameter.
        let src = include_str!("vault.rs").replace("\r\n", "\n");
        let body = &src[src.find("pub fn apply_hindi_script_to_db(app: &AppHandle)").expect("no script parameter")..];
        let body = &body[..body.find("\n}\n").unwrap()];
        assert!(body.find("state.db.lock()").unwrap() < body.find("read_config(app)").unwrap());
    }

    /// v0.37.1 fix round 1 (S3): choosing an existing Vault on first run derives it in that
    /// Vault's own script: its config is adopted before the open, and the open applies it.
    #[test]
    fn v0_37_1_an_adopted_vault_is_opened_in_its_own_hindi_script() {
        let root = v0_30_2_tmp("hindi-adopt");
        let vault = v0_30_2_vault_in(&root);
        let mut mirror = fresh_config(&vault, None);
        mirror.hindi_script = "devanagari".to_string();
        write_config_to(&vault.join(VAULT_CONFIG_MIRROR), &mirror).unwrap();
        assert_eq!(adopt_or_create(&vault, None).hindi_script, "devanagari");
        let src = include_str!("vault.rs").replace("\r\n", "\n");
        let body = &src[src.find("pub fn choose_vault(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let adopt = body.find("let cfg = adopt_or_create(&dir, ai_dir);").expect("adopted");
        let open = body.find("open_vault(&app, &state, &dir, &cfg.hindi_script)?;").expect("opened with its script");
        assert!(adopt < open, "the config is adopted before the open");
        fs::remove_dir_all(&root).ok();
    }

    /// v0.37.1 (ADR-0060, 2026-12-10): the Hindi script reads leniently (Latin unless it says
    /// Devanagari), the phone's body is checked strictly, a Settings change is stamped and asks
    /// for the memos to be re-derived, and the newer change wins like the mode's.
    #[test]
    fn v0_37_1_hindi_script_reads_writes_and_orders_like_the_mode() {
        let fresh: VaultConfig = serde_json::from_str(r#"{"vaultPath":"C:/vault"}"#).unwrap();
        assert_eq!((fresh.hindi_script.as_str(), fresh.hindi_script_changed_at), ("latin", 0));
        for bad in [r#""Devanagari""#, "3", "null", r#""roman""#] {
            let text = format!(r#"{{"vaultPath":"C:/vault","hindiScript":{bad}}}"#);
            let cfg: VaultConfig = serde_json::from_str(&text).unwrap();
            assert_eq!(cfg.hindi_script, "latin", "{bad}");
        }
        let cfg: VaultConfig = serde_json::from_str(r#"{"vaultPath":"C:/vault","hindiScript":"devanagari"}"#).unwrap();
        assert_eq!(cfg.hindi_script, "devanagari");

        assert_eq!(hindi_script_from_body(br#"{"value":"devanagari","changedAt":5}"#).unwrap(), ("devanagari".to_string(), Some(5)));
        assert_eq!(hindi_script_from_body(br#"{"value":"latin"}"#).unwrap(), ("latin".to_string(), None));
        for bad in [&br#"{"value":"Latin"}"#[..], br#"{}"#, b"not json"] {
            assert!(hindi_script_from_body(bad).is_err());
        }
        assert!(setting_change_wins(("latin", 10), ("devanagari", 10)), "a tie goes to the phone");
        assert!(!setting_change_wins(("latin", 10), ("devanagari", 9)), "an older change loses");

        let mut cfg = fresh;
        let patch: SettingsPatch = serde_json::from_str(r#"{"hindiScript":"devanagari"}"#).unwrap();
        let effects = apply_settings_patch(&mut cfg, patch).unwrap();
        assert!(effects.script_changed, "the memos are re-derived after the write");
        assert_eq!(cfg.hindi_script, "devanagari");
        assert!(cfg.hindi_script_changed_at > 0, "stamped, so the phone adopts it");
        let same: SettingsPatch = serde_json::from_str(r#"{"hindiScript":"devanagari"}"#).unwrap();
        assert!(!apply_settings_patch(&mut cfg, same).unwrap().script_changed);
        let bad: SettingsPatch = serde_json::from_str(r#"{"hindiScript":"roman"}"#).unwrap();
        assert!(apply_settings_patch(&mut cfg, bad).is_err());
        assert_eq!(serde_json::to_value(&cfg).unwrap()["hindiScript"], "devanagari");
    }

    /// The values survive a write and a read, spelled as the contract spells them
    /// (`/health` and the phone read the same strings). v0.37.2: two of them.
    #[test]
    fn v0_31_11_transcription_mode_round_trips_as_the_contract_strings() {
        for (mode, spelled) in [
            (TranscriptionMode::Phone, "phone"),
            (TranscriptionMode::Desktop, "desktop"),
        ] {
            let mut cfg = fresh_config(Path::new("C:/vault"), None);
            cfg.transcription_mode = mode;
            let json = serde_json::to_value(&cfg).unwrap();
            assert_eq!(json["transcriptionMode"], spelled);
            let back: VaultConfig = serde_json::from_value(json).unwrap();
            assert_eq!(back.transcription_mode, mode);
            assert_eq!(TranscriptionMode::parse(spelled), Some(mode), "what is written can be read back");
        }
    }

    /// `PUT /settings/transcription-mode`'s validation. The handler maps every
    /// `Err` here to a 400 and writes nothing.
    #[test]
    fn v0_31_11_the_route_accepts_only_the_known_modes() {
        assert_eq!(
            transcription_mode_from_body(br#"{"mode":"desktop"}"#),
            Ok((TranscriptionMode::Desktop, None)),
            "v0.31.22: a phone older than this phase sends no changedAt"
        );
        assert_eq!(
            transcription_mode_from_body(br#"{"mode":"phone","changedAt":1700}"#),
            Ok((TranscriptionMode::Phone, Some(1700)))
        );
        assert_eq!(
            transcription_mode_from_body(br#"{ "mode": "desktop", "extra": 1 }"#),
            Ok((TranscriptionMode::Desktop, None)),
            "an extra key from a newer phone is ignored"
        );
        assert_eq!(
            transcription_mode_from_body(br#"{"mode":"phone","changedAt":-5}"#),
            Ok((TranscriptionMode::Phone, None)),
            "a changedAt that is not a positive integer is read as absent, not as 0"
        );

        for bad in [
            &br#"{"mode":"laptop"}"#[..],
            br#"{"mode":"Desktop"}"#,
            br#"{"mode":"Both"}"#,
            br#"{"mode":" phone"}"#,
            br#"{"mode":""}"#,
            br#"{"mode":null}"#,
            br#"{"mode":1}"#,
            br#"{"mode":["phone"]}"#,
            br#"{"Mode":"phone"}"#,
            br#"{}"#,
            br#""phone""#,
            b"phone",
            b"",
        ] {
            assert!(
                transcription_mode_from_body(bad).is_err(),
                "{:?} must be refused",
                String::from_utf8_lossy(bad)
            );
        }
    }

    /// The Settings patch writes a known mode and refuses an unknown one, leaving
    /// the stored value alone (it must not fall back to `both` on a write).
    #[test]
    fn v0_31_11_the_settings_patch_refuses_an_unknown_mode() {
        let patch: SettingsPatch = serde_json::from_str(r#"{"transcriptionMode":"desktop"}"#).unwrap();
        let mut cfg = fresh_config(Path::new("C:/vault"), None);
        apply_transcription_mode(&mut cfg, patch.transcription_mode.as_deref().unwrap()).unwrap();
        assert_eq!(cfg.transcription_mode, TranscriptionMode::Desktop);

        let bad: SettingsPatch = serde_json::from_str(r#"{"transcriptionMode":"laptop"}"#).unwrap();
        let err = apply_transcription_mode(&mut cfg, bad.transcription_mode.as_deref().unwrap()).unwrap_err();
        assert!(err.contains("laptop"), "{err}");
        assert_eq!(cfg.transcription_mode, TranscriptionMode::Desktop, "a refused write changes nothing");

        let absent: SettingsPatch = serde_json::from_str("{}").unwrap();
        assert!(absent.transcription_mode.is_none(), "a patch for another field leaves the mode alone");
    }
    /// v0.31.19: the Settings screen and the phone's `PUT /settings/transcription-mode`
    /// both read the whole config, change one field and write the whole file. Unlocked,
    /// the second write serialises a copy read before the first one landed and silently
    /// reverts it. The sleep makes that overlap certain rather than likely.
    #[test]
    fn v0_31_19_two_config_writers_do_not_revert_each_other() {
        let dir = std::env::temp_dir().join(format!("tsr_cfg_race_{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        let cfg: VaultConfig =
            serde_json::from_str(r#"{"vaultPath":"C:/vault","serverEnabled":false}"#).unwrap();
        write_config_to(&path, &cfg).unwrap();

        let settings_path = path.clone();
        let settings = std::thread::spawn(move || {
            mutate_config_at(
                &settings_path,
                |cfg| {
                    cfg.server_port = 7999;
                    std::thread::sleep(std::time::Duration::from_millis(80));
                    Ok(Mutation::Write(()))
                },
                |_| {},
            )
            .unwrap();
        });
        // Long enough that the phone's read starts while the Settings write is still
        // inside its mutation.
        std::thread::sleep(std::time::Duration::from_millis(20));
        let phone_path = path.clone();
        let phone = std::thread::spawn(move || {
            mutate_config_at(
                &phone_path,
                |cfg| {
                    cfg.transcription_mode = TranscriptionMode::Phone;
                    Ok(Mutation::Write(()))
                },
                |_| {},
            )
            .unwrap();
        });
        settings.join().unwrap();
        phone.join().unwrap();

        let back = read_config_at(&path).unwrap();
        assert_eq!(back.server_port, 7999, "the phone's write reverted the Settings change");
        assert_eq!(
            back.transcription_mode,
            TranscriptionMode::Phone,
            "the Settings write reverted the phone's change"
        );
        let _ = fs::remove_dir_all(&dir);
    }

    /// v0.31.19: the write goes through a sibling temp file and one rename, so a crash
    /// mid-write can never leave a `config.json` that fails to parse — which
    /// `read_config` reports as "no vault", i.e. FirstRun and a new `vaultId`. The
    /// rename must also replace a file that is already there.
    #[test]
    fn v0_31_19_a_config_write_replaces_the_file_and_leaves_no_temp_behind() {
        let dir = std::env::temp_dir().join(format!("tsr_cfg_atomic_{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        let mut cfg: VaultConfig =
            serde_json::from_str(r#"{"vaultPath":"C:/vault","serverEnabled":false}"#).unwrap();
        write_config_to(&path, &cfg).unwrap();
        cfg.server_port = 7999;
        write_config_to(&path, &cfg).unwrap();

        assert_eq!(read_config_at(&path).unwrap().server_port, 7999);
        assert!(!dir.join("config.tmp").exists(), "the temp file was left behind");

        // A write that cannot finish must leave the stored config exactly as it was.
        // Occupying the temp path with a directory is the one way to force that failure
        // from a test; a truncate-in-place write has no temp file, so it would sail past
        // this and leave 8001 on disk — or, if it died between the truncate and the
        // bytes, nothing parseable at all.
        fs::create_dir_all(dir.join("config.tmp")).unwrap();
        cfg.server_port = 8001;
        assert!(write_config_to(&path, &cfg).is_err());
        assert_eq!(read_config_at(&path).unwrap().server_port, 7999);
        let _ = fs::remove_dir_all(&dir);
    }

    /// v0.31.19: `Keep` means the stored config already said what the caller wanted, so
    /// the file (and ADR-0046's mirror inside the Vault, which may be a drive that has to
    /// spin up) is not touched at all.
    #[test]
    fn v0_31_19_a_kept_mutation_writes_nothing() {
        let dir = std::env::temp_dir().join(format!("tsr_cfg_keep_{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        let cfg: VaultConfig =
            serde_json::from_str(r#"{"vaultPath":"C:/vault","serverEnabled":false}"#).unwrap();
        write_config_to(&path, &cfg).unwrap();
        let before = fs::read_to_string(&path).unwrap();

        let mut mirrored = false;
        mutate_config_at(&path, |_| Ok(Mutation::Keep(())), |_| mirrored = true).unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), before);
        assert!(!mirrored, "the mirror was rewritten for a mutation that changed nothing");
        let _ = fs::remove_dir_all(&dir);
    }

    /// v0.31.19: the patch's effects are read off the patch, not off the config after it
    /// — `update_settings` needs them once the lock has been released.
    #[test]
    fn v0_31_19_a_patch_reports_what_the_server_lifecycle_needs() {
        let mut cfg: VaultConfig =
            serde_json::from_str(r#"{"vaultPath":"C:/vault","serverEnabled":true}"#).unwrap();
        let patch: SettingsPatch = serde_json::from_str(r#"{"serverPort":7999}"#).unwrap();
        let effects = apply_settings_patch(&mut cfg, patch).unwrap();
        assert!(effects.was_enabled);
        assert!(effects.rebind_requested, "a port change has to rebind the listener");
        assert_eq!(cfg.server_port, 7999);

        let patch: SettingsPatch = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        let effects = apply_settings_patch(&mut cfg, patch).unwrap();
        assert!(!effects.rebind_requested, "a theme change must not restart the server");
    }

    /// v0.35 (ADR-0055): `versionHistoryDays` defaults to 30 on an upgrading config,
    /// keeps `null` as "forever", and reads anything else odd as 30 rather than failing
    /// the whole file (which would send the app to FirstRun).
    #[test]
    fn v0_35_version_history_days_reads_leniently_and_defaults_to_30() {
        let read = |extra: &str| -> Option<u32> {
            let json = format!(r#"{{"vaultPath":"C:/vault"{extra}}}"#);
            serde_json::from_str::<VaultConfig>(&json).unwrap().version_history_days
        };
        assert_eq!(read(""), Some(30), "missing is the default, not forever");
        assert_eq!(read(r#","versionHistoryDays":null"#), None, "null is forever");
        assert_eq!(read(r#","versionHistoryDays":90"#), Some(90));
        assert_eq!(read(r#","versionHistoryDays":"lots""#), Some(30));
        assert_eq!(read(r#","versionHistoryDays":-4"#), Some(30));
        assert_eq!(read(r#","versionHistoryDays":0"#), Some(30));
        let fresh = fresh_config(Path::new("C:/vault"), None);
        assert_eq!(fresh.version_history_days, Some(30));
        // Round trip: forever is written as null and read back as forever.
        let mut cfg = fresh;
        cfg.version_history_days = None;
        let back: VaultConfig = serde_json::from_str(&serde_json::to_string(&cfg).unwrap()).unwrap();
        assert_eq!(back.version_history_days, None);
    }

    #[test]
    fn v0_35_the_settings_patch_sets_version_history_to_a_choice_or_forever() {
        let mut cfg = fresh_config(Path::new("C:/vault"), None);
        let patch: SettingsPatch = serde_json::from_str(r#"{"versionHistoryDays":365}"#).unwrap();
        apply_settings_patch(&mut cfg, patch).unwrap();
        assert_eq!(cfg.version_history_days, Some(365));
        let patch: SettingsPatch = serde_json::from_str(r#"{"versionHistoryDays":null}"#).unwrap();
        apply_settings_patch(&mut cfg, patch).unwrap();
        assert_eq!(cfg.version_history_days, None, "null in the patch means forever");
        let patch: SettingsPatch = serde_json::from_str(r#"{"theme":"dark"}"#).unwrap();
        apply_settings_patch(&mut cfg, patch).unwrap();
        assert_eq!(cfg.version_history_days, None, "a patch without the field leaves it alone");
        let patch: SettingsPatch = serde_json::from_str(r#"{"versionHistoryDays":12}"#).unwrap();
        assert!(apply_settings_patch(&mut cfg, patch).is_err(), "only the offered lengths are stored");
        assert_eq!(cfg.version_history_days, None);
    }

    /// v0.31.22: a change made on the phone while the desktop was unreachable must not
    /// beat a desktop change made after it. ADR-0050 claimed it was "the latest thing the
    /// user did", which is exactly the case where that is false.
    #[test]
    fn v0_31_22_the_newest_transcription_mode_change_wins() {
        use TranscriptionMode::{Desktop, Phone};

        // The phone chose at 1000 while offline; the desktop chose at 2000. The phone's
        // PUT arrives now and must lose.
        assert!(!mode_change_wins((Desktop, 2000), (Phone, 1000)));
        // The other way round: the phone's choice is the newer one.
        assert!(mode_change_wins((Desktop, 1000), (Phone, 2000)));
        // A tie cannot be ordered, so the phone wins it — otherwise its change stays
        // pending and is re-sent on every probe for ever.
        assert!(mode_change_wins((Desktop, 2000), (Phone, 2000)));
        // Already what the config says: not a write, whatever the clocks say.
        assert!(!mode_change_wins((Phone, 1000), (Phone, 5000)));
        assert!(!mode_change_wins((Phone, 5000), (Phone, 1000)));
        // A config written before this phase stamps 0, so the first stamped change wins.
        assert!(mode_change_wins((Desktop, 0), (Phone, 1)));
    }

    /// v0.37.2 (ADR-0061): a phone that has not been updated still sends `"both"`. It is a
    /// newest-wins write of `phone` — never a 400, which would leave that phone's change
    /// pending and re-sent on every probe — and the answer (`phone`) makes it adopt Phone.
    #[test]
    fn v0_37_2_an_older_phone_sending_both_is_stored_and_answered_as_phone() {
        let (mode, at) = transcription_mode_from_body(br#"{"mode":"both","changedAt":3000}"#).unwrap();
        assert_eq!((mode, at), (TranscriptionMode::Phone, Some(3000)));
        let no_stamp = transcription_mode_from_body(br#"{"mode":"both"}"#).unwrap();
        assert_eq!(no_stamp, (TranscriptionMode::Phone, None));
        // Newer than a stored Desktop: it becomes Phone.
        assert!(mode_change_wins((TranscriptionMode::Desktop, 2000), (mode, 3000)));
        // Older than it: Desktop stays and is the answer.
        assert!(!mode_change_wins((TranscriptionMode::Desktop, 4000), (mode, 3000)));
        // Already Phone (every migrated desktop): not a write, and the answer is Phone.
        assert!(!mode_change_wins((TranscriptionMode::Phone, 1000), (mode, 3000)));
        // And the Settings patch reads it the same way, should an old UI build send it.
        let mut cfg = fresh_config(Path::new("C:/vault"), None);
        cfg.transcription_mode = TranscriptionMode::Desktop;
        apply_transcription_mode(&mut cfg, "both").unwrap();
        assert_eq!(cfg.transcription_mode, TranscriptionMode::Phone);
    }

    /// v0.37.2 (ADR-0061): `config.json` on the retired mode is rewritten once, as `phone`,
    /// with its stamp and every other field kept; a second run, or a config on `phone` or
    /// `desktop`, writes nothing.
    #[test]
    fn v0_37_2_the_both_mode_migration_rewrites_config_once() {
        let dir = std::env::temp_dir().join(format!("tsr_retire_both_{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        fs::write(
            &path,
            r#"{"vaultPath":"C:/vault","theme":"dark","serverEnabled":true,"transcriptionMode":"both","transcriptionModeChangedAt":1234,"vaultId":"v-1"}"#,
        )
        .unwrap();

        let mut mirrored = 0;
        assert!(migrate_retired_both_mode_at(&path, |_| mirrored += 1), "the first run writes");
        assert_eq!(mirrored, 1, "the Vault's mirror is refreshed with the file");
        let json: serde_json::Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(json["transcriptionMode"], "phone");
        assert_eq!(json["transcriptionModeChangedAt"], 1234, "the stamp is not moved");
        assert_eq!(json["theme"], "dark");
        assert_eq!(json["serverEnabled"], true);
        assert_eq!(json["vaultId"], "v-1");

        let after = fs::read_to_string(&path).unwrap();
        assert!(!migrate_retired_both_mode_at(&path, |_| mirrored += 1), "a second run writes nothing");
        assert_eq!(fs::read_to_string(&path).unwrap(), after);
        assert_eq!(mirrored, 1);

        for kept in ["phone", "desktop"] {
            let text = format!(r#"{{"vaultPath":"C:/vault","transcriptionMode":"{kept}","transcriptionModeChangedAt":9}}"#);
            fs::write(&path, &text).unwrap();
            assert!(!migrate_retired_both_mode_at(&path, |_| mirrored += 1), "{kept} is left alone");
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
        // No config at all (FirstRun) is not an error.
        let _ = fs::remove_file(&path);
        assert!(!migrate_retired_both_mode_at(&path, |_| mirrored += 1));
        assert_eq!(mirrored, 1);
        let _ = fs::remove_dir_all(&dir);
    }
}
