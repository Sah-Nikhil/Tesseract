//! Trial: a second speech engine for Hindi memos (2026-12-22, the user's request).
//!
//! Whisper turbo misspells fast spoken Hindi ("thak gaya" as "thakya"); the phone's engine
//! (transcribe.cpp) reads the same recording correctly. This runs that engine on the desktop as
//! `speech-server` (`apps/desktop/native/speech-server`), under the same supervisor as
//! whisper-server. Whisper still picks the memo's language and still writes every other language.
//!
//! **Off unless both environment variables below are set**, so an installed app is unchanged. No
//! model has been chosen yet; choosing one brings the download, the setting and the ADR.

use std::ops::Range;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::models_host::supervisor::{LlamaServer, ReadyProbe};
use crate::sync::config;

/// Path of `speech-server.exe`.
pub const SERVER_VAR: &str = "TESSERACT_HINDI_SPEECH_SERVER";
/// Path of the GGUF model it loads.
pub const MODEL_VAR: &str = "TESSERACT_HINDI_SPEECH_MODEL";
/// Preferred port, as `config::WHISPER_PORT`.
const PORT: u16 = 51759;

/// The engine reads a recording in one pass, so its memory grows with the length: a 13-minute memo
/// took 4.1 GB and a 28-minute one was stopped at 7.9 GB (2026-12-22). Longer memos are cut into
/// pieces of at most this many seconds, at the quietest moment of the last half of each.
const MAX_PIECE_SECS: usize = 120;
/// The stretch that must be quiet to cut in, longer than the gap inside a word.
const QUIET_MS: usize = 300;
const QUIET_STEP_MS: usize = 50;
/// More than this share of a piece's letters in a script that is neither Hindi's nor English's is a
/// wrong answer. Not zero: Whisper rewriting two good minutes costs more than one odd word.
const MAX_OTHER_SCRIPT: f32 = 0.05;
/// No piece shorter than this is left at the end.
const MIN_LAST_PIECE_SECS: usize = 10;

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
    while samples.len() - start > max {
        let from = start + max / 2;
        let to = (start + max).min(samples.len() - MIN_LAST_PIECE_SECS * rate);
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

pub struct HindiEngine {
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

/// Both paths, when both are set and both files exist.
fn configured(var: impl Fn(&str) -> Option<String>) -> Option<(PathBuf, PathBuf)> {
    let server = PathBuf::from(var(SERVER_VAR)?);
    let model = PathBuf::from(var(MODEL_VAR)?);
    if server.is_file() && model.is_file() {
        return Some((server, model));
    }
    eprintln!("[hindi-engine] off: {} or {} is missing", server.display(), model.display());
    None
}

impl HindiEngine {
    pub fn from_env() -> Option<Self> {
        let (server, model) = configured(|k| std::env::var(k).ok())?;
        eprintln!("[hindi-engine] Hindi memos use {}", model.display());
        Some(Self {
            server: LlamaServer::with_probe(
                server,
                engine_args(&model),
                PORT,
                "Hindi transcription",
                Duration::from_millis(config::WHISPER_READY_TIMEOUT_MS),
                ReadyProbe { path: "/", accept_any_status: false },
            ),
            client: reqwest::Client::builder()
                .timeout(Duration::from_millis(config::WHISPER_REQUEST_TIMEOUT_MS))
                .build()
                .expect("reqwest client"),
        })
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

/// Stop a `speech-server` an earlier run left behind (`supervisor::sweep_orphans`). At startup only.
pub fn sweep_leftovers() -> usize {
    configured(|k| std::env::var(k).ok()).map_or(0, |(server, _)| crate::models_host::supervisor::sweep_orphans(&server))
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
    fn v0_40_a_memo_of_two_minutes_is_one_piece() {
        assert_eq!(pieces(&sound(120, &[]), RATE), [0..120_000]);
        assert_eq!(pieces(&[], RATE), [0..0]);
        assert_eq!(pieces(&[0.5; 9], 0), [0..9], "no sample rate: never loops");
    }

    #[test]
    fn v0_40_a_long_memo_is_cut_in_its_pauses() {
        // Pauses at 40 s (too early to use), 90 s and 170 s.
        let v = sound(250, &[(40_000, 40_600), (90_000, 90_600), (170_000, 170_600)]);
        let cuts = pieces(&v, RATE);
        assert_eq!(cuts.len(), 3, "{cuts:?}");
        assert!((90_000..=90_600).contains(&cuts[0].end), "{cuts:?}");
        assert!((170_000..=170_600).contains(&cuts[1].end), "{cuts:?}");
    }

    #[test]
    fn v0_40_pieces_cover_every_sample_once_and_stay_in_bounds() {
        for secs in [121, 125, 130, 239, 241, 600, 1710] {
            let v = sound(secs, &[]);
            let cuts = pieces(&v, RATE);
            assert_eq!((cuts[0].start, cuts.last().unwrap().end), (0, v.len()), "{secs}");
            assert!(cuts.windows(2).all(|w| w[0].end == w[1].start), "{secs}: {cuts:?}");
            assert!(cuts.iter().all(|c| c.len() <= MAX_PIECE_SECS * 1000 && c.len() >= MIN_LAST_PIECE_SECS * 1000), "{secs}: {cuts:?}");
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

    #[test]
    fn hindi_engine_is_off_unless_both_files_are_there() {
        let here = std::env::current_exe().unwrap().to_string_lossy().into_owned();
        let with = |server: Option<&str>, model: Option<&str>| {
            configured(|k| if k == SERVER_VAR { server } else { model }.map(String::from)).is_some()
        };
        assert!(!with(None, None));
        assert!(!with(Some(&here), None));
        assert!(!with(None, Some(&here)));
        assert!(!with(Some(&here), Some("Z:/no/such/model.gguf")));
        assert!(with(Some(&here), Some(&here)));
    }

    #[test]
    fn hindi_engine_tells_every_model_but_nemotron_the_language() {
        assert_eq!(engine_args(Path::new("/m/sravaani-q8.gguf")), ["-m", "/m/sravaani-q8.gguf"]);
        assert_eq!(engine_args(Path::new("/m/Nemotron-Q8.gguf")).last().unwrap(), "--no-hint");
    }
}
