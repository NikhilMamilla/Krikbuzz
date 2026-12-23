import type { Pool } from 'pg';
import { computeRunRate, formatOvers, type InningsCard, type Scorecard } from '@krikbuzz/shared';
import * as facts from './ask/facts';
import type { MatchContext } from './ask/facts';

const NO_EXTRAS = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };

// One innings from the same SQL facts "Ask the match" uses. null when some of its balls are no longer stored: half a
// card would show wrong totals.
async function inningsCard(db: Pool, c: MatchContext, round: number, innings: 1 | 2): Promise<InningsCard | null> {
  const [totals, batting, bowling, extras, wickets] = await Promise.all([
    facts.totals(db, c, round), facts.batting(db, c, round), facts.bowling(db, c, round), facts.extras(db, c, round),
    facts.wickets(db, c, round, innings),
  ]);
  const current = c.state.round === round && c.state.innings === innings;
  const total = totals.find((t) => t.innings === innings);
  if (total ? !total.stored : !current) return null;
  const { batters, bowlers } = c.rosters[innings];

  const lines = batting.filter((b) => b.innings === innings).map((b) => ({ name: b.batter, runs: b.runs, balls: b.balls, fours: b.fours, sixes: b.sixes, out: b.out }));
  const atCrease = current && c.state.wickets < 10 ? [batters[c.state.striker]!, batters[c.state.nonStriker]!] : [];
  for (const name of atCrease) if (!lines.some((b) => b.name === name)) lines.push({ name, runs: 0, balls: 0, fours: 0, sixes: 0, out: null });

  const { total: extra, wides, noBalls, byes, legByes } = extras.find((e) => e.innings === innings) ?? NO_EXTRAS;
  const balls = total?.balls ?? 0;
  return {
    round, innings, current, team: innings === 1 ? c.teamA : c.teamB,
    runs: total?.runs ?? 0, wickets: total?.wickets ?? 0, legalBalls: balls, overs: formatOvers(balls), runRate: computeRunRate(total?.runs ?? 0, balls),
    // Scorecard order is the order they came in, which is the order of the team list.
    batting: lines
      .sort((a, b) => batters.indexOf(a.name) - batters.indexOf(b.name))
      .map((b) => ({ ...b, strikeRate: b.balls ? Math.round((b.runs * 10000) / b.balls) / 100 : 0 })),
    bowling: bowling
      .filter((b) => b.innings === innings)
      .sort((a, b) => bowlers.indexOf(a.bowler) - bowlers.indexOf(b.bowler))
      .map((b) => ({ name: b.bowler, legalBalls: b.balls, overs: formatOvers(b.balls), runs: b.runs, wickets: b.wickets, economy: computeRunRate(b.runs, b.balls) })),
    extras: { total: extra, wides, noBalls, byes, legByes },
    fallOfWickets: wickets.map((w) => ({ wicket: w.wickets, player: w.player, kind: w.kind, bowler: w.bowler, runs: w.runs, overs: formatOvers(w.balls) })),
  };
}

// The innings being played and the one before it. Every fan may ask after every ball, so the work is done once per ball
// (the key is the newest seq, so an answer is never stale) and a finished innings is worked out only once.
export class ScorecardService {
  private readonly latest = new Map<string, { upTo: number; card: Promise<Scorecard> }>();
  private readonly finished = new Map<string, InningsCard>(); // per match: the last finished innings

  constructor(private readonly db: Pool) {}

  async get(matchId: string): Promise<Scorecard | null> {
    const c = await facts.loadContext(this.db, matchId);
    if (!c) return null;
    const hit = this.latest.get(matchId);
    if (hit?.upTo === c.upTo) return hit.card;
    const card = this.build(c);
    this.latest.set(matchId, { upTo: c.upTo, card });
    card.catch(() => {
      if (this.latest.get(matchId)?.card === card) this.latest.delete(matchId); // a failure is not remembered
    });
    return card;
  }

  private async build(c: MatchContext): Promise<Scorecard> {
    const { round, innings } = c.state;
    const [current, previous] = await Promise.all([inningsCard(this.db, c, round, innings), this.previous(c)]);
    return { matchId: c.id, lastSeq: c.upTo, innings: [current, previous].filter((i) => i !== null) };
  }

  private async previous(c: MatchContext): Promise<InningsCard | null> {
    const round = c.state.innings === 2 ? c.state.round : c.state.round - 1;
    const innings = c.state.innings === 2 ? 1 : 2;
    if (round < 1) return null;
    const known = this.finished.get(c.id);
    if (known?.round === round && known.innings === innings) return known;
    const card = await inningsCard(this.db, c, round, innings);
    if (card) this.finished.set(c.id, card);
    return card;
  }
}
