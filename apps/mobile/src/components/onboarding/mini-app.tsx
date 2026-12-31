import { useEffect, useRef, useState } from 'react';
import { ScrollView as RNScrollView, StyleSheet, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import {
  FadeIn,
  FadeInDown,
  FadeOut,
  LinearTransition,
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { formatDuration, type TesseractObject } from '@tesseract/shared';

import { Pressable, TextInput, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { CaptureArc, FAB } from '@/components/capture/capture-arc';
import { ComposeBox } from '@/components/capture/compose-box';
import { RecordingStrip } from '@/components/capture/recording-strip';
import { DayStrip } from '@/components/home/day-strip';
import { ListLabel } from '@/components/shell/list-label';
import { SyncBadge } from '@/components/shell/profile-face';
import { BAR_EDGE, BarCircle, SectionPill } from '@/components/shell/section-bar';
import { CollectionTile } from '@/components/ui/collection-tile';
import { ObjectRow } from '@/components/ui/object-row';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { Text } from '@/components/ui/text';
import { useTokens } from '@/hooks/use-tokens';
import { useToday } from '@/hooks/use-today';
import { arcPoint, type ArcKey } from '@/lib/capture-arc';
import { withAlpha } from '@/lib/color';
import { SECTIONS } from '@/lib/sections';
import { textSelectionColors } from '@/lib/text-selection';
import { FILE, findSamples, FOLDERS, LOUDNESS, memoDone, memoRecorded, PACKING, PHOTO, thought } from '@/lib/tour-sample';
import { TouchRing } from './touch';

export const VAULT = 0;
export const HOME = 1;
const CHAT = 2;
const ROUTES = SECTIONS.map((s) => ({ key: s.route, name: s.route }));

/** The width the app is laid out at. The stage is narrower than a screen, so all of it is drawn smaller
 *  rather than squeezed: it stays the app, seen from a little further away. */
const DESIGN_W = 360;
const EDGE = 16;
const TOP = 74;
const TICK_MS = 100;

/** A place the script can touch, measured from the corner it is nearest to. */
export type Spot = 'plus' | 'pencil' | 'keep' | 'stop' | 'search' | 'swipe' | 'memo';
const PENCIL = arcPoint(150, 1, 1);
const PLUS = EDGE + FAB / 2;
const SPOTS: Record<Spot, { left?: number; right?: number; top?: number; bottom?: number }> = {
  plus: { right: PLUS, bottom: PLUS },
  pencil: { right: PLUS - PENCIL.x, bottom: PLUS - PENCIL.y },
  keep: { right: 12 + 6 + 20, bottom: 10 + 6 + 20 },
  stop: { right: 12 + 12 + 22, bottom: 12 + 8 + 22 },
  search: { left: EDGE + 22, top: 12 + 22 },
  swipe: { left: 90, top: 330 },
  memo: { left: 180, top: 174 },
};

type Panel = 'arc' | 'compose' | 'recording' | 'search' | 'memo' | null;
export interface MiniState {
  section: number;
  panel: Panel;
  text: string;
  query: string;
  rows: TesseractObject[];
  /** The memo that is open. None named is the newest with words, which is what the script opens. */
  memo: string | null;
  touch: Spot | null;
  /** The recording's length so far, in tenths of a second, and whether it is paused. */
  ticks: number;
  paused: boolean;
  /** Someone's own hand opened the field, so the keyboard may come up. */
  typing: boolean;
}
export const MINI_START: MiniState = { section: HOME, panel: null, text: '', query: '', rows: [PACKING], memo: null, touch: null, typing: false, ticks: 0, paused: false };

/** The small app's state, and everything a finger or a script can do to it. Nothing leaves it. */
export function useMiniApp(first: MiniState) {
  const [state, setState] = useState(first);
  const next = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>[]>([]);
  const patch = (change: Partial<MiniState>) => setState((s) => ({ ...s, ...change }));
  const add = (o: TesseractObject) => setState((s) => ({ ...s, section: HOME, panel: null, touch: null, rows: [o, ...s.rows.filter((r) => r.id !== o.id)].slice(0, 5) }));
  const newId = () => `own-${(next.current += 1)}`;

  const recording = state.panel === 'recording' && !state.paused;
  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => setState((s) => ({ ...s, ticks: s.ticks + 1 })), TICK_MS);
    return () => clearInterval(timer);
  }, [recording]);
  useEffect(() => () => later.current.forEach(clearTimeout), []);

  return {
    state,
    patch,
    reset: () => {
      later.current.forEach(clearTimeout);
      later.current = [];
      setState(MINI_START);
    },
    keep: () => {
      const text = state.text.trim();
      if (text) {
        add(thought(newId(), text));
        patch({ text: '' });
      }
    },
    keepText: (text: string) => {
      add(thought(newId(), text));
      patch({ text: '' });
    },
    record: () => patch({ panel: 'recording', touch: null, ticks: 0, paused: false }),
    finish: () => {
      const id = newId();
      // The length comes from the state as it is then: a script calls this from its first render.
      setState((s) => ({ ...s, section: HOME, panel: null, touch: null, rows: [memoRecorded(id, Math.max(1000, s.ticks * TICK_MS)), ...s.rows].slice(0, 5) }));
      later.current.push(
        setTimeout(() => setState((s) => ({ ...s, rows: s.rows.map((r) => (r.id === id ? memoDone(id, r.durationMs ?? 1000) : r)) })), 1500),
      );
    },
    choose: (key: ArcKey) => {
      if (key === 'thought') patch({ panel: 'compose', typing: true });
      else if (key === 'voice') patch({ panel: 'recording', ticks: 0, paused: false });
      else add({ ...(key === 'photo' ? PHOTO : FILE), id: newId() });
    },
  };
}
export type Mini = ReturnType<typeof useMiniApp>;

/** The last few seconds of the sample recording. It goes round, so a long one keeps moving. */
function heard(ticks: number): number[] {
  const length = Math.min(ticks, LOUDNESS.length);
  return Array.from({ length }, (_, i) => LOUDNESS[(ticks - length + i) % LOUDNESS.length] ?? 0);
}

function Folders({ width }: { width: number }) {
  return (
    <View className="flex-row flex-wrap gap-[10px]" style={{ paddingTop: TOP, paddingHorizontal: 20 }}>
      {FOLDERS.map((f) => (
        <CollectionTile
          key={f.name}
          width={(width - 40 - 10) / 2}
          unfiled={f.id === ''}
          onPress={() => undefined}
          collection={{ id: f.id, name: f.name, createdBy: 'user', createdAt: 0, canvasBox: null, memberCount: f.types.reduce((n, t) => n + t.count, 0), typeCounts: f.types }}
        />
      ))}
    </View>
  );
}

function Home({ rows, onOpen }: { rows: TesseractObject[]; onOpen: (o: TesseractObject) => void }) {
  const today = useToday();
  const calm = useReducedMotion();
  return (
    <View style={{ paddingTop: TOP, paddingHorizontal: 20 }}>
      {/* The real day row, to look at: another day of an invented Vault has nothing to show. */}
      <View pointerEvents="none">
        <DayStrip day={today} today={today} monthOpen={false} onDay={() => undefined} onToggleMonth={() => undefined} />
      </View>
      <ListLabel first>Captured</ListLabel>
      {rows.map((o) => (
        <Animated.View key={o.id} entering={calm ? undefined : FadeInDown.duration(320)} layout={calm ? undefined : LinearTransition.duration(260)}>
          <ObjectRow object={o} onPress={() => onOpen(o)} />
        </Animated.View>
      ))}
    </View>
  );
}

/** What a memo opens to: the words that were said. */
function MemoPage({ memo, onClose }: { memo: TesseractObject; onClose: () => void }) {
  const tokens = useTokens();
  return (
    <View className="flex-1 bg-background px-5 pt-3">
      <PressableSurface onPress={onClose} accessibilityLabel="Go back" scaleTo={0.9} className="mb-3 h-[36px] w-[36px] items-center justify-center rounded-full bg-secondary">
        <Ionicons name="chevron-back" size={20} color={tokens.foreground} />
      </PressableSurface>
      <Text variant="title">{memo.aiTitle ?? 'Voice memo'}</Text>
      <View className="mb-5 mt-4 flex-row items-center gap-3">
        <Ionicons name="play-circle" size={36} color={tokens.primary} />
        <View className="h-[24px] flex-1 flex-row items-center gap-[2px]">
          {LOUDNESS.slice(0, 40).map((v, i) => (
            <View key={i} className="flex-1 rounded-full" style={{ height: Math.max(2, v * 24), backgroundColor: tokens['accent-border'] }} />
          ))}
        </View>
        <Text variant="detail">{formatDuration(memo.durationMs)}</Text>
      </View>
      <Text variant="body" className="leading-[24px]">
        {memo.content}
      </Text>
    </View>
  );
}

function Search({ query, typing, onQuery, onClose }: { query: string; typing: boolean; onQuery: (q: string) => void; onClose: () => void }) {
  const tokens = useTokens();
  const found = findSamples(query);
  return (
    <View className="flex-1 bg-background">
      <View className="px-5 pt-3">
        <PressableSurface onPress={onClose} accessibilityLabel="Go back" scaleTo={0.9} className="h-[36px] w-[36px] items-center justify-center rounded-full bg-secondary">
          <Ionicons name="chevron-back" size={20} color={tokens.foreground} />
        </PressableSurface>
      </View>
      {/* A few results sit right over the field, next to the thumb, as in the app. */}
      <RNScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 20 }}>
        {found.map((o) => (
          <ObjectRow key={o.id} object={o} highlight={query.trim()} onPress={() => undefined} />
        ))}
      </RNScrollView>
      <View className="px-[16px] pb-[14px] pt-1">
        <View
          className="flex-row items-center gap-[11px] border border-hairline-top bg-surface-floating px-[17px]"
          style={{ height: 54, borderRadius: 27, boxShadow: tokens['shadow-sm'] }}
        >
          <Ionicons name="search" size={19} color={tokens['muted-foreground']} />
          <TextInput
            value={query}
            onChangeText={onQuery}
            autoFocus={typing}
            autoCorrect={false}
            placeholder="Search your Vault…"
            accessibilityLabel="Search the sample"
            placeholderTextColor={tokens['muted-foreground']}
            {...textSelectionColors(tokens.primary)}
            className="flex-1 p-0 text-[16px] text-foreground"
          />
        </View>
      </View>
    </View>
  );
}

/**
 * v0.46: the app itself, small and with an invented Vault, for the tour. The + button, the text box, the
 * recording strip, the pill, the day row, the cards and the folders are the real components; the state
 * behind them is `useMiniApp`'s, which stores nothing and records nothing.
 */
export function MiniApp({ app, onTouch }: { app: Mini; onTouch: () => void }) {
  const tokens = useTokens();
  const calm = useReducedMotion();
  const window = useWindowDimensions();
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const { state } = app;
  // A finger is noticed by the responder below, but TalkBack presses a button without touching the screen.
  // So everything a person can do here also says that someone took over.
  const mine =
    <A extends unknown[]>(act: (...args: A) => void) =>
    (...args: A) => {
      onTouch();
      act(...args);
    };
  const patch = mine(app.patch);
  const scale = stage.width > 0 ? Math.min(1, stage.width / DESIGN_W) : 1;
  const width = stage.width / scale;
  const height = stage.height / scale;
  const memo = state.rows.find((r) => r.type === 'voice_memo' && r.content && (state.memo === null || r.id === state.memo));
  const locked = state.panel === 'recording';
  const covering = state.panel === 'search' || (state.panel === 'memo' && memo !== undefined);

  const pulled = useSharedValue(0);
  const slide = useDerivedValue(() => (calm ? withTiming(state.section, { duration: 0 }) : withSpring(state.section, { damping: 26, stiffness: 190, mass: 0.9 })), [state.section, calm]);
  const track = useAnimatedStyle(() => ({ transform: [{ translateX: -slide.value * width + pulled.value }] }));
  const go = (section: number) => patch({ section: Math.min(CHAT, Math.max(VAULT, section)), panel: null });
  const swipe = Gesture.Pan()
    .activeOffsetX([-16, 16])
    .failOffsetY([-14, 14])
    .onUpdate((e) => {
      pulled.value = e.translationX / scale;
    })
    .onFinalize((e, letGo) => {
      pulled.value = withTiming(0, { duration: 180 });
      if (letGo && Math.abs(e.translationX) > 48) runOnJS(go)(state.section - Math.sign(e.translationX));
    });

  const spot = state.touch ? SPOTS[state.touch] : null;
  return (
    <View
      className="flex-1 overflow-hidden border border-border bg-background"
      style={{ borderRadius: 32 }}
      onLayout={(e) => setStage({ width: e.nativeEvent.layout.width - 2, height: e.nativeEvent.layout.height - 2 })}
      // Asked about every touch before anything inside gets it, and never keeps one: this is only how the
      // script learns that someone took over.
      onStartShouldSetResponderCapture={() => {
        onTouch();
        return false;
      }}
    >
      {stage.width > 0 ? (
        <View style={{ width, height, transform: [{ scale }], transformOrigin: 'top left' }}>
          <View collapsable={false} style={{ flex: 1, filter: locked ? [{ blur: 5 }] : undefined }} importantForAccessibility={locked || covering ? 'no-hide-descendants' : 'auto'}>
            <GestureDetector gesture={swipe}>
              <Animated.View className="flex-1 flex-row" style={[{ width: width * 3 }, track]}>
                <View style={{ width }}>
                  <Folders width={width} />
                </View>
                <View style={{ width }}>
                  <Home rows={state.rows} onOpen={(o) => (o.type === 'voice_memo' && o.content ? patch({ panel: 'memo', memo: o.id }) : undefined)} />
                </View>
                <View className="items-center justify-center px-10" style={{ width }}>
                  <Text variant="body" className="text-center text-muted-foreground">
                    Ask about anything you’ve kept.
                  </Text>
                </View>
              </Animated.View>
            </GestureDetector>
            <View pointerEvents="box-none" className="absolute left-0 right-0 flex-row items-center justify-between" style={{ top: 12, paddingHorizontal: BAR_EDGE }}>
              <BarCircle icon="search" label="Search" onPress={() => patch({ panel: 'search', query: '', typing: true })} />
              <SectionPill routes={ROUTES} index={state.section} onPress={go} />
              <View>
                <BarCircle icon="person-outline" label="Your profile and desktop" onPress={() => undefined} />
                <SyncBadge health="ok" />
              </View>
            </View>
          </View>

          {state.panel === 'arc' || state.panel === 'compose' ? (
            <Animated.View entering={calm ? undefined : FadeIn.duration(160)} exiting={calm ? undefined : FadeOut.duration(140)} style={StyleSheet.absoluteFill}>
              <Pressable onPress={() => patch({ panel: null })} accessibilityLabel="Close" style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(tokens.background, 0.84) }]} />
            </Animated.View>
          ) : null}
          {(state.panel === null || state.panel === 'arc') && state.section !== CHAT ? (
            <View className="absolute" style={{ right: EDGE, bottom: EDGE }}>
              <CaptureArc
                open={state.panel === 'arc'}
                onToggle={() => patch({ panel: state.panel === 'arc' ? null : 'arc' })}
                onChoose={mine(app.choose)}
                onHold={mine(app.record)}
              />
            </View>
          ) : null}
          {state.panel === 'compose' ? (
            <Animated.View entering={calm ? undefined : FadeInDown.duration(220)} className="absolute" style={{ left: 12, right: 12, bottom: 10 }}>
              <ComposeBox text={state.text} onChangeText={(text) => patch({ text })} onSend={mine(app.keep)} sending={false} autoFocus={state.typing} />
            </Animated.View>
          ) : null}
          {locked ? (
            <Animated.View
              entering={calm ? undefined : FadeIn.duration(180)}
              exiting={calm ? undefined : FadeOut.duration(160)}
              onStartShouldSetResponder={() => true}
              style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', backgroundColor: tokens.overlay, padding: 12 }]}
            >
              <RecordingStrip
                paused={state.paused}
                durationMs={state.ticks * TICK_MS}
                amplitudes={heard(state.ticks)}
                busy={false}
                onDiscard={() => patch({ panel: null })}
                onTogglePause={() => patch({ paused: !state.paused })}
                onFinish={mine(app.finish)}
              />
            </Animated.View>
          ) : null}
          {covering ? (
            <Animated.View entering={calm ? undefined : FadeIn.duration(200)} exiting={calm ? undefined : FadeOut.duration(140)} style={StyleSheet.absoluteFill}>
              {state.panel === 'search' ? (
                <Search query={state.query} typing={state.typing} onQuery={(query) => patch({ query })} onClose={() => patch({ panel: null })} />
              ) : memo ? (
                <MemoPage memo={memo} onClose={() => patch({ panel: null })} />
              ) : null}
            </Animated.View>
          ) : null}
          {(Object.keys(SPOTS) as Spot[]).map((name) => {
            const at = SPOTS[name];
            return (
              <View key={name} pointerEvents="none" className="absolute" style={{ ...at, ...(at.left !== undefined ? { marginLeft: -22 } : { marginRight: -22 }), ...(at.top !== undefined ? { marginTop: -22 } : { marginBottom: -22 }) }}>
                <TouchRing on={spot === at} drag={name === 'swipe' && state.touch === 'swipe' && state.section === VAULT ? Math.min(190, window.width * 0.5) : 0} />
              </View>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
