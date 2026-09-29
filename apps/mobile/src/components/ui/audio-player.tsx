import { useState } from 'react'
import { Ionicons } from '@expo/vector-icons'
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio'
import { formatDuration } from '@tesseract/shared'

import { View, Text, Pressable } from '@/tw'
import { useTokens } from '@/hooks/use-tokens'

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
 */
export function AudioPlayer({ uri, durationMs }: { uri: string | null; durationMs: number | null }) {
  const tokens = useTokens()
  // v0.31.1: created empty, and the file is loaded on the first Play. Loading on
  // mount prepared a decoder, an AudioTrack and a playback thread for every memo
  // bubble the Stream had rendered — 24 of each in one process on the test phone,
  // which then ran the transcription models beside them and was killed for memory.
  // `loadedUri` is what the player holds; a new `uri` (the file finished
  // downloading, or a different memo) is loaded on the next Play, not before.
  const player = useAudioPlayer(null)
  const status = useAudioPlayerStatus(player)
  const [loadedUri, setLoadedUri] = useState<string | null>(null)

  const total = formatDuration(durationMs)
  const playing = status.playing
  // Prefer the column; fall back to the decoder once it knows better (a memo
  // recorded before v0.16.1 has no stored duration at all).
  const totalSeconds = durationMs != null ? durationMs / 1000 : status.duration
  const elapsed = formatDuration(status.currentTime * 1000)
  const progress = totalSeconds > 0 ? Math.min(1, status.currentTime / totalSeconds) : 0

  const toggle = () => {
    if (!uri) return
    if (loadedUri !== uri) {
      player.replace({ uri })
      setLoadedUri(uri)
      player.play()
      return
    }
    if (playing) {
      player.pause()
      return
    }
    // Replay from the top once it has run out, instead of a dead button.
    //
    // SUSPECTED BUG, deliberately not changed here: `seekTo` is async and `play()`
    // is not, so play starts before the seek has necessarily landed — which could
    // be the very dead button this branch exists to fix. Awaiting it is the obvious
    // candidate fix, but that retimes playback on a path no one has ever exercised
    // on a device, so it is a hardware question, not a lint one. `void` keeps the
    // behaviour exactly as shipped and stops it being an unhandled rejection.
    // See docs/records/mobile_test.md § "The linter can see promises now" step 3.
    if (status.didJustFinish || (totalSeconds > 0 && status.currentTime >= totalSeconds - 0.05)) {
      void player.seekTo(0)
    }
    player.play()
  }

  return (
    <View className="flex-row items-center gap-2 mt-2">
      <Pressable
        onPress={toggle}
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

      <View className="flex-1 h-1 rounded-full bg-muted overflow-hidden">
        <View className="h-full rounded-full bg-primary" style={{ width: `${progress * 100}%` }} />
      </View>

      <Text className="text-muted-foreground text-[11px]">
        {playing || status.currentTime > 0 ? `${elapsed} / ${total ?? '—'}` : (total ?? '—')}
      </Text>
    </View>
  )
}
