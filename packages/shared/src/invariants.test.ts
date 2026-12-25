import { describe, expect, it } from 'vitest';
import { checkInvariants, computeRunRate, formatOvers, type Ball } from './index';

describe('scoring formulas', () => {
  it('formats overs as complete overs plus legal balls', () => {
    expect([0, 1, 5, 6, 27, 119, 120].map(formatOvers)).toEqual(['0.0', '0.1', '0.5', '1.0', '4.3', '19.5', '20.0']);
  });
  it('rounds run rate to 2 places and is 0 before a legal ball', () => {
    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(10, 3)).toBe(20);
    expect(computeRunRate(45, 27)).toBe(10);
    expect(computeRunRate(7, 6)).toBe(7);
    expect(computeRunRate(13, 7)).toBe(11.14);
  });
});

function mk(seq: number, p: Partial<Ball> & { runs: number; legalBalls: number; wickets?: number }): Ball {
  const { runs, legalBalls, wickets = 0, ...rest } = p;
  const legal = rest.legal ?? true;
  const before = legalBalls - (legal ? 1 : 0);
  return {
    type: 'ball', seq, matchId: 'm', round: 1, innings: 1, over: Math.floor(before / 6), ball: (before % 6) + (legal ? 1 : 0), legal,
    batter: 'A', bowler: 'B', runsBat: 1, extra: { type: null, runs: 0 }, totalRuns: 1, wicket: null,
    score: { runs, wickets, legalBalls, overs: formatOvers(legalBalls), runRate: computeRunRate(runs, legalBalls) },
    commentary: null, ts: '2026-12-21T07:00:00.000Z', ...rest,
  };
}

describe('checkInvariants', () => {
  const good = [mk(10, { runs: 5, legalBalls: 3 }), mk(11, { runs: 6, legalBalls: 4 }), mk(12, { runs: 7, legalBalls: 5 })];

  it('accepts a consistent window that starts mid-innings', () => {
    expect(checkInvariants(good)).toEqual([]);
  });
  it('reports a gap in seq', () => {
    expect(checkInvariants([good[0]!, { ...good[2]!, seq: 12 }]).join()).toContain('expected 11');
  });
  it('reports cumulative runs that do not add up', () => {
    expect(checkInvariants([good[0]!, { ...good[1]!, score: { ...good[1]!.score, runs: 9 } }]).join()).toContain('runs 9');
  });
  it('reports a wide that is marked legal and a wicket on an illegal ball', () => {
    const wide = mk(11, { runs: 7, legalBalls: 3, legal: false, runsBat: 0, totalRuns: 1, extra: { type: 'wide', runs: 1 }, wicket: { kind: 'bowled', player: 'A' }, wickets: 1 });
    const out = checkInvariants([good[0]!, wide]).join();
    expect(out).toContain('wicket on an illegal delivery');
    const badLegal = { ...wide, legal: true };
    expect(checkInvariants([badLegal]).join()).toContain('legal=true with extra wide');
  });
  it('reports a wrong over label and a wrong run rate', () => {
    expect(checkInvariants([{ ...good[0]!, over: 3 }]).join()).toContain('over 3');
    expect(checkInvariants([{ ...good[0]!, score: { ...good[0]!.score, runRate: 1 } }]).join()).toContain('runRate');
  });
  it('requires an innings to end before the next begins, and the next to start from zero', () => {
    const last = mk(100, { runs: 150, legalBalls: 120 });
    const next = mk(101, { runs: 1, legalBalls: 1, innings: 2 });
    expect(checkInvariants([last, next])).toEqual([]);
    expect(checkInvariants([good[0]!, { ...next, seq: 11 }]).join()).toContain('before the previous one ended');
    expect(checkInvariants([last, { ...next, score: { ...next.score, runs: 5 } }]).join()).toContain('does not start from zero');
    expect(checkInvariants([last, { ...next, round: 2 }]).join()).toContain('expected innings 2 round 1');
  });
  it('reports balls after the innings ended', () => {
    const last = mk(100, { runs: 150, legalBalls: 120 });
    expect(checkInvariants([last, mk(101, { runs: 151, legalBalls: 121 })]).join()).toContain('after the innings ended');
  });
  describe('a chase', () => {
    const first = mk(100, { runs: 150, legalBalls: 120 });
    const chase = (seq: number, runs: number, legalBalls: number, round = 1) => mk(seq, { runs, legalBalls, innings: 2, round, bowler: `B${legalBalls}`, totalRuns: 1 });
    // One innings total, the first ball of the chase, and a jump to its end: only the messages about innings ends matter here.
    const ends = (balls: Ball[]) => checkInvariants(balls).filter((p) => /ended|passed/.test(p));
    const opening = (seq: number, round: number) => mk(seq, { runs: 1, legalBalls: 1, round });

    it('may end when the target is passed, not on a tie or before', () => {
      expect(ends([first, chase(101, 1, 1), chase(102, 151, 90), opening(103, 2)])).toEqual([]);
      expect(ends([first, chase(101, 1, 1), chase(102, 150, 90), opening(103, 2)]).join()).toContain('before the previous one ended');
    });
    it('is not judged when the first innings is not in the window', () => {
      expect(ends([chase(102, 151, 90), opening(103, 2)])).toEqual([]);
    });
    it('accepts older matches that were played on, but no ball after the target once a match has ended that way', () => {
      const playedOn = [first, chase(101, 1, 1), chase(102, 151, 90), chase(103, 152, 91), chase(104, 170, 120)];
      expect(ends([...playedOn, opening(105, 2)])).toEqual([]);
      const won = [first, chase(101, 151, 90), opening(102, 2), mk(103, { runs: 50, legalBalls: 120, round: 2 })];
      expect(ends([...won, chase(104, 51, 20, 2), chase(105, 52, 21, 2)]).join()).toContain('after the target was passed');
    });
  });

  it('reports a bowler in consecutive overs', () => {
    const balls = Array.from({ length: 12 }, (_, i) => mk(i + 1, { runs: i + 1, legalBalls: i + 1 }));
    expect(checkInvariants(balls).join()).toContain('bowled overs 0 and 1');
  });
});
