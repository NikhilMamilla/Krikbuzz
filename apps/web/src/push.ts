import { PATHS, pushKeySchema } from '@krikbuzz/shared';
import { ApiError, api } from './api';

// Wicket notifications in this browser. The browser holds the subscription, the server a copy; these functions keep the
// two in step. Nothing here asks for permission except turnOn(), which only a button calls.

export const pushSupported = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

// Safari on iPhone and iPad offers notifications only to an app opened from the home screen.
export const needsHomeScreen = (userAgent: string, supported: boolean): boolean => !supported && /iPhone|iPad|iPod/.test(userAgent);

export const serverKey = async (): Promise<string | null> => pushKeySchema.parse(await api(PATHS.pushKey)).publicKey;

const toBase64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const manager = async () => (await navigator.serviceWorker.ready).pushManager;
const save = (sub: PushSubscription) => api(PATHS.pushSubscribe, { body: sub.toJSON() });

// On when this browser is subscribed with the server's present key. The server is told again: it may have dropped the row,
// or somebody else is logged in now.
export async function restore(key: string): Promise<boolean> {
  const sub = await (await manager()).getSubscription();
  if (!sub) return false;
  const used = sub.options.applicationServerKey;
  if (Notification.permission !== 'granted' || (used && toBase64url(used) !== key)) {
    await sub.unsubscribe();
    return false;
  }
  await save(sub);
  return true;
}

export type TurnOn = 'on' | 'denied' | 'dismissed';

export async function turnOn(key: string): Promise<TurnOn> {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'dismissed';
  let sub: PushSubscription;
  try {
    sub = await (await manager()).subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch {
    throw new ApiError(0, 'PUSH_SERVICE', 'This browser could not reach its notification service. Try again, or use another browser.');
  }
  try {
    await save(sub);
  } catch (err) {
    await sub.unsubscribe().catch(() => false); // not half on: the switch would say on and nothing would arrive
    throw err;
  }
  return 'on';
}

// The browser first: after that nothing can arrive, whatever happens to the request.
export async function turnOff(): Promise<void> {
  const sub = await (await manager()).getSubscription();
  if (!sub) return;
  await sub.unsubscribe();
  await api(PATHS.pushSubscribe, { method: 'DELETE', body: { endpoint: sub.endpoint } }).catch(() => undefined); // else removed at the next send
}

export async function sendTest(): Promise<void> {
  const sub = await (await manager()).getSubscription();
  if (!sub) throw new ApiError(404, 'SUBSCRIPTION_NOT_FOUND', 'This browser is no longer subscribed. Turn wicket alerts on again.');
  await api(PATHS.pushTest, { body: { endpoint: sub.endpoint } });
}

// Called on logout. The server drops its copy when the push service answers that the subscription is gone.
export async function forgetBrowser(): Promise<void> {
  if (!pushSupported()) return;
  const sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
  await sub?.unsubscribe();
}
