//! All Sync/embedding tunables in one place (v0.4 D7). Tune by feel during the
//! §8 verification; every value here is a starting point, not a settled fact.

/// EmbeddingGemma-300m output dimension (must match the vec0 tables in 0001).
#[allow(dead_code)] // used for validation in v0.5
pub const EMBED_DIM: usize = 768;

/// Cosine similarity required to join an existing Collection's centroid (D7).
pub const ASSIGN_THRESHOLD: f32 = 0.60;

/// Minimum members for a discovered cluster to become a Collection (D6).
pub const MIN_CLUSTER_SIZE: usize = 3;

/// DBSCAN neighborhood radius in **cosine distance** (1 - cosine similarity).
/// eps = 0.35 ⇒ points within ~0.65 cosine similarity are neighbors.
pub const DBSCAN_EPS: f32 = 0.35;

/// Kill the llama-server subprocess after this long idle (ADR-0009 RAM budget).
pub const IDLE_KILL_MS: u64 = 60_000;

/// Embedding request batch size to llama-server.
pub const EMBED_BATCH: usize = 16;

/// Max embed-job attempts before giving up (retried on next drain).
pub const MAX_ATTEMPTS: i64 = 3;

/// v0.17.2: link-preview fetches claimed per pass. Small on purpose — these are
/// sequential outbound HTTP requests to third-party hosts, not local model calls,
/// so a big batch just means a long stretch of the drain spent on the network.
pub const LINK_PREVIEW_BATCH: usize = 4;

/// llama-server bind host/port. Fixed high port; change if it collides.
pub const LLAMA_HOST: &str = "127.0.0.1";
pub const LLAMA_PORT: u16 = 51737;

/// Bundled llama-server binary name (resolved from the app's resources/bin).
#[cfg(windows)]
pub const LLAMA_SERVER_BIN: &str = "llama-server.exe";
#[cfg(not(windows))]
pub const LLAMA_SERVER_BIN: &str = "llama-server";

/// EmbeddingGemma document-embedding prompt prefix. VERIFY against the model card
/// before trusting clustering quality — mixing prefixed/unprefixed inputs silently
/// degrades results and would require a full re-embed to fix (v0.4 risk note).
pub const DOC_PREFIX: &str = "title: none | text: ";

/// EmbeddingGemma *query*-embedding prompt prefix (v0.9 D3) — deliberately
/// different from `DOC_PREFIX`; the doc/query asymmetry is intentional to the
/// model family (same "title: ... | text: " convention, query side). Same
/// unverified-against-the-model-card caveat as `DOC_PREFIX`.
pub const QUERY_PREFIX: &str = "task: search result | query: ";

/// Canvas layout: card cell pitch for Sync-placed grids. Single source of truth
/// (v0.15.3) — `commands::canvas.rs`'s backfill grid and `place_object_in_box` both
/// import these instead of keeping their own divergent copies.
pub const CELL_W: f64 = 300.0;
pub const CELL_H: f64 = 200.0;
pub const BOX_PAD: f64 = 24.0;
/// Box header height (name label strip) reserved above the member grid.
pub const HEADER: f64 = 40.0;

// --- v0.5 generative tail ---

/// Only Objects with fewer than this many tags get tag suggestions in a Sync pass.
pub const TAG_SPARSE_THRESHOLD: i64 = 2;

/// Cap on tag-suggestion calls per Sync (bounds Sync duration; §7 risk note).
pub const MAX_TAG_OBJECTS_PER_SYNC: usize = 40;

/// How many nearest existing tags ground the suggestion prompt (D7).
pub const TAG_TOP_K: usize = 15;

/// Member samples fed to the cluster-naming prompt.
pub const NAME_SAMPLE_MEMBERS: usize = 8;
