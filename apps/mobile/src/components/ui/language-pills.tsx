import { Ionicons } from '@expo/vector-icons';

import { Pressable, View } from '@/tw';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { cn } from '@/lib/cn';
import { LANGUAGE_OPTIONS, toggleLanguage } from '@/ai/setup/statusView';

/** The languages someone speaks: AI setup's picker, and the first run's (v0.46). At least one stays on. */
export function LanguagePills({
  languages,
  onChange,
  disabled = false,
  roomy = false,
}: {
  languages: string[];
  onChange: (languages: string[]) => void;
  disabled?: boolean;
  /** Bigger, borderless pills, for a page with nothing else to fit. */
  roomy?: boolean;
}) {
  const tokens = useTokens();
  return (
    <View className="flex-row flex-wrap gap-2">
      {LANGUAGE_OPTIONS.map((lang) => {
        const on = languages.includes(lang.code);
        return (
          <Pressable
            key={lang.code}
            onPress={() => onChange(toggleLanguage(languages, lang.code))}
            disabled={disabled}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on, disabled }}
            accessibilityLabel={lang.name}
            android_ripple={null}
            // Tall pills in a wrapping row: padded vertically only, so a pill's hit area never covers
            // its neighbour's. ~30dp drawn, or 40dp when roomy.
            hitSlop={roomy ? { top: 4, bottom: 4 } : { top: 9, bottom: 9 }}
            className={cn(
              'flex-row items-center gap-1 rounded-full',
              roomy ? 'h-[40px] px-[14px]' : 'border px-3 py-1.5',
              roomy ? (on ? 'bg-accent-soft' : 'bg-muted') : on ? 'border-hairline-top bg-secondary' : 'border-border',
              disabled && 'opacity-[0.45]',
            )}
          >
            {on ? <Ionicons name="checkmark" size={roomy ? 15 : 13} color={roomy ? tokens['accent-text'] : tokens['secondary-foreground']} /> : null}
            <Text variant="label" className={on ? (roomy ? 'text-accent-text' : 'text-secondary-foreground') : roomy ? undefined : 'text-muted-foreground'}>
              {lang.name}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}
