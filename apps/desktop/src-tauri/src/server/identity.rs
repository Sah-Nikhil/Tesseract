//! v0.32 D6 / D14: the desktop key (ADR-0055).

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use rand::RngCore;

const FORMAT_VERSION: u8 = 1;

pub enum IdentityLoad {
    Ready([u8; 32]),
    /// No key file but live devices exist: wait for the user's re-pair confirmation (D6).
    NeedsRepairConfirmation,
    /// A key file exists, can't be decrypted, and live devices exist. Server must not start.
    Unreadable(String),
}

pub fn identity_path(app_config_dir: &Path, vault_id: &str) -> PathBuf {
    app_config_dir.join(format!("desktop-key-{vault_id}.bin"))
}

fn checked_path(app_config_dir: &Path, vault_id: &str) -> Result<PathBuf, String> {
    uuid::Uuid::parse_str(vault_id).map_err(|e| format!("invalid Vault id: {e}"))?;
    Ok(identity_path(app_config_dir, vault_id))
}

pub fn load_or_mint(
    app_config_dir: &Path,
    vault_id: &str,
    live_devices: usize,
) -> Result<IdentityLoad, String> {
    let path = checked_path(app_config_dir, vault_id)?;
    match fs::read(&path) {
        Ok(bytes) => match decode(&bytes, vault_id) {
            Ok(secret) => Ok(IdentityLoad::Ready(secret)),
            Err(reason) if live_devices > 0 => Ok(IdentityLoad::Unreadable(reason)),
            // No phone can be orphaned. Replace a corrupt key only for an unpaired Vault.
            Err(_) => mint_new(app_config_dir, vault_id).map(IdentityLoad::Ready),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if live_devices > 0 {
                Ok(IdentityLoad::NeedsRepairConfirmation)
            } else {
                mint_new(app_config_dir, vault_id).map(IdentityLoad::Ready)
            }
        }
        Err(e) if live_devices > 0 => Ok(IdentityLoad::Unreadable(e.to_string())),
        // With no live phone to strand, replace an unreadable file if the OS
        // permits it. Permission errors on the replacement still surface.
        Err(_) => mint_new(app_config_dir, vault_id).map(IdentityLoad::Ready),
    }
}

/// Mint and store a fresh key. The caller revokes live devices first.
pub fn mint_new(app_config_dir: &Path, vault_id: &str) -> Result<[u8; 32], String> {
    let path = checked_path(app_config_dir, vault_id)?;
    let mut secret = [0_u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut secret);
    let payload = encode(&secret, vault_id)?;
    atomic_write(&path, &payload)?;
    Ok(secret)
}

fn decode(bytes: &[u8], vault_id: &str) -> Result<[u8; 32], String> {
    if bytes.first() != Some(&FORMAT_VERSION) {
        return Err("unsupported desktop key file version".into());
    }
    let secret = unprotect(&bytes[1..], vault_id)?;
    secret
        .try_into()
        .map_err(|_| "desktop key is not 32 bytes".into())
}

fn encode(secret: &[u8; 32], vault_id: &str) -> Result<Vec<u8>, String> {
    let mut payload = vec![FORMAT_VERSION];
    payload.extend(protect(secret, vault_id)?);
    Ok(payload)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or("desktop key has no parent directory")?;
    fs::create_dir_all(parent).map_err(|e| format!("create desktop key directory: {e}"))?;
    let tmp = parent.join(format!(".desktop-key-{}.tmp", uuid::Uuid::now_v7()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| format!("create temporary desktop key: {e}"))?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("write temporary desktop key: {e}"))?;
    drop(file);
    replace_file(&tmp, path).map_err(|e| format!("replace desktop key: {e}"))
}

#[cfg(windows)]
fn replace_file(tmp: &Path, dest: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let tmp = wide(tmp);
    let dest = wide(dest);
    unsafe {
        MoveFileExW(
            PCWSTR(tmp.as_ptr()),
            PCWSTR(dest.as_ptr()),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    }
    .map_err(|e| e.to_string())
}

#[cfg(not(windows))]
fn replace_file(tmp: &Path, dest: &Path) -> Result<(), String> {
    fs::rename(tmp, dest).map_err(|e| e.to_string())
}

#[cfg(windows)]
fn protect(secret: &[u8; 32], _vault_id: &str) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: secret.len() as u32,
        pbData: secret.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptProtectData(
            &input,
            windows::core::PCWSTR::null(),
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|e| format!("DPAPI protect desktop key: {e}"))?;
        let data = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(data)
    }
}

#[cfg(windows)]
fn unprotect(blob: &[u8], _vault_id: &str) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: blob.len() as u32,
        pbData: blob.as_ptr().cast_mut(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(
            &input,
            None,
            None,
            None,
            None,
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
        .map_err(|e| format!("DPAPI unprotect desktop key: {e}"))?;
        let data = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(Some(HLOCAL(output.pbData.cast())));
        Ok(data)
    }
}

/// The Keychain branch is untested on a Mac. The versioned file is a marker; the
/// generic password holds the secret outside `config.json` and the Vault mirror.
#[cfg(target_os = "macos")]
fn protect(secret: &[u8; 32], vault_id: &str) -> Result<Vec<u8>, String> {
    security_framework::passwords::set_generic_password(
        "com.v3sper.tesseract.desktop-key",
        vault_id,
        secret,
    )
    .map_err(|e| format!("store desktop key in Keychain: {e}"))?;
    Ok(Vec::new())
}

/// The Keychain branch is untested on a Mac.
#[cfg(target_os = "macos")]
fn unprotect(blob: &[u8], vault_id: &str) -> Result<Vec<u8>, String> {
    if !blob.is_empty() {
        return Err("invalid Mac desktop key marker".into());
    }
    security_framework::passwords::get_generic_password(
        "com.v3sper.tesseract.desktop-key",
        vault_id,
    )
    .map_err(|e| format!("read desktop key from Keychain: {e}"))
}

#[cfg(not(any(windows, target_os = "macos")))]
fn protect(_secret: &[u8; 32], _vault_id: &str) -> Result<Vec<u8>, String> {
    Err("desktop identity is supported on Windows and Mac only".into())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn unprotect(_blob: &[u8], _vault_id: &str) -> Result<Vec<u8>, String> {
    Err("desktop identity is supported on Windows and Mac only".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("tesseract-identity-{}", uuid::Uuid::now_v7()));
            fs::create_dir(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).unwrap();
        }
    }

    #[cfg(windows)]
    #[test]
    fn v0_32_identity_round_trip_and_version() {
        let dir = TestDir::new();
        let id = uuid::Uuid::now_v7().to_string();
        let IdentityLoad::Ready(first) = load_or_mint(dir.path(), &id, 0).unwrap() else {
            panic!("not ready")
        };
        let bytes = fs::read(identity_path(dir.path(), &id)).unwrap();
        assert_eq!(bytes[0], 1);
        assert!(!bytes.windows(32).any(|part| part == first));
        let IdentityLoad::Ready(second) = load_or_mint(dir.path(), &id, 1).unwrap() else {
            panic!("not ready")
        };
        assert_eq!(first, second);
    }

    #[test]
    fn v0_32_identity_corrupt_with_devices_never_mints() {
        let dir = TestDir::new();
        let id = uuid::Uuid::now_v7().to_string();
        let path = identity_path(dir.path(), &id);
        fs::write(&path, [FORMAT_VERSION, 1, 2, 3]).unwrap();
        assert!(matches!(
            load_or_mint(dir.path(), &id, 2).unwrap(),
            IdentityLoad::Unreadable(_)
        ));
        assert_eq!(fs::read(path).unwrap(), [FORMAT_VERSION, 1, 2, 3]);
    }

    #[cfg(windows)]
    #[test]
    fn v0_32_identity_corrupt_without_devices_replaces_key() {
        let dir = TestDir::new();
        let id = uuid::Uuid::now_v7().to_string();
        let path = identity_path(dir.path(), &id);
        fs::write(&path, [FORMAT_VERSION, 1, 2, 3]).unwrap();
        let IdentityLoad::Ready(first) = load_or_mint(dir.path(), &id, 0).unwrap() else {
            panic!("not ready")
        };
        let IdentityLoad::Ready(second) = load_or_mint(dir.path(), &id, 0).unwrap() else {
            panic!("not ready")
        };
        assert_eq!(first, second);
        assert_ne!(fs::read(&path).unwrap(), [FORMAT_VERSION, 1, 2, 3]);
        assert_ne!(first, [0; 32]);
    }

    #[test]
    fn v0_32_identity_unsupported_version_with_devices_is_unreadable() {
        let dir = TestDir::new();
        let id = uuid::Uuid::now_v7().to_string();
        fs::write(identity_path(dir.path(), &id), [0_u8, 1, 2, 3]).unwrap();
        let IdentityLoad::Unreadable(reason) = load_or_mint(dir.path(), &id, 1).unwrap() else {
            panic!("an old format must wait for repair")
        };
        assert!(reason.contains("version"));
    }

    #[test]
    fn v0_32_identity_missing_with_devices_waits() {
        let dir = TestDir::new();
        let id = uuid::Uuid::now_v7().to_string();
        assert!(matches!(
            load_or_mint(dir.path(), &id, 2).unwrap(),
            IdentityLoad::NeedsRepairConfirmation
        ));
        assert!(!identity_path(dir.path(), &id).exists());
    }

    #[test]
    fn v0_32_identity_never_enters_vault_config_or_mirror() {
        let source = include_str!("../vault.rs");
        let fields = source
            .split("pub struct VaultConfig {")
            .nth(1)
            .unwrap()
            .split("\n}")
            .next()
            .unwrap();
        assert!(!fields.contains("desktop_key"));
        assert!(!fields.contains("desktopKey"));
        assert!(!fields.contains("identity_path"));
        let dir = TestDir::new();
        let id = uuid::Uuid::now_v7().to_string();
        let cfg: crate::vault::VaultConfig =
            serde_json::from_value(serde_json::json!({"vaultPath":dir.path(),"vaultId":id}))
                .unwrap();
        let json = serde_json::to_string(&cfg).unwrap();
        assert!(!json.contains("desktop-key-"));
        let mirror = dir.path().join("tesseract.config.json");
        crate::vault::write_config_to(&mirror, &cfg).unwrap();
        let mirror_json = fs::read_to_string(mirror).unwrap();
        assert!(!mirror_json.contains("desktop-key-"));
        #[cfg(windows)]
        {
            use base64::Engine;

            let secret = mint_new(dir.path(), &id).unwrap();
            let hex = secret
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>();
            let b64 = base64::engine::general_purpose::STANDARD.encode(secret);
            for serialized in [&json, &mirror_json] {
                assert!(!serialized.contains(&hex));
                assert!(!serialized.contains(&b64));
                assert!(!serialized.contains(
                    &identity_path(dir.path(), &id)
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .to_string()
                ));
            }
        }
    }
}
