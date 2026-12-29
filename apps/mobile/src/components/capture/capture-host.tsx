// v0.45.1: everything the phone captures with, over the whole app: the + button, the text box, and the
// recorder.
//
// **`useMemoRecorder` lives here and nowhere else** (`scripts/lib/one-recorder.test.ts`). The native
// recorder is one per process, and a second hook mounting over a live recording takes it for a lost
// one: it stops it and saves it. So this is mounted once, beside the root navigator
// (`components/shell/app-shell.tsx`), and never unmounted. Inside a screen it was not safe: a share
// opened during a recording built a second set of sections, and a revoked pairing took the Stop
// button away with the screen it was on.
//
// From the press that starts a recording until its memo is written, nothing else can be used (the
// user, 2026-12-28): the app behind is dimmed and blurred by the shell (`onLockChange`), a full-size
// view here takes every touch, and Back says why it does nothing. Leaving the app or locking the phone
// still keeps recording.

import * as ImagePicker from 'expo-image-picker';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Keyboard, KeyboardAvoidingView, StyleSheet } from 'react-native';
import { FadeIn, FadeInDown, FadeOut, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable, View } from '@/tw';
import { Animated } from '@/tw/animated';
import { CaptureArc } from '@/components/capture/capture-arc';
import { ComposeBox } from '@/components/capture/compose-box';
import { RecordingStrip } from '@/components/capture/recording-strip';
import { RADIUS } from '@/components/ui/surface';
import { Text } from '@/components/ui/text';
import { InterruptedRecordingCard } from '@/components/stream/InterruptedRecordingCard';
import { useCapture } from '@/hooks/use-capture';
import { useKeyboardBar } from '@/hooks/use-keyboard-open';
import { useTokens } from '@/hooks/use-tokens';
import { useMemoRecorder } from '@/hooks/useMemoRecorder';
import type { ArcKey } from '@/lib/capture-arc';
import { withAlpha } from '@/lib/color';
import { draftAfterSend } from '@/lib/draft-after-send';
import { askForNotificationsIfNeeded } from '@/lib/notifications';
import { blocksNewRecording, INTERRUPTED_BUSY_TOAST, INTERRUPTED_FIRST_TOAST } from '@/lib/recording-interrupt';
import { hasUnfinishedRecordings, listInterrupted } from '@/lib/recorder-session';
import { showToast } from '@/lib/toast';
import { onFinishWaiting } from '@/lib/waiting-recordings';

const EDGE = 16;
const FAB_BOTTOM = 16;

/** What the recorder is busy with outside the recording itself. `limitMs`: how long it may keep the app
 *  locked, so a native call that never answers can't leave the phone unusable. */
const WORK = {
  starting: { label: 'Starting…', limitMs: 30_000 },
  saving: { label: 'Saving…', limitMs: 120_000 },
  discarding: { label: 'Discarding…', limitMs: 30_000 },
} as const;
type Work = keyof typeof WORK;

export function CaptureHost({
  visible,
  pairing,
  onLockChange,
}: {
  /** Whether the open screen has the + button. The recorder doesn't care. */
  visible: boolean;
  /** The pairing screen is open. A cut-off recording is offered there too, at the top: it has to be
   *  finished or discarded before another Vault is taken (`lib/waiting-recordings.ts`). */
  pairing: boolean;
  /** True from the press that starts a recording until its memo is written. */
  onLockChange: (locked: boolean) => void;
}) {
  const tokens = useTokens();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const { avoid, bottom } = useKeyboardBar();
  const { saveText, saveImage, attachFiles, saveMemo } = useCapture();

  const [panel, setPanel] = useState<'arc' | 'compose' | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  // v0.31.13: from the tap until the picked files are captures. Copying a large video out of the
  // picker takes seconds, and a second picker over the first would lose one of them.
  const [attaching, setAttaching] = useState(false);
  // Starting asks for permissions first, and finishing is a native stop, file moves and a database
  // write. The recorder says neither "recording" nor "paused" through most of that, so the lock
  // follows this as well. The ref is what refuses a second tap in the same frame.
  const [work, setWork] = useState<Work | null>(null);
  const workRef = useRef<symbol | null>(null);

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

  const finishWaiting = useEffectEvent(async () => {
    await recorder.whenSettled();
    for (const { id } of listInterrupted()) await recorder.finishInterrupted(id);
    return !hasUnfinishedRecordings();
  });
  useEffect(() => onFinishWaiting(() => finishWaiting()), []);

  // `isRecording` goes FALSE while paused (audio-studio's reducer sets
  // `{isPaused: true, isRecording: false}`) — so neither boolean alone answers "is
  // a capture session open?".
  const inSession = recorder.isRecording || recorder.isPaused;
  const locked = inSession || work !== null;
  useEffect(() => onLockChange(locked), [locked, onLockChange]);

  const run = async (kind: Work, job: () => Promise<unknown>) => {
    if (workRef.current) return;
    const mine = Symbol(kind);
    workRef.current = mine;
    setWork(kind);
    try {
      await job();
    } finally {
      if (workRef.current === mine) {
        workRef.current = null;
        setWork(null);
      }
    }
  };
  useEffect(() => {
    if (!work) return;
    const t = setTimeout(() => {
      workRef.current = null;
      setWork(null);
    }, WORK[work].limitMs);
    return () => clearTimeout(t);
  }, [work]);

  const open = visible && !locked ? panel : null;
  const close = useCallback(() => {
    Keyboard.dismiss();
    setPanel(null);
  }, []);

  useEffect(() => {
    if (!locked && !open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (inSession) showToast('Stop or discard the recording first');
      else if (!locked) close();
      return true;
    });
    return () => sub.remove();
  }, [inSession, locked, open, close]);

  // v0.40 (user, 2026-12-24): one interrupted recording at a time, and nothing new is recorded until
  // it is decided (`beginRecording` refuses too).
  const micWaits = recorder.cardBusy !== null || blocksNewRecording(recorder.interrupted);
  const micWaitsFor = recorder.cardBusy !== null ? INTERRUPTED_BUSY_TOAST : INTERRUPTED_FIRST_TOAST;

  // v0.30.3: ask for notifications first while they're off (the user's rule:
  // first press and every press after while denied), so the "Transcribing"
  // notification this memo will trigger can actually show. Recording starts
  // whatever the answer — a refusal must never cost the capture.
  const begin = (start: () => Promise<unknown>) =>
    void run('starting', () =>
      askForNotificationsIfNeeded()
        .catch(() => undefined)
        .then(start),
    );

  const record = () => {
    close();
    if (micWaits) {
      showToast(micWaitsFor);
      return;
    }
    begin(() => recorder.start());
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
    const sent = draft;
    if (!sent.trim() || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    // The box keeps the text until it is stored: it is the only copy.
    void saveText(sent.trim())
      .then(
        () => {
          setDraft((now) => draftAfterSend(now, sent));
          showToast('Saved to your Vault');
        },
        () => showToast("Couldn't save that. Your text is still here, try again."),
      )
      .finally(() => {
        sendingRef.current = false;
        setSending(false);
      });
  };

  const cardShown = (visible || pairing) && !locked && !open && recorder.interrupted.length > 0;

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
        <View className="absolute" style={{ left: EDGE, right: EDGE, ...(pairing ? { top: insets.top + 16 } : { bottom: insets.bottom + 90 }) }}>
          {recorder.interrupted.slice(0, 1).map((r) => (
            <InterruptedRecordingCard
              key={r.id}
              durationMs={r.durationMs}
              canResume={r.canResume}
              busy={recorder.cardBusy === r.id}
              locked={recorder.cardBusy !== null && recorder.cardBusy !== r.id}
              onResume={() => begin(() => recorder.resumeInterrupted(r.id))}
              onFinish={() => void recorder.finishInterrupted(r.id)}
              onDiscard={() => void recorder.discardInterrupted(r.id)}
            />
          ))}
        </View>
      ) : null}

      {visible && !locked && open !== 'compose' ? (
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
            <ComposeBox text={draft} onChangeText={setDraft} onSend={send} sending={sending} />
          </Animated.View>
        </KeyboardAvoidingView>
      ) : null}

      {locked ? (
        <Animated.View
          entering={reduceMotion ? undefined : FadeIn.duration(180)}
          exiting={reduceMotion ? undefined : FadeOut.duration(160)}
          // Takes every touch, so nothing behind can move under a recording.
          onStartShouldSetResponder={() => true}
          accessibilityViewIsModal
          style={[StyleSheet.absoluteFill, { justifyContent: 'flex-end', backgroundColor: tokens.overlay }]}
        >
          <View style={{ paddingHorizontal: 12, paddingBottom: insets.bottom + 12 }}>
            {inSession ? (
              <RecordingStrip
                paused={recorder.isPaused}
                durationMs={recorder.durationMillis}
                amplitudes={recorder.amplitudes}
                busy={work !== null}
                onDiscard={() => void run('discarding', recorder.cancel)}
                onTogglePause={() => void (recorder.isPaused ? recorder.resume() : recorder.pause())}
                onFinish={() => void run('saving', recorder.stop)}
              />
            ) : work ? (
              <View
                className="flex-row items-center justify-center gap-3 border border-hairline-top bg-surface-floating"
                style={{ height: 62, borderRadius: RADIUS.xl }}
                accessibilityLiveRegion="polite"
              >
                <ActivityIndicator size="small" color={tokens.primary} />
                <Text variant="bodyStrong">{WORK[work].label}</Text>
              </View>
            ) : null}
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}
