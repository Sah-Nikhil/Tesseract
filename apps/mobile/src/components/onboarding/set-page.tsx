import { useRef, useState } from 'react';
import { Switch, View as RNView } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useReducedMotion } from 'react-native-reanimated';

import { View } from '@/tw';
import { Button } from '@/components/ui/button';
import { TesseractMark } from '@/components/ui/tesseract-mark';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { withAlpha } from '@/lib/color';
import { enterApp, startEntering } from '@/lib/entering-store';
import {
  NOTIFICATION_ACCESS_KEY,
  notificationAccess,
  openAppNotificationSettings,
  requestNotificationAccess,
} from '@/lib/notifications';
import type { OnboardingPlace } from '@/lib/onboarding';
import { OnboardingFrame } from './frame';

const MARK = 116;

/** Android asks for this once or twice and then never again, so the switch asks when it is turned on,
 *  and opens the app's settings page once Android has stopped asking. Android gives no way to turn it
 *  off from inside an app, so on stays on. */
function NotificationsRow() {
  const tokens = useTokens();
  const { data: access, refetch } = useQuery({ queryKey: NOTIFICATION_ACCESS_KEY, queryFn: notificationAccess, refetchInterval: 4000 });
  const [asked, setAsked] = useState(false);
  // Already allowed (an older Android, or a reinstall): there is nothing to answer.
  if (access === undefined || (access === 'granted' && !asked)) return null;
  const on = access === 'granted';

  const ask = async () => {
    setAsked(true);
    const answer = await requestNotificationAccess().catch(() => 'ask' as const);
    if (answer === 'blocked') openAppNotificationSettings();
    void refetch();
  };
  return (
    <View className="mb-[14px] flex-row items-center gap-3 bg-secondary px-[18px] py-[14px]" style={{ borderRadius: 22 }}>
      <View className="flex-1">
        <Text variant="body" className="font-medium">
          Notifications
        </Text>
        <Text variant="caption">While a memo records or transcribes</Text>
      </View>
      <Switch
        value={on}
        disabled={on}
        onValueChange={() => void ask()}
        trackColor={{ false: tokens.input, true: withAlpha(tokens.primary, 0.45) }}
        thumbColor={on ? tokens.primary : tokens['muted-foreground']}
        accessibilityLabel="Notifications while a memo records or transcribes"
      />
    </View>
  );
}

/** v0.46: the last page. Its logo is where the way into the app begins. */
export function SetPage({ place, onBack }: { place: OnboardingPlace; onBack?: () => void }) {
  const tokens = useTokens();
  const calm = useReducedMotion();
  const mark = useRef<RNView>(null);

  const open = () => {
    if (calm || !mark.current) {
      enterApp();
      return;
    }
    mark.current.measureInWindow((x, y, width, height) => {
      // Android answers with zeros for a view it can't measure; the app still has to open.
      if (height > 0) startEntering({ x: x + width / 2, y: y + height / 2, height });
      else enterApp();
    });
  };

  return (
    <OnboardingFrame
      place={place}
      onBack={onBack}
      footer={
        <>
          <NotificationsRow />
          <Button label="Open Tesseract" variant="lead" size="lg" block onPress={open} />
        </>
      }
    >
      <View className="flex-1 items-center justify-center">
        {/* React Native's own View, for the ref: the wrappers in `@/tw` don't declare one. */}
        <RNView ref={mark} collapsable={false} style={{ width: MARK, height: MARK }}>
          <TesseractMark size={MARK} color={tokens.primary} />
        </RNView>
        <Text variant="headline" className="mt-8" accessibilityRole="header">
          You’re all set
        </Text>
      </View>
    </OnboardingFrame>
  );
}
