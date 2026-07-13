import { SymbolView } from 'expo-symbols';
import { PropsWithChildren, useState } from 'react';
import { FadeIn } from 'react-native-reanimated';

import { Pressable, Text, View, useCSSVariable } from '@/tw';
import { Animated } from '@/tw/animated';

export function Collapsible({ children, title }: PropsWithChildren & { title: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const iconColor = useCSSVariable('--foreground');

  return (
    <View>
      <Pressable
        className="flex-row items-center gap-2 active:opacity-70"
        onPress={() => setIsOpen((value) => !value)}
      >
        <View className="h-6 w-6 items-center justify-center rounded-xl bg-muted">
          <SymbolView
            name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }}
            size={14}
            weight="bold"
            tintColor={iconColor}
            style={{ transform: [{ rotate: isOpen ? '-90deg' : '90deg' }] }}
          />
        </View>

        <Text className="text-sm font-medium text-foreground">{title}</Text>
      </Pressable>
      {isOpen && (
        <Animated.View
          entering={FadeIn.duration(200)}
          className="ml-6 mt-4 rounded-2xl bg-muted p-6"
        >
          {children}
        </Animated.View>
      )}
    </View>
  );
}
