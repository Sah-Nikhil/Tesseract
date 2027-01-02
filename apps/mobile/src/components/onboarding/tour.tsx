import type { ReactNode } from 'react';
import { KeyboardAvoidingView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useReducedMotion } from 'react-native-reanimated';
import { NEW_NOTE } from '@tesseract/shared';

import { Button } from '@/components/ui/button';
import { PressableSurface } from '@/components/ui/pressable-surface';
import { useKeyboardOpen } from '@/hooks/use-keyboard-open';
import { useTokens } from '@/hooks/use-tokens';
import type { OnboardingPlace, TourPart } from '@/lib/onboarding';
import { memoDone, PACKING, thought } from '@/lib/tour-sample';
import { OnboardingFrame } from './frame';
import { HOME, MINI_START, MiniApp, useMiniApp, VAULT, type Mini, type MiniState } from './mini-app';
import { SHARE_BEATS, SHARE_STILL, ShareDemo } from './share-demo';
import { useDemo } from './use-demo';
import { useScript, type Beat } from './use-script';

function PlayAgain({ shown, onPress }: { shown: boolean; onPress: () => void }) {
  const tokens = useTokens();
  if (!shown) return null;
  return (
    <PressableSurface onPress={onPress} accessibilityLabel="Play again" scaleTo={0.9} className="h-[44px] w-[44px] items-center justify-center">
      <Ionicons name="refresh" size={20} color={tokens['muted-foreground']} />
    </PressableSurface>
  );
}

export interface TourPageProps {
  part: TourPart;
  /** The place in the first run, or nothing on a replay from Settings. */
  place?: OnboardingPlace;
  onBack: () => void;
  onNext: () => void;
  onSkip?: () => void;
  nextLabel?: string;
}

type Page = Omit<TourPageProps, 'part'>;

/** Every demo's page: the title, Play again beside it, the demo, and the way on. */
function DemoPage({ title, replay, onReplay, page, children }: { title: string; replay: boolean; onReplay: () => void; page: Page; children: ReactNode }) {
  const tokens = useTokens();
  // Someone can type in a demo. The demo then gets smaller, so its field stays over the keyboard, and the
  // button leaves it the room.
  const typing = useKeyboardOpen();
  return (
    <KeyboardAvoidingView behavior="padding" enabled={typing} style={{ flex: 1, backgroundColor: tokens.background }}>
      <OnboardingFrame
        place={page.place}
        onBack={page.onBack}
        aside={page.onSkip ? { label: 'Skip tour', onPress: page.onSkip } : undefined}
        title={title}
        titleRight={<PlayAgain shown={replay} onPress={onReplay} />}
        footer={typing ? null : <Button label={page.nextLabel ?? 'Continue'} variant="lead" size="lg" block onPress={page.onNext} />}
      >
        {children}
      </OnboardingFrame>
    </KeyboardAvoidingView>
  );
}

/** Letters of `text`, one every few milliseconds from `from`. */
const typed = (text: string, from: number, put: (sofar: string) => void): Beat[] =>
  [...text].map((_, i): Beat => [from + i * 48, () => put(text.slice(0, i + 1))]);

/** Type a thought behind the + button. */
function thoughtScript(app: Mini): Beat[] {
  const sent = 3100 + NEW_NOTE.length * 48 + 350;
  return [
    [700, () => app.patch({ touch: 'plus' })],
    [1250, () => app.patch({ touch: null, panel: 'arc' })],
    [2250, () => app.patch({ touch: 'pencil' })],
    [2800, () => app.patch({ touch: null, panel: 'compose', typing: false, text: '' })],
    ...typed(NEW_NOTE, 3100, (text) => app.patch({ text })),
    [sent, () => app.patch({ touch: 'keep' })],
    [sent + 550, () => app.keepText(NEW_NOTE)],
  ];
}

/** Hold +, talk, stop, and open what was said. */
function voiceScript(app: Mini): Beat[] {
  return [
    [600, () => app.patch({ touch: 'plus' })],
    [1700, () => app.record()],
    [4600, () => app.patch({ touch: 'stop' })],
    [5150, () => app.finish()],
    [7700, () => app.patch({ touch: 'memo' })],
    [8250, () => app.patch({ touch: null, panel: 'memo' })],
  ];
}

/** Swipe to the Vault, open Search, and find a memo by words that were only spoken. */
function findScript(app: Mini): Beat[] {
  return [
    [700, () => app.patch({ touch: 'swipe' })],
    [1100, () => app.patch({ section: VAULT })],
    [1750, () => app.patch({ touch: null })],
    [2900, () => app.patch({ touch: 'search' })],
    [3450, () => app.patch({ touch: null, panel: 'search', query: '', typing: false })],
    ...typed('beach house', 3900, (query) => app.patch({ query })),
  ];
}

/** With Reduce motion on, each demo is the one picture that says the most, and can still be tried. */
const STILL: Record<'thought' | 'voice' | 'find', MiniState> = {
  thought: { ...MINI_START, panel: 'arc', rows: [thought('still', NEW_NOTE), PACKING] },
  voice: { ...MINI_START, section: HOME, panel: 'memo', rows: [memoDone('still', 9000), PACKING] },
  find: { ...MINI_START, panel: 'search', query: 'beach house' },
};
const DEMOS = {
  thought: { title: 'Keep a thought', script: thoughtScript },
  voice: { title: 'Hold to talk', script: voiceScript },
  find: { title: 'Find what you said', script: findScript },
} as const;

function MiniDemo({ part, page }: { part: 'thought' | 'voice' | 'find'; page: Page }) {
  const calm = useReducedMotion();
  const app = useMiniApp(calm ? STILL[part] : MINI_START);
  const { title, script } = DEMOS[part];
  const demo = useScript(() => script(app), app.reset);
  const takeOver = () => {
    if (!demo.playing) return;
    demo.stop();
    app.patch({ touch: null });
  };
  return (
    <DemoPage title={title} replay={demo.canPlay && !demo.playing} onReplay={demo.play} page={page}>
      <MiniApp app={app} onTouch={takeOver} />
    </DemoPage>
  );
}

function SharePage({ page }: { page: Page }) {
  const demo = useDemo(SHARE_BEATS, SHARE_STILL);
  return (
    <DemoPage title="Save from any app" replay={demo.canPlay && !demo.playing} onReplay={demo.play} page={page}>
      <ShareDemo demo={demo} />
    </DemoPage>
  );
}

/** v0.46: one demo of the tour. The same page in the first run and from Settings → About. Give it a
 *  `key` per part, so that each demo starts from its own beginning. */
export function TourPage({ part, ...page }: TourPageProps) {
  return part === 'share' ? <SharePage page={page} /> : <MiniDemo part={part} page={page} />;
}
