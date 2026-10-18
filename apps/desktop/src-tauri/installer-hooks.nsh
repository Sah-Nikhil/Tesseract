; Launch-at-login across an uninstall: removed on the way out (v0.19.7 D14), handed
; across a reinstall (v0.30.2, ADR-0026 amendment).
;
; `tauri-plugin-autostart` (via `auto-launch` 0.5) writes two HKCU values, both keyed by
; the product name:
;
;   SOFTWARE\Microsoft\Windows\CurrentVersion\Run                          -> "Tesseract"
;   SOFTWARE\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run -> "Tesseract"
;
; The second is Task Manager's: "disabled" there is a value whose last eight bytes are
; not all zero, and `auto-launch`'s `is_enabled()` ANDs it against the first.
;
; The keys, the names and the firewall runner are overridable so
; `scripts/nsis-hook-harness/` can compile these exact macros against a scratch key and
; record the firewall commands instead of running them. Nothing else overrides them. The name must stay
; in step with `tauri.conf.json`'s `productName`, which is what the plugin falls back to.

!ifndef TESSERACT_RUN_KEY
  !define TESSERACT_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!endif
!ifndef TESSERACT_APPROVED_KEY
  !define TESSERACT_APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"
!endif
!ifndef TESSERACT_AUTOSTART_NAME
  !define TESSERACT_AUTOSTART_NAME "Tesseract"
!endif
!ifndef TESSERACT_FIREWALL_RULE
  !define TESSERACT_FIREWALL_RULE "Tesseract direct phone connections"
!endif

; Runs `$0` elevated, hidden, with the parameters in `$1`. A macro so the harness can
; record the command line instead of running it: the harness must never raise a UAC
; prompt or touch the real firewall.
!ifmacrondef TESSERACT_FIREWALL_EXEC
  !macro TESSERACT_FIREWALL_EXEC
    ExecShell "runas" "$0" "$1" SW_HIDE
  !macroend
!endif

; v0.32 D13: request an inbound UDP rule scoped to the installed binary and
; private networks. `runas` covers Tauri's per-user NSIS mode as well as an
; already elevated installer.
;
; One elevated `cmd` (one UAC prompt) deletes this program's rule and then adds it,
; so an update or a reinstall replaces the rule instead of adding a duplicate. It is
; the Settings button's command exactly (`server::firewall::allow_command`; a test
; compares the two): the delete is the uninstaller's, scoped to name, direction,
; program and protocol; `&` runs the add whether or not the delete found anything;
; `/s /c` strips only the outer quotes, and inside quotes `&`, parentheses and spaces
; in `$INSTDIR` are plain text. `/d` skips any AutoRun command and `/v:off` keeps `!`
; literal.
;
; Known gap: `%` can't be made literal inside `cmd`'s quotes. Settings refuses such a
; path; the installer has no way to refuse, so an install folder containing `%` may
; get a wrong or missing rule, and Settings then shows Allow with the "by hand" error.
;
; Skipped on an in-app update (`$UpdateMode` 1, set by the template's .onInit before
; this hook runs; user, 2026-10-19): an update would otherwise ask for admin rights
; every time. A rule removed since the install shows as Allow in Settings instead.
!macro NSIS_HOOK_POSTINSTALL
  ${If} $UpdateMode <> 1
    Push $0
    Push $1
    StrCpy $0 "$SYSDIR\cmd.exe"
    StrCpy $1 '/d /v:off /s /c $\"$\"$SYSDIR\netsh.exe$\" advfirewall firewall delete rule name=$\"${TESSERACT_FIREWALL_RULE}$\" dir=in program=$\"$INSTDIR\desktop.exe$\" protocol=UDP & $\"$SYSDIR\netsh.exe$\" advfirewall firewall add rule name=$\"${TESSERACT_FIREWALL_RULE}$\" dir=in action=allow program=$\"$INSTDIR\desktop.exe$\" enable=yes protocol=UDP profile=private$\"'
    !insertmacro TESSERACT_FIREWALL_EXEC
    Pop $1
    Pop $0
  ${EndIf}
!macroend

; v0.30.2 (ADR-0026 amendment): hand the registration across a reinstall.
;
; Tauri's template deletes the Run value on every uninstall that is not an update
; (`${If} $UpdateMode <> 1`), ticked box or not. The installer's pre-selected
; "Uninstall before installing" runs exactly that uninstall, so every manual upgrade
; left "Start Tesseract when I log in" off, and nothing could put it back: the app
; refuses to remember OS state (ADR-0026), and `self_heal_autostart` only refreshes
; an entry that still exists.
;
; This is the one moment Tesseract's own code destroys that OS state, so it is the
; one moment it records it: if the entry was effectively on — Run value present and
; not disabled in Task Manager — write a one-shot marker beside the Vault pointer, in
; `%APPDATA%\${BUNDLEID}.vault\`, which "Delete the application data" does not reach.
; The next launch re-registers if the marker is fresh and the OS now says off, and
; deletes it either way (`tray::restore_autostart_after_reinstall`).
;
; A real uninstall leaves the marker behind with the pointer; it expires after 7 days.
; An update never runs the uninstaller (the template skips it under `/UPDATE`), so the
; guard below is the template's own condition, kept for the WiX-migration path that
; does run it.
!macro NSIS_HOOK_PREUNINSTALL
  ${If} $UpdateMode <> 1
    Push $0
    Push $1
    Push $2
    Push $3
    Push $4
    Push $5
    Push $6
    ReadRegStr $0 HKCU "${TESSERACT_RUN_KEY}" "${TESSERACT_AUTOSTART_NAME}"
    ${If} $0 != ""
      ; Approved unless Task Manager says otherwise — `auto-launch`'s rule exactly:
      ; an absent or short StartupApproved value counts as enabled.
      StrCpy $1 1
      System::Alloc 64
      Pop $2
      StrCpy $3 64
      ; RegGetValueW(HKCU, subkey, value, RRF_RT_REG_BINARY, NULL, buf, &len)
      System::Call 'advapi32::RegGetValueW(p 0x80000001, w "${TESSERACT_APPROVED_KEY}", w "${TESSERACT_AUTOSTART_NAME}", i 0x8, p 0, p r2, *i r3 r3) i .r4'
      ${If} $4 = 0
      ${AndIf} $3 >= 8
        IntOp $5 $3 - 8
        IntOp $5 $2 + $5
        System::Call '*$5(i .r6, i .r4)'
        ${If} $6 <> 0
        ${OrIf} $4 <> 0
          StrCpy $1 0
        ${EndIf}
      ${EndIf}
      System::Free $2
      ${If} $1 = 1
        ; %APPDATA% read from the environment, not `$APPDATA`, so the shell-var
        ; context the template is in (per-user or per-machine) cannot move it.
        ReadEnvStr $5 APPDATA
        CreateDirectory "$5\${BUNDLEID}.vault"
        FileOpen $6 "$5\${BUNDLEID}.vault\autostart-on-reinstall" w
        FileWrite $6 "$0"
        FileClose $6
      ${EndIf}
    ${EndIf}
    Pop $6
    Pop $5
    Pop $4
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${EndIf}
!macroend

; v0.19.7 D14: remove the registration. Without this, uninstalling with autostart on
; leaves an entry pointing at a deleted binary — an error dialog at every login on a
; machine that no longer has the app. `DeleteRegValue` on a value that was never
; written is a no-op. Tauri's template deletes the Run value too; the StartupApproved
; companion is ours alone.
;
; Guarded by the template's own condition. **Correction, 2026-09-23:** 8228c57 said
; this guard stopped every in-app update from switching autostart off. It did not —
; the template skips the uninstaller entirely under `/UPDATE`, so this hook never ran
; on an update. The guard is kept for consistency with the template; the real loss
; was the manual "Uninstall before installing" path, handled above.
!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "${TESSERACT_RUN_KEY}" "${TESSERACT_AUTOSTART_NAME}"
    DeleteRegValue HKCU "${TESSERACT_APPROVED_KEY}" "${TESSERACT_AUTOSTART_NAME}"
    ; v0.32 D13: remove this program's rule, the same scoped delete the install runs.
    Push $0
    Push $1
    StrCpy $0 "$SYSDIR\netsh.exe"
    StrCpy $1 'advfirewall firewall delete rule name=$\"${TESSERACT_FIREWALL_RULE}$\" dir=in program=$\"$INSTDIR\desktop.exe$\" protocol=UDP'
    !insertmacro TESSERACT_FIREWALL_EXEC
    Pop $1
    Pop $0
  ${EndIf}
!macroend
