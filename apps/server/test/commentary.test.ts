import { describe, expect, it } from 'vitest';
import { templateCommentary } from '../src/sim/commentary';
import { applyDelivery, initialInningsState, type Delivery } from '../src/sim/rules';
import { buildRosters } from '../src/sim/teams';

const rosters = buildRosters('Harbour Hawks', 'Ridge Rovers');
const run = (n: number): Delivery => ({ runsBat: n, extra: { type: null, runs: 0 }, wicket: null });
const wide = (total = 1): Delivery => ({ runsBat: 0, extra: { type: 'wide', runs: total }, wicket: null });
const noBall = (bat = 0): Delivery => ({ runsBat: bat, extra: { type: 'no_ball', runs: 1 }, wicket: null });
const bye = (n: number): Delivery => ({ runsBat: 0, extra: { type: 'bye', runs: n }, wicket: null });
const legBye = (n: number): Delivery => ({ runsBat: 0, extra: { type: 'leg_bye', runs: n }, wicket: null });
const out = (kind = 'bowled'): Delivery => ({ runsBat: 0, extra: { type: null, runs: 0 }, wicket: { kind } });
const first = (d: Delivery) => applyDelivery(initialInningsState(1, 1), d, rosters).ball;

describe('template commentary', () => {
  const ball = first;
  it('is built from the ball only', () => {
    expect(templateCommentary(ball(run(4)))).toBe('0.1 Caleb Rutherford to Aarav Menon: FOUR! 4/0 after 0.1 overs.');
    expect(templateCommentary(ball(run(0)))).toBe('0.1 Caleb Rutherford to Aarav Menon: no run. 0/0 after 0.1 overs.');
    expect(templateCommentary(ball(run(6)))).toContain('SIX!');
    expect(templateCommentary(ball(run(2)))).toContain('2 runs.');
  });
  it('describes wickets and extras', () => {
    expect(templateCommentary(ball(out('lbw')))).toContain('WICKET! Aarav Menon is out lbw.');
    expect(templateCommentary(ball(wide()))).toBe('0.0 Caleb Rutherford to Aarav Menon: wide. 1/0 after 0.0 overs.');
    expect(templateCommentary(ball(wide(5)))).toContain('5 runs in all');
    expect(templateCommentary(ball(noBall(4)))).toContain('no-ball, and 4 off the bat.');
    expect(templateCommentary(ball(bye(1)))).toContain('1 bye.');
    expect(templateCommentary(ball(legBye(2)))).toContain('2 leg byes.');
  });
  it('never reads anything but the ball it is given', () => {
    const b = ball(run(1));
    expect(templateCommentary({ ...b })).toBe(templateCommentary(b));
  });
});
