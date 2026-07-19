//! Pure Obsidian markdown parsing (v0.13, D5/D6). No I/O, no rusqlite — every fn
//! here takes `&str` in and returns owned data out, so it's unit-testable without a
//! `TestVault` (house rule: pure logic gets its own testable file). `mod.rs` is the
//! only caller, and only under a code-fence/inline-code mask (`code_mask`) so a tag
//! or link mentioned inside a code sample is never mistaken for a real one.

/// Split a leading YAML frontmatter block (`---` ... `---`) off the top of a file.
/// Returns `(Some(frontmatter_text), body_after_the_closing_delimiter)`, or
/// `(None, md)` unchanged if the file doesn't open with a `---` line, or the opening
/// delimiter is never closed (not frontmatter after all — pass the whole file through).
pub fn split_frontmatter(md: &str) -> (Option<&str>, &str) {
    let Some(first_nl) = md.find('\n') else {
        return (None, md);
    };
    let first_line = md[..first_nl].trim_end_matches('\r');
    if first_line.trim() != "---" {
        return (None, md);
    }
    let rest = &md[first_nl + 1..];
    let mut offset = 0usize;
    for line in rest.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(['\n', '\r']);
        if trimmed.trim() == "---" {
            let frontmatter = &rest[..offset];
            let body = &rest[offset + line.len()..];
            return (Some(frontmatter), body);
        }
        offset += line.len();
    }
    (None, md) // opening delimiter never closed — treat the whole file as plain body
}

/// Hand-rolled `<key>:` extraction (D5/v0.14 D1 — no YAML crate) covering the 4
/// shapes Obsidian itself writes: `key: [a, b]`, `key:\n  - a\n  - b`, `key: a, b`,
/// and a lone `key: a` (falls into the comma-string branch as a single part).
/// Returns raw (un-normalized) strings — normalization happens at the caller (D6:
/// `trim().to_lowercase()` at the DB layer for tags; v0.14 D3: `commands::tags::normalize`
/// for mapped values).
///
/// **Load-bearing guard (v0.14 D1):** the flow-list branch (`[a, b]`) fires only when
/// the value starts with `[` and NOT a second `[` — otherwise a wikilink value like
/// `group: [[hackerhut]]` would be misread as a one-item flow list and have its inner
/// brackets stripped down to junk. A double-bracket value instead falls through to the
/// comma-string branch, which (having no comma) yields the wikilink raw and whole —
/// `frontmatter_mapped_values` unwraps it via `unwrap_wikilink`.
pub fn frontmatter_key_values(frontmatter: &str, key: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lines: Vec<&str> = frontmatter.lines().collect();
    let mut i = 0usize;
    let prefix = format!("{key}:");
    while i < lines.len() {
        let trimmed = lines[i].trim_start();
        let Some(rest) = trimmed.strip_prefix(prefix.as_str()) else {
            i += 1;
            continue;
        };
        let rest = rest.trim();
        if rest.is_empty() {
            // Shape: `key:` header, list items on following indented `- ` lines.
            i += 1;
            while i < lines.len() {
                let lt = lines[i].trim_start();
                if let Some(item) = lt.strip_prefix("- ").or_else(|| lt.strip_prefix('-')) {
                    let t = item.trim().trim_matches('"').trim_matches('\'');
                    if !t.is_empty() {
                        out.push(t.to_string());
                    }
                    i += 1;
                } else {
                    break;
                }
            }
            continue;
        } else if !rest.starts_with("[[") && rest.starts_with('[') && rest.ends_with(']') {
            // Shape: `key: [a, b]` — guarded against `[[wikilink]]` above.
            let inner = &rest[1..rest.len() - 1];
            for part in inner.split(',') {
                let t = part.trim().trim_matches('"').trim_matches('\'');
                if !t.is_empty() {
                    out.push(t.to_string());
                }
            }
        } else {
            // Shape: `key: a, b` (also covers a lone `key: a` and a lone wikilink
            // `key: [[a]]`, which has no comma and passes through whole).
            for part in rest.split(',') {
                let t = part.trim().trim_matches('"').trim_matches('\'');
                if !t.is_empty() {
                    out.push(t.to_string());
                }
            }
        }
        i += 1;
    }
    out
}

/// `tags:` extraction — the `frontmatter_key_values` shapes, fixed to the `tags` key.
/// Behavior-identical to the pre-v0.14 implementation this replaces.
pub fn frontmatter_tags(frontmatter: &str) -> Vec<String> {
    frontmatter_key_values(frontmatter, "tags")
}

/// Unwrap a wikilink value (`[[t]]`, `"[[t]]"`, `[[t#heading]]`, `[[t|alias]]`) down
/// to its bare target `t`. `None` if `raw` (after trimming/unquoting) isn't a `[[...]]`
/// wikilink at all — a plain mapped value like `Work` (v0.14 D1).
pub fn unwrap_wikilink(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let unquoted = trimmed
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .or_else(|| trimmed.strip_prefix('\'').and_then(|s| s.strip_suffix('\'')))
        .unwrap_or(trimmed);
    let inner = unquoted.strip_prefix("[[").and_then(|s| s.strip_suffix("]]"))?;
    let left = match inner.find('|') {
        Some(p) => &inner[..p],
        None => inner,
    };
    let target = match left.find('#') {
        Some(p) => &left[..p],
        None => left,
    };
    let target = target.trim();
    if target.is_empty() {
        None
    } else {
        Some(target.to_string())
    }
}

/// A mapped frontmatter value (v0.14 D1/D2): `value` is what becomes a tag (unwrapped
/// from any wikilink); `wikilink_target` is `Some` only when the raw value was a
/// wikilink, for `mod.rs`'s pass 2 to attempt a `partOf` resolution against (D4).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MappedFmValue {
    pub value: String,
    pub wikilink_target: Option<String>,
}

/// Extract every value under `keys` (e.g. `["group","project"]`) from frontmatter,
/// unwrapping wikilinks and deduping case-insensitively across all keys for this note.
/// `tags` is always ignored even if present in `keys` (v0.14 D1) — that key has its
/// own dedicated extraction (`frontmatter_tags`) and provenance handling.
pub fn frontmatter_mapped_values(frontmatter: &str, keys: &[String]) -> Vec<MappedFmValue> {
    let mut out: Vec<MappedFmValue> = Vec::new();
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    for key in keys {
        let key_norm = key.trim().to_lowercase();
        if key_norm.is_empty() || key_norm == "tags" {
            continue;
        }
        for raw in frontmatter_key_values(frontmatter, &key_norm) {
            let (value, wikilink_target) = match unwrap_wikilink(&raw) {
                Some(target) => (target.clone(), Some(target)),
                None => (raw.clone(), None),
            };
            if value.is_empty() {
                continue;
            }
            if seen.insert(value.to_lowercase()) {
                out.push(MappedFmValue { value, wikilink_target });
            }
        }
    }
    out
}

fn is_masked(pos: usize, mask: &[(usize, usize)]) -> bool {
    mask.iter().any(|&(s, e)| pos >= s && pos < e)
}

/// Byte ranges covered by fenced code blocks (` ``` `) and inline code spans
/// (`` ` ``/`` `` ``/...), so tag/link extraction can skip anything inside them.
/// Line-based fence detection (any line trimmed-start that begins `` ``` ``
/// toggles fence mode); inline spans match same-length backtick runs, the
/// CommonMark rule, so `` `` contains a literal ` `` `` doesn't close early.
pub fn code_mask(body: &str) -> Vec<(usize, usize)> {
    let mut ranges: Vec<(usize, usize)> = Vec::new();

    let mut in_fence = false;
    let mut fence_start = 0usize;
    let mut offset = 0usize;
    for line in body.split_inclusive('\n') {
        let trimmed = line.trim_start();
        let marker = trimmed.trim_end_matches(['\n', '\r']);
        if marker.starts_with("```") {
            if !in_fence {
                in_fence = true;
                fence_start = offset;
            } else {
                in_fence = false;
                ranges.push((fence_start, offset + line.len()));
            }
        }
        offset += line.len();
    }
    if in_fence {
        ranges.push((fence_start, body.len())); // unterminated fence — mask to EOF
    }

    let fenced_ranges = ranges.clone();
    let in_fenced = |pos: usize| fenced_ranges.iter().any(|&(s, e)| pos >= s && pos < e);

    let bytes = body.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] != b'`' || in_fenced(i) {
            i += 1;
            continue;
        }
        let start = i;
        let mut n = 0usize;
        while i < bytes.len() && bytes[i] == b'`' {
            n += 1;
            i += 1;
        }
        let mut j = i;
        let mut close = None;
        while j < bytes.len() {
            if in_fenced(j) {
                j += 1;
                continue;
            }
            if bytes[j] == b'`' {
                let run_start = j;
                let mut m = 0usize;
                while j < bytes.len() && bytes[j] == b'`' {
                    m += 1;
                    j += 1;
                }
                if m == n {
                    close = Some(j);
                    break;
                }
                let _ = run_start;
                continue;
            }
            j += 1;
        }
        match close {
            Some(end) => {
                ranges.push((start, end));
                i = end;
            }
            None => {} // unmatched backticks are literal text — no mask, per CommonMark
        }
    }

    ranges.sort_by_key(|r| r.0);
    ranges
}

/// Obsidian inline `#tag` extraction: `#` immediately followed by a non-space char,
/// outside `mask`. A heading (`# Foo`, `## Foo`, ...) is naturally excluded — ATX
/// headings always have a space after the `#`s, which fails the "next char is
/// non-space" test at the first `#`; a `##`-prefixed non-heading also naturally
/// yields an empty (discarded) tag body, since `#` isn't a valid tag character.
/// Nested tags (`#a/b`) come back whole — flattening to a DB tag name is `mod.rs`'s
/// job (D6). Pure-numeric tags (`#123`) are excluded (Obsidian's own rule).
pub fn inline_tags(body: &str, mask: &[(usize, usize)]) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<(usize, char)> = body.char_indices().collect();
    let mut idx = 0usize;
    while idx < chars.len() {
        let (pos, ch) = chars[idx];
        if ch != '#' || is_masked(pos, mask) {
            idx += 1;
            continue;
        }
        let starts_tag = chars.get(idx + 1).map(|(_, c)| !c.is_whitespace()).unwrap_or(false);
        if !starts_tag {
            idx += 1;
            continue;
        }
        let mut j = idx + 1;
        let mut tag = String::new();
        while j < chars.len() {
            let (p, c) = chars[j];
            if is_masked(p, mask) {
                break;
            }
            if c.is_alphanumeric() || c == '_' || c == '-' || c == '/' {
                tag.push(c);
                j += 1;
            } else {
                break;
            }
        }
        if !tag.is_empty() && tag.chars().any(|c| !c.is_ascii_digit()) {
            out.push(tag);
        }
        idx = j.max(idx + 1);
    }
    out
}

/// A parsed `[[...]]` wikilink or `![[...]]` embed. `span` is the byte range in the
/// source body — `!` included when `embed` is true — so `rewrite_body` can splice a
/// resolution in without re-parsing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WikilinkRef {
    pub target: String,
    pub heading: Option<String>,
    pub alias: Option<String>,
    pub embed: bool,
    pub span: (usize, usize),
}

/// Parse every `[[target]]` / `[[target|alias]]` / `[[target#heading]]` /
/// `[[target#heading|alias]]` and `![[...]]` embed in `body`, skipping matches
/// inside `mask` (code-fenced/inline-code text).
pub fn wikilink_refs(body: &str, mask: &[(usize, usize)]) -> Vec<WikilinkRef> {
    let mut out = Vec::new();
    let bytes = body.as_bytes();
    let mut i = 0usize;
    while i + 1 < bytes.len() {
        if bytes[i] != b'[' || bytes[i + 1] != b'[' || is_masked(i, mask) {
            i += 1;
            continue;
        }
        let embed = i > 0 && bytes[i - 1] == b'!' && !is_masked(i - 1, mask);
        let span_start = if embed { i - 1 } else { i };
        let inner_start = i + 2;

        let mut j = inner_start;
        let mut close = None;
        while j + 1 < bytes.len() {
            if bytes[j] == b']' && bytes[j + 1] == b']' && !is_masked(j, mask) {
                close = Some(j);
                break;
            }
            j += 1;
        }
        let Some(close_pos) = close else {
            i += 2;
            continue;
        };
        let inner = &body[inner_start..close_pos];
        let span_end = close_pos + 2;

        let (left, alias) = match inner.find('|') {
            Some(p) => {
                let a = inner[p + 1..].trim();
                (&inner[..p], if a.is_empty() { None } else { Some(a.to_string()) })
            }
            None => (inner, None),
        };
        let (target, heading) = match left.find('#') {
            Some(p) => {
                let h = left[p + 1..].trim();
                (left[..p].trim().to_string(), if h.is_empty() { None } else { Some(h.to_string()) })
            }
            None => (left.trim().to_string(), None),
        };

        out.push(WikilinkRef { target, heading, alias, embed, span: (span_start, span_end) });
        i = span_end;
    }
    out
}

/// How a `WikilinkRef` resolved (`mod.rs`'s `resolve::LinkIndex` decides which).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resolution {
    Note(String),
    ImageAttachment(String),
    Unresolved,
}

/// Splice every resolution into `body` at its ref's span. Processed
/// highest-span-start-first so an earlier rewrite's length change never shifts a
/// later (already-computed) span. `Unresolved` refs are left byte-identical (D4 —
/// literal text, no rewrite, no relationship row).
pub fn rewrite_body(body: &str, resolutions: &[(WikilinkRef, Resolution)]) -> String {
    let mut ordered: Vec<&(WikilinkRef, Resolution)> = resolutions.iter().collect();
    ordered.sort_by(|a, b| b.0.span.0.cmp(&a.0.span.0));

    let mut out = body.to_string();
    for (r, res) in ordered {
        let (start, end) = r.span;
        let label = r.alias.clone().unwrap_or_else(|| r.target.clone());
        let replacement = match res {
            Resolution::Note(object_id) => format!("[[tsr:{object_id}|{label}]]"),
            Resolution::ImageAttachment(attachment_id) => format!("![{label}](tsr-att://{attachment_id})"),
            Resolution::Unresolved => continue,
        };
        out.replace_range(start..end, &replacement);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_13_split_frontmatter_extracts_block_and_body() {
        let md = "---\ntitle: Foo\ntags: [a, b]\n---\n# Body\ntext";
        let (fm, body) = split_frontmatter(md);
        assert_eq!(fm, Some("title: Foo\ntags: [a, b]\n"));
        assert_eq!(body, "# Body\ntext");
    }

    #[test]
    fn v0_13_split_frontmatter_none_when_no_leading_delimiter() {
        let md = "# Just a heading\nno frontmatter here";
        let (fm, body) = split_frontmatter(md);
        assert_eq!(fm, None);
        assert_eq!(body, md);
    }

    #[test]
    fn v0_13_split_frontmatter_none_when_unterminated() {
        let md = "---\ntitle: Foo\nno closing delimiter";
        let (fm, body) = split_frontmatter(md);
        assert_eq!(fm, None);
        assert_eq!(body, md);
    }

    #[test]
    fn v0_13_split_frontmatter_body_excludes_delimiters() {
        let md = "---\ntags: [a]\n---\nHello";
        assert_eq!(split_frontmatter(md).1, "Hello");
    }

    #[test]
    fn v0_13_frontmatter_tags_bracket_shape() {
        let tags = frontmatter_tags("title: Foo\ntags: [alpha, \"Beta\", 'gamma']\n");
        assert_eq!(tags, vec!["alpha", "Beta", "gamma"]);
    }

    #[test]
    fn v0_13_frontmatter_tags_list_shape() {
        let tags = frontmatter_tags("tags:\n  - alpha\n  - beta\ntitle: Foo\n");
        assert_eq!(tags, vec!["alpha", "beta"]);
    }

    #[test]
    fn v0_13_frontmatter_tags_comma_string_shape() {
        let tags = frontmatter_tags("tags: alpha, beta\n");
        assert_eq!(tags, vec!["alpha", "beta"]);
    }

    #[test]
    fn v0_13_frontmatter_tags_absent_returns_empty() {
        assert!(frontmatter_tags("title: Foo\n").is_empty());
    }

    #[test]
    fn v0_13_code_mask_covers_fenced_block_and_inline_span() {
        let body = "text `inline` more\n```\ncode #not-a-tag [[not-a-link]]\n```\nafter";
        let mask = code_mask(body);
        let inline_pos = body.find("inline").unwrap();
        let fence_pos = body.find("code #not-a-tag").unwrap();
        let after_pos = body.find("after").unwrap();
        assert!(mask.iter().any(|&(s, e)| inline_pos >= s && inline_pos < e));
        assert!(mask.iter().any(|&(s, e)| fence_pos >= s && fence_pos < e));
        assert!(!mask.iter().any(|&(s, e)| after_pos >= s && after_pos < e));
    }

    #[test]
    fn v0_13_inline_tags_heading_not_read_as_tag() {
        let body = "# Foo\nSome #realtag text";
        let tags = inline_tags(body, &[]);
        assert_eq!(tags, vec!["realtag"]);
    }

    #[test]
    fn v0_13_inline_tags_pure_numeric_excluded() {
        let tags = inline_tags("see #123 and #4a5", &[]);
        assert_eq!(tags, vec!["4a5"]);
    }

    #[test]
    fn v0_13_inline_tags_line_start_no_space_is_tag() {
        let tags = inline_tags("#tag rest of line", &[]);
        assert_eq!(tags, vec!["tag"]);
    }

    #[test]
    fn v0_13_inline_tags_nested_extracted_whole() {
        let tags = inline_tags("filed under #a/b today", &[]);
        assert_eq!(tags, vec!["a/b"]);
    }

    #[test]
    fn v0_13_inline_tags_and_links_inside_code_ignored() {
        let body = "`#nottag` and\n```\n#alsonottag [[NotALink]]\n```\nreal #tag";
        let mask = code_mask(body);
        let tags = inline_tags(body, &mask);
        assert_eq!(tags, vec!["tag"]);
        let links = wikilink_refs(body, &mask);
        assert!(links.is_empty());
    }

    #[test]
    fn v0_13_wikilink_refs_plain() {
        let refs = wikilink_refs("see [[Some Note]] here", &[]);
        assert_eq!(refs.len(), 1);
        assert_eq!(refs[0].target, "Some Note");
        assert_eq!(refs[0].heading, None);
        assert_eq!(refs[0].alias, None);
        assert!(!refs[0].embed);
    }

    #[test]
    fn v0_13_wikilink_refs_alias() {
        let refs = wikilink_refs("[[Target|Display Text]]", &[]);
        assert_eq!(refs[0].target, "Target");
        assert_eq!(refs[0].alias.as_deref(), Some("Display Text"));
    }

    #[test]
    fn v0_13_wikilink_refs_heading() {
        let refs = wikilink_refs("[[Target#Section One]]", &[]);
        assert_eq!(refs[0].target, "Target");
        assert_eq!(refs[0].heading.as_deref(), Some("Section One"));
        assert_eq!(refs[0].alias, None);
    }

    #[test]
    fn v0_13_wikilink_refs_heading_and_alias() {
        let refs = wikilink_refs("[[Target#Section|Shown]]", &[]);
        assert_eq!(refs[0].target, "Target");
        assert_eq!(refs[0].heading.as_deref(), Some("Section"));
        assert_eq!(refs[0].alias.as_deref(), Some("Shown"));
    }

    #[test]
    fn v0_13_wikilink_refs_embed_distinguished_from_plain() {
        let body = "![[image.png]] and [[Note Link]]";
        let refs = wikilink_refs(body, &[]);
        assert_eq!(refs.len(), 2);
        assert!(refs[0].embed);
        assert_eq!(refs[0].target, "image.png");
        assert_eq!(&body[refs[0].span.0..refs[0].span.1], "![[image.png]]");
        assert!(!refs[1].embed);
        assert_eq!(refs[1].target, "Note Link");
    }

    #[test]
    fn v0_13_rewrite_body_mixed_resolved_unresolved() {
        let body = "See [[Known]] and [[Unknown]] and ![[pic.png]] done.";
        let refs = wikilink_refs(body, &[]);
        assert_eq!(refs.len(), 3);
        let resolutions = vec![
            (refs[0].clone(), Resolution::Note("obj-123".to_string())),
            (refs[1].clone(), Resolution::Unresolved),
            (refs[2].clone(), Resolution::ImageAttachment("att-456".to_string())),
        ];
        let rewritten = rewrite_body(body, &resolutions);
        assert_eq!(
            rewritten,
            "See [[tsr:obj-123|Known]] and [[Unknown]] and ![pic.png](tsr-att://att-456) done."
        );
    }

    #[test]
    fn v0_13_rewrite_body_all_unresolved_is_byte_identical() {
        let body = "no links here, just text with #tag and normal words.";
        let rewritten = rewrite_body(body, &[]);
        assert_eq!(rewritten, body);
    }

    // --- v0.14 D1: mapped-key frontmatter parsing ---

    #[test]
    fn v0_14_unwrap_wikilink_bare() {
        assert_eq!(unwrap_wikilink("[[hackerhut]]"), Some("hackerhut".to_string()));
    }

    #[test]
    fn v0_14_unwrap_wikilink_quoted() {
        assert_eq!(unwrap_wikilink("\"[[hackerhut]]\""), Some("hackerhut".to_string()));
    }

    #[test]
    fn v0_14_unwrap_wikilink_heading() {
        assert_eq!(unwrap_wikilink("[[hackerhut#Section]]"), Some("hackerhut".to_string()));
    }

    #[test]
    fn v0_14_unwrap_wikilink_alias() {
        assert_eq!(unwrap_wikilink("[[hackerhut|Hacker Hut]]"), Some("hackerhut".to_string()));
    }

    #[test]
    fn v0_14_unwrap_wikilink_none_for_plain_value() {
        assert_eq!(unwrap_wikilink("Work"), None);
    }

    #[test]
    fn v0_14_frontmatter_mapped_values_plain_scalar() {
        let keys = vec!["group".to_string()];
        let values = frontmatter_mapped_values("group: Work\n", &keys);
        assert_eq!(values, vec![MappedFmValue { value: "Work".to_string(), wikilink_target: None }]);
    }

    #[test]
    fn v0_14_frontmatter_mapped_values_wikilink_unwrapped() {
        let keys = vec!["group".to_string()];
        let values = frontmatter_mapped_values("group: [[hackerhut]]\n", &keys);
        assert_eq!(
            values,
            vec![MappedFmValue { value: "hackerhut".to_string(), wikilink_target: Some("hackerhut".to_string()) }]
        );
    }

    #[test]
    fn v0_14_frontmatter_mapped_values_block_list_mixed() {
        let keys = vec!["project".to_string()];
        let fm = "project:\n  - [[Alpha]]\n  - Beta\n";
        let values = frontmatter_mapped_values(fm, &keys);
        assert_eq!(
            values,
            vec![
                MappedFmValue { value: "Alpha".to_string(), wikilink_target: Some("Alpha".to_string()) },
                MappedFmValue { value: "Beta".to_string(), wikilink_target: None },
            ]
        );
    }

    /// The load-bearing guard: `group: [[hackerhut]]` must NOT be shredded by the
    /// flow-list branch (which would strip only the outer bracket pair and leave
    /// literal `[hackerhut]` junk instead of unwrapping the wikilink).
    #[test]
    fn v0_14_frontmatter_key_values_flow_list_guard_vs_wikilink() {
        let plain_list = frontmatter_key_values("group: [a, b]\n", "group");
        assert_eq!(plain_list, vec!["a".to_string(), "b".to_string()], "ordinary flow list still works");

        let wikilink_raw = frontmatter_key_values("group: [[hackerhut]]\n", "group");
        assert_eq!(
            wikilink_raw,
            vec!["[[hackerhut]]".to_string()],
            "a double-bracket value must pass through whole, not be shredded by the flow-list branch"
        );
    }

    #[test]
    fn v0_14_frontmatter_mapped_values_comma_wikilinks() {
        let keys = vec!["group".to_string()];
        let values = frontmatter_mapped_values("group: [[a]], [[b]]\n", &keys);
        assert_eq!(
            values,
            vec![
                MappedFmValue { value: "a".to_string(), wikilink_target: Some("a".to_string()) },
                MappedFmValue { value: "b".to_string(), wikilink_target: Some("b".to_string()) },
            ]
        );
    }

    #[test]
    fn v0_14_frontmatter_mapped_values_unlisted_key_and_tags_ignored() {
        let keys = vec!["group".to_string(), "tags".to_string()];
        let fm = "group: Work\ntags: [alpha]\ntopic: Ignored\n";
        let values = frontmatter_mapped_values(fm, &keys);
        assert_eq!(values, vec![MappedFmValue { value: "Work".to_string(), wikilink_target: None }]);
    }

    #[test]
    fn v0_14_frontmatter_mapped_values_dedupes_case_insensitive() {
        let keys = vec!["group".to_string(), "project".to_string()];
        let fm = "group: Work\nproject: work\n";
        let values = frontmatter_mapped_values(fm, &keys);
        assert_eq!(values.len(), 1, "same value under two keys should dedupe case-insensitively");
    }

    #[test]
    fn v0_14_frontmatter_tags_unchanged_by_refactor() {
        // Existing v0.13 shapes must still round-trip through the new shared fn.
        assert_eq!(
            frontmatter_tags("title: Foo\ntags: [alpha, \"Beta\", 'gamma']\n"),
            vec!["alpha", "Beta", "gamma"]
        );
        assert_eq!(frontmatter_tags("tags:\n  - alpha\n  - beta\ntitle: Foo\n"), vec!["alpha", "beta"]);
        assert_eq!(frontmatter_tags("tags: alpha, beta\n"), vec!["alpha", "beta"]);
        assert!(frontmatter_tags("title: Foo\n").is_empty());
    }
}
