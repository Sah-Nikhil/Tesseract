// v0.45.1: "Moved to Trash" with Undo, over whatever screen is open. Android's own toast can't hold a button.
// It sits between the two round buttons: above them a cut-off recording's card would cover it.

import { useSyncExternalStore } from 'react';
import { FadeInDown, FadeOutDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { useTrash } from '@/hooks/use-trash';
import { subscribeUndo, undoable } from '@/lib/undo-trash';

export function UndoBar() {
  const item = useSyncExternalStore(subscribeUndo, undoable, undoable);
  const insets = useSafeAreaInsets();
  const tokens = useTokens();
  const { undo } = useTrash();
  if (!item) return null;
  return (
    <View pointerEvents="box-none" className="absolute items-center" style={{ left: 16, right: 16, bottom: insets.bottom + 21 }}>
      <Animated.View
        key={item.id}
        entering={FadeInDown.duration(200)}
        exiting={FadeOutDown.duration(160)}
        accessibilityLiveRegion="polite"
        className="max-w-full flex-row items-center bg-surface-floating pl-[18px]"
        style={{ height: 48, borderRadius: 24, boxShadow: tokens['shadow-md'] }}
      >
        <Text variant="label" className="flex-shrink" numberOfLines={1} accessibilityLabel={`${item.title}, moved to Trash`}>
          Moved to Trash
        </Text>
        <PressableSurface
          onPress={() => void undo(item.id)}
          accessibilityLabel="Undo"
          scaleTo={0.92}
          className="h-[48px] items-center justify-center px-[18px]"
        >
          <Text variant="label" className="font-bold text-accent-text">
            Undo
          </Text>
        </PressableSurface>
      </Animated.View>
    </View>
  );
}
