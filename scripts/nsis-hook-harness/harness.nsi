; v0.30.2 — compiles `apps/desktop/src-tauri/installer-hooks.nsh` into a tiny silent
; program and runs its two uninstall macros in the order Tauri's uninstaller does (PRE,
; then POST), against a scratch registry key instead of the real Run key. With
; `/POSTINSTALL` it runs the install macro instead, if the hooks define one: since v0.32
; D13's 2026-10-19 amendment they don't, and an install must elevate nothing.
;
; The firewall commands are never run: `TESSERACT_FIREWALL_EXEC` below appends the
; program and parameters the hooks would elevate to `${FIREWALL_LOG}`, one line each.
;
; Driven by `scripts/test-installer-hooks.ps1`; not meant to be run by hand. The
; defines and the macro below are the only overrides: everything else is the shipped
; macro text.

Unicode true
SilentInstall silent
RequestExecutionLevel user
OutFile "${OUTFILE}"

!include LogicLib.nsh
!include FileFunc.nsh

!define BUNDLEID "com.v3sper.tesseract-hookharness"
!define TESSERACT_RUN_KEY "Software\TesseractHookHarness\Run"
!define TESSERACT_APPROVED_KEY "Software\TesseractHookHarness\Approved"
!define TESSERACT_AUTOSTART_NAME "HarnessApp"
!define TESSERACT_FIREWALL_RULE "Tesseract hook harness"

; Records instead of `ExecShell "runas"`: no UAC prompt, no netsh, no firewall change.
!macro TESSERACT_FIREWALL_EXEC
  Push $9
  FileOpen $9 "${FIREWALL_LOG}" a
  FileSeek $9 0 END
  FileWrite $9 "runas $0 $1$\r$\n"
  FileClose $9
  Pop $9
!macroend

; Declared by Tauri's template in the real uninstaller.
Var UpdateMode

!include "${HOOKS}"

Section
  ; A path with spaces, parentheses and `&`, all of which `cmd` must see inside quotes.
  StrCpy $INSTDIR "C:\Program Files (x86)\Harness & Co"

  ; Same parsing as the template's un.onInit.
  StrCpy $UpdateMode 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  ClearErrors
  ${GetOptions} $R0 "/POSTINSTALL" $R1
  ${IfNot} ${Errors}
    !ifmacrodef NSIS_HOOK_POSTINSTALL
      !insertmacro NSIS_HOOK_POSTINSTALL
    !endif
  ${Else}
    !insertmacro NSIS_HOOK_PREUNINSTALL
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  ${EndIf}
SectionEnd
