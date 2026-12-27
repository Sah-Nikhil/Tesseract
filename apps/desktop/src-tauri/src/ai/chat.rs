//! llama-server chat host (v0.5). One struct serves both the generative slot
//! (Qwen3, JSON-constrained completions) and the captioning slot (SmolVLM2 with
//! --mmproj, image messages).
//!
//! v0.19.5 (ADR-0025): the subprocess half — spawn, port choice, readiness, kill —
//! moved to `models_host::supervisor`, shared with the embedding slot. This file is
//! now only the chat/caption request shapes. See that module for why "poll /health
//! until something answers" was never a safe readiness check.

use crate::models_host::supervisor::LlamaServer;
use base64::Engine;
use std::path::PathBuf;
use std::time::Duration;

/// Generation batches are chattier than embedding — longer idle window (D5 note).
const IDLE_KILL_MS: u64 = 120_000;

/// An 8B model can take a while to load from disk (was 240 × 500ms).
const READY_TIMEOUT: Duration = Duration::from_mins(2);

/// Cap on a caption's generated length (v0.20.3).
///
/// `CAPTION_PROMPT` asks for "1-2 factual sentences" and nothing enforced it:
/// llama-server's `n_predict` defaults to unbounded, so a VLM that falls into a
/// repetition loop generates until the 4096-token context is full. One screenshot in
/// a real Vault produced a **21,493-character** caption — the same sentence 168
/// times — which then became that Object's embed input and made its `embed_text` job
/// fail permanently. 256 tokens is several times the two sentences we ask for.
///
/// Deliberately **not** applied to `complete_json`: that path is grammar-constrained
/// and a mid-object cut would produce invalid JSON, turning a bounded overrun into a
/// parse error. The schema is what bounds it there.
const CAPTION_MAX_TOKENS: u32 = 256;

/// v0.21.5: how many generative requests run at once — the server's `-np` **and** the
/// client's in-flight limit (`generative_stream`), so the two can't disagree (plan D4).
/// 2, not 4, from the VRAM arithmetic on an 8 GB card: Qwen3-8B's f16 KV cache is about
/// 147 KB a token, so `-c 8192` is ~1.2 GB on top of ~4.7 GB of weights; 4 slots
/// (`-c 16384`) would pass 7 GB before compute buffers. A Windows driver spills an
/// overrun to system RAM instead of failing, so too high a number makes the app slow,
/// not broken (`KNOWN_ISSUES.md` § v0.21.5). Raise it only with a re-measure.
///
/// v0.46: one on a Mac. Two at once keep a fanless MacBook's GPU flat out, and the second slot
/// costs 0.6 GB of the memory everything else there shares.
pub const GENERATIVE_PARALLEL: usize = if cfg!(target_os = "macos") { 1 } else { 2 };

/// v0.46: how long the model rests before the next call of a batch, as a multiple of how long
/// the last one took. A batch of background work then runs a Mac's GPU a third of the time
/// instead of all of it; the first answer, the one somebody may be waiting for, is as quick as ever.
const REST: f32 = if cfg!(target_os = "macos") { 2.0 } else { 0.0 };
const REST_MAX: Duration = Duration::from_secs(10);

fn rest_after(call: Duration) -> Duration {
    call.mul_f32(REST).min(REST_MAX)
}

/// Context each generative slot must hold: `drain_title_summary` sends up to 12,000
/// characters (3–4k tokens). llama-server splits `-c` across its slots
/// (`n_ctx / n_parallel` once `-np` is given; checked on build b10068's `--help`), so
/// `-c` is this times `GENERATIVE_PARALLEL`. Change one and `-c` follows.
const SLOT_CTX: usize = 4096;

/// The llama-server argv for a chat host (v0.21.5: a pure function, so the flags have a
/// test). The captioning slot is the same binary plus a projector and keeps one budget of
/// 4096 with no `-np`: its memory profile was never measured with more (plan D3).
pub(crate) fn chat_args(model_path: &std::path::Path, mmproj_path: Option<&std::path::Path>) -> Vec<String> {
    let mut args = vec![
        "-m".to_string(),
        model_path.to_string_lossy().into_owned(),
        "-ngl".to_string(),
        "99".to_string(),
    ];
    match mmproj_path {
        Some(mm) => {
            args.extend(["-c".to_string(), SLOT_CTX.to_string()]);
            args.push("--mmproj".to_string());
            args.push(mm.to_string_lossy().into_owned());
        }
        None => {
            args.extend(["-c".to_string(), (SLOT_CTX * GENERATIVE_PARALLEL).to_string()]);
            args.extend(["-np".to_string(), GENERATIVE_PARALLEL.to_string()]);
        }
    }
    args
}

/// v0.21.5: run generative calls `GENERATIVE_PARALLEL` at a time, yielding each result as
/// it lands (not in input order; every caller keys its write by id). Every caller of
/// `complete_json` goes through this, so the client's limit is the server's `-np`.
/// `buffer_unordered`, not `join_all`: a slot that finishes starts the next item at once.
pub(crate) fn generative_stream<'a, T, Fut>(
    items: impl IntoIterator<Item = T> + 'a,
    mut call: impl FnMut(T) -> Fut + 'a,
) -> impl futures_util::Stream<Item = Fut::Output> + 'a
where
    T: 'a,
    Fut: std::future::Future + 'a,
{
    use futures_util::StreamExt;
    let rest = std::sync::Arc::new(std::sync::Mutex::new(Duration::ZERO));
    futures_util::stream::iter(items)
        .map(move |item| {
            let (rest, answer) = (rest.clone(), call(item));
            async move {
                let owed = *rest.lock().unwrap();
                if !owed.is_zero() {
                    tokio::time::sleep(owed).await;
                }
                let begun = std::time::Instant::now();
                let out = answer.await;
                *rest.lock().unwrap() = rest_after(begun.elapsed());
                out
            }
        })
        .buffer_unordered(GENERATIVE_PARALLEL)
}

pub struct LlamaChat {
    server: LlamaServer,
    client: reqwest::Client,
}

impl LlamaChat {
    pub fn new(
        server_bin: PathBuf,
        model_path: PathBuf,
        mmproj_path: Option<PathBuf>,
        port: u16,
    ) -> Self {
        let args = chat_args(&model_path, mmproj_path.as_deref());
        // The captioning slot is the same binary plus a projector; the generative
        // slot has none. That is the only difference between the two hosts.
        let label = if mmproj_path.is_some() { "captioning" } else { "generative" };
        Self {
            server: LlamaServer::new(server_bin, args, port, label, READY_TIMEOUT),
            client: reqwest::Client::builder()
                .timeout(Duration::from_mins(5))
                .build()
                .expect("reqwest client"),
        }
    }

    async fn chat(
        &self,
        messages: serde_json::Value,
        schema: Option<&str>,
        max_tokens: Option<u32>,
        temperature: f32,
    ) -> Result<String, String> {
        let base = self.server.endpoint().await?;
        self.server.touch().await;

        let mut body = serde_json::json!({
            "messages": messages,
            "temperature": temperature,
            // Qwen3: disable thinking mode for short structured tasks (D1). The
            // /no_think prefix in the system prompts is the belt to this suspender.
            "chat_template_kwargs": { "enable_thinking": false }
        });
        if let Some(n) = max_tokens {
            body["max_tokens"] = serde_json::json!(n);
        }
        if let Some(s) = schema {
            let schema_val: serde_json::Value =
                serde_json::from_str(s).map_err(|e| format!("bad schema constant: {e}"))?;
            // llama-server's OpenAI-compat layer accepts a raw JSON schema here and
            // converts it to a GBNF grammar (D6 — no prose parsing ever).
            body["json_schema"] = schema_val;
        }

        let url = format!("{base}/v1/chat/completions");
        let resp = self
            .client
            .post(&url)
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("chat completion returned {}", resp.status()));
        }
        let val: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
        let content = val
            .pointer("/choices/0/message/content")
            .and_then(|c| c.as_str())
            .ok_or("chat response missing content")?;
        Ok(strip_think(content).to_string())
    }

    /// JSON-schema-constrained completion → parsed value (generative slot).
    pub async fn complete_json(
        &self,
        system: &str,
        user: &str,
        schema: &str,
    ) -> Result<serde_json::Value, String> {
        self.complete_json_with(system, user, schema, None, 0.4).await
    }

    /// The same with its own length limit and temperature: 0 for an answer that must repeat its
    /// input (`memo_cleanup`).
    pub async fn complete_json_with(
        &self,
        system: &str,
        user: &str,
        schema: &str,
        max_tokens: Option<u32>,
        temperature: f32,
    ) -> Result<serde_json::Value, String> {
        let messages = serde_json::json!([
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ]);
        let text = self.chat(messages, Some(schema), max_tokens, temperature).await?;
        serde_json::from_str(text.trim())
            .map_err(|e| format!("model returned non-JSON despite schema: {e}: {text}"))
    }

    /// Caption an image (captioning slot; requires mmproj).
    pub async fn caption(&self, image_bytes: &[u8], mime: &str, prompt: &str) -> Result<String, String> {
        let b64 = base64::engine::general_purpose::STANDARD.encode(image_bytes);
        let messages = serde_json::json!([
            { "role": "user", "content": [
                { "type": "image_url", "image_url": { "url": format!("data:{mime};base64,{b64}") } },
                { "type": "text", "text": prompt }
            ] }
        ]);
        self.chat(messages, None, Some(CAPTION_MAX_TOKENS), 0.4).await
    }

    pub async fn kill_if_idle(&self) {
        self.server
            .kill_if_idle(Duration::from_millis(IDLE_KILL_MS))
            .await;
    }

    pub async fn shutdown(&self) {
        self.server.shutdown().await;
    }
}

/// Defensive: strip any `<think>…</think>` leakage (Qwen3 risk note, v0.5 §7).
fn strip_think(s: &str) -> &str {
    let t = s.trim_start();
    if let Some(rest) = t.strip_prefix("<think>") {
        if let Some(end) = rest.find("</think>") {
            return rest[end + "</think>".len()..].trim_start();
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_5_strip_think_removes_think_blocks() {
        assert_eq!(strip_think("<think>reasoning here</think>{\"a\":1}"), "{\"a\":1}");
        assert_eq!(strip_think("  <think>x</think>  answer"), "answer");
    }

    #[test]
    fn v0_5_strip_think_passes_through_when_no_think_block() {
        assert_eq!(strip_think("just an answer"), "just an answer");
    }

    fn flag(args: &[String], name: &str) -> Option<String> {
        args.iter().position(|a| a == name).map(|i| args[i + 1].clone())
    }

    /// `-c` is shared by the slots, so `-np` without a bigger `-c` gives each slot a
    /// fraction of what `drain_title_summary` sends, and every title job fails.
    #[test]
    fn v0_21_5_generative_argv_scales_context_with_slots() {
        let gen = chat_args(std::path::Path::new("qwen.gguf"), None);
        assert_eq!(flag(&gen, "-np"), Some(GENERATIVE_PARALLEL.to_string()));
        assert_eq!(flag(&gen, "-c"), Some((SLOT_CTX * GENERATIVE_PARALLEL).to_string()));
        assert!(SLOT_CTX >= 4096, "a slot must hold a clipped title/summary input");
        assert!(!gen.contains(&"--mmproj".to_string()));

        let cap = chat_args(std::path::Path::new("vlm.gguf"), Some(std::path::Path::new("mm.gguf")));
        assert_eq!(flag(&cap, "-np"), None, "the captioning slot keeps one budget");
        assert_eq!(flag(&cap, "-c"), Some("4096".to_string()));
        assert_eq!(flag(&cap, "--mmproj"), Some("mm.gguf".to_string()));
    }

    /// The client runs exactly `GENERATIVE_PARALLEL` calls at once, and a failed call
    /// is one result among the others, not the end of the batch (ADR-0030).
    #[tokio::test]
    async fn v0_21_5_generative_stream_keeps_the_slots_full_and_isolates_failures() {
        use futures_util::StreamExt;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let in_flight = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let results: Vec<(usize, Result<usize, String>)> = generative_stream(0..7usize, |i| {
            let in_flight = in_flight.clone();
            let peak = peak.clone();
            async move {
                let now = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                peak.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(10 + (i as u64 % 3) * 5)).await;
                in_flight.fetch_sub(1, Ordering::SeqCst);
                (i, if i == 2 { Err("model failed".to_string()) } else { Ok(i * 10) })
            }
        })
        .collect()
        .await;

        assert_eq!(peak.load(Ordering::SeqCst), GENERATIVE_PARALLEL, "every slot in use, never more");
        let mut ids: Vec<usize> = results.iter().map(|(i, _)| *i).collect();
        ids.sort_unstable();
        assert_eq!(ids, (0..7).collect::<Vec<_>>(), "every item answered, the failed one too");
        assert_eq!(results.iter().filter(|(_, r)| r.is_err()).count(), 1);
    }

    /// A Mac's model rests between the calls of a batch and never before the first; Windows' never does.
    #[tokio::test]
    async fn v0_46_a_batch_of_calls_rests_in_between_on_a_mac() {
        use futures_util::StreamExt;
        let begun = std::time::Instant::now();
        let at: Vec<Duration> = generative_stream(0..3usize, |_| async move {
            tokio::time::sleep(Duration::from_millis(40)).await;
            begun.elapsed()
        })
        .collect()
        .await;
        assert!(at[0] < Duration::from_millis(100), "the first answer waits for nothing: {at:?}");
        if cfg!(target_os = "macos") {
            assert!(at[2] >= Duration::from_millis(40 * 3 + 80 * 2), "{at:?}");
        } else {
            assert_eq!(rest_after(Duration::from_secs(3)), Duration::ZERO);
        }
        assert!(rest_after(Duration::from_secs(600)) <= REST_MAX);
    }

    /// The three generative passes call the model through `generative_stream`. A call
    /// made under a guard taken per item is one at a time again, whatever `-np` says.
    #[test]
    fn v0_21_5_every_generative_pass_runs_its_calls_in_parallel() {
        fn body<'a>(src: &'a str, name: &str) -> &'a str {
            let start = src.find(name).unwrap_or_else(|| panic!("{name} not found"));
            // The first unindented `}` closes it (the checkout may use CRLF).
            &src[start..start + src[start..].find("\n}").expect("end of fn")]
        }
        let jobs = include_str!("../jobs/mod.rs");
        let sync = include_str!("../sync/mod.rs");
        for (src, name) in [
            (jobs, "async fn drain_title_summary("),
            (sync, "async fn name_new_clusters("),
            (sync, "async fn suggest_tags_pass_scoped("),
        ] {
            let b = body(src, name);
            let at = b.find("generative_stream(").unwrap_or_else(|| panic!("{name} uses generative_stream"));
            assert_eq!(b.matches("complete_json(").count(), 1, "{name} has one model call");
            assert!(b.find("complete_json(").unwrap() > at, "{name}'s model call is inside the stream");
            assert!(!b[at..].contains("generative.lock()"), "{name} takes no guard per item");
        }
    }
}
