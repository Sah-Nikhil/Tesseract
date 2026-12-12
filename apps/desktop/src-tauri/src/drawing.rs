//! v0.39 (ADR-0057): reading a Canvas Drawing's `content` — the Excalidraw element array
//! (ADR-0010) — without ever passing the scene JSON on.
//!
//! Two pure functions over that array:
//!
//! - [`drawing_text`]: the words a person typed into the drawing, for the embedding, the
//!   search index and the summary (`jobs::embed_input_for`).
//! - [`drawing_fingerprint`]: what the drawing looks like, as a hash that ignores where it
//!   sits on its canvas and Excalidraw's bookkeeping. The drawing's picture (an attachment
//!   with `rendered_from` set, `commands::drawings`) is re-rendered and re-read only when
//!   this changes.
//!
//! Both read only **live** elements: Excalidraw keeps an erased element in the array with
//! `"isDeleted": true` (that is what makes undo work), and an erased element must never be
//! searched for or change the picture's reading.

use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

/// The grid a position, size or point is rounded to before it is fingerprinted. A nudge
/// smaller than this, or a fractional move's anti-aliasing, is not a different drawing.
pub(crate) const FINGERPRINT_GRID_PX: f64 = 4.0;

/// The element array of a drawing's `content`, or `None` for anything else (invalid JSON,
/// an object, a string). Excalidraw's `onChange` hands the editor this array and
/// `DrawingEditor.tsx` stores it as `JSON.stringify(elements)`.
fn elements(content: &str) -> Option<Vec<Value>> {
    match serde_json::from_str::<Value>(content).ok()? {
        Value::Array(items) => Some(items),
        _ => None,
    }
}

/// An element that has not been erased. Anything that isn't a JSON object isn't an element.
fn is_live(el: &Value) -> bool {
    el.is_object() && el.get("isDeleted").and_then(Value::as_bool) != Some(true)
}

fn num(el: &Value, key: &str) -> f64 {
    el.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn nonempty_str<'a>(el: &'a Value, key: &str) -> Option<&'a str> {
    el.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// The words typed into a drawing, one element per line, top to bottom and then left to
/// right: every live `text` element's `originalText` (else its `text`), which covers text
/// bound inside a shape or on an arrow (those are `text` elements with a `containerId`), and
/// every live frame's `name`. An element's own line breaks become spaces, so each element is
/// one line. Empty for anything that isn't an element array, and for a drawing with no words.
///
/// `originalText` before `text`: Excalidraw re-wraps `text` to fit its container, so a label
/// in a narrow box reads "Kitchen layout\nplan" there and "Kitchen layout plan" here.
pub(crate) fn drawing_text(content: &str) -> String {
    let Some(els) = elements(content) else {
        return String::new();
    };
    let mut found: Vec<(f64, f64, String)> = Vec::new();
    for el in els.iter().filter(|e| is_live(e)) {
        let words = match el.get("type").and_then(Value::as_str) {
            Some("text") => nonempty_str(el, "originalText").or_else(|| nonempty_str(el, "text")),
            Some("frame") | Some("magicframe") => nonempty_str(el, "name"),
            _ => None,
        };
        let Some(words) = words else { continue };
        let line = words.split_whitespace().collect::<Vec<_>>().join(" ");
        if !line.is_empty() {
            found.push((num(el, "y"), num(el, "x"), line));
        }
    }
    found.sort_by(|a, b| {
        a.0.total_cmp(&b.0)
            .then(a.1.total_cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
    });
    found.into_iter().map(|(_, _, line)| line).collect::<Vec<_>>().join("\n")
}

/// Whether `content` is an element array with at least one live element: exactly when
/// [`drawing_fingerprint`] is `Some`. A drawing with nothing live has nothing to read, so its
/// old picture's reading is neither shown nor searched (fix round 1, review P2-2).
pub(crate) fn has_live_elements(content: &str) -> bool {
    elements(content).is_some_and(|els| els.iter().any(is_live))
}

/// One live element as the fingerprint sees it. The field order is fixed, so the same
/// element always serialises to the same string.
///
/// Kept: type; position and size relative to the drawing's bounding box, on the grid;
/// `points`, on the grid; `angle` in whole degrees; the text; stroke and fill colour, fill
/// style, stroke width and style, opacity; an image's `fileId` (v0.39 Part 3: swapping the
/// photo is a change) and whether that photo's file is stored in the Vault yet (fix round 1:
/// a picture rendered before the photo arrived shows a placeholder and must be redone once
/// it is stored); a frame's `name`, which the picture shows (fix round 1). Everything else is left out, including the bookkeeping the plan names
/// (`id`, `seed`, `version`, `versionNonce`, `updated`, `index`, `groupIds`, `frameId`,
/// `boundElements`, `link`, `locked`).
#[derive(Serialize)]
struct CanonicalElement<'a> {
    r#type: Option<&'a str>,
    x: i64,
    y: i64,
    w: i64,
    h: i64,
    points: Option<Vec<(i64, i64)>>,
    angle: i64,
    text: Option<&'a str>,
    stroke_color: &'a str,
    background_color: &'a str,
    fill_style: &'a str,
    stroke_width: f64,
    stroke_style: &'a str,
    opacity: f64,
    file_id: Option<&'a str>,
    file_stored: Option<bool>,
    name: Option<&'a str>,
}

/// Excalidraw 0.18's defaults for the styling fields the fingerprint keeps
/// (`DEFAULT_ELEMENT_PROPS`). A field left out of an element means its default, so a sparse
/// element and the same element with every default written out are the same drawing (fix
/// round 3, review F18: the shared fingerprint-equivalence corpus).
const DEFAULT_STROKE_COLOR: &str = "#1e1e1e";
const DEFAULT_BACKGROUND_COLOR: &str = "transparent";
const DEFAULT_FILL_STYLE: &str = "solid";
const DEFAULT_STROKE_WIDTH: f64 = 2.0;
const DEFAULT_STROKE_STYLE: &str = "solid";
const DEFAULT_OPACITY: f64 = 100.0;

fn str_or<'a>(el: &'a Value, key: &str, default: &'a str) -> &'a str {
    el.get(key).and_then(Value::as_str).unwrap_or(default)
}

fn num_or(el: &Value, key: &str, default: f64) -> f64 {
    el.get(key).and_then(Value::as_f64).unwrap_or(default)
}

/// A length in pixels on [`FINGERPRINT_GRID_PX`]'s grid.
///
/// The value is first rounded to a millionth of a pixel: after a fractional move the
/// relative positions come back as `10.000000000000002` and `1.9999999999999998`, and a
/// value sitting exactly on a half-grid line (2 px is half of 4) would otherwise round
/// either way depending on that last bit.
fn on_grid(px: f64) -> i64 {
    let steady = (px * 1e6).round() / 1e6;
    let cell = (steady / FINGERPRINT_GRID_PX).round();
    if cell == 0.0 {
        0 // never -0
    } else {
        cell as i64
    }
}

fn points_of(el: &Value) -> Option<Vec<(i64, i64)>> {
    let pts = el.get("points")?.as_array()?;
    Some(
        pts.iter()
            .map(|p| {
                let x = p.get(0).and_then(Value::as_f64).unwrap_or(0.0);
                let y = p.get(1).and_then(Value::as_f64).unwrap_or(0.0);
                (on_grid(x), on_grid(y))
            })
            .collect(),
    )
}

/// The smallest x and y any live element reaches: its origin, or a point left of or above
/// it (an arrow drawn up and to the left has negative points). Positions are taken relative
/// to this, so moving the whole drawing changes nothing.
fn top_left(live: &[&Value]) -> (f64, f64) {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    for el in live {
        let (x, y) = (num(el, "x"), num(el, "y"));
        min_x = min_x.min(x);
        min_y = min_y.min(y);
        if let Some(pts) = el.get("points").and_then(Value::as_array) {
            for p in pts {
                if let (Some(px), Some(py)) = (p.get(0).and_then(Value::as_f64), p.get(1).and_then(Value::as_f64)) {
                    min_x = min_x.min(x + px);
                    min_y = min_y.min(y + py);
                }
            }
        }
    }
    (
        if min_x.is_finite() { min_x } else { 0.0 },
        if min_y.is_finite() { min_y } else { 0.0 },
    )
}

/// SHA-256 (hex) of the drawing's live elements in canonical form, or `None` when there is
/// nothing live to look at (an empty scene, an all-erased one, or `content` that isn't an
/// element array): such a drawing has no picture to read.
///
/// The same for a whole-drawing move (fractional too), a pan or zoom (the view lives in
/// Excalidraw's `appState`, which is never stored), a `version`/`seed` bump, and a z-order
/// change (the elements are sorted on their canonical form). Different when one element
/// moves relative to the others by more than the grid, a stroke is added or erased, a text,
/// colour or style changes, a frame is renamed, an image's photo is swapped, or an image's
/// photo becomes stored (`stored_files` holds the drawing's stored Excalidraw `fileId`s;
/// `commands::drawings::fingerprint_in` reads them, and every caller goes through it).
pub(crate) fn drawing_fingerprint(content: &str, stored_files: &HashSet<String>) -> Option<String> {
    let els = elements(content)?;
    let live: Vec<&Value> = els.iter().filter(|e| is_live(e)).collect();
    if live.is_empty() {
        return None;
    }
    let (left, top) = top_left(&live);
    let mut canon: Vec<String> = live
        .iter()
        .map(|el| {
            let degrees = num(el, "angle").to_degrees().round();
            let c = CanonicalElement {
                r#type: el.get("type").and_then(Value::as_str),
                x: on_grid(num(el, "x") - left),
                y: on_grid(num(el, "y") - top),
                w: on_grid(num(el, "width")),
                h: on_grid(num(el, "height")),
                points: points_of(el),
                angle: if degrees == 0.0 { 0 } else { degrees as i64 },
                text: el
                    .get("originalText")
                    .and_then(Value::as_str)
                    .or_else(|| el.get("text").and_then(Value::as_str)),
                stroke_color: str_or(el, "strokeColor", DEFAULT_STROKE_COLOR),
                background_color: str_or(el, "backgroundColor", DEFAULT_BACKGROUND_COLOR),
                fill_style: str_or(el, "fillStyle", DEFAULT_FILL_STYLE),
                stroke_width: num_or(el, "strokeWidth", DEFAULT_STROKE_WIDTH),
                stroke_style: str_or(el, "strokeStyle", DEFAULT_STROKE_STYLE),
                opacity: num_or(el, "opacity", DEFAULT_OPACITY),
                file_id: el.get("fileId").and_then(Value::as_str),
                file_stored: match (el.get("type").and_then(Value::as_str), el.get("fileId").and_then(Value::as_str)) {
                    (Some("image"), Some(f)) => Some(stored_files.contains(f)),
                    _ => None,
                },
                name: el.get("name").and_then(Value::as_str),
            };
            serde_json::to_string(&c).unwrap_or_default()
        })
        .collect();
    canon.sort();
    let mut h = Sha256::new();
    for c in &canon {
        h.update(c.as_bytes());
        h.update(b"\n");
    }
    Some(format!("{:x}", h.finalize()))
}

/// A picture's reading (the captioning model's `Words:` / `Shows:` reply, stored as
/// returned) as plain text for the embedding and the search index: the two labels removed,
/// and a `Words:` part of "none" dropped, so every drawing doesn't match a search for
/// "words", "shows" or "none". Markdown bold around a label (`**Words:**`) is tolerated.
pub(crate) fn reading_text(reading: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    for raw in reading.lines() {
        let mut line = raw.trim().trim_start_matches(['-', '*', '•']).trim();
        for label in ["words:", "shows:"] {
            let bare = line.trim_start_matches('*');
            // `get`, not `[..]`: the reply is arbitrary text, and a slice that ends inside a
            // multi-byte character panics.
            if let (Some(head), Some(rest)) = (bare.get(..label.len()), bare.get(label.len()..)) {
                if head.eq_ignore_ascii_case(label) {
                    line = rest.trim_start_matches('*').trim();
                    break;
                }
            }
        }
        let lower = line.trim_end_matches('.').to_ascii_lowercase();
        if line.is_empty() || lower == "none" || lower == "(none)" {
            continue;
        }
        out.push(line.to_string());
    }
    out.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::DRAWING_SCENE as SCENE;
    use serde_json::json;


    fn scene() -> Vec<Value> {
        serde_json::from_str(SCENE).unwrap()
    }

    fn fp(els: &[Value]) -> Option<String> {
        drawing_fingerprint(&serde_json::to_string(els).unwrap(), &HashSet::new())
    }

    fn el_mut<'a>(els: &'a mut [Value], id: &str) -> &'a mut Value {
        els.iter_mut().find(|e| e["id"] == id).unwrap_or_else(|| panic!("no element {id}"))
    }

    #[test]
    fn v0_39_the_fixture_is_the_size_that_broke_the_embedder() {
        assert!(SCENE.len() > crate::sync::config::EMBED_MAX_CHARS * 4, "{} chars", SCENE.len());
        // The 4000-character cut must land in the long decimals, which is what tokenised at
        // ~1.5 characters per token and came to more than EMBED_UBATCH (2048) tokens.
        let cut = crate::models_host::truncate_chars(SCENE, crate::sync::config::EMBED_MAX_CHARS);
        assert!(cut.contains("\"points\":[[0,0],["), "the cut reaches the freedraw points");
    }

    /// Review P3-4: a scene the real Excalidraw editor wrote (drawn with mouse and keyboard
    /// by `apps/desktop/tests/visual/capture-scene.spec.ts`, neutral content), so the parser
    /// isn't only checked against a fixture written by the same hand as the parser.
    const EDITOR_SCENE: &str = include_str!("../fixtures/drawings/editor-made-scene.json");

    #[test]
    fn v0_39_an_editor_made_scene_is_read_and_fingerprinted() {
        let mut lines: Vec<String> = drawing_text(EDITOR_SCENE).lines().map(str::to_string).collect();
        lines.sort();
        assert_eq!(lines, ["Ground floor", "Kitchen"], "frame name and the box's label only");

        let els: Vec<Value> = serde_json::from_str(EDITOR_SCENE).unwrap();
        let photo = els
            .iter()
            .find(|e| e["type"] == "image")
            .and_then(|e| e["fileId"].as_str())
            .expect("the capture holds a photo")
            .to_string();
        let none = HashSet::new();
        let stored: HashSet<String> = [photo].into_iter().collect();
        let base = drawing_fingerprint(EDITOR_SCENE, &none).expect("live elements");
        assert_ne!(
            drawing_fingerprint(EDITOR_SCENE, &stored).unwrap(),
            base,
            "storing the photo changes the fingerprint"
        );

        // Moving every element together (a fractional move) is not a change.
        let mut moved = els.clone();
        for e in moved.iter_mut() {
            let x = e["x"].as_f64().unwrap();
            e["x"] = Value::from(x + 3.15);
        }
        assert_eq!(fp(&moved).unwrap(), base);

        // Bringing the erased ellipse back is a change.
        let mut restored = els.clone();
        for e in restored.iter_mut().filter(|e| e["type"] == "ellipse") {
            e["isDeleted"] = Value::from(false);
        }
        assert_ne!(fp(&restored).unwrap(), base);
    }

    #[test]
    fn v0_39_drawing_text_reads_the_real_scene_in_reading_order() {
        assert_eq!(
            drawing_text(SCENE),
            "Ground floor\nFridge goes here\nto sink\nKitchen layout plan",
            "frame name, free text, arrow label and the rectangle's label, top to bottom; \
             the erased label left out; the label's wrap undone (originalText)"
        );
    }

    #[test]
    fn v0_39_drawing_text_cases() {
        // Typed text and text bound in a shape.
        let s = json!([
            {"type":"rectangle","x":0,"y":0,"width":100,"height":50},
            {"type":"text","x":10,"y":10,"text":"in\nbox","originalText":"in box","containerId":"r"},
            {"type":"text","x":200,"y":10,"text":"right of it"},
            {"type":"text","x":0,"y":100,"text":"below"},
            {"type":"text","x":0,"y":5,"text":"erased","isDeleted":true},
            {"type":"frame","x":-50,"y":-50,"name":"Plan A"},
            {"type":"frame","x":-50,"y":-60,"name":null},
            {"type":"text","x":0,"y":200,"text":"   "}
        ])
        .to_string();
        assert_eq!(drawing_text(&s), "Plan A\nin box\nright of it\nbelow");

        assert_eq!(drawing_text("not json"), "");
        assert_eq!(drawing_text("{\"elements\":[]}"), "", "only the element array is read");
        assert_eq!(drawing_text("[]"), "");
        assert_eq!(drawing_text("[1, \"x\", null]"), "", "non-elements are skipped");
    }

    #[test]
    fn v0_39_fingerprint_ignores_moves_views_bookkeeping_and_z_order() {
        let base = fp(&scene()).expect("a live scene has a fingerprint");

        // The whole drawing moved, fractionally.
        let mut moved = scene();
        for e in moved.iter_mut() {
            e["x"] = json!(e["x"].as_f64().unwrap() + 3.15);
            e["y"] = json!(e["y"].as_f64().unwrap() - 0.35);
        }
        assert_eq!(fp(&moved).as_ref(), Some(&base), "a whole-drawing move is not a change");

        // Bookkeeping Excalidraw bumps on every edit.
        let mut bumped = scene();
        for e in bumped.iter_mut() {
            e["version"] = json!(e["version"].as_i64().unwrap() + 1);
            e["seed"] = json!(42);
            e["versionNonce"] = json!(7);
            e["updated"] = json!(1);
            e["index"] = json!("zz");
            e["groupIds"] = json!(["g1"]);
            e["frameId"] = json!(null);
            e["locked"] = json!(true);
        }
        assert_eq!(fp(&bumped).as_ref(), Some(&base), "version/seed/bookkeeping is not a change");

        // Z-order.
        let mut reordered = scene();
        reordered.reverse();
        assert_eq!(fp(&reordered).as_ref(), Some(&base), "z-order alone is not a change");

        // A pan or zoom lives in Excalidraw's appState, which `content` never holds: the
        // stored array is byte-for-byte the same, so there is nothing to differ.
        assert_eq!(drawing_fingerprint(SCENE, &HashSet::new()).as_ref(), Some(&base));
    }

    #[test]
    fn v0_39_fingerprint_sees_real_changes() {
        let base = fp(&scene()).unwrap();
        let changed = |f: &dyn Fn(&mut Vec<Value>)| {
            let mut s = scene();
            f(&mut s);
            fp(&s)
        };

        let moved_one = changed(&|s| {
            let e = el_mut(s, "ellipse-table");
            e["x"] = json!(e["x"].as_f64().unwrap() + 20.0);
        });
        assert_ne!(moved_one.as_ref(), Some(&base), "one element moved relative to the others");

        let added = changed(&|s| {
            s.push(json!({"id":"new","type":"freedraw","x":10,"y":10,"width":30,"height":30,
                "points":[[0,0],[10,12],[30,30]],"strokeColor":"#1e1e1e","isDeleted":false}));
        });
        assert_ne!(added.as_ref(), Some(&base), "a stroke added");

        let erased = changed(&|s| el_mut(s, "ellipse-table")["isDeleted"] = json!(true));
        assert_ne!(erased.as_ref(), Some(&base), "an element erased");

        let edited = changed(&|s| el_mut(s, "text-fridge")["originalText"] = json!("Fridge goes there"));
        assert_ne!(edited.as_ref(), Some(&base), "a text edit");

        let recoloured = changed(&|s| el_mut(s, "rect-kitchen")["strokeColor"] = json!("#e03131"));
        assert_ne!(recoloured.as_ref(), Some(&base), "a colour change");

        let new_photo = changed(&|s| el_mut(s, "image-photo")["fileId"] = json!("ffffffffffffffffffffffffffffffffffffffff"));
        assert_ne!(new_photo.as_ref(), Some(&base), "the photo in an image element swapped");

        let rotated = changed(&|s| el_mut(s, "rect-kitchen")["angle"] = json!(0.5));
        assert_ne!(rotated.as_ref(), Some(&base), "a rotation");

        // Fix round 1 (review P3-2): the picture shows a frame's name.
        let renamed = changed(&|s| el_mut(s, "frame-ground")["name"] = json!("First floor"));
        assert_ne!(renamed.as_ref(), Some(&base), "a frame renamed");
    }

    /// Fix round 1 (review P2-6): a picture rendered while a photo's file wasn't stored yet
    /// shows Excalidraw's placeholder; storing the file must make the drawing need a new one.
    #[test]
    fn v0_39_fingerprint_changes_when_a_live_photo_becomes_stored() {
        let file = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678".to_string();
        let before = drawing_fingerprint(SCENE, &HashSet::new()).unwrap();
        let after = drawing_fingerprint(SCENE, &HashSet::from([file])).unwrap();
        assert_ne!(before, after);
        // A stored file no live element shows changes nothing.
        let unrelated = drawing_fingerprint(SCENE, &HashSet::from(["other".to_string()])).unwrap();
        assert_eq!(before, unrelated);
    }

    #[test]
    fn v0_39_fingerprint_is_none_when_nothing_is_live() {
        let mut s = scene();
        for e in s.iter_mut() {
            e["isDeleted"] = json!(true);
        }
        assert_eq!(fp(&s), None, "an all-erased scene has nothing to read");
        assert_eq!(drawing_fingerprint("[]", &HashSet::new()), None);
        assert_eq!(drawing_fingerprint("nonsense", &HashSet::new()), None);
    }

    #[test]
    fn v0_39_reading_text_drops_labels_and_none() {
        assert_eq!(reading_text("Words:\nKitchen\nFridge\nShows: A floor plan of a kitchen."),
            "Kitchen\nFridge\nA floor plan of a kitchen.");
        assert_eq!(reading_text("**Words:** none\n**Shows:** A sketch of a house."), "A sketch of a house.");
        assert_eq!(reading_text("Words: None.\nShows: A cell."), "A cell.");
        assert_eq!(reading_text(""), "");
    }

    /// Fix round 3 (review F18): the shared input/expected corpus. The desktop's browser mock
    /// runs the same file, so the two fingerprints can't drift apart unnoticed.
    #[test]
    fn v0_39_the_fingerprint_matches_the_shared_equivalence_corpus() {
        let corpus: Value = serde_json::from_str(include_str!("../fixtures/drawings/fingerprint-equivalence.json")).unwrap();
        let cases = corpus["cases"].as_array().unwrap();
        assert!(cases.len() >= 6);
        let files = |v: &Value| -> HashSet<String> {
            v.as_array().map(|a| a.iter().filter_map(|f| f.as_str().map(str::to_string)).collect()).unwrap_or_default()
        };
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let a = drawing_fingerprint(&case["a"].to_string(), &files(&case["storedFilesA"])).expect(name);
            let b = drawing_fingerprint(&case["b"].to_string(), &files(&case["storedFilesB"])).expect(name);
            assert_eq!(a == b, case["same"].as_bool().unwrap(), "case {name:?}");
        }
    }
}
