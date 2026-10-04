//! All generative prompts as versioned constants (v0.5 D6). Prompts are code:
//! change ⇒ bump the version comment. Every task is JSON-schema constrained at the
//! llama-server level, so outputs never need prose parsing.

/// v1 — cluster naming (runs during Sync only, D2).
pub const NAME_CLUSTER_SYSTEM: &str = "/no_think You name groups of personal notes. \
Reply with a specific, concise label, 1-4 words, Title Case. Avoid generic words \
(Misc, Stuff, Notes, Items, General).";

pub const NAME_CLUSTER_SCHEMA: &str = r#"{
  "type": "object",
  "properties": { "name": { "type": "string", "maxLength": 40 } },
  "required": ["name"]
}"#;

/// v2 (2026-08-10) — title + summary (background job, D2: AI-owned display fields).
///
/// v1 was three lines with no worked example and no anti-generic rule, and it lost to
/// the phone's `moldPrompt.ts` — a **1.7B** model with a rubric and a few-shot example
/// beat this **8B** one on the same task, observed in daily use. Since `jobs::mod.rs`
/// re-enqueues every `mobile_draft` Object for this prompt (v0.12 D5), the desktop pass
/// was overwriting the better title with the worse one on every Sync. The rubric and
/// example below are ported from that mobile prompt, generalised from voice memos to
/// every Object Type, because `embed_input_for` feeds this a Note body, a transcript, a
/// caption or a bookmark's text indiscriminately.
///
/// The summary stays at **1-3** sentences where mobile's is now 1-2: mobile shortened
/// it to buy decode time on a phone CPU at single-digit tokens/second, and this slot
/// runs an 8B on a GPU where length is nearly free. The divergence is deliberate.
///
/// Tags are NOT part of this job — `SUGGEST_TAGS_SYSTEM` owns them and is grounded by
/// retrieval over the real vocabulary (D7). Don't merge the two.
pub const TITLE_SUMMARY_SYSTEM: &str = r#"/no_think You title and summarize personal notes.

title: the specific subject, at most 60 characters. Never generic — "Note", "Voice memo", "Untitled", "Thoughts", "Update" and "Meeting notes" are all failures. Name what this one is actually about, so it is recognisable in a list of hundreds.

summary: 1-3 sentences stating what the note says. Never start with "This note", "This memo" or "The author".

Example note:
"Quick thought on Ferrari's strategy today — they pitted way too early under the safety car and it cost them track position. Should have covered Verstappen instead."

Example output:
{"title": "Ferrari's early pit call cost track position", "summary": "Ferrari pitted too early under the safety car, losing track position instead of covering Verstappen."}"#;

pub const TITLE_SUMMARY_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "title": { "type": "string", "maxLength": 80 },
    "summary": { "type": "string", "maxLength": 500 }
  },
  "required": ["title", "summary"]
}"#;

/// v3 (v0.15 Part C) — tag suggestion (runs during Sync only, D2; grounded by
/// nearest tags, D7, and the note's Collection vocabulary, D8). Tightened rubric +
/// invention bar: the un-rubric'd v2 prompt let the model mint junk one-off tags
/// ("internship-reflection", "crush", "financial-insecurity") that then polluted
/// the vocabulary the prompt itself said to "prefer" — see docs/records/KNOWN_ISSUES.md §v0.15.
///
/// v4 (v0.31.26, ADR-0052): "at most 1 new tag, or 2 when none of the existing tags
/// fit", with `SUGGEST_TAGS_SCHEMA`'s `new.maxItems` back at 2. Weak existing tags used to
/// fill the three places before the one exact new tag (nine recipes, no food tag); the
/// application now keeps a place for a new tag (`sync::split_tag_budget`). v3's rubric
/// stays word for word, and the phase's tag test counts the new tags minted (the plan's
/// exit criterion 4).
pub const SUGGEST_TAGS_SYSTEM: &str = "/no_think You tag personal notes. A tag is a \
reusable topic, project, person, or domain — before applying one, ask: would 5+ \
future notes plausibly share this tag? If not, skip it. Never tag emotions, moods, \
or one-off descriptors (e.g. 'crush', 'financial-insecurity', 'internship-reflection') \
— those describe a single note, not a recurring topic. Returning zero tags is \
correct and preferred over forcing a weak one. Prefer the provided existing tags \
over inventing new ones. Only invent a new tag when nothing existing fits AND the \
topic clearly recurs — at most 1 new tag, or 2 when none of the existing tags fit. \
When the note belongs to a collection, \
strongly prefer the tags already common in that collection. New tags are \
lowercase-kebab-case single concepts. At most 3 tags. When the note lists tags \
it already has, never repeat one of them — they are applied already; suggest only what \
is genuinely missing, and returning nothing is the right answer when nothing is.";

pub const SUGGEST_TAGS_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "existing": { "type": "array", "items": { "type": "string" }, "maxItems": 3 },
    "new": { "type": "array", "items": { "type": "string" }, "maxItems": 2 }
  },
  "required": ["existing", "new"]
}"#;

/// v1 — VLM caption (captioning slot; single call returns description + legible text).
pub const CAPTION_PROMPT: &str = "Describe this image in 1-2 factual sentences for \
search purposes. Then list any legible text in the image verbatim.";

/// v0.14 D9: filename/note-title context for the captioner — the model never sees
/// the filename otherwise, so a name like `hackerhut.png` (or the Note it's inlined
/// in) is otherwise lost signal. `None` reproduces `CAPTION_PROMPT` byte-for-byte
/// (no behavior change for any caller that hasn't looked up a title).
pub fn caption_prompt(context: Option<&str>) -> String {
    match context {
        Some(ctx) => format!(
            "{CAPTION_PROMPT}\nContext: {ctx}. Use this only as a hint to identify the \
subject; describe only what is actually visible in the image."
        ),
        None => CAPTION_PROMPT.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn required_fields(schema: &str) -> Vec<String> {
        let v: serde_json::Value = serde_json::from_str(schema).expect("schema constant must be valid JSON");
        v.get("required")
            .and_then(|r| r.as_array())
            .expect("schema must declare required fields")
            .iter()
            .filter_map(|f| f.as_str().map(str::to_string))
            .collect()
    }

    #[test]
    fn v0_5_prompt_schemas_parse_as_json() {
        assert_eq!(required_fields(NAME_CLUSTER_SCHEMA), vec!["name"]);
        assert_eq!(required_fields(TITLE_SUMMARY_SCHEMA), vec!["title", "summary"]);
        assert_eq!(required_fields(SUGGEST_TAGS_SCHEMA), vec!["existing", "new"]);
    }

    /// v2's few-shot example is only useful while it demonstrates the shape the schema
    /// actually constrains the model to. A field added to `TITLE_SUMMARY_SCHEMA` without
    /// updating the example would leave the prompt teaching the wrong output — silently,
    /// since the grammar would still force valid JSON and the model would just guess at
    /// the field the example never showed it.
    #[test]
    fn v0_21_2_title_summary_example_matches_its_schema() {
        let start = TITLE_SUMMARY_SYSTEM.rfind('{').expect("prompt must carry a worked example");
        let end = TITLE_SUMMARY_SYSTEM.rfind('}').expect("example must be a JSON object");
        let example: serde_json::Value = serde_json::from_str(&TITLE_SUMMARY_SYSTEM[start..=end])
            .expect("the example in the prompt must be valid JSON");

        for field in required_fields(TITLE_SUMMARY_SCHEMA) {
            assert!(
                example.get(&field).and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty()),
                "the worked example must demonstrate the required field `{field}`"
            );
        }

        // The prompt asks for at most 60 characters; an example that broke its own rule
        // would be the strongest signal in the prompt, and it would be wrong.
        let title = example["title"].as_str().unwrap();
        assert!(title.chars().count() <= 60, "example title is {} chars", title.chars().count());
    }

    #[test]
    fn v0_14_caption_prompt_none_matches_base_prompt_byte_for_byte() {
        assert_eq!(caption_prompt(None), CAPTION_PROMPT);
    }

    #[test]
    fn v0_14_caption_prompt_some_appends_context() {
        let out = caption_prompt(Some("hackerhut.png"));
        assert!(out.starts_with(CAPTION_PROMPT));
        assert!(out.contains("Context: hackerhut.png"));
    }

    #[test]
    fn v0_14_suggest_tags_system_mentions_collection_preference() {
        assert!(SUGGEST_TAGS_SYSTEM.contains("collection"), "D8: prompt must steer toward collection vocabulary");
    }

    /// v0.15 Part C: the rubric must state tags are reusable topics/projects/people/
    /// domains, explicitly forbid emotion/mood/one-off tagging, and say zero tags is
    /// an acceptable (preferred) outcome — the fix for the junk-tag pollution loop.
    #[test]
    fn v0_15_suggest_tags_system_states_reusability_rubric() {
        assert!(SUGGEST_TAGS_SYSTEM.contains("reusable"), "must define what makes a good tag");
        assert!(SUGGEST_TAGS_SYSTEM.contains("emotion"), "must forbid emotion tagging");
        assert!(SUGGEST_TAGS_SYSTEM.contains("zero tags"), "must say returning none is fine");
    }

    /// v0.31.26 (ADR-0052), was v0.15's "maxItems is one": the model may name a second new
    /// tag again, for a note none of the existing tags fit. v0.15 Part C had tightened 2 to
    /// 1 over junk one-off tags; its rubric (the test above) stays, and the application
    /// still decides how many land (`sync::split_tag_budget`), capped at the same number
    /// (`MAX_NEW_TAGS`) in case a model ignores the schema. The prompt must say when.
    #[test]
    fn v0_31_26_suggest_tags_allows_a_second_new_tag_only_when_nothing_fits() {
        let v: serde_json::Value = serde_json::from_str(SUGGEST_TAGS_SCHEMA).unwrap();
        let max_items = v["properties"]["new"]["maxItems"].as_i64().unwrap();
        assert_eq!(max_items, 2, "a second new tag, for a note no existing tag fits");
        assert_eq!(max_items as usize, crate::sync::config::MAX_NEW_TAGS, "the application cap mirrors the schema");
        assert!(
            SUGGEST_TAGS_SYSTEM.contains("at most 1 new tag, or 2 when none of the existing tags fit"),
            "the prompt says when a second new tag is allowed"
        );
    }
}
