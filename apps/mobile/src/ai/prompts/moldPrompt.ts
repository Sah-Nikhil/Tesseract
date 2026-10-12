// v0.12 D4: transcript → draft title/summary/tags. Flat JSON shape (small-model-
// friendly, same lesson as the old extraction prompt, removed 2026-10-09).
//
// v0.21.2: the summary spec is 1-2 sentences, down from 1-3. Every generated token
// is decoded serially on the phone's CPU at single-digit tokens/second, so the
// summary length is a direct wall-clock cost, and the third sentence was rarely
// carrying anything the first two hadn't said. `timingLog` records the actual
// predicted-token count, so the saving is measurable rather than assumed.
//
// Tags are intentionally UNGROUNDED
// (no tag-vocabulary embeddings on mobile, v0.11 D3) — plain lowercase-kebab topics.
// The desktop's larger model replaces them with retrieval-grounded tags on the next
// Sync (v0.12 plan D4/D5). Do not "fix" this by shipping tag embeddings to the phone.

export const MOLD_SYSTEM_PROMPT = `You title, summarize, and tag a voice-memo transcript for a personal notes app.

Return ONLY a JSON object: {"title": "...", "summary": "...", "tags": ["...", "..."]}

Rules:
- title: the specific subject of the memo, at most 60 characters. Not generic ("Voice memo", "Note").
- summary: 1-2 sentences stating what the memo says. Never start with "This memo" or "This note".
- tags: 0-2 short lowercase-kebab-case topic labels — only real recurring topics/projects/people (e.g. "f1", "grocery-list", "project-idea"), never a mood/emotion/one-off descriptor (e.g. "excited", "crush", "financial-insecurity"). Zero tags is fine if nothing fits. Single concepts only, no sentences.
- Output VALID JSON ONLY — no preamble, no markdown, no <think>, no explanation.

Example transcript:
"Quick thought on Ferrari's strategy today — they pitted way too early under the safety car and it cost them track position. Should have covered Verstappen instead."

Example output:
{"title": "Ferrari's early pit call cost track position", "summary": "Ferrari pitted too early under the safety car, losing track position instead of covering Verstappen.", "tags": ["f1", "strategy"]}

Now produce the JSON for this transcript. Output only the JSON object.`
