import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import { POLL_FOCUSED_MS, POLL_UNFOCUSED_MS, battingTeam, chipDescription, chipLabel, currentOver, mergeBalls, pollDelay } from './live';

function ball(seq: number, p: Partial<Ball> = {}): Ball {
  return {
    type: 'ball', seq, matchId: 'demo', round: 1, innings: 1, over: 0, ball: 1, legal: true, batter: 'A', bowler: 'B', runsBat: 0,
    extra: { type: null, runs: 0 }, totalRuns: 0, wicket: null, score: { runs: 0, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 0 },
    commentary: null, ts: '2026-12-21T00:00:00.000Z', ...p,
  };
}

describe('chips', () => {
  it('labels runs, dots, wickets and extras', () => {
    expect(chipLabel(ball(1))).toBe('•');
    expect(chipLabel(ball(1, { runsBat: 4, totalRuns: 4 }))).toBe('4');
    expect(chipLabel(ball(1, { wicket: { kind: 'bowled', player: 'A' } }))).toBe('W');
    expect(chipLabel(ball(1, { legal: false, extra: { type: 'wide', runs: 1 } }))).toBe('Wd');
    expect(chipLabel(ball(1, { legal: false, extra: { type: 'wide', runs: 5 } }))).toBe('Wd4');
    expect(chipLabel(ball(1, { legal: false, runsBat: 6, extra: { type: 'no_ball', runs: 1 } }))).toBe('Nb6');
    expect(chipLabel(ball(1, { legal: false, extra: { type: 'no_ball', runs: 1 } }))).toBe('Nb');
    expect(chipLabel(ball(1, { extra: { type: 'bye', runs: 2 } }))).toBe('B2');
    expect(chipLabel(ball(1, { extra: { type: 'leg_bye', runs: 1 } }))).toBe('Lb1');
  });
  it('describes each for a screen reader', () => {
    expect(chipDescription(ball(1))).toBe('no run');
    expect(chipDescription(ball(1, { runsBat: 1 }))).toBe('1 run');
    expect(chipDescription(ball(1, { wicket: { kind: 'run_out', player: 'Aarav' } }))).toBe('wicket, Aarav run out');
    expect(chipDescription(ball(1, { extra: { type: 'leg_bye', runs: 2 } }))).toBe('2 leg byes');
  });
});

describe('currentOver', () => {
  it('returns the balls of the newest ball over, wides included, only for that innings and round', () => {
    const balls = [
      ball(1, { over: 0 }), ball(2, { over: 1, ball: 1 }), ball(3, { over: 1, legal: false, extra: { type: 'wide', runs: 1 } }),
      ball(4, { over: 1, ball: 2 }), ball(5, { over: 1, ball: 1, innings: 2 }),
    ];
    expect(currentOver(balls.slice(0, 4)).map((b) => b.seq)).toEqual([2, 3, 4]);
    expect(currentOver(balls).map((b) => b.seq)).toEqual([5]);
    expect(currentOver([])).toEqual([]);
  });
  it('keeps a completed over visible until the next ball arrives', () => {
    const six = Array.from({ length: 6 }, (_, i) => ball(i + 1, { ball: i + 1 }));
    expect(currentOver(six)).toHaveLength(6);
  });
});

describe('mergeBalls', () => {
  it('appends only newer balls in order and ignores duplicates', () => {
    const have = [ball(1), ball(2)];
    expect(mergeBalls(have, [ball(2), ball(4), ball(3)]).map((b) => b.seq)).toEqual([1, 2, 3, 4]);
    expect(mergeBalls(have, [ball(1), ball(2)])).toBe(have);
  });
  it('keeps a bounded history', () => {
    const merged = mergeBalls([], Array.from({ length: 10 }, (_, i) => ball(i + 1)), 4);
    expect(merged.map((b) => b.seq)).toEqual([7, 8, 9, 10]);
  });
});

describe('polling and teams', () => {
  it('polls every 2 s when visible and focused, slowly when unfocused, and not at all when hidden', () => {
    expect(pollDelay({ visible: true, focused: true })).toBe(POLL_FOCUSED_MS);
    expect(pollDelay({ visible: true, focused: false })).toBe(POLL_UNFOCUSED_MS);
    expect(pollDelay({ visible: false, focused: true })).toBeNull();
    expect(POLL_FOCUSED_MS).toBe(2000);
  });
  it('team A bats in innings 1 and team B in innings 2', () => {
    const m = { teamA: 'Hawks', teamB: 'Rovers' };
    expect([battingTeam(m, 1), battingTeam(m, 2)]).toEqual(['Hawks', 'Rovers']);
  });
});
