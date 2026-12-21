import { describe, expect, it } from 'vitest';
import { BUCKET_LIST, bucketOf, openWindow, resolveTarget, scorePrediction, type MatchPosition } from './predictions';

const pos = (legalBalls: number, innings: 1 | 2 = 1, round = 1): MatchPosition => ({ round, innings, legalBalls });

describe('bucketOf', () => {
  it('splits at 5/6 and 10/11', () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketOf)).toEqual(['0-5', '0-5', '6-10', '6-10', '11+', '11+']);
  });
  it('rejects values that are not runs', () => {
    expect(() => bucketOf(-1)).toThrow();
    expect(() => bucketOf(2.5)).toThrow();
  });
});

describe('scorePrediction', () => {
  const runsFor = { '0-5': 3, '6-10': 8, '11+': 14 } as const;
  it.each(BUCKET_LIST.flatMap((p) => BUCKET_LIST.map((a) => [p, a] as const)))('predicted %s, actual bucket %s', (p, a) => {
    const gap = Math.abs(BUCKET_LIST.indexOf(p) - BUCKET_LIST.indexOf(a));
    const expected = gap === 0 ? 10 : gap === 1 ? 3 : 0;
    expect(scorePrediction(p, runsFor[a]).points).toBe(expected);
  });
  it('uses the boundary runs, not just a typical value', () => {
    expect(scorePrediction('0-5', 5).points).toBe(10);
    expect(scorePrediction('0-5', 6).points).toBe(3);
    expect(scorePrediction('11+', 10).points).toBe(3);
    expect(scorePrediction('0-5', 11).points).toBe(0);
    expect(scorePrediction('11+', 5).outcome).toBe('miss');
  });
});

describe('resolveTarget', () => {
  it('current over and later overs of the current innings are open; earlier ones are locked', () => {
    expect(resolveTarget(pos(13), 1, 2)).toEqual({ kind: 'ok', target: { round: 1, innings: 1, over: 2 }, mayHaveStarted: true });
    expect(resolveTarget(pos(13), 1, 3)).toEqual({ kind: 'ok', target: { round: 1, innings: 1, over: 3 }, mayHaveStarted: false });
    expect(resolveTarget(pos(13), 1, 19)).toMatchObject({ kind: 'ok', mayHaveStarted: false });
    expect(resolveTarget(pos(13), 1, 1)).toEqual({ kind: 'locked' });
    expect(resolveTarget(pos(13), 1, 0)).toEqual({ kind: 'locked' });
  });
  it('a fresh match allows over 0', () => {
    expect(resolveTarget(pos(0), 1, 0)).toMatchObject({ kind: 'ok', mayHaveStarted: true });
  });
  it('the other innings is not active, except over 0 during the last over', () => {
    expect(resolveTarget(pos(13), 2, 0)).toEqual({ kind: 'innings_inactive' });
    expect(resolveTarget(pos(114), 2, 1)).toEqual({ kind: 'innings_inactive' });
    expect(resolveTarget(pos(114), 2, 0)).toEqual({ kind: 'ok', target: { round: 1, innings: 2, over: 0 }, mayHaveStarted: false });
    expect(resolveTarget(pos(119), 2, 0)).toMatchObject({ kind: 'ok' });
  });
  it('after innings 2 the next innings 1 belongs to round + 1', () => {
    expect(resolveTarget(pos(114, 2, 4), 1, 0)).toEqual({ kind: 'ok', target: { round: 5, innings: 1, over: 0 }, mayHaveStarted: false });
    expect(resolveTarget(pos(114, 2, 4), 2, 0)).toEqual({ kind: 'locked' }); // not over 19: past overs of this innings
    expect(resolveTarget(pos(114, 2, 4), 2, 19)).toMatchObject({ kind: 'ok', target: { round: 4, innings: 2, over: 19 } });
  });
  it('refuses numbers that cannot be a target', () => {
    expect(() => resolveTarget(pos(0), 1, 20)).toThrow();
    expect(() => resolveTarget(pos(0), 1, -1)).toThrow();
    expect(() => resolveTarget(pos(0), 3, 0)).toThrow();
    expect(() => resolveTarget(pos(0), 1, 1.5)).toThrow();
  });
});

describe('openWindow', () => {
  it('the next unstarted over is the current one before its first ball and the following one after', () => {
    expect(openWindow(pos(12), false).next).toEqual({ round: 1, innings: 1, over: 2 });
    expect(openWindow(pos(13), true).next).toEqual({ round: 1, innings: 1, over: 3 });
    expect(openWindow(pos(12), true).next).toEqual({ round: 1, innings: 1, over: 3 }); // a wide began over 2
  });
  it('in the last over there is no next over, but over 0 of the next innings is open', () => {
    expect(openWindow(pos(115), true)).toEqual({ next: null, afterInnings: { round: 1, innings: 2, over: 0 } });
    expect(openWindow(pos(115, 2, 3), true).afterInnings).toEqual({ round: 4, innings: 1, over: 0 });
    expect(openWindow(pos(114), false).next).toEqual({ round: 1, innings: 1, over: 19 });
  });
  it('mid innings the next innings is not offered', () => {
    expect(openWindow(pos(30), true).afterInnings).toBeNull();
  });
});
