import { useCallback, useEffect, useRef, useState } from 'react';
import { leaderboardResponseSchema, myPredictionsResponseSchema, predictionWindowResponseSchema, type PredictionBucket } from '@krikbuzz/shared';
import { api } from './api';
import type { Connection } from './live';
import { newlySettled, predictionError, resultText, type BoardRow, type MyPrediction, type Target, type WindowState } from './predict';
import { openRoomSocket } from './roomSocket';

export interface PredictState {
  loading: boolean;
  error: string | null; // the page could not load its data
  window: WindowState | null;
  board: BoardRow[];
  mine: MyPrediction[];
  connection: Connection;
  announcement: string; // polite live-region text for a result that just came in
  submitting: boolean;
  submitError: string | null;
  submit(target: Target, bucket: PredictionBucket): Promise<void>;
  reload(): void;
}

const MATCH = (id: string) => `/api/matches/${id}`;

// Window, leaderboard and (when signed in) the user's own predictions, kept fresh by the room's WebSocket messages and
// healed over HTTP whenever the socket (re)connects.
export function usePredictions(matchId: string, signedIn: boolean): PredictState {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [window_, setWindow] = useState<WindowState | null>(null);
  const [board, setBoard] = useState<BoardRow[]>([]);
  const [mine, setMine] = useState<MyPrediction[]>([]);
  const [connection, setConnection] = useState<Connection>('live') /* until the socket says otherwise: no warning flashes while it opens */;
  const [announcement, setAnnouncement] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const mineRef = useRef<MyPrediction[]>([]);

  const loadWindow = useCallback(async () => {
    setWindow(predictionWindowResponseSchema.parse(await api(`${MATCH(matchId)}/prediction-window`)));
  }, [matchId]);
  const loadBoard = useCallback(async () => {
    setBoard(leaderboardResponseSchema.parse(await api(`${MATCH(matchId)}/leaderboard?limit=100`)).leaderboard);
  }, [matchId]);
  const loadMine = useCallback(async () => {
    if (!signedIn) {
      mineRef.current = [];
      setMine([]);
      return;
    }
    const list = myPredictionsResponseSchema.parse(await api(`${MATCH(matchId)}/predictions/me`)).predictions as MyPrediction[];
    const settled = newlySettled(mineRef.current, list);
    mineRef.current = list;
    setMine(list);
    if (settled.length) setAnnouncement(settled.map(resultText).join(' '));
  }, [matchId, signedIn]);

  const loadAll = useCallback(async () => {
    await Promise.all([loadWindow(), loadBoard(), loadMine()]);
  }, [loadWindow, loadBoard, loadMine]);

  // First load.
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    loadAll()
      .catch(() => live && setError('Check your connection and try again.'))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [loadAll, tick]);

  // The room socket: a message refreshes the part it concerns; every (re)connect refreshes everything.
  useEffect(() => {
    const quietly = (p: Promise<unknown>) => void p.catch(() => undefined);
    return openRoomSocket(matchId, {
      onStatus: setConnection,
      onOpen: () => quietly(loadAll().then(() => setError(null))), // also clears an error screen once the server is back
      onMessage: (m) => {
        if (m.type === 'prediction_window') quietly(loadWindow());
        if (m.type === 'leaderboard') {
          setBoard((m.leaderboard as BoardRow[]).concat([])); // top 20 straight away; the HTTP refresh below adds ranks beyond it
          quietly(Promise.all([loadBoard(), loadMine()]));
        }
      },
    });
  }, [matchId, loadAll, loadWindow, loadBoard, loadMine]);

  const submit = useCallback(
    async (target: Target, bucket: PredictionBucket) => {
      setSubmitting(true);
      setSubmitError(null);
      try {
        await api(`${MATCH(matchId)}/predictions`, { body: { innings: target.innings, over: target.over, bucket } });
        await Promise.all([loadMine(), loadBoard()]);
      } catch (err) {
        setSubmitError(predictionError(err));
        // a closed or already-used window means our view is old: refresh it
        void Promise.all([loadWindow(), loadMine()]).catch(() => undefined);
      } finally {
        setSubmitting(false);
      }
    },
    [matchId, loadMine, loadBoard, loadWindow],
  );

  return { loading, error, window: window_, board, mine, connection, announcement, submitting, submitError, submit, reload: () => setTick((n) => n + 1) };
}
