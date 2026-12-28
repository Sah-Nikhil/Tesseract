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
