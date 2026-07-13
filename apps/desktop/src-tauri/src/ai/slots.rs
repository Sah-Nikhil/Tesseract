//! Model-slot registry (v0.5 D10) — ADR-0008's swappable-slot design made concrete.
//! Slot → default model + documented fallbacks. A fallback swap is a Settings
//! download away, not a code change. Filenames/repos verified against HuggingFace
//! on 2026-07-08. sha256 pins are TODO (KNOWN_ISSUES v0.5): None ⇒ verify skipped.

use serde::Serialize;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSpec {
    pub filename: &'static str,
    pub url: &'static str,
    pub sha256: Option<&'static str>,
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
}

impl Slot {
    pub fn dir_name(&self) -> &'static str {
        match self {
            Slot::Text => "text",
            Slot::Generative => "generative",
            Slot::Captioning => "captioning",
            Slot::Image => "image",
        }
    }
    pub fn from_str(s: &str) -> Option<Slot> {
        match s {
            "text" => Some(Slot::Text),
            "generative" => Some(Slot::Generative),
            "captioning" => Some(Slot::Captioning),
            "image" => Some(Slot::Image),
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
        url: "https://huggingface.co/unsloth/embeddinggemma-300m-GGUF/resolve/main/embeddinggemma-300M-Q8_0.gguf",
        sha256: None,
    }],
}];

pub const GENERATIVE_MODELS: &[ModelSpec] = &[ModelSpec {
    id: "qwen3-8b-q4km",
    label: "Qwen3-8B (Q4_K_M) — default",
    size_mb: 5030,
    files: &[FileSpec {
        filename: "Qwen3-8B-Q4_K_M.gguf",
        url: "https://huggingface.co/Qwen/Qwen3-8B-GGUF/resolve/main/Qwen3-8B-Q4_K_M.gguf",
        sha256: None,
    }],
}];

pub const CAPTIONING_MODELS: &[ModelSpec] = &[
    ModelSpec {
        id: "smolvlm2-2.2b-q4km",
        label: "SmolVLM2 2.2B (Q4_K_M) — default",
        size_mb: 2200,
        files: &[
            FileSpec {
                filename: "SmolVLM2-2.2B-Instruct-Q4_K_M.gguf",
                url: "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF/resolve/main/SmolVLM2-2.2B-Instruct-Q4_K_M.gguf",
                sha256: None,
            },
            FileSpec {
                filename: "mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf",
                url: "https://huggingface.co/ggml-org/SmolVLM2-2.2B-Instruct-GGUF/resolve/main/mmproj-SmolVLM2-2.2B-Instruct-Q8_0.gguf",
                sha256: None,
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
                url: "https://huggingface.co/ggml-org/moondream2-20250414-GGUF/resolve/main/moondream2-text-model-f16_ct-vicuna.gguf",
                sha256: None,
            },
            FileSpec {
                filename: "moondream2-mmproj-f16-20250414.gguf",
                url: "https://huggingface.co/ggml-org/moondream2-20250414-GGUF/resolve/main/moondream2-mmproj-f16-20250414.gguf",
                sha256: None,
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
        url: "https://huggingface.co/onnx-community/siglip2-base-patch16-256-ONNX/resolve/main/onnx/vision_model_fp16.onnx",
        sha256: None,
    }],
}];

pub fn models_for(slot: Slot) -> &'static [ModelSpec] {
    match slot {
        Slot::Text => TEXT_MODELS,
        Slot::Generative => GENERATIVE_MODELS,
        Slot::Captioning => CAPTIONING_MODELS,
        Slot::Image => IMAGE_MODELS,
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
}
