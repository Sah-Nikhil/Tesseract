// The strip a recording runs in: elapsed time, a live meter, discard, pause and stop (v0.19.2).
// v0.45.1: it was the Stream's text bar turned into a transport. It now floats over the whole app,
// which is dimmed and locked behind it (`capture-host.tsx`).

import { Ionicons } from '@expo/vector-icons';
import { useAnimatedStyle, useDerivedValue, withTiming } from 'react-native-reanimated';
import { formatDuration } from '@tesseract/shared';

import { Text, View, useCSSVariable } from '@/tw';
import { Animated } from '@/tw/animated';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import { RADIUS } from '@/components/ui/surface';
import { useTokens } from '@/hooks/use-tokens';
import { glow, withAlpha } from '@/lib/color';

/** Bars in the live meter. The recorder keeps the last 64 buckets (~6.4s at
 *  100ms/bucket); this many fits the strip without each bar going sub-pixel. */
const METER_BARS = 26;
const METER_HEIGHT = 22;

/** Pause and Stop fill a slot this big, in dp, so they line up with the time's pill. */
const CONTROL = 44;

/** One bar. Its own component so each can hold a shared value without calling
 *  hooks in a loop.
 *
 *  `useDerivedValue` rather than writing `bar.value = withTiming(...)` inside an
 *  effect: the React Compiler's `react-hooks/immutability` rule is an **error**
 *  here, and mutating a shared value that was passed to a hook as a dependency
 *  trips it. Deriving sidesteps the mutation entirely. */
function MeterBar({ level }: { level: number }) {
  // Floor of 2px so silence reads as a baseline rather than a gap.
  const target = Math.max(2, level * METER_HEIGHT);
  const height = useDerivedValue(
    // 90ms is just longer than the recorder's 100ms bucket, so each bar is still
    // easing into its new value when the next one arrives — that overlap is what
    // turns a stepping bar chart into a moving waveform.
    () => withTiming(target, { duration: 90 }),
    [target],
  );
  const style = useAnimatedStyle(() => ({ height: height.value }));

  return <Animated.View className="flex-1 rounded-full bg-primary" style={style} />;
}

/** Live amplitude meter for the recording strip. Right-aligned (newest at the
 *  right edge) and left-padded with silence so the bars don't shuffle sideways
 *  during the first couple of seconds. */
function LevelMeter({ amplitudes, muted }: { amplitudes: number[]; muted: boolean }) {
  const tail = amplitudes.slice(-METER_BARS);
  const bars = [...Array<number>(Math.max(0, METER_BARS - tail.length)).fill(0), ...tail];
  return (
    <View
      className="flex-1 flex-row items-center"
      // Dimmed rather than recolored while paused: the meter is frozen, not off.
      style={{ height: METER_HEIGHT, gap: 2, opacity: muted ? 0.35 : 1 }}
    >
      {bars.map((a, i) => (
        <MeterBar key={i} level={a} />
      ))}
    </View>
  );
}

export interface RecordingStripProps {
  paused: boolean;
  durationMs: number;
  amplitudes: number[];
  /** The recording is being written to disk: 100-500ms in which a second tap would finish it twice. */
  finalizing: boolean;
  onDiscard: () => void;
  onTogglePause: () => void;
  onFinish: () => void;
}

export function RecordingStrip({
  paused,
  durationMs,
  amplitudes,
  finalizing,
  onDiscard,
  onTogglePause,
  onFinish,
}: RecordingStripProps) {
  const tokens = useTokens();
  const iconColor = useCSSVariable('--muted-foreground');
  const primaryColor = useCSSVariable('--primary');
  const dangerColor = useCSSVariable('--destructive');

  return (
    <View
      className="flex-row items-center gap-2 border border-hairline-top bg-surface-floating px-3 py-2"
      // The whole strip dims while the recording is being written to disk, so the
      // controls visibly stop accepting taps rather than silently ignoring them.
      style={{ opacity: finalizing ? 0.5 : 1, borderRadius: RADIUS.xl }}
    >
      <PressableSurface
        onPress={onDiscard}
        disabled={finalizing}
        scaleTo={0.88}
        hitSlop={hitSlopFor(36)}
        className="h-[36px] w-[36px] items-center justify-center rounded-full bg-surface-raised"
        accessibilityLabel="Discard recording"
      >
        <Ionicons name="close" size={19} color={iconColor} />
      </PressableSurface>

      <View
        className="flex-1 flex-row items-center gap-3 bg-surface-raised px-4"
        style={{
          minHeight: 44,
          borderRadius: RADIUS.pill,
          borderWidth: 1,
          // The strip glows warm while live and goes quiet when paused. It is
          // the only "recording is happening" cue that survives the user
          // looking away from the timer.
          borderColor: paused
            ? tokens['hairline-top']
            : withAlpha(tokens.primary, 0.4),
          boxShadow: paused ? undefined : glow(tokens['glow-primary'], 0.3, 24),
        }}
      >
        <Text
          className="text-[15px] font-semibold text-foreground"
          // Tabular figures so the digits don't jitter the meter sideways once
          // per second. `minWidth` covers the 0:00 → 10:00 jump.
          style={{ minWidth: 44, fontVariant: ['tabular-nums'] }}
        >
          {formatDuration(durationMs) ?? '0:00'}
        </Text>
        <LevelMeter amplitudes={amplitudes} muted={paused} />
      </View>

      <PressableSurface
        onPress={onTogglePause}
        disabled={finalizing}
        scaleTo={0.88}
        hitSlop={hitSlopFor(CONTROL)}
        className="h-[44px] w-[44px] items-center justify-center"
        accessibilityLabel={paused ? 'Resume recording' : 'Pause recording'}
      >
        <Ionicons
          name={paused ? 'play-circle' : 'pause-circle'}
          size={30}
          color={primaryColor}
        />
      </PressableSurface>
      <PressableSurface
        onPress={onFinish}
        disabled={finalizing}
        scaleTo={0.88}
        hitSlop={hitSlopFor(CONTROL)}
        className="h-[44px] w-[44px] items-center justify-center"
        accessibilityLabel="Finish recording"
      >
        <Ionicons name="stop-circle" size={30} color={dangerColor} />
      </PressableSurface>
    </View>
  );
}
