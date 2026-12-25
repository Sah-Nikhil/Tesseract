import { useCallback, useSyncExternalStore } from 'react'
import { AudioStudioModule } from '@siteed/audio-studio'
import { createAudioPlayer, setAudioModeAsync, type AudioPlayer, type AudioStatus } from 'expo-audio'
import { Platform } from 'react-native'

import {
  IDLE_VIEW,
  keepPosition,
  mayWarm,
  positionToKeep,
  resumeFrom,
  tapAction,
  type MemoPlaybackView,
} from '@/lib/memo-playback'
import { nativeSessionOpen, type NativeRecorderStatus } from '@/lib/recorder-recovery'
import { showToast } from '@/lib/toast'
import { PLAY_WHILE_RECORDING_TOAST } from '@/lib/toast-messages'

/**
 * v0.31.9: the app's one memo player. Every memo control (the Stream's bubbles, the
 * memo screen) shows this player's state for its own memo and asks it to play; none
 * owns a native player. The rules are `lib/memo-playback.ts`; this file is the state
 * and the expo-audio calls.
 *
 * - Created on the first touch of any Play, never released: one ExoPlayer, one
 *   MediaSession, one playback thread for the app's life (was one per mounted bubble).
 * - One memo loaded at a time. Another memo's Play pauses this one and keeps its place
 *   (at most `KEPT_POSITIONS_MAX` paused memos keep theirs), so going back resumes.
 * - `warm` loads a memo when a finger lands on its Play, so the decoder and the audio
 *   output are mostly started before the finger lifts. Never while something plays.
 * - Backgrounding pauses and foregrounding resumes on expo-audio's own (the app calls
 *   `setAudioModeAsync` on iOS only, `routeToSpeaker`); a recording pauses playback
 *   (`pauseMemoPlayback`).
 */

let player: AudioPlayer | null = null
/** What the player holds, or null before the first load. */
let loaded: { memoId: string; uri: string } | null = null
let live: MemoPlaybackView & { finished: boolean } = { ...IDLE_VIEW, finished: false }
/** Where paused memos other than `loaded` were left (most recent last). */
const kept = new Map<string, number>()
/** Seconds to seek to before the next `play()` of the loaded memo (its kept place). */
let pendingSeek = 0

const listeners = new Map<string, Set<() => void>>()
/** One stable view object per memo, replaced only when that memo's view changes. */
const views = new Map<string, MemoPlaybackView>()

function viewFor(memoId: string): MemoPlaybackView {
  if (loaded?.memoId === memoId) {
    return { playing: live.playing, currentTime: live.currentTime, duration: live.duration }
  }
  const at = kept.get(memoId)
  return at === undefined ? IDLE_VIEW : { playing: false, currentTime: at, duration: 0 }
}

function changed(memoId: string): void {
  const next = viewFor(memoId)
  const prev = views.get(memoId)
  if (
    prev &&
    prev.playing === next.playing &&
    prev.currentTime === next.currentTime &&
    prev.duration === next.duration
  ) {
    return
  }
  views.set(memoId, next)
  listeners.get(memoId)?.forEach((listener) => {
    listener()
  })
}

function onStatus(status: AudioStatus): void {
  const id = loaded?.memoId
  if (!id) return
  live = {
    playing: status.playing,
    currentTime: status.currentTime,
    duration: status.duration,
    // `didJustFinish` is one update long; remember it until the next Play.
    finished: status.didJustFinish || (live.finished && !status.playing),
  }
  changed(id)
}

function ensurePlayer(): AudioPlayer {
  if (player) return player
  const created = createAudioPlayer(null, { updateInterval: 250 })
  created.addListener('playbackStatusUpdate', onStatus)
  player = created
  return created
}

/** Put `memoId` in the player, keeping the place of whatever was there. */
function load(memoId: string, uri: string, durationS: number | null): void {
  const p = ensurePlayer()
  const previous = loaded
  // The memo being loaded becomes "the one playing", not one of the kept few. Taken
  // out first, so keeping the previous memo's place can never push this one's out.
  let resumeAt = resumeFrom(kept.get(memoId), durationS)
  kept.delete(memoId)
  const before = new Set(kept.keys())
  if (previous) {
    if (live.playing) p.pause()
    const at = positionToKeep(p.currentTime, live.duration || null, live.finished)
    // Same memo, new file (it finished downloading): carry its place across.
    if (previous.memoId === memoId) resumeAt = at ?? 0
    else keepPosition(kept, previous.memoId, at)
  }
  p.replace({ uri })
  loaded = { memoId, uri }
  live = { playing: false, currentTime: resumeAt, duration: 0, finished: false }
  pendingSeek = resumeAt
  if (previous) changed(previous.memoId)
  changed(memoId)
  // A memo that lost its place to the cap shows its start again.
  before.forEach((id) => {
    if (!kept.has(id)) changed(id)
  })
}

/** A finger landed on this memo's Play. Start loading it if nothing is playing. */
export function warmMemo(memoId: string, uri: string | null, durationS: number | null): void {
  if (!uri) return
  const alreadyLoaded = loaded?.memoId === memoId && loaded.uri === uri
  if (!mayWarm({ playing: live.playing, alreadyLoaded })) return
  load(memoId, uri, durationS)
}

/**
 * iOS: play through the loudspeaker, also with the ring switch on silent. Without this the
 * session keeps iOS's default category (silenced by the switch) or, after a recording,
 * audio-studio's play-and-record one, which plays through the earpiece. False while a
 * recording is open, when nothing may play: the category change would cut its microphone off,
 * and so would expo-audio, which closes the whole app's audio session when a memo ends.
 */
async function routeToSpeaker(): Promise<boolean> {
  if (Platform.OS !== 'ios') return true
  try {
    if (nativeSessionOpen(AudioStudioModule.status() as NativeRecorderStatus)) {
      showToast(PLAY_WHILE_RECORDING_TOAST)
      return false
    }
    await setAudioModeAsync({ playsInSilentMode: true, allowsRecording: false, interruptionMode: 'doNotMix' })
  } catch {
    // Playing quietly beats not playing.
  }
  return true
}

/** expo-audio closes iOS's audio session 100 ms after a pause (`deactivateSession`). A recording
 *  started inside that time would be cut off, so it waits this long first. */
const IOS_SESSION_CLOSE_MS = 300

/** Play or pause this memo. */
export async function toggleMemo(memoId: string, uri: string | null, durationS: number | null): Promise<void> {
  if (!uri) return
  const isLoaded = loaded?.memoId === memoId && loaded.uri === uri
  const action = tapAction({
    loaded: isLoaded,
    playing: live.playing,
    finished: live.finished,
    currentTime: live.currentTime,
    durationS: live.duration || durationS,
  })
  const p = ensurePlayer()
  if (action === 'pause') {
    p.pause()
    return
  }
  if (action === 'switch') load(memoId, uri, durationS)
  if (action === 'replay') pendingSeek = 0
  // Awaited, so play starts from where the seek landed (v0.31.1 left this a suspected
  // bug: `seekTo` is async and `play()` is not, and replay-from-end could stay silent).
  if (action === 'replay' || pendingSeek > 0) await p.seekTo(pendingSeek)
  pendingSeek = 0
  if (!(await routeToSpeaker())) return
  live = { ...live, finished: false }
  p.play()
}

/**
 * v0.31.31 (ADR-0054): play this memo from `seconds` — a tapped transcript line. Loads it
 * if another memo is in the player (that one keeps its place, as with Play), seeks, then
 * plays, awaiting the seek for the reason `toggleMemo` gives.
 */
export async function playMemoFrom(
  memoId: string,
  uri: string | null,
  durationS: number | null,
  seconds: number,
): Promise<void> {
  if (!uri) return
  const p = ensurePlayer()
  if (!(loaded?.memoId === memoId && loaded.uri === uri)) load(memoId, uri, durationS)
  const at = Math.max(0, seconds)
  pendingSeek = 0
  await p.seekTo(at)
  if (!(await routeToSpeaker())) return
  live = { ...live, currentTime: at, finished: false }
  changed(memoId)
  p.play()
}

/** Stop any memo playing (a recording is starting). Keeps its place. */
export async function pauseMemoPlayback(): Promise<void> {
  if (!player || !live.playing) return
  player.pause()
  if (Platform.OS === 'ios') await new Promise<void>((resolve) => setTimeout(resolve, IOS_SESSION_CLOSE_MS))
}

function subscribe(memoId: string, listener: () => void): () => void {
  let set = listeners.get(memoId)
  if (!set) {
    set = new Set()
    listeners.set(memoId, set)
  }
  set.add(listener)
  return () => {
    set.delete(listener)
    if (set.size === 0) {
      listeners.delete(memoId)
      // Nothing shows this memo any more; its cached view can go (kept places stay).
      views.delete(memoId)
    }
  }
}

function snapshot(memoId: string): MemoPlaybackView {
  let view = views.get(memoId)
  if (!view) {
    view = viewFor(memoId)
    views.set(memoId, view)
  }
  return view
}

/** This memo's playback state. Re-renders only when this memo's state changes. */
export function useMemoPlayback(memoId: string): MemoPlaybackView {
  const sub = useCallback((listener: () => void) => subscribe(memoId, listener), [memoId])
  const get = useCallback(() => snapshot(memoId), [memoId])
  return useSyncExternalStore(sub, get, get)
}
