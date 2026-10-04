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

/// The legacy flat download directory, `{ai_root}/bin`.
///
/// **v0.28.1: nothing downloads here any more, and it is only ever *read*.** Until
/// v0.28 it held one server, so a flat directory was fine. v0.28 added a second and
/// pointed it at the same place, and llama.cpp and whisper.cpp both ship `ggml.dll`,
/// `ggml-base.dll`, `llama.dll` and nine `ggml-cpu-*.dll` built from different ggml
/// commits. ggml has no stable ABI, so whichever downloaded last replaced the other's
/// core libraries and left an executable calling into a stranger: on a real install
/// that was `llama_init_from_model: failed to initialize the context: Unsupported ctx
/// type`, then an access violation. See `docs/records/KNOWN_ISSUES.md` § v0.28.1.
fn legacy_flat_bin_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(crate::vault::ai_root(app).ok()?.join("bin"))
}

/// Whether the legacy flat directory can still be trusted to serve `bin_name`.
///
/// It can, but only while it holds exactly one server. A directory holding both
/// executables has had two DLL sets flattened over each other and at most one of them
/// still works — which one is not knowable from here, so neither is used and both
/// slots re-download into their own directory.
fn legacy_flat_is_intact_for(app: &AppHandle, bin_name: &str) -> Option<PathBuf> {
    let dir = legacy_flat_bin_dir(app)?;
    legacy_flat_usable(&dir, bin_name).then_some(dir)
}

/// The pure half of `legacy_flat_is_intact_for`, on a plain path so it can be tested.
///
/// `dir` is usable for `bin_name` only while the *other* server is absent from it.
/// Both present means two DLL sets were flattened over each other and at most one
/// executable there still works, which is not decidable from the file names.
pub(crate) fn legacy_flat_usable(dir: &std::path::Path, bin_name: &str) -> bool {
    let other = if bin_name == config::LLAMA_SERVER_BIN {
        config::WHISPER_SERVER_BIN
    } else {
        config::LLAMA_SERVER_BIN
    };
    !dir.join(other).exists()
}

/// Runtime-downloaded llama-server location, `{ai_root}/bin/llama` (v0.28.1).
///
/// One directory per server, because each one's executable must find its *own*
/// `ggml.dll`. Windows resolves a DLL from the loading executable's directory before
/// anything else, so separate directories are the whole fix.
pub fn llama_server_runtime_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(legacy_flat_bin_dir(app)?.join("llama"))
}

/// Runtime-downloaded whisper-server location, `{ai_root}/bin/whisper` (v0.28.1).
/// See `llama_server_runtime_dir` for why this is not the same directory.
pub fn whisper_server_runtime_dir(app: &AppHandle) -> Option<PathBuf> {
    Some(legacy_flat_bin_dir(app)?.join("whisper"))
}

/// Resolve the llama-server binary, preferring a runtime download in {app_data}/bin,
/// then the bundled copy (resources/bin/…), with a dev fallback.
pub fn llama_server_path(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(rt) = llama_server_runtime_dir(app) {
        candidates.push(rt.join(config::LLAMA_SERVER_BIN));
    }
    // v0.28.1: an install that only ever downloaded llama is still intact where it
    // is, so it keeps working without re-downloading ~300MB. One that also fetched
    // whisper is not, and `legacy_flat_is_intact_for` drops it from the list.
    if let Some(legacy) = legacy_flat_is_intact_for(app, config::LLAMA_SERVER_BIN) {
        candidates.push(legacy.join(config::LLAMA_SERVER_BIN));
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
/// fallback.
///
/// **v0.28.1: it no longer shares a directory with llama-server.** It did, on the
/// reasoning that both are "the binaries this app fetched". That is true and it is
/// not a reason to co-locate them: what decides the layout is that each executable
/// loads its own `ggml.dll` from its own directory.
pub fn whisper_server_path(app: &AppHandle) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(rt) = whisper_server_runtime_dir(app) {
        candidates.push(rt.join(config::WHISPER_SERVER_BIN));
    }
    if let Some(legacy) = legacy_flat_is_intact_for(app, config::WHISPER_SERVER_BIN) {
        candidates.push(legacy.join(config::WHISPER_SERVER_BIN));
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
        // v0.30.4: "engine", matching the row it sends the user to.
        "the transcription engine is not installed — download it in Settings → AI models",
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

    /// v0.9 D3: embed a search query with the *query* prefix, not the document one —
    /// the doc/query asymmetry the model family expects. v0.31.1: together with the
    /// empty query (the prefix alone) in one request, for search's
    /// `NULL_QUERY_MARGIN`. Two inputs in one batch cost one round trip.
    pub async fn embed_query_and_null(&self, text: &str) -> Result<(Vec<f32>, Vec<f32>), String> {
        let mut vs = self
            .embed_with_prefix(&[text.to_string(), String::new()], config::QUERY_PREFIX)
            .await?;
        match (vs.pop(), vs.pop()) {
            (Some(null), Some(query)) => Ok((query, null)),
            _ => Err("embedding response was short".to_string()),
        }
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

    // v0.31.1: called on exit by `lib.rs::shutdown_model_servers`. kill_on_drop does not
    // cover a normal exit: the process ends through `process::exit`, with no drops.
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

    fn scratch_dir(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tesseract_{tag}_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    /// The v0.28 bug, as a predicate. Both servers in one directory means their DLL
    /// sets were flattened over each other, so neither may be served from it.
    #[test]
    fn v0_28_1_a_flat_directory_holding_both_servers_serves_neither() {
        let dir = scratch_dir("flat_both");
        std::fs::write(dir.join(config::LLAMA_SERVER_BIN), b"").unwrap();
        std::fs::write(dir.join(config::WHISPER_SERVER_BIN), b"").unwrap();

        assert!(!legacy_flat_usable(&dir, config::LLAMA_SERVER_BIN));
        assert!(!legacy_flat_usable(&dir, config::WHISPER_SERVER_BIN));
        std::fs::remove_dir_all(&dir).ok();
    }

    /// An install that only ever had llama is still coherent and keeps working from
    /// where it is — the fix must not force a re-download on someone it never broke.
    #[test]
    fn v0_28_1_a_flat_directory_holding_one_server_still_serves_it() {
        let dir = scratch_dir("flat_one");
        std::fs::write(dir.join(config::LLAMA_SERVER_BIN), b"").unwrap();

        assert!(legacy_flat_usable(&dir, config::LLAMA_SERVER_BIN));
        // Refused for whisper, which costs nothing: whisper is not in this directory
        // to be served. The predicate stays conservative rather than special-casing
        // "the other one is missing anyway", because the only directory that could
        // answer differently is the one this fix exists to stop trusting.
        assert!(!legacy_flat_usable(&dir, config::WHISPER_SERVER_BIN));
        std::fs::remove_dir_all(&dir).ok();
    }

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
