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
    ///
    /// v0.31.33 (ADR-0054, amended 2026-10-12): the transcript request is exactly the
    /// pre-v0.31.31 one, `inference_fields(false)`: plain `json`, timestamps off (the
    /// server's `-nt`). Asking for timestamps on this request changed the words: the
    /// 28:30 memo grew from 10,460 to 14,938 characters of quoted fragments, while the
    /// quality `-mc 0` was measured for had timestamps off. Timings come from a second
    /// pass, [`Transcriber::transcribe_timed`], run by the `segment_memo` job.
    pub async fn transcribe(&self, pcm: &crate::ai::audio::Pcm) -> Result<String, String> {
        let body = self.infer(pcm, false).await?;
        parse_transcript(&body)
    }

    /// v0.31.31 (ADR-0054): the timing pass only (`memo_timings`). Asks for
    /// `verbose_json` with timestamps on, so each segment comes back with its start and
    /// end. The words of this reply are never stored: the job aligns its timings onto
    /// the stored transcript and keeps them only on a close match.
    pub async fn transcribe_timed(&self, pcm: &crate::ai::audio::Pcm) -> Result<Transcript, String> {
        let body = self.infer(pcm, true).await?;
        Transcript::from_reply(&body)
    }

    /// One POST to `/inference`, returning the reply's body.
    async fn infer(&self, pcm: &crate::ai::audio::Pcm, timed: bool) -> Result<String, String> {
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
        let form = inference_fields(timed)
            .into_iter()
            .fold(reqwest::multipart::Form::new().part("file", part), |f, (k, v)| f.text(k, v));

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

        resp.text()
            .await
            .map_err(|e| format!("could not read whisper-server's reply: {e}"))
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

/// The text fields of an `/inference` request, after the audio file, in order. A pure
/// function so the request's shape has a test.
///
/// - `timed = false`, the transcript (v0.31.33): byte-for-byte the pre-v0.31.31 request,
///   `json` and temperature 0. No `no_timestamps` field, so the server's `-nt` holds.
/// - `timed = true`, the timing pass only (v0.31.31): `verbose_json` with
///   `no_timestamps=false`, so the reply carries each segment's start and end.
pub fn inference_fields(timed: bool) -> Vec<(&'static str, &'static str)> {
    if timed {
        vec![("response_format", "verbose_json"), ("no_timestamps", "false"), ("temperature", "0.0")]
    } else {
        vec![("response_format", "json"), ("temperature", "0.0")]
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

/// v0.31.31 (ADR-0054): one timing pass's text and its timed segments
/// ([`Transcriber::transcribe_timed`]; the transcript itself is a plain `String`).
#[derive(Debug, Clone, PartialEq)]
pub struct Transcript {
    pub text: String,
    /// Empty when the reply carried no usable timings (an older build, plain text).
    pub segments: Vec<crate::models::TranscriptSegment>,
}

impl Transcript {
    /// Read whisper-server's reply. With timed segments, `text` is the segments' texts
    /// joined by single spaces — the invariant the Memo View's line view relies on —
    /// otherwise it is `parse_transcript`'s text and there are no segments.
    pub fn from_reply(body: &str) -> Result<Transcript, String> {
        let segments = parse_segments(body);
        if segments.is_empty() {
            return Ok(Transcript { text: parse_transcript(body)?, segments });
        }
        let text = segments.iter().map(|s| s.text.as_str()).collect::<Vec<_>>().join(" ");
        Ok(Transcript { text, segments })
    }
}

/// v0.31.31: the timed segments of a `verbose_json` reply, in milliseconds. whisper-server
/// gives `start`/`end` in seconds (floats). A segment without both numbers, or with no
/// words, is left out, and if any segment lacks timings none are returned: a partial set
/// would seek to the wrong line. Times are made non-decreasing and `end >= start`, because
/// a short audio window can stamp a segment past the audio's end or out of order.
pub fn parse_segments(body: &str) -> Vec<crate::models::TranscriptSegment> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(body.trim()) else {
        return Vec::new();
    };
    let Some(arr) = val.get("segments").and_then(|s| s.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut floor = 0i64;
    for s in arr {
        let text = s
            .get("text")
            .and_then(|t| t.as_str())
            .map(|t| t.split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        let (Some(start), Some(end)) =
            (s.get("start").and_then(|v| v.as_f64()), s.get("end").and_then(|v| v.as_f64()))
        else {
            return Vec::new();
        };
        if text.is_empty() {
            continue;
        }
        let start_ms = ((start * 1000.0).round() as i64).max(floor);
        let end_ms = ((end * 1000.0).round() as i64).max(start_ms);
        floor = start_ms;
        out.push(crate::models::TranscriptSegment { start_ms, end_ms, text });
    }
    out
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

    /// v0.31.33 (ADR-0054, amended 2026-10-12): the transcript request is the one from
    /// before v0.31.31 — `json`, temperature 0, nothing that turns timestamps back on —
    /// because timestamps on that request changed the words (the 28:30 memo grew by 43%
    /// of junk). Only the timing pass asks for `verbose_json` with timestamps.
    #[test]
    fn v0_31_33_the_transcript_request_has_timestamps_off_as_before_v0_31_31() {
        assert_eq!(
            inference_fields(false),
            vec![("response_format", "json"), ("temperature", "0.0")],
            "the pre-v0.31.31 request, exactly"
        );
        assert!(
            !inference_fields(false).iter().any(|(k, _)| *k == "no_timestamps"),
            "the server's -nt must hold for the transcript"
        );
        assert_eq!(
            inference_fields(true),
            vec![("response_format", "verbose_json"), ("no_timestamps", "false"), ("temperature", "0.0")],
            "the timing pass asks for timestamps"
        );
    }

    /// v0.31.31 (ADR-0054): a `verbose_json` reply gives timed segments in ms, and the
    /// text is exactly those segments joined, so the line view matches what is stored.
    #[test]
    fn v0_31_31_verbose_json_gives_timed_segments_and_the_text_they_make() {
        let body = r#"{"text":" Queue growth test.  Water the fern.","segments":[
            {"id":0,"text":" Queue growth test.","start":0.0,"end":1.84},
            {"id":1,"text":"  Water   the fern. ","start":1.84,"end":3.2},
            {"id":2,"text":"  ","start":3.2,"end":3.3}]}"#;
        let t = Transcript::from_reply(body).unwrap();
        assert_eq!(t.text, "Queue growth test. Water the fern.");
        assert_eq!(
            t.segments,
            vec![
                crate::models::TranscriptSegment { start_ms: 0, end_ms: 1840, text: "Queue growth test.".into() },
                crate::models::TranscriptSegment { start_ms: 1840, end_ms: 3200, text: "Water the fern.".into() },
            ]
        );
    }

    /// No timings, or only some, means no segments — never a partial set — and the
    /// text still comes through as before. Times out of order are made monotonic.
    #[test]
    fn v0_31_31_segments_without_timings_are_dropped_whole() {
        let partial = r#"{"text":"a b","segments":[{"text":"a","start":0.0,"end":1.0},{"text":"b"}]}"#;
        let t = Transcript::from_reply(partial).unwrap();
        assert!(t.segments.is_empty());
        assert_eq!(t.text, "a b");
        assert!(parse_segments("plain text").is_empty());
        assert!(parse_segments(r#"{"text":"only text"}"#).is_empty());

        let backwards = r#"{"segments":[{"text":"one","start":2.0,"end":1.0},{"text":"two","start":1.5,"end":3.0}]}"#;
        let s = parse_segments(backwards);
        assert_eq!((s[0].start_ms, s[0].end_ms), (2000, 2000));
        assert_eq!((s[1].start_ms, s[1].end_ms), (2000, 3000));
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
