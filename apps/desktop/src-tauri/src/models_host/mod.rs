//! Model-slot host (v0.4). Only the text-embedding slot is real this phase;
//! ADR-0008's swappable-slot design generalizes here in v0.5 (generative /
//! captioning slots). The llama-server child is spawned on demand and killed on
//! idle / app exit (ADR-0009 RAM budget).

pub mod supervisor;

use crate::sync::config;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use supervisor::LlamaServer;
use tauri::{AppHandle, Manager};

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

/// v0.28 (ADR-0044): resolve `whisper-server`, same candidate order as
/// `llama_server_path` — runtime download first, then a bundled copy, then the dev
/// fallback. It shares `{ai_root}/bin` with llama-server because they are both
/// "the binaries this app fetched", not because they are related.
pub fn whisper_server_path(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(rt) = llama_server_runtime_dir(app) {
        candidates.push(rt.join(config::WHISPER_SERVER_BIN));
    }
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("bin").join(config::WHISPER_SERVER_BIN));
    }
    candidates.push(
        PathBuf::from("resources")
            .join("bin")
            .join(config::WHISPER_SERVER_BIN),
    );
    candidates.into_iter().find(|p| p.exists())
}

/// First `.bin` in `{ai_root}/models/audio/` — the same D8 slot-dir convention as
/// text and image. `.bin` rather than `.gguf` because whisper.cpp's weights keep the
/// older ggml extension, which is also why this cannot just reuse `text_model_path`.
pub fn audio_model_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = crate::vault::ai_root(app).ok()?.join("models").join("audio");
    std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .find(|p| p.extension().and_then(|x| x.to_str()) == Some("bin"))
}

/// v0.28: both halves of the audio slot, or a reason naming the missing one.
///
/// ADR-0030 applied to a new failure surface: the binary and the model download
/// separately, so "transcription is not set up" has two distinct causes and a job
/// that fails must say which. A generic spawn error would send the user to the
/// wrong half of Settings.
pub fn audio_slot_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let bin = whisper_server_path(app).ok_or(
        "the transcription runtime is not installed — download it in Settings → AI models",
    )?;
    let model = audio_model_path(app).ok_or(
        "the transcription model is not downloaded — get it in Settings → AI models",
    )?;
    Ok((bin, model))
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

/// Cut a string to at most `max` **characters**, on a char boundary (v0.20.3).
///
/// `&s[..max]` panics mid-codepoint on any non-ASCII text, which is not a hazard
/// worth reintroducing on a path fed by arbitrary note bodies and OCR output.
pub(crate) fn truncate_chars(s: &str, max: usize) -> &str {
    match s.char_indices().nth(max) {
        Some((byte_idx, _)) => &s[..byte_idx],
        None => s,
    }
}

/// The embedding slot. v0.19.5 (ADR-0025): the subprocess, its port and its kill all
/// belong to `supervisor::LlamaServer` now — this type is just the `/v1/embeddings`
/// request shape on top of it.
pub struct TextEmbedder {
    server: LlamaServer,
    client: reqwest::Client,
}

impl TextEmbedder {
    pub fn new(server_bin: PathBuf, model_path: PathBuf) -> Self {
        Self {
            server: LlamaServer::new(
                server_bin,
                vec![
                    "-m".into(),
                    model_path.to_string_lossy().into_owned(),
                    "--embedding".into(),
                    "--pooling".into(),
                    "mean".into(),
                    "-c".into(),
                    config::EMBED_UBATCH.to_string(),
                    // v0.20.3: `-c` alone was never the limit. Pooled embedding is
                    // non-causal, so llama.cpp needs the whole sequence in one
                    // *physical* batch, and `-ub` defaults to 512 — a quarter of the
                    // context we were asking for. Both are set from one constant so
                    // they cannot drift apart again.
                    "-b".into(),
                    config::EMBED_UBATCH.to_string(),
                    "-ub".into(),
                    config::EMBED_UBATCH.to_string(),
                    "-ngl".into(),
                    "99".into(),
                ],
                config::LLAMA_PORT,
                "embedding",
                Duration::from_secs(30),
            ),
            client: reqwest::Client::builder()
                .timeout(Duration::from_mins(2))
                .build()
                .expect("reqwest client"),
        }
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
        // v0.19.5: the URL comes back from the supervisor rather than being rebuilt
        // from a constant — it names the port *our* child actually bound, which is
        // the whole difference between talking to our server and to an orphan's.
        let base = self.server.endpoint().await?;
        self.server.touch().await;

        let url = format!("{base}/v1/embeddings");
        let mut out = Vec::with_capacity(texts.len());
        for chunk in texts.chunks(config::EMBED_BATCH) {
            let inputs: Vec<String> = chunk
                .iter()
                .map(|t| format!("{prefix}{}", truncate_chars(t, config::EMBED_MAX_CHARS)))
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
                // v0.20.3: carry the body, not just the code. llama-server says
                // exactly what went wrong ("input (3983 tokens) is too large to
                // process…") and dropping it is why a permanently-failing embed job
                // took a database dig to diagnose instead of reading one log line.
                let status = resp.status();
                let detail = resp.text().await.unwrap_or_default();
                return Err(format!(
                    "llama-server /v1/embeddings returned {status}: {}",
                    detail.trim()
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
        self.server
            .kill_if_idle(Duration::from_millis(config::IDLE_KILL_MS))
            .await;
    }

    #[allow(dead_code)] // wired to an explicit exit handler in v0.5; kill_on_drop covers normal exit
    pub async fn shutdown(&self) {
        self.server.shutdown().await;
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
                input[[0, 0, y as usize, x as usize]] = (f32::from(r) / 255.0 - SIGLIP2_MEAN) / SIGLIP2_STD;
                input[[0, 1, y as usize, x as usize]] = (f32::from(g) / 255.0 - SIGLIP2_MEAN) / SIGLIP2_STD;
                input[[0, 2, y as usize, x as usize]] = (f32::from(b) / 255.0 - SIGLIP2_MEAN) / SIGLIP2_STD;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_20_3_truncate_chars_leaves_short_input_alone() {
        assert_eq!(truncate_chars("short", config::EMBED_MAX_CHARS), "short");
        assert_eq!(truncate_chars("", 10), "");
    }

    #[test]
    fn v0_20_3_truncate_chars_caps_at_the_char_limit() {
        let long = "a".repeat(config::EMBED_MAX_CHARS + 500);
        assert_eq!(
            truncate_chars(&long, config::EMBED_MAX_CHARS).chars().count(),
            config::EMBED_MAX_CHARS
        );
    }

    /// The reason this is `char_indices` and not `&s[..max]`: a note body is
    /// arbitrary UTF-8, and slicing mid-codepoint panics rather than truncating.
    #[test]
    fn v0_20_3_truncate_chars_never_splits_a_codepoint() {
        let s = "héllo→wörld";
        for max in 0..=s.chars().count() + 2 {
            let cut = truncate_chars(s, max);
            assert!(s.starts_with(cut));
            assert_eq!(cut.chars().count(), max.min(s.chars().count()));
        }
    }
}
