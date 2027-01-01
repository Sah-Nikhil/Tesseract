//! v0.40: which speech models this desktop needs, from the languages the user speaks (the user's
//! decision of 2026-12-23: languages are asked for, the models are chosen here).
//!
//! Whisper is always needed: it hears which language a memo is in and writes every language that
//! has no model of its own. A language with a better one is a row of [`SPECIALISTS`].
//!
//! The languages decide what is **offered and downloaded**, not what is used: a memo goes to its own
//! language's model whenever that model is installed (`hindi_engine::files`), and the languages a
//! memo may be in stay the ones it was captured with (`objects.speech_languages`).

use rusqlite::Connection;
use crate::AppHandle;
use tauri::Manager;

use crate::ai::slots::Slot;
use crate::ai::transcribe::known_languages;

/// A model that writes one language better than Whisper.
pub struct Specialist {
    /// A code of `transcribe::SPEECH_LANGUAGE_CODES`.
    pub language: &'static str,
    /// The model's name, as Settings says it.
    pub name: &'static str,
    pub slot: Slot,
}

/// One row for each such model. A new one also needs its slot, its engine in [`runs_here`], and the
/// transcriber's branch for its language.
pub const SPECIALISTS: &[Specialist] = &[Specialist { language: "hi", name: "SraVaani 1.5", slot: Slot::HindiSpeech }];

/// The models to have beside Whisper for these languages, among those `runs` says this machine can
/// run.
pub fn models_for_languages(languages: &[&str], runs: impl Fn(Slot) -> bool) -> Vec<&'static Specialist> {
    SPECIALISTS.iter().filter(|s| languages.contains(&s.language) && runs(s.slot)).collect()
}

/// The languages the user speaks: their answer, and until there is one, English with the languages
/// of the memos in the Vault, so that someone who already records in Hindi is offered its model
/// without being asked.
pub fn spoken_languages(answer: Option<&[String]>, conn: Option<&Connection>) -> Vec<&'static str> {
    if let Some(chosen) = answer {
        return in_order(chosen);
    }
    let mut codes = conn.map(memo_languages).unwrap_or_default();
    codes.push("en".to_string());
    in_order(&codes)
}

/// The known codes among these, once each, in the order setup lists them.
fn in_order(codes: &[String]) -> Vec<&'static str> {
    crate::ai::transcribe::SPEECH_LANGUAGE_CODES.into_iter().filter(|c| codes.iter().any(|x| x == c)).collect()
}

fn memo_languages(conn: &Connection) -> Vec<String> {
    let read = || -> rusqlite::Result<Vec<String>> {
        conn.prepare("SELECT DISTINCT speech_languages FROM objects WHERE deleted_at IS NULL AND speech_languages IS NOT NULL")?
            .query_map([], |r| r.get(0))?
            .collect()
    };
    let columns = read().unwrap_or_else(|e| {
        eprintln!("[speech models] could not read the memos' languages: {e}");
        Vec::new()
    });
    columns.iter().flat_map(|c| known_languages(Some(c))).map(String::from).collect()
}

/// `config.json`'s `speechLanguages`, read by the rules of `parseSpeechLanguages`
/// (`packages/shared/src/speech-setup.ts`): known codes once each in display order, never empty.
/// Missing or `null` is "never answered".
pub fn parse_stored(raw: &serde_json::Value) -> Option<Vec<String>> {
    if raw.is_null() {
        return None;
    }
    let codes: Vec<String> =
        raw.as_array().into_iter().flatten().filter_map(|c| c.as_str().map(String::from)).collect();
    let known = in_order(&codes);
    Some(owned(if known.is_empty() { vec!["en"] } else { known }))
}

/// A choice to store. Refused rather than repaired: an unknown code or an empty list is a bug in the
/// caller.
pub fn parse_choice(codes: &[String]) -> Result<Vec<String>, String> {
    if codes.is_empty() {
        return Err("choose at least one language".to_string());
    }
    if let Some(unknown) = codes.iter().find(|c| in_order(std::slice::from_ref(c)).is_empty()) {
        return Err(format!("unknown language: {unknown}"));
    }
    Ok(owned(in_order(codes)))
}

fn owned(codes: Vec<&'static str>) -> Vec<String> {
    codes.into_iter().map(String::from).collect()
}

/// Whether this machine has the engine a model needs.
pub fn runs_here(app: &AppHandle, slot: Slot) -> bool {
    match slot {
        Slot::HindiSpeech => crate::ai::hindi_engine::server_path(app).is_some(),
        _ => false,
    }
}

/// [`spoken_languages`] for the open Vault. Takes the database lock.
pub fn spoken(app: &AppHandle) -> Vec<&'static str> {
    let answer = crate::vault::read_config(app).and_then(|c| c.speech_languages);
    let state = app.state::<crate::vault::AppState>();
    let guard = state.db.lock().unwrap();
    spoken_languages(answer.as_deref(), guard.as_ref())
}

/// The models one-tap setup lists beside Whisper on this machine.
pub fn needed(app: &AppHandle) -> Vec<&'static Specialist> {
    models_for_languages(&spoken(app), |slot| runs_here(app, slot))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_40_hindi_gets_a_model_of_its_own_and_other_languages_do_not() {
        let names = |languages: &[&str], runs: bool| {
            models_for_languages(languages, |_| runs).iter().map(|s| (s.language, s.name)).collect::<Vec<_>>()
        };
        assert_eq!(names(&["en", "hi"], true), [("hi", "SraVaani 1.5")]);
        assert_eq!(names(&["hi"], true), [("hi", "SraVaani 1.5")]);
        assert_eq!(names(&["en", "es", "fr", "de", "pt", "it", "ja"], true), []);
        assert_eq!(names(&["en", "hi"], false), [], "a Mac, or a build without the engine");
    }

    #[test]
    fn v0_40_every_specialist_is_a_known_language_with_one_model() {
        for s in SPECIALISTS {
            assert!(crate::ai::transcribe::SPEECH_LANGUAGE_CODES.contains(&s.language));
            let [model] = crate::ai::slots::models_for(s.slot) else { panic!("{}: one model", s.name) };
            assert!(model.label.starts_with(s.name), "Settings names the model as its own row does");
            assert_eq!(SPECIALISTS.iter().filter(|o| o.language == s.language).count(), 1);
        }
    }

    #[test]
    fn v0_40_an_unanswered_question_is_answered_by_the_memos_in_the_vault() {
        let v = crate::test_support::TestVault::new();
        let memo = |id: &str, languages: Option<&str>, deleted: Option<i64>| {
            v.conn
                .execute(
                    "INSERT INTO objects (id, type, source, created_at, modified_at, speech_languages, deleted_at) \
                     VALUES (?1, 'voice_memo', 'mobile', 1, 1, ?2, ?3)",
                    rusqlite::params![id, languages, deleted],
                )
                .unwrap();
        };
        assert_eq!(spoken_languages(None, None), ["en"], "no Vault is open");
        memo("desktop", None, None);
        memo("trashed", Some(r#"["ja"]"#), Some(5));
        assert_eq!(spoken_languages(None, Some(&v.conn)), ["en"]);
        memo("spanish", Some(r#"["es"]"#), None);
        memo("hindi", Some(r#"["en","hi"]"#), None);
        assert_eq!(spoken_languages(None, Some(&v.conn)), ["en", "hi", "es"]);
        let answer = ["fr".to_string()];
        assert_eq!(spoken_languages(Some(&answer), Some(&v.conn)), ["fr"], "an answer outranks the memos");
    }

    #[test]
    fn v0_40_a_choice_is_stored_in_order_and_a_bad_one_refused() {
        let list = |codes: &[&str]| codes.iter().map(|c| c.to_string()).collect::<Vec<_>>();
        assert_eq!(parse_choice(&list(&["hi", "en", "hi"])).unwrap(), ["en", "hi"]);
        assert!(parse_choice(&list(&["en", "xx"])).unwrap_err().contains("xx"));
        assert!(parse_choice(&[]).is_err());
    }
}
