import { Platform, ToastAndroid } from 'react-native'

/** v0.31.1: a short message that doesn't take layout space — Android's own toast.
 *  The mic-permission error used to render as a line inside the composer row and push
 *  its controls out of line (reported 2026-09-29). iOS is parked (WHATS_LEFT), so it is
 *  a no-op there rather than a second implementation. */
export function showToast(message: string): void {
  if (Platform.OS === 'android') ToastAndroid.show(message, ToastAndroid.LONG)
}
