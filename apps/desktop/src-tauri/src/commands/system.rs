use crate::ai::slots::{self, Slot};
use crate::models_host::{llama_server_path, text_model_path};
use crate::vault::AppState;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

/// v0.4 Settings groundwork: which model-slot pieces are present, and where to put
/// missing ones (D8). The v0.5 Settings screen turns "missing" into download buttons.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub llama_server_installed: bool,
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
    for slot in [Slot::Text, Slot::Generative, Slot::Captioning, Slot::Image] {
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
    let mut stmt = conn
        .prepare("SELECT job_type, status, COUNT(*) FROM sync_jobs GROUP BY job_type, status ORDER BY job_type, status")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(QueueRow { job_type: r.get(0)?, status: r.get(1)?, count: r.get(2)? })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

/// v0.10 D6b: "Retry failed" — resets failed jobs back to pending with a clean
/// attempt counter, so the next opportunistic drain picks them up again.
#[tauri::command]
pub fn retry_failed_jobs(state: State<AppState>) -> Result<usize, String> {
    let guard = state.db.lock().unwrap();
    let conn = guard.as_ref().ok_or("vault not initialized")?;
    let n = conn
        .execute("UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE status = 'failed'", [])
        .map_err(|e| e.to_string())?;
    Ok(n)
}
