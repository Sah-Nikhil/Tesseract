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

/// v1 — title + summary (background job, D2: AI-owned display fields).
pub const TITLE_SUMMARY_SYSTEM: &str = "/no_think You title and summarize personal \
notes. The title states the specific subject in at most 60 characters. The summary \
is 1-3 sentences stating what the note says — never start with 'This note'.";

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
/// the vocabulary the prompt itself said to "prefer" — see KNOWN_ISSUES.md §v0.15.
pub const SUGGEST_TAGS_SYSTEM: &str = "/no_think You tag personal notes. A tag is a \
reusable topic, project, person, or domain — before applying one, ask: would 5+ \
future notes plausibly share this tag? If not, skip it. Never tag emotions, moods, \
or one-off descriptors (e.g. 'crush', 'financial-insecurity', 'internship-reflection') \
— those describe a single note, not a recurring topic. Returning zero tags is \
correct and preferred over forcing a weak one. Prefer the provided existing tags \
over inventing new ones. Only invent a new tag when nothing existing fits AND the \
topic clearly recurs — at most 1 new tag. When the note belongs to a collection, \
strongly prefer the tags already common in that collection. New tags are \
lowercase-kebab-case single concepts. At most 5 tags total.";

pub const SUGGEST_TAGS_SCHEMA: &str = r#"{
  "type": "object",
  "properties": {
    "existing": { "type": "array", "items": { "type": "string" }, "maxItems": 5 },
    "new": { "type": "array", "items": { "type": "string" }, "maxItems": 1 }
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

    #[test]
    fn v0_15_suggest_tags_schema_new_max_items_is_one() {
        let v: serde_json::Value = serde_json::from_str(SUGGEST_TAGS_SCHEMA).unwrap();
        let max_items = v["properties"]["new"]["maxItems"].as_i64().unwrap();
        assert_eq!(max_items, 1, "the invention bar tightened from 2 new tags to 1 (v0.15 Part C)");
    }
}
