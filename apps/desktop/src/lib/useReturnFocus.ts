import { useRef, useState } from "react";

/**
 * Puts the focus back where it was when a dialog without a trigger element closes: Radix would
 * leave it on nothing, so Escape in the middle of a Note lost the caret. For `onCloseAutoFocus`.
 */
export function useReturnFocus() {
  const [opener] = useState(() => document.activeElement);
  /** Set when closing leads to another screen, which takes the focus itself. */
  const leaving = useRef(false);
  const onCloseAutoFocus = (e: Event) => {
    e.preventDefault();
    if (!leaving.current && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
  };
  return { leaving, onCloseAutoFocus };
}
