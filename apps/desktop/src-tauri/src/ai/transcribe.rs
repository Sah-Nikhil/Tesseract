//! v0.28 (ADR-0044) — the audio slot.
//!
//! `whisper-server` under the same supervisor as every other slot (ADR-0025), fed a
//! WAV built in memory by [`crate::ai::audio`]. Three facts from
//! `whisper-server --help`, checked against the `b5130` Windows build on 2026-09-17,
//! shape everything here:
//!
//! * `--host` / `--port` — identical to llama-server, so `LlamaServer` is reused
//!   whole rather than copied.
//! * `--inference-path` (default `/inference`) — the transcript comes back from an
//!   HTTP POST of a **multipart file upload**, not from stdout and not from a
//!   sample array.
//! * `--convert` — *"Convert audio to WAV, requires ffmpeg on the server"*. That is
//!   the flag we are deliberately not using: decoding in-process is what keeps
//!   ffmpeg out of the install entirely.
//!
//! There is no `/health` route, which is why the supervisor grew [`ReadyProbe`].

use std::path::PathBuf;
use std::time::Duration;

use crate::models_host::supervisor::{LlamaServer, ReadyProbe};
use crate::sync::config;

/// One transcription slot.
pub struct Transcriber {
    server: LlamaServer,
    client: reqwest::Client,
}

/// The flags `whisper-server` is spawned with, as a pure function so the choices
/// below are testable without a binary, a model or a subprocess.
pub fn whisper_args(model_path: &std::path::Path) -> Vec<String> {
    vec![
        "-m".into(),
        model_path.to_string_lossy().into_owned(),
        // Forced English, matching the phone exactly
        // (`apps/mobile/src/ai/transcription.ts` sets `language: 'en'`).
        // Same reason as there: 'auto' mis-detects accented English and
        // hallucinates. Both devices must make the same choice or one
        // memo reads differently depending on which machine got it.
        "-l".into(),
        "en".into(),
        // The transcript is prose for `content`, not a subtitle track.
        "-nt".into(),
        // Do not carry decoded text forward as the next window's prompt.
        //
        // Measured 2026-09-21 on the 28:30 memo, the longest in the Vault, against
        // whisper.cpp b5130 + large-v3-turbo-q5_0 on an RTX 4060. whisper-server's
        // default is `-mc -1`, unlimited, and on long audio that feeds a classic
        // repetition loop: the run ended "I am telling you. I am telling you. …
        // Thank you.", losing roughly the last forty seconds of real speech and
        // inventing a sign-off that is not in the recording.
        //
        //              default (-mc -1)   -mc 0
        //   characters            8,124   10,514
        //   words                 1,537    2,044
        //   duplicate 5-grams      9.6%     1.0%
        //   inference             30.3s    12.3s
        //
        // A third more speech recovered, repetition down nearly tenfold, and 2.5x
        // faster — the tail it produces matches what transcribing the last two
        // minutes *in isolation* produces, which is the check that established the
        // default was destroying content rather than the audio being repetitive.
        //
        // Temperature fallback was already active in both runs (`--no-fallback`
        // defaults to false), so it is not the mitigation here; carrying no prior
        // context is.
        //
        // NOTE: the phone does not set this — `whisper.rn` is left at the same
        // unlimited default, so it still has the behaviour measured above. See
        // KNOWN_ISSUES § v0.28; closing that gap is a mobile change and v0.28 is
        // explicitly desktop-only.
        "-mc".into(),
        "0".into(),
    ]
}

impl Transcriber {
    pub fn new(server_bin: PathBuf, model_path: PathBuf) -> Self {
        Self {
            server: LlamaServer::with_probe(
                server_bin,
                whisper_args(&model_path),
                config::WHISPER_PORT,
                "transcription",
                Duration::from_millis(config::WHISPER_READY_TIMEOUT_MS),
                // whisper-server serves `--public` at `/` and `/inference`, and no
                // health route at all. Any reply proves the model finished loading,
                // because the port is not bound until it has. Rule 2 in the
                // supervisor still applies: our own child must be alive for the
                // reply to count, so this cannot latch onto an orphan.
                ReadyProbe {
                    path: "/",
                    accept_any_status: true,
                },
            ),
            client: reqwest::Client::builder()
                .timeout(Duration::from_millis(config::WHISPER_REQUEST_TIMEOUT_MS))
                .build()
                .expect("reqwest client"),
        }
    }

    /// Transcribe already-decoded audio. Takes [`crate::ai::audio::Pcm`] rather than
    /// a path so the decode stays a pure function testable without a model.
    pub async fn transcribe(&self, pcm: &crate::ai::audio::Pcm) -> Result<String, String> {
        if pcm.samples.is_empty() {
            return Err("the recording decoded to no audio".to_string());
        }
        let base = self.server.endpoint().await?;
        self.server.touch().await;

        let wav = crate::ai::audio::to_wav_16bit_mono(pcm);
        let part = reqwest::multipart::Part::bytes(wav)
            .file_name("audio.wav")
            .mime_str("audio/wav")
            .map_err(|e| e.to_string())?;
        let form = reqwest::multipart::Form::new()
            .part("file", part)
            .text("response_format", "json")
            .text("temperature", "0.0");

        let url = format!("{base}/inference");
        let resp = self
            .client
            .post(&url)
            .multipart(form)
            .send()
            .await
            .map_err(|e| format!("whisper-server /inference failed: {e}"))?;

        if !resp.status().is_success() {
            // Carry the body, not just the code — the v0.20.3 lesson from the
            // embedding slot, where a dropped body cost a database dig to learn
            // what one log line would have said.
            let status = resp.status();
            let detail = resp.text().await.unwrap_or_default();
            return Err(format!(
                "whisper-server /inference returned {status}: {}",
                crate::models_host::truncate_chars(detail.trim(), 400)
            ));
        }

        let body = resp
            .text()
            .await
            .map_err(|e| format!("could not read whisper-server's reply: {e}"))?;
        parse_transcript(&body)
    }

    pub async fn kill_if_idle(&self) {
        self.server
            .kill_if_idle(Duration::from_millis(config::IDLE_KILL_MS))
            .await;
    }

    // v0.31.1: called on exit by `lib.rs::shutdown_model_servers` (kill_on_drop never
    // runs: the process ends through `process::exit`).
    pub async fn shutdown(&self) {
        self.server.shutdown().await;
    }
}

/// Pull the transcript out of whisper-server's reply.
///
/// Its JSON shape has moved between builds (`text` at the top level in some, a
/// `segments` array in others, and the plain-text fallback when `response_format` is
/// not honoured), so this accepts all three rather than pinning one and breaking on
/// an upstream nightly. A pure function, which is the point — the shape is exactly
/// the kind of thing that is wrong once and then silently right forever.
pub fn parse_transcript(body: &str) -> Result<String, String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return Err("whisper-server returned an empty reply".to_string());
    }

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        if let Some(text) = val.get("text").and_then(|t| t.as_str()) {
            return Ok(text.trim().to_string());
        }
        if let Some(segments) = val.get("segments").and_then(|s| s.as_array()) {
            let joined = segments
                .iter()
                .filter_map(|s| s.get("text").and_then(|t| t.as_str()))
                .collect::<Vec<_>>()
                .join(" ");
            let joined = joined.split_whitespace().collect::<Vec<_>>().join(" ");
            if !joined.is_empty() {
                return Ok(joined);
            }
        }
        if let Some(err) = val.get("error") {
            return Err(format!("whisper-server reported: {err}"));
        }
        return Err("whisper-server's reply had no transcript in it".to_string());
    }

    // Not JSON — an older build answering in plain text.
    Ok(trimmed.to_string())
}

/// Does a transcript contain any speech? (v0.31.1)
///
/// Whisper describes non-speech instead of returning nothing: "*phone rings*",
/// "[BLANK_AUDIO]", "(music)", "♪". A tone-only memo came back as "*phone rings*" and
/// was saved as its transcript, done for good. Speech here means a letter or digit
/// outside `*…*`, `[…]` and `(…)`. A real transcript keeps its annotations; this only
/// decides whether there is anything else. Mirrored on the phone in
/// `apps/mobile/src/ai/speech.ts` — change both.
pub fn is_speech(transcript: &str) -> bool {
    let (mut square, mut round, mut star) = (0i32, 0i32, false);
    for c in transcript.chars() {
        match c {
            '[' => square += 1,
            ']' => square = (square - 1).max(0),
            '(' => round += 1,
            ')' => round = (round - 1).max(0),
            '*' => star = !star,
            c if square == 0 && round == 0 && !star && c.is_alphanumeric() => return true,
            _ => {}
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    /// v0.31.1: sound annotations alone are not speech; speech with annotations is.
    /// The same cases as `apps/mobile/src/ai/speech.test.ts`: the devices must agree.
    #[test]
    fn v0_31_1_annotation_only_transcripts_are_not_speech() {
        for none in ["", "   ", "*phone rings*", "[BLANK_AUDIO]", "(music)", "♪ ♪", "[Music] *applause*", "(inaudible)."] {
            assert!(!is_speech(none), "{none:?} is not speech");
        }
        for some in [
            "Remember to buy oat milk.",
            "*phone rings* Hello?",
            "I said (quietly) hello",
            "5 * 3 = 15",
            "[Music] Welcome back",
            "नमस्ते",
        ] {
            assert!(is_speech(some), "{some:?} is speech");
        }
    }

    /// Every one of these flags was measured rather than assumed, and dropping any of
    /// them degrades the transcript **without failing anything** — which is the only
    /// reason a test asserts on an argument vector at all.
    #[test]
    fn v0_28_the_spawn_flags_are_the_ones_that_were_measured() {
        let args = whisper_args(std::path::Path::new("/models/audio/turbo.bin"));
        let joined = args.join(" ");

        assert!(
            joined.contains("-m /models/audio/turbo.bin"),
            "the model path must be passed: {joined}"
        );
        // Forced English. 'auto' mis-detects accented English on both devices, and a
        // divergence here means one memo reads differently depending on which machine
        // reached it first (ADR-0043).
        assert!(joined.contains("-l en"), "language must be forced: {joined}");
        // Prose for `content`, not a subtitle track.
        assert!(joined.contains("-nt"), "timestamps must be off: {joined}");
        // The repetition-loop guard. whisper-server's default is unlimited context,
        // which on the Vault's 28:30 memo lost ~40s of speech to "I am telling you.
        // I am telling you. … Thank you." and ran 2.5x slower. See `whisper_args`.
        assert!(
            joined.contains("-mc 0"),
            "max-context must be 0 or long memos degenerate: {joined}"
        );
    }

    #[test]
    fn v0_28_parses_the_top_level_text_field() {
        let body = r#"{"text":"  hello there  "}"#;
        assert_eq!(parse_transcript(body).unwrap(), "hello there");
    }

    /// The `segments` shape, which some builds return instead. Joining must
    /// normalise the whitespace whisper puts at the start of every segment,
    /// otherwise the transcript arrives full of double spaces.
    #[test]
    fn v0_28_parses_and_normalises_the_segments_shape() {
        let body = r#"{"segments":[{"text":" first part"},{"text":"  second part "}]}"#;
        assert_eq!(parse_transcript(body).unwrap(), "first part second part");
    }

    #[test]
    fn v0_28_accepts_a_plain_text_reply() {
        assert_eq!(parse_transcript("  just words  ").unwrap(), "just words");
    }

    #[test]
    fn v0_28_an_empty_reply_is_an_error_not_an_empty_transcript() {
        assert!(parse_transcript("   ").is_err());
    }

    /// A reply that is JSON but carries no transcript must fail rather than yield
    /// `""`. An empty string would be written to `content` as a successful
    /// transcription and the memo would look done forever.
    #[test]
    fn v0_28_json_without_a_transcript_is_an_error() {
        assert!(parse_transcript(r#"{"unexpected":1}"#).is_err());
        assert!(parse_transcript(r#"{"segments":[]}"#).is_err());
        let err = parse_transcript(r#"{"error":"model not loaded"}"#).unwrap_err();
        assert!(err.contains("model not loaded"), "got: {err}");
    }
}
