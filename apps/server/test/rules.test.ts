import { describe, expect, it } from 'vitest';
import { checkInvariants, type Ball } from '@krikbuzz/shared';
import { generateDelivery } from '../src/sim/outcome';
import { applyDelivery, initialInningsState, pickBowler, type Delivery, type InningsState } from '../src/sim/rules';
import { buildRosters } from '../src/sim/teams';

const rosters = buildRosters('Harbour Hawks', 'Ridge Rovers');
const run = (n: number): Delivery => ({ runsBat: n, extra: { type: null, runs: 0 }, wicket: null });
const wide = (total = 1): Delivery => ({ runsBat: 0, extra: { type: 'wide', runs: total }, wicket: null });
const noBall = (bat = 0): Delivery => ({ runsBat: bat, extra: { type: 'no_ball', runs: 1 }, wicket: null });
const bye = (n: number): Delivery => ({ runsBat: 0, extra: { type: 'bye', runs: n }, wicket: null });
const legBye = (n: number): Delivery => ({ runsBat: 0, extra: { type: 'leg_bye', runs: n }, wicket: null });
const out = (kind = 'bowled'): Delivery => ({ runsBat: 0, extra: { type: null, runs: 0 }, wicket: { kind } });

function play(deliveries: Delivery[], start: InningsState = initialInningsState(1, 1)) {
  let state = start;
  const balls = [];
  for (const d of deliveries) {
    const r = applyDelivery(state, d, rosters);
    balls.push(r.ball);
    state = r.next;
  }
  return { balls, state };
}

describe('ball position and score', () => {
  it('counts legal balls in the over and builds overs and run rate', () => {
    const { balls } = play([run(1), run(4), run(0)]);
    expect(balls.map((b) => [b.over, b.ball])).toEqual([[0, 1], [0, 2], [0, 3]]);
    expect(balls[2]!.score).toEqual({ runs: 5, wickets: 0, legalBalls: 3, overs: '0.3', runRate: 10 });
  });

  it('run rate is 0 before a legal ball (a wide first)', () => {
    const { balls } = play([wide()]);
    expect(balls[0]!.score).toEqual({ runs: 1, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0 });
  });

  it('moves to the next over after the sixth legal ball', () => {
    const { balls } = play([0, 0, 0, 0, 0, 0, 1].map(run));
    expect(balls[5]).toMatchObject({ over: 0, ball: 6 });
    expect(balls[6]).toMatchObject({ over: 1, ball: 1 });
    expect(balls[6]!.score.overs).toBe('1.1');
  });
});

describe('extras', () => {
  it('a wide adds the penalty run, is not legal and does not advance the over', () => {
    const { balls } = play([run(1), wide(), run(0)]);
    expect(balls[1]).toMatchObject({ legal: false, over: 0, ball: 1, runsBat: 0, totalRuns: 1 });
    expect(balls[1]!.score).toMatchObject({ runs: 2, legalBalls: 1 });
    expect(balls[2]).toMatchObject({ over: 0, ball: 2 });
  });

  it('a wide with extra runs counts all of them (5 wides)', () => {
    const { balls } = play([wide(5)]);
    expect(balls[0]).toMatchObject({ totalRuns: 5, extra: { type: 'wide', runs: 5 } });
  });

  it('a no-ball adds the penalty run plus bat runs and is not legal', () => {
    const { balls } = play([noBall(4)]);
    expect(balls[0]).toMatchObject({ legal: false, runsBat: 4, totalRuns: 5 });
    expect(balls[0]!.score).toMatchObject({ runs: 5, legalBalls: 0 });
  });

  it('byes and leg-byes are legal balls and count to the total, not the bat', () => {
    const { balls } = play([bye(2), legBye(1)]);
    expect(balls.map((b) => [b.legal, b.runsBat, b.totalRuns])).toEqual([[true, 0, 2], [true, 0, 1]]);
    expect(balls[1]!.score).toMatchObject({ runs: 3, legalBalls: 2 });
  });

  it('a wide as the last delivery of an over leaves the over unfinished', () => {
    const { balls, state } = play([0, 0, 0, 0, 0].map(run).concat([wide()]));
    expect(balls[5]).toMatchObject({ over: 0, ball: 5, legal: false });
    expect(state.legalBalls).toBe(5);
    const r = applyDelivery(state, run(0), rosters);
    expect(r.ball).toMatchObject({ over: 0, ball: 6 });
  });

  it('rejects a wicket on a wide or no-ball and bat runs on a wide', () => {
    const s = initialInningsState(1, 1);
    expect(() => applyDelivery(s, { runsBat: 0, extra: { type: 'wide', runs: 1 }, wicket: { kind: 'bowled' } }, rosters)).toThrow();
    expect(() => applyDelivery(s, { runsBat: 0, extra: { type: 'no_ball', runs: 1 }, wicket: { kind: 'run_out' } }, rosters)).toThrow();
    expect(() => applyDelivery(s, { runsBat: 2, extra: { type: 'wide', runs: 1 }, wicket: null }, rosters)).toThrow();
    expect(() => applyDelivery(s, { runsBat: 0, extra: { type: 'wide', runs: 0 }, wicket: null }, rosters)).toThrow();
  });
});

describe('strike rotation and batters', () => {
  it('rotates on odd runs and at the end of the over', () => {
    const { balls } = play([run(1), run(2), run(0), run(0), run(0), run(0), run(0)]);
    const names = balls.map((b) => b.batter);
    const [a, b] = ['Aarav Menon', 'Kabir Rao'];
    expect(names).toEqual([a, b, b, b, b, b, a]); // 1 run swaps, 2 does not, over end swaps back
  });

  it('a wide with one extra run run rotates the strike, a plain wide does not', () => {
    expect(play([wide(2), run(0)]).balls[1]!.batter).toBe('Kabir Rao');
    expect(play([wide(1), run(0)]).balls[1]!.batter).toBe('Aarav Menon');
  });

  it('byes and leg-byes rotate on odd runs; no-ball rotates on odd bat runs', () => {
    expect(play([bye(1), run(0)]).balls[1]!.batter).toBe('Kabir Rao');
    expect(play([legBye(2), run(0)]).balls[1]!.batter).toBe('Aarav Menon');
    expect(play([noBall(1), run(0)]).balls[1]!.batter).toBe('Kabir Rao');
  });

  it('a dismissed batter is replaced by the next in order and the dismissed name is recorded', () => {
    const { balls, state } = play([out('caught'), out('lbw'), run(0)]);
    expect(balls[0]!.wicket).toEqual({ kind: 'caught', player: 'Aarav Menon' });
    expect(balls[1]!.batter).toBe('Vihaan Das');
    expect(balls[1]!.wicket).toEqual({ kind: 'lbw', player: 'Vihaan Das' });
    expect(balls[2]!.batter).toBe('Rohan Iyer');
    expect(state.nextBatter).toBe(4);
  });

  it('a wicket on the last ball of an over: new batter, then strike changes for the new over', () => {
    const { balls } = play([0, 0, 0, 0, 0].map(run).concat([out()], [run(0)]));
    expect(balls[5]!.wicket!.player).toBe('Aarav Menon');
    expect(balls[6]!.batter).toBe('Kabir Rao'); // non-striker faces the new over
  });
});

describe('bowlers', () => {
  it('rotates by over, never the same bowler twice running, at most 4 overs each', () => {
    const { balls } = play(Array.from({ length: 120 }, () => run(0)));
    const byOver = new Map<number, string>();
    for (const b of balls) byOver.set(b.over, b.bowler);
    const seq = [...byOver.entries()].sort((x, y) => x[0] - y[0]).map(([, v]) => v);
    expect(seq).toHaveLength(20);
    seq.forEach((v, i) => i > 0 && expect(v).not.toBe(seq[i - 1]));
    const counts = new Map<string, number>();
    seq.forEach((v) => counts.set(v, (counts.get(v) ?? 0) + 1));
    expect([...counts.values()]).toEqual([4, 4, 4, 4, 4]);
  });

  it('pickBowler skips the previous bowler and anyone with 4 overs', () => {
    expect(pickBowler(0, [1, 0, 0, 0, 0])).toBe(1);
    expect(pickBowler(4, [0, 0, 0, 0, 1])).toBe(0);
    expect(pickBowler(0, [1, 4, 0, 0, 0])).toBe(2);
    expect(() => pickBowler(0, [1, 4, 4, 4, 4])).toThrow();
  });

  it('a wide at the end of an over does not change the bowler', () => {
    const { balls } = play([0, 0, 0, 0, 0].map(run).concat([wide(), run(0), run(0)]));
    expect(new Set(balls.slice(0, 7).map((b) => b.bowler)).size).toBe(1);
    expect(balls[7]!.bowler).not.toBe(balls[0]!.bowler);
  });
});

describe('end of innings', () => {
  it('ends at 20 overs and the next ball starts innings 2 from zero', () => {
    const { balls, state } = play(Array.from({ length: 120 }, () => run(1)));
    expect(balls[119]).toMatchObject({ over: 19, ball: 6 });
    expect(balls[119]!.score).toMatchObject({ runs: 120, legalBalls: 120, overs: '20.0' });
    expect(state).toMatchObject({ round: 1, innings: 2, runs: 0, wickets: 0, legalBalls: 0 });
    const first = applyDelivery(state, run(4), rosters).ball;
    expect(first).toMatchObject({ innings: 2, over: 0, ball: 1, batter: 'Liam Carter', bowler: 'Dev Kulkarni' });
    expect(first.score).toMatchObject({ runs: 4, legalBalls: 1 });
  });

  it('ends at the tenth wicket mid-over and does not carry the over into the next innings', () => {
    const { balls, state } = play(Array.from({ length: 10 }, () => out()));
    expect(balls[9]!.score).toMatchObject({ wickets: 10, legalBalls: 10, overs: '1.4' });
    expect(state).toMatchObject({ innings: 2, legalBalls: 0, wickets: 0 });
  });

  it('a wicket on the very last legal ball of the innings ends it once', () => {
    const prefix = Array.from({ length: 119 }, () => run(0));
    const { balls, state } = play([...prefix, out()]);
    expect(balls[119]!.score).toMatchObject({ wickets: 1, legalBalls: 120 });
    expect(state.innings).toBe(2);
  });

  it('a wide cannot end the innings but a wide bowled in the last over is fine', () => {
    const { balls, state } = play([...Array.from({ length: 119 }, () => run(0)), wide(), run(0)]);
    expect(balls[119]).toMatchObject({ legal: false, over: 19, ball: 5 });
    expect(balls[120]).toMatchObject({ over: 19, ball: 6 });
    expect(state.innings).toBe(2);
  });

  it('the second innings ends on the ball that passes the target, also mid-over, on a wide, and not on a tie', () => {
    const { state: chase } = play([run(6), ...Array.from({ length: 119 }, () => run(0))]);
    expect(chase).toMatchObject({ innings: 2, target: 7 });
    const { state: tied } = play([run(4), run(2)], chase);
    expect(tied).toMatchObject({ innings: 2, runs: 6, legalBalls: 2 });
    for (const last of [run(1), run(6), wide()]) {
      const { balls, state } = play([last], tied);
      expect(balls[0]).toMatchObject({ innings: 2, over: 0 });
      expect(state).toEqual(initialInningsState(2, 1)); // the next match, and it has no target
    }
  });

  it('a second innings that began before targets were stored is played out, and the next match has one', () => {
    const old = { ...initialInningsState(4, 2), runs: 150, legalBalls: 100 };
    const { balls, state } = play(Array.from({ length: 20 }, () => run(1)), old);
    expect(balls.at(-1)).toMatchObject({ innings: 2, score: { runs: 170, legalBalls: 120 } });
    expect(state).toEqual(initialInningsState(5, 1));
    expect(play(Array.from({ length: 120 }, () => run(1)), state).state).toMatchObject({ round: 5, innings: 2, target: 121 });
  });

  it('round increments after innings 2 and innings alternate', () => {
    const { state: s1 } = play(Array.from({ length: 120 }, () => run(0)));
    const { state: s2 } = play(Array.from({ length: 120 }, () => run(0)), s1);
    expect(s1).toMatchObject({ round: 1, innings: 2 });
    expect(s2).toMatchObject({ round: 2, innings: 1 });
  });
});

describe('generated play satisfies the invariants', () => {
  function simulate(matchId: string, from: number, n: number): Ball[] {
    let state = initialInningsState(1, 1);
    const balls: Ball[] = [];
    for (let seq = from; seq < from + n; seq++) {
      const r = applyDelivery(state, generateDelivery(matchId, seq), rosters);
      state = r.next;
      balls.push({ type: 'ball', seq, matchId, ...r.ball, commentary: null, ts: '2026-12-21T00:00:00.000Z' });
    }
    return balls;
  }

  it('tens of thousands of balls over many seeds pass the checker', () => {
    let total = 0;
    let chased = 0;
    for (let m = 0; m < 25; m++) {
      const balls = simulate(`prop-${m}`, 1, 2000);
      expect(checkInvariants(balls)).toEqual([]);
      total += balls.length;
      chased += balls.filter((b, i) => balls[i + 1]?.round === b.round + 1 && b.score.wickets < 10 && b.score.legalBalls < 120).length;
    }
    expect(total).toBe(50000);
    expect(chased).toBeGreaterThan(25); // many of them won chases
  });

  it('the same (matchId, seq) always gives the same delivery; different seqs vary', () => {
    expect(generateDelivery('demo', 42)).toEqual(generateDelivery('demo', 42));
    const kinds = new Set(Array.from({ length: 500 }, (_, i) => JSON.stringify(generateDelivery('demo', i))));
    expect(kinds.size).toBeGreaterThan(8);
  });

  it('the distribution is plausible: wides/no-balls ~4%, wickets 4 to 5% of legal balls, innings total around 130 to 200', () => {
    const balls = simulate('dist', 1, 60000);
    const illegal = balls.filter((b) => !b.legal).length / balls.length;
    const legal = balls.filter((b) => b.legal);
    const wk = legal.filter((b) => b.wicket).length / legal.length;
    expect(illegal).toBeGreaterThan(0.03);
    expect(illegal).toBeLessThan(0.05);
    expect(wk).toBeGreaterThan(0.038);
    expect(wk).toBeLessThan(0.058);
    const finals = balls.filter((b, i) => balls[i + 1] && balls[i + 1]!.innings !== b.innings).map((b) => b.score.runs);
    const mean = finals.reduce((a, b) => a + b, 0) / finals.length;
    expect(mean).toBeGreaterThan(130);
    expect(mean).toBeLessThan(200);
  });
});
