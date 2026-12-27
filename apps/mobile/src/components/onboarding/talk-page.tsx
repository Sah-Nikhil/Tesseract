import { DEFAULT_SPEECH_PREFERENCE, MEMO_AT, type SpeechPreference } from '@tesseract/shared';

import { ScrollView, View } from '@/tw';
import { phoneRuntimeBuildsHere } from '@/ai/setup/deviceCheck';
import { applySetup, skipSetup } from '@/ai/setup/setup';
import { setupStore } from '@/ai/setup/setupStore';
import { languageRuntimeNotes, unavailableToast } from '@/ai/setup/statusView';
import { Button } from '@/components/ui/button';
import { LanguagePills } from '@/components/ui/language-pills';
import { Text } from '@/components/ui/text';
import { useAiSetup } from '@/hooks/useModels';
import type { OnboardingPlace } from '@/lib/onboarding';
import { answerTalk, claimTalkSetup, useTalkAnswer } from '@/lib/onboarding-store';
import { showToast } from '@/lib/toast';
import { OnboardingFrame } from './frame';
import { LevelSlider } from './level-slider';

/** The sample memo at a level: what it changed is warm, what it left out is struck through. */
function SampleMemo({ level }: { level: SpeechPreference }) {
  const words = MEMO_AT[level].split(' ');
  return (
    <View className="mt-4 min-h-[118px] bg-accent-subtle px-[17px] py-[14px]" style={{ borderRadius: 22 }}>
      <Text variant="body" className="leading-[23px]" accessibilityLabel={words.filter((w) => !w.startsWith('-')).map((w) => w.replace(/^\+/, '')).join(' ')}>
        {words.map((w, i) => {
          const space = i === 0 ? '' : ' ';
          if (w.startsWith('+')) {
            return (
              <Text key={i} variant="bodyStrong" className="leading-[23px] text-accent-text">
                {space + w.slice(1)}
              </Text>
            );
          }
          if (w.startsWith('-')) {
            return (
              <Text key={i} variant="body" className="leading-[23px] text-muted-foreground">
                {space}
                <Text variant="body" className="leading-[23px] text-muted-foreground line-through">
                  {w.slice(1)}
                </Text>
              </Text>
            );
          }
          return space + w;
        })}
      </Text>
    </View>
  );
}

/**
 * v0.46: languages and the AI level, right after the first pairing. It replaces AI setup's own
 * `?onboarding=1` page; the same answers stay in Settings.
 *
 * Continue records the choice and moves on at once. The device check, the ranking and the download run
 * behind it (`ai/setup/`), and a choice no model fits is said in a toast when that is known.
 */
export function TalkPage({ place, onNext }: { place: OnboardingPlace; onNext: () => void }) {
  const { state } = useAiSetup();
  // Coming back from the last page shows what was answered, not the defaults.
  const answered = useTalkAnswer();
  const level = answered.level ?? (state.onboarding === 'done' ? state.preference : DEFAULT_SPEECH_PREFERENCE);
  const languages = answered.languages ?? state.languages;
  const problems = languageRuntimeNotes(languages, phoneRuntimeBuildsHere());

  const next = () => {
    onNext();
    const failed = claimTalkSetup(level, languages);
    if (!failed) return;
    // Onboarding has left by the time these answer, so a toast is the only place left to say it.
    applySetup(level, languages)
      .then((outcome) => {
        if (outcome !== 'applied') failed();
        // A phone this new has no memo transcribing, but a share can have arrived meanwhile.
        const message = outcome === 'queue-busy' ? 'Memos are still transcribing. You can change this in Settings when they’re done.' : unavailableToast(setupStore.get());
        if (message) showToast(message);
      })
      .catch(() => {
        failed();
        showToast('Voice memos couldn’t be set up. Try again in Settings.');
      });
  };

  return (
    <OnboardingFrame
      place={place}
      // Gone once Continue has started the setup: coming back can still change it, but no longer skip it.
      aside={
        answered.setUp
          ? undefined
          : {
              label: 'Not now',
              onPress: () => {
                void skipSetup();
                onNext();
              },
            }
      }
      title="How do you talk?"
      footer={<Button label="Continue" variant="lead" size="lg" block onPress={next} />}
    >
      <ScrollView className="flex-1" showsVerticalScrollIndicator={false}>
        <Text variant="bodyStrong" className="mb-[10px]">
          Languages you speak
        </Text>
        <LanguagePills languages={languages} onChange={(next) => answerTalk({ languages: next })} roomy />
        {problems.map((note) => (
          <Text key={note} variant="caption" className="mt-2">
            {note}
          </Text>
        ))}
        <Text variant="bodyStrong" className="mt-6">
          AI on your voice memos
        </Text>
        <LevelSlider level={level} onChange={(next) => answerTalk({ level: next })} label="AI on your voice memos" />
        <SampleMemo level={level} />
        <Text variant="caption" className="mt-3">
          Also changes the speech model. Downloads on Wi-Fi.
        </Text>
      </ScrollView>
    </OnboardingFrame>
  );
}
