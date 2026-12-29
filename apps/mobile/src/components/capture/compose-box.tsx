import { Ionicons } from '@expo/vector-icons';

import { TextInput, View } from '@/tw';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import { RADIUS } from '@/components/ui/surface';
import { useTokens } from '@/hooks/use-tokens';
import { textSelectionColors } from '@/lib/text-selection';

const DISC = 40;

/** The text box behind the pencil. It stays open after a send, so several thoughts go in a row; Back,
 *  or a tap beside it, closes it, and what was typed is still there next time (`capture-host.tsx`). */
export function ComposeBox({
  text,
  onChangeText,
  onSend,
  sending,
  autoFocus = true,
}: {
  text: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  /** The last one is still being stored. Typing goes on; Keep waits. */
  sending: boolean;
  /** Off in the tour, whose script types by itself: no keyboard until someone touches the field. */
  autoFocus?: boolean;
}) {
  const tokens = useTokens();
  const selection = textSelectionColors(tokens.primary);
  const ready = text.trim().length > 0 && !sending;
  return (
    <View
      className="flex-row items-end gap-2 border border-hairline-top bg-surface-floating py-1.5 pl-5 pr-1.5"
      style={{ borderRadius: RADIUS.xl }}
    >
      {/* The input carries no vertical padding of its own beyond this: on Android the caret is drawn
          over the whole line box, and a padded multiline field shears it off (v0.19). */}
      <View className="flex-1 justify-center" style={{ minHeight: DISC, maxHeight: 132 }}>
        <TextInput
          value={text}
          onChangeText={onChangeText}
          autoFocus={autoFocus}
          multiline
          placeholder="A thought"
          accessibilityLabel="A thought"
          placeholderTextColor={tokens['muted-foreground']}
          className="text-foreground"
          style={{
            paddingTop: 8,
            paddingBottom: 8,
            paddingHorizontal: 0,
            fontSize: 16,
            lineHeight: 22,
            includeFontPadding: false,
            textAlignVertical: 'center',
          }}
          cursorColor={selection.cursorColor}
          selectionHandleColor={selection.selectionHandleColor}
          selectionColor={selection.selectionColor}
        />
      </View>
      <PressableSurface
        onPress={onSend}
        disabled={!ready}
        scaleTo={0.88}
        hitSlop={hitSlopFor(DISC)}
        accessibilityLabel="Keep"
        className="items-center justify-center bg-primary"
        style={{ width: DISC, height: DISC, borderRadius: DISC / 2, opacity: ready ? 1 : 0.35 }}
      >
        <Ionicons name="arrow-up" size={21} color={tokens['primary-foreground']} />
      </PressableSurface>
    </View>
  );
}
