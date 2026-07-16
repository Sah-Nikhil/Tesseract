//! Wikilink target resolution (v0.13, pure). Mirrors Obsidian's own resolution
//! order: an exact vault-relative-path match wins outright; otherwise a basename
//! match is used only if it's unique across the vault — an ambiguous basename is
//! safer left unresolved (D4) than guessing wrong. Case-insensitive throughout
//! (Obsidian's default).

use std::collections::HashMap;

pub struct LinkIndex {
    /// lowercased relative-path-without-extension -> object_id
    by_path: HashMap<String, String>,
    /// lowercased basename (final path segment) -> every object_id sharing it
    by_basename: HashMap<String, Vec<String>>,
}

impl LinkIndex {
    /// `notes`: (object_id, relative_path_without_extension) for every imported note,
    /// path segments forward-slash-joined (matches `mod.rs`'s Collection-path convention).
    pub fn build(notes: &[(String, String)]) -> Self {
        let mut by_path: HashMap<String, String> = HashMap::new();
        let mut by_basename: HashMap<String, Vec<String>> = HashMap::new();
        for (object_id, rel_path_no_ext) in notes {
            by_path.insert(rel_path_no_ext.to_lowercase(), object_id.clone());
            let basename = rel_path_no_ext.rsplit('/').next().unwrap_or(rel_path_no_ext.as_str());
            by_basename.entry(basename.to_lowercase()).or_default().push(object_id.clone());
        }
        Self { by_path, by_basename }
    }

    /// `target` is a wikilink's raw target text (e.g. `"Foo"`, `"Projects/Foo"`) —
    /// never has an extension in Obsidian's own link syntax.
    pub fn resolve(&self, target: &str) -> Option<String> {
        let key = target.to_lowercase();
        if let Some(id) = self.by_path.get(&key) {
            return Some(id.clone());
        }
        let basename_key = key.rsplit('/').next().unwrap_or(&key);
        match self.by_basename.get(basename_key) {
            Some(ids) if ids.len() == 1 => Some(ids[0].clone()),
            _ => None, // missing, or ambiguous across >1 note — both are "unresolved" (D4)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_13_link_index_exact_path_match() {
        let idx = LinkIndex::build(&[
            ("id1".to_string(), "Projects/Work/Foo".to_string()),
            ("id2".to_string(), "Foo".to_string()),
        ]);
        assert_eq!(idx.resolve("Projects/Work/Foo"), Some("id1".to_string()));
    }

    #[test]
    fn v0_13_link_index_unique_basename_match() {
        let idx = LinkIndex::build(&[("id1".to_string(), "Projects/Work/UniqueNote".to_string())]);
        assert_eq!(idx.resolve("UniqueNote"), Some("id1".to_string()));
    }

    #[test]
    fn v0_13_link_index_ambiguous_basename_is_unresolved() {
        let idx = LinkIndex::build(&[
            ("id1".to_string(), "Projects/Ideas".to_string()),
            ("id2".to_string(), "Personal/Ideas".to_string()),
        ]);
        assert_eq!(idx.resolve("Ideas"), None, "two notes named Ideas.md in different folders must not guess");
    }

    #[test]
    fn v0_13_link_index_case_insensitive() {
        let idx = LinkIndex::build(&[("id1".to_string(), "mynote".to_string())]);
        assert_eq!(idx.resolve("MyNote"), Some("id1".to_string()));
    }

    #[test]
    fn v0_13_link_index_unknown_target_is_none() {
        let idx = LinkIndex::build(&[("id1".to_string(), "Foo".to_string())]);
        assert_eq!(idx.resolve("Bar"), None);
    }
}
