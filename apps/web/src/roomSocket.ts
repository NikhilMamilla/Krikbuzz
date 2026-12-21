import { wsMessageSchema } from '@krikbuzz/shared';
import { backoffDelay, type Connection } from './live';

type RoomMessage = ReturnType<typeof wsMessageSchema.parse>;

// A live-only socket for the room's ephemeral messages (prediction windows, leaderboard). It keeps no ball history, so
// there is nothing to replay: whenever it (re)opens, the caller refetches its state over HTTP (D36).
export function openRoomSocket(
  matchId: string,
  handlers: { onMessage(m: RoomMessage): void; onOpen(): void; onStatus(c: Connection): void },
): () => void {
  let ws: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let stopped = false;

  const connect = () => {
    if (stopped || !navigator.onLine) return;
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}`);
    ws = socket;
    let opened = false;
    socket.onmessage = (ev) => {
      if (socket !== ws) return;
      let msg: RoomMessage;
      try {
        msg = wsMessageSchema.parse(JSON.parse(String(ev.data)));
      } catch {
        return;
      }
      if (msg.type === 'hello') {
        opened = true;
        failures = 0;
        handlers.onStatus('live');
        handlers.onOpen();
      } else {
        handlers.onMessage(msg);
      }
    };
    socket.onclose = () => {
      if (socket !== ws || stopped) return;
      ws = undefined;
      if (!opened) failures++;
      retry();
    };
    socket.onerror = () => undefined;
  };

  const retry = () => {
    if (stopped) return;
    if (!navigator.onLine) return handlers.onStatus('offline');
    handlers.onStatus('reconnecting');
    clearTimeout(timer);
    timer = setTimeout(connect, backoffDelay(Math.max(0, failures - 1)));
  };
  const onOffline = () => {
    clearTimeout(timer);
    const s = ws;
    ws = undefined;
    s?.close();
    handlers.onStatus('offline');
  };
  const onOnline = () => {
    failures = 0;
    handlers.onStatus('reconnecting');
    connect();
  };

  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  if (navigator.onLine) connect();
  else handlers.onStatus('offline');
  return () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
    const s = ws;
    ws = undefined;
    s?.close();
  };
}
