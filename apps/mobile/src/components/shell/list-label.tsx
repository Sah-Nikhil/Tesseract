import type { ReactNode } from 'react';

import { View } from '@/tw';
import { Text } from '@/components/ui/text';

/** The quiet line over a group of cards, with room on its right for that list's one control. */
export function ListLabel({ children, right, first = false }: { children: string; right?: ReactNode; first?: boolean }) {
  return (
    <View className="flex-row items-center justify-between" style={{ minHeight: right ? 36 : 18, marginTop: first ? 0 : 9, marginBottom: 9 }}>
      <Text variant="detail" className="flex-1 font-semibold">
        {children}
      </Text>
      {right}
    </View>
  );
}
