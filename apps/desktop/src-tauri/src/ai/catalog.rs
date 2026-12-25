//! The desktop's AI bundle (one-tap AI setup, 2026-12-05).
//!
//! Read at compile time from `packages/shared/ai-setup/desktop-windows.json`, or
//! `desktop-macos.json` on a Mac, which name two things:
//!
//! * **Which model each slot installs**, in install order. These are the registry's
//!   existing defaults (`slots.rs`), not new choices. `fixed: true` marks the two
//!   embedding slots: their vectors are the Vault's search and similarity space, so
//!   setup must never substitute another model there, and a test fails if the
//!   registry ever offers a second one. Text chunking is part of indexing and has no
//!   download.
//! * **Which runtime archives to fetch**, pinned to one release with an exact size and
//!   sha256. Until this module, both runtime downloads asked GitHub for the newest
//!   nightly and trusted whatever it held. A pinned asset is checked before anything
//!   is extracted, and a nightly that drops a build (whisper.cpp's newer tags carry no
//!   cuBLAS archive) can no longer change what a machine gets.
//!
//! The pins are the releases already measured on the reference machine:
//! llama.cpp `b11247` (Vulkan x64) and whisper.cpp `b5130` (cuBLAS 12.4 and CPU x64).
//! Every hash was checked against a full download on 2026-12-05.
//!
//! macOS (docs/plans/macos-port.md, 2026-12-25) pins the same llama.cpp release's Metal
//! build. It lists no `whisper-server`, because whisper.cpp publishes none for macOS: the
//! app bundles one built from the same `b5130` source
//! (`scripts/build-whisper-server-macos.ts`).

use crate::ai::slots::{self, Slot};
use serde::Deserialize;
use std::sync::LazyLock;

pub(crate) const DESKTOP_WINDOWS_JSON: &str =
    include_str!("../../../../../packages/shared/ai-setup/desktop-windows.json");

pub(crate) const DESKTOP_MACOS_JSON: &str =
    include_str!("../../../../../packages/shared/ai-setup/desktop-macos.json");

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DesktopCatalog {
    // Read by the tests and by people; the installer needs only the pick itself.
    #[cfg_attr(not(test), allow(dead_code))]
    pub version: u32,
    pub slots: Vec<SlotPick>,
    pub runtimes: Vec<RuntimeAsset>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SlotPick {
    pub slot: String,
    pub model: String,
    // Read by the tests and by people; the installer needs only the pick itself.
    #[cfg_attr(not(test), allow(dead_code))]
    pub fixed: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RuntimeAsset {
    /// `"llama-server"` or `"whisper-server"` — the same ids the progress channel uses.
    pub runtime: String,
    // Read by the tests and by people; the installer needs only the pick itself.
    #[cfg_attr(not(test), allow(dead_code))]
    pub variant: String,
    /// `None`, or `"nvidia"` for an archive that only runs with an NVIDIA GPU.
    pub requires: Option<String>,
    // Read by the tests and by people; the installer needs only the pick itself.
    #[cfg_attr(not(test), allow(dead_code))]
    pub release: String,
    pub filename: String,
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
}

pub const LLAMA_RUNTIME: &str = "llama-server";
pub const WHISPER_RUNTIME: &str = "whisper-server";

static CATALOG: LazyLock<DesktopCatalog> = LazyLock::new(|| {
    let json = if cfg!(target_os = "macos") { DESKTOP_MACOS_JSON } else { DESKTOP_WINDOWS_JSON };
    serde_json::from_str(json).expect("packages/shared/ai-setup/desktop-*.json must parse")
});

pub fn desktop_catalog() -> &'static DesktopCatalog {
    &CATALOG
}

/// The recommended model for every slot, in install order.
pub fn recommended_models() -> Vec<(Slot, &'static slots::ModelSpec)> {
    desktop_catalog()
        .slots
        .iter()
        .filter_map(|p| {
            let slot = Slot::from_str(&p.slot)?;
            Some((slot, slots::find_model(slot, &p.model)?))
        })
        .collect()
}

/// The archive this machine should run for `runtime`: the first listed entry it can
/// use. Entries that need an NVIDIA GPU come first in the file, so a machine with one
/// gets the accelerated build and every other machine falls through to the CPU one.
pub fn runtime_asset(runtime: &str, nvidia: bool) -> Option<&'static RuntimeAsset> {
    pick_runtime(&desktop_catalog().runtimes, runtime, nvidia)
}

pub(crate) fn pick_runtime<'a>(list: &'a [RuntimeAsset], runtime: &str, nvidia: bool) -> Option<&'a RuntimeAsset> {
    list.iter().find(|a| {
        a.runtime == runtime
            && match a.requires.as_deref() {
                None => true,
                Some("nvidia") => nvidia,
                Some(_) => false, // a requirement this build cannot check is never met
            }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_hex(s: &str, len: usize) -> bool {
        s.len() == len && s.chars().all(|c| c.is_ascii_hexdigit())
    }

    /// Every slot is covered exactly once, by the registry's default (first-listed)
    /// model, so one-tap setup installs what "Download recommended" always did.
    #[test]
    fn v0_37_catalog_installs_each_slots_existing_default() {
        let c = desktop_catalog();
        assert_eq!(c.version, 1);
        let picks = recommended_models();
        assert_eq!(picks.len(), c.slots.len(), "every catalog entry must resolve in the registry");
        for slot in [Slot::Text, Slot::Generative, Slot::Captioning, Slot::Image, Slot::Audio] {
            let mine: Vec<_> = picks.iter().filter(|(s, _)| *s == slot).collect();
            assert_eq!(mine.len(), 1, "slot {} must appear once", slot.dir_name());
            assert_eq!(
                mine[0].1.id,
                slots::models_for(slot)[0].id,
                "slot {} must install the registry default",
                slot.dir_name()
            );
        }
    }

    /// The embedding slots are pinned to the Vault's vector space: marked fixed, and
    /// the registry offers no second model a later change could silently swap in.
    /// Audio stays a single choice too (no new audio options on Windows).
    #[test]
    fn v0_37_embedding_slots_are_fixed_and_audio_has_one_model() {
        let c = desktop_catalog();
        for pick in &c.slots {
            let slot = Slot::from_str(&pick.slot).unwrap();
            let embedding = matches!(slot, Slot::Text | Slot::Image);
            assert_eq!(pick.fixed, embedding, "{}: fixed must mean an embedding slot", pick.slot);
            if embedding {
                assert_eq!(slots::models_for(slot).len(), 1, "{}: a second model would change the vector space", pick.slot);
            }
        }
        assert_eq!(slots::models_for(Slot::Audio).len(), 1);
        assert_eq!(c.slots[0].slot, "text", "search works first");
    }

    #[test]
    fn v0_37_runtime_assets_are_pinned_and_hashed() {
        for (c, suffix) in [(windows(), "-x64.zip"), (macos(), "-macos-arm64.tar.gz")] {
        for a in &c.runtimes {
            assert!(is_hex(&a.sha256, 64), "{}: sha256", a.filename);
            assert!(a.bytes > 1_000_000, "{}: bytes", a.filename);
            assert!(
                a.url.ends_with(&format!("/releases/download/{}/{}", a.release, a.filename)),
                "{}: the URL must name the pinned release and the declared file",
                a.url
            );
            assert!(a.filename.ends_with(suffix), "{}: one platform's archives only", a.filename);
        }
        }
        assert!(runtime_asset(LLAMA_RUNTIME, false).is_some());
        assert!(runtime_asset(LLAMA_RUNTIME, true).is_some());
    }

    fn windows() -> DesktopCatalog {
        serde_json::from_str(DESKTOP_WINDOWS_JSON).unwrap()
    }

    fn macos() -> DesktopCatalog {
        serde_json::from_str(DESKTOP_MACOS_JSON).unwrap()
    }

    /// Both files on every platform, since CI's Rust tests run on Windows. The same models
    /// everywhere: the text and image ones define the Vault's search space.
    #[test]
    fn macos_catalog_offers_the_models_windows_does() {
        let picks = |c: &DesktopCatalog| -> Vec<(String, String, bool)> {
            c.slots.iter().map(|p| (p.slot.clone(), p.model.clone(), p.fixed)).collect()
        };
        assert_eq!(picks(&macos()), picks(&windows()));
        let m = macos();
        let llama = pick_runtime(&m.runtimes, LLAMA_RUNTIME, false).unwrap();
        assert_eq!(llama.variant, "metal");
        assert_eq!(llama.release, pick_runtime(&windows().runtimes, LLAMA_RUNTIME, false).unwrap().release);
        assert!(pick_runtime(&m.runtimes, WHISPER_RUNTIME, false).is_none(), "the app carries its own");
    }

    /// NVIDIA machines get cuBLAS, everyone else the CPU build — the same split
    /// `download_whisper_server` made from the release listing.
    #[test]
    fn v0_37_whisper_runtime_follows_the_gpu() {
        let c = windows();
        let runtime_asset = |runtime: &str, nvidia: bool| pick_runtime(&c.runtimes, runtime, nvidia);
        let cuda = runtime_asset(WHISPER_RUNTIME, true).unwrap();
        assert_eq!(cuda.filename, "whisper-cublas-12.4.0-bin-x64.zip");
        let cpu = runtime_asset(WHISPER_RUNTIME, false).unwrap();
        assert_eq!(cpu.filename, "whisper-bin-x64.zip");
        assert_eq!(runtime_asset(LLAMA_RUNTIME, false).unwrap().variant, "vulkan");
        assert!(runtime_asset("not-a-runtime", true).is_none());
    }

    #[test]
    fn v0_37_unknown_requirements_are_never_met() {
        let list = vec![RuntimeAsset {
            runtime: "x".into(),
            variant: "rocm".into(),
            requires: Some("amd".into()),
            release: "r".into(),
            filename: "f".into(),
            url: "u".into(),
            bytes: 1,
            sha256: "s".into(),
        }];
        assert!(pick_runtime(&list, "x", true).is_none());
        assert!(pick_runtime(&list, "x", false).is_none());
    }
}
