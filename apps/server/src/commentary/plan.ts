import type { MatchInfo } from '../sim/ballStore';
import { generateDelivery } from '../sim/outcome';
import { applyDelivery, initialInningsState, type BallFields } from '../sim/rules';
import { buildRosters } from '../sim/teams';

// The balls that will follow `info`, worked out with the same pure seeded rules the writer uses. No I/O.
export function planBalls(info: MatchInfo, count: number): { seq: number; ball: BallFields }[] {
  const rosters = buildRosters(info.teamA, info.teamB);
  let state = info.state?.st ?? initialInningsState(1, 1);
  const out: { seq: number; ball: BallFields }[] = [];
  for (let i = 1; i <= count; i++) {
    const seq = info.lastSeq + i;
    const { ball, next } = applyDelivery(state, generateDelivery(info.id, seq), rosters);
    out.push({ seq, ball });
    state = next;
  }
  return out;
}

// Every fact of a ball in one string. A line is used only on a ball whose facts are identical to the ones it was written
// from, so a restart, an admin "fire", a new innings or another writer can never put a line on the wrong ball.
export function factKey(b: BallFields): string {
  return JSON.stringify([
    b.round, b.innings, b.over, b.ball, b.legal, b.batter, b.bowler, b.runsBat, b.extra.type, b.extra.runs, b.totalRuns,
    b.wicket?.kind ?? null, b.wicket?.player ?? null, b.score.runs, b.score.wickets, b.score.legalBalls,
  ]);
}
