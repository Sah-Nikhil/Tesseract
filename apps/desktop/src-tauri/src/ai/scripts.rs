//! v0.37.1 — a memo's transcript must be written in the script of one of the languages it was
//! captured in (the user's decision of 2026-12-16). Whisper picks among about a hundred languages
//! when it detects, and wrote a plain Hindi memo as Urdu in Arabic script (device run F2), which
//! the romanizer, the loanword matcher and the learned spellings cannot read: they start from
//! Devanagari.
//!
//! The data is `packages/shared/speech/language-scripts.json`, shared with the phone
//! (`packages/shared/src/language-scripts.ts`); `packages/shared/speech/script-cases.json` holds
//! the cases both run, so the two devices decide alike. The rule, after every decode:
//!
//! 1. The transcript's dominant script ([`dominant_script`]) is one of the memo's languages'
//!    scripts ([`script_fits`]): keep it.
//! 2. Otherwise decode once more, forced to [`redecode_language`].
//! 3. Still wrong: [`convert_script`] gets one chance (none exists yet; see the v0.37.1 plan).
//! 4. Still wrong: nothing is stored, and the memo says [`wrong_script_message`] with
//!    "Transcribe again". The recording is kept.

use std::collections::HashMap;
use std::sync::OnceLock;

const TABLE_JSON: &str = include_str!("../../../../../packages/shared/speech/language-scripts.json");

/// ISO 15924 for a letter in none of the table's scripts.
pub const UNKNOWN_SCRIPT: &str = "Zzzz";

#[derive(serde::Deserialize)]
struct Language {
    code: String,
    name: String,
    scripts: Vec<String>,
}

#[derive(serde::Deserialize)]
struct Script {
    script: String,
    ranges: Vec<String>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawTable {
    languages: Vec<Language>,
    detection_stand_ins: HashMap<String, String>,
    scripts: Vec<Script>,
}

struct Table {
    /// In the table's order: the rank of a language.
    languages: Vec<Language>,
    /// Detected language → the chosen language it stands in for.
    stand_ins: HashMap<String, String>,
    /// (script, inclusive code-point ranges), in the table's order: the tie-break.
    scripts: Vec<(String, Vec<(u32, u32)>)>,
}

fn table() -> &'static Table {
    static TABLE: OnceLock<Table> = OnceLock::new();
    TABLE.get_or_init(|| {
        let raw: RawTable = serde_json::from_str(TABLE_JSON).expect("language-scripts.json matches its shape");
        let scripts = raw
            .scripts
            .into_iter()
            .map(|s| (s.script, s.ranges.iter().filter_map(|r| parse_range(r)).collect()))
            .collect();
        Table { languages: raw.languages, stand_ins: raw.detection_stand_ins, scripts }
    })
}

fn parse_range(r: &str) -> Option<(u32, u32)> {
    let (from, to) = r.split_once('-')?;
    Some((u32::from_str_radix(from, 16).ok()?, u32::from_str_radix(to, 16).ok()?))
}

/// The codes the table knows, in its order (the same as `SPEECH_LANGUAGE_CODES`; a test keeps
/// them equal).
pub fn table_codes() -> Vec<&'static str> {
    table().languages.iter().map(|l| l.code.as_str()).collect()
}

/// The table's name for a language, for the failure message.
pub fn language_name(code: &str) -> String {
    table().languages.iter().find(|l| l.code == code).map(|l| l.name.clone()).unwrap_or_else(|| code.to_string())
}

/// The scripts a language is written in; an unknown code has none.
pub fn language_scripts(code: &str) -> Vec<&'static str> {
    table()
        .languages
        .iter()
        .find(|l| l.code == code)
        .map(|l| l.scripts.iter().map(String::as_str).collect())
        .unwrap_or_default()
}

/// The chosen language a detected one stands in for (`ur` → `hi`), if any.
pub fn stand_in_for(detected: &str) -> Option<&'static str> {
    table().stand_ins.get(detected).map(String::as_str)
}

/// The detected languages that stand in for a chosen one (`hi` → `ur`).
pub fn stand_ins_of(code: &str) -> Vec<&'static str> {
    table().stand_ins.iter().filter(|(_, chosen)| *chosen == code).map(|(heard, _)| heard.as_str()).collect()
}

fn script_of(c: char) -> &'static str {
    let cp = c as u32;
    table()
        .scripts
        .iter()
        .find(|(_, ranges)| ranges.iter().any(|&(from, to)| cp >= from && cp <= to))
        .map(|(s, _)| s.as_str())
        .unwrap_or(UNKNOWN_SCRIPT)
}

/// The script most of the text's letters are in ([`UNKNOWN_SCRIPT`] when those letters are in no
/// listed script), or `None` when it has no letters. A tie goes to the script listed first.
pub fn dominant_script(text: &str) -> Option<&'static str> {
    let mut counts: HashMap<&'static str, usize> = HashMap::new();
    for c in text.chars().filter(|c| c.is_alphabetic()) {
        *counts.entry(script_of(c)).or_default() += 1;
    }
    let mut best: Option<(&'static str, usize)> = None;
    for script in table().scripts.iter().map(|(s, _)| s.as_str()).chain([UNKNOWN_SCRIPT]) {
        let n = counts.get(script).copied().unwrap_or(0);
        if n > best.map_or(0, |(_, b)| b) {
            best = Some((script, n));
        }
    }
    best.map(|(s, _)| s)
}

/// The known capture languages, in table order; none (a memo with no stored languages, decoded
/// in English) is English.
fn memo_languages(allowed: &[&str]) -> Vec<&'static str> {
    let known: Vec<&'static str> = table_codes().into_iter().filter(|c| allowed.contains(c)).collect();
    if known.is_empty() {
        vec!["en"]
    } else {
        known
    }
}

/// Every script the memo's languages are written in.
pub fn allowed_scripts(allowed: &[&str]) -> Vec<&'static str> {
    let mut out: Vec<&'static str> = Vec::new();
    for code in memo_languages(allowed) {
        for s in language_scripts(code) {
            if !out.contains(&s) {
                out.push(s);
            }
        }
    }
    out
}

/// Whether a transcript is in one of the memo's scripts. Text with no letters fits (nothing in it
/// is in a wrong script; `is_speech` judges whether it is speech at all).
pub fn script_fits(transcript: &str, allowed: &[&str]) -> bool {
    match dominant_script(transcript) {
        None => true,
        Some(s) => allowed_scripts(allowed).contains(&s),
    }
}

/// The share of the transcript's letters that are in none of the languages' scripts, 0 for text with
/// no letters.
pub fn other_script_share(transcript: &str, languages: &[&str]) -> f32 {
    let scripts = allowed_scripts(languages);
    let (mut letters, mut other) = (0u32, 0u32);
    for c in transcript.chars().filter(|c| c.is_alphabetic()) {
        letters += 1;
        other += u32::from(!scripts.contains(&script_of(c)));
    }
    other as f32 / letters.max(1) as f32
}

/// `code` when the memo was captured in it, else the chosen language it stands in for.
pub fn allowed_or_stand_in(code: &str, allowed: &[&str]) -> Option<&'static str> {
    let chosen = memo_languages(allowed);
    if let Some(&c) = chosen.iter().find(|&&c| c == code) {
        return Some(c);
    }
    let stand_in = stand_in_for(code)?;
    chosen.into_iter().find(|&c| c == stand_in)
}

/// The language to decode a wrong-script transcript again in, or `None` (it fits, or there is
/// nothing new to try). `used` is the language the first decode ran in (`"auto"` when detected);
/// `detected` what the engine says it heard, when it says.
///
/// In order: the best-ranked of the memo's non-English languages written in a script English is
/// not (Hindi → Devanagari); else the detected language, when it is one of the memo's own or
/// stands in for one. Never the language the first decode was already forced to.
pub fn redecode_language(allowed: &[&str], used: &str, detected: Option<&str>, transcript: &str) -> Option<&'static str> {
    if script_fits(transcript, allowed) {
        return None;
    }
    let english = language_scripts("en");
    let other_script = memo_languages(allowed)
        .into_iter()
        .find(|&c| c != "en" && language_scripts(c).iter().any(|s| !english.contains(s)));
    let heard = detected.map(|d| d.trim().to_ascii_lowercase()).unwrap_or_default();
    let from_detection = if heard.is_empty() || heard == "auto" { None } else { allowed_or_stand_in(&heard, allowed) };
    [other_script, from_detection].into_iter().flatten().find(|&t| t != used)
}

/// The language a wrong-script failure names: the re-decode's, else the forced one, else the
/// memo's first non-English language, else English.
pub fn failure_language(allowed: &[&str], used: &str, redecoded_in: Option<&str>) -> String {
    if let Some(t) = redecoded_in {
        return t.to_string();
    }
    if used != "auto" && !used.is_empty() {
        return used.to_string();
    }
    memo_languages(allowed).into_iter().find(|&c| c != "en").unwrap_or("en").to_string()
}

/// The start of every [`wrong_script_message`]; the job queue matches failed rows by it.
pub const WRONG_SCRIPT_PREFIX: &str = "Couldn't transcribe this memo in ";

/// What a memo shows when its transcript stayed in the wrong script: the job's error, which the
/// Memo View recognises ([`is_wrong_script_message`]). The phone builds the same words
/// (`wrongScriptMessage`).
pub fn wrong_script_message(code: &str) -> String {
    format!("{WRONG_SCRIPT_PREFIX}{}.", language_name(code))
}

/// Whether a job's error is [`wrong_script_message`]'s.
pub fn is_wrong_script_message(reason: &str) -> bool {
    reason.starts_with(WRONG_SCRIPT_PREFIX)
}

/// Step 3's hook: the transcript rewritten from `from_script` into `to_language`'s script, or
/// `None`. No converter exists yet, so every pair is `None`; the plan
/// (`docs/plans/v0.37.1-hindi-latin-script.md`) records what one must do. Converted text is used
/// as the transcript, so it then goes through the romanizer, the loanword matcher and the learned
/// spellings (`write_desktop_transcript`) like any native one.
pub fn convert_script(_text: &str, _from_script: &str, _to_language: &str) -> Option<String> {
    None
}

/// v0.37.2 (the user's decision of 2026-12-21): how a memo whose first decode came out in the
/// wrong script ended, counted to decide whether the script converter is worth building
/// (`jobs::record_check`). The phone's `ScriptCheck` (`language-scripts.ts`), same words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptCheck {
    /// `redecoded` (the second decode fitted), `converted` ([`convert_script`]) or `failed`.
    pub outcome: &'static str,
    /// The first decode's dominant script (`Arab` for Hindi heard as Urdu).
    pub first_script: Option<&'static str>,
    /// The language the memo ended in, or was reported as failing in.
    pub language: String,
}

/// The rule end to end for one memo: keep `first` when it fits; else decode again with `run` in
/// [`redecode_language`]; else try [`convert_script`]; else the [`wrong_script_message`] error.
/// Returns the transcript to keep and the language that wrote it. `run` is whisper-server in
/// production (`Transcriber::transcribe_memo`, through [`settle_script_checked`]) and a stand-in in
/// the tests. v0.37.2: test-only; production reads the check too.
#[cfg(test)]
pub async fn settle_script<F, Fut>(
    allowed: &[&str],
    used: &str,
    first: String,
    detected: Option<&str>,
    run: F,
) -> Result<(String, String), String>
where
    F: FnOnce(&'static str) -> Fut,
    Fut: std::future::Future<Output = Result<String, String>>,
{
    settle_script_checked(allowed, used, first, detected, run).await.0
}

/// [`settle_script`], plus how a wrong-script memo ended ([`ScriptCheck`]); `None` for a first
/// decode that fits, or a second decode that errored (no script was judged).
pub async fn settle_script_checked<F, Fut>(
    allowed: &[&str],
    used: &str,
    first: String,
    detected: Option<&str>,
    run: F,
) -> (Result<(String, String), String>, Option<ScriptCheck>)
where
    F: FnOnce(&'static str) -> Fut,
    Fut: std::future::Future<Output = Result<String, String>>,
{
    if script_fits(&first, allowed) {
        return (Ok((first, used.to_string())), None);
    }
    let first_script = dominant_script(&first);
    let check = |outcome: &'static str, language: &str| Some(ScriptCheck { outcome, first_script, language: language.to_string() });
    let target = redecode_language(allowed, used, detected, &first);
    let mut last = (first, used.to_string());
    if let Some(t) = target {
        let retry = match run(t).await {
            Ok(text) => text,
            Err(e) => return (Err(e), None),
        };
        if script_fits(&retry, allowed) {
            return (Ok((retry, t.to_string())), check("redecoded", t));
        }
        last = (retry, t.to_string());
    }
    let language = failure_language(allowed, used, target);
    if let Some(converted) = dominant_script(&last.0).and_then(|from| convert_script(&last.0, from, &language)) {
        if script_fits(&converted, allowed) {
            return (Ok((converted, last.1)), check("converted", &language));
        }
    }
    (Err(wrong_script_message(&language)), check("failed", &language))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CASES_JSON: &str = include_str!("../../../../../packages/shared/speech/script-cases.json");
    const URDU: &str = "میں آج بہت تھگیا ہوں کل بات کرتے ہیں بس اتنا ہی";
    const DEVANAGARI: &str = "मैं आज बहुत थक गया हूँ";

    fn cases() -> serde_json::Value {
        serde_json::from_str(CASES_JSON).unwrap()
    }

    /// v0.37.1: the table knows every language setup offers, in order, by the phone's names.
    #[test]
    fn v0_37_1_the_script_table_knows_every_speech_language() {
        assert_eq!(table_codes(), crate::ai::transcribe::SPEECH_LANGUAGE_CODES.to_vec());
        assert_eq!(language_scripts("hi"), vec!["Deva"]);
        for c in ["en", "es", "fr", "de", "pt", "it"] {
            assert_eq!(language_scripts(c), vec!["Latn"], "{c}");
        }
        assert_eq!(language_scripts("ja"), vec!["Jpan"]);
        assert_eq!(language_name("hi"), "Hindi");
        assert_eq!(stand_in_for("ur"), Some("hi"));
    }

    /// v0.37.1: the dominant script, on the cases the phone runs too.
    #[test]
    fn v0_37_1_dominant_script_matches_the_shared_cases() {
        for c in cases()["dominant"].as_array().unwrap() {
            let text = c["text"].as_str().unwrap();
            assert_eq!(dominant_script(text), c["script"].as_str(), "{text:?}");
        }
    }

    /// v0.37.1: a detected language mapped to the memo's own, stand-ins included (shared cases).
    #[test]
    fn v0_37_1_stand_ins_match_the_shared_cases() {
        for c in cases()["standIns"].as_array().unwrap() {
            let langs: Vec<&str> = c["languages"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect();
            let detected = c["detected"].as_str().unwrap();
            assert_eq!(allowed_or_stand_in(detected, &langs), c["chosen"].as_str(), "{detected} {langs:?}");
        }
    }

    /// v0.37.1: fit, re-decode and the failure language, on the cases the phone runs too.
    #[test]
    fn v0_37_1_the_script_rule_matches_the_shared_cases() {
        for c in cases()["check"].as_array().unwrap() {
            let name = c["name"].as_str().unwrap();
            let langs: Vec<&str> = c["languages"].as_array().unwrap().iter().map(|l| l.as_str().unwrap()).collect();
            let used = c["used"].as_str().unwrap();
            let transcript = c["transcript"].as_str().unwrap();
            let redecode = redecode_language(&langs, used, c["detected"].as_str(), transcript);
            assert_eq!(script_fits(transcript, &langs), c["fits"].as_bool().unwrap(), "{name}: fits");
            assert_eq!(redecode, c["redecode"].as_str(), "{name}: redecode");
            assert_eq!(failure_language(&langs, used, redecode), c["failure"].as_str().unwrap(), "{name}: failure");
        }
    }

    #[test]
    fn v0_37_1_the_failure_message_names_the_language() {
        assert_eq!(wrong_script_message("hi"), "Couldn't transcribe this memo in Hindi.");
        assert!(is_wrong_script_message(&wrong_script_message("ja")));
        assert!(!is_wrong_script_message("no speech found in the recording"));
        assert_eq!(convert_script(URDU, "Arab", "hi"), None, "no converter yet");
    }

    /// A stand-in for whisper-server: records each language it is asked for, answers `out`.
    fn runner(out: &'static str) -> (std::sync::Arc<std::sync::Mutex<Vec<String>>>, impl FnOnce(&'static str) -> std::future::Ready<Result<String, String>>) {
        let asked = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = asked.clone();
        (asked, move |l: &'static str| {
            log.lock().unwrap().push(l.to_string());
            std::future::ready(Ok(out.to_string()))
        })
    }

    #[tokio::test]
    async fn v0_37_1_an_english_memo_is_kept_with_no_second_decode() {
        let (asked, run) = runner("unused");
        let out = settle_script(&["en", "hi"], "en", "Remember to buy oat milk.".into(), None, run).await;
        assert_eq!(out, Ok(("Remember to buy oat milk.".to_string(), "en".to_string())));
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn v0_37_1_spanish_heard_as_portuguese_is_the_same_script_no_fallback() {
        let (asked, run) = runner("unused");
        let out = settle_script(&["en", "es"], "auto", "Olá, como você está?".into(), Some("pt"), run).await;
        assert_eq!(out.unwrap().0, "Olá, como você está?");
        assert!(asked.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn v0_37_1_a_hindi_memo_in_arabic_script_is_decoded_again_in_hindi() {
        let (asked, run) = runner(DEVANAGARI);
        let out = settle_script(&["en", "hi"], "auto", URDU.into(), None, run).await;
        assert_eq!(out, Ok((DEVANAGARI.to_string(), "hi".to_string())));
        assert_eq!(*asked.lock().unwrap(), vec!["hi".to_string()]);
    }

    #[tokio::test]
    async fn v0_37_1_still_arabic_after_the_redecode_is_the_failure_message() {
        let (asked, run) = runner(URDU);
        let out = settle_script(&["en", "hi"], "auto", URDU.into(), None, run).await;
        assert_eq!(out, Err("Couldn't transcribe this memo in Hindi.".to_string()));
        assert_eq!(*asked.lock().unwrap(), vec!["hi".to_string()]);
        // Already forced to Hindi: nothing new to try, straight to the message.
        let (asked, run) = runner(DEVANAGARI);
        let out = settle_script(&["en", "hi"], "hi", URDU.into(), None, run).await;
        assert_eq!(out, Err("Couldn't transcribe this memo in Hindi.".to_string()));
        assert!(asked.lock().unwrap().is_empty());
    }

    /// v0.37.2 (the user's decision of 2026-12-21): each wrong-script memo reports how it ended,
    /// the phone's words; a first decode that fits reports nothing.
    #[tokio::test]
    async fn v0_37_2_a_wrong_script_memo_reports_how_it_ended() {
        let (_, run) = runner(DEVANAGARI);
        let (out, check) = settle_script_checked(&["en", "hi"], "en", "Buy oat milk.".into(), None, run).await;
        assert!(out.is_ok());
        assert_eq!(check, None);
        let (_, run) = runner(DEVANAGARI);
        let (out, check) = settle_script_checked(&["en", "hi"], "auto", URDU.into(), None, run).await;
        assert_eq!(out.unwrap().0, DEVANAGARI);
        assert_eq!(check, Some(ScriptCheck { outcome: "redecoded", first_script: Some("Arab"), language: "hi".into() }));
        let (_, run) = runner(URDU);
        let (out, check) = settle_script_checked(&["en", "hi"], "auto", URDU.into(), None, run).await;
        assert!(out.is_err());
        assert_eq!(check, Some(ScriptCheck { outcome: "failed", first_script: Some("Arab"), language: "hi".into() }));
        // A second decode that errors: its error, and no check (no script was judged).
        let (out, check) = settle_script_checked(&["en", "hi"], "auto", URDU.into(), None, |_| async { Err("whisper-server died".to_string()) }).await;
        assert_eq!(out, Err("whisper-server died".to_string()));
        assert_eq!(check, None);
    }
}
