//! v0.40: the speech engine for Hindi memos.
//!
//! Whisper turbo misspells fast spoken Hindi ("thak gaya" as "thakya"); the phone's engine
//! (transcribe.cpp) reads the same recording correctly. This runs that engine on the desktop as
//! `speech-server` (`apps/desktop/native/speech-server`), under the same supervisor as
//! whisper-server, with SraVaani 1.5. Whisper still picks the memo's language, still writes every
//! other language, and writes Hindi whenever this engine is off or fails.
//!
//! **On when both of its files are there** ([`files`]): the engine, which ships with the app in two
//! builds ([`pick_server`]), and the model, a download in a slot of its own (`Slot::HindiSpeech`).
//! Whether the model is offered at all follows from the languages the user speaks
//! (`ai::speech_models`); once it is installed, every memo in Hindi goes to it. [`files`] is asked
//! again before every memo, so installing or deleting the model needs no restart. The two
//! environment variables below each replace one of the files, for tests.

use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::AppHandle;
use tauri::Manager;

use crate::ai::slots::Slot;
use crate::models_host::supervisor::{LlamaServer, ReadyProbe};
use crate::sync::config;

/// The build for processors with AVX2, FMA, F16C and BMI2, and the one for every other 64-bit PC.
const SERVER_AVX2: &str = "speech-server-avx2.exe";
const SERVER_X64: &str = "speech-server-x64.exe";

/// Overrides the speech-server the app would pick.
pub const SERVER_VAR: &str = "TESSERACT_HINDI_SPEECH_SERVER";
/// Overrides the downloaded model.
pub const MODEL_VAR: &str = "TESSERACT_HINDI_SPEECH_MODEL";
/// Preferred port, as `config::WHISPER_PORT`.
const PORT: u16 = 51759;

/// The engine reads a recording in one pass, so its memory grows with the length: a 13-minute memo
/// took 4.1 GB and a 28-minute one was stopped at 7.9 GB (2026-12-22). Longer memos are cut into
/// pieces of at most this many seconds, at the quietest moment of the last half of each, until
/// [`MAX_WHOLE_SECS`] or less is left.
///
/// Twenty, because the model skips words in a longer stretch when the voice changes: on Hindi clips
/// of many speakers joined together it left out 20 % of the words at 120 s and 7 % at 20 s. With one
/// speaker the length made no difference (18 to 19 % wrong from 10 s to 120 s, 2026-12-23).
const MAX_PIECE_SECS: usize = 20;
/// A stretch of at most this many seconds is never cut: up to there the model did as well on the
/// whole (26.4 % wrong against 26.9 % cut, 33 recordings of 20 to 30 s, 2026-12-23), and a cut
/// that is not needed can only cost a word.
const MAX_WHOLE_SECS: usize = 30;
/// The stretch that must be quiet to cut in, longer than the gap inside a word.
const QUIET_MS: usize = 300;
const QUIET_STEP_MS: usize = 50;
/// More than this share of a piece's letters in a script that is neither Hindi's nor English's is a
/// wrong answer. Not zero: Whisper rewriting two good minutes costs more than one odd word.
const MAX_OTHER_SCRIPT: f32 = 0.05;

/// Why a piece has no text from the engine.
#[derive(Debug, PartialEq)]
pub enum EngineError {
    /// The server did not start or did not answer: asking again for the next piece is pointless.
    Down(String),
    /// This piece failed; the engine itself works.
    Piece(String),
}

/// Where a recording is cut: consecutive ranges covering every sample once.
pub fn pieces(samples: &[f32], rate: u32) -> Vec<Range<usize>> {
    let rate = rate as usize;
    if rate == 0 {
        return std::iter::once(0..samples.len()).collect();
    }
    let (max, step) = (MAX_PIECE_SECS * rate, (QUIET_STEP_MS * rate / 1000).max(1));
    let window = QUIET_MS / QUIET_STEP_MS;
    let mut out = Vec::new();
    let mut start = 0;
    while samples.len() - start > MAX_WHOLE_SECS * rate {
        let from = start + max / 2;
        let to = start + max;
        let energy: Vec<f32> =
            samples[from..to].chunks_exact(step).map(|c| c.iter().map(|s| s * s).sum::<f32>()).collect();
        // The quietest window; the latest of equally quiet ones, so pieces stay long.
        let quietest = energy
            .windows(window)
            .map(|w| w.iter().sum::<f32>())
            .enumerate()
            .fold((0, f32::INFINITY), |best, (i, e)| if e <= best.1 { (i, e) } else { best })
            .0;
        let cut = from + (quietest + window / 2) * step;
        out.push(start..cut);
        start = cut;
    }
    out.push(start..samples.len());
    out
}

/// One memo from the replies of its pieces, in order: each piece's start in seconds and its
/// whisper-shaped reply. Lines keep their place in the whole recording.
pub fn join_replies(parts: &[(f64, String)]) -> Result<String, String> {
    let mut texts: Vec<String> = Vec::new();
    let mut segments: Vec<serde_json::Value> = Vec::new();
    for (offset, body) in parts {
        let text = crate::ai::transcribe::parse_transcript(body)?;
        if !text.is_empty() {
            texts.push(text);
        }
        for s in crate::ai::transcribe::parse_segments(body) {
            segments.push(serde_json::json!({
                "text": s.text,
                "start": offset + s.start_ms as f64 / 1000.0,
                "end": offset + s.end_ms as f64 / 1000.0,
            }));
        }
    }
    Ok(serde_json::json!({ "text": texts.join(" "), "segments": segments }).to_string())
}

/// What the engine runs: the server and the model it loads.
#[derive(Clone, Debug, PartialEq)]
pub struct EngineFiles {
    pub server: PathBuf,
    pub model: PathBuf,
}

pub struct HindiEngine {
    files: EngineFiles,
    server: LlamaServer,
    client: reqwest::Client,
}

/// Nemotron reads mixed Hindi and English better when it is not told the language (the phone sends
/// it none either); the other models are told.
fn engine_args(model: &Path) -> Vec<String> {
    let mut args = vec!["-m".to_string(), model.to_string_lossy().into_owned()];
    let name = model.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    if name.contains("nemotron") {
        args.push("--no-hint".into());
    }
    args
}

/// Whether this processor runs the AVX2 build. The four features are what that build is compiled
/// with; a processor missing one would stop it with an illegal instruction.
fn has_avx2() -> bool {
    #[cfg(target_arch = "x86_64")]
    {
        is_x86_feature_detected!("avx2")
            && is_x86_feature_detected!("fma")
            && is_x86_feature_detected!("f16c")
            && is_x86_feature_detected!("bmi2")
    }
    #[cfg(not(target_arch = "x86_64"))]
    false
}

/// The build to run from the first of `dirs` that has it: the AVX2 one where the processor can,
/// else the plain one. `None` when neither shipped (a Mac, a dev build without the engine).
fn pick_server(dirs: &[PathBuf], avx2: bool) -> Option<PathBuf> {
    let names: &[&str] = if avx2 { &[SERVER_AVX2, SERVER_X64] } else { &[SERVER_X64] };
    names.iter().flat_map(|n| dirs.iter().map(move |d| d.join(n))).find(|p| p.is_file())
}

/// Where the engine can be. The bundle config lists `resources/bin/*`, and Tauri keeps that path
/// under the resource folder, so an installed app has it in `resources/bin`, not in `bin`. The
/// last entry is a dev run from `src-tauri`.
fn server_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let bin = Path::new("resources").join("bin");
    app.path().resource_dir().map(|r| r.join(&bin)).into_iter().chain([bin.clone()]).collect()
}

fn env_path(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).map(PathBuf::from)
}

/// The speech-server this app would run, or `None` when the engine cannot run here.
pub fn server_path(app: &AppHandle) -> Option<PathBuf> {
    env_path(SERVER_VAR)
        .or_else(|| pick_server(&server_dirs(app), has_avx2()))
        .filter(|p| p.is_file())
}

/// The files the engine runs right now, or `None` for "Whisper writes Hindi".
pub fn files(app: &AppHandle) -> Option<EngineFiles> {
    let installed = || {
        let spec = crate::ai::installed_model(app, Slot::HindiSpeech)?;
        Some(crate::ai::slot_dir(app, Slot::HindiSpeech).ok()?.join(spec.files.first()?.filename))
    };
    choose_files(server_path(app), env_path(MODEL_VAR), installed)
}

/// [`files`] without the app. A model named by the environment comes before the installed one.
fn choose_files(
    server: Option<PathBuf>,
    env_model: Option<PathBuf>,
    installed: impl FnOnce() -> Option<PathBuf>,
) -> Option<EngineFiles> {
    let server = server.filter(|p| p.is_file())?;
    let model = env_model.or_else(installed)?;
    model.is_file().then_some(EngineFiles { server, model })
}

impl HindiEngine {
    /// Nothing starts here: the server is started by the first piece it is given.
    pub fn new(files: EngineFiles) -> Self {
        eprintln!("[hindi-engine] Hindi memos use {}", files.model.display());
        Self {
            server: LlamaServer::with_probe(
                files.server.clone(),
                engine_args(&files.model),
                PORT,
                "Hindi transcription",
                Duration::from_millis(config::WHISPER_READY_TIMEOUT_MS),
                ReadyProbe { path: "/", accept_any_status: false },
            )
            .in_the_background(),
            client: reqwest::Client::builder()
                .timeout(Duration::from_millis(config::WHISPER_REQUEST_TIMEOUT_MS))
                .build()
                .expect("reqwest client"),
            files,
        }
    }

    pub fn files(&self) -> &EngineFiles {
        &self.files
    }

    /// One piece in Hindi, as a reply `transcribe::parse_transcript` and `parse_segments` read.
    pub async fn infer(&self, pcm: &crate::ai::audio::Pcm) -> Result<String, EngineError> {
        if pcm.samples.is_empty() {
            return Err(EngineError::Piece("the recording decoded to no audio".to_string()));
        }
        let base = self.server.endpoint().await.map_err(EngineError::Down)?;
        self.server.touch().await;
        let part = reqwest::multipart::Part::bytes(crate::ai::audio::to_wav_16bit_mono(pcm))
            .file_name("audio.wav")
            .mime_str("audio/wav")
            .map_err(|e| EngineError::Piece(e.to_string()))?;
        let form = reqwest::multipart::Form::new().part("file", part).text("language", "hi");
        let reply = self
            .client
            .post(format!("{base}/inference"))
            .multipart(form)
            .send()
            .await
            .map_err(|e| EngineError::Down(format!("speech-server /inference failed: {e}")))?;
        let body = reply
            .text()
            .await
            .map_err(|e| EngineError::Down(format!("could not read speech-server's reply: {e}")))?;
        whisper_shape(&body).map_err(EngineError::Piece)
    }

    pub async fn kill_if_idle(&self) {
        self.server.kill_if_idle(Duration::from_millis(config::IDLE_KILL_MS)).await;
    }

    pub async fn shutdown(&self) {
        self.server.shutdown().await;
    }
}

/// Stop a `speech-server` an earlier run left behind (`supervisor::sweep_orphans`): both builds,
/// because the one that ran is not always the one picked now. At startup only.
pub fn sweep_leftovers(app: &AppHandle) {
    for server in sweep_targets(&server_dirs(app), env_path(SERVER_VAR)) {
        let killed = crate::models_host::supervisor::sweep_orphans(&server);
        if killed > 0 {
            eprintln!("[tesseract] reaped {killed} orphaned speech-server process(es)");
        }
    }
}

fn sweep_targets(dirs: &[PathBuf], env_server: Option<PathBuf>) -> Vec<PathBuf> {
    dirs.iter()
        .flat_map(|d| [d.join(SERVER_AVX2), d.join(SERVER_X64)])
        .chain(env_server)
        .filter(|p| p.is_file())
        .collect()
}

/// `tcpp::run`'s JSON (`tcpp_core.h`) in whisper-server's `verbose_json` shape. An error, so that
/// Whisper writes the piece instead: a decode that stopped early (`partial`), and text partly in a
/// script that is neither Hindi's nor English's (SraVaani 1.5 wrote Urdu on 2 of 669 clips, one of
/// them only for a few words).
fn whisper_shape(reply: &str) -> Result<String, String> {
    let val: serde_json::Value =
        serde_json::from_str(reply).map_err(|e| format!("speech-server's reply was not JSON: {e}"))?;
    if let Some(e) = val.get("error").and_then(|e| e.as_str()) {
        return Err(format!("speech-server reported: {e}"));
    }
    if let Some(why) = val.get("partial").and_then(|p| p.as_str()) {
        return Err(format!("speech-server stopped early: {why}"));
    }
    let text = val.get("transcript").and_then(|t| t.as_str()).ok_or("speech-server's reply had no transcript in it")?;
    if crate::ai::scripts::other_script_share(text, &["hi", "en"]) > MAX_OTHER_SCRIPT {
        return Err("speech-server answered in the wrong script".to_string());
    }
    let segments: Vec<serde_json::Value> = val
        .get("segments")
        .and_then(|s| s.as_array())
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .map(|s| {
            let secs = |k: &str| s.get(k).and_then(|v| v.as_f64()).map(|ms| ms / 1000.0);
            serde_json::json!({ "text": s.get("text"), "start": secs("t0Ms"), "end": secs("t1Ms") })
        })
        .collect();
    Ok(serde_json::json!({ "text": text, "segments": segments }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::transcribe::{parse_segments, parse_transcript};

    #[test]
    fn hindi_engine_reply_reads_like_whisper_servers() {
        let body = whisper_shape(
            r#"{"transcript":"मैं थक गया हूँ","segments":[{"text":"मैं थक","t0Ms":480,"t1Ms":1520},{"text":"गया हूँ","t0Ms":1520,"t1Ms":4600}],"partial":null}"#,
        )
        .unwrap();
        assert_eq!(parse_transcript(&body).unwrap(), "मैं थक गया हूँ");
        let segs = parse_segments(&body);
        assert_eq!(segs.iter().map(|s| (s.start_ms, s.end_ms)).collect::<Vec<_>>(), [(480, 1520), (1520, 4600)]);
    }

    #[test]
    fn hindi_engine_silence_is_an_empty_transcript_not_an_error() {
        let body = whisper_shape(r#"{"transcript":"","segments":[],"partial":null}"#).unwrap();
        assert_eq!(parse_transcript(&body).unwrap(), "");
    }

    #[test]
    fn hindi_engine_errors_and_early_stops_are_errors() {
        assert!(whisper_shape(r#"{"error":"bad WAV","code":"bad_audio"}"#).unwrap_err().contains("bad WAV"));
        assert!(whisper_shape(r#"{"transcript":"मैं","segments":[],"partial":"truncated"}"#).unwrap_err().contains("truncated"));
        assert!(whisper_shape("oops").is_err());
    }

    #[test]
    fn v0_40_another_script_is_an_error_but_english_words_are_not() {
        let said = |t: &str| whisper_shape(&serde_json::json!({ "transcript": t, "segments": [] }).to_string());
        assert!(said("اب ہم آؤٹ پٹ دیکھ سکتے ہیں").unwrap_err().contains("wrong script"));
        assert!(said("मैं आज बहुत थक گیا ہوں").unwrap_err().contains("wrong script"), "a few words are enough");
        assert!(said("so this is a test memo जो मैं record कर रहा हूँ").is_ok());
        let long = "मैं आज बहुत थक गया हूँ ".repeat(20);
        assert!(said(&format!("{long} گیا")).is_ok(), "one odd word in a long piece is not");
    }

    const RATE: u32 = 1000;

    /// `secs` of loud sound with silence at each `(from, to)`, in milliseconds (one sample each).
    fn sound(secs: usize, quiet: &[(usize, usize)]) -> Vec<f32> {
        let mut v = vec![0.5; secs * RATE as usize];
        for &(from, to) in quiet {
            v[from..to].fill(0.0);
        }
        v
    }

    #[test]
    fn v0_40_a_memo_of_thirty_seconds_is_one_piece() {
        assert_eq!(pieces(&sound(30, &[]), RATE), std::slice::from_ref(&(0..30_000)));
        assert_eq!(pieces(&[], RATE), std::slice::from_ref(&(0..0)));
        assert_eq!(pieces(&[0.5; 9], 0), std::slice::from_ref(&(0..9)), "no sample rate: never loops");
    }

    #[test]
    fn v0_40_a_long_memo_is_cut_in_its_pauses() {
        // Pauses at 5 s (too early to use), 15 s and 30 s; the last 20 s stay whole.
        let v = sound(50, &[(5_000, 5_600), (15_000, 15_600), (30_000, 30_600)]);
        let cuts = pieces(&v, RATE);
        assert_eq!(cuts.len(), 3, "{cuts:?}");
        assert!((15_000..=15_600).contains(&cuts[0].end), "{cuts:?}");
        assert!((30_000..=30_600).contains(&cuts[1].end), "{cuts:?}");
    }

    #[test]
    fn v0_40_pieces_cover_every_sample_once_and_stay_in_bounds() {
        for secs in [31, 32, 41, 49, 121, 600, 1710] {
            let v = sound(secs, &[]);
            let cuts = pieces(&v, RATE);
            assert_eq!((cuts[0].start, cuts.last().unwrap().end), (0, v.len()), "{secs}");
            assert!(cuts.windows(2).all(|w| w[0].end == w[1].start), "{secs}: {cuts:?}");
            assert!(cuts.len() > 1 && cuts.iter().all(|c| c.len() >= MAX_PIECE_SECS * 500), "{secs}: {cuts:?}");
            let (last, rest) = cuts.split_last().unwrap();
            assert!(last.len() <= MAX_WHOLE_SECS * 1000 && rest.iter().all(|c| c.len() <= MAX_PIECE_SECS * 1000), "{secs}: {cuts:?}");
        }
    }

    #[test]
    fn v0_40_joined_pieces_keep_their_words_and_times() {
        let part = |t: &str, a: f64, b: f64| serde_json::json!({ "text": t, "segments": [{ "text": t, "start": a, "end": b }] }).to_string();
        let silent = serde_json::json!({ "text": "", "segments": [] }).to_string();
        let body = join_replies(&[(0.0, part("मैं थक", 0.5, 3.0)), (100.5, silent), (200.25, part("गया हूँ", 1.0, 2.0))]).unwrap();
        assert_eq!(parse_transcript(&body).unwrap(), "मैं थक गया हूँ");
        assert_eq!(parse_segments(&body).iter().map(|s| (s.start_ms, s.end_ms)).collect::<Vec<_>>(), [(500, 3000), (201_250, 202_250)]);
    }

    /// A temporary folder, deleted when the test lets go of it.
    struct Folder(PathBuf);

    impl std::ops::Deref for Folder {
        type Target = PathBuf;
        fn deref(&self) -> &PathBuf {
            &self.0
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    /// A folder of its own holding these (empty) files, by path below it.
    fn folder(files: &[&str]) -> Folder {
        let root = std::env::temp_dir().join(format!("tesseract_hindi_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&root).unwrap();
        for f in files {
            let p = root.join(f);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(p, b"").unwrap();
        }
        Folder(root)
    }

    /// Below normal priority, and still without a console window; the other servers as before.
    #[test]
    fn v0_40_the_engine_gives_way_to_the_programs_in_use() {
        let engine = HindiEngine::new(EngineFiles { server: "s.exe".into(), model: "m.gguf".into() });
        assert_eq!(engine.server.creation_flags(), 0x0800_4000);
        let other = LlamaServer::new("l.exe".into(), vec![], 1, "x", Duration::ZERO);
        assert_eq!(other.creation_flags(), 0x0800_0000);
    }

    #[test]
    fn v0_40_the_avx2_build_runs_only_where_the_processor_can() {
        let both = folder(&[SERVER_AVX2, SERVER_X64]);
        let plain = folder(&[SERVER_X64]);
        let fast = folder(&[SERVER_AVX2]);
        let pick = |dirs: &[&Folder], avx2| pick_server(&dirs.iter().map(|d| d.to_path_buf()).collect::<Vec<_>>(), avx2);
        assert_eq!(pick(&[&both], true), Some(both.join(SERVER_AVX2)));
        assert_eq!(pick(&[&both], false), Some(both.join(SERVER_X64)));
        assert_eq!(pick(&[&plain], true), Some(plain.join(SERVER_X64)), "the AVX2 build is missing");
        assert_eq!(pick(&[&fast], false), None, "never a build this processor cannot run");
        assert_eq!(pick(&[&plain, &fast], true), Some(fast.join(SERVER_AVX2)), "the better build, wherever it is");
        assert_eq!(pick(&[&folder(&[])], true), None);
    }

    #[test]
    fn v0_40_the_engine_is_off_unless_both_files_are_there() {
        let dir = folder(&["server.exe", "model.gguf", "other.gguf"]);
        let path = |f: &str| Some(dir.join(f));
        let model = |server, env, installed: Option<PathBuf>| {
            choose_files(server, env, || installed).map(|f| f.model)
        };
        assert_eq!(model(path("server.exe"), None, path("model.gguf")), path("model.gguf"));
        assert_eq!(model(None, None, path("model.gguf")), None, "no engine shipped");
        assert_eq!(model(path("gone.exe"), None, path("model.gguf")), None);
        assert_eq!(model(path("server.exe"), None, None), None, "not downloaded yet");
        assert_eq!(model(path("server.exe"), None, path("gone.gguf")), None);
        assert_eq!(model(path("server.exe"), path("other.gguf"), path("model.gguf")), path("other.gguf"));
        assert_eq!(model(path("server.exe"), path("gone.gguf"), path("model.gguf")), None, "a wrong override is not hidden");
    }

    #[test]
    fn v0_40_both_builds_are_swept_at_launch() {
        let dir = folder(&[SERVER_AVX2, SERVER_X64, "mine.exe"]);
        let swept = sweep_targets(&[dir.to_path_buf(), dir.join("nowhere")], Some(dir.join("mine.exe")));
        assert_eq!(swept, [dir.join(SERVER_AVX2), dir.join(SERVER_X64), dir.join("mine.exe")]);
    }

    /// The transcriber takes a model that arrives while it runs, and lets go of one that is deleted.
    #[tokio::test]
    async fn v0_40_the_transcriber_follows_the_installed_model() {
        let mut t = crate::ai::transcribe::Transcriber::new("whisper".into(), "whisper.bin".into());
        assert_eq!(t.hindi_files(), None, "Whisper writes Hindi until the model is there");
        let files = |m: &str| EngineFiles { server: "speech-server".into(), model: m.into() };
        t.use_hindi_engine(Some(files("a.gguf"))).await;
        assert_eq!(t.hindi_files(), Some(&files("a.gguf")));
        t.use_hindi_engine(Some(files("b.gguf"))).await;
        assert_eq!(t.hindi_files(), Some(&files("b.gguf")), "the AI folder moved");
        t.use_hindi_engine(None).await;
        assert_eq!(t.hindi_files(), None);
    }

    /// Both places that run memos ask for the engine again before each one; the transcriber lives as
    /// long as the app, so anywhere that didn't would keep the model it started with.
    #[test]
    fn v0_40_every_memo_asks_which_model_writes_hindi() {
        let ask = "t.use_hindi_engine(crate::ai::hindi_engine::files(app)).await;";
        for (name, src) in [("jobs", include_str!("../jobs/mod.rs")), ("memo_timings", include_str!("../memo_timings.rs"))] {
            let asked = src.find(ask).unwrap_or_else(|| panic!("{name} does not ask"));
            let used = src[asked..].find(".transcribe_memo(").or_else(|| src[asked..].find(".transcribe_timed("));
            assert!(used.is_some(), "{name} asks after the memo is decoded");
        }
    }

    /// Deleting one speech model leaves the other, and a move of the AI folder takes both.
    #[test]
    fn v0_40_whisper_and_the_hindi_model_are_deleted_apart_and_moved_together() {
        use crate::ai::download::remove_model_files;
        use crate::ai::slots::models_for;
        let file = |slot: Slot| Path::new("models").join(slot.dir_name()).join(models_for(slot)[0].files[0].filename);
        let (whisper, hindi) = (file(Slot::Audio), file(Slot::HindiSpeech));
        for (gone, slot, stays) in [(&whisper, Slot::Audio, &hindi), (&hindi, Slot::HindiSpeech, &whisper)] {
            let root = folder(&[whisper.to_str().unwrap(), hindi.to_str().unwrap()]);
            let moved = folder(&[]);
            remove_model_files(&root.join("models").join(slot.dir_name()), &models_for(slot)[0]);
            assert!(!root.join(gone).exists() && root.join(stays).exists());
            crate::vault::move_ai_tree(&root, &moved).unwrap();
            assert!(moved.join(stays).exists() && !root.join(stays).exists());
        }
    }

    #[test]
    fn hindi_engine_tells_every_model_but_nemotron_the_language() {
        assert_eq!(engine_args(Path::new("/m/sravaani-q8.gguf")), ["-m", "/m/sravaani-q8.gguf"]);
        assert_eq!(engine_args(Path::new("/m/Nemotron-Q8.gguf")).last().unwrap(), "--no-hint");
    }
}
