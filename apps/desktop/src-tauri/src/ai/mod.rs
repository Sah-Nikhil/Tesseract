//! v0.5 generative layer: slot registry, prompts, chat runtime, downloads.

pub mod audio;
pub mod catalog;
pub mod chat;
pub mod cleanup;
pub mod download;
pub mod prompts;
pub mod loanwords;
pub mod numbers;
pub mod romanize;
pub mod heard_language;
pub mod hindi_engine;
pub mod scripts;
pub mod setup;
pub mod slots;
pub mod speech_models;
pub mod transcribe;

use crate::models_host::llama_server_path;
use chat::LlamaChat;
use slots::{ModelSpec, Slot};
use std::path::PathBuf;
use tauri::AppHandle;

pub const GENERATIVE_PORT: u16 = 51738;
pub const CAPTIONING_PORT: u16 = 51739;

/// v0.14.5: resolves through `vault::ai_root` (config override or app_data_dir),
/// not `app_data_dir()` directly — every model-slot consumer goes through this.
pub fn slot_dir(app: &AppHandle, slot: Slot) -> Result<PathBuf, String> {
    Ok(slot_dir_in(&crate::vault::ai_root(app)?, slot))
}

/// [`slot_dir`] under an AI folder that need not be the configured one.
pub(crate) fn slot_dir_in(ai_root: &std::path::Path, slot: Slot) -> PathBuf {
    ai_root.join("models").join(slot.dir_name())
}

/// First registry model whose files are all present in the slot dir (default first,
/// so the default wins when both a default and a fallback are downloaded).
pub fn installed_model(app: &AppHandle, slot: Slot) -> Option<&'static ModelSpec> {
    let dir = slot_dir(app, slot).ok()?;
    slots::models_for(slot)
        .iter()
        .find(|m| m.files.iter().all(|f| dir.join(f.filename).exists()))
}

/// Build the generative-slot chat host, if the binary + model are installed.
pub fn make_generative(app: &AppHandle) -> Option<LlamaChat> {
    let bin = llama_server_path(app)?;
    let dir = slot_dir(app, Slot::Generative).ok()?;
    let spec = installed_model(app, Slot::Generative)?;
    Some(LlamaChat::new(
        bin,
        dir.join(spec.files[0].filename),
        None,
        GENERATIVE_PORT,
    ))
}

/// v0.47 (ADR-0066): the generative model as a reader, if it is installed.
pub fn make_reader(app: &AppHandle) -> Option<crate::models_host::NoteReader> {
    let bin = llama_server_path(app)?;
    let dir = slot_dir(app, Slot::Generative).ok()?;
    let spec = installed_model(app, Slot::Generative)?;
    Some(crate::models_host::NoteReader::new(bin, &dir.join(spec.files[0].filename)))
}

/// v0.28 (ADR-0044): build the audio-slot host, if both halves are installed.
///
/// Returns `None` when either the `whisper-server` binary or the weights are
/// missing, matching the other slots' "not installed ⇒ graceful skip" contract.
/// The drain turns that `None` into a job failure carrying *which* half is absent
/// (`models_host::audio_slot_paths`), because a slot with two independent downloads
/// has two ways to be half-installed and a generic skip would hide both.
pub fn make_transcriber(app: &AppHandle) -> Option<transcribe::Transcriber> {
    let bin = crate::models_host::whisper_server_path(app)?;
    let model = crate::models_host::audio_model_path(app)?;
    Some(transcribe::Transcriber::new(bin, model))
}

/// Build the captioning-slot host (model + mmproj), if installed.
pub fn make_captioner(app: &AppHandle) -> Option<LlamaChat> {
    let bin = llama_server_path(app)?;
    let dir = slot_dir(app, Slot::Captioning).ok()?;
    let spec = installed_model(app, Slot::Captioning)?;
    let mmproj = spec.files.get(1).map(|f| dir.join(f.filename));
    Some(LlamaChat::new(
        bin,
        dir.join(spec.files[0].filename),
        mmproj,
        CAPTIONING_PORT,
    ))
}
