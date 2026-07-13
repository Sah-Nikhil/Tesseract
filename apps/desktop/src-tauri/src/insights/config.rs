//! Insights detector tunables (v0.7 D4/D5/D6). Same convention as `sync/config.rs`:
//! starting points, expect tuning per the plan's §7 risk note.

/// Duplicate detector (D4): cosine similarity floor per embedding space.
pub const DUPLICATE_THRESHOLD_TEXT: f32 = 0.92;
/// SigLIP2 self-similarity runs high, so the image-space floor is stricter.
pub const DUPLICATE_THRESHOLD_IMAGE: f32 = 0.96;

/// Relationship-suggestion band (D5): text-space cosine must fall in this range
/// AND be corroborated by at least one boost signal (shared Collection, ≥2 shared
/// tags, or a common third Object) to become a suggestion.
pub const RELATIONSHIP_BAND_LOW: f32 = 0.80;
pub const RELATIONSHIP_BAND_HIGH: f32 = 0.92;
/// Minimum shared tags to count as a boost signal on their own.
pub const RELATIONSHIP_MIN_SHARED_TAGS: usize = 2;

/// Tag-duplicate detector (D6): either signal alone is sufficient.
pub const TAG_DUP_COSINE: f32 = 0.85;
pub const TAG_DUP_LEVENSHTEIN: f64 = 0.8;
