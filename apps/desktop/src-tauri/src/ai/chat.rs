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
const READY_TIMEOUT: Duration = Duration::from_secs(120);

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
        let mut args = vec![
            "-m".to_string(),
            model_path.to_string_lossy().into_owned(),
            "-ngl".to_string(),
            "99".to_string(),
            "-c".to_string(),
            "4096".to_string(),
        ];
        // The captioning slot is the same binary plus a projector; the generative
        // slot has none. That is the only difference between the two hosts.
        let label = match &mmproj_path {
            Some(mm) => {
                args.push("--mmproj".to_string());
                args.push(mm.to_string_lossy().into_owned());
                "captioning"
            }
            None => "generative",
        };
        Self {
            server: LlamaServer::new(server_bin, args, port, label, READY_TIMEOUT),
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(300))
                .build()
                .expect("reqwest client"),
        }
    }

    async fn chat(
        &self,
        messages: serde_json::Value,
        schema: Option<&str>,
        max_tokens: Option<u32>,
    ) -> Result<String, String> {
        let base = self.server.endpoint().await?;
        self.server.touch().await;

        let mut body = serde_json::json!({
            "messages": messages,
            "temperature": 0.4,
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
        let messages = serde_json::json!([
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ]);
        let text = self.chat(messages, Some(schema), None).await?;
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
        self.chat(messages, None, Some(CAPTION_MAX_TOKENS)).await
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
}
