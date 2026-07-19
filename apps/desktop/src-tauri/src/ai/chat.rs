//! llama-server chat host (v0.5). One struct serves both the generative slot
//! (Qwen3, JSON-constrained completions) and the captioning slot (SmolVLM2 with
//! --mmproj, image messages). Same subprocess pattern as v0.4's TextEmbedder:
//! spawn on demand, health-poll, kill-on-drop, idle-kill (ADR-0009/0010).

use base64::Engine;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

/// Generation batches are chattier than embedding — longer idle window (D5 note).
const IDLE_KILL_MS: u64 = 120_000;

pub struct LlamaChat {
    server_bin: PathBuf,
    model_path: PathBuf,
    mmproj_path: Option<PathBuf>,
    port: u16,
    client: reqwest::Client,
    child: Mutex<Option<Child>>,
    last_used: Mutex<Instant>,
}

impl LlamaChat {
    pub fn new(
        server_bin: PathBuf,
        model_path: PathBuf,
        mmproj_path: Option<PathBuf>,
        port: u16,
    ) -> Self {
        Self {
            server_bin,
            model_path,
            mmproj_path,
            port,
            client: reqwest::Client::builder()
                .timeout(Duration::from_secs(300))
                .build()
                .expect("reqwest client"),
            child: Mutex::new(None),
            last_used: Mutex::new(Instant::now()),
        }
    }

    async fn ensure_started(&self) -> Result<(), String> {
        {
            let mut guard = self.child.lock().await;
            let alive = match guard.as_mut() {
                Some(ch) => matches!(ch.try_wait(), Ok(None)),
                None => false,
            };
            if !alive {
                let mut cmd = Command::new(&self.server_bin);
                cmd.args([
                    "-m",
                    &self.model_path.to_string_lossy(),
                    "--host",
                    "127.0.0.1",
                    "--port",
                    &self.port.to_string(),
                    "-ngl",
                    "99",
                    "-c",
                    "4096",
                ]);
                if let Some(mm) = &self.mmproj_path {
                    cmd.args(["--mmproj", &mm.to_string_lossy()]);
                }
                cmd.kill_on_drop(true);
                cmd.stdout(std::process::Stdio::null());
                cmd.stderr(std::process::Stdio::null());
                // Windows: llama-server.exe is a console-subsystem binary — without
                // CREATE_NO_WINDOW it pops a visible cmd window on every spawn.
                #[cfg(windows)]
                cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
                let child = cmd
                    .spawn()
                    .map_err(|e| format!("failed to spawn llama-server (chat): {e}"))?;
                *guard = Some(child);
            }
        }
        let health = format!("http://127.0.0.1:{}/health", self.port);
        for _ in 0..240 {
            // an 8B model can take a while to load from disk
            if let Ok(resp) = self.client.get(&health).send().await {
                if resp.status().is_success() {
                    return Ok(());
                }
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
        Err("llama-server (chat) did not become ready in time".into())
    }

    async fn chat(&self, messages: serde_json::Value, schema: Option<&str>) -> Result<String, String> {
        self.ensure_started().await?;
        *self.last_used.lock().await = Instant::now();

        let mut body = serde_json::json!({
            "messages": messages,
            "temperature": 0.4,
            // Qwen3: disable thinking mode for short structured tasks (D1). The
            // /no_think prefix in the system prompts is the belt to this suspender.
            "chat_template_kwargs": { "enable_thinking": false }
        });
        if let Some(s) = schema {
            let schema_val: serde_json::Value =
                serde_json::from_str(s).map_err(|e| format!("bad schema constant: {e}"))?;
            // llama-server's OpenAI-compat layer accepts a raw JSON schema here and
            // converts it to a GBNF grammar (D6 — no prose parsing ever).
            body["json_schema"] = schema_val;
        }

        let url = format!("http://127.0.0.1:{}/v1/chat/completions", self.port);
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
        let text = self.chat(messages, Some(schema)).await?;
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
        self.chat(messages, None).await
    }

    pub async fn kill_if_idle(&self) {
        let idle = self.last_used.lock().await.elapsed();
        if idle > Duration::from_millis(IDLE_KILL_MS) {
            self.shutdown().await;
        }
    }

    pub async fn shutdown(&self) {
        if let Some(mut ch) = self.child.lock().await.take() {
            let _ = ch.kill().await;
        }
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
