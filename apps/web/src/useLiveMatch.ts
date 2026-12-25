import { useCallback, useEffect, useState } from 'react';
import { ballsResponseSchema, matchDetailSchema, summariesResponseSchema, wsMessageSchema, type Ball } from '@krikbuzz/shared';
import { ApiError, api, isUnreachable, isWaking } from './api';
import {
  FIRST_LOAD_BALLS_WS,
  HELLO_TIMEOUT_MS,
  LONG_HIDDEN_MS,
  OFFLINE_RETRY_MS,
  POLL_AFTER_FAILURES,
  SILENT_MS,
  WAKE_GIVE_UP_MS,
  WAKE_RETRY_MS,
  applyCommentary,
  backoffDelay,
  ballStep,
  mergeBalls,
  newerSummary,
  pollDelay,
  socketUrl,
  type Connection,
  type Summary,
} from './live';

type Match = ReturnType<typeof matchDetailSchema.parse>;
export type LiveState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; match: Match; balls: Ball[]; connection: Connection; summary: Summary | null };

// Loads the match and its recent balls over HTTP, then keeps them current from the WebSocket.
// Reconnects with backoff and jitter, resumes from the last seq it holds, heals any gap over HTTP, and falls back
// to polling after a few failed attempts (while it keeps trying the socket).
export function useLiveMatch(matchId: string): { state: LiveState; retry: () => void } {
  const [state, setState] = useState<LiveState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let match: Match | undefined;
    let balls: Ball[] = [];
    let summary: Summary | null = null;
    let connection: Connection = navigator.onLine ? 'reconnecting' : 'offline';
    let socket: WebSocket | undefined;
    let failures = 0;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let silence: ReturnType<typeof setTimeout> | undefined;
    let healing = false;
    let healAgain = false;
    let hiddenAt: number | null = null;
    setState({ kind: 'loading' });

    const lastSeq = () => (balls.length ? balls[balls.length - 1]!.seq : Math.max(0, (match?.lastSeq ?? 0) - FIRST_LOAD_BALLS_WS));
    const publish = () => {
      if (!cancelled && match) setState({ kind: 'ready', match, balls, connection, summary });
    };
    const isLive = () => (connection as Connection) === 'live'; // widened: it changes inside callbacks
    const setConnection = (c: Connection) => {
      if (connection === c) return;
      connection = c;
      publish();
    };
    const take = (incoming: readonly Ball[]) => {
      const merged = mergeBalls(balls, incoming);
      if (merged !== balls) {
        balls = merged;
        publish();
      }
    };

    const takeSummary = (incoming: Summary | undefined) => {
      const newest = newerSummary(summary, incoming);
      if (newest !== summary) {
        summary = newest;
        publish();
      }
    };
    // Asked on every (re)connect and when polling starts, because summaries are not replayed. The feed does not need it.
    const loadSummary = async () => {
      try {
        takeSummary(summariesResponseSchema.parse(await api(`/api/matches/${matchId}/summaries`)).summaries[0]);
      } catch {
        // the card stays as it is; the next connect asks again
      }
    };

    // Fetches everything after the newest ball we hold, page by page. One run at a time; a request that arrives
    // while one is running makes it go round once more, so a ball committed meanwhile is not left behind.
    async function heal(): Promise<boolean> {
      if (healing) {
        healAgain = true;
        return true;
      }
      healing = true;
      try {
        do {
          healAgain = false;
          let more = true;
          while (more && !cancelled) {
            const page = ballsResponseSchema.parse(await api(`/api/matches/${matchId}/balls?since=${lastSeq()}`));
            take(page.balls);
            more = page.hasMore === true;
          }
        } while (healAgain && !cancelled);
        return true;
      } catch {
        return false;
      } finally {
        healing = false;
      }
    }

    function onBall(ball: Ball) {
      const step = ballStep(lastSeq(), ball.seq);
      if (step === 'duplicate') return;
      if (step === 'next' || balls.length === 0) return take([ball]);
      void heal(); // a hole: the server only ever sends in order, so this happens after a missed message
    }

    function connect() {
      if (cancelled || !navigator.onLine) return;
      clearTimeout(reconnectTimer);
      const ws = new WebSocket(socketUrl(window.location, matchId, lastSeq()));
      socket = ws;
      let helloSeen = false;
      const lost = () => {
        closeSocket(); // lets go of it at once: the close event of a dead connection can take minutes
        if (!helloSeen) failures++;
        scheduleReconnect();
      };
      const listen = (ms: number) => {
        clearTimeout(silence);
        silence = setTimeout(lost, ms);
      };
      listen(HELLO_TIMEOUT_MS);
      ws.onmessage = (ev) => {
        if (ws !== socket) return;
        listen(SILENT_MS);
        let msg;
        try {
          msg = wsMessageSchema.parse(JSON.parse(String(ev.data)));
        } catch {
          return; // not a message we know: ignore, never crash the page
        }
        if (msg.type === 'hello') {
          helloSeen = true;
          failures = 0;
          clearTimeout(pollTimer);
          setConnection('live');
          void loadSummary();
          return;
        }
        if (msg.type === 'ball') onBall(msg);
        if (msg.type === 'innings_summary') {
          takeSummary(msg);
          void loadSummary(); // says whether a model worded it
        }
        if (msg.type === 'commentary') {
          const upgraded = applyCommentary(balls, msg);
          if (upgraded !== balls) {
            balls = upgraded;
            publish();
          }
        }
      };
      ws.onclose = () => {
        if (ws === socket && !cancelled) lost();
      };
      ws.onerror = () => undefined; // onclose always follows
    }

    function scheduleReconnect() {
      if (cancelled) return;
      if (!navigator.onLine) return setConnection('offline');
      setConnection('reconnecting');
      if (failures >= POLL_AFTER_FAILURES) startPolling();
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, backoffDelay(Math.max(0, failures - 1)));
    }

    // The M2 fallback: ask for newer balls every couple of seconds until the socket is back.
    function startPolling() {
      clearTimeout(pollTimer);
      void loadSummary();
      const tick = async () => {
        if (cancelled || isLive()) return;
        await heal();
        const delay = pollDelay({ visible: document.visibilityState === 'visible', focused: document.hasFocus() });
        if (!cancelled && !isLive() && delay !== null) pollTimer = setTimeout(() => void tick(), delay);
      };
      pollTimer = setTimeout(() => void tick(), 0);
    }

    const closeSocket = () => {
      clearTimeout(silence);
      const ws = socket;
      socket = undefined;
      ws?.close();
    };
    const onOffline = () => {
      clearTimeout(reconnectTimer);
      clearTimeout(pollTimer);
      closeSocket();
      setConnection('offline');
    };
    const onOnline = () => {
      if (!match) return void start(); // the first load failed while offline: do it now
      failures = 0;
      setConnection('reconnecting');
      closeSocket();
      connect();
      void heal();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (cancelled || !match || away < LONG_HIDDEN_MS || !navigator.onLine) return;
      // browsers throttle or freeze background tabs: do not trust the old socket, resume from the last seq
      failures = 0;
      closeSocket();
      setConnection('reconnecting');
      connect();
      void heal();
    };

    let starting = false;
    async function start(quiet = false) {
      if (starting) return;
      starting = true;
      clearTimeout(reconnectTimer);
      if (!quiet) setState({ kind: 'loading' });
      const giveUpAt = Date.now() + WAKE_GIVE_UP_MS;
      while (!cancelled && !match) {
        try {
          const detail = matchDetailSchema.parse(await api(`/api/matches/${matchId}`));
          const page = ballsResponseSchema.parse(await api(`/api/matches/${matchId}/balls?since=${Math.max(0, detail.lastSeq - FIRST_LOAD_BALLS_WS)}`));
          if (cancelled) return;
          match = detail;
          balls = mergeBalls([], page.balls);
          publish();
          if (page.hasMore) void heal();
        } catch (err) {
          if (cancelled) return;
          if (isWaking(err) && Date.now() < giveUpAt) {
            await new Promise((r) => setTimeout(r, WAKE_RETRY_MS)); // still "loading": the page says why it takes long
            continue;
          }
          starting = false;
          // The error stays on the page, with its button, while the first load is tried again in the background.
          if (isUnreachable(err)) reconnectTimer = setTimeout(() => void start(true), OFFLINE_RETRY_MS);
          return setState({ kind: 'error', message: err instanceof ApiError ? err.message : 'The server sent something unexpected. Please try again.' });
        }
      }
      starting = false;
      if (cancelled) return;
      if (navigator.onLine) connect();
      else setConnection('offline');
    }

    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);
    void start();
    return () => {
      cancelled = true;
      clearTimeout(reconnectTimer);
      clearTimeout(pollTimer);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      closeSocket();
    };
  }, [matchId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry };
}
