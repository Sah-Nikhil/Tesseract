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

use crate::ai::hindi_engine::{self, EngineError, EngineFiles, HindiEngine};
use crate::ai::heard_language::{heard_fields, settle_language, LanguageCheck};
use crate::models_host::supervisor::{LlamaServer, ReadyProbe};
use crate::sync::config;

/// What [`Transcriber::transcribe_memo`] made of one memo.
pub struct MemoDecode {
    /// The transcript and the language that wrote it, or why there is none.
    pub settled: Result<(String, String), String>,
    /// How a transcript in the wrong script ended; `None` for one that fitted at once.
    pub script_check: Option<crate::ai::scripts::ScriptCheck>,
    /// v0.37.2: how a memo Whisper was not sure is English was settled; `None` when it was sure,
    /// heard another language, or a decode failed.
    pub language_check: Option<LanguageCheck>,
    /// v0.40: the timed lines of the transcript, when the Hindi engine wrote it (Whisper is asked for
    /// none, see `transcribe`).
    pub lines: Option<Vec<crate::models::TranscriptSegment>>,
}

/// One transcription slot.
pub struct Transcriber {
    server: LlamaServer,
    /// The model's file name, for [`start_error`].
    model_name: String,
    client: reqwest::Client,
    /// What decodes Hindi instead of Whisper ([`crate::ai::hindi_engine`]); `None` until its model
    /// is downloaded. Set by [`Transcriber::use_hindi_engine`].
    hindi: Option<HindiEngine>,
}

/// The flags `whisper-server` is spawned with, as a pure function so the choices
/// below are testable without a binary, a model or a subprocess.
///
/// v0.40: only the model's file name is passed, and the server is started in the model's folder
/// ([`LlamaServer::started_in`]). whisper-server reads its arguments in Windows' code page, so a full
/// path under a user name written in Devanagari never reached it, and no memo was transcribed.
pub fn whisper_args(model_path: &std::path::Path) -> Vec<String> {
    vec![
        "-m".into(),
        model_path.file_name().unwrap_or(model_path.as_os_str()).to_string_lossy().into_owned(),
        // Forced English, matching the phone exactly
        // (`apps/mobile/src/ai/transcription.ts` sets `language: 'en'`).
        // Same reason as there: 'auto' mis-detects accented English and
        // hallucinates. Both devices must make the same choice or one
        // memo reads differently depending on which machine got it.
        //
        // v0.37 (ADR-0060): this is now only the default. Every `/inference` request
        // carries its memo's own `language` field (`inference_fields`), which
        // whisper-server b5130 applies to that request alone; English stays the answer
        // for a memo with no languages, so the spawn is unchanged.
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

/// v0.40: why whisper-server did not start. Its model's own file name goes through Windows' code page
/// too, so a file put there by hand under a name in another script is never found; the way out is said
/// then. The app's own downloads have plain names.
fn start_error(model_name: &str, error: String) -> String {
    if model_name.is_ascii() {
        return error;
    }
    format!("Whisper can't read the letters in its model's file name, \"{model_name}\". Rename the file using only English letters and numbers, then try again. ({error})")
}

impl Transcriber {
    pub fn new(server_bin: PathBuf, model_path: PathBuf) -> Self {
        Self {
            model_name: model_path.file_name().unwrap_or_default().to_string_lossy().into_owned(),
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
            )
            .started_in(model_path.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(std::path::Path::new("."))),
            client: reqwest::Client::builder()
                .timeout(Duration::from_millis(config::WHISPER_REQUEST_TIMEOUT_MS))
                .build()
                .expect("reqwest client"),
            hindi: None,
        }
    }

    /// Decode Hindi with these files from now on; `None` leaves it to Whisper. The engine that is
    /// running is stopped only when the files differ from its own.
    pub async fn use_hindi_engine(&mut self, files: Option<EngineFiles>) {
        if self.hindi.as_ref().map(HindiEngine::files) == files.as_ref() {
            return;
        }
        if let Some(old) = self.hindi.take() {
            eprintln!("[hindi-engine] stopped using {}", old.files().model.display());
            old.shutdown().await;
        }
        self.hindi = files.map(HindiEngine::new);
    }

    #[cfg(test)]
    pub(crate) fn hindi_files(&self) -> Option<&EngineFiles> {
        self.hindi.as_ref().map(HindiEngine::files)
    }

    /// The Hindi engine's reply for a decode in Hindi; `None` when there is no such engine, the
    /// language is another one, or it is not working (Whisper then decodes the memo as before).
    ///
    /// A long memo is decoded in pieces (`hindi_engine::pieces`). Whisper writes a piece the engine
    /// failed on, so one bad piece doesn't cost the rest. `timed` is what Whisper is asked for then.
    async fn hindi_reply(&self, pcm: &crate::ai::audio::Pcm, language: &str, timed: bool) -> Option<String> {
        let engine = self.hindi.as_ref().filter(|_| language == "hi")?;
        let mut parts = Vec::new();
        for range in hindi_engine::pieces(&pcm.samples, pcm.sample_rate) {
            let offset = range.start as f64 / f64::from(pcm.sample_rate.max(1));
            let piece = crate::ai::audio::Pcm { samples: pcm.samples[range].to_vec(), sample_rate: pcm.sample_rate };
            let body = match engine.infer(&piece).await {
                Ok(body) => body,
                Err(EngineError::Down(e)) => {
                    eprintln!("[hindi-engine] not working, using Whisper: {e}");
                    return None;
                }
                Err(EngineError::Piece(e)) => {
                    eprintln!("[hindi-engine] Whisper writes the piece at {offset:.0} s: {e}");
                    match self.infer(&piece, inference_fields(timed, language)).await {
                        Ok(body) => body,
                        Err(e) => {
                            eprintln!("[hindi-engine] Whisper failed on that piece too: {e}");
                            return None;
                        }
                    }
                }
            };
            parts.push((offset, body));
        }
        hindi_engine::join_replies(&parts).map_err(|e| eprintln!("[hindi-engine] {e}")).ok()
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
    ///
    /// v0.37 (ADR-0060): `language` is the memo's decode language, from
    /// [`decode_language`] — a code, or `"auto"`.
    pub async fn transcribe(&self, pcm: &crate::ai::audio::Pcm, language: &str) -> Result<String, String> {
        Ok(self.transcribe_by(pcm, language).await?.0)
    }

    /// [`Transcriber::transcribe`], with its timed lines when the Hindi engine wrote it.
    async fn transcribe_by(
        &self,
        pcm: &crate::ai::audio::Pcm,
        language: &str,
    ) -> Result<(String, Option<Vec<crate::models::TranscriptSegment>>), String> {
        if let Some(body) = self.hindi_reply(pcm, language, false).await {
            return Ok((parse_transcript(&body)?, Some(parse_segments(&body))));
        }
        let body = self.infer(pcm, inference_fields(false, language)).await?;
        Ok((parse_transcript(&body)?, None))
    }

    /// v0.37.1 (device run F2): the language a memo is decoded in, from the codes it was captured
    /// with (`known_languages`). None is English and one is forced, as [`decode_language`] says.
    /// Several used to be `"auto"`, and Whisper then picked any of its 99 languages: a plain Hindi
    /// memo came out as Urdu in Arabic script. Now a detection pass ranks the languages and the
    /// most probable of the memo's own is used. When detection fails or says nothing usable, the
    /// answer is `"auto"` as before, and [`Transcriber::transcribe_memo`] still checks the script
    /// of what comes back.
    ///
    /// v0.37.2: English that Whisper was not sure of is checked against the memo's other language
    /// before it is used ([`crate::ai::heard_language`]); the second value says how, when it ran.
    pub async fn memo_language(
        &self,
        pcm: &crate::ai::audio::Pcm,
        allowed: &[&'static str],
    ) -> (String, Option<LanguageCheck>) {
        let rule = decode_for(allowed);
        if rule != "auto" {
            return (rule, None);
        }
        match self.infer(pcm, detection_fields()).await {
            Ok(body) => match pick_detected_language(&body, allowed) {
                Some(picked) => {
                    settle_language(&body, allowed, picked, |language| self.infer(pcm, heard_fields(language))).await
                }
                None => (rule, None),
            },
            Err(e) => {
                eprintln!("[transcribe] language detection failed, decoding with auto: {e}");
                (rule, None)
            }
        }
    }

    /// v0.37.1 (F2): the language of the timing pass (`memo_timings`), which must be the one the
    /// stored transcript was written in, or the two never align: the one memo language written in
    /// the stored text's script ([`stored_text_language`]: Devanagari → Hindi); otherwise the
    /// same choice as the transcript ([`Transcriber::memo_language`]).
    pub async fn timing_language(&self, pcm: &crate::ai::audio::Pcm, allowed: &[&'static str], stored: &str) -> String {
        if let Some(language) = stored_text_language(allowed, stored) {
            return language.to_string();
        }
        self.memo_language(pcm, allowed).await.0
    }

    /// v0.37.1: the transcript of a memo captured in `allowed`, in its language
    /// ([`Transcriber::memo_language`]), and only in one of its languages' scripts
    /// ([`crate::ai::scripts::settle_script_checked`], the user's decision of 2026-12-16): a transcript in
    /// another script (Hindi heard as Urdu, in Arabic script) is decoded again in the memo's
    /// language; still wrong, the error is "Couldn't transcribe this memo in Hindi." and nothing
    /// is stored. Returns the transcript and the language that wrote it, and (v0.37.2) how the
    /// memo's language and a wrong script were settled, for the record (`jobs`).
    pub async fn transcribe_memo(&self, pcm: &crate::ai::audio::Pcm, allowed: &[&'static str]) -> MemoDecode {
        let (language, language_check) = self.memo_language(pcm, allowed).await;
        let (transcript, lines) = match self.transcribe_by(pcm, &language).await {
            Ok(t) => t,
            Err(e) => return MemoDecode { settled: Err(e), script_check: None, language_check, lines: None },
        };
        let judged = scripts_judged(allowed, lines.is_some());
        let (settled, script_check) =
            crate::ai::scripts::settle_script_checked(&judged, &language, transcript, None, |again| self.transcribe(pcm, again)).await;
        // A transcript decoded again is not the one these lines time.
        let lines = lines.filter(|_| script_check.is_none());
        MemoDecode { settled, script_check, language_check, lines }
    }

    /// v0.31.31 (ADR-0054): the timing pass only (`memo_timings`). Asks for
    /// `verbose_json` with timestamps on, so each segment comes back with its start and
    /// end. The words of this reply are never stored: the job aligns its timings onto
    /// the stored transcript and keeps them only on a close match.
    /// v0.37: in the memo's language too, or a Hindi transcript would be timed against an
    /// English re-run and never align.
    pub async fn transcribe_timed(&self, pcm: &crate::ai::audio::Pcm, language: &str) -> Result<Transcript, String> {
        let body = match self.hindi_reply(pcm, language, true).await {
            Some(body) => body,
            None => self.infer(pcm, inference_fields(true, language)).await?,
        };
        Transcript::from_reply(&body)
    }

    /// v0.40: [`Transcriber::transcribe_timed`] by Whisper alone, for a Hindi memo Whisper wrote: the
    /// Hindi engine's words are too different to time it by. `None` when Whisper did the first run.
    pub async fn transcribe_timed_by_whisper(&self, pcm: &crate::ai::audio::Pcm, language: &str) -> Option<Result<Transcript, String>> {
        self.hindi.as_ref().filter(|_| language == "hi")?;
        Some(self.infer(pcm, inference_fields(true, language)).await.and_then(|body| Transcript::from_reply(&body)))
    }

    /// One POST to `/inference` with these text fields after the audio, returning the reply's body.
    async fn infer(&self, pcm: &crate::ai::audio::Pcm, fields: Vec<(&'static str, String)>) -> Result<String, String> {
        if pcm.samples.is_empty() {
            return Err("the recording decoded to no audio".to_string());
        }
        let base = self.server.endpoint().await.map_err(|e| start_error(&self.model_name, e))?;
        self.server.touch().await;

        let wav = crate::ai::audio::to_wav_16bit_mono(pcm);
        let part = reqwest::multipart::Part::bytes(wav)
            .file_name("audio.wav")
            .mime_str("audio/wav")
            .map_err(|e| e.to_string())?;
        let form = fields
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
        if let Some(h) = &self.hindi {
            h.kill_if_idle().await;
        }
    }

    // v0.31.1: called on exit by `lib.rs::shutdown_model_servers` (kill_on_drop never
    // runs: the process ends through `process::exit`).
    pub async fn shutdown(&self) {
        self.server.shutdown().await;
        if let Some(h) = &self.hindi {
            h.shutdown().await;
        }
    }
}

/// The languages whose scripts a transcript may be in. The Hindi engine writes English words in
/// Latin letters, so a Hindi memo full of them can be mostly Latin and still right; whether the
/// engine's own script fits was checked piece by piece (`hindi_engine`).
fn scripts_judged(allowed: &[&'static str], by_hindi_engine: bool) -> Vec<&'static str> {
    let mut judged = allowed.to_vec();
    if by_hindi_engine && !judged.contains(&"en") {
        judged.push("en");
    }
    judged
}

/// The text fields of an `/inference` request, after the audio file, in order. A pure
/// function so the request's shape has a test.
///
/// - `timed = false`, the transcript (v0.31.33): the pre-v0.31.31 request, `json` and
///   temperature 0. No `no_timestamps` field, so the server's `-nt` holds.
/// - `timed = true`, the timing pass only (v0.31.31): `verbose_json` with
///   `no_timestamps=false`, so the reply carries each segment's start and end.
/// - Both end with `language` (v0.37, ADR-0060): the memo's decode language. whisper-server
///   b5130 copies its spawn defaults for each request and then applies the request's own
///   fields, `language` among them (`examples/server/server.cpp`: the copy at 841–842, the
///   field at 558–561), so it overrides `-l en` for that request only. `"en"` is exactly what
///   the spawn default already did.
pub fn inference_fields(timed: bool, language: &str) -> Vec<(&'static str, String)> {
    let mut fields: Vec<(&'static str, String)> = if timed {
        vec![
            ("response_format", "verbose_json".into()),
            ("no_timestamps", "false".into()),
            ("temperature", "0.0".into()),
        ]
    } else {
        vec![("response_format", "json".into()), ("temperature", "0.0".into())]
    };
    fields.push(("language", language.to_string()));
    fields
}

/// v0.37 (ADR-0060): the languages setup offers on the phone, by code — `SPEECH_LANGUAGES` in
/// `packages/shared/src/speech-setup.ts`. `scripts/lib/speech-languages-at-capture.test.ts`
/// keeps the two lists equal.
///
/// Only these codes are ever sent to whisper-server. It checks `-l` when it starts
/// (server.cpp 654–657) but not a request's `language` field, so an unknown code from a
/// future or damaged phone must stop here.
pub const SPEECH_LANGUAGE_CODES: [&str; 8] = ["en", "hi", "es", "fr", "de", "pt", "it", "ja"];

/// v0.37 (ADR-0060): the language whisper-server decodes a memo in, from its stored
/// `objects.speech_languages` (a JSON array of codes, fixed on the phone at capture).
///
/// - NULL — a desktop recording (no picker here), a memo from an older phone, or one from
///   before 0034 — is `"en"`, exactly as before.
/// - One known language is forced, the same rule as the phone (`speechDecodeLanguage`).
/// - Several mean Whisper detects which one each memo is in: `"auto"`.
/// - Unreadable JSON or no known codes is `"en"`.
///
/// Mixed Hindi-English in Latin script (ADR-0060) has no conversion step yet: such a memo
/// decodes as above, like on the phone.
///
/// v0.37.1: jobs now call [`Transcriber::memo_language`], which detects among several languages
/// instead of sending `"auto"`; this stays the rule for none and one ([`decode_for`]).
#[cfg_attr(not(test), allow(dead_code))]
pub fn decode_language(stored: Option<&str>) -> String {
    decode_for(&known_languages(stored))
}

/// [`decode_language`] from the known codes: none is English, one is forced, several `"auto"`.
pub fn decode_for(allowed: &[&str]) -> String {
    match allowed {
        [] => "en".to_string(),
        [one] => (*one).to_string(),
        _ => "auto".to_string(),
    }
}

/// v0.37.1 (device run F2): the known codes in a memo's stored `speech_languages`, in
/// [`SPEECH_LANGUAGE_CODES`] order. Unreadable JSON or no known code is empty.
pub fn known_languages(stored: Option<&str>) -> Vec<&'static str> {
    let codes: Vec<String> = stored
        .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
        .unwrap_or_default();
    SPEECH_LANGUAGE_CODES.into_iter().filter(|c| codes.iter().any(|x| x == c)).collect()
}

/// Whisper's full language names (`whisper_lang_str_full`) for the codes this file knows, and the
/// detection stand-ins (`language-scripts.json`'s `detectionStandIns`), so a reply that names its
/// language in full can still be read.
const WHISPER_NAMES: [(&str, &str); 9] = [
    ("english", "en"),
    ("hindi", "hi"),
    ("spanish", "es"),
    ("french", "fr"),
    ("german", "de"),
    ("portuguese", "pt"),
    ("italian", "it"),
    ("japanese", "ja"),
    ("urdu", "ur"),
];

/// v0.37.1 (F2): the fields of the detection request: whisper-server b5130 detects the language
/// of the first 30 s and stops (`detect_language`, the request's own copy of `-dl`), and its
/// `verbose_json` reply carries `language_probabilities` by code. Checked on the test desktop's
/// build on 2026-12-16: the user's Hindi memo came back `{"ur":0.676,"hi":0.301,"en":0.006,…}`.
pub fn detection_fields() -> Vec<(&'static str, String)> {
    vec![
        ("response_format", "verbose_json".into()),
        ("detect_language", "true".into()),
        ("temperature", "0.0".into()),
        ("language", "auto".into()),
    ]
}

/// v0.37.1 (F2): the memo's language from a detection reply, restricted to the languages it was
/// captured with: the most probable of `allowed` (`language_probabilities`), else the detected
/// language when it is allowed or stands in for an allowed one (`detected_language`, then
/// `language`, in full names). `None` when the reply says nothing usable.
pub fn pick_detected_language(body: &str, allowed: &[&str]) -> Option<String> {
    let val: serde_json::Value = serde_json::from_str(body.trim()).ok()?;
    if let Some(probs) = val.get("language_probabilities").and_then(|p| p.as_object()) {
        let mut best: Option<(&str, f64)> = None;
        for &code in allowed {
            if let Some(p) = probs.get(code).and_then(|p| p.as_f64()) {
                if best.is_none_or(|(_, b)| p > b) {
                    best = Some((code, p));
                }
            }
        }
        if let Some((code, _)) = best {
            return Some(code.to_string());
        }
    }
    for field in ["detected_language", "language"] {
        let Some(name) = val.get(field).and_then(|n| n.as_str()) else { continue };
        let name = name.trim().to_ascii_lowercase();
        let code = WHISPER_NAMES.iter().find(|(n, c)| *n == name || *c == name).map(|(_, c)| *c);
        if let Some(code) = code {
            if let Some(chosen) = crate::ai::scripts::allowed_or_stand_in(code, allowed) {
                return Some(chosen.to_string());
            }
        }
    }
    None
}

/// v0.37.1: the one language of the memo written in the stored text's dominant script, when the
/// memo has several and exactly one matches (Devanagari with English and Hindi → Hindi). Latin with
/// English and Spanish matches two, so the timing pass detects as the transcript did.
pub fn stored_text_language(allowed: &[&str], stored: &str) -> Option<&'static str> {
    if allowed.len() < 2 {
        return None;
    }
    let script = crate::ai::scripts::dominant_script(stored)?;
    let mut matching = crate::ai::scripts::table_codes()
        .into_iter()
        .filter(|c| allowed.contains(c) && crate::ai::scripts::language_scripts(c).contains(&script));
    let one = matching.next()?;
    matching.next().is_none().then_some(one)
}

/// v0.37: what the push's `speechLanguages` is stored as. The phone's list is kept as sent
/// (so a desktop that later learns a language can use it), but only in a safe shape: short
/// lowercase letter codes, no repeats, at most 16. Nothing usable is `None`, which the
/// upsert's COALESCE turns into "keep what is stored".
pub fn speech_languages_column(languages: &[String]) -> Option<String> {
    let mut kept: Vec<&str> = Vec::new();
    for l in languages {
        let ok = (2..=3).contains(&l.len()) && l.bytes().all(|b| b.is_ascii_lowercase());
        if ok && !kept.contains(&l.as_str()) && kept.len() < 16 {
            kept.push(l);
        }
    }
    if kept.is_empty() {
        None
    } else {
        serde_json::to_string(&kept).ok()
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

    /// v0.40: a Hindi-only memo the Hindi engine wrote mostly in English words is not a wrong
    /// script; the same text from Whisper still is.
    #[test]
    fn v0_40_english_words_from_the_hindi_engine_are_not_a_wrong_script() {
        let text = "laptop screen का setup और requirements";
        let fits = |by| crate::ai::scripts::script_fits(text, &scripts_judged(&["hi"], by));
        assert!(fits(true));
        assert!(!fits(false));
    }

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
            joined.contains("-m turbo.bin "),
            "the model's file name must be passed, without its folder (v0.40): {joined}"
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
    fn v0_40_a_model_file_named_in_another_script_says_what_to_do() {
        let e = start_error("मॉडल.bin", "exit code: 3".into());
        assert!(e.contains("Rename the file") && e.contains("मॉडल.bin") && e.contains("exit code: 3"), "{e}");
        assert_eq!(start_error("ggml-large-v3-turbo-q5_0.bin", "exit code: 3".into()), "exit code: 3");
    }

    /// v0.31.33 (ADR-0054, amended 2026-10-12): the transcript request is the one from
    /// before v0.31.31 — `json`, temperature 0, nothing that turns timestamps back on —
    /// because timestamps on that request changed the words (the 28:30 memo grew by 43%
    /// of junk). Only the timing pass asks for `verbose_json` with timestamps.
    #[test]
    fn v0_31_33_the_transcript_request_has_timestamps_off_as_before_v0_31_31() {
        let fields = |timed: bool| inference_fields(timed, "en");
        // v0.37: plus the memo's language last; "en" is what the spawn's `-l en` already did.
        assert_eq!(
            fields(false),
            vec![("response_format", "json".to_string()), ("temperature", "0.0".into()), ("language", "en".into())],
            "the pre-v0.31.31 request, plus the language"
        );
        assert!(
            !fields(false).iter().any(|(k, _)| *k == "no_timestamps"),
            "the server's -nt must hold for the transcript"
        );
        assert_eq!(
            fields(true),
            vec![
                ("response_format", "verbose_json".to_string()),
                ("no_timestamps", "false".into()),
                ("temperature", "0.0".into()),
                ("language", "en".into()),
            ],
            "the timing pass asks for timestamps"
        );
    }

    /// v0.37 (ADR-0060): a memo is decoded in the languages it was captured with. NULL (a
    /// desktop recording, an older phone, a memo from before 0034) stays English; one
    /// language is forced; several are detected ('auto'); anything unknown never reaches
    /// whisper-server, which does not check a request's language.
    #[test]
    fn v0_37_the_decode_language_comes_from_the_memo() {
        assert_eq!(decode_language(None), "en", "NULL is English, as before");
        assert_eq!(decode_language(Some(r#"["en"]"#)), "en");
        assert_eq!(decode_language(Some(r#"["hi"]"#)), "hi", "one language is forced");
        assert_eq!(decode_language(Some(r#"["en","hi"]"#)), "auto", "several are detected");
        assert_eq!(decode_language(Some(r#"["hi","en","hi"]"#)), "auto");
        assert_eq!(decode_language(Some(r#"["hi","xx"]"#)), "hi", "an unknown code is dropped");
        assert_eq!(decode_language(Some(r#"["xx"]"#)), "en", "nothing known is English");
        assert_eq!(decode_language(Some("[]")), "en");
        assert_eq!(decode_language(Some("not json")), "en");
    }

    /// v0.37: the request carries the memo's language, for the transcript and the timing pass.
    #[test]
    fn v0_37_every_request_carries_the_memo_language() {
        for timed in [false, true] {
            let hi = inference_fields(timed, &decode_language(Some(r#"["hi"]"#)));
            assert_eq!(hi.last(), Some(&("language", "hi".to_string())));
            let both = inference_fields(timed, &decode_language(Some(r#"["en","hi"]"#)));
            assert_eq!(both.last(), Some(&("language", "auto".to_string())));
            let old = inference_fields(timed, &decode_language(None));
            assert_eq!(old.last(), Some(&("language", "en".to_string())));
        }
    }

    /// The detection reply whisper-server gave for the user's plain Hindi memo on 2026-12-16
    /// (device run F2), word for word. `"auto"` then wrote it in Urdu (Arabic script).
    const HINDI_MEMO_DETECTION: &str = r#"{"task":"transcribe","language":"urdu","duration":8.128000259399414,"text":"","segments":[],"detected_language":"urdu","detected_language_probability":0.6755263805389404,"language_probabilities":{"en":0.006156453397125006,"ar":0.0010008146055042744,"hi":0.30091243982315063,"cs":0.004481893498450518,"ur":0.6755263805389404,"fa":0.001231515547260642}}"#;

    /// v0.37.1 (device run F2): with English and Hindi chosen, a memo Whisper ranks as Urdu is
    /// decoded in Hindi: the most probable of the memo's own languages, never another one.
    #[test]
    fn v0_37_1_detection_picks_among_the_memos_own_languages() {
        let both = known_languages(Some(r#"["en","hi"]"#));
        assert_eq!(both, vec!["en", "hi"]);
        assert_eq!(pick_detected_language(HINDI_MEMO_DETECTION, &both).as_deref(), Some("hi"));
        assert_eq!(pick_detected_language(HINDI_MEMO_DETECTION, &["en", "es"]).as_deref(), Some("en"));
        // No probabilities (an older build): the detected name, or the language it stands in for.
        let named = r#"{"language":"urdu","detected_language":"urdu","text":""}"#;
        assert_eq!(pick_detected_language(named, &both).as_deref(), Some("hi"));
        assert_eq!(pick_detected_language(named, &["en", "es"]), None, "Urdu stands in only for Hindi");
        assert_eq!(pick_detected_language(r#"{"language":"english"}"#, &both).as_deref(), Some("en"));
        assert_eq!(pick_detected_language("not json", &both), None);
        assert_eq!(pick_detected_language(r#"{"text":"x"}"#, &both), None);
    }

    /// v0.37.1 (F2): the detection request asks only for the language, as `verbose_json`.
    #[test]
    fn v0_37_1_the_detection_request_stops_after_detecting() {
        let f = detection_fields();
        assert!(f.contains(&("detect_language", "true".to_string())));
        assert!(f.contains(&("response_format", "verbose_json".to_string())));
        assert_eq!(decode_for(&[]), "en");
        assert_eq!(decode_for(&["hi"]), "hi");
        assert_eq!(decode_for(&["en", "hi"]), "auto");
    }

    /// v0.37.1 (the user's decision of 2026-12-16): the real detection reply for the user's Hindi
    /// memo picks Hindi; a Hindi decode that still comes back in Arabic script is the failure
    /// message, and an `"auto"` decode in Arabic script (detection gave no answer) is decoded again
    /// in Hindi. Whisper's Urdu reply is the one from the device run.
    #[tokio::test]
    async fn v0_37_1_hindi_written_in_arabic_script_is_decoded_again_in_hindi() {
        let urdu = "میں آج بہت تھگیا ہوں کل بات کرتے ہیں بس اتنا ہی";
        let devanagari = "मैं आज बहुत थक गया हूँ";
        let both = known_languages(Some(r#"["en","hi"]"#));
        let used = pick_detected_language(HINDI_MEMO_DETECTION, &both).unwrap();
        assert_eq!(used, "hi");
        let asked = std::sync::Mutex::new(Vec::<String>::new());
        let run = |l: &'static str| {
            asked.lock().unwrap().push(l.to_string());
            std::future::ready(Ok::<_, String>(devanagari.to_string()))
        };
        let forced = crate::ai::scripts::settle_script(&both, &used, urdu.to_string(), None, run).await;
        assert_eq!(forced, Err("Couldn't transcribe this memo in Hindi.".to_string()), "Hindi was already forced");
        assert!(asked.lock().unwrap().is_empty());
        let run = |l: &'static str| {
            asked.lock().unwrap().push(l.to_string());
            std::future::ready(Ok::<_, String>(devanagari.to_string()))
        };
        let auto = crate::ai::scripts::settle_script(&both, "auto", urdu.to_string(), None, run).await;
        assert_eq!(auto, Ok((devanagari.to_string(), "hi".to_string())));
        assert_eq!(*asked.lock().unwrap(), vec!["hi".to_string()]);
    }

    /// v0.37.1: the timing pass decodes in the stored text's language when its script names one.
    #[test]
    fn v0_37_1_the_timing_pass_follows_the_stored_texts_script() {
        assert_eq!(stored_text_language(&["en", "hi"], "मैं आज बहुत थक गया हूँ"), Some("hi"));
        assert_eq!(stored_text_language(&["en", "hi"], "Remember the milk"), Some("en"));
        assert_eq!(stored_text_language(&["en", "es"], "Hola, qué tal"), None, "two Latin languages: detect");
        assert_eq!(stored_text_language(&["en", "ja"], "こんにちは"), Some("ja"));
        assert_eq!(stored_text_language(&["hi"], "मैं"), None, "one language is forced anyway");
        assert_eq!(stored_text_language(&["en", "hi"], ""), None);
    }

    /// v0.37: what the push stores — the phone's codes in a safe shape, or nothing.
    #[test]
    fn v0_37_the_pushed_languages_are_stored_in_a_safe_shape() {
        let s = |v: &[&str]| speech_languages_column(&v.iter().map(|x| x.to_string()).collect::<Vec<_>>());
        assert_eq!(s(&["en", "hi"]).as_deref(), Some(r#"["en","hi"]"#));
        assert_eq!(s(&["hi", "hi"]).as_deref(), Some(r#"["hi"]"#));
        assert_eq!(s(&["EN", "e\"n", "", "toolong"]), None, "nothing usable keeps what is stored");
        assert_eq!(s(&[]), None);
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
