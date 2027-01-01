// v0.45.1 (ADR-0066): a card in the Vault that goes to the Trash with a swipe to the right. Only to the
// right: the Vault is the leftmost section, so that swipe has no other meaning there, and one to the left
// is still the pager's (`lib/sections.ts`).

import { Ionicons } from '@expo/vector-icons';
import type { TesseractObject } from '@tesseract/shared';
import { useEffect } from 'react';
import { useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';

import { View } from '@/tw';
import { Animated } from '@/tw/animated';
import { ObjectRow, type ObjectRowProps } from '@/components/ui/object-row';
import { RADIUS } from '@/components/ui/surface';
import { useTokens } from '@/hooks/use-tokens';
import { useTrash } from '@/hooks/use-trash';
import { swipeDeletes } from '@/lib/swipe-delete';
import { onCardBack } from '@/lib/undo-trash';

const BACK = { damping: 26, stiffness: 260, mass: 0.8 } as const;

export function TrashRow(props: ObjectRowProps & { object: TesseractObject }) {
  const { object, onLongPress } = props;
  const tokens = useTokens();
  const { width } = useWindowDimensions();
  const reduceMotion = useReducedMotion();
  const { trash } = useTrash();
  const x = useSharedValue(0);
  /** The card was held and Rename opened: the same finger may not delete it as well. */
  const held = useSharedValue(false);

  useEffect(() => onCardBack(object.id, () => x.set(withSpring(0, BACK))), [object.id, x]);

  const remove = () => {
    void trash(object).then((gone) => {
      if (!gone) x.set(withSpring(0, BACK));
    });
  };
  const swipe = Gesture.Pan()
    // Sooner than the pager's own 16 dp. A drag to the left or along the list is given up at once.
    .activeOffsetX(12)
    .failOffsetX(-6)
    .failOffsetY([-10, 10])
    .onBegin(() => {
      held.set(false);
    })
    .onUpdate((e) => {
      if (held.get()) return;
      x.set(Math.max(0, e.translationX));
    })
    .onEnd((e, letGo) => {
      // Not let go but taken away (a call, a notification shade): nothing was decided.
      if (!letGo || held.get() || !swipeDeletes(e.translationX, e.velocityX, width)) {
        x.set(withSpring(0, BACK));
        return;
      }
      x.set(reduceMotion ? width : withTiming(width, { duration: 170 }));
      runOnJS(remove)();
    });

  const card = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  // Nothing red until the card moves, or it would show round the card's corners.
  const under = useAnimatedStyle(() => ({ opacity: x.value > 0 ? 1 : 0 }));
  const bin = useAnimatedStyle(() => {
    const ready = swipeDeletes(x.value, 0, width);
    return { transform: [{ scale: withTiming(ready ? 1.25 : 1, { duration: 120 }) }] };
  });

  return (
    <View>
      <Animated.View
        pointerEvents="none"
        className="absolute justify-center bg-destructive pl-[20px]"
        // `ObjectRow` keeps 9 dp free under itself. A hair inside the card, or red shows along its edge.
        style={[{ top: 1, left: 1, right: 1, bottom: 10, borderRadius: RADIUS.card, borderCurve: 'continuous' }, under]}
      >
        <Animated.View className="self-start" style={bin}>
          <Ionicons name="trash-outline" size={21} color={tokens['destructive-foreground']} />
        </Animated.View>
      </Animated.View>
      <GestureDetector gesture={swipe}>
        <Animated.View style={card}>
          {/* A screen reader can't swipe a card: it offers this among the card's actions. */}
          <ObjectRow
            {...props}
            onLongPress={
              onLongPress &&
              (() => {
                held.set(true);
                onLongPress();
              })
            }
            onDelete={remove}
          />
        </Animated.View>
      </GestureDetector>
    </View>
  );
}
