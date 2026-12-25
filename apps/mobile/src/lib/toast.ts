import { Platform, ToastAndroid } from 'react-native'

/** How long an iPhone toast stays: Android's `ToastAndroid.LONG`. */
const IOS_TOAST_MS = 3500

let current: string | null = null
let timer: ReturnType<typeof setTimeout> | null = null
const listeners = new Set<() => void>()

function set(message: string | null): void {
  current = message
  listeners.forEach((listener) => {
    listener()
  })
}

/** v0.31.1: a short message that doesn't take layout space — Android's own toast.
 *  The mic-permission error used to render as a line inside the composer row and push
 *  its controls out of line (reported 2026-09-29). iOS has no toast of its own, so there
 *  `components/ui/toast-host.tsx` draws the message; the newest one replaces the last. */
export function showToast(message: string): void {
  if (Platform.OS === 'android') {
    ToastAndroid.show(message, ToastAndroid.LONG)
    return
  }
  if (Platform.OS !== 'ios') return
  if (timer !== null) clearTimeout(timer)
  set(message)
  timer = setTimeout(() => {
    timer = null
    set(null)
  }, IOS_TOAST_MS)
}

/** The message on screen now (iOS only; always null on Android). */
export function currentToast(): string | null {
  return current
}

export function subscribeToast(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
