//! Model-slot host (v0.4). Only the text-embedding slot is real this phase;
//! ADR-0008's swappable-slot design generalizes here in v0.5 (generative /
//! captioning slots). The llama-server child is spawned on demand and killed on
//! idle / app exit (ADR-0009 RAM budget).

use crate::sync::config;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

/// Runtime-downloaded llama-server location ({ai_root}/bin) — where the Settings
/// "Download all" button places the binary it fetches (vs. the build-time bundle).
/// v0.14.5: `ai_root` is the config override if set, else the original app_data_dir.
pub fn llama_server_runtime_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(crate::vault::ai_root(app).ok()?.join("bin"))
}

/// Resolve the llama-server binary, preferring a runtime download in {app_data}/bin,
/// then the bundled copy (resources/bin/…), with a dev fallback.
pub fn llama_server_path(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(rt) = llama_server_runtime_dir(app) {
        candidates.push(rt.join(config::LLAMA_SERVER_BIN));
    }
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("bin").join(config::LLAMA_SERVER_BIN));
    }
    // dev fallback: run from src-tauri, resources not yet copied
    candidates.push(
        PathBuf::from("resources")
            .join("bin")
            .join(config::LLAMA_SERVER_BIN),
    );
    candidates.into_iter().find(|p| p.exists())
}

/// First `.gguf` in `{ai_root}/models/text/` (D8 — hand-placed, not bundled).
pub fn text_model_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = crate::vault::ai_root(app).ok()?.join("models").join("text");
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.extension().and_then(|x| x.to_str()) == Some("gguf"))
}

/// First `.onnx` in `{ai_root}/models/image/` (v0.7.5 — same D8 slot-dir convention).
pub fn image_model_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = crate::vault::ai_root(app).ok()?.join("models").join("image");
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.extension().and_then(|x| x.to_str()) == Some("onnx"))
}

/// Whether both the server binary and a text model are present.
#[allow(dead_code)] // convenience for v0.5 Settings
pub fn text_slot_installed(app: &AppHandle) -> bool {
    llama_server_path(app).is_some() && text_model_path(app).is_some()
}

pub struct TextEmbedder {
    server_bin: PathBuf,
    model_path: PathBuf,
    client: reqwest::Client,
    child: Mutex<Option<Child>>,
    last_used: Mutex<Instant>,
}

impl TextEmbedder {
    pub fn new(server_bin: PathBuf, model_path: PathBuf) -> Self {
        Self {
            server_bin,
            model_path,
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(120))
                .build()
                .expect("reqwest client"),
            child: Mutex::new(None),
            last_used: Mutex::new(Instant::now()),
        }
    }

    async fn ensure_started(&self) -> Result<(), String> {
        {
            let mut guard = self.child.lock().await;
            let alive = match guard.as_mut() {
                Some(ch) => matches!(ch.try_wait(), Ok(None)),
                None => false,
            };
            if alive {
                return Ok(());
            }
            let mut cmd = Command::new(&self.server_bin);
            cmd.args([
                "-m",
                &self.model_path.to_string_lossy(),
                "--embedding",
                "--pooling",
                "mean",
                "-c",
                "2048",
                "--host",
                config::LLAMA_HOST,
                "--port",
                &config::LLAMA_PORT.to_string(),
                "-ngl",
                "99",
            ]);
            cmd.kill_on_drop(true);
            cmd.stdout(std::process::Stdio::null());
            cmd.stderr(std::process::Stdio::null());
            // Windows: llama-server.exe is a console-subsystem binary — without
            // CREATE_NO_WINDOW it pops a visible cmd window on every spawn.
            #[cfg(windows)]
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
            let child = cmd
                .spawn()
                .map_err(|e| format!("failed to spawn llama-server: {e}"))?;
            *guard = Some(child);
        }

        // Poll /health until ready (~30s max).
        let health = format!("http://{}:{}/health", config::LLAMA_HOST, config::LLAMA_PORT);
        for _ in 0..60 {
            if let Ok(resp) = self.client.get(&health).send().await {
                if resp.status().is_success() {
                    return Ok(());
                }
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Err("llama-server did not become ready in time".into())
    }

    /// Embed a batch of already-built input strings (caller applies D12 extraction).
    /// The document prefix (config::DOC_PREFIX) is applied here.
    pub async fn embed(&self, texts: &[String]) -> Result<Vec<Vec<f32>>, String> {
        self.embed_with_prefix(texts, config::DOC_PREFIX).await
    }

    /// v0.9 D3: embed a single search query with the *query* prefix, not the
    /// document one — the doc/query asymmetry the model family expects.
    pub async fn embed_query(&self, text: &str) -> Result<Vec<f32>, String> {
        let mut vs = self.embed_with_prefix(&[text.to_string()], config::QUERY_PREFIX).await?;
        vs.pop().ok_or_else(|| "embedding response was empty".to_string())
    }

    async fn embed_with_prefix(&self, texts: &[String], prefix: &str) -> Result<Vec<Vec<f32>>, String> {
        self.ensure_started().await?;
        *self.last_used.lock().await = Instant::now();

        let url = format!(
            "http://{}:{}/v1/embeddings",
            config::LLAMA_HOST,
            config::LLAMA_PORT
        );
        let mut out = Vec::with_capacity(texts.len());
        for chunk in texts.chunks(config::EMBED_BATCH) {
            let inputs: Vec<String> = chunk
                .iter()
                .map(|t| format!("{prefix}{t}"))
                .collect();
            let body = serde_json::json!({ "input": inputs, "model": "embeddinggemma" });
            let resp = self
                .client
                .post(&url)
                .json(&body)
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !resp.status().is_success() {
                return Err(format!(
                    "llama-server /v1/embeddings returned {}",
                    resp.status()
                ));
            }
            let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
            let data = val
                .get("data")
                .and_then(|d| d.as_array())
                .ok_or("bad embeddings response (no data[])")?;
            for item in data {
                let emb = item
                    .get("embedding")
                    .and_then(|e| e.as_array())
                    .ok_or("embeddings response item missing embedding[]")?;
                out.push(emb.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect());
            }
        }
        Ok(out)
    }

    pub async fn kill_if_idle(&self) {
        let idle = self.last_used.lock().await.elapsed();
        if idle > Duration::from_millis(config::IDLE_KILL_MS) {
            if let Some(mut ch) = self.child.lock().await.take() {
                let _ = ch.kill().await;
            }
        }
    }

    #[allow(dead_code)] // wired to an explicit exit handler in v0.5; kill_on_drop covers normal exit
    pub async fn shutdown(&self) {
        if let Some(mut ch) = self.child.lock().await.take() {
            let _ = ch.kill().await;
        }
    }
}

/// SigLIP2 preprocessing constants (v0.4 D2, v0.7.5 wiring). Verified against
/// `onnx-community/siglip2-base-patch16-256-ONNX`'s `preprocessor_config.json`,
/// 2026-07 — re-check if the model in `ai/slots.rs::IMAGE_MODELS` ever changes.
const SIGLIP2_IMAGE_SIZE: u32 = 256;
const SIGLIP2_MEAN: f32 = 0.5;
const SIGLIP2_STD: f32 = 0.5;

/// In-process SigLIP2 vision encoder via ONNX Runtime (v0.4 D2). No subprocess, no
/// HTTP — a loaded `ort::Session` lives behind a std Mutex and is dropped on idle
/// (ADR-0009), same RAM-budget discipline as `TextEmbedder`'s subprocess kill.
pub struct ImageEmbedder {
    model_path: PathBuf,
    session: std::sync::Mutex<Option<ort::session::Session>>,
    last_used: std::sync::Mutex<Instant>,
}

impl ImageEmbedder {
    pub fn new(model_path: PathBuf) -> Self {
        Self {
            model_path,
            session: std::sync::Mutex::new(None),
            last_used: std::sync::Mutex::new(Instant::now()),
        }
    }

    fn ensure_loaded(&self) -> Result<(), String> {
        let mut guard = self.session.lock().unwrap();
        if guard.is_some() {
            return Ok(());
        }
        let session = ort::session::Session::builder()
            .map_err(|e| e.to_string())?
            .commit_from_file(&self.model_path)
            .map_err(|e| e.to_string())?;
        *guard = Some(session);
        Ok(())
    }

    /// Output index to read the pooled embedding from: prefer a `pooler_output`
    /// named output (SigLIP's pooled 768-d vector); if the export names it
    /// differently, fall back to the model's last output. **Unverified** — first
    /// real run should confirm against `session.outputs()` (see KNOWN_ISSUES).
    fn pooled_output_index(session: &ort::session::Session) -> usize {
        session
            .outputs()
            .iter()
            .position(|o| o.name() == "pooler_output")
            .unwrap_or_else(|| session.outputs().len().saturating_sub(1))
    }

    /// Embed a batch of raw image bytes (any format the `image` crate decodes) into
    /// SigLIP2's 768-d vision space. Blocking (ONNX Runtime has no async API) —
    /// called from within an already-synchronous DB-lock section, same tolerance
    /// as this codebase's other in-critical-section blocking calls.
    pub fn embed(&self, images: &[Vec<u8>]) -> Result<Vec<Vec<f32>>, String> {
        self.ensure_loaded()?;
        *self.last_used.lock().unwrap() = Instant::now();
        let mut guard = self.session.lock().unwrap();
        let session = guard.as_mut().ok_or("image session not loaded")?;
        let out_idx = Self::pooled_output_index(session);

        let mut out = Vec::with_capacity(images.len());
        for bytes in images {
            let img = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
            let resized = img.resize_exact(
                SIGLIP2_IMAGE_SIZE,
                SIGLIP2_IMAGE_SIZE,
                image::imageops::FilterType::CatmullRom, // closest to the processor's bicubic resample
            );
            let mut input = ndarray::Array::zeros((
                1usize,
                3usize,
                SIGLIP2_IMAGE_SIZE as usize,
                SIGLIP2_IMAGE_SIZE as usize,
            ));
            for (x, y, pixel) in resized.to_rgb8().enumerate_pixels() {
                let [r, g, b] = pixel.0;
                input[[0, 0, y as usize, x as usize]] = (r as f32 / 255.0 - SIGLIP2_MEAN) / SIGLIP2_STD;
                input[[0, 1, y as usize, x as usize]] = (g as f32 / 255.0 - SIGLIP2_MEAN) / SIGLIP2_STD;
                input[[0, 2, y as usize, x as usize]] = (b as f32 / 255.0 - SIGLIP2_MEAN) / SIGLIP2_STD;
            }
            let tensor =
                ort::value::TensorRef::from_array_view(input.view()).map_err(|e| e.to_string())?;
            let outputs = session.run(ort::inputs![tensor]).map_err(|e| e.to_string())?;
            let arr = outputs[out_idx]
                .try_extract_array::<f32>()
                .map_err(|e| e.to_string())?;
            out.push(arr.iter().copied().collect());
        }
        Ok(out)
    }

    /// Drop the loaded session after idle (ADR-0009 RAM/VRAM budget) — same
    /// `IDLE_KILL_MS` constant as the subprocess-based slots.
    pub fn kill_if_idle(&self) {
        let idle = self.last_used.lock().unwrap().elapsed();
        if idle > Duration::from_millis(crate::sync::config::IDLE_KILL_MS) {
            *self.session.lock().unwrap() = None;
        }
    }
}
