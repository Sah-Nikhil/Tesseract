import { Linking, PermissionsAndroid, Platform } from 'react-native';

/**
 * v0.30.3 — asking for the notification permission, which the app never did.
 *
 * Since Android 13 (API 33) `POST_NOTIFICATIONS` is a runtime permission: declaring it
 * in the manifest is not enough, the app has to ask, the way the recorder asks for the
 * mic. Nothing here ever asked, so on every Android 13+ phone the transcription queue's
 * foreground-service notification ("Transcribing a voice memo", ADR-0041) was dropped
 * by the OS. The service still ran, so memos still transcribed, but the one sign that it
 * was running never appeared. Found 2026-09-24 on an Android 16 phone:
 * `POST_NOTIFICATIONS: granted=false`, `numEnqueuedByApp=2, numPostedByApp=0`. Granted
 * by hand, the same notification showed at once.
 *
 * When it is asked is the user's call: on the first mic press (and every press after
 * while it is denied), and when the Whisper model is downloaded — the two moments someone
 * is setting up or starting on-device transcription, which is the only thing that posts
 * this notification. Settings → Transcription queue offers it again while it is off.
 */

/** `granted`; `ask` (a request can still show the popup); `blocked` (Android will not
 *  show it again after two refusals, so only the system settings page can change it). */
export type NotificationAccess = 'granted' | 'ask' | 'blocked';

/** React Query key for `notificationAccess()`, polled by Settings. */
export const NOTIFICATION_ACCESS_KEY = ['notification-access'] as const;

/** Pure: what one `PermissionsAndroid.request` result means for the next step. */
export function accessFromRequestResult(result: string): NotificationAccess {
  if (result === 'granted') return 'granted';
  if (result === 'never_ask_again') return 'blocked';
  return 'ask';
}

/** Pure: whether this OS version needs the runtime request at all. */
export function needsRuntimeRequest(os: string, apiLevel: number): boolean {
  return os === 'android' && apiLevel >= 33;
}

function runtimeRequestNeeded(): boolean {
  return needsRuntimeRequest(Platform.OS, Number(Platform.Version));
}

/** The current state, without asking. `blocked` cannot be told apart from `ask`
 *  without requesting, so an unrequested denial reads as `ask`. */
export async function notificationAccess(): Promise<Exclude<NotificationAccess, 'blocked'>> {
  if (!runtimeRequestNeeded()) return 'granted';
  const ok = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  return ok ? 'granted' : 'ask';
}

/** Shows Android's Allow / Don't allow popup (unless Android has stopped showing it). */
export async function requestNotificationAccess(): Promise<NotificationAccess> {
  if (!runtimeRequestNeeded()) return 'granted';
  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  return accessFromRequestResult(result);
}

/**
 * Ask if not granted; a no-op once it is. The user's rule (2026-09-24): asked on every
 * mic press while it is denied, and when Whisper is downloaded. Android caps this by
 * itself: after two "Don't allow"s it stops showing the popup and `request` returns
 * `never_ask_again` at once, so a denied user is not nagged forever. From then on only
 * the system settings page can change it, which Settings → Transcription queue links to.
 */
export async function askForNotificationsIfNeeded(): Promise<NotificationAccess> {
  if ((await notificationAccess()) === 'granted') return 'granted';
  return requestNotificationAccess();
}

/** Where to send someone once Android has stopped showing the popup. */
export function openAppNotificationSettings(): void {
  void Linking.openSettings();
}
