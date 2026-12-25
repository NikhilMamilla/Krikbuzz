import { wsMessageSchema } from '@krikbuzz/shared';
import { backoffDelay, HELLO_TIMEOUT_MS, LONG_HIDDEN_MS, SILENT_MS, type Connection } from './live';

type RoomMessage = ReturnType<typeof wsMessageSchema.parse>;

// A live-only socket for the room's ephemeral messages (prediction windows, leaderboard). It keeps no ball history, so
// there is nothing to replay: whenever it (re)opens, the caller refetches its state over HTTP (D36).
export function openRoomSocket(
  matchId: string,
  handlers: { onMessage(m: RoomMessage): void; onOpen(): void; onStatus(c: Connection): void },
): () => void {
  let ws: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let hiddenAt: number | null = null;
  let failures = 0;
  let stopped = false;

  // Lets go of the socket at once: the close event of a dead connection can take minutes.
  const drop = () => {
    clearTimeout(silence);
    const s = ws;
    ws = undefined;
    s?.close();
  };
  const connect = () => {
    if (stopped || !navigator.onLine) return;
    const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}`);
    ws = socket;
    let opened = false;
    const lost = () => {
      drop();
      if (!opened) failures++;
      retry();
    };
    const listen = (ms: number) => {
      clearTimeout(silence);
      silence = setTimeout(lost, ms);
    };
    listen(HELLO_TIMEOUT_MS);
    socket.onmessage = (ev) => {
      if (socket !== ws) return;
      listen(SILENT_MS);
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
      if (socket === ws && !stopped) lost();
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
    drop();
    handlers.onStatus('offline');
  };
  const onOnline = () => {
    clearTimeout(timer);
    failures = 0;
    handlers.onStatus('reconnecting');
    drop();
    connect();
  };
  // Browsers freeze background tabs, so after a long time there the old socket cannot be trusted.
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') {
      hiddenAt = Date.now();
      return;
    }
    const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
    hiddenAt = null;
    if (away >= LONG_HIDDEN_MS && navigator.onLine) onOnline();
  };

  window.addEventListener('offline', onOffline);
  window.addEventListener('online', onOnline);
  document.addEventListener('visibilitychange', onVisibility);
  if (navigator.onLine) connect();
  else handlers.onStatus('offline');
  return () => {
    stopped = true;
    clearTimeout(timer);
    window.removeEventListener('offline', onOffline);
    window.removeEventListener('online', onOnline);
    document.removeEventListener('visibilitychange', onVisibility);
    drop();
  };
}
