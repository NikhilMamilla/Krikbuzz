import type { BallFields } from './rules';

// One template line built only from this ball's own fields (rule 22): no other balls, no player history.
// Always available: a model-written line (commentary/service.ts) replaces it when one is ready and passes its checks.
export function templateCommentary(b: BallFields): string {
  const position = `${b.over}.${b.ball}`;
  const who = `${b.bowler} to ${b.batter}`;
  const { type, runs } = b.extra;

  let what: string;
  if (b.wicket) {
    const out = b.wicket.player;
    const how: Record<string, string> = {
      bowled: `${out} is bowled`,
      caught: `${out} is caught`,
      lbw: `${out} is out lbw`,
      run_out: `${out} is run out`,
      stumped: `${out} is stumped`,
    };
    what = `WICKET! ${how[b.wicket.kind] ?? `${out} is out (${b.wicket.kind})`}.`;
  } else if (type === 'wide') {
    what = runs > 1 ? `wide, and ${runs} runs in all.` : 'wide.';
  } else if (type === 'no_ball') {
    what = b.runsBat > 0 ? `no-ball, and ${b.runsBat} off the bat.` : 'no-ball, one run to the total.';
  } else if (type === 'bye') {
    what = `${runs} ${runs === 1 ? 'bye' : 'byes'}.`;
  } else if (type === 'leg_bye') {
    what = `${runs} leg ${runs === 1 ? 'bye' : 'byes'}.`;
  } else if (b.runsBat === 0) {
    what = 'no run.';
  } else if (b.runsBat === 4) {
    what = 'FOUR!';
  } else if (b.runsBat === 6) {
    what = 'SIX!';
  } else {
    what = `${b.runsBat} ${b.runsBat === 1 ? 'run' : 'runs'}.`;
  }
  return `${position} ${who}: ${what} ${b.score.runs}/${b.score.wickets} after ${b.score.overs} overs.`;
}
