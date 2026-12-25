import type { IncomingMessage } from 'node:http';

// The address the per-IP limits count. X-Forwarded-For starts with whatever the client sent, so its first entries prove
// nothing. The host's edge network sets CF-Connecting-IP itself and refuses a request that brings its own. Behind another
// proxy, the last X-Forwarded-For entry is the one that proxy added.
export function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  const header = (name: string) => String(req.headers[name] ?? '');
  const proxied = trustProxy ? header('cf-connecting-ip').trim() || header('x-forwarded-for').split(',').at(-1)!.trim() : '';
  return proxied || req.socket.remoteAddress || 'unknown';
}
