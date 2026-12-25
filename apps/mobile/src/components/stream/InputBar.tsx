import { useState } from 'react';
import { Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useAnimatedStyle, useDerivedValue, withTiming } from 'react-native-reanimated';
import { formatDuration } from '@tesseract/shared';

import { View, Text, TextInput, useCSSVariable } from '@/tw';
import { Animated } from '@/tw/animated';
import { PressableSurface, hitSlopFor } from '@/components/ui/pressable-surface';
import { RADIUS } from '@/components/ui/surface';
import { useTokens } from '@/hooks/use-tokens';
import { cn } from '@/lib/cn';
import { glow, withAlpha } from '@/lib/color';
import { useMemoRecorder } from '@/hooks/useMemoRecorder';
import { ATTACH_MAX_FILES } from '@/lib/attach-files';
import { InterruptedRecordingCard } from './InterruptedRecordingCard';
import { askForNotificationsIfNeeded } from '@/lib/notifications';
import { blocksNewRecording, INTERRUPTED_BUSY_TOAST, INTERRUPTED_FIRST_TOAST } from '@/lib/recording-interrupt';
import { textSelectionColors } from '@/lib/text-selection';
import { showToast } from '@/lib/toast';
import { CAMERA_BLOCKED_TOAST } from '@/lib/toast-messages';

export interface InputBarHandlers {
  onSendText: (text: string) => void;
  /** The camera's photo. */
  onPickImage: (uri: string, mimeType: string) => void;
  /** v0.31.13: the Attach button. The screen opens the system file picker and turns
   *  every picked file into a capture through the share drain; resolves when done. */
  onAttachFiles: () => Promise<void>;
  // v0.12 §5.2: wavPath is the raw 16kHz WAV the pipeline transcribes — discarded
  // once whisper.rn has run, kept only transiently (see useMemoRecorder's own note).
  onVoiceMemoRecorded: (
    localAudioPath: string,
    wavPath: string,
    durationMs: number,
    recordedAt?: number,
    ids?: { objectId: string; attachmentId: string },
  ) => Promise<void>;
}

/** Bars in the live meter. The recorder keeps the last 64 buckets (~6.4s at
 *  100ms/bucket); this many fits the strip without each bar going sub-pixel. */
const METER_BARS = 26;
const METER_HEIGHT = 22;

/** The composer's one height, in dp: the text pill's `minHeight`, and the size of
 *  every control slot beside it.
 *
 *  v0.30.4: the row is `items-end` so the controls stay on the pill's last line as
 *  it grows to four. Bottom alignment only equals centring when every box is the
 *  same height — and they were not: camera and gallery were `h-9` (31.5dp, because
 *  NativeWind's rem is 14px here), the mic disc 38dp, the pill 44dp. Measured on the
 *  phone, the camera sat 14px below the pill's centre and the mic 7px. Each control
 *  now fills a `COMPOSER_H` slot and draws whatever it draws centred inside it. */
const COMPOSER_H = 44;
/** The round Send / Record disc drawn inside its slot. */
const DISC = 38;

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

// v0.11 D7: text/camera/mic capture, all offline-capable — nothing here blocks on
// connectivity, the sync engine's push loop uploads whenever the desktop is next
// reachable (ADR-0009: capture never depends on the laptop being on).
export function InputBar({ onSendText, onPickImage, onAttachFiles, onVoiceMemoRecorded }: InputBarHandlers) {
  const [text, setText] = useState('');
  // v0.31.13: from the tap until the picked files are captures. Copying a large video
  // out of the picker takes seconds, and a dimmed button says the tap was taken.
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
      onVoiceMemoRecorded(memo.localAudioPath, memo.wavPath, memo.durationMs, memo.recordedAt, {
        objectId: memo.objectId,
        attachmentId: memo.attachmentId,
      }),
  });
  const tokens = useTokens();
  const iconColor = useCSSVariable('--muted-foreground');
  const primaryColor = useCSSVariable('--primary');
  const dangerColor = useCSSVariable('--destructive');
  // From the hex token, not `primaryColor`: `withAlpha` needs a hex string.
  const selection = textSelectionColors(tokens.primary);

  // `isRecording` goes FALSE while paused (audio-studio's reducer sets
  // `{isPaused: true, isRecording: false}`) — so neither boolean alone answers "is
  // a capture session open?". Reading only `isRecording` is what would make the
  // paused strip fall back to the idle mic button and start a *second* recording.
  const inSession = recorder.isRecording || recorder.isPaused;

  const send = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    onSendText(trimmed);
    setText('');
  };

  const pickFromCamera = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      // iOS asks once, ever; after a refusal the button would do nothing, silently.
      if (Platform.OS === 'ios') showToast(CAMERA_BLOCKED_TOAST);
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ quality: 0.8 });
    const asset = result.assets?.[0];
    if (asset) onPickImage(asset.uri, asset.mimeType ?? 'image/jpeg');
  };

  // v0.31.13: replaces the gallery button. Android's file picker needs no permission,
  // offers photos, PDFs, videos and audio in one place, and takes several at once.
  const attach = async () => {
    if (attaching) return;
    setAttaching(true);
    try {
      // The file picker is this app's own Android module. iOS gets its photo picker, which
      // needs no permission; `Compatible` turns HEIC into the JPEG the desktop can show.
      if (Platform.OS === 'ios') {
        const result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsMultipleSelection: true,
          selectionLimit: ATTACH_MAX_FILES,
          quality: 0.8,
          preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
        });
        for (const asset of result.assets ?? []) onPickImage(asset.uri, asset.mimeType ?? 'image/jpeg');
        return;
      }
      await onAttachFiles();
    } finally {
      setAttaching(false);
    }
  };

  const finish = async () => {
    if (finalizing) return;
    setFinalizing(true);
    try {
      // `stop` un-pauses itself (see useMemoRecorder), so this is the same call
      // whether the strip was running or paused when the user hit it.
      // v0.37 fix round 1: the recorder writes the memo itself (`onMemo`), before it forgets
      // the recording.
      await recorder.stop();
    } finally {
      setFinalizing(false);
    }
  };

  const discard = async () => {
    if (finalizing) return;
    setFinalizing(true);
    try {
      await recorder.cancel();
    } finally {
      setFinalizing(false);
    }
  };

  const togglePause = async () => {
    if (recorder.isPaused) await recorder.resume();
    else await recorder.pause();
  };

  // v0.19.2: while recording, the whole bar becomes a transport — elapsed time, a
  // live meter, pause/resume and stop. Pause is the point: an interruption
  // mid-memo used to force stop-and-restart, which produced two Objects for one
  // thought. Discard (X) is here too, because a recorder you can pause needs a way
  // out that isn't "save a memo you didn't want".
  if (inSession) {
    return (
      <View
        className="flex-row items-center gap-2 border-t border-hairline-top bg-surface-floating px-3 py-2"
        // The whole strip dims while the recording is being written to disk, so the
        // controls visibly stop accepting taps rather than silently ignoring them.
        style={{ opacity: finalizing ? 0.5 : 1 }}
      >
        <PressableSurface
          onPress={() => void discard()}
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
            borderColor: recorder.isPaused
              ? tokens['hairline-top']
              : withAlpha(tokens.primary, 0.4),
            boxShadow: recorder.isPaused ? undefined : glow(tokens['glow-primary'], 0.3, 24),
          }}
        >
          <Text
            className="text-[15px] font-semibold text-foreground"
            // Tabular figures so the digits don't jitter the meter sideways once
            // per second. `minWidth` covers the 0:00 → 10:00 jump.
            style={{ minWidth: 44, fontVariant: ['tabular-nums'] }}
          >
            {formatDuration(recorder.durationMillis) ?? '0:00'}
          </Text>
          <LevelMeter amplitudes={recorder.amplitudes} muted={recorder.isPaused} />
        </View>

        <PressableSurface
          onPress={() => void togglePause()}
          disabled={finalizing}
          scaleTo={0.88}
          hitSlop={hitSlopFor(COMPOSER_H)}
          className="h-[44px] w-[44px] items-center justify-center"
          accessibilityLabel={recorder.isPaused ? 'Resume recording' : 'Pause recording'}
        >
          <Ionicons
            name={recorder.isPaused ? 'play-circle' : 'pause-circle'}
            size={30}
            color={primaryColor}
          />
        </PressableSurface>
        <PressableSurface
          onPress={() => void finish()}
          disabled={finalizing}
          scaleTo={0.88}
          hitSlop={hitSlopFor(COMPOSER_H)}
          className="h-[44px] w-[44px] items-center justify-center"
          accessibilityLabel="Finish recording"
        >
          <Ionicons name="stop-circle" size={30} color={dangerColor} />
        </PressableSurface>
      </View>
    );
  }

  // v0.37 (ADR-0058, 2026-12-12): recordings the app was killed in wait here, paused, until
  // the user resumes, finishes or discards them. Never during a recording (the strip above
  // replaces this whole bar then). v0.40 (user, 2026-12-24): one at a time, and the mic starts
  // nothing new until it is decided (`beginRecording` refuses too).
  const micWaits = recorder.cardBusy !== null || blocksNewRecording(recorder.interrupted);
  const micWaitsFor = recorder.cardBusy !== null ? INTERRUPTED_BUSY_TOAST : INTERRUPTED_FIRST_TOAST;
  const interruptedCards =
    recorder.interrupted.length > 0 ? (
      <View className="gap-2 border-t border-hairline-top bg-surface-floating px-3 pt-2">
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
    ) : null;

  return (
    <>
    {interruptedCards}
    {/* The bar is a raised surface, never `bg-background`. Original reason (v0.19.2)
    // still holds: `--border` in dark is #201e18 on a #111111 ground — a divider you
    // genuinely cannot see — so a composer separated only by that hairline read as an
    // unbounded continuation of the list.
    //
    // v0.24 replaces `bg-card` + `border-border` with `bg-surface-floating` +
    // `border-hairline-top`: same intent, now with tokens that exist for the job.
    // The pill inside no longer uses `border-input` either — the whole app's fields
    // take the lit top edge instead, so a field looks like every other raised thing
    // rather than like the one control with a grey outline. */}
    <View
      className={cn(
        'flex-row items-end gap-1 bg-surface-floating px-3 py-2',
        // v0.37: under the interrupted-recording cards, which carry the top edge.
        !interruptedCards && 'border-t border-hairline-top',
      )}
    >
      <PressableSurface
        onPress={() => void pickFromCamera()}
        scaleTo={0.88}
        hitSlop={hitSlopFor(COMPOSER_H)}
        className="h-[44px] w-[44px] items-center justify-center"
        accessibilityLabel="Take photo"
      >
        <Ionicons name="camera-outline" size={22} color={iconColor} />
      </PressableSurface>
      <PressableSurface
        onPress={() => void attach()}
        disabled={attaching}
        scaleTo={0.88}
        hitSlop={hitSlopFor(COMPOSER_H)}
        className="h-[44px] w-[44px] items-center justify-center"
        style={{ opacity: attaching ? 0.5 : 1 }}
        accessibilityLabel={Platform.OS === 'ios' ? 'Attach photos' : 'Attach files'}
      >
        {/* The paperclip is a thin diagonal, so it is drawn a size up to weigh the
            same as the camera beside it. */}
        <Ionicons name="attach-outline" size={24} color={iconColor} />
      </PressableSurface>
      {/* The pill is a wrapper View, and the TextInput inside carries NO vertical
          padding. On Android the caret is drawn over the full line box *including*
          font padding, so a `py-2` directly on a multiline TextInput makes a caret
          taller than the pill's inner height — it ran edge to edge and looked
          sheared off. `includeFontPadding: false` shrinks that box to the glyphs
          and the wrapper's own padding then guarantees clearance above and below.
          `minHeight` keeps the empty composer from collapsing to one cramped line;
          `maxHeight` caps growth at ~4 lines before the input scrolls itself. */}
      <View
        className="flex-1 justify-center bg-surface-raised px-4"
        style={{
          minHeight: COMPOSER_H,
          maxHeight: 120,
          borderRadius: RADIUS.xl,
          borderWidth: 1,
          borderColor: tokens['hairline-top'],
        }}
      >
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Capture a thought…"
          placeholderTextColor={iconColor}
          className="text-foreground"
          style={{
            paddingTop: 8,
            paddingBottom: 8,
            paddingHorizontal: 0,
            fontSize: 15,
            lineHeight: 20,
            includeFontPadding: false,
            textAlignVertical: 'center',
          }}
          multiline
          // Android draws the caret and selection handles in a system accent
          // (a stock teal) unless told otherwise — the one bit of chrome in this
          // bar that was off-palette. v0.31.17: the highlight is a translucent cream,
          // not the solid one that hid selected text (`lib/text-selection.ts`).
          cursorColor={selection.cursorColor}
          selectionHandleColor={selection.selectionHandleColor}
          selectionColor={selection.selectionColor}
        />
      </View>
      {/* THE one cream fill in the app's chrome, and the clearest illustration of
          ADR-0036's accent rule: a 38px disc is small enough that full-brightness
          cream reads as a lit button, where the same fill across a full-width bar
          would dominate the screen. It also glows, because it is the action the
          whole screen exists for. */}
      {/* The pressable is the 44dp slot; the disc is drawn inside it. The glow is a
          `boxShadow`, never `elevation`: elevation casts from the view's outline, and
          on the phone that stayed a rectangle — a pale square behind the disc, which
          v0.30.4's numeric radius did not cure (v0.30.10, see `glow`). */}
      {text.trim() ? (
        <PressableSurface
          onPress={send}
          scaleTo={0.88}
          hitSlop={hitSlopFor(COMPOSER_H)}
          className="h-[44px] w-[44px] items-center justify-center"
          accessibilityLabel="Send"
        >
          <View
            className="items-center justify-center bg-primary"
            style={{
              width: DISC,
              height: DISC,
              borderRadius: DISC / 2,
              boxShadow: glow(tokens['glow-primary'], 0.4, 20),
            }}
          >
            <Ionicons name="arrow-up" size={20} color={tokens['primary-foreground']} />
          </View>
        </PressableSurface>
      ) : (
        <PressableSurface
          // v0.30.3: ask for notifications first while they're off (the user's rule:
          // first press and every press after while denied), so the "Transcribing"
          // notification this memo will trigger can actually show. Recording starts
          // whatever the answer — a refusal must never cost the capture.
          onPress={() => {
            if (micWaits) {
              showToast(micWaitsFor);
              return;
            }
            void askForNotificationsIfNeeded()
              .catch(() => undefined)
              .then(() => recorder.start());
          }}
          scaleTo={0.88}
          hitSlop={hitSlopFor(COMPOSER_H)}
          className="h-[44px] w-[44px] items-center justify-center"
          style={{ opacity: micWaits ? 0.5 : 1 }}
          accessibilityLabel={micWaits ? `Record voice memo. ${micWaitsFor}` : 'Record voice memo'}
        >
          <View
            className="items-center justify-center bg-surface-raised"
            style={{
              width: DISC,
              height: DISC,
              borderRadius: DISC / 2,
              borderWidth: 1,
              borderColor: tokens['hairline-top'],
            }}
          >
            <Ionicons name="mic" size={20} color={primaryColor} />
          </View>
        </PressableSurface>
      )}
      {/* v0.31.1: recorder errors are toasts now (`useMemoRecorder`'s `fail`); a line
          here sat inside the composer row and pushed its controls out of line. */}
    </View>
    </>
  );
}
