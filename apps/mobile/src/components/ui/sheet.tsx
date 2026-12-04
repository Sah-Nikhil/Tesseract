// Bottom sheets (ADR-0036).
//
// Replaces the two `<Modal transparent animationType="fade">` dialogs the app had
// — `RenameModal` and `SyncDetailSheet` — which shared no code, faded rather than
// moved, and could only be dismissed by finding their Cancel/Close button or
// hitting the scrim. On a phone that is the wrong physics: a panel that appears
// from nowhere has no relationship to the thumb, and a fade gives no sense of
// where it came from or how to send it back.
//
// `BottomSheetModal`, NOT the plain `BottomSheet`. The plain one renders in place
// and positions itself against its own parent, so a sheet opened from a component
// living inside a screen header would be clipped to that header's box. The modal
// variant portals to `BottomSheetModalProvider` at the app root (mounted in
// `app/_layout.tsx`), which is the only way a sheet raised from anywhere in the
// tree covers the screen.
//
// One important behaviour is preserved from the components this replaces: the
// sheet's *content* is mounted only while it is open. That is not a performance
// tweak, it is a React Compiler constraint — synchronous `setState` inside an
// effect is a lint **error** here, and mounting on open is how the previous
// dialogs avoided seeding state from props (see SyncStatusDot's `useNow`).

import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef } from 'react';
import {
  BottomSheetBackdrop,
  BottomSheetModal,
  BottomSheetView,
  type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import { BackHandler, Keyboard } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { useTokens } from '@/hooks/use-tokens';
import { sheetBackAction, sheetKeyboardInputMode } from '@/lib/sheet-keyboard';
import { Text } from './text';
import { RADIUS } from './surface';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  /** v0.31.12: set it on a sheet that holds a text field, so the sheet rises with the
   *  keyboard and the field and its buttons stay in view. The field itself must be
   *  gorhom's `BottomSheetTextInput`. Reasoning: `lib/sheet-keyboard.ts`. */
  keyboardAware?: boolean;
  /** v0.35: false while the sheet shows work that must not be walked away from (a
   *  phone restore in flight). Backdrop taps, the swipe down and Android's Back then do
   *  nothing, rather than closing the sheet and only telling the caller afterwards. */
  dismissible?: boolean;
  children?: ReactNode;
}

export function Sheet({ open, onClose, title, keyboardAware = false, dismissible = true, children }: SheetProps) {
  const ref = useRef<BottomSheetModal>(null);
  const insets = useSafeAreaInsets();
  const tokens = useTokens();

  // Driving the imperative handle from an `open` prop keeps the caller's API
  // identical to the Modal this replaces (`open` + `onClose`), so no screen has
  // to learn a ref-based lifecycle in order to migrate.
  useEffect(() => {
    if (open) ref.current?.present();
    else ref.current?.dismiss();
  }, [open]);

  // v0.31.1: Android's Back closes an open sheet and stops there. gorhom's modal
  // doesn't listen for it (the RN `Modal` this replaced did, via `onRequestClose`), so
  // Back went to the navigator underneath: from the queue row's ⋯ menu it left the
  // queue screen, from the sync sheet it left the app (2026-09-29 phone run).
  //
  // v0.31.12: with the keyboard up, Back hides the keyboard and leaves the sheet open
  // (`sheetBackAction`). Android normally takes that press itself; when a keyboard
  // passes it on, this keeps the press from closing a half-typed rename.
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (sheetBackAction(Keyboard.isVisible()) === 'hideKeyboard') Keyboard.dismiss();
      // Consumed either way, so Back doesn't reach the navigator underneath either.
      else if (dismissible) onClose();
      return true;
    });
    return () => sub.remove();
  }, [open, onClose, dismissible]);

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        pressBehavior={dismissible ? 'close' : 'none'}
        opacity={1}
        style={[props.style, { backgroundColor: tokens.overlay }]}
      />
    ),
    [tokens.overlay, dismissible],
  );

  // -1 is gorhom's closed index. A swipe-down dismiss has to report back, or the
  // caller's `open` stays true and the sheet can never be reopened.
  const onChange = useCallback(
    (index: number) => {
      if (index === -1 && open) onClose();
    },
    [onClose, open],
  );

  return (
    <BottomSheetModal
      ref={ref}
      // Content-sized rather than a fixed snap point: these sheets hold a rename
      // field or five status rows, and a half-screen sheet containing one input
      // is exactly what makes a dialog feel like a form.
      enableDynamicSizing
      enablePanDownToClose={dismissible}
      // A sheet containing a text field (the rename dialog) must lift with the
      // keyboard. v0.31.12: `adjustResize` here told gorhom that Android resizes the
      // window, so it left the sheet where it was; under edge-to-edge the window does
      // not resize, and the whole sheet sat behind the keyboard. A `keyboardAware`
      // sheet passes `adjustPan`, gorhom's "lift it yourself" (`lib/sheet-keyboard.ts`).
      // A field inside a Sheet must also use gorhom's own `BottomSheetTextInput`, or
      // the sheet cannot see the focus.
      keyboardBehavior="interactive"
      keyboardBlurBehavior="restore"
      android_keyboardInputMode={sheetKeyboardInputMode(keyboardAware)}
      onChange={onChange}
      onDismiss={onClose}
      backdropComponent={renderBackdrop}
      backgroundStyle={{
        backgroundColor: tokens['surface-floating'],
        borderTopLeftRadius: RADIUS.xl,
        borderTopRightRadius: RADIUS.xl,
      }}
      handleIndicatorStyle={{ backgroundColor: tokens['muted-foreground'], width: 36 }}
      // The lit top edge, same rule as every other raised surface in the app.
      style={{
        borderTopLeftRadius: RADIUS.xl,
        borderTopRightRadius: RADIUS.xl,
        borderTopWidth: 1,
        borderColor: tokens['hairline-top'],
        overflow: 'hidden',
      }}
    >
      <BottomSheetView style={{ paddingBottom: insets.bottom + 16 }}>
        <View className="px-5 pb-2">
          {title ? (
            <Text variant="heading" className="mb-4">
              {title}
            </Text>
          ) : null}
          {children}
        </View>
      </BottomSheetView>
    </BottomSheetModal>
  );
}
