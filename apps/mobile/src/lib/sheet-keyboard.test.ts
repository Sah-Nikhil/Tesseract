import { sheetBackAction, sheetKeyboardInputMode } from './sheet-keyboard';

describe('v0_31_12 a sheet with a text field rises with the keyboard', () => {
  test('v0_31_12 gorhom lifts a keyboard-aware sheet itself, because the window no longer resizes', () => {
    // 'adjustResize' here is what hid the Rename sheet behind the keyboard: it tells
    // gorhom the window shrinks, and under edge-to-edge it does not.
    expect(sheetKeyboardInputMode(true)).toBe('adjustPan');
  });

  test('v0_31_12 a sheet without a field is left as it was', () => {
    expect(sheetKeyboardInputMode(false)).toBe('adjustResize');
  });

  test('v0_31_12 Back hides the keyboard first and closes the sheet on the next press', () => {
    expect(sheetBackAction(true)).toBe('hideKeyboard');
    expect(sheetBackAction(false)).toBe('close');
  });
});
