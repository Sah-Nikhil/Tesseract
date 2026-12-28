import { useState } from 'react';
import { KeyboardAvoidingView } from 'react-native';

import { TextInput, View } from '@/tw';
import { Bloom } from '@/components/ui/bloom';
import { EmptyState } from '@/components/ui/primitives';
import { RADIUS } from '@/components/ui/surface';
import { SectionTop } from '@/components/shell/section-bar';
import { useKeyboardBar } from '@/hooks/use-keyboard-open';
import { useTokens } from '@/hooks/use-tokens';
import { textSelectionColors } from '@/lib/text-selection';

// v0.45.1 part 1: Chat's place in the frame. The field is here to try the keyboard and swiping with;
// it sends nothing.
export default function ChatScreen() {
  const tokens = useTokens();
  const { avoid, bottom } = useKeyboardBar();
  const [text, setText] = useState('');
  return (
    <KeyboardAvoidingView
      behavior="padding"
      enabled={avoid}
      style={{ flex: 1, backgroundColor: tokens.background }}
    >
      <Bloom />
      <SectionTop />
      <View className="flex-1 justify-center">
        <EmptyState icon="chatbubbles-outline" message="Chat isn’t built yet" hint="The field below only tests the keyboard." />
      </View>
      <View className="bg-surface-floating px-3 pt-2" style={{ paddingBottom: bottom + 8 }}>
        <View
          className="justify-center border border-hairline-top bg-surface-raised px-4"
          style={{ minHeight: 44, borderRadius: RADIUS.xl }}
        >
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Ask your Vault"
            placeholderTextColor={tokens['muted-foreground']}
            className="p-0 text-[15px] text-foreground"
            {...textSelectionColors(tokens.primary)}
          />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
