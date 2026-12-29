import { useEffect, useState } from 'react';
import { Keyboard } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/** Whether the keyboard is up. */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => setOpen(true));
    const hide = Keyboard.addListener('keyboardDidHide', () => setOpen(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);
  return open;
}

/**
 * v0.45.1: what a bar at the bottom of a full-height screen needs around the keyboard, now that
 * no tab bar sits under it.
 *
 * **`keyboardVerticalOffset` stays 0.** `KeyboardAvoidingView` (RN 0.85) pads by
 *     frame.y + frame.height - (keyboard.screenY - offset)
 * where `frame` is its own onLayout box. On a box as tall as the window that is exactly the keyboard's
 * height. Anything that takes height above or below the box breaks it, which is why the section bar
 * floats. `behavior="padding"` on both platforms: under edge-to-edge the window never resizes.
 *
 * `avoid` goes to the `KeyboardAvoidingView`'s `enabled`. On Android RN reports the *height of the
 * visible window* as the keyboard's top when it hides (`ReactRootView`), and the view pads itself
 * by the difference: about the status and navigation bars, left as a gap under the bar. The old
 * 58dp tab bar hid that. Turned off while the keyboard is down, the view pads nothing.
 *
 * `bottom` is the space the tab bar used to keep free for Android's own navigation. With the
 * keyboard up there is nothing to keep free.
 */
export function useKeyboardBar(): { avoid: boolean; bottom: number } {
  const open = useKeyboardOpen();
  const insets = useSafeAreaInsets();
  return { avoid: open, bottom: open ? 0 : insets.bottom };
}
