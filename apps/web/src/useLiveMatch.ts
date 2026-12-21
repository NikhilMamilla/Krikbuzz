import { useCallback, useEffect, useRef, useState } from 'react';
import { ballsResponseSchema, matchDetailSchema, type Ball } from '@krikbuzz/shared';
import { api } from './api';
import { FIRST_LOAD_BALLS, mergeBalls, pollDelay } from './live';

type Match = ReturnType<typeof matchDetailSchema.parse>;
export type LiveState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; match: Match; balls: Ball[]; stale: boolean };

// Loads the match and its recent balls, then polls for balls newer than the last one seen.
// M3 replaces the polling with the WebSocket; the shape of the state stays the same.
export function useLiveMatch(matchId: string): { state: LiveState; retry: () => void } {
  const [state, setState] = useState<LiveState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const ballsRef = useRef<Ball[]>([]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let match: Match | undefined;
    ballsRef.current = [];
    setState({ kind: 'loading' });

    const wake = () => {
      if (cancelled || !match || document.visibilityState !== 'visible') return;
      clearTimeout(timer);
      void poll();
    };
    const schedule = () => {
      clearTimeout(timer);
      const delay = pollDelay({ visible: document.visibilityState === 'visible', focused: document.hasFocus() });
      if (cancelled || delay === null) return; // hidden: wait for visibilitychange
      timer = setTimeout(() => void poll(), delay);
    };

    async function poll() {
      try {
        const since = ballsRef.current.length ? ballsRef.current[ballsRef.current.length - 1]!.seq : Math.max(0, match!.lastSeq - FIRST_LOAD_BALLS);
        const page = ballsResponseSchema.parse(await api(`/api/matches/${matchId}/balls?since=${since}`));
        if (cancelled) return;
        ballsRef.current = mergeBalls(ballsRef.current, page.balls);
        setState({ kind: 'ready', match: match!, balls: ballsRef.current, stale: false });
        if (page.hasMore) return void poll(); // catching up after a long pause
      } catch {
        if (cancelled) return;
        // keep what we have and say it may be old; with nothing yet, show the error state
        setState((s) => (s.kind === 'ready' ? { ...s, stale: true } : { kind: 'error', message: 'Could not load the match. Check your connection and try again.' }));
        if (!ballsRef.current.length && !cancelled) return;
      }
      schedule();
    }

    async function start() {
      try {
        match = matchDetailSchema.parse(await api(`/api/matches/${matchId}`));
      } catch (err) {
        if (!cancelled) setState({ kind: 'error', message: err instanceof Error ? err.message : 'Could not load the match' });
        return;
      }
      await poll();
    }

    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('blur', schedule);
    void start();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('blur', schedule);
    };
  }, [matchId, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry };
}
