; v0.30.2 — compiles `apps/desktop/src-tauri/installer-hooks.nsh` into a tiny silent
; program and runs its two macros in the order Tauri's uninstaller does (PRE, then
; POST), against a scratch registry key instead of the real Run key.
;
; Driven by `scripts/test-installer-hooks.ps1`; not meant to be run by hand. The
; defines below are the only overrides: everything else is the shipped macro text.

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

; Declared by Tauri's template in the real uninstaller.
Var UpdateMode

!include "${HOOKS}"

Section
  ; Same parsing as the template's un.onInit.
  StrCpy $UpdateMode 0
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/UPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $UpdateMode 1
  ${EndIf}

  !insertmacro NSIS_HOOK_PREUNINSTALL
  !insertmacro NSIS_HOOK_POSTUNINSTALL
SectionEnd
