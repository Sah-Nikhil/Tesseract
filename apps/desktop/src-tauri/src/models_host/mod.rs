//! Model-slot host (v0.4). Only the text-embedding slot is real this phase;
//! ADR-0008's swappable-slot design generalizes here in v0.5 (generative /
//! captioning slots). The llama-server child is spawned on demand and killed on
//! idle / app exit (ADR-0009 RAM budget).

pub mod supervisor;

use crate::sync::config;
use std::path::{Path, PathBuf};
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
/// `dir` is usable for `bin_name` only while the *other* server is absent from it.
/// Both present means two DLL sets were flattened over each other and at most one
/// executable there still works, which is not decidable from the file names, so neither
/// is used and both slots re-download into their own directory.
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
    server_path_in(app, crate::vault::ai_root(app).ok().as_deref(), "llama", config::LLAMA_SERVER_BIN)
}

/// Where a server is, for an AI folder that need not be the configured one: first run sizes the
/// download before there is a config (v0.43).
pub(crate) fn server_path_in(app: &AppHandle, ai_root: Option<&Path>, own_dir: &str, bin_name: &str) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(flat) = ai_root.map(|r| r.join("bin")) {
        candidates.push(flat.join(own_dir).join(bin_name));
        // v0.28.1: an install that only ever downloaded llama is still intact where it
        // is, so it keeps working without re-downloading ~300MB. One that also fetched
        // whisper is not, and `legacy_flat_usable` drops it from the list.
        if legacy_flat_usable(&flat, bin_name) {
            candidates.push(flat.join(bin_name));
        }
    }
    if let Ok(res) = app.path().resource_dir() {
        candidates.push(res.join("bin").join(bin_name));
    }
    // macOS: the app carries its own whisper-server, beside its executable
    // (`tauri.bundle.macos.conf.json`), or where `scripts/build-whisper-server-macos.ts` leaves
    // it for a dev build.
    #[cfg(target_os = "macos")]
    if own_dir == "whisper" {
        if let Some(dir) = std::env::current_exe().ok().as_deref().and_then(Path::parent) {
            candidates.push(dir.join(bin_name));
        }
        #[cfg(debug_assertions)]
        candidates.push(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries").join("whisper-server-aarch64-apple-darwin"),
        );
    }
    // dev fallback: run from src-tauri, resources not yet copied
    candidates.push(PathBuf::from("resources").join("bin").join(bin_name));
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
    server_path_in(app, crate::vault::ai_root(app).ok().as_deref(), "whisper", config::WHISPER_SERVER_BIN)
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
    let bin = whisper_server_path(app).ok_or(AUDIO_ENGINE_MISSING)?;
    let model = audio_model_path(app).ok_or(AUDIO_MODEL_MISSING)?;
    Ok((bin, model))
}

/// The two reasons `audio_slot_paths` gives. Named so that `jobs::wake_waiting_jobs`
/// matches exactly the jobs that failed for want of the slot, and no others.
/// v0.30.4: "engine", matching the row it sends the user to.
pub(crate) const AUDIO_ENGINE_MISSING: &str =
    "the transcription engine is not installed — download it in Settings → AI models";
pub(crate) const AUDIO_MODEL_MISSING: &str =
    "the transcription model is not downloaded — get it in Settings → AI models";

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

    /// v0.39 fix round 1 (review P2-9): like [`Self::embed`], with one outcome per input, so
    /// the `embed_text` drain fails only the job whose input the server refused for good and
    /// stores its neighbours' vectors. The outer `Err` is a failure of the whole call (the
    /// server down, a bad response), as before.
    pub async fn embed_each(&self, texts: &[String]) -> Result<Vec<Result<Vec<f32>, String>>, String> {
        self.embed_each_with_prefix(texts, config::DOC_PREFIX).await
    }

    /// v0.45: [`Self::embed_each`] under another task prompt (Sync's reading, ADR-0064).
    pub async fn embed_each_with_prefix(
        &self,
        texts: &[String],
        prefix: &str,
    ) -> Result<Vec<Result<Vec<f32>, String>>, String> {
        let base = self.server.endpoint().await?;
        self.server.touch().await;
        let url = format!("{base}/v1/embeddings");
        embed_each_via(&self.client, &url, texts, prefix).await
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
        embed_via(&self.client, &url, texts, prefix).await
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

/// How long the model rests after reading a note, as a multiple of the time the note took. A Mac
/// without a fan warms up otherwise.
const READ_REST: f32 = if cfg!(target_os = "macos") { 0.6 } else { 0.0 };
/// One token more than a note's cut (`READ_CHARS`) can need.
const READ_CTX: usize = 2048;
const READ_CHARS: usize = 900;

/// The generative model as a **reader** (v0.47, ADR-0066). It is given a note and the start of the
/// answer to "which folder would you keep it in?", and stopped there: its state at that point is
/// what it made of the note. Nothing is written, so a note takes a fraction of a second.
///
/// The same weights as `ai::chat::LlamaChat` under another switch, so only one of the two may be
/// running: the caller makes room first, and drops this when the reading is done.
pub struct NoteReader {
    server: LlamaServer,
    client: reqwest::Client,
}

/// Qwen3's chat layout, with its thinking already closed and its answer begun.
fn reader_chat(asked: &str, answer: &str) -> String {
    format!(
        "<|im_start|>system\nYou file one person's notes.<|im_end|>\n<|im_start|>user\n{asked}<|im_end|>\n<|im_start|>assistant\n\
         <think>\n\n</think>\n\n{answer}: "
    )
}

fn one_line(note: &str) -> String {
    truncate_chars(&note.split_whitespace().collect::<Vec<_>>().join(" "), READ_CHARS).to_string()
}

/// What the reader is shown to say which box a note is for.
pub(crate) fn reader_input(note: &str) -> String {
    let asked = format!("A note:\n\"\"\"{}\"\"\"\nName the folder this person would keep it in: 1 to 3 words, exact.", one_line(note));
    reader_chat(&asked, "Folder")
}

/// The same for the smaller boxes inside `folder`: told only its name, and shown what else is in it.
pub(crate) fn reader_inputs_inside(folder: &str, others: &[String], note: &str) -> [String; 2] {
    let note = one_line(note);
    let list: Vec<String> = others.iter().map(|o| format!("- {o}")).collect();
    [
        format!(
            "A note from the folder \"{folder}\":\n\"\"\"{note}\"\"\"\nName the smaller folder inside \"{folder}\" this person would \
             keep it in: 1 to 3 words, exact."
        ),
        format!(
            "The folder \"{folder}\" holds these notes:\n{}\n\nOne of them:\n\"\"\"{note}\"\"\"\nThe folder is getting full. Name the \
             smaller folder inside \"{folder}\" for this note: 1 to 3 words, exact.",
            list.join("\n")
        ),
    ]
    .map(|asked| reader_chat(&asked, "Smaller folder"))
}

impl NoteReader {
    pub fn new(server_bin: PathBuf, model_path: &Path) -> Self {
        let ctx = READ_CTX.to_string();
        let args = [
            "-m",
            &model_path.to_string_lossy(),
            "--embedding",
            // The state after the last token, not an average over the note.
            "--pooling",
            "last",
            "-c",
            &ctx,
            "-b",
            &ctx,
            "-ub",
            &ctx,
            "-np",
            "1",
            "-ngl",
            "99",
        ];
        Self {
            server: LlamaServer::new(
                server_bin,
                args.map(str::to_string).to_vec(),
                crate::ai::GENERATIVE_PORT,
                "reading",
                Duration::from_mins(2),
            ),
            client: reqwest::Client::builder().timeout(Duration::from_mins(2)).build().expect("reqwest client"),
        }
    }

    /// The state after one input. The inner `Err` is one the server refuses for good.
    pub async fn read(&self, input: String) -> Result<Result<Vec<f32>, String>, String> {
        let base = self.server.endpoint().await?;
        self.server.touch().await;
        let begun = Instant::now();
        let answer = match post_embeddings(&self.client, &format!("{base}/v1/embeddings"), vec![input]).await {
            Ok(mut vs) => vs.pop().map(Ok).ok_or_else(|| "reading response was short".to_string())?,
            Err(EmbedFailure::TooLarge(e)) => Err(e),
            Err(EmbedFailure::Other(e)) => return Err(e),
        };
        tokio::time::sleep(begun.elapsed().mul_f32(READ_REST)).await;
        Ok(answer)
    }

    pub async fn shutdown(&self) {
        self.server.shutdown().await;
    }
}

/// What llama-server says when one input needs more tokens than its physical batch
/// (`EMBED_UBATCH`): "input (2646 tokens) is too large to process. increase the physical
/// batch size (current batch size: 2048)".
const TOO_LARGE_TO_PROCESS: &str = "too large to process";

enum EmbedFailure {
    /// The server refused an input as longer than its batch; a shorter cut can succeed.
    TooLarge(String),
    Other(String),
}

/// One `/v1/embeddings` request.
async fn post_embeddings(
    client: &reqwest::Client,
    url: &str,
    inputs: Vec<String>,
) -> Result<Vec<Vec<f32>>, EmbedFailure> {
    let body = serde_json::json!({ "input": inputs, "model": "embeddinggemma" });
    let resp = client
        .post(url)
        .json(&body)
        .send()
        .await
        .map_err(|e| EmbedFailure::Other(e.to_string()))?;
    if !resp.status().is_success() {
        // v0.20.3: carry the body, not just the code. llama-server says
        // exactly what went wrong ("input (3983 tokens) is too large to
        // process…") and dropping it is why a permanently-failing embed job
        // took a database dig to diagnose instead of reading one log line.
        let status = resp.status();
        let detail = resp.text().await.unwrap_or_default();
        let message = format!("llama-server /v1/embeddings returned {status}: {}", detail.trim());
        return Err(if detail.contains(TOO_LARGE_TO_PROCESS) {
            EmbedFailure::TooLarge(message)
        } else {
            EmbedFailure::Other(message)
        });
    }
    let val: serde_json::Value = resp.json().await.map_err(|e| EmbedFailure::Other(e.to_string()))?;
    let data = val
        .get("data")
        .and_then(|d| d.as_array())
        .ok_or_else(|| EmbedFailure::Other("bad embeddings response (no data[])".to_string()))?;
    let mut out = Vec::with_capacity(data.len());
    for item in data {
        let emb = item
            .get("embedding")
            .and_then(|e| e.as_array())
            .ok_or_else(|| EmbedFailure::Other("embeddings response item missing embedding[]".to_string()))?;
        out.push(emb.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect());
    }
    Ok(out)
}

/// Embed `texts` in batches of `EMBED_BATCH`, each cut to `EMBED_MAX_CHARS` and prefixed.
///
/// v0.39: **an input the server refuses as too large shrinks instead of failing.**
/// `EMBED_MAX_CHARS` assumes at least ~2 characters per token, and JSON, code or long
/// decimals tokenise at ~1.5: a drawing's scene JSON came to 2,646 tokens in 4000
/// characters and failed every attempt (2026-12-06). When a batch is refused that way,
/// its inputs are re-sent one at a time, and one that is still refused is re-sent with its
/// cut halved, down to `EMBED_MIN_CHARS`, before the refusal is returned. Any other
/// failure is returned at once, as before.
pub(crate) async fn embed_via(
    client: &reqwest::Client,
    url: &str,
    texts: &[String],
    prefix: &str,
) -> Result<Vec<Vec<f32>>, String> {
    embed_each_via(client, url, texts, prefix).await?.into_iter().collect()
}

/// [`embed_via`] with one outcome per input (fix round 1, review P2-9). An input still
/// refused as too large at `EMBED_MIN_CHARS` is that input's `Err`; the inputs around it
/// keep their vectors. Any other failure, even while recovering, is the whole call's `Err`:
/// it means the server is down or broken, not that one input is bad.
pub(crate) async fn embed_each_via(
    client: &reqwest::Client,
    url: &str,
    texts: &[String],
    prefix: &str,
) -> Result<Vec<Result<Vec<f32>, String>>, String> {
    let mut out = Vec::with_capacity(texts.len());
    for chunk in texts.chunks(config::EMBED_BATCH) {
        let inputs: Vec<String> = chunk
            .iter()
            .map(|t| format!("{prefix}{}", truncate_chars(t, config::EMBED_MAX_CHARS)))
            .collect();
        match post_embeddings(client, url, inputs).await {
            Ok(vs) => out.extend(vs.into_iter().map(Ok)),
            Err(EmbedFailure::Other(e)) => return Err(e),
            Err(EmbedFailure::TooLarge(_)) => {
                for t in chunk {
                    out.push(embed_one_shrinking(client, url, t, prefix).await?);
                }
            }
        }
    }
    Ok(out)
}

/// One input, cut shorter each time the server refuses it as too large. The inner `Err` is
/// a refusal at the floor (this input's failure); the outer one any other failure.
async fn embed_one_shrinking(
    client: &reqwest::Client,
    url: &str,
    text: &str,
    prefix: &str,
) -> Result<Result<Vec<f32>, String>, String> {
    let mut cut = config::EMBED_MAX_CHARS;
    loop {
        let input = truncate_chars(text, cut);
        match post_embeddings(client, url, vec![format!("{prefix}{input}")]).await {
            Ok(mut vs) => return vs.pop().map(Ok).ok_or_else(|| "embedding response was short".to_string()),
            Err(EmbedFailure::Other(e)) => return Err(e),
            Err(EmbedFailure::TooLarge(e)) => {
                let sent = input.chars().count();
                if sent <= config::EMBED_MIN_CHARS {
                    return Ok(Err(e));
                }
                cut = (sent / 2).max(config::EMBED_MIN_CHARS);
            }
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
        let builder = ort::session::Session::builder().map_err(|e| e.to_string())?;
        // macOS runs the model on the processor, where ONNX Runtime 1.24 fails to load a 16-bit
        // model: this one fusion looks for a node an earlier pass renamed. Without it the vectors
        // match the unoptimised model's (cosine 0.99999 on 60 pictures, 2026-12-25).
        #[cfg(target_os = "macos")]
        let builder = builder.with_disabled_optimizers("SimplifiedLayerNormFusion").map_err(|e| e.to_string())?;
        let mut builder = builder;
        let session = builder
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

    /// The real model, which is too large to commit: name it in `SIGLIP2_MODEL` and run with
    /// `-- --ignored`. On a Mac it failed to load at all until one ONNX Runtime fusion was off.
    #[test]
    #[ignore = "needs the downloaded image model"]
    fn macos_the_image_model_loads_and_tells_pictures_apart() {
        let embedder = ImageEmbedder::new(PathBuf::from(std::env::var("SIGLIP2_MODEL").expect("SIGLIP2_MODEL")));
        let picture = |f: fn(u32, u32) -> [u8; 3]| {
            let mut png = std::io::Cursor::new(Vec::new());
            image::RgbImage::from_fn(256, 256, |x, y| image::Rgb(f(x, y))).write_to(&mut png, image::ImageFormat::Png).unwrap();
            png.into_inner()
        };
        let stripes = picture(|x, _| if x / 16 % 2 == 0 { [250, 20, 20] } else { [255, 255, 255] });
        let sky = picture(|_, y| [90, 140, 255 - (y / 2) as u8]);
        let v = embedder.embed(&[stripes.clone(), stripes, sky]).unwrap();
        let dot = |a: &[f32], b: &[f32]| a.iter().zip(b).map(|(x, y)| x * y).sum::<f32>();
        let cosine = |a: &[f32], b: &[f32]| dot(a, b) / (dot(a, a).sqrt() * dot(b, b).sqrt());
        assert_eq!(v[0].len(), 768);
        assert!(cosine(&v[0], &v[1]) > 0.9999);
        assert!(cosine(&v[0], &v[2]) < 0.9, "different pictures, different vectors");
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

    /// A stand-in for llama-server's `/v1/embeddings` that refuses, with its real 500 and
    /// wording, any request holding an input longer than `limit` characters, and answers
    /// every other input with a one-number "embedding": its length. Records the length of
    /// every input of every request.
    async fn stub_embedder(limit: usize, refusal: &'static str) -> (String, std::sync::Arc<std::sync::Mutex<Vec<Vec<usize>>>>) {
        use axum::{http::StatusCode, response::IntoResponse, routing::post, Json, Router};
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Vec<usize>>::new()));
        let log = seen.clone();
        let app = Router::new().route(
            "/v1/embeddings",
            post(move |Json(body): Json<serde_json::Value>| {
                let log = log.clone();
                async move {
                    let lens: Vec<usize> = body["input"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|s| s.as_str().unwrap().chars().count())
                        .collect();
                    log.lock().unwrap().push(lens.clone());
                    if let Some(too_long) = lens.iter().find(|&&n| n > limit) {
                        let msg = refusal.replace("{n}", &(too_long * 2 / 3).to_string());
                        return (StatusCode::INTERNAL_SERVER_ERROR, msg).into_response();
                    }
                    let data: Vec<serde_json::Value> =
                        lens.iter().map(|n| serde_json::json!({ "embedding": [*n as f64] })).collect();
                    Json(serde_json::json!({ "data": data })).into_response()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{addr}/v1/embeddings"), seen)
    }

    const REFUSAL: &str = r#"{"error":{"code":500,"message":"input ({n} tokens) is too large to process. increase the physical batch size (current batch size: 2048)","type":"server_error"}}"#;

    /// v0.39: a batch refused as too large is re-sent one input at a time, and the input
    /// that is still refused is cut in half until it fits — the other inputs keep their
    /// full text and every input keeps its place in the answer.
    #[tokio::test]
    async fn v0_39_an_oversized_input_shrinks_instead_of_failing() {
        let prefix = "p: ";
        let (url, seen) = stub_embedder(1500, REFUSAL).await;
        let client = reqwest::Client::new();
        let texts = vec!["a".repeat(100), "b".repeat(5000), "c".repeat(200)];
        let vs = embed_via(&client, &url, &texts, prefix).await.expect("the oversized input shrinks and succeeds");
        let p = prefix.len();
        assert_eq!(
            vs,
            vec![vec![(100 + p) as f32], vec![(1000 + p) as f32], vec![(200 + p) as f32]],
            "in order; only the long one was cut (4000 -> 2000 -> 1000)"
        );
        let requests = seen.lock().unwrap().clone();
        assert_eq!(
            requests,
            vec![
                vec![100 + p, 4000 + p, 200 + p], // the batch, refused
                vec![100 + p],
                vec![4000 + p],
                vec![2000 + p],
                vec![1000 + p],
                vec![200 + p],
            ]
        );
    }

    /// Below `EMBED_MIN_CHARS` there is nothing left to try: the server's own refusal is
    /// the job's error, as before.
    #[tokio::test]
    async fn v0_39_the_shrinking_stops_at_the_floor() {
        let (url, seen) = stub_embedder(300, REFUSAL).await;
        let client = reqwest::Client::new();
        let err = embed_via(&client, &url, &["x".repeat(9000)], "").await.unwrap_err();
        assert!(err.contains("returned 500") && err.contains("too large to process"), "{err}");
        let lens: Vec<usize> = seen.lock().unwrap().iter().map(|r| r[0]).collect();
        assert_eq!(lens, vec![4000, 4000, 2000, 1000, config::EMBED_MIN_CHARS]);
    }

    /// Fix round 1 (review P2-9): a refusal at the floor is that input's failure only; the
    /// inputs on either side of it keep their vectors.
    #[tokio::test]
    async fn v0_39_a_refused_input_fails_alone() {
        let (url, _) = stub_embedder(300, REFUSAL).await;
        let client = reqwest::Client::new();
        let texts = vec!["a".repeat(50), "b".repeat(9000), "c".repeat(60)];
        let outcomes = embed_each_via(&client, &url, &texts, "").await.expect("the call as a whole succeeds");
        assert_eq!(outcomes.len(), 3);
        assert_eq!(outcomes[0].as_ref().unwrap(), &vec![50.0]);
        assert!(outcomes[1].as_ref().unwrap_err().contains("too large to process"));
        assert_eq!(outcomes[2].as_ref().unwrap(), &vec![60.0]);
        // The all-or-nothing form still reports the refusal.
        assert!(embed_via(&client, &url, &texts, "").await.is_err());
    }

    /// Any other failure is returned at once, with no retries.
    #[tokio::test]
    async fn v0_39_other_failures_are_not_retried() {
        let (url, seen) = stub_embedder(10, "model crashed").await;
        let client = reqwest::Client::new();
        let err = embed_via(&client, &url, &["y".repeat(50)], "").await.unwrap_err();
        assert!(err.contains("model crashed"), "{err}");
        assert_eq!(seen.lock().unwrap().len(), 1);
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
