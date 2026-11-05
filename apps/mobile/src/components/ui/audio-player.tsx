import { Ionicons } from '@expo/vector-icons'
import { useWindowDimensions } from 'react-native'
import { formatDuration } from '@tesseract/shared'

import { View, Text, Pressable } from '@/tw'
import { useTokens } from '@/hooks/use-tokens'
import { toggleMemo, useMemoPlayback, warmMemo } from '@/components/ui/memo-player'
import { digitRunMinWidth } from '@/lib/digit-width'

/**
 * v0.16.1: playback for a Voice Memo's kept AAC/M4A copy — the "listenable copy"
 * `useMemoRecorder` has been producing since v0.11 that, until now, nothing in
 * either app could actually play.
 *
 * `uri` is the local file path (`ensureAttachmentDownloaded`) — null while a memo
 * pulled from the desktop is still downloading, which renders the control disabled
 * rather than hiding it, so the row doesn't reflow when the file lands.
 *
 * `durationMs` is the stored column, not the decoder's — it's known immediately
 * (the recorder wrote it at capture) whereas the player's own `status.duration`
 * only exists once the file is loaded, and is 0 for a memo still downloading.
 * Live position comes from the player; total length comes from the column.
 *
 * v0.31.9: this control owns no player. It shows the app's one memo player
 * (`memo-player.ts`) for `memoId` and asks it to play. v0.31.1 had made each bubble's
 * player load its file only on Play, but expo-audio still built a native ExoPlayer and
 * a MediaSession for each mounted bubble (33 sessions on the test phone; Android's cap
 * is 100). A finger landing on Play warms the player (`onPressIn`), so most of the
 * decoder and audio-output start happens before the finger lifts.
 */
export function AudioPlayer({
  memoId,
  uri,
  durationMs,
}: {
  memoId: string
  uri: string | null
  durationMs: number | null
}) {
  const tokens = useTokens()
  const status = useMemoPlayback(memoId)
  const { fontScale } = useWindowDimensions()

  const durationS = durationMs != null ? durationMs / 1000 : null
  const total = formatDuration(durationMs)
  const playing = status.playing
  // Prefer the column; fall back to the decoder once it knows better (a memo
  // recorded before v0.16.1 has no stored duration at all).
  const totalSeconds = durationS ?? status.duration
  const elapsed = formatDuration(status.currentTime * 1000)
  const timeLabel = playing || status.currentTime > 0 ? `${elapsed} / ${total ?? '—'}` : (total ?? '—')
  const progress = totalSeconds > 0 ? Math.min(1, status.currentTime / totalSeconds) : 0

  return (
    <View className="flex-row items-center gap-2 mt-2">
      <Pressable
        onPressIn={() => warmMemo(memoId, uri, durationS)}
        onPress={() => void toggleMemo(memoId, uri, durationS)}
        disabled={!uri}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={playing ? 'Pause memo' : 'Play memo'}
        className={`items-center justify-center rounded-full ${uri ? 'bg-primary' : 'bg-muted'}`}
        style={{ width: 32, height: 32 }}
      >
        <Ionicons
          name={playing ? 'pause' : 'play'}
          size={16}
          color={uri ? tokens['primary-foreground'] : tokens['muted-foreground']}
          // `play` is a right-pointing triangle with visual weight on the left;
          // nudge it so it reads as centred in the circle.
          style={playing ? undefined : { marginLeft: 2 }}
        />
      </Pressable>

      {/* `input`, not `muted`: `muted` is close to both the Stream's warm bubble and the
          memo screen's card, and the rail disappeared into them. */}
      <View className="flex-1 h-1 rounded-full bg-input overflow-hidden">
        <View className="h-full rounded-full bg-primary" style={{ width: `${progress * 100}%` }} />
      </View>

      {/* A floor on the width, from the font's own metrics: without it Android can wrap the
          last digit out of sight (v0.30.3, `lib/digit-width.ts`). */}
      <Text
        className="text-muted-foreground text-[11px] shrink-0"
        style={{ minWidth: digitRunMinWidth(timeLabel, 11, fontScale) }}
      >
        {timeLabel}
      </Text>
    </View>
  )
}
