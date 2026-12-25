import type { Pool } from 'pg';
import { computeRunRate, formatOvers, MAX_LEGAL_BALLS } from '@krikbuzz/shared';
import * as facts from './facts';
import type { BattingLine, BowlingLine, MatchContext } from './facts';
import { findPlayer, findTeam, type MatchQuery } from './query';

// Runs one query and writes the answer. Every word here is the server's and every value is from SQL (ask/facts.ts).

export interface Evidence { label: string; value: string | number }
export interface Answer { answer: string; evidence: Evidence[] }

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const KIND: Record<string, string> = { bowled: 'bowled', caught: 'caught', lbw: 'lbw', run_out: 'run out', stumped: 'stumped' };
const how = (kind: string) => KIND[kind] ?? kind;
const ORDINAL = { 1: 'first', 2: 'second' } as const;
const figures = (b: BowlingLine) => `${b.wickets}/${b.runs} in ${formatOvers(b.balls)} overs`;
const knock = (b: BattingLine) => `${n(b.runs, 'run')} off ${n(b.balls, 'ball')}`;

type Innings = 1 | 2;
interface Scope { round: number; innings: Innings; name: string }

export const battingTeam = (c: MatchContext, innings: Innings) => (innings === 1 ? c.teamA : c.teamB);
const bowlingTeam = (c: MatchContext, innings: Innings) => battingTeam(c, innings === 1 ? 2 : 1);

// Which match (round) is meant, and how to say it.
function matchOf(c: MatchContext, q: MatchQuery): { round: number; name: string } {
  const previous = q.match === 'previous';
  const round = c.state.round - (previous ? 1 : 0);
  return { round, name: previous ? `the previous match (round ${round})` : `this match (round ${round})` };
}

// Which single innings is meant. A team means the innings it batted in.
function inningsOf(c: MatchContext, q: MatchQuery): Scope {
  const m = matchOf(c, q);
  const team = q.team ? findTeam(c, q.team) : null;
  let round = m.round;
  let innings: Innings;
  if (team) innings = team === c.teamA ? 1 : 2;
  else if (q.innings === 'first') innings = 1;
  else if (q.innings === 'second') innings = 2;
  else if (q.innings === 'previous') {
    innings = c.state.innings === 1 ? 2 : 1;
    if (c.state.innings === 1 && q.match !== 'previous') round -= 1; // before the first innings comes the last match
  } else innings = q.match === 'previous' ? 2 : c.state.innings;
  return { round, innings, name: `the ${ORDINAL[innings]} innings of round ${round} (${battingTeam(c, innings)} batting)` };
}

// One innings when the question names one, otherwise the whole match.
const wantsInnings = (q: MatchQuery) => (q.innings !== undefined && q.innings !== 'match') || q.team !== undefined;

const scopeEvidence = (name: string): Evidence => ({ label: 'Based on', value: name });
const plain = (answer: string, name: string): Answer => ({ answer, evidence: [scopeEvidence(name)] });

export async function runQuery(db: Pool, c: MatchContext, q: MatchQuery): Promise<Answer> {
  const m = matchOf(c, q);
  const s = inningsOf(c, q);
  const round = wantsInnings(q) ? s.round : m.round;
  if (round < 1) return plain('There is no earlier match: this is the first one.', `round ${c.state.round}`);
  const all = await facts.totals(db, c, round);
  const inn = all.find((t) => t.innings === s.innings);
  const past = round < c.state.round;
  if (all.length === 0 && past) return plain(`The balls of round ${round} are no longer stored, so I cannot answer that.`, `round ${round}`);
  if (all.some((t) => !t.stored)) return plain(`Some balls of round ${round} are no longer stored, so I cannot answer that.`, `round ${round}`);

  const oneInnings = !['target', 'result', 'top_scorer', 'top_bowler', 'best_economy', 'extras', 'boundaries', 'batter', 'bowler'].includes(q.query);
  if ((oneInnings || wantsInnings(q)) && !inn && q.query !== 'target' && q.query !== 'result' && q.query !== 'batter' && q.query !== 'bowler') {
    if (q.query !== 'current_players') return plain(`No ball has been bowled yet in ${s.name}.`, s.name);
  }
  if (all.length === 0 && q.query !== 'current_players' && q.query !== 'target' && q.query !== 'result') return plain(`No ball has been bowled yet in ${m.name}.`, m.name);
  const name = wantsInnings(q) ? s.name : m.name;
  const inScope = <T extends { innings: Innings }>(rows: T[], innings: Innings = s.innings) => (wantsInnings(q) ? rows.filter((r) => r.innings === innings) : rows);
  // For bowlers a team means the innings it bowled in.
  const bowlInnings: Innings = q.team ? (s.innings === 1 ? 2 : 1) : s.innings;

  switch (q.query) {
    case 'score': {
      const t = inn!;
      const rate = computeRunRate(t.runs, t.balls);
      return {
        answer: `${battingTeam(c, s.innings)} ${past || finished(c, s) ? 'made' : 'are'} ${t.runs}/${t.wickets} in ${formatOvers(t.balls)} overs in the ${ORDINAL[s.innings]} innings of round ${s.round}, a run rate of ${rate.toFixed(2)}.`,
        evidence: [scopeEvidence(s.name), { label: 'Runs', value: t.runs }, { label: 'Wickets', value: t.wickets }, { label: 'Overs', value: formatOvers(t.balls) }, { label: 'Run rate', value: rate }],
      };
    }
    case 'run_rate': {
      const t = inn!;
      const rate = computeRunRate(t.runs, t.balls);
      return {
        answer: `The run rate ${finished(c, s) ? 'was' : 'is'} ${rate.toFixed(2)} an over: ${n(t.runs, 'run')} in ${formatOvers(t.balls)} overs in ${s.name}.`,
        evidence: [scopeEvidence(s.name), { label: 'Run rate', value: rate }, { label: 'Runs', value: t.runs }, { label: 'Overs', value: formatOvers(t.balls) }],
      };
    }
    case 'target': return target(c, m, all, past);
    case 'result': return result(c, m, all, past);
    case 'top_scorer': {
      const rows = inScope(await facts.batting(db, c, round));
      const top = rows.filter((r) => r.runs === rows[0]?.runs);
      if (!top[0] || top[0].runs === 0) return plain(`Nobody has scored a run yet in ${name}.`, name);
      const others = top.length > 1 ? ` ${top.slice(1).map((r) => r.batter).join(' and ')} also made ${top[0].runs}.` : '';
      return {
        answer: `${top[0].batter} is the top scorer in ${name} with ${knock(top[0])}${top[0].out ? '' : ', not out'}.${others}`,
        evidence: [scopeEvidence(name), ...rows.slice(0, 3).map((r) => ({ label: `${r.batter} (${battingTeam(c, r.innings)})`, value: `${r.runs} (${r.balls})` }))],
      };
    }
    case 'batter': {
      const player = findPlayer(c, q.player ?? '')!;
      const innings: Innings = c.rosters[1].batters.includes(player) ? 1 : 2;
      const line = (await facts.batting(db, c, round)).find((r) => r.batter === player);
      if (!line) return plain(`${player} has not faced a ball in ${m.name}.`, m.name);
      const rate = Math.round((line.runs / Math.max(1, line.balls)) * 10_000) / 100;
      return {
        answer: `${player} ${line.out || past ? 'made' : 'has'} ${knock(line)} in ${m.name}, with ${n(line.fours, 'four')} and ${n(line.sixes, 'six', 'sixes')}${line.out ? `, and was out ${how(line.out)}` : ', not out'}.`,
        evidence: [scopeEvidence(m.name), { label: 'Team', value: battingTeam(c, innings) }, { label: 'Runs', value: line.runs }, { label: 'Balls', value: line.balls }, { label: 'Fours', value: line.fours }, { label: 'Sixes', value: line.sixes }, { label: 'Strike rate', value: rate }, { label: 'Status', value: line.out ? how(line.out) : 'not out' }],
      };
    }
    case 'top_bowler': {
      const rows = inScope(await facts.bowling(db, c, round), bowlInnings);
      const best = rows[0];
      if (!best || best.wickets === 0) return plain(`No bowler has taken a wicket yet in ${name}.`, name);
      const level = rows.filter((r) => r.wickets === best.wickets).slice(1);
      const others = level.length ? ` ${level.map((r) => `${r.bowler} (${r.wickets}/${r.runs})`).join(' and ')} also ${level.length > 1 ? 'have' : 'has'} ${n(best.wickets, 'wicket')}.` : '';
      return {
        answer: `${best.bowler} has the most wickets in ${name}: ${figures(best)}.${others}`,
        evidence: [scopeEvidence(name), ...rows.slice(0, 3).map((r) => ({ label: `${r.bowler} (${bowlingTeam(c, r.innings)})`, value: figures(r) }))],
      };
    }
    case 'bowler': {
      const player = findPlayer(c, q.player ?? '')!;
      const line = (await facts.bowling(db, c, round)).find((r) => r.bowler === player);
      if (!line) return plain(`${player} has not bowled in ${m.name}.`, m.name);
      const econ = computeRunRate(line.runs, line.balls);
      return {
        answer: `${player} has ${n(line.wickets, 'wicket')} for ${n(line.runs, 'run')} in ${formatOvers(line.balls)} overs in ${m.name}${line.balls ? `, an economy of ${econ.toFixed(2)}` : ''}.`,
        evidence: [scopeEvidence(m.name), { label: 'Team', value: bowlingTeam(c, line.innings) }, { label: 'Overs', value: formatOvers(line.balls) }, { label: 'Runs conceded', value: line.runs }, { label: 'Wickets', value: line.wickets }, { label: 'Economy', value: econ }],
      };
    }
    case 'best_economy': {
      // At least one full over, or a single ball would win.
      const rows = inScope(await facts.bowling(db, c, round), bowlInnings).filter((r) => r.balls >= 6).sort((x, y) => x.runs * y.balls - y.runs * x.balls);
      const best = rows[0];
      if (!best) return plain(`No bowler has finished an over yet in ${name}.`, name);
      return {
        answer: `${best.bowler} has the best economy in ${name}: ${computeRunRate(best.runs, best.balls).toFixed(2)} runs an over (${figures(best)}). Bowlers with at least one full over are counted.`,
        evidence: [scopeEvidence(name), ...rows.slice(0, 3).map((r) => ({ label: `${r.bowler} (${bowlingTeam(c, r.innings)})`, value: computeRunRate(r.runs, r.balls) }))],
      };
    }
    case 'extras': {
      const rows = inScope(await facts.extras(db, c, round));
      const sum = (k: 'total' | 'wides' | 'noBalls' | 'byes' | 'legByes') => rows.reduce((a, r) => a + r[k], 0);
      return {
        answer: `${n(sum('total'), 'extra')} in ${name}: ${n(sum('wides'), 'run')} from wides, ${sum('noBalls')} from no-balls, ${n(sum('byes'), 'bye')} and ${n(sum('legByes'), 'leg bye')}.`,
        evidence: [scopeEvidence(name), { label: 'Total', value: sum('total') }, { label: 'Wides', value: sum('wides') }, { label: 'No-balls', value: sum('noBalls') }, { label: 'Byes', value: sum('byes') }, { label: 'Leg byes', value: sum('legByes') }],
      };
    }
    case 'boundaries': {
      const rows = inScope(await facts.batting(db, c, round));
      const fours = rows.reduce((a, r) => a + r.fours, 0);
      const sixes = rows.reduce((a, r) => a + r.sixes, 0);
      const what = q.boundary === 'four' ? n(fours, 'four') : q.boundary === 'six' ? n(sixes, 'six', 'sixes') : `${n(fours, 'four')} and ${n(sixes, 'six', 'sixes')}`;
      return {
        answer: `${what} ${(q.boundary === 'four' ? fours : q.boundary === 'six' ? sixes : fours + sixes) === 1 ? 'has' : 'have'} been hit in ${name}.`,
        evidence: [scopeEvidence(name), ...(q.boundary === 'six' ? [] : [{ label: 'Fours', value: fours }]), ...(q.boundary === 'four' ? [] : [{ label: 'Sixes', value: sixes }])],
      };
    }
    case 'last_wicket': {
      const w = (await facts.wickets(db, c, s.round, s.innings)).at(-1);
      if (!w) return plain(`No wicket has fallen yet in ${s.name}.`, s.name);
      return {
        answer: `The last wicket was ${w.player}, ${how(w.kind)}${w.kind === 'run_out' ? '' : ` off ${w.bowler}`}, at ${w.runs}/${w.wickets} after ${formatOvers(w.balls)} overs in ${s.name}.`,
        evidence: [scopeEvidence(s.name), { label: 'Player', value: w.player }, { label: 'How out', value: how(w.kind) }, { label: 'Bowler', value: w.bowler }, { label: 'Score', value: `${w.runs}/${w.wickets}` }, { label: 'Over', value: formatOvers(w.balls) }],
      };
    }
    case 'fall_of_wickets': {
      const ws = await facts.wickets(db, c, s.round, s.innings);
      if (!ws.length) return plain(`No wicket has fallen yet in ${s.name}.`, s.name);
      return {
        answer: `${n(ws.length, 'wicket')} ${ws.length === 1 ? 'has' : 'have'} fallen in ${s.name}: ${ws.map((w) => `${w.runs}/${w.wickets} (${w.player}, ${formatOvers(w.balls)} ov)`).join(', ')}.`,
        evidence: [scopeEvidence(s.name), ...ws.map((w) => ({ label: `${w.wickets}. ${w.player}`, value: `${w.runs}/${w.wickets} in ${formatOvers(w.balls)} overs` }))],
      };
    }
    case 'partnership': {
      if (finished(c, s)) return plain(`${sentence(s.name)} is over, so there is no current partnership.`, s.name);
      const p = await facts.partnership(db, c, s.round, s.innings);
      const bat = c.rosters[s.innings].batters;
      const pair = [bat[c.state.striker]!, bat[c.state.nonStriker]!];
      return {
        answer: `${pair[0]} and ${pair[1]} have added ${n(p.runs, 'run')} in ${n(p.balls, 'ball')} together in ${s.name}, extras included.`,
        evidence: [scopeEvidence(s.name), { label: 'Batters', value: pair.join(', ') }, { label: 'Runs', value: p.runs }, { label: 'Balls', value: p.balls }],
      };
    }
    case 'over':
    case 'last_over': {
      const list = await facts.overs(db, c, s.round, s.innings);
      const done = (o: facts.OverLine) => o.legal === 6;
      const o = q.query === 'over' ? list.find((x) => x.over === q.over! - 1) : list.filter(done).at(-1);
      if (!o) return plain(q.query === 'over' ? `Over ${q.over} has not been bowled in ${s.name}.` : `No over has been completed yet in ${s.name}.`, s.name);
      const open = !done(o) && !finished(c, s);
      return {
        answer: `${q.query === 'over' ? `Over ${o.over + 1}` : `The last completed over, over ${o.over + 1},`} ${open ? 'is still being bowled and has' : 'went for'} ${n(o.runs, 'run')}${open ? ' so far' : ''}, with ${n(o.wickets, 'wicket')}, bowled by ${o.bowler} in ${s.name}.`,
        evidence: [scopeEvidence(s.name), { label: 'Over', value: o.over + 1 }, { label: 'Runs', value: o.runs }, { label: 'Wickets', value: o.wickets }, { label: 'Bowler', value: o.bowler }],
      };
    }
    case 'current_players': {
      const st = c.state;
      const bat = c.rosters[st.innings].batters;
      const lines = (await facts.batting(db, c, st.round)).filter((r) => r.innings === st.innings);
      const score = (p: string) => lines.find((r) => r.batter === p) ?? { runs: 0, balls: 0 };
      const [x, y] = [bat[st.striker]!, bat[st.nonStriker]!];
      const bowler = c.rosters[st.innings].bowlers[st.bowler]!;
      const where = `the ${ORDINAL[st.innings]} innings of round ${st.round} (${battingTeam(c, st.innings)} batting)`;
      return {
        answer: `${x} (${score(x).runs} off ${score(x).balls}) is on strike with ${y} (${score(y).runs} off ${score(y).balls}), and ${bowler} is the bowler, in ${where}.`,
        evidence: [scopeEvidence(where), { label: 'On strike', value: `${x} ${score(x).runs} (${score(x).balls})` }, { label: 'Non-striker', value: `${y} ${score(y).runs} (${score(y).balls})` }, { label: 'Bowler', value: bowler }],
      };
    }
  }
}

const sentence = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const finished = (c: MatchContext, s: Scope) => s.round < c.state.round || s.innings < c.state.innings;

function target(c: MatchContext, m: { round: number; name: string }, all: facts.InningsTotal[], past: boolean): Answer {
  const first = all.find((t) => t.innings === 1);
  if (past && first) {
    return { answer: `${c.teamB} needed ${first.runs + 1} to win in ${m.name}, after ${c.teamA} made ${first.runs}.`, evidence: [scopeEvidence(m.name), { label: 'Target', value: first.runs + 1 }, { label: `${c.teamA} score`, value: first.runs }] };
  }
  if (c.state.innings === 1 || !first) return plain(`There is no target yet: ${c.teamA} are still batting in the first innings of ${m.name}.`, m.name);
  const chase = all.find((t) => t.innings === 2) ?? { runs: 0, wickets: 0, balls: 0 };
  const goal = first.runs + 1;
  const need = goal - chase.runs;
  const left = MAX_LEGAL_BALLS - chase.balls;
  const evidence: Evidence[] = [scopeEvidence(m.name), { label: 'Target', value: goal }, { label: `${c.teamB} score`, value: `${chase.runs}/${chase.wickets}` }];
  // Only in a second innings that began before the target was stored: that one is played out after the chase is won.
  if (need <= 0) return { answer: `The target was ${goal}, and ${c.teamB} have passed it with ${chase.runs}/${chase.wickets} in ${m.name}.`, evidence };
  const rate = computeRunRate(need, left);
  return {
    answer: `The target is ${goal}. ${c.teamB} are ${chase.runs}/${chase.wickets} and need ${n(need, 'run')} from ${n(left, 'ball')} (${rate.toFixed(2)} an over) in ${m.name}.`,
    evidence: [...evidence, { label: 'Runs needed', value: need }, { label: 'Balls left', value: left }, { label: 'Required rate', value: rate }],
  };
}

function result(c: MatchContext, m: { round: number; name: string }, all: facts.InningsTotal[], past: boolean): Answer {
  const [a, b] = [all.find((t) => t.innings === 1), all.find((t) => t.innings === 2)];
  if (!past || !a || !b) return plain(`${sentence(m.name)} is not finished, so there is no result yet.`, m.name);
  const evidence: Evidence[] = [scopeEvidence(m.name), { label: c.teamA, value: `${a.runs}/${a.wickets}` }, { label: c.teamB, value: `${b.runs}/${b.wickets}` }];
  if (a.runs === b.runs) return { answer: `${sentence(m.name)} was tied: both teams made ${a.runs}.`, evidence };
  const margin = a.runs > b.runs ? ` by ${n(a.runs - b.runs, 'run')}` : '';
  return { answer: `${a.runs > b.runs ? c.teamA : c.teamB} won ${m.name}${margin}: ${c.teamA} made ${a.runs}/${a.wickets} and ${c.teamB} made ${b.runs}/${b.wickets}.`, evidence };
}
