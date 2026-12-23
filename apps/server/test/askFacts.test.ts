import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_LEGAL_BALLS, type Ball } from '@krikbuzz/shared';
import { runQuery } from '../src/ask/answer';
import * as facts from '../src/ask/facts';
import { loadContext, type MatchContext } from '../src/ask/facts';
import { readBalls, type MatchInfo } from '../src/sim/ballStore';
import { newPool } from './hubHelpers';
import { makeMatch, play } from './predHelpers';

let pool: pg.Pool;
beforeAll(() => { pool = newPool(4); });
afterAll(() => pool.end());

// The same facts worked out from the ball list in plain code, on purpose without looking at how the SQL does it.
interface Bat { runs: number; balls: number; fours: number; sixes: number; out: string | null; order: number }
interface Bowl { balls: number; runs: number; wickets: number }
function byHand(balls: Ball[]) {
  const bat = new Map<string, Bat>(); const bowl = new Map<string, Bowl>(); const over = new Map<number, { runs: number; wickets: number; bowler: string }>();
  const ex = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };
  const fow: { player: string; kind: string; runs: number; wickets: number; balls: number }[] = [];
  let runs = 0; let legal = 0; let stand = { runs: 0, balls: 0 };
  for (const b of balls) {
    runs += b.runsBat + b.extra.runs;
    if (b.legal) legal++;
    if (!bat.has(b.batter)) bat.set(b.batter, { runs: 0, balls: 0, fours: 0, sixes: 0, out: null, order: bat.size });
    const s = bat.get(b.batter)!;
    s.runs += b.runsBat;
    if (b.extra.type !== 'wide') s.balls++;
    if (b.runsBat === 4) s.fours++;
    if (b.runsBat === 6) s.sixes++;
    if (!bowl.has(b.bowler)) bowl.set(b.bowler, { balls: 0, runs: 0, wickets: 0 });
    const w = bowl.get(b.bowler)!;
    if (b.legal) w.balls++;
    w.runs += b.runsBat;
    switch (b.extra.type) {
      case 'wide': ex.wides += b.extra.runs; w.runs += b.extra.runs; break;
      case 'no_ball': ex.noBalls += b.extra.runs; w.runs += b.extra.runs; break;
      case 'bye': ex.byes += b.extra.runs; break;
      case 'leg_bye': ex.legByes += b.extra.runs; break;
    }
    ex.total += b.extra.runs;
    const o = over.get(b.over) ?? { runs: 0, wickets: 0, bowler: b.bowler };
    o.runs += b.runsBat + b.extra.runs;
    stand = { runs: stand.runs + b.runsBat + b.extra.runs, balls: stand.balls + (b.legal ? 1 : 0) };
    if (b.wicket) {
      o.wickets++;
      bat.get(b.wicket.player)!.out = b.wicket.kind;
      if (b.wicket.kind !== 'run_out') w.wickets++;
      fow.push({ player: b.wicket.player, kind: b.wicket.kind, runs, wickets: fow.length + 1, balls: legal });
      stand = { runs: 0, balls: 0 };
    }
    over.set(b.over, o);
  }
  return { runs, legal, wickets: fow.length, bat, bowl, over, ex, fow, stand };
}

describe('SQL facts against an independent count from the ball list', () => {
  it('agrees on every number of every innings, over three seeds', async () => {
    let checked = 0;
    const kinds = new Set<string>();
    await Promise.all(['fa', 'fb', 'fc'].map(async (tag) => {
      const start = await makeMatch(pool, tag);
      await play(pool, start, 1450);
      const ctx = (await loadContext(pool, start.id))!;
      const { balls } = await readBalls(pool, start.id, 0);
      const innings: { round: number; innings: 1 | 2; hand: ReturnType<typeof byHand> }[] = [];
      for (let round = 1; round <= ctx.state.round; round++) for (const i of [1, 2] as const) {
        const list = balls.filter((b) => b.round === round && b.innings === i);
        for (const b of list) { if (b.extra.type) kinds.add(b.extra.type); if (b.wicket) kinds.add(b.wicket.kind); }
        if (list.length) innings.push({ round, innings: i, hand: byHand(list) });
      }
      for (const { round, innings: i, hand } of innings) {
        const [tot, bat, bowl, ex, w, ov, p] = await Promise.all([
          facts.totals(pool, ctx, round), facts.batting(pool, ctx, round), facts.bowling(pool, ctx, round), facts.extras(pool, ctx, round),
          facts.wickets(pool, ctx, round, i), facts.overs(pool, ctx, round, i), facts.partnership(pool, ctx, round, i),
        ]);
        expect(tot.find((t) => t.innings === i)).toEqual({ innings: i, runs: hand.runs, wickets: hand.wickets, balls: hand.legal, stored: true });
        const mine = bat.filter((b) => b.innings === i);
        expect(mine).toHaveLength(hand.bat.size);
        for (const b of mine) expect({ ...hand.bat.get(b.batter), order: 0 }).toEqual({ runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes, out: b.out, order: 0 });
        const best = [...hand.bat].sort(([, x], [, y]) => y.runs - x.runs || x.balls - y.balls || x.order - y.order)[0]!;
        expect(mine[0]!.batter).toBe(best[0]);
        const theirs = bowl.filter((b) => b.innings === i);
        expect(new Map(theirs.map((b) => [b.bowler, { balls: b.balls, runs: b.runs, wickets: b.wickets }]))).toEqual(hand.bowl);
        expect(theirs[0]!.wickets).toBe(Math.max(...[...hand.bowl.values()].map((b) => b.wickets)));
        expect(ex.find((e) => e.innings === i)).toEqual({ innings: i, ...hand.ex });
        expect(w.map(({ player, kind, runs, wickets, balls: n }) => ({ player, kind, runs, wickets, balls: n }))).toEqual(hand.fow);
        expect(new Map(ov.map((o) => [o.over, { runs: o.runs, wickets: o.wickets, bowler: o.bowler }]))).toEqual(hand.over);
        expect(p).toEqual(hand.stand);
        // cross-checks inside the scorecard
        expect(mine.reduce((a, b) => a + b.runs, 0) + hand.ex.total).toBe(hand.runs);
        expect(theirs.reduce((a, b) => a + b.runs, 0) + hand.ex.byes + hand.ex.legByes).toBe(hand.runs);
        checked++;
      }
    }));
    expect(checked).toBeGreaterThanOrEqual(30);
    expect([...kinds].sort()).toEqual(['bowled', 'bye', 'caught', 'lbw', 'leg_bye', 'no_ball', 'run_out', 'stumped', 'wide']);
  }, 120_000);
});

describe('answers', () => {
  // Plays until `stop` says so, then answers from that moment.
  async function at(stop: (info: MatchInfo, played: number) => boolean): Promise<{ c: MatchContext; balls: Ball[] }> {
    let info = await makeMatch(pool, 'an');
    for (let i = 0; !stop(info, i); i++) ({ info } = await play(pool, info, 1));
    return { c: (await loadContext(pool, info.id))!, balls: (await readBalls(pool, info.id, 0)).balls };
  }
  const st = (i: MatchInfo) => i.state?.st;

  it('says plainly that nothing has been bowled yet', async () => {
    const { c } = await at((_i, n) => n === 0);
    for (const query of ['score', 'run_rate', 'last_wicket', 'fall_of_wickets', 'last_over', 'partnership'] as const) {
      expect((await runQuery(pool, c, { query })).answer).toBe('No ball has been bowled yet in the first innings of round 1 (Harbour Hawks batting).');
    }
    for (const query of ['top_scorer', 'top_bowler', 'extras', 'boundaries'] as const) {
      expect((await runQuery(pool, c, { query })).answer).toBe('No ball has been bowled yet in this match (round 1).');
    }
    expect((await runQuery(pool, c, { query: 'target' })).answer).toMatch(/no target yet/);
    expect((await runQuery(pool, c, { query: 'score', match: 'previous' })).answer).toBe('There is no earlier match: this is the first one.');
    expect((await runQuery(pool, c, { query: 'current_players' })).answer).toMatch(/^Aarav Menon \(0 off 0\) is on strike with Kabir Rao \(0 off 0\)/);
  });

  it('the chase: target, runs needed, required rate', async () => {
    const { c, balls } = await at((i) => st(i)?.innings === 2 && st(i)!.legalBalls >= 30);
    const first = byHand(balls.filter((b) => b.innings === 1));
    const chase = byHand(balls.filter((b) => b.innings === 2));
    const { answer, evidence } = await runQuery(pool, c, { query: 'target' });
    const value = (label: string) => evidence.find((e) => e.label === label)?.value;
    expect(value('Target')).toBe(first.runs + 1);
    expect(value('Runs needed')).toBe(first.runs + 1 - chase.runs);
    expect(value('Balls left')).toBe(MAX_LEGAL_BALLS - chase.legal);
    expect(value('Required rate')).toBe(Math.round(((first.runs + 1 - chase.runs) * 600) / (MAX_LEGAL_BALLS - chase.legal)) / 100);
    expect(answer).toContain(`The target is ${first.runs + 1}. Ridge Rovers are ${chase.runs}/${chase.wickets} and need`);

    // The scope words: innings, team, and the match as a whole.
    expect((await runQuery(pool, c, { query: 'score', innings: 'first' })).answer).toContain(`Harbour Hawks made ${first.runs}/${first.wickets}`);
    expect((await runQuery(pool, c, { query: 'score', innings: 'previous' })).answer).toContain(`Harbour Hawks made ${first.runs}/${first.wickets}`);
    expect((await runQuery(pool, c, { query: 'score', team: 'Harbour Hawks' })).answer).toContain(`made ${first.runs}/${first.wickets}`);
    expect((await runQuery(pool, c, { query: 'score' })).answer).toContain(`Ridge Rovers are ${chase.runs}/${chase.wickets}`);
    const sixes = (h: ReturnType<typeof byHand>) => [...h.bat.values()].reduce((a, b) => a + b.sixes, 0);
    expect((await runQuery(pool, c, { query: 'boundaries', boundary: 'six' })).evidence).toContainEqual({ label: 'Sixes', value: sixes(first) + sixes(chase) });
    expect((await runQuery(pool, c, { query: 'boundaries', boundary: 'six', innings: 'current' })).evidence).toContainEqual({ label: 'Sixes', value: sixes(chase) });
    // Bowling "for Ridge Rovers" means the innings they bowled in: the first.
    const top = (await runQuery(pool, c, { query: 'top_bowler', team: 'Ridge Rovers' })).evidence[1]!;
    expect(top.label).toMatch(/\(Ridge Rovers\)$/);
    expect((await runQuery(pool, c, { query: 'result' })).answer).toMatch(/not finished/);
  });

  it('the previous match: score, result and top scorer; and a pruned one is not half answered', async () => {
    const { c, balls } = await at((i) => st(i)?.round === 2 && st(i)!.legalBalls >= 3);
    const one = byHand(balls.filter((b) => b.round === 1 && b.innings === 1));
    const two = byHand(balls.filter((b) => b.round === 1 && b.innings === 2));
    const { answer } = await runQuery(pool, c, { query: 'result', match: 'previous' });
    expect(answer).toContain(`Harbour Hawks made ${one.runs}/${one.wickets} and Ridge Rovers made ${two.runs}/${two.wickets}`);
    if (one.runs !== two.runs) expect(answer.startsWith(one.runs > two.runs ? 'Harbour Hawks won' : 'Ridge Rovers won')).toBe(true);
    expect((await runQuery(pool, c, { query: 'score', innings: 'previous' })).answer).toContain(`Ridge Rovers made ${two.runs}/${two.wickets}`);
    const most = Math.max(...[...one.bat.values(), ...two.bat.values()].map((b) => b.runs));
    expect((await runQuery(pool, c, { query: 'top_scorer', match: 'previous' })).answer).toContain(`with ${most} runs`);

    await pool.query('DELETE FROM balls WHERE match_id = $1 AND seq <= 10', [c.id]);
    expect((await runQuery(pool, c, { query: 'top_scorer', match: 'previous' })).answer).toBe('Some balls of round 1 are no longer stored, so I cannot answer that.');
    await pool.query('DELETE FROM balls WHERE match_id = $1 AND round = 1', [c.id]);
    expect((await runQuery(pool, c, { query: 'score', match: 'previous' })).answer).toBe('The balls of round 1 are no longer stored, so I cannot answer that.');
  });

  it('after an innings ends the current innings is the next one, with no balls', async () => {
    const { c } = await at((i) => st(i)?.innings === 2);
    expect((await runQuery(pool, c, { query: 'score' })).answer).toBe('No ball has been bowled yet in the second innings of round 1 (Ridge Rovers batting).');
    expect((await runQuery(pool, c, { query: 'target' })).answer).toMatch(/^The target is \d+\. Ridge Rovers are 0\/0 and need/);
    expect((await runQuery(pool, c, { query: 'partnership', innings: 'first' })).answer).toMatch(/is over, so there is no current partnership/);
  });

  it('an answer never mixes two moments: balls after the question was asked are not counted', async () => {
    const { c } = await at((_i, n) => n === 40);
    const before = await runQuery(pool, c, { query: 'score' });
    await play(pool, { id: c.id, title: '', teamA: c.teamA, teamB: c.teamB, status: 'live', lastSeq: 40, state: { v: 1, st: c.state, lastAt: 0, last: null } }, 5);
    expect(await runQuery(pool, c, { query: 'score' })).toEqual(before);
  });

  it('batters, bowlers and overs that have not happened', async () => {
    const { c } = await at((_i, n) => n === 8);
    expect((await runQuery(pool, c, { query: 'batter', player: 'Sameer Varma' })).answer).toBe('Sameer Varma has not faced a ball in this match (round 1).');
    expect((await runQuery(pool, c, { query: 'bowler', player: 'Aarav Menon' })).answer).toBe('Aarav Menon has not bowled in this match (round 1).');
    expect((await runQuery(pool, c, { query: 'over', over: 15 })).answer).toMatch(/^Over 15 has not been bowled/);
    expect((await runQuery(pool, c, { query: 'over', over: 2 })).answer).toMatch(/^Over 2 is still being bowled and has/);
  });
});
