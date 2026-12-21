//! v0.37.2 (the user's decision of 2026-12-22): a memo captured in English and another language
//! is not written in English on a guess.
//!
//! `Transcriber::memo_language` decodes in the most probable of the memo's languages. When that is
//! wrongly English, Whisper does not write bad Hindi: it writes a fluent English *paraphrase*, in
//! Latin letters, which the script rule (`ai::scripts`) accepts because Latin is one of the memo's
//! scripts. Nothing downstream can tell.
//!
//! So English is checked when Whisper was not sure of it ([`doubtful_english`]): the first 30 s
//! (all that detection hears) are decoded once in English and once in the other language, and the
//! other language is used when Whisper is clearly more confident in what it wrote there
//! ([`other_language_wins`]). The two decodes only choose the language; the transcript is then
//! made by the same request as every other memo's. No language is named here: the other one is
//! the memo's own.
//!
//! The numbers come from `docs/plans/v0.37.2-phone-or-desktop.md` § "Hindi heard as English".

use crate::ai::scripts::{dominant_script, language_scripts, stand_ins_of};

/// Below this probability of English, a memo that would be decoded in English is checked. English
/// speech is almost always above 0.99, Indian-accented English included.
pub const SURE_ENGLISH: f64 = 0.9;

/// How much higher the other language's average log-probability per token must be to replace
/// English: when Whisper heard English more likely than not, and when it did not. On English clips
/// it was at most 0.05 higher.
pub const CLEARLY_BETTER: f64 = 0.25;
pub const CLEARLY_BETTER_WHEN_NOT_ENGLISH: f64 = 0.1;

/// How many different words a decode must hold to have said something. A recording with no speech
/// is never sure English either: English writes "." or "so" there, and Hindi "wins" with invented
/// words. A memo that said nothing must stay one.
const MIN_DIFFERENT_WORDS: usize = 2;

/// The probability of the other language at which an English decode that said nothing is no sign
/// of a silent recording (English gives up on some clear Hindi with one word, "foreign"). On
/// recordings with no speech no other language came near it.
const HEARD_THE_OTHER: f64 = 0.1;

/// How much of the memo the two decodes hear, in milliseconds: what detection heard.
const HEARD_MS: u32 = 30_000;

/// How a doubtful memo was settled, for the record (`jobs::record_language_check`). No words of
/// the memo.
#[derive(Debug, Clone, PartialEq)]
pub struct LanguageCheck {
    /// The language the memo is decoded in: `"en"`, or [`LanguageCheck::other`].
    pub kept: &'static str,
    pub other: &'static str,
    /// Whisper's probability of each language.
    pub english_probability: f64,
    pub other_probability: f64,
    /// Average log-probability per token of each decode; `None` when it gave nothing to judge.
    pub english_logprob: Option<f64>,
    pub other_logprob: Option<f64>,
}

/// What detection said about a memo that needs the check ([`doubtful_english`]).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Doubt {
    pub other: &'static str,
    pub english_probability: f64,
    pub other_probability: f64,
}

/// The language to check a memo against, with Whisper's probabilities: `None` when the
/// memo was not going to be decoded in English, English is the only language it was captured in,
/// Whisper was sure, or the detection reply carries no probabilities (an older server).
///
/// With several other languages, the most probable one, counting a stand-in's share (Urdu counts
/// for Hindi); on a tie, the first in the shared table. whisper-server leaves out probabilities
/// under 0.001, so a missing one is 0.
pub fn doubtful_english(detection: &str, allowed: &[&'static str], picked: &str) -> Option<Doubt> {
    if picked != "en" {
        return None;
    }
    let reply: serde_json::Value = serde_json::from_str(detection.trim()).ok()?;
    let probabilities = reply.get("language_probabilities")?.as_object()?;
    let of = |code: &str| probabilities.get(code).and_then(|p| p.as_f64()).unwrap_or(0.0);
    let english = of("en");
    if english >= SURE_ENGLISH {
        return None;
    }
    let mut best: Option<(&'static str, f64)> = None;
    for &code in allowed.iter().filter(|c| **c != "en") {
        let p = of(code) + stand_ins_of(code).into_iter().map(of).sum::<f64>();
        if best.is_none_or(|(_, b)| p > b) {
            best = Some((code, p));
        }
    }
    best.map(|(other, p)| Doubt { other, english_probability: english, other_probability: p })
}

/// The `/inference` fields of one of the two decodes: the memo's first 30 s in `language`, with
/// each segment's confidence (`verbose_json`; timestamps stay off through the server's `-nt`, so
/// the words are the transcript request's). `temperature_inc` 0 turns off the retries at a higher
/// temperature: they run on nearly every wrong-language decode, took up to 25 s on a 15 s clip,
/// and only a first attempt's confidence compares fairly.
pub fn heard_fields(language: &str) -> Vec<(&'static str, String)> {
    vec![
        ("response_format", "verbose_json".into()),
        ("temperature", "0.0".into()),
        ("temperature_inc", "0.0".into()),
        ("no_language_probabilities", "true".into()),
        ("duration", HEARD_MS.to_string()),
        ("language", language.to_string()),
    ]
}

/// One decode's average log-probability per token and its text, or `None` when it wrote nothing
/// or the reply has no confidence. whisper-server averages each segment over its tokens and the
/// end marker, so segments are weighted by tokens + 1.
pub fn heard_confidence(reply: &str) -> Option<(f64, String)> {
    let reply: serde_json::Value = serde_json::from_str(reply.trim()).ok()?;
    let (mut total, mut weight, mut text) = (0.0, 0.0, String::new());
    for segment in reply.get("segments")?.as_array()? {
        let tokens = segment.get("tokens").and_then(|t| t.as_array()).map_or(0, Vec::len);
        let Some(average) = segment.get("avg_logprob").and_then(|l| l.as_f64()) else { continue };
        if tokens == 0 {
            continue;
        }
        let w = (tokens + 1) as f64;
        total += average * w;
        weight += w;
        text.push_str(segment.get("text").and_then(|t| t.as_str()).unwrap_or(""));
    }
    if weight == 0.0 || text.trim().is_empty() {
        return None;
    }
    Some((total / weight, text.trim().to_string()))
}

/// Whether the memo is the other language rather than English. All of:
/// - its decode is in a script it is written in (Whisper told to write Hindi sometimes writes the
///   English it hears);
/// - something was said: both decodes hold [`MIN_DIFFERENT_WORDS`], or the other's does and
///   detection heard that language ([`HEARD_THE_OTHER`]);
/// - its decode is clearly more confident.
///
/// English stays when either decode gave nothing to judge.
pub fn other_language_wins(english: Option<&(f64, String)>, other: Option<&(f64, String)>, doubt: &Doubt) -> bool {
    let (Some((en, en_text)), Some((o, text))) = (english, other) else { return false };
    let in_its_script = dominant_script(text).is_some_and(|s| language_scripts(doubt.other).contains(&s));
    let said_something = different_words(text) >= MIN_DIFFERENT_WORDS
        && (different_words(en_text) >= MIN_DIFFERENT_WORDS || doubt.other_probability >= HEARD_THE_OTHER);
    let lead = if doubt.english_probability >= 0.5 { CLEARLY_BETTER } else { CLEARLY_BETTER_WHEN_NOT_ENGLISH };
    in_its_script && said_something && o - en >= lead
}

/// Different words that hold a letter, punctuation at their ends aside.
fn different_words(text: &str) -> usize {
    text.split_whitespace()
        .map(|w| w.trim_matches(|c: char| c.is_ascii_punctuation() || c == '।').to_lowercase())
        .filter(|w| w.chars().any(char::is_alphabetic))
        .collect::<std::collections::HashSet<_>>()
        .len()
}

/// The language a memo is decoded in, from its detection reply and the language picked from it,
/// and the check when one ran. `run` decodes the memo's start in a language and returns the reply
/// (whisper-server in production, a stand-in in the tests). A decode that fails changes nothing:
/// the memo is decoded as picked.
pub async fn settle_language<F, Fut>(
    detection: &str,
    allowed: &[&'static str],
    picked: String,
    run: F,
) -> (String, Option<LanguageCheck>)
where
    F: Fn(&'static str) -> Fut,
    Fut: std::future::Future<Output = Result<String, String>>,
{
    let Some(doubt) = doubtful_english(detection, allowed, &picked) else {
        return (picked, None);
    };
    let other = doubt.other;
    let (Ok(english_reply), Ok(other_reply)) = (run("en").await, run(other).await) else {
        return (picked, None);
    };
    let (en, o) = (heard_confidence(&english_reply), heard_confidence(&other_reply));
    let kept = if other_language_wins(en.as_ref(), o.as_ref(), &doubt) { other } else { "en" };
    let check = LanguageCheck {
        kept,
        other,
        english_probability: doubt.english_probability,
        other_probability: doubt.other_probability,
        english_logprob: en.map(|(l, _)| l),
        other_logprob: o.map(|(l, _)| l),
    };
    (kept.to_string(), Some(check))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::transcribe::pick_detected_language;
    use std::sync::Mutex;

    const HINDI: &str = "मैं आज बहुत थक गया हूँ";
    const PARAPHRASE: &str = "I'm very tired. I'm a little tired. I'm a little tired.";

    /// A detection reply as whisper-server b5130 writes it (probabilities under 0.001 left out).
    fn detection(probabilities: serde_json::Value) -> String {
        serde_json::json!({ "task": "transcribe", "text": "", "segments": [], "language_probabilities": probabilities }).to_string()
    }

    /// A decode's reply: one segment of `tokens` tokens at `average`.
    fn reply(average: f64, tokens: usize, text: &str) -> String {
        serde_json::json!({ "text": text, "segments": [{ "id": 0, "text": text, "tokens": vec![1; tokens], "avg_logprob": average }] })
            .to_string()
    }

    /// The whole choice for one memo, with whisper-server replaced by `answers` (language, reply):
    /// the language it is decoded in, the check, and the languages that were tried.
    async fn settle(
        detection: &str,
        allowed: &[&'static str],
        answers: &[(&str, Result<String, String>)],
    ) -> (String, Option<LanguageCheck>, Vec<&'static str>) {
        let tried = Mutex::new(Vec::new());
        let picked = pick_detected_language(detection, allowed).unwrap();
        let (kept, check) = settle_language(detection, allowed, picked, |language| {
            tried.lock().unwrap().push(language);
            let answer = answers.iter().find(|(l, _)| *l == language).expect("an unexpected language was tried").1.clone();
            async move { answer }
        })
        .await;
        (kept, check, tried.into_inner().unwrap())
    }

    /// The numbers whisper-server gave for the user's own mixed memo on 2026-12-22 (English 0.466,
    /// Hindi 0.461: decoded in English, it came out as a paraphrase).
    #[tokio::test]
    async fn v0_37_2_a_hindi_memo_heard_as_unsure_english_is_decoded_in_hindi() {
        let heard = detection(serde_json::json!({ "en": 0.466, "hi": 0.461, "ur": 0.027 }));
        let answers = [("en", Ok(reply(-0.58, 29, PARAPHRASE))), ("hi", Ok(reply(-0.16, 127, HINDI)))];
        let (kept, check, tried) = settle(&heard, &["en", "hi"], &answers).await;
        assert_eq!(kept, "hi");
        assert_eq!(tried, vec!["en", "hi"]);
        let check = check.unwrap();
        assert_eq!((check.kept, check.other, check.english_probability), ("hi", "hi", 0.466));
        assert!((check.other_logprob.unwrap() + 0.16).abs() < 1e-9);
    }

    /// Hindi heard as some third language (Indonesian, on two FLEURS clips): English is only the
    /// better of two near-zero probabilities, and Hindi is not listed at all.
    #[tokio::test]
    async fn v0_37_2_english_picked_from_almost_nothing_is_checked() {
        let heard = detection(serde_json::json!({ "id": 0.93, "en": 0.002 }));
        let answers = [("en", Ok(reply(-1.59, 9, "This is the first step."))), ("hi", Ok(reply(-0.38, 61, HINDI)))];
        assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "hi");
    }

    #[tokio::test]
    async fn v0_37_2_clear_english_is_never_decoded_twice() {
        let heard = detection(serde_json::json!({ "en": 0.98, "hi": 0.004 }));
        assert_eq!(settle(&heard, &["en", "hi"], &[]).await, ("en".to_string(), None, vec![]));
        // Nor is a memo already going to be decoded in the other language.
        let heard = detection(serde_json::json!({ "en": 0.12, "hi": 0.67 }));
        assert_eq!(settle(&heard, &["en", "hi"], &[]).await, ("hi".to_string(), None, vec![]));
    }

    /// Indian-accented English Whisper was unsure of (0.703, CMU ARCTIC): the check runs, and
    /// English stays because the Hindi decode is the less confident one.
    #[tokio::test]
    async fn v0_37_2_unsure_english_that_is_english_stays_english() {
        let heard = detection(serde_json::json!({ "en": 0.703, "hi": 0.184 }));
        let answers = [("en", Ok(reply(-0.20, 12, "He was a wise man."))), ("hi", Ok(reply(-0.70, 40, HINDI)))];
        let (kept, check, _) = settle(&heard, &["en", "hi"], &answers).await;
        assert_eq!(kept, "en");
        assert_eq!(check.unwrap().kept, "en");
    }

    #[tokio::test]
    async fn v0_37_2_a_small_lead_does_not_replace_english() {
        let heard = detection(serde_json::json!({ "en": 0.69, "hi": 0.21 }));
        let answers = [("en", Ok(reply(-0.46, 8, PARAPHRASE))), ("hi", Ok(reply(-0.30, 8, HINDI)))];
        assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "en");
        // The same lead is enough once Whisper heard English as less likely than not, but not a
        // smaller one.
        let heard = detection(serde_json::json!({ "en": 0.22, "hi": 0.12 }));
        assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "hi");
        let answers = [("en", Ok(reply(-0.46, 8, PARAPHRASE))), ("hi", Ok(reply(-0.40, 8, HINDI)))];
        assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "en");
    }

    /// English gives up on some Hindi with one word. That is not silence when detection heard
    /// Hindi (a FLEURS clip: English 0.492, Hindi 0.389, "foreign").
    #[tokio::test]
    async fn v0_37_2_one_english_word_is_not_silence_when_hindi_was_heard() {
        let heard = detection(serde_json::json!({ "en": 0.492, "hi": 0.389 }));
        let answers = [("en", Ok(reply(-1.30, 1, "foreign"))), ("hi", Ok(reply(-0.50, 154, HINDI)))];
        assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "hi");
    }

    /// Room tone from the user's memos (2026-12-22): Whisper is half sure of English, and forced to
    /// Hindi it invents words, more confidently than English's "." or "so". Nothing was said, so
    /// the memo must stay as it was, not become those words.
    #[tokio::test]
    async fn v0_37_2_a_recording_with_no_speech_is_not_given_a_hindi_word() {
        let heard = detection(serde_json::json!({ "en": 0.66 }));
        for invented in ["झाल", "लग लग लग लग लग", "लुट, लुट।"] {
            let answers = [("en", Ok(reply(-1.36, 1, "."))), ("hi", Ok(reply(-0.54, 4, invented)))];
            assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "en", "{invented}");
            // Also when English wrote a sentence there.
            let answers = [("en", Ok(reply(-1.36, 5, "Thank you for watching."))), ("hi", Ok(reply(-0.54, 4, invented)))];
            assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "en", "{invented}");
        }
        // A 21 s memo of nothing: Hindi invented five different words.
        let heard = detection(serde_json::json!({ "en": 0.881 }));
        let answers = [("en", Ok(reply(-1.10, 1, "so"))), ("hi", Ok(reply(-0.44, 20, "अब बाद प्रफ प्रफ लाद प्रफ लुट पाल")))];
        assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "en");
    }

    /// Told to write Hindi, Whisper sometimes writes the English it hears, confidently. That is
    /// not a Hindi transcript.
    #[tokio::test]
    async fn v0_37_2_a_second_decode_in_english_letters_does_not_win_for_hindi() {
        let heard = detection(serde_json::json!({ "en": 0.6 }));
        let answers = [("en", Ok(reply(-0.60, 20, "Buy oat milk."))), ("hi", Ok(reply(-0.05, 20, "Buy oat milk.")))];
        assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "en");
    }

    /// The rule names no language: Spanish, which shares English's letters, and the most probable
    /// of two others, with Urdu's share counted for Hindi.
    #[tokio::test]
    async fn v0_37_2_the_check_works_for_any_second_language() {
        let heard = detection(serde_json::json!({ "en": 0.4, "es": 0.35, "pt": 0.2 }));
        let answers = [("en", Ok(reply(-0.9, 12, "I am very tired today."))), ("es", Ok(reply(-0.1, 12, "Hoy estoy muy cansado.")))];
        assert_eq!(settle(&heard, &["en", "es"], &answers).await.0, "es");
        let heard = detection(serde_json::json!({ "en": 0.4, "es": 0.1, "hi": 0.05, "ur": 0.3 }));
        assert_eq!(doubtful_english(&heard, &["en", "hi", "es"], "en"), Some(Doubt { other: "hi", english_probability: 0.4, other_probability: 0.35 }));
    }

    /// A decode that fails, or writes nothing, leaves the memo as it was before this check.
    #[tokio::test]
    async fn v0_37_2_a_failed_check_changes_nothing() {
        let heard = detection(serde_json::json!({ "en": 0.4, "hi": 0.3 }));
        let died = Err("whisper-server died".to_string());
        let answers = [("en", Ok(reply(-0.9, 9, PARAPHRASE))), ("hi", died)];
        let (kept, check, _) = settle(&heard, &["en", "hi"], &answers).await;
        assert_eq!((kept.as_str(), check), ("en", None));
        let answers = [("en", Ok(r#"{"text":"","segments":[]}"#.to_string())), ("hi", Ok(reply(-0.1, 9, HINDI)))];
        assert_eq!(settle(&heard, &["en", "hi"], &answers).await.0, "en");
        // An older server's reply with no probabilities: nothing says English was unsure.
        assert_eq!(doubtful_english(r#"{"language":"english"}"#, &["en", "hi"], "en"), None);
    }

    /// Segments count by their tokens (and the end marker whisper-server averages over).
    #[test]
    fn v0_37_2_confidence_is_per_token_across_segments() {
        let two = r#"{"segments":[{"text":" a","tokens":[1,2,3],"avg_logprob":-0.1},{"text":" b","tokens":[1],"avg_logprob":-0.7}]}"#;
        let (average, text) = heard_confidence(two).unwrap();
        assert!((average + 0.3).abs() < 1e-9, "{average}");
        assert_eq!(text, "a b");
        assert_eq!(heard_confidence("not json"), None);
    }

    /// The two decodes hear what detection heard, once, with the confidence in the reply.
    #[test]
    fn v0_37_2_the_check_asks_for_one_attempt_at_the_first_30_seconds() {
        let fields = heard_fields("hi");
        for want in [("response_format", "verbose_json"), ("temperature_inc", "0.0"), ("duration", "30000"), ("language", "hi")] {
            assert!(fields.contains(&(want.0, want.1.to_string())), "{want:?}");
        }
        assert!(!fields.iter().any(|(k, _)| *k == "no_timestamps"), "the server's -nt holds, as for the transcript");
    }
}
