// v0.31.12 — how a `Sheet` that holds a text field meets the keyboard.
//
// The Rename sheet sat behind the keyboard (2026-09-30): the field, Save and Cancel were
// out of sight until Back hid the keyboard. `ui/sheet.tsx` told gorhom
// `android_keyboardInputMode="adjustResize"`, which means "Android resizes the window,
// so don't move the sheet". That was true once. Expo SDK 54+ draws edge-to-edge, where
// the window no longer resizes for the keyboard (the same change that made the Stream
// need its `KeyboardAvoidingView`), so nothing moved the sheet at all.
//
// `adjustPan` is gorhom's name for "lift the sheet yourself": with
// `keyboardBehavior="interactive"` it raises the sheet by the keyboard's height and
// `keyboardBlurBehavior="restore"` puts it back. The manifest still says `adjustResize`;
// this prop describes who moves the sheet, not the manifest.
//
// Pure, no native imports, so jest can pin both decisions.

export type SheetKeyboardInputMode = 'adjustPan' | 'adjustResize';

/** gorhom's `android_keyboardInputMode` for a sheet. A sheet with a text field
 *  (`keyboardAware`) must be lifted by gorhom; one without keeps the old value, which
 *  changes nothing for it because it never raises the keyboard. */
export function sheetKeyboardInputMode(keyboardAware: boolean): SheetKeyboardInputMode {
  return keyboardAware ? 'adjustPan' : 'adjustResize';
}

export type SheetBackAction = 'hideKeyboard' | 'close';

/** What Android's Back does on an open sheet: the keyboard goes first, the sheet on the
 *  next press. Android usually takes the first press itself and the app never hears it;
 *  this covers the keyboards that pass it on, so a half-typed rename is not thrown away
 *  by the press that was meant to hide the keyboard. */
export function sheetBackAction(keyboardVisible: boolean): SheetBackAction {
  return keyboardVisible ? 'hideKeyboard' : 'close';
}
