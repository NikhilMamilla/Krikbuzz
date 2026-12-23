import { createECDH } from 'node:crypto';
import webpush from 'web-push';
import type { Config } from '../config';
import type { Logger } from '../sim/simulator';

export interface PushTarget { endpoint: string; keys: { p256dh: string; auth: string } }
// Resolves when the push service accepted the message; rejects otherwise, with `statusCode` when it answered.
export type PushSend = (target: PushTarget, payload: string) => Promise<unknown>;

const TTL_S = 120; // a wicket is old news after two minutes, so a phone that was off does not get it later
const TIMEOUT_MS = 5000;

type VapidConfig = Pick<Config, 'VAPID_PUBLIC_KEY' | 'VAPID_PRIVATE_KEY' | 'VAPID_SUBJECT'>;

// The two keys must belong together: a wrong pair would be accepted by the browser and refused at every send.
function isKeyPair(publicKey: string, privateKey: string): boolean {
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    return ecdh.getPublicKey('base64url') === publicKey;
  } catch {
    return false;
  }
}

// null turns the feature off: no keys, or keys that cannot work. The warning names variables, never values.
export function createPushSend(c: VapidConfig, log: Pick<Logger, 'warn'>): { publicKey: string; send: PushSend } | null {
  const { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: subject } = c;
  if (!publicKey && !privateKey) return null;
  if (!publicKey || !privateKey || !isKeyPair(publicKey, privateKey) || !/^(https:\/\/|mailto:)\S+$/.test(subject ?? '')) {
    log.warn({}, 'wicket notifications are off: VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be one key pair and VAPID_SUBJECT an https: or mailto: address');
    return null;
  }
  const vapidDetails = { subject: subject!, publicKey, privateKey };
  return { publicKey, send: (target, payload) => webpush.sendNotification(target, payload, { vapidDetails, TTL: TTL_S, timeout: TIMEOUT_MS, urgency: 'high' }) };
}
