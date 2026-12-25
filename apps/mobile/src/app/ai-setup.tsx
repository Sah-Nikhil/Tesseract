import { useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { DEFAULT_SPEECH_PREFERENCE, PHONE_LEVEL_HINTS, type SpeechPreference } from '@tesseract/shared';

import { Pressable, View, ScrollView } from '@/tw';
import { Bloom } from '@/components/ui/bloom';
import { Button } from '@/components/ui/button';
import { Group, GroupRow } from '@/components/ui/group';
import { ScreenHeader } from '@/components/ui/screen-header';
import { Segmented } from '@/components/ui/segmented';
import { Text } from '@/components/ui/text';
import { useAiSetup } from '@/hooks/useModels';
import { useSpeechChangeGate } from '@/hooks/use-speech-change-gate';
import { useTokens } from '@/hooks/use-tokens';
import { cn } from '@/lib/cn';
import { phoneRuntimeBuildsHere } from '@/ai/setup/deviceCheck';
import { phoneSpeechCandidate } from '@/ai/setup/artifacts';
import { applySetup, skipSetup } from '@/ai/setup/setup';
import {
  formatBytes,
  LANGUAGE_OPTIONS,
  languageNotes,
  languageRuntimeNotes,
  PREFERENCE_OPTIONS,
  toggleLanguage,
  unavailableToast,
} from '@/ai/setup/statusView';
import { setupStore } from '@/ai/setup/setupStore';
import { askForNotificationsIfNeeded } from '@/lib/notifications';
import { showToast } from '@/lib/toast';
import { acceptToast } from '@/ai/setup/offerActions';
import { modelChangeNote } from '@/ai/setup/changeGate';
import { ADD_LANGUAGES_PARAM, parseAddLanguagesParam, withLanguagesAdded } from '@/ai/setup/memoCoverage';
import { speechLanguageName } from '@tesseract/shared';

/**
 * One-tap AI setup (docs/plans/one-tap-ai-setup.md): the Fast / Balanced / Accurate slider, which picks the
 * model and how much a memo is tidied (v0.40, `phoneCleanVersion`).
 *
 * It also asks which languages the user speaks (ADR-0060; English preselected). The ranker only
 * considers models that handle all of them, and transcription decodes in them. A change of
 * languages is applied like a slider change: on Continue / Apply, re-ranked and re-queued.
 *
 * Two entrances, one screen. After pairing (`?onboarding=1`) it offers Continue and Skip:
 * Continue records the choice, starts the device check in the background and moves on at
 * once; Skip leaves setup here in Settings. From Settings it is the same slider plus the live
 * status: what was chosen, what is downloading, what is waiting and why, and how much is left.
 *
 * Nothing here owns the work. The check, the ranking and the install queue live in
 * `ai/setup/`, so leaving the screen never stops them, and capture works throughout.
 */
export default function AiSetupScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ onboarding?: string; [ADD_LANGUAGES_PARAM]?: string }>();
  const onboarding = params.onboarding;
  // v0.37.2 fix round (review S2): a waiting memo's "Add Hindi in AI setup" opens this screen with
  // its missing languages picked. Derived on every render from the stored choice (not copied
  // into state), so it is right once the record is read; nothing is stored until Apply.
  const addLanguages = parseAddLanguagesParam(params[ADD_LANGUAGES_PARAM]);
  const isOnboarding = onboarding === '1';
  const { state, status, readiness, wifiOnly, retry, cancel, allowCellular, acceptSpeedOffer, declineSpeedOffer } =
    useAiSetup();
  const [choice, setChoice] = useState<SpeechPreference | null>(null);
  const preference = choice ?? (state.selection ? state.preference : DEFAULT_SPEECH_PREFERENCE);
  // The stored record already reads as English for a phone that never chose.
  const [languageChoice, setLanguageChoice] = useState<string[] | null>(null);
  const languages =
    languageChoice ?? (addLanguages.length > 0 ? withLanguagesAdded(state.languages, addLanguages) : state.languages);
  const addedHere = addLanguages.filter((code) => languages.includes(code) && !state.languages.includes(code));
  const tokens = useTokens();
  // Plan step 6: the suggestion this render shows; its buttons are bound to it.
  const shownOffer = status.offer;
  // v0.37 (ADR-0058, 2026-12-10): an existing setup changes only while no memo is transcribing.
  // Slider, languages, Apply and Switch are disabled meanwhile, with the live count; `runApply`
  // refuses the same change if a tap gets through. A first setup (onboarding) is never gated.
  const gate = useSpeechChangeGate(state.selection !== null);
  // True per memo coverage (review 2026-12-10, S1): "use the current one" only when an installed
  // model covers the chosen languages, else "wait for it".
  const changeNote = modelChangeNote({
    jobs: state.jobs,
    inUseSpeechId: readiness.speechId,
    speechCoverage: readiness.speechCoverage,
    languages: state.languages,
    languagesOf: (id) => phoneSpeechCandidate(id)?.languages ?? null,
  });

  const leave = () => {
    if (isOnboarding) router.replace('/(tabs)');
    else router.back();
  };

  const onContinue = () => {
    // The queue's notification is about to matter; this is one of the moments to ask.
    void askForNotificationsIfNeeded().catch(() => undefined);
    // v0.37: onboarding leaves at once, so a choice no model fits (Hindi in a build without
    // transcribe.cpp) is said in a toast when the check lands; Settings shows the same stored
    // verdict afterwards, relaunch included.
    void applySetup(preference, languages).then((outcome) => {
      const message =
        outcome === 'queue-busy'
          ? (gate.message ?? 'Memos are still transcribing — you can change this when they’re done.')
          : unavailableToast(setupStore.get());
      if (message) showToast(message);
    });
    if (isOnboarding) router.replace('/(tabs)');
  };

  const onSkip = () => {
    void skipSetup();
    router.replace('/(tabs)');
  };

  return (
    <View className="flex-1 bg-background">
      <Bloom />
      <ScreenHeader title="Offline transcription" onBack={isOnboarding ? undefined : leave} />

      <ScrollView className="flex-1" contentContainerClassName="px-4 pb-16 pt-1" showsVerticalScrollIndicator={false}>
        <Text variant="body" className="mb-5">
          Choose how this phone transcribes voice memos. Tesseract checks the phone and downloads only the model it
          needs. You can record while it sets up.
        </Text>

        {gate.message ? (
          <Text variant="bodyStrong" className="mb-5" accessibilityLiveRegion="polite">
            {gate.message}
          </Text>
        ) : null}

        <Group label="AI level" className="mb-6">
          <GroupRow>
            <Segmented options={PREFERENCE_OPTIONS} value={preference} onChange={setChoice} disabled={gate.locked} />
            <Text variant="caption" className="mt-2.5">
              {PHONE_LEVEL_HINTS[preference]}
            </Text>
          </GroupRow>
        </Group>

        <Group label="Languages you speak" className="mb-6">
          <GroupRow>
            <View className="flex-row flex-wrap gap-2">
              {LANGUAGE_OPTIONS.map((lang) => {
                const on = languages.includes(lang.code);
                return (
                  <Pressable
                    key={lang.code}
                    onPress={() => setLanguageChoice(toggleLanguage(languages, lang.code))}
                    disabled={gate.locked}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: on, disabled: gate.locked }}
                    accessibilityLabel={lang.name}
                    android_ripple={null}
                    // ~30dp tall pills in a wrapping row: padded vertically only, so a
                    // pill's hit area never covers its neighbour's.
                    hitSlop={{ top: 9, bottom: 9 }}
                    className={cn(
                      'flex-row items-center gap-1 rounded-full border px-3 py-1.5',
                      on ? 'border-hairline-top bg-secondary' : 'border-border',
                      gate.locked && 'opacity-[0.45]',
                    )}
                  >
                    {on ? <Ionicons name="checkmark" size={13} color={tokens['secondary-foreground']} /> : null}
                    <Text variant="label" className={on ? 'text-secondary-foreground' : 'text-muted-foreground'}>
                      {lang.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text variant="caption" className="mt-2.5">
              Tesseract only offers models that understand every language you pick.
            </Text>
            {addedHere.length > 0 ? (
              <Text variant="caption" className="mt-1.5" accessibilityLiveRegion="polite">
                {addedHere.map(speechLanguageName).join(' and ')} added for a waiting memo.{' '}
                {state.selection ? 'Tap Apply' : 'Tap Set up'} to get a model for it.
              </Text>
            ) : null}
            {[...languageRuntimeNotes(languages, phoneRuntimeBuildsHere()), ...languageNotes(languages)].map((note) => (
              <Text key={note} variant="caption" className="mt-1.5">
                {note}
              </Text>
            ))}
          </GroupRow>
        </Group>

        {!isOnboarding && shownOffer ? (
          <Group label="Suggested change" className="mb-6">
            <GroupRow>
              <Text variant="bodyStrong">{shownOffer.title}</Text>
              {shownOffer.lines.map((line) => (
                <Text key={line} variant="caption" className="mt-1.5">
                  {line}
                </Text>
              ))}
              <View className="mt-2.5 flex-row flex-wrap gap-2">
                {/* Both buttons act on the offer this render drew (`shownOffer.offer`), never on
                    whatever the store holds when the tap lands. */}
                <Button
                  label={shownOffer.acceptLabel}
                  size="sm"
                  disabled={gate.locked}
                  onPress={() => {
                    void acceptSpeedOffer(shownOffer.offer).then((outcome) => {
                      const message = acceptToast(outcome, shownOffer.offer.kind);
                      if (message) showToast(message);
                    });
                  }}
                />
                <Button
                  label={shownOffer.declineLabel}
                  size="sm"
                  variant="ghost"
                  onPress={() => declineSpeedOffer(shownOffer.offer)}
                />
              </View>
            </GroupRow>
          </Group>
        ) : null}

        {!isOnboarding ? (
          <Group label="Status" className="mb-6">
            <GroupRow>
              <Text variant="bodyStrong">{status.headline}</Text>
              {status.remainingBytes > 0 ? (
                <Text variant="caption" className="mt-0.5">
                  {formatBytes(status.remainingBytes)} left to download{wifiOnly ? ' on Wi-Fi' : ''}
                </Text>
              ) : null}
              {status.progress !== null ? (
                <View className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
                  <View
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${Math.max(2, Math.round(status.progress * 100))}%` }}
                  />
                </View>
              ) : null}
              {status.lines.map((line, i) => (
                <Text key={`${i}-${line}`} variant="caption" className="mt-1.5">
                  {line}
                </Text>
              ))}
              {changeNote ? (
                <Text variant="caption" className="mt-1.5">
                  {changeNote}
                </Text>
              ) : null}
              {readiness.speechTrial ? (
                <Text variant="caption" className="mt-1.5">
                  The new model is used from the next memo; the previous one stays until it loads.
                </Text>
              ) : null}
              <View className="mt-2.5 flex-row flex-wrap gap-2">
                {status.canRetry ? <Button label="Retry" size="sm" onPress={retry} /> : null}
                {status.waitingForWifi ? (
                  <Button label="Download anyway" size="sm" variant="ghost" onPress={allowCellular} />
                ) : null}
                {state.jobs.map((j) => (
                  <Button
                    key={j.artifactId}
                    label={j.role === 'speech' ? 'Cancel transcription download' : 'Cancel titles download'}
                    size="sm"
                    variant="ghost"
                    onPress={() => cancel(j.artifactId)}
                    accessibilityLabel={`Cancel the ${j.role === 'speech' ? 'transcription' : 'titles'} model download`}
                  />
                ))}
              </View>
            </GroupRow>
          </Group>
        ) : null}

        <Button
          label={isOnboarding ? 'Continue' : state.selection ? 'Apply' : 'Set up'}
          size="lg"
          block
          disabled={gate.locked}
          onPress={onContinue}
        />
        {isOnboarding ? (
          <Button label="Skip for now" variant="ghost" block className="mt-2" onPress={onSkip} />
        ) : null}
        {isOnboarding ? (
          <Text variant="caption" className="mt-3 text-center">
            You can change this later in Settings.
          </Text>
        ) : null}
      </ScrollView>
    </View>
  );
}
