# 0046 — The Vault remembers itself

**Status:** accepted (2026-09-23). Built in v0.30.2. Amends nothing; it narrows what `config.json` is allowed to be the *only* copy of. Sits beside [ADR-0026](0026-os-state-lives-in-the-os-app-behaviour-lives-in-config.md), which it does not touch: launch-at-login still has no config field.

## Context

Until v0.30.2 the answer to "where is my Vault?" existed in exactly one file, `%APPDATA%\com.v3sper.tesseract\config.json`. The same file held the Vault's `vaultId`, the identity every paired phone checks against.

Tauri's NSIS uninstaller offers a **"Delete the application data"** box. Ticked, it runs `RmDir /r "$APPDATA\${BUNDLEID}"` and the same for `$LOCALAPPDATA`. The installer, when it finds an older version, pre-selects **"Uninstall before installing"**, which opens that same uninstaller. So one tick during an ordinary upgrade:

1. deleted `config.json`, so `init_from_config` found nothing and the app opened on FirstRun;
2. and when the user pointed FirstRun back at the same folder, `choose_vault` minted a **new** `vaultId`, which orphaned every paired phone. The data was intact the whole time. Only the pointer to it was lost.

Observed on 2026-09-23: both app-data directories recreated at 18:54, the Vault on `D:\Tesseract Vault` untouched, and `config.json` carrying a fresh `vaultId`.

The in-app updater never took this path. `tauri-plugin-updater` runs the installer with `/UPDATE`, and the template skips both the uninstall and the data deletion in that mode. The user-visible symptom was the same either way ("updating asks me where my Vault is again"), which is why this ADR fixes the data rather than the installer path.

## Decision

**The Vault's location and identity must survive the app-data directory being deleted.** Two breadcrumbs, both refreshed on every `write_config` and on every successful launch:

- **A mirror inside the Vault**: `{vault}\tesseract.config.json`, the same serialisation as `config.json`. The Vault becomes self-describing: its `vaultId` and settings travel with the folder, not with the install.
- **A pointer outside the deleted directory**: `%APPDATA%\com.v3sper.tesseract.vault\location.json`, holding only `vaultPath`. It is a *sibling* of the bundle-id directory, and `RmDir /r` takes a path's children, never its siblings.

On launch with no readable `config.json`: pointer → a folder holding `tesseract.db` → that folder's mirror (or a fresh config for it if there is none) → written back as `config.json`. If any link is missing, it is FirstRun, as before.

**FirstRun pointed at an existing Vault adopts it.** `choose_vault` reads the mirror before it would mint anything, so the same folder keeps its `vaultId`. The one FirstRun answer that may override the mirror is an explicit AI folder. "Default (app data folder)" does not, because it is the first button and the one a returning user clicks without reading, and letting it overwrite a mirror pointing at multi-GB models would cost a re-download to answer a question nobody meant to change.

**Two corrections on read.** `vault_path` is rewritten to wherever the folder is now, since it may have been moved or copied since the mirror was written. An `ai_data_dir` that no longer exists falls back to the AppData default rather than aiming every model slot at nothing.

## Rejected

- **A registry value.** `HKCU\Software\{manufacturer}\{product}` is the key the same uninstaller deletes when the box is ticked, and a registry key is Windows-only where a file under `data_dir()` is not.
- **Removing the "Delete application data" box.** It needs a forked NSIS template, and the box is a reasonable thing to offer. The Vault is not application data, and the fix is to stop storing its only address as if it were.
- **Scanning for Vaults.** A Vault can be on any drive under any name. A guess that opens the wrong one is worse than asking.

## Consequences

- A user who deliberately wants a clean slate now gets their Vault back after ticking the box. To start fresh they also delete `%APPDATA%\com.v3sper.tesseract.vault`. This is the intended trade: losing a Vault's address silently is the worse failure.
- `config.json` stays authoritative while it exists. The mirror is read only when it is missing, or when FirstRun is pointed at the folder. Nothing merges the two.
- The mirror holds no secrets. The v0.21 token moved into `devices` (ADR-0032), which is also why `backup::backup_now` copies config.json unredacted. A future secret added to `VaultConfig` would need to be kept out of the mirror as well as the backup.
- A config written by a build older than v0.30.2 has neither breadcrumb until its first launch on this one. An uninstall that deletes app data *before* that launch still loses the pointer. FirstRun on the same folder still keeps the identity only if a mirror exists, and for such a Vault it does not.
- **Found alongside, fixed in the same release:** `installer-hooks.nsh` deleted the launch-at-login Run key on every uninstall, *including* the silent `/UPDATE` one. So every in-app update switched autostart off. The hook is now guarded by `$UpdateMode <> 1`, the same condition Tauri's template puts on its own Run-key delete.
