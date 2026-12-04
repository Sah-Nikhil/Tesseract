//! v0.36.1 (ADR-0056): Settings → About → Third-party licences reads
//! `THIRD_PARTY_NOTICES.json` on demand.
//!
//! `scripts/third-party-notices.ts` writes it beside the notices text before every bundled
//! `tauri build`, and `tauri.bundle.conf.json` ships both as resources. The base
//! `tauri.conf.json` never names them, so a `--no-bundle` test build or a bare cargo build
//! has no file, and this command says so instead of failing to compile. The file is read
//! only when the view opens, never at startup. Rust checks the file is JSON and passes it
//! through unread: the shape belongs to the generator and `ThirdPartyLicences` in
//! `packages/shared/src/licences.ts`.

use std::path::{Path, PathBuf};

use tauri::{ipc::Response, AppHandle, Manager, Runtime};

pub const FILE: &str = "THIRD_PARTY_NOTICES.json";

/// Installed: the resource directory. Debug builds also look beside `Cargo.toml`, where
/// the generator writes, so `bun run dev` shows the list after `bun run notices`.
fn candidates<R: Runtime>(app: &AppHandle<R>) -> Vec<PathBuf> {
    #[cfg_attr(not(debug_assertions), allow(unused_mut))]
    let mut paths: Vec<PathBuf> = app
        .path()
        .resource_dir()
        .ok()
        .map(|d| d.join(FILE))
        .into_iter()
        .collect();
    // Compiled out of release builds, so the build machine's path never reaches the binary.
    #[cfg(debug_assertions)]
    paths.push(Path::new(env!("CARGO_MANIFEST_DIR")).join(FILE));
    paths
}

/// The message for a missing file. Debug builds are developers, who can generate it; a
/// release build without it is a test build or a broken install.
fn missing_message(debug: bool) -> String {
    if debug {
        format!("{FILE} is missing. Run `bun run notices` to generate it.")
    } else {
        "The licence list is not in this build. Builds made without the installer (test builds) leave it out; reinstalling Tesseract restores it."
            .to_string()
    }
}

/// The first readable candidate, checked as JSON. Errors are shown to the user as they are.
pub fn read(paths: &[PathBuf], debug: bool) -> Result<String, String> {
    let path = paths
        .iter()
        .find(|p| p.is_file())
        .ok_or_else(|| missing_message(debug))?;
    let text = std::fs::read_to_string(path)
        .map_err(|e| format!("Could not read the licence list: {e}"))?;
    serde_json::from_str::<serde::de::IgnoredAny>(&text)
        .map_err(|e| format!("The licence list is damaged: {e}"))?;
    Ok(text)
}

/// A raw JSON body: the webview gets the parsed object, and Rust never re-encodes it.
#[tauri::command]
pub async fn third_party_licences<R: Runtime>(app: AppHandle<R>) -> Result<Response, String> {
    let paths = candidates(&app);
    tauri::async_runtime::spawn_blocking(move || read(&paths, cfg!(debug_assertions)))
        .await
        .map_err(|e| e.to_string())?
        .map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tesseract_notices_{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn v0_36_1_a_build_without_the_notices_file_says_so() {
        let dir = temp_dir();
        let paths = [dir.join(FILE), dir.join("elsewhere").join(FILE)];

        let release = read(&paths, false).unwrap_err();
        assert!(release.contains("not in this build"), "{release}");
        assert!(release.contains("test builds"), "{release}");

        let debug = read(&paths, true).unwrap_err();
        assert!(debug.contains(FILE), "{debug}");
        assert!(debug.contains("bun run notices"), "{debug}");
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn v0_36_1_the_first_existing_notices_file_is_passed_through_unchanged() {
        let dir = temp_dir();
        let body = r#"{"components":[{"name":"libopus"}],"texts":[]}"#;
        std::fs::write(dir.join(FILE), body).unwrap();
        // The resource directory comes first; a missing one falls through to the next.
        let paths = [dir.join("resources").join(FILE), dir.join(FILE)];
        assert_eq!(read(&paths, false).unwrap(), body);
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn v0_36_1_a_damaged_notices_file_is_an_error_not_an_empty_list() {
        let dir = temp_dir();
        std::fs::write(dir.join(FILE), "{\"components\": [").unwrap();
        let err = read(&[dir.join(FILE)], false).unwrap_err();
        assert!(err.starts_with("The licence list is damaged"), "{err}");
        std::fs::remove_dir_all(dir).ok();
    }
}
