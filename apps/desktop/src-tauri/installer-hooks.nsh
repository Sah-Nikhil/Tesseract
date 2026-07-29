; v0.19.7 D14 — remove the launch-at-startup registration on uninstall.
;
; `tauri-plugin-autostart` (via `auto-launch`) writes two HKCU values, both keyed by
; the product name:
;
;   SOFTWARE\Microsoft\Windows\CurrentVersion\Run                       -> "Tesseract"
;   SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run -> "Tesseract"
;
; The uninstaller does not know about either. Without this hook, uninstalling with
; autostart on leaves an entry pointing at a deleted binary — an error dialog at
; every login on a machine that no longer has the app.
;
; Both values are deleted; `DeleteRegValue` on a value that was never written is a
; no-op, so this is safe for the (normal) case where autostart was never enabled.
;
; The name below must stay in step with `tauri.conf.json`'s `productName`, which is
; what the plugin falls back to for the entry name.

!macro NSIS_HOOK_POSTUNINSTALL
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Tesseract"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "Tesseract"
!macroend
