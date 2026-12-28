// v0.45.1: everything the phone captures with, over all three sections: the + button, the text box, and
// the recorder.
//
// **`useMemoRecorder` lives here and nowhere else** (`scripts/lib/one-recorder.test.ts`). The native
// recorder is one per process, and a second hook mounting over a live recording takes it for a lost
// one: it stops it and saves it. So this is mounted once, with the sections, from launch, and is
// never unmounted while the app is on them.
//
// While a recording is open nothing else can be used (the user, 2026-12-28): the sections behind are
// dimmed and blurred by the layout (`onLockChange`), a full-size view here takes every touch, and Back
// says why it does nothing. Leaving the app or locking the phone still keeps recording.

import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useState } from 'react';
import { BackHandler, Keyboard, KeyboardAvoidingView, StyleSheet } from 'react-native';
import { FadeIn, FadeInDown, FadeOut, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { CaptureArc } from '@/components/capture/capture-arc';
import { ComposeBox } from '@/components/capture/compose-box';
import { RecordingStrip } from '@/components/capture/recording-strip';
import { InterruptedRecordingCard } from '@/components/stream/InterruptedRecordingCard';
import { useCapture } from '@/hooks/use-capture';
import { useKeyboardBar } from '@/hooks/use-keyboard-open';
import { useTokens } from '@/hooks/use-tokens';
import { useMemoRecorder } from '@/hooks/useMemoRecorder';
import type { ArcKey } from '@/lib/capture-arc';
import { withAlpha } from '@/lib/color';
import { askForNotificationsIfNeeded } from '@/lib/notifications';
import { blocksNewRecording, INTERRUPTED_BUSY_TOAST, INTERRUPTED_FIRST_TOAST } from '@/lib/recording-interrupt';
import { showToast } from '@/lib/toast';

const EDGE = 16;
const FAB_BOTTOM = 16;

export function CaptureHost({
  visible,
  onLockChange,
}: {
  /** Whether the open section has the + button. The recorder doesn't care. */
  visible: boolean;
  /** True while a recording is open. */
  onLockChange: (locked: boolean) => void;
}) {
  const tokens = useTokens();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const { avoid, bottom } = useKeyboardBar();
  const { saveText, saveImage, attachFiles, saveMemo } = useCapture();

  const [panel, setPanel] = useState<'arc' | 'compose' | null>(null);
  const [draft, setDraft] = useState('');
  // v0.31.13: from the tap until the picked files are captures. Copying a large video out of the
  // picker takes seconds, and a second picker over the first would lose one of them.
  const [attaching, setAttaching] = useState(false);
  // Finalising a recording is a native stop plus two file moves — 100-500ms during
  // which the strip is still on screen. Without this the buttons stay live and a
  // second tap issues a second finalisation; `useMemoRecorder` de-dupes that too,
  // but not letting it happen is the better half of the fix.
  const [finalizing, setFinalizing] = useState(false);

  // v0.31.12: a native recording the recorder had lost track of (see
  // `lib/recorder-recovery.ts`) is saved into the same capture as one stopped here.
  // v0.37 fix round 1: every finished recording (a stop, an orphan, a card's Finish, a finish
  // replayed after a kill) is written here with the ids its finishing record carries, and the
  // recorder forgets the recording only after this resolves.
  const recorder = useMemoRecorder({
    onMemo: (memo) =>
      saveMemo(memo.localAudioPath, memo.wavPath, memo.durationMs, memo.recordedAt, {
        objectId: memo.objectId,
        attachmentId: memo.attachmentId,
      }),
  });

  // `isRecording` goes FALSE while paused (audio-studio's reducer sets
  // `{isPaused: true, isRecording: false}`) — so neither boolean alone answers "is
  // a capture session open?".
  const inSession = recorder.isRecording || recorder.isPaused;
  useEffect(() => onLockChange(inSession), [inSession, onLockChange]);

  const open = visible && !inSession ? panel : null;
  const close = useCallback(() => {
    Keyboard.dismiss();
    setPanel(null);
  }, []);

  useEffect(() => {
    if (!inSession && !open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (inSession) showToast('Stop or discard the recording first');
      else close();
      return true;
    });
    return () => sub.remove();
  }, [inSession, open, close]);

  // v0.40 (user, 2026-12-24): one interrupted recording at a time, and nothing new is recorded until
  // it is decided (`beginRecording` refuses too).
  const micWaits = recorder.cardBusy !== null || blocksNewRecording(recorder.interrupted);
  const micWaitsFor = recorder.cardBusy !== null ? INTERRUPTED_BUSY_TOAST : INTERRUPTED_FIRST_TOAST;

  const record = () => {
    close();
    if (micWaits) {
      showToast(micWaitsFor);
      return;
    }
    // v0.30.3: ask for notifications first while they're off (the user's rule:
    // first press and every press after while denied), so the "Transcribing"
    // notification this memo will trigger can actually show. Recording starts
    // whatever the answer — a refusal must never cost the capture.
    void askForNotificationsIfNeeded()
      .catch(() => undefined)
      .then(() => recorder.start());
  };

  const takePhoto = async () => {
    close();
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return;
    const result = await ImagePicker.launchCameraAsync({ quality: 0.8 });
    const asset = result.assets?.[0];
    if (asset) await saveImage(asset.uri, asset.mimeType ?? 'image/jpeg');
  };

  const attach = async () => {
    close();
    if (attaching) return;
    setAttaching(true);
    try {
      await attachFiles();
    } finally {
      setAttaching(false);
    }
  };

  const choose = (key: ArcKey) => {
    if (key === 'thought') setPanel('compose');
    else if (key === 'voice') record();
    else if (key === 'photo') void takePhoto();
    else void attach();
  };

  const send = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    setDraft('');
    void saveText(trimmed).then(() => showToast('Saved to your Vault'));
  };

  const finalize = async (work: () => Promise<unknown>) => {
    if (finalizing) return;
    setFinalizing(true);
    try {
      await work();
    } finally {
      setFinalizing(false);
    }
  };

  const cardShown = visible && !inSession && !open && recorder.interrupted.length > 0;

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {open ? (
        <Animated.View
          entering={reduceMotion ? undefined : FadeIn.duration(160)}
          exiting={reduceMotion ? undefined : FadeOut.duration(140)}
          style={StyleSheet.absoluteFill}
        >
          <Pressable
            onPress={close}
            accessibilityLabel="Close"
            style={[StyleSheet.absoluteFill, { backgroundColor: withAlpha(tokens.background, 0.84) }]}
          />
        </Animated.View>
      ) : null}

      {cardShown ? (
        <View className="absolute" style={{ left: EDGE, right: EDGE, bottom: insets.bottom + 90 }}>
          {recorder.interrupted.slice(0, 1).map((r) => (
            <InterruptedRecordingCard
              key={r.id}
              durationMs={r.durationMs}
              canResume={r.canResume}
              busy={recorder.cardBusy === r.id}
              locked={recorder.cardBusy !== null && recorder.cardBusy !== r.id}
              onResume={() =>
                void askForNotificationsIfNeeded()
                  .catch(() => undefined)
                  .then(() => recorder.resumeInterrupted(r.id))
              }
              onFinish={() => void recorder.finishInterrupted(r.id)}
              onDiscard={() => void recorder.discardInterrupted(r.id)}
            />
          ))}
        </View>
      ) : null}

      {visible && !inSession && open !== 'compose' ? (
        <View className="absolute" style={{ right: EDGE, bottom: insets.bottom + FAB_BOTTOM }}>
          <CaptureArc
            open={open === 'arc'}
            onToggle={() => setPanel(open === 'arc' ? null : 'arc')}
            onChoose={choose}
            onHold={record}
          />
        </View>
      ) : null}

      {open === 'compose' ? (
        // The box is the whole window, so the offset stays 0 (`vault/stream.tsx`'s old derivation, now in
        // `hooks/use-keyboard-open.ts`).
        <KeyboardAvoidingView
          behavior="padding"
          enabled={avoid}
          pointerEvents="box-none"
          style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end' }]}
        >
          <Animated.View
            entering={reduceMotion ? undefined : FadeInDown.duration(220)}
            style={{ paddingHorizontal: 12, paddingBottom: bottom + 10 }}
          >
            <ComposeBox text={draft} onChangeText={setDraft} onSend={send} />
          </Animated.View>
        </KeyboardAvoidingView>
      ) : null}

      {inSession ? (
        <Animated.View
          entering={reduceMotion ? undefined : FadeIn.duration(180)}
          exiting={reduceMotion ? undefined : FadeOut.duration(160)}
          // Takes every touch, so neither the sections nor their pager can move under a recording.
          onStartShouldSetResponder={() => true}
          accessibilityViewIsModal
          style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', backgroundColor: tokens.overlay }]}
        >
          <View style={{ paddingHorizontal: 12, paddingBottom: insets.bottom + 12 }}>
            <RecordingStrip
              paused={recorder.isPaused}
              durationMs={recorder.durationMillis}
              amplitudes={recorder.amplitudes}
              finalizing={finalizing}
              onDiscard={() => void finalize(recorder.cancel)}
              onTogglePause={() => void (recorder.isPaused ? recorder.resume() : recorder.pause())}
              onFinish={() => void finalize(recorder.stop)}
            />
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}
