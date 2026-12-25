import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { findPrediction, newlySettled, overName, outcome, predictionError, resultText, targetsOf, visibleRows, type BoardRow, type MyPrediction } from './predict';

const p = (id: string, over: number, status: MyPrediction['status'] = 'pending', extra: Partial<MyPrediction> = {}): MyPrediction => ({ id, round: 1, innings: 1, over, bucket: '6-10', status, ...extra });

describe('targets', () => {
  it('offers the next over, and over 1 of the next innings during the last over', () => {
    expect(targetsOf(null)).toEqual([]);
    expect(targetsOf({ round: 1, innings: 1, over: 4, nextInnings: null }).map((t) => t.label)).toEqual(['Over 5, innings 1']);
    expect(targetsOf({ round: 1, innings: 1, over: 19, nextInnings: { round: 1, innings: 2, over: 0 } }).map((t) => t.label)).toEqual([
      'Over 20, innings 1', 'Over 1, innings 2 (next innings)',
    ]);
    expect(targetsOf({ round: 1, innings: 1, over: null, nextInnings: { round: 1, innings: 2, over: 0 } })).toHaveLength(1);
  });
  it('finds the prediction for a target, matching round innings and over', () => {
    const list = [p('1', 3), { ...p('2', 3), round: 2 }];
    expect(findPrediction(list, { round: 2, innings: 1, over: 3 })?.id).toBe('2');
    expect(findPrediction(list, { round: 3, innings: 1, over: 3 })).toBeUndefined();
    expect(findPrediction(list, undefined)).toBeUndefined();
  });
  it('counts overs from 1 for people', () => expect(overName(0)).toBe('over 1'));
});

describe('error messages', () => {
  it('explains each 409 in plain words', () => {
    expect(predictionError(new ApiError(409, 'ALREADY_PREDICTED', 'x'))).toMatch(/first prediction stands/);
    expect(predictionError(new ApiError(409, 'PREDICTION_LOCKED', 'x'))).toMatch(/just started/);
    expect(predictionError(new ApiError(409, 'INNINGS_NOT_ACTIVE', 'x'))).toMatch(/not being played/);
    expect(predictionError(new ApiError(429, 'RATE_LIMITED', 'x'))).toMatch(/too fast/);
    expect(predictionError(new ApiError(401, 'UNAUTHORIZED', 'x'))).toMatch(/sign in/i);
    expect(predictionError(new ApiError(0, 'NETWORK', 'Cannot reach the server.'))).toBe('Cannot reach the server.');
    expect(predictionError(new Error('boom'))).toMatch(/try again/);
  });
});

describe('results', () => {
  it('describes pending, scored and void predictions', () => {
    expect(resultText(p('1', 2))).toMatch(/over 3, innings 1: predicted 6-10. Waiting/);
    expect(resultText(p('1', 2, 'scored', { points: 10, actualRuns: 8 }))).toMatch(/scored 8 runs. 10 points/);
    expect(resultText(p('1', 2, 'scored', { points: 0, actualRuns: 14 }))).toMatch(/No points/);
    expect(resultText(p('1', 2, 'void'))).toMatch(/did not finish, so no points/);
  });
  it('names each state in one word', () => {
    const scored = (points: number) => p('1', 2, 'scored', { points });
    expect([p('1', 2), p('1', 2, 'void'), scored(10), scored(3), scored(0)].map(outcome)).toEqual(['Waiting', 'No result', 'Won', 'Won', 'Lost']);
  });
  it('lists only predictions that left pending since the last look', () => {
    const before = [p('1', 1), p('2', 2, 'scored')];
    const after = [p('1', 1, 'scored', { points: 3 }), p('2', 2, 'scored'), p('3', 3)];
    expect(newlySettled(before, after).map((x) => x.id)).toEqual(['1']);
    expect(newlySettled([], after)).toEqual([]);
  });
});

describe('visibleRows', () => {
  const board: BoardRow[] = Array.from({ length: 30 }, (_, i) => ({ rank: i + 1, userId: `u${i}`, name: `N${i}`, points: 30 - i, correct: 0, adjacent: 0 }));
  it('shows the top 20 and adds the own row when it is further down', () => {
    expect(visibleRows(board, 'u2').own).toBeNull();
    const v = visibleRows(board, 'u25');
    expect(v.rows).toHaveLength(20);
    expect(v.own?.rank).toBe(26);
    expect(visibleRows(board, undefined).own).toBeNull();
    expect(visibleRows(board, 'nobody').own).toBeNull();
  });
});
