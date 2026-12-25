import { BALLS_PER_OVER, MAX_BOWLER_OVERS, MAX_LEGAL_BALLS, MAX_WICKETS, computeRunRate, formatOvers } from './scoring';
import type { Ball } from './index';

// Checks a run of consecutive balls (as returned by the public API) against the cricket rules.
// Returns human-readable violations; an empty list means the window is consistent.
// A window may start mid-innings, so the first ball of the window is only checked against itself.
export function checkInvariants(balls: readonly Ball[]): string[] {
  const out: string[] = [];
  const fail = (b: Ball, msg: string) => out.push(`seq ${b.seq}: ${msg}`);
  const isInningsEnd = (b: Ball) => b.score.legalBalls >= MAX_LEGAL_BALLS || b.score.wickets >= MAX_WICKETS;

  const bowlerByOver = new Map<string, string>(); // "round:innings:over" -> bowler
  const legalInOver = new Map<string, number>();
  let target: number | undefined; // of the chase being read, known when the end of the first innings is in the window
  let chasesEnd = false; // older stored matches were played on past the target; after the first chase that ends early, none may be

  for (let i = 0; i < balls.length; i++) {
    const b = balls[i]!;
    const prev = i > 0 ? balls[i - 1]! : undefined;
    const sameInnings = prev !== undefined && prev.round === b.round && prev.innings === b.innings;
    const legalNow = b.legal ? 1 : 0;

    // per-ball arithmetic
    if (b.totalRuns !== b.runsBat + b.extra.runs) fail(b, `totalRuns ${b.totalRuns} != runsBat ${b.runsBat} + extra ${b.extra.runs}`);
    if ((b.extra.type === 'wide' || b.extra.type === 'no_ball') === b.legal) fail(b, `legal=${b.legal} with extra ${b.extra.type}`);
    if ((b.extra.type === 'wide' || b.extra.type === 'no_ball') && b.extra.runs < 1) fail(b, 'wide or no-ball without the penalty run');
    if (b.extra.type === null && b.extra.runs !== 0) fail(b, 'extra runs without an extra type');
    if (b.wicket && !b.legal) fail(b, 'wicket on an illegal delivery');
    if (b.score.legalBalls > MAX_LEGAL_BALLS) fail(b, `${b.score.legalBalls} legal balls in an innings`);
    if (b.score.wickets > MAX_WICKETS) fail(b, `${b.score.wickets} wickets in an innings`);
    if (b.score.overs !== formatOvers(b.score.legalBalls)) fail(b, `overs ${b.score.overs} != ${formatOvers(b.score.legalBalls)}`);
    if (b.score.runRate !== computeRunRate(b.score.runs, b.score.legalBalls)) fail(b, `runRate ${b.score.runRate} is wrong for ${b.score.runs}/${b.score.legalBalls}`);

    // over and ball position (D14): over is zero-based, ball counts legal balls in the over after this delivery
    const before = b.score.legalBalls - legalNow;
    if (b.over !== Math.floor(before / BALLS_PER_OVER)) fail(b, `over ${b.over} != ${Math.floor(before / BALLS_PER_OVER)}`);
    if (b.ball !== (before % BALLS_PER_OVER) + legalNow) fail(b, `ball ${b.ball} != ${(before % BALLS_PER_OVER) + legalNow}`);

    // bowler rules, per innings
    const overKey = `${b.round}:${b.innings}:${b.over}`;
    const known = bowlerByOver.get(overKey);
    if (known !== undefined && known !== b.bowler) fail(b, `two bowlers (${known}, ${b.bowler}) in over ${b.over}`);
    bowlerByOver.set(overKey, b.bowler);
    if (b.legal) legalInOver.set(overKey, (legalInOver.get(overKey) ?? 0) + 1);

    if (prev && b.seq !== prev.seq + 1) fail(b, `seq follows ${prev.seq}, expected ${prev.seq + 1}`);

    if (sameInnings) {
      if (isInningsEnd(prev)) fail(b, 'ball bowled after the innings ended');
      if (chasesEnd && target !== undefined && prev.score.runs >= target) fail(b, 'ball bowled after the target was passed');
      if (b.score.runs !== prev.score.runs + b.totalRuns) fail(b, `runs ${b.score.runs} != ${prev.score.runs} + ${b.totalRuns}`);
      if (b.score.legalBalls !== prev.score.legalBalls + legalNow) fail(b, `legalBalls ${b.score.legalBalls} != ${prev.score.legalBalls} + ${legalNow}`);
      if (b.score.wickets !== prev.score.wickets + (b.wicket ? 1 : 0)) fail(b, `wickets ${b.score.wickets} do not follow the previous ball`);
    } else {
      // first ball of a new innings inside the window starts from zero; a window's first ball only has to be self-consistent
      if (prev) {
        if (!isInningsEnd(prev)) {
          if (prev.innings === 2 && (target === undefined || prev.score.runs >= target)) chasesEnd = true;
          else fail(b, 'new innings began before the previous one ended');
        }
        target = prev.innings === 1 ? prev.score.runs + 1 : undefined;
        const nextInnings = prev.innings === 1 ? 2 : 1;
        const nextRound = prev.innings === 2 ? prev.round + 1 : prev.round;
        if (b.innings !== nextInnings || b.round !== nextRound) fail(b, `expected innings ${nextInnings} round ${nextRound}, got innings ${b.innings} round ${b.round}`);
        if (b.score.runs !== b.totalRuns || b.score.legalBalls !== legalNow || b.score.wickets !== (b.wicket ? 1 : 0)) fail(b, 'new innings does not start from zero');
      } else if (b.score.runs < b.totalRuns || b.score.legalBalls < legalNow) {
        fail(b, 'cumulative score smaller than this ball');
      }
    }
  }

  for (const [key, n] of legalInOver) if (n > BALLS_PER_OVER) out.push(`over ${key}: ${n} legal balls`);

  // no bowler in consecutive overs, none above 4 overs (only where a whole run of overs is visible)
  const perInnings = new Map<string, Map<number, string>>();
  for (const [key, bowler] of bowlerByOver) {
    const [round, innings, over] = key.split(':');
    const k = `${round}:${innings}`;
    if (!perInnings.has(k)) perInnings.set(k, new Map());
    perInnings.get(k)!.set(Number(over), bowler);
  }
  for (const [k, overs] of perInnings) {
    const counts = new Map<string, number>();
    for (const [over, bowler] of overs) {
      counts.set(bowler, (counts.get(bowler) ?? 0) + 1);
      if (overs.get(over - 1) === bowler) out.push(`innings ${k}: ${bowler} bowled overs ${over - 1} and ${over}`);
    }
    for (const [bowler, n] of counts) if (n > MAX_BOWLER_OVERS) out.push(`innings ${k}: ${bowler} bowled ${n} overs`);
  }
  return out;
}
