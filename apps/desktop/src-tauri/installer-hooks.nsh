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
; The keys and the name are defines so `scripts/nsis-hook-harness/` can compile these
; exact macros against a scratch key. Nothing else overrides them. The name must stay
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

; v0.40: stop the Hindi speech engine before its files are replaced or deleted.
;
; `resources\bin\speech-server-*.exe` are the first programs the installer carries that keep
; running on their own. Tauri's template ends a running `desktop.exe` by force, and Windows does
; not end a program's children with it, so an engine that was loaded lives on and keeps its file
; locked: the installer would stop at "Error opening file for writing", and a silent one would leave
; the old engine in place. (The in-app updater stops the engine itself, `prepare_update_install`.)
;
; Only a process running exactly the file in this install folder is ended, by comparing its full
; path. Another Tesseract build, or another program of the same name, is left alone.
!macro TESSERACT_STOP_PROGRAM PATH
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  ; TH32CS_SNAPPROCESS. PROCESSENTRY32W is 556 bytes in a 32-bit program, which the installer is;
  ; the process id is its third DWORD.
  System::Call 'kernel32::CreateToolhelp32Snapshot(i 2, i 0) p .r0'
  ${If} $0 <> -1
    System::Alloc 556
    Pop $1
    System::Call '*$1(i 556)'
    System::Call 'kernel32::Process32FirstW(p r0, p r1) i .r2'
    ${DoWhile} $2 <> 0
      System::Call '*$1(i, i, i .r3)'
      ; PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | SYNCHRONIZE. Fails, and moves on,
      ; for processes that are not this user's.
      System::Call 'kernel32::OpenProcess(i 0x101001, i 0, i r3) p .r4'
      ${If} $4 <> 0
        System::Call 'kernel32::QueryFullProcessImageNameW(p r4, i 0, w .r5, *i ${NSIS_MAX_STRLEN}) i .r3'
        ${If} $3 <> 0
        ${AndIf} $5 == "${PATH}"
          System::Call 'kernel32::TerminateProcess(p r4, i 1)'
          ; The file is free once the process is gone, not once it was told to go.
          System::Call 'kernel32::WaitForSingleObject(p r4, i 5000)'
        ${EndIf}
        System::Call 'kernel32::CloseHandle(p r4)'
      ${EndIf}
      System::Call 'kernel32::Process32NextW(p r0, p r1) i .r2'
    ${Loop}
    System::Free $1
    System::Call 'kernel32::CloseHandle(p r0)'
  ${EndIf}
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro TESSERACT_STOP_SPEECH_ENGINE
  ; The template asks to close Tesseract right after this hook. Asked here instead (the second time
  ; it finds nothing running), or the open app could start the engine again behind the question.
  !ifmacrodef CheckIfAppIsRunning
    !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  !endif
  !insertmacro TESSERACT_STOP_PROGRAM "$INSTDIR\resources\bin\speech-server-avx2.exe"
  !insertmacro TESSERACT_STOP_PROGRAM "$INSTDIR\resources\bin\speech-server-x64.exe"
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro TESSERACT_STOP_SPEECH_ENGINE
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
  !insertmacro TESSERACT_STOP_SPEECH_ENGINE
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
  ${EndIf}
!macroend
