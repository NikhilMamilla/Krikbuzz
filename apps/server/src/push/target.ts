import { ECDH } from 'node:crypto';

// The endpoint of a subscription is an address this server will send requests to, and it comes from the client. Only the
// push services of the browsers are accepted, so nobody can point the server at another machine.
//   Chrome, Edge on Android, Opera, Samsung: fcm.googleapis.com. Firefox: updates.push.services.mozilla.com.
//   Safari: *.push.apple.com. Edge on Windows: *.notify.windows.com.
const PUSH_HOST = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

export function isPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' && PUSH_HOST.test(url.hostname);
}

// p256dh is a point on the P-256 curve (65 bytes, uncompressed), auth is 16 random bytes; both base64url. A key that
// passes here can always be used to encrypt a message.
export function areBrowserKeys(keys: { p256dh: string; auth: string }): boolean {
  const point = Buffer.from(keys.p256dh, 'base64url');
  if (point.length !== 65 || Buffer.from(keys.auth, 'base64url').length !== 16) return false;
  try {
    ECDH.convertKey(point, 'prime256v1');
    return true;
  } catch {
    return false;
  }
}
