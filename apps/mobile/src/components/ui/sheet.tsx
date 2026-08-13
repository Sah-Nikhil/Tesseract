// Bottom sheets (ADR-0036).
//
// Replaces the two `<Modal transparent animationType="fade">` dialogs the app had
// — `RenameModal` and `SyncDetailSheet` — which shared no code, faded rather than
// moved, and could only be dismissed by finding their Cancel/Close button or
// hitting the scrim. On a phone that is the wrong physics: a panel that appears
// from nowhere has no relationship to the thumb, and a fade gives no sense of
// where it came from or how to send it back.
//
// One important behaviour is preserved from the components this replaces: the
// sheet's *content* is mounted only while it is open. That is not a performance
// tweak, it is a React Compiler constraint — the pattern exists because
// synchronous `setState` inside an effect is a lint **error** here, and mounting
// on open is how the previous dialogs avoided seeding state from props.

import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef } from 'react';
import BottomSheet, {
  BottomSheetBackdrop,
  BottomSheetView,
  type BottomSheetBackdropProps,
} from '@gorhom/bottom-sheet';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { useTokens } from '@/hooks/use-tokens';
import { Text } from './text';
import { RADIUS } from './surface';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  children?: ReactNode;
}

export function Sheet({ open, onClose, title, children }: SheetProps) {
  const ref = useRef<BottomSheet>(null);
  const insets = useSafeAreaInsets();
  const tokens = useTokens();

  // Driving the imperative handle from the `open` prop keeps the caller's API
  // identical to the Modal it replaces (`open` + `onClose`), so no screen has to
  // learn a ref-based lifecycle to migrate.
  useEffect(() => {
    if (open) ref.current?.expand();
    else ref.current?.close();
  }, [open]);

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        appearsOnIndex={0}
        disappearsOnIndex={-1}
        pressBehavior="close"
        opacity={1}
        style={[props.style, { backgroundColor: tokens.overlay }]}
      />
    ),
    [tokens.overlay],
  );

  const onChange = useCallback(
    (index: number) => {
      // -1 is gorhom's closed index. A swipe-down dismiss has to report back or
      // the caller's `open` stays true and the sheet can never be reopened.
      if (index === -1 && open) onClose();
    },
    [onClose, open],
  );

  return (
    <BottomSheet
      ref={ref}
      index={-1}
      enablePanDownToClose
      // Content-sized rather than a fixed snap point: these sheets hold a rename
      // field or five status rows, and a half-screen sheet holding one input is
      // the thing that makes a dialog feel like a form.
      enableDynamicSizing
      onChange={onChange}
      backdropComponent={renderBackdrop}
      backgroundStyle={{
        backgroundColor: tokens['surface-floating'],
        borderTopLeftRadius: RADIUS.xl,
        borderTopRightRadius: RADIUS.xl,
      }}
      handleIndicatorStyle={{ backgroundColor: tokens['muted-foreground'], width: 36 }}
      // The lit top edge, same rule as every other raised surface.
      style={{
        borderTopLeftRadius: RADIUS.xl,
        borderTopRightRadius: RADIUS.xl,
        borderTopWidth: 1,
        borderColor: tokens['hairline-top'],
        overflow: 'hidden',
      }}
    >
      <BottomSheetView style={{ paddingBottom: insets.bottom + 16 }}>
        {open ? (
          <View className="px-5 pb-2">
            {title ? (
              <Text variant="heading" className="mb-4">
                {title}
              </Text>
            ) : null}
            {children}
          </View>
        ) : null}
      </BottomSheetView>
    </BottomSheet>
  );
}
