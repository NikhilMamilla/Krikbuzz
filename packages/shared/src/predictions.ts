import { BALLS_PER_OVER, OVERS_PER_INNINGS } from './scoring';

// Pure rules for next-over predictions: buckets, scoring and which overs can still be predicted.
// No database here, so every rule can be tested on its own and the server and the web page share one definition.

export const BUCKET_LIST = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof BUCKET_LIST)[number];

export const POINTS_EXACT = 10;
export const POINTS_ADJACENT = 3;

const LAST_OVER = OVERS_PER_INNINGS - 1;

export function bucketOf(runs: number): PredictionBucket {
  if (!Number.isInteger(runs) || runs < 0) throw new Error('runs must be a non-negative integer');
  return runs <= 5 ? '0-5' : runs <= 10 ? '6-10' : '11+';
}

export type Outcome = 'exact' | 'adjacent' | 'miss';

// 10 points for the right bucket, 3 for a neighbouring one ("0-5" and "11+" are not neighbours), otherwise 0.
export function scorePrediction(bucket: PredictionBucket, actualRuns: number): { points: number; outcome: Outcome } {
  const gap = Math.abs(BUCKET_LIST.indexOf(bucket) - BUCKET_LIST.indexOf(bucketOf(actualRuns)));
  if (gap === 0) return { points: POINTS_EXACT, outcome: 'exact' };
  if (gap === 1) return { points: POINTS_ADJACENT, outcome: 'adjacent' };
  return { points: 0, outcome: 'miss' };
}

// Where the match is: the innings the NEXT delivery belongs to, and how many legal balls it has had.
// After an innings ends this already points at the next innings with 0 balls.
export interface MatchPosition {
  round: number;
  innings: 1 | 2;
  legalBalls: number;
}

export interface OverTarget {
  round: number;
  innings: 1 | 2;
  over: number;
}

export const currentOverIndex = (pos: MatchPosition): number => Math.floor(pos.legalBalls / BALLS_PER_OVER);

// The over that follows this innings: over 0 of the other innings, in the next round after innings 2.
export function nextInningsTarget(pos: MatchPosition): OverTarget {
  return pos.innings === 2
    ? { round: pos.round + 1, innings: 1, over: 0 }
    : { round: pos.round, innings: 2, over: 0 };
}

export type TargetCheck =
  | { kind: 'ok'; target: OverTarget; mayHaveStarted: boolean } // mayHaveStarted: the database must still be asked
  | { kind: 'locked' } // an earlier over of the current innings
  | { kind: 'innings_inactive' };

// Decides what a request for (innings, over) means given where the match is. It cannot see whether the current
// over has had a ball (a wide at the start of an over is a ball but not a legal one): that is mayHaveStarted.
export function resolveTarget(pos: MatchPosition, innings: number, over: number): TargetCheck {
  if (!Number.isInteger(over) || over < 0 || over > LAST_OVER || (innings !== 1 && innings !== 2)) throw new Error('invalid target');
  const cur = currentOverIndex(pos);
  if (innings === pos.innings) {
    if (over < cur) return { kind: 'locked' };
    return { kind: 'ok', target: { round: pos.round, innings: pos.innings, over }, mayHaveStarted: over === cur };
  }
  const next = nextInningsTarget(pos);
  if (cur === LAST_OVER && innings === next.innings && over === 0) return { kind: 'ok', target: next, mayHaveStarted: false };
  return { kind: 'innings_inactive' };
}

export interface OpenWindow {
  next: OverTarget | null; // the first over that has not started
  afterInnings: OverTarget | null; // over 0 of the next innings, open during the last over
}

export function openWindow(pos: MatchPosition, currentOverStarted: boolean): OpenWindow {
  const cur = currentOverIndex(pos);
  const over = currentOverStarted ? cur + 1 : cur;
  return {
    next: over <= LAST_OVER ? { round: pos.round, innings: pos.innings, over } : null,
    afterInnings: cur === LAST_OVER ? nextInningsTarget(pos) : null,
  };
}
