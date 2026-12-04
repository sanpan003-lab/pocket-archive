// Web Push in the browser / home-screen app (2.15.0). On iPhone it only works from the app added to the Home Screen
// (iOS 16.4+), and the permission question must come from a tap. No Firebase: the server holds the VAPID keys.
import { isNative } from './platform';
import { getPushInfo, subscribePush, unsubscribePush } from './api';
import { isIos, isStandalone } from './passkeys';

export const pushSupported = () => !isNative && typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** Why notifications can't be turned on right now, or '' when they can */
export function pushBlocker() {
  if (isNative) return 'The Android app has its own notifications.';
  if (isIos() && !isStandalone()) return 'On iPhone, add Pocket Archive to your Home Screen first (Share → Add to Home Screen), then open it from there.';
  if (!pushSupported()) return isIos() ? 'This needs iOS 16.4 or newer.' : 'This browser doesn’t support notifications.';
  if (!window.isSecureContext) return 'Notifications need the secure (https) address.';
  if (typeof Notification !== 'undefined' && Notification.permission === 'denied') return 'Notifications are blocked for this app. Turn them on in the phone’s Settings → Notifications → Pocket Archive.';
  return '';
}

const b64ToBytes = b64 => {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
};

export async function currentSubscription() {
  if (!pushSupported()) return null;
  try { const reg = await navigator.serviceWorker.ready; return await reg.pushManager.getSubscription(); } catch { return null; }
}

/** Ask permission (call from a tap), subscribe and tell the server */
export async function enablePush() {
  const blocked = pushBlocker();
  if (blocked) throw new Error(blocked);
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error('Notifications weren’t allowed. You can change that in the phone’s Settings.');
  const { publicKey } = await getPushInfo();
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  await subscribePush(sub.toJSON());
  return sub;
}

export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  try { await unsubscribePush(sub.endpoint); } catch { /* server forgets it on the next failed send */ }
  try { await sub.unsubscribe(); } catch { /* ignore */ }
}
