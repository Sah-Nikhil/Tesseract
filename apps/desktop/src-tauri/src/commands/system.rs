use crate::ai::slots::{self, Slot};
use crate::models_host::{llama_server_path, text_model_path};
use crate::vault::AppState;
use serde::Serialize;
use crate::AppHandle;
use tauri::{Manager, State};

/// Theme "System": the page's `prefers-color-scheme` follows the OS again.
///
/// Setting a window's theme also pins the page to it (tauri-runtime-wry passes every
/// `ThemeChanged` to WebView2's `PreferredColorScheme`), and nothing in Tauri un-pins it. So after
/// Light, "System" asked a page pinned to light what the system uses, and stayed light until a
/// restart. `src/lib/theme.ts` calls this after each window theme it sets while on System.
#[tauri::command]
pub fn follow_system_colors(webview: tauri::WebviewWindow<crate::AppRuntime>) -> Result<(), String> {
    #[cfg(windows)]
    {
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2_13, COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO,
        };
        use windows::core::Interface;

        webview
            .with_webview(|page| {
                // SAFETY: Tauri runs this on the main thread, the one that owns these COM objects.
                let done = unsafe {
                    page.controller()
                        .CoreWebView2()
                        .and_then(|core| core.cast::<ICoreWebView2_13>())
                        .and_then(|core| core.Profile())
                        .and_then(|profile| {
                            profile.SetPreferredColorScheme(COREWEBVIEW2_PREFERRED_COLOR_SCHEME_AUTO)
                        })
                };
                if let Err(e) = done {
                    eprintln!("the page can't follow the system's colours: {e}");
                }
            })
            .map_err(|e| e.to_string())
    }
    // Elsewhere the page takes the window's appearance, so un-pinning the window is enough.
    #[cfg(not(windows))]
    webview.set_theme(None).map_err(|e| e.to_string())
}

/// v0.4 Settings groundwork: which model-slot pieces are present, and where to put
/// missing ones (D8). The v0.5 Settings screen turns "missing" into download buttons.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub llama_server_installed: bool,
    /// v0.28 (ADR-0044): the audio slot's runtime binary. Separate from
    /// `llama_server_installed` because they are two different upstream projects
    /// downloaded independently — a Vault can have one and not the other, and the
    /// Settings row has to be able to say which.
    pub whisper_server_installed: bool,
    pub text_model_installed: bool,
    pub text_model_dir: String, // where to hand-place the GGUF
    pub server_dir: String,     // where the bundled binary is expected
    pub server_filename: String,
    /// v0.14.5: the resolved AI root (config override or app_data_dir) — Settings'
    /// "AI models" section displays this next to the "Change…" control.
    pub ai_root_dir: String,
}

#[tauri::command]
pub fn model_status(app: AppHandle) -> Result<ModelStatus, String> {
    // v0.14.5: display the actual resolved AI root (config override or app_data_dir),
    // not app_data_dir() directly.
    let ai_root = crate::vault::ai_root(&app);
    let text_model_dir = ai_root
        .as_ref()
        .map(|d| d.join("models").join("text").to_string_lossy().to_string())
        .unwrap_or_default();
    let ai_root_dir = ai_root.map(|d| d.to_string_lossy().to_string()).unwrap_or_default();
    let server_dir = app
        .path()
        .resource_dir()
        .map(|d| d.join("bin").to_string_lossy().to_string())
        .unwrap_or_default();
    Ok(ModelStatus {
        llama_server_installed: llama_server_path(&app).is_some(),
        whisper_server_installed: crate::models_host::whisper_server_path(&app).is_some(),
        text_model_installed: text_model_path(&app).is_some(),
        text_model_dir,
        server_dir,
        server_filename: crate::sync::config::LLAMA_SERVER_BIN.to_string(),
        ai_root_dir,
    })
}

/// v0.5 Settings model manager: registry + per-model install state per slot.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotModelInfo {
    pub id: String,
    pub label: String,
    pub size_mb: u64,
    pub installed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotInfo {
    pub slot: String,
    pub dir: String,
    pub models: Vec<SlotModelInfo>,
}

#[tauri::command]
pub fn list_slots(app: AppHandle) -> Result<Vec<SlotInfo>, String> {
    let mut out = Vec::new();
    // v0.28: `Slot::Audio` joins the list. Hand-written rather than derived, so a
    // sixth slot added to the enum is invisible here until someone adds it — the
    // cost of that is a slot with no Settings row and therefore no way to download
    // it, which is why `v0_28_every_slot_round_trips_through_its_dir_name` asserts
    // over the same set. v0.40: `Slot::HindiSpeech` is left out on purpose: it follows
    // from the user's languages, and is shown with them (`speech_models_status`).
    for slot in [
        Slot::Text,
        Slot::Generative,
        Slot::Captioning,
        Slot::Image,
        Slot::Audio,
    ] {
        let dir = crate::ai::slot_dir(&app, slot)?;
        let models = slots::models_for(slot)
            .iter()
            .map(|m| SlotModelInfo {
                id: m.id.to_string(),
                label: m.label.to_string(),
                size_mb: m.size_mb,
                installed: m.files.iter().all(|f| dir.join(f.filename).exists()),
            })
            .collect();
        out.push(SlotInfo {
            slot: slot.dir_name().to_string(),
            dir: dir.to_string_lossy().to_string(),
            models,
        });
    }
    Ok(out)
}

/// v0.40: the languages the user speaks and the speech models that go with them, for Settings.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechModelsStatus {
    /// `speech_models::spoken`: the user's answer, or what the Vault's memos say until there is one.
    pub languages: Vec<&'static str>,
    /// The languages that have a model of their own on this machine. Whisper writes every other.
    pub models: Vec<LanguageModelInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanguageModelInfo {
    pub language: &'static str,
    pub name: &'static str,
    /// The language is one of the user's, so setup lists the model.
    pub needed: bool,
    /// The model's slot, for the download, stop and delete commands.
    pub slot: &'static str,
    pub model: SlotModelInfo,
}

#[tauri::command]
pub fn speech_models_status(app: AppHandle) -> SpeechModelsStatus {
    use crate::ai::speech_models::{runs_here, spoken, SPECIALISTS};
    let languages = spoken(&app);
    let models = SPECIALISTS
        .iter()
        .filter(|s| runs_here(&app, s.slot))
        .filter_map(|s| {
            let m = slots::models_for(s.slot).first()?;
            Some(LanguageModelInfo {
                language: s.language,
                name: s.name,
                needed: languages.contains(&s.language),
                slot: s.slot.dir_name(),
                model: SlotModelInfo {
                    id: m.id.to_string(),
                    label: m.label.to_string(),
                    size_mb: m.size_mb,
                    installed: crate::ai::installed_model(&app, s.slot).is_some(),
                },
            })
        })
        .collect();
    SpeechModelsStatus { languages, models }
}

/// v0.10 D6b: queue inspector — counts by job type/status, for the Settings screen.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueRow {
    pub job_type: String,
    pub status: String,
    pub count: i64,
}

#[tauri::command]
pub fn queue_summary(state: State<AppState>) -> Result<Vec<QueueRow>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    queue_summary_core(conn)
}

/// v0.31.1: only live jobs (`jobs::LIVE_JOB_SQL`). The Inbox's work pill reads its "in
/// progress" count from here, and a trashed bookmark's pending preview job used to hold
/// it at "1 in progress" until the purge.
pub(crate) fn queue_summary_core(conn: &rusqlite::Connection) -> Result<Vec<QueueRow>, String> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT job_type, status, COUNT(*) FROM sync_jobs WHERE {} \
             GROUP BY job_type, status ORDER BY job_type, status",
            crate::jobs::LIVE_JOB_SQL
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(QueueRow { job_type: r.get(0)?, status: r.get(1)?, count: r.get(2)? })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// v0.20.5: one failed job, with the reason and the Object it belongs to.
///
/// `queue_summary` is `GROUP BY job_type, status` — it can say `embed_text | failed
/// | 1` and nothing else, which is exactly as much as it could say while one job
/// failed on every drain for days (v0.20.3). This is the row that answers "which
/// Object, and why".
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FailedJob {
    pub id: String,
    pub job_type: String,
    pub object_id: Option<String>,
    /// The Object's display name, resolved here rather than in the frontend: the
    /// three-way `title ?? ai_title ?? content` fallback is already spelled in the
    /// UI for cards, and a second copy would drift. `None` for a job whose Object is
    /// gone (`purge_trash` has no Object at all).
    pub object_title: Option<String>,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub last_failed_at: Option<i64>,
}

const FAILED_JOB_SELECT: &str = "SELECT j.id, j.job_type, j.object_id, \
     COALESCE(NULLIF(TRIM(o.title), ''), NULLIF(TRIM(o.ai_title), ''), SUBSTR(o.content, 1, 80)), \
     j.attempts, j.last_error, j.last_failed_at \
     FROM sync_jobs j LEFT JOIN objects o ON o.id = j.object_id \
     WHERE j.status = 'failed' \
     AND (j.object_id IS NULL OR (o.id IS NOT NULL AND o.deleted_at IS NULL))";

fn row_to_failed_job(r: &rusqlite::Row) -> rusqlite::Result<FailedJob> {
    Ok(FailedJob {
        id: r.get(0)?,
        job_type: r.get(1)?,
        object_id: r.get(2)?,
        object_title: r.get(3)?,
        attempts: r.get(4)?,
        last_error: r.get(5)?,
        last_failed_at: r.get(6)?,
    })
}

/// Every failed job, newest failure first — the Settings list.
#[tauri::command]
pub fn failed_jobs(state: State<AppState>) -> Result<Vec<FailedJob>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    failed_jobs_core(conn)
}

/// v0.31.1: live jobs only, the same rule as `jobs::LIVE_JOB_SQL` (spelled against the
/// join here): a trashed Object's failure isn't listed or counted on the badge.
pub(crate) fn failed_jobs_core(conn: &rusqlite::Connection) -> Result<Vec<FailedJob>, String> {
    let mut stmt = conn
        .prepare(&format!("{FAILED_JOB_SELECT} ORDER BY j.last_failed_at DESC"))
        .map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], row_to_failed_job).map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// The failed jobs belonging to **one** Object — the Inspector's warning row.
#[tauri::command]
pub fn failed_jobs_for_object(
    state: State<AppState>,
    object_id: String,
) -> Result<Vec<FailedJob>, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let mut stmt = conn
        .prepare(&format!(
            "{FAILED_JOB_SELECT} AND j.object_id = ?1 ORDER BY j.last_failed_at DESC"
        ))
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([&object_id], row_to_failed_job)
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// v0.10 D6b: "Retry failed" — resets failed jobs back to pending with a clean
/// attempt counter, so the next opportunistic drain picks them up again.
///
/// v0.20.5: `last_error` is deliberately **not** cleared here. The reason survives
/// until the job actually succeeds, so the Job queue can still say what it is
/// retrying, and a retry that fails the same way doesn't look like a fresh mystery.
#[tauri::command]
pub fn retry_failed_jobs(app: crate::AppHandle, state: State<AppState>) -> Result<usize, String> {
    // v0.39 fix round 3 (contract A): an open drawing showing "Couldn't read" hears that its
    // caption is pending again.
    let (n, drawings) = {
        let guard = state.db.lock().unwrap();
        let conn = guard.as_ref().ok_or("vault not initialized")?;
        let drawings = crate::commands::drawings::drawings_with_failed_captions(conn).map_err(|e| e.to_string())?;
        (crate::jobs::retry_failed(conn).map_err(|e| e.to_string())?, drawings)
    };
    for id in drawings {
        crate::commands::drawings::emit_reading_changed(&app, &id);
    }
    Ok(n)
}
