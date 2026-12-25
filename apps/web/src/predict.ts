import type { PredictionBucket } from '@krikbuzz/shared';
import { ApiError } from './api';

// Pure helpers for the Predict tab (kept apart from React so they can be tested directly).

export interface Target { round: number; innings: number; over: number }
export interface WindowState { round: number; innings: number; over: number | null; nextInnings: Target | null }
export interface MyPrediction {
  id: string; round?: number; innings: number; over: number; bucket: PredictionBucket;
  status: 'pending' | 'scored' | 'void'; points?: number | null; actualRuns?: number | null;
}
export interface BoardRow { rank: number; userId: string; name: string; points: number; correct: number; adjacent: number }

export const BUCKET_LABEL: Record<PredictionBucket, string> = { '0-5': '0 to 5 runs', '6-10': '6 to 10 runs', '11+': '11 or more runs' };

// Over indexes are zero-based on the wire; people count overs from 1.
export const overName = (over: number): string => `over ${over + 1}`;

// The overs a fan can pick right now: the next unstarted over, and over 1 of the next innings during the last over.
export function targetsOf(w: WindowState | null): Array<Target & { label: string }> {
  if (!w) return [];
  const list: Array<Target & { label: string }> = [];
  if (w.over !== null) list.push({ round: w.round, innings: w.innings, over: w.over, label: `Over ${w.over + 1}, innings ${w.innings}` });
  if (w.nextInnings) list.push({ ...w.nextInnings, label: `Over ${w.nextInnings.over + 1}, innings ${w.nextInnings.innings} (next innings)` });
  return list;
}

export const sameOver = (p: { round?: number; innings: number; over: number }, t: Target): boolean =>
  p.innings === t.innings && p.over === t.over && (p.round === undefined || p.round === t.round);

export function findPrediction(list: readonly MyPrediction[], t: Target | undefined): MyPrediction | undefined {
  return t ? list.find((p) => sameOver(p, t)) : undefined;
}

// Plain words for each failure the server can give (docs/API_CONTRACT.md).
export function predictionError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'ALREADY_PREDICTED': return 'You have already predicted this over. Your first prediction stands.';
      case 'PREDICTION_LOCKED': return 'That over has just started, so predictions for it are closed. Pick the next over.';
      case 'INNINGS_NOT_ACTIVE': return 'That innings is not being played right now. Pick the current one.';
      case 'RATE_LIMITED': return 'You are going too fast. Wait a few seconds and try again.';
      case 'UNAUTHORIZED': return 'Please sign in again to predict.';
      case 'MATCH_NOT_FOUND': return 'That match could not be found.';
      case 'VALIDATION_ERROR': return 'That prediction was not valid. Choose a range and try again.';
      case 'NETWORK': return err.message;
    }
    if (err.status === 401) return 'Please sign in again to predict.';
  }
  return 'Could not save your prediction. Please try again.';
}

export function resultText(p: MyPrediction): string {
  const where = `${overName(p.over)}, innings ${p.innings}`;
  if (p.status === 'pending') return `${where}: predicted ${p.bucket}. Waiting for the over to finish.`;
  if (p.status === 'void') return `${where}: predicted ${p.bucket}. The over did not finish, so no points.`;
  const pts = p.points ?? 0;
  return `${where}: predicted ${p.bucket}, the over scored ${p.actualRuns ?? '?'} runs. ${pts === 0 ? 'No points' : `${pts} points`}.`;
}

// The state of a prediction as one word, so it is never shown by colour alone.
export const outcome = (p: MyPrediction): 'Waiting' | 'No result' | 'Won' | 'Lost' =>
  p.status === 'pending' ? 'Waiting' : p.status === 'void' ? 'No result' : (p.points ?? 0) > 0 ? 'Won' : 'Lost';

// Predictions that have just left "pending", for the screen-reader announcement.
export function newlySettled(before: readonly MyPrediction[], after: readonly MyPrediction[]): MyPrediction[] {
  const was = new Map(before.map((p) => [p.id, p.status]));
  return after.filter((p) => p.status !== 'pending' && was.get(p.id) === 'pending');
}

// Top N rows plus the signed-in user's own row when they are further down.
export function visibleRows(board: readonly BoardRow[], userId: string | undefined, top = 20): { rows: BoardRow[]; own: BoardRow | null } {
  const rows = board.slice(0, top);
  const own = userId ? board.find((r) => r.userId === userId) ?? null : null;
  return { rows, own: own && !rows.includes(own) ? own : null };
}
