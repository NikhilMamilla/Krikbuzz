import {
  BALLS_PER_OVER, MAX_BOWLER_OVERS, MAX_LEGAL_BALLS, MAX_WICKETS, computeRunRate, formatOvers,
  type Score,
} from '@krikbuzz/shared';

// The cricket rules engine: pure functions, no I/O, no clock, no randomness.
// Given the state before a delivery and what happened on it, it returns the ball to store and the state before the next one.

export type ExtraType = 'wide' | 'no_ball' | 'bye' | 'leg_bye';

// What happened on one delivery (produced by outcome.ts, or by a test).
export interface Delivery {
  runsBat: number;
  extra: { type: ExtraType | null; runs: number };
  wicket: { kind: string } | null;
}

export interface Roster {
  batters: readonly string[]; // 11 names in batting order
  bowlers: readonly string[]; // the 5 who bowl, in rotation order
}

// State before the next delivery of the current innings. Stored as JSON on the match row.
export interface InningsState {
  round: number;
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  striker: number; // indexes into the batting roster
  nonStriker: number;
  nextBatter: number;
  bowler: number; // indexes into the bowling attack
  bowlerOvers: number[]; // overs allotted to each bowler so far, including the one in progress
  target?: number; // second innings: the runs that win it. Missing in one that began before targets were stored: that one is played out
}

// What goes into the balls table (the caller adds seq, match id, time and commentary).
export interface BallFields {
  round: number;
  innings: 1 | 2;
  over: number;
  ball: number;
  legal: boolean;
  batter: string;
  bowler: string;
  runsBat: number;
  extra: { type: ExtraType | null; runs: number };
  totalRuns: number;
  wicket: { kind: string; player: string } | null;
  score: Score;
}

export interface Rosters {
  1: Roster; // innings 1: team A bats, team B bowls
  2: Roster;
}

const BOWLERS = 5;

export function initialInningsState(round: number, innings: 1 | 2): InningsState {
  return {
    round, innings, runs: 0, wickets: 0, legalBalls: 0,
    striker: 0, nonStriker: 1, nextBatter: 2,
    bowler: 0, bowlerOvers: [1, 0, 0, 0, 0],
  };
}

export function isLegal(d: Delivery): boolean {
  return d.extra.type !== 'wide' && d.extra.type !== 'no_ball';
}

// Runs the batters physically ran: decides whether the strike changes. Penalty runs are not run.
function runsRun(d: Delivery): number {
  switch (d.extra.type) {
    case 'wide': return d.extra.runs - 1;
    case 'no_ball': return d.runsBat;
    case 'bye':
    case 'leg_bye': return d.extra.runs;
    default: return d.runsBat;
  }
}

function validate(d: Delivery): void {
  const { type, runs } = d.extra;
  if (d.runsBat < 0 || runs < 0) throw new Error('negative runs');
  if (type === null && runs !== 0) throw new Error('extra runs without an extra type');
  if ((type === 'wide' || type === 'no_ball') && runs < 1) throw new Error('wide and no-ball carry a penalty run');
  if ((type === 'wide' || type === 'bye' || type === 'leg_bye') && d.runsBat !== 0) throw new Error(`${type} cannot have bat runs`);
  if (d.wicket && !isLegal(d)) throw new Error('a wicket cannot fall on a wide or no-ball');
}

// The next bowler: never the one who just bowled, never one who has had 4 overs; rotation order otherwise.
export function pickBowler(previous: number, bowlerOvers: readonly number[]): number {
  for (let step = 1; step <= BOWLERS; step++) {
    const candidate = (previous + step) % BOWLERS;
    if (candidate !== previous && bowlerOvers[candidate]! < MAX_BOWLER_OVERS) return candidate;
  }
  throw new Error('no bowler available');
}

export function applyDelivery(state: InningsState, d: Delivery, rosters: Rosters): { ball: BallFields; next: InningsState } {
  validate(d);
  const roster = rosters[state.innings];
  const legal = isLegal(d);
  const over = Math.floor(state.legalBalls / BALLS_PER_OVER);
  const legalBalls = state.legalBalls + (legal ? 1 : 0);
  const totalRuns = d.runsBat + d.extra.runs;
  const runs = state.runs + totalRuns;
  const wickets = state.wickets + (d.wicket ? 1 : 0);
  const batter = roster.batters[state.striker]!;

  const ball: BallFields = {
    round: state.round,
    innings: state.innings,
    over,
    ball: (state.legalBalls % BALLS_PER_OVER) + (legal ? 1 : 0),
    legal,
    batter,
    bowler: roster.bowlers[state.bowler]!,
    runsBat: d.runsBat,
    extra: { type: d.extra.type, runs: d.extra.runs },
    totalRuns,
    wicket: d.wicket ? { kind: d.wicket.kind, player: batter } : null,
    score: { runs, wickets, legalBalls, overs: formatOvers(legalBalls), runRate: computeRunRate(runs, legalBalls) },
  };

  // Innings over: 10 wickets, 20 overs or the target reached. The next delivery belongs to the next innings.
  if (wickets >= MAX_WICKETS || legalBalls >= MAX_LEGAL_BALLS || (state.target !== undefined && runs >= state.target)) {
    const next = state.innings === 1 ? { ...initialInningsState(state.round, 2), target: runs + 1 } : initialInningsState(state.round + 1, 1);
    return { ball, next };
  }

  let { striker, nonStriker, nextBatter } = state;
  if (d.wicket) striker = nextBatter++; // the new batter takes the dismissed batter's place
  if (runsRun(d) % 2 === 1) [striker, nonStriker] = [nonStriker, striker];

  let bowler = state.bowler;
  const bowlerOvers = state.bowlerOvers.slice();
  if (legal && legalBalls % BALLS_PER_OVER === 0) {
    [striker, nonStriker] = [nonStriker, striker]; // end of over
    bowler = pickBowler(state.bowler, bowlerOvers);
    bowlerOvers[bowler] = bowlerOvers[bowler]! + 1;
  }

  return {
    ball,
    next: { ...state, runs, wickets, legalBalls, striker, nonStriker, nextBatter, bowler, bowlerOvers },
  };
}
