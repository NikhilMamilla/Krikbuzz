import { describe, expect, it } from 'vitest';
import type { Ball } from '@krikbuzz/shared';
import { BACKOFF_BASE_MS, BACKOFF_CAP_MS, POLL_FOCUSED_MS, POLL_UNFOCUSED_MS, announcement, applyCommentary, backoffDelay, ballStep, battingTeam, connectionLabel, socketUrl, chipDescription, chipLabel, currentOver, mergeBalls, newerSummary, pollDelay } from './live';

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

describe('announcement', () => {
  const team = (i: number) => (i === 1 ? 'Hawks' : 'Rovers');
  const score = (runs: number, wickets: number, legalBalls: number) => ({ runs, wickets, legalBalls, overs: '0.0', runRate: 0 });
  it('stays silent for ordinary balls', () => {
    expect(announcement([], team)).toBeNull();
    expect(announcement([ball(1), ball(2, { runsBat: 2 }), ball(3, { legal: false, extra: { type: 'wide', runs: 1 } })], team)).toBeNull();
    expect(announcement([ball(4, { runsBat: 4, legal: false, extra: { type: 'no_ball', runs: 1 } })], team)).toBeNull();
  });
  it('speaks for boundaries, wickets and the end of an over, with the score', () => {
    expect(announcement([ball(1, { runsBat: 4, score: score(12, 1, 9) })], team)).toBe('Four by A. Hawks 12 for 1.');
    expect(announcement([ball(1, { runsBat: 6, innings: 2, score: score(18, 1, 9) })], team)).toBe('Six by A. Rovers 18 for 1.');
    expect(announcement([ball(1, { wicket: { kind: 'run_out', player: 'A' }, score: score(12, 2, 9) })], team)).toBe('Wicket! A, run out. Hawks 12 for 2.');
    expect(announcement([ball(1, { over: 2, ball: 6, score: score(12, 1, 18) })], team)).toBe('End of over 3. Hawks 12 for 1.');
    // a wide after the sixth legal ball can not exist, and a wide before it does not end the over
    expect(announcement([ball(1, { over: 2, ball: 5, legal: false, extra: { type: 'wide', runs: 1 } })], team)).toBeNull();
  });
  it('says that a chase was won when the next innings begins: the ball itself does not show it', () => {
    const won = ball(7, { innings: 2, score: score(151, 4, 90) });
    const next = ball(8, { round: 2, score: score(0, 0, 1) });
    expect(announcement([next], team, won)).toBe('End of the innings. Rovers 151 for 4.');
    expect(announcement([won, { ...next, runsBat: 4, score: score(4, 0, 1) }], team)).toBe('End of the innings. Rovers 151 for 4. Four by A. Hawks 4 for 0.');
    expect(announcement([next], team, { ...won, score: score(140, 10, 90) })).toBeNull(); // said with its own ball
    expect(announcement([ball(8)], team, ball(7))).toBeNull();
  });
  it('says that the innings ended instead of the over, and only the latest event of a batch', () => {
    expect(announcement([ball(1, { over: 19, ball: 6, score: score(150, 3, 120) })], team)).toBe('End of the innings. Hawks 150 for 3.');
    expect(announcement([ball(1, { ball: 2, wicket: { kind: 'bowled', player: 'A' }, score: score(99, 10, 80) })], team)).toBe('Wicket! A, bowled. End of the innings. Hawks 99 for 10.');
    expect(announcement([ball(1, { runsBat: 6 }), ball(2, { runsBat: 4, score: score(40, 0, 20) }), ball(3)], team)).toBe('Four by A. Hawks 40 for 0.');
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

describe('websocket client helpers', () => {
  it('backs off exponentially with jitter, capped', () => {
    expect(backoffDelay(0, () => 0)).toBe(BACKOFF_BASE_MS / 2);
    expect(backoffDelay(0, () => 1)).toBe(BACKOFF_BASE_MS);
    expect(backoffDelay(3, () => 1)).toBe(BACKOFF_BASE_MS * 8);
    expect(backoffDelay(40, () => 1)).toBe(BACKOFF_CAP_MS);
    expect(backoffDelay(40, () => 0)).toBe(BACKOFF_CAP_MS / 2);
    for (let a = 0; a < 20; a++) {
      const d = backoffDelay(a);
      expect(d).toBeGreaterThanOrEqual(BACKOFF_BASE_MS / 2);
      expect(d).toBeLessThanOrEqual(BACKOFF_CAP_MS);
    }
  });
  it('classifies a socket ball as duplicate, next or gap', () => {
    expect(ballStep(10, 9)).toBe('duplicate');
    expect(ballStep(10, 10)).toBe('duplicate');
    expect(ballStep(10, 11)).toBe('next');
    expect(ballStep(10, 13)).toBe('gap');
    expect(ballStep(0, 1)).toBe('next');
  });
  it('labels the connection and builds the socket URL for http and https pages', () => {
    expect([connectionLabel('live'), connectionLabel('reconnecting'), connectionLabel('offline')]).toEqual(['Live', 'Reconnecting...', 'Offline']);
    expect(socketUrl({ protocol: 'http:', host: 'localhost:5173' }, 'demo', 7)).toBe('ws://localhost:5173/ws?matchId=demo&since=7');
    expect(socketUrl({ protocol: 'https:', host: 'x.onrender.com' }, 'a b', 0)).toBe('wss://x.onrender.com/ws?matchId=a%20b&since=0');
  });
});

describe('applyCommentary', () => {
  const have = [ball(1, { commentary: { text: 'template', source: 'template' } }), ball(2)];
  it('replaces the line of that ball only', () => {
    const next = applyCommentary(have, { ballSeq: 1, text: 'better', source: 'ai' });
    expect(next.map((b) => b.commentary)).toEqual([{ text: 'better', source: 'ai' }, null]);
    expect({ ...next[0], commentary: null }).toEqual({ ...have[0], commentary: null });
    expect(have[0]!.commentary!.text).toBe('template');
  });
  it('returns the very same list for a ball it does not hold, so nothing re-renders', () => {
    expect(applyCommentary(have, { ballSeq: 9, text: 'x', source: 'ai' })).toBe(have);
  });
});

describe('newerSummary', () => {
  const s = (round: number, innings: number, highlights = ['a', 'b', 'c']) => ({ round, innings, highlights });
  it('keeps the summary of the latest innings', () => {
    expect(newerSummary(null, s(2, 1))).toEqual(s(2, 1));
    expect(newerSummary(s(2, 1), s(2, 2))).toEqual(s(2, 2));
    expect(newerSummary(s(2, 2), s(3, 1))).toEqual(s(3, 1));
  });
  it('takes the same summary again when it now says who worded it', () => {
    const told = { ...s(2, 2), source: 'ai' as const };
    expect(newerSummary(s(2, 2), told)).toBe(told);
    expect(newerSummary(told, s(2, 2))).toBe(told);
  });
  it('ignores an older, repeated, empty or missing one', () => {
    const have = s(2, 2);
    for (const other of [s(2, 1), s(1, 2), s(2, 2, ['x']), s(3, 1, []), undefined]) expect(newerSummary(have, other)).toBe(have);
    expect(newerSummary(null, undefined)).toBeNull();
  });
});
