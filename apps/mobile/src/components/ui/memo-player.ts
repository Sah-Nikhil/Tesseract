import { useCallback, useSyncExternalStore } from 'react'
import { createAudioPlayer, type AudioPlayer, type AudioStatus } from 'expo-audio'

import {
  IDLE_VIEW,
  keepPosition,
  mayWarm,
  positionToKeep,
  resumeFrom,
  tapAction,
  type MemoPlaybackView,
} from '@/lib/memo-playback'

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
 * - Backgrounding pauses and foregrounding resumes on expo-audio's own (the app never
 *   calls `setAudioModeAsync`); a recording pauses playback (`pauseMemoPlayback`).
 */

let player: AudioPlayer | null = null
/** What the player holds, or null before the first load. */
let loaded: { memoId: string; uri: string } | null = null
let live: MemoPlaybackView & { finished: boolean } = { ...IDLE_VIEW, finished: false }
/** Where paused memos other than `loaded` were left (most recent last). */
const kept = new Map<string, number>()
/** Seconds to seek to before the next `play()` of the loaded memo (its kept place). */
let pendingSeek = 0
/** v0.45.1: counts the requests to play or pause. A Play waiting for its seek starts only if it is still
 *  the last one, so it can't start the speaker after a recording began. */
let request = 0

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
  const mine = ++request
  if (action === 'pause') {
    p.pause()
    return
  }
  if (action === 'switch') load(memoId, uri, durationS)
  if (action === 'replay') pendingSeek = 0
  // Awaited, so play starts from where the seek landed (v0.31.1 left this a suspected
  // bug: `seekTo` is async and `play()` is not, and replay-from-end could stay silent).
  if (action === 'replay' || pendingSeek > 0) await p.seekTo(pendingSeek)
  if (mine !== request) return
  pendingSeek = 0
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
  const mine = ++request
  pendingSeek = 0
  await p.seekTo(at)
  if (mine !== request) return
  live = { ...live, currentTime: at, finished: false }
  changed(memoId)
  p.play()
}

/** Stop any memo playing (a recording is starting). Keeps its place. */
export function pauseMemoPlayback(): void {
  request += 1
  // Whatever the last status said: it is up to 250 ms old.
  if (player && loaded) player.pause()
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
