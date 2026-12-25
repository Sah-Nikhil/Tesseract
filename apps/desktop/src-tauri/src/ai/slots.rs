//! Model-slot registry (v0.5 D10) — ADR-0008's swappable-slot design made concrete.
//! Slot → default model + documented fallbacks. A fallback swap is a Settings
//! download away, not a code change. Filenames/repos verified against HuggingFace
//! on 2026-07-08.
//!
//! One-tap AI setup (2026-12-05): every URL names a fixed HuggingFace **revision**
//! (a commit hash), never `main`, and carries the file's exact byte count and sha256
//! as HuggingFace's LFS metadata reported them at that revision. A file served from
//! `main` can change under the same name, and a hash pinned against a moving target
//! would start failing every download the day upstream re-uploads. Only the URL is
//! pinned: an install is recognised by its filename, so weights downloaded from
//! `main` before this change still count as installed.
//!
//! The audio slot's single model is not written here at all. It is read from
//! `packages/shared/ai-setup/whisper-turbo.json`, the artifact the phone's installer
//! reads too, so the two apps name one file with one hash. The Hindi speech model (v0.40)
//! is read the same way, from `packages/shared/ai-setup/sravaani-1.5.json`.

use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSpec {
    pub filename: &'static str,
    pub url: &'static str,
    /// `None` ⇒ the download is not verified. Every recommended model has one.
    pub sha256: Option<&'static str>,
    /// Exact size in bytes, when pinned. Lets a resumed download say how much is
    /// left before it has asked the server, and catches a truncated file before the
    /// hash is computed.
    pub bytes: Option<u64>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub size_mb: u64, // approximate, for the disk-space preflight + UI
    pub files: &'static [FileSpec],
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Slot {
    Text,
    Generative,
    Captioning,
    Image,
    /// v0.28 (ADR-0044). The fifth slot, and the one that makes ADR-0043's rule
    /// executable: without it the desktop has no way to transcribe a memo whose WAV
    /// the phone no longer has.
    Audio,
    /// v0.40: the model that writes Hindi memos (`ai::hindi_engine`), beside Whisper and never
    /// instead of it. A slot of its own, not a second model of `Audio`: that way it has its own
    /// folder, download key and delete, and neither model can stand in for the other. Unlike
    /// the other five it is only for some users: `commands::system::list_slots` leaves it out,
    /// and one-tap setup lists it when the user speaks Hindi (`ai::speech_models`).
    HindiSpeech,
}

impl Slot {
    pub fn dir_name(&self) -> &'static str {
        match self {
            Slot::Text => "text",
            Slot::Generative => "generative",
            Slot::Captioning => "captioning",
            Slot::Image => "image",
            Slot::Audio => "audio",
            Slot::HindiSpeech => "hindi-speech",
        }
    }
    pub fn from_str(s: &str) -> Option<Slot> {
        match s {
            "text" => Some(Slot::Text),
            "generative" => Some(Slot::Generative),
            "captioning" => Some(Slot::Captioning),
            "image" => Some(Slot::Image),
            "audio" => Some(Slot::Audio),
            "hindi-speech" => Some(Slot::HindiSpeech),
            _ => None,
        }
    }
}

pub const TEXT_MODELS: &[ModelSpec] = &[ModelSpec {
    id: "embeddinggemma-300m-q8",
    label: "EmbeddingGemma 300m (Q8_0) — default",
    size_mb: 330,
    files: &[FileSpec {
        filename: "embeddinggemma-300M-Q8_0.gguf",
        url: "https://huggingface.co/unsloth/embeddinggemma-300m-GGUF/resolve/6661a6504c30d8304af13455cb4a5d4f5bc6011f/embeddinggemma-300M-Q8_0.gguf",
        sha256: Some("a0f7b4e13c397a6e1b32c2de75b1f65a14c92ec524d5f674d94a4290a1c4969b"),
        bytes: Some(328_577_056),
    }],
}];

pub const GENERATIVE_MODELS: &[ModelSpec] = &[ModelSpec {
    id: "qwen3-8b-q4km",
    label: "Qwen3-8B (Q4_K_M) — default",
    size_mb: 5030,
    files: &[FileSpec {
        filename: "Qwen3-8B-Q4_K_M.gguf",
        url: "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/7c41481f57cb95916b40956ab2f0b139b296d974/Qwen3-8B-Q4_K_M.gguf",
        sha256: Some("d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785"),
        bytes: Some(5_027_783_488),
    }],
}];

pub const CAPTIONING_MODELS: &[ModelSpec] = &[
    ModelSpec {
        id: "smolvlm2-2.2b-q4km",
        label: "SmolVLM2 2.2B (Q4_K_M) — default",
        size_mb: 1705, // was 2200 until the files were measured (1_705_125_856 bytes)
        files: &[
            FileSpec {
                filename: "SmolVLM2-2.2B-Instruct-Q4_K_M.gguf",
                url: "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF/resolve/1bc3c9f74ceafd4c8d4411cc9cf188bba3798f91/SmolVLM2-2.2B-Instruct-Q4_K_M.gguf",
                sha256: Some("0cf76814555b8665149075b74ab6b5c1d428ea1d3d01c1918c12012e8d7c9f58"),
                bytes: Some(1_112_602_656),
            },
            FileSpec {
                filename: "mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf",
                url: "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF/resolve/1bc3c9f74ceafd4c8d4411cc9cf188bba3798f91/mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf",
                sha256: Some("ae07ea1facd07dd3230c4483b63e8cda96c6944ad2481f33d531f79e892dd024"),
                bytes: Some(592_523_200),
            },
        ],
    },
    ModelSpec {
        id: "moondream2",
        label: "Moondream2 (fallback)",
        size_mb: 3700,
        files: &[
            FileSpec {
                filename: "moondream2-text-model-f16_ct-vicuna.gguf",
                url: "https://huggingface.co/ggml-org/moondream2-20250414-GGUF/resolve/97d0efa4667189aea70998d0b1ee36a7a3214fcb/moondream2-text-model-f16_ct-vicuna.gguf",
                sha256: Some("925bcb666baf69ed747e26121af287b16ae7764483be9548b1382f29783689a5"),
                bytes: Some(2_839_535_072),
            },
            FileSpec {
                filename: "moondream2-mmproj-f16-20250414.gguf",
                url: "https://huggingface.co/ggml-org/moondream2-20250414-GGUF/resolve/97d0efa4667189aea70998d0b1ee36a7a3214fcb/moondream2-mmproj-f16-20250414.gguf",
                sha256: Some("4cc1cb3660d87ff56432ebeb7884ad35d67c48c7b9f6b2856f305e39c38eed8f"),
                bytes: Some(909_777_984),
            },
        ],
    },
];

// v0.4 D2 named a local export script (scripts/export_siglip2_onnx.py) as the
// source; deviated (user-confirmed, v0.7.5) to onnx-community's pre-exported ONNX
// instead — same download-button UX as the other three slots, no Python/torch
// needed on the user's machine. Vision-tower only (no text_model.onnx — Insights
// only needs image→vector, not image-text matching). fp16 balances size/quality;
// int8/q4 variants exist in the same repo if fp16 is too slow on CPU fallback.
pub const IMAGE_MODELS: &[ModelSpec] = &[ModelSpec {
    id: "siglip2-base-patch16-256-vision-fp16",
    label: "SigLIP2 base/256 vision encoder (fp16) — default",
    size_mb: 186,
    files: &[FileSpec {
        filename: "vision_model_fp16.onnx",
        url: "https://huggingface.co/onnx-community/siglip2-base-patch16-256-ONNX/resolve/d1114256522a37ffa257a0a58017348ab0058db2/onnx/vision_model_fp16.onnx",
        sha256: Some("fe9ad8020a6d3d98d394c9be8f07064066135fc2f87ec11692de0b677c0ac4db"),
        bytes: Some(186_131_676),
    }],
}];

/// v0.28 (ADR-0044): the audio slot's one model, Whisper large-v3-turbo Q5_0.
///
/// ADR-0008 picked large-v3-turbo and this slot does not revisit that. It stays the
/// desktop's finalizer in every transcription mode: one-tap setup adds no audio
/// choices on Windows, and a memo the phone drafts with a smaller model (the user's
/// approved Both-mode split) is still finished here with these weights.
///
/// Read from `packages/shared/ai-setup/whisper-turbo.json` at compile time — the
/// artifact the phone's installer reads too — so the id, file, revision-pinned URL,
/// byte count and sha256 exist once. `v0_37_audio_slot_reads_the_shared_artifact`
/// pins the parse, so the `expect` below cannot fire in a build that passed its tests.
pub(crate) const WHISPER_TURBO_JSON: &str =
    include_str!("../../../../../packages/shared/ai-setup/whisper-turbo.json");

/// The shared artifact's shape: `{ id, filename, url, bytes, sha256 }`, nothing else.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SharedArtifact {
    pub id: String,
    pub filename: String,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

fn leak(s: String) -> &'static str {
    Box::leak(s.into_boxed_str())
}

/// v0.40: the Hindi speech model, SraVaani 1.5 (Q8_0). Every fact about the file is in this
/// artifact, so moving to another copy of it is an edit to the JSON alone.
pub(crate) const SRAVAANI_JSON: &str =
    include_str!("../../../../../packages/shared/ai-setup/sravaani-1.5.json");

static AUDIO_MODELS: LazyLock<[ModelSpec; 1]> =
    LazyLock::new(|| [shared_model(WHISPER_TURBO_JSON, "Whisper large-v3-turbo (Q5_0) — default")]);

static HINDI_SPEECH_MODELS: LazyLock<[ModelSpec; 1]> =
    LazyLock::new(|| [shared_model(SRAVAANI_JSON, "SraVaani 1.5 (Hindi transcription)")]);

/// The registry entry of a shared artifact. Tests parse both artifacts, so the `expect` cannot
/// fire in a build that passed them.
fn shared_model(json: &str, label: &'static str) -> ModelSpec {
    let a: SharedArtifact = serde_json::from_str(json).expect("packages/shared/ai-setup must parse");
    let files: &'static [FileSpec] = Box::leak(Box::new([FileSpec {
        filename: leak(a.filename),
        url: leak(a.url),
        sha256: Some(leak(a.sha256)),
        bytes: Some(a.bytes),
    }]));
    ModelSpec { id: leak(a.id), label, size_mb: (a.bytes + 500_000) / 1_000_000, files }
}

pub fn models_for(slot: Slot) -> &'static [ModelSpec] {
    match slot {
        Slot::Text => TEXT_MODELS,
        Slot::Generative => GENERATIVE_MODELS,
        Slot::Captioning => CAPTIONING_MODELS,
        Slot::Image => IMAGE_MODELS,
        Slot::Audio => &AUDIO_MODELS[..],
        Slot::HindiSpeech => &HINDI_SPEECH_MODELS[..],
    }
}

pub fn find_model(slot: Slot, model_id: &str) -> Option<&'static ModelSpec> {
    models_for(slot).iter().find(|m| m.id == model_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn v0_5_find_model_lookup() {
        let m = find_model(Slot::Text, "embeddinggemma-300m-q8");
        assert!(m.is_some());
        assert_eq!(m.unwrap().id, "embeddinggemma-300m-q8");

        assert!(find_model(Slot::Text, "not-a-real-model").is_none());
        assert!(
            find_model(Slot::Generative, "embeddinggemma-300m-q8").is_none(),
            "a text-slot model id should not resolve under a different slot"
        );
    }

    /// v0.28: the audio slot resolves, and resolves only under `Slot::Audio`.
    #[test]
    fn v0_28_audio_slot_is_registered() {
        let m = find_model(Slot::Audio, "whisper-large-v3-turbo-q5_0")
            .expect("the audio slot's default model must resolve");
        assert_eq!(m.files.len(), 1, "whisper ships one weights file, not a pair");
        assert_eq!(m.files[0].filename, "ggml-large-v3-turbo-q5_0.bin");

        for other in [Slot::Text, Slot::Generative, Slot::Captioning, Slot::Image] {
            assert!(
                find_model(other, "whisper-large-v3-turbo-q5_0").is_none(),
                "the audio model id must not resolve under another slot"
            );
        }
    }

    /// The audio slot is built from the shared artifact, field for field, so the
    /// phone and the desktop cannot name different files or hashes for this model.
    #[test]
    fn v0_37_audio_slot_reads_the_shared_artifact() {
        let a: SharedArtifact = serde_json::from_str(WHISPER_TURBO_JSON).expect("shared artifact parses");
        let m = &models_for(Slot::Audio)[0];
        assert_eq!(m.id, a.id);
        assert_eq!(m.id, "whisper-large-v3-turbo-q5_0", "the id other code and the phone key on");
        assert_eq!(m.files.len(), 1);
        assert_eq!(m.files[0].filename, a.filename);
        assert_eq!(m.files[0].url, a.url);
        assert_eq!(m.files[0].sha256, Some(a.sha256.as_str()));
        assert_eq!(m.files[0].bytes, Some(a.bytes));
        assert_eq!(m.size_mb, 574, "the Settings label keeps reading 574 MB");
    }

    /// v0.40: the Hindi model is read from its artifact, field for field, and answers to its own
    /// slot only: a Whisper id never resolves to it, nor the reverse.
    #[test]
    fn v0_40_the_hindi_model_is_its_artifact_in_a_slot_of_its_own() {
        let a: SharedArtifact = serde_json::from_str(SRAVAANI_JSON).expect("shared artifact parses");
        let [m] = models_for(Slot::HindiSpeech) else { panic!("one Hindi model") };
        assert_eq!((m.id, m.label, m.size_mb), (a.id.as_str(), "SraVaani 1.5 (Hindi transcription)", 540));
        let [f] = m.files else { panic!("one file") };
        assert_eq!((f.filename, f.url), (a.filename.as_str(), a.url.as_str()));
        assert_eq!((f.bytes, f.sha256), (Some(a.bytes), Some(a.sha256.as_str())));
        assert!(find_model(Slot::Audio, m.id).is_none());
        assert!(find_model(Slot::HindiSpeech, models_for(Slot::Audio)[0].id).is_none());
        assert_eq!(models_for(Slot::Audio).len(), 1, "Whisper stays the audio slot's only model");
    }

    /// Every model the registry can download names a fixed revision and carries an
    /// exact size and sha256, and the URL serves the declared filename. A URL on
    /// `main` would let upstream change the bytes under a pinned hash; a filename that
    /// differs from the URL's last segment lands where `installed_model` never looks.
    #[test]
    fn v0_37_every_registry_file_is_pinned_and_hashed() {
        for slot in [Slot::Text, Slot::Generative, Slot::Captioning, Slot::Image, Slot::Audio, Slot::HindiSpeech] {
            for m in models_for(slot) {
                for f in m.files {
                    let rev = f
                        .url
                        .split("/resolve/")
                        .nth(1)
                        .and_then(|rest| rest.split('/').next())
                        .unwrap_or("");
                    assert!(
                        rev.len() == 40 && rev.chars().all(|c| c.is_ascii_hexdigit()),
                        "{}: URL must pin a 40-hex revision, got {rev:?}",
                        f.filename
                    );
                    assert!(f.url.ends_with(&format!("/{}", f.filename)), "{}", f.url);
                    let sha = f.sha256.unwrap_or_else(|| panic!("{} has no sha256", f.filename));
                    assert!(sha.len() == 64 && sha.chars().all(|c| c.is_ascii_hexdigit()), "{sha}");
                    assert!(f.bytes.is_some_and(|b| b > 1_000_000), "{} has no byte count", f.filename);
                }
                // The approximate figure the preflight and labels use stays within 10%
                // of the exact one.
                let exact: u64 = m.files.iter().filter_map(|f| f.bytes).sum();
                let approx = m.size_mb * 1_000_000;
                assert!(approx.abs_diff(exact) * 10 <= exact, "{}: size_mb {} vs {exact} bytes", m.id, m.size_mb);
            }
        }
    }

    /// `dir_name` and `from_str` are a round trip, and the audio slot is in it.
    /// They are two hand-written matches over one enum, which is exactly the shape
    /// that silently loses an arm: a slot whose directory is right but which no
    /// command string can name would download into a folder nothing ever reads.
    #[test]
    fn v0_28_every_slot_round_trips_through_its_dir_name() {
        for slot in [
            Slot::Text,
            Slot::Generative,
            Slot::Captioning,
            Slot::Image,
            Slot::Audio,
            Slot::HindiSpeech,
        ] {
            let parsed = Slot::from_str(slot.dir_name());
            assert!(
                parsed.is_some_and(|p| p == slot),
                "slot '{}' did not round trip through from_str",
                slot.dir_name()
            );
            assert!(
                !models_for(slot).is_empty(),
                "slot '{}' has no models registered",
                slot.dir_name()
            );
        }
    }
}
