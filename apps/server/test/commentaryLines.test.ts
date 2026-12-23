import { describe, expect, it } from 'vitest';
import { commentaryMessages, parseLines } from '../src/commentary/prompt';
import { factKey, planBalls } from '../src/commentary/plan';
import { validateLine, type LineReason } from '../src/commentary/validate';
import { templateCommentary } from '../src/sim/commentary';
import type { MatchInfo } from '../src/sim/ballStore';
import { initialInningsState, type BallFields } from '../src/sim/rules';
import { buildRosters } from '../src/sim/teams';

const rosters = buildRosters('Harbour Hawks', 'Ridge Rovers');
const PLAYERS = [...rosters[1].batters, ...rosters[2].batters, 'Harbour Hawks', 'Ridge Rovers'];
const ball = (p: Partial<BallFields> = {}): BallFields => {
  const b = { round: 3, innings: 1 as const, over: 7, ball: 2, legal: true, batter: 'Kabir Rao', bowler: 'Theo Marlow', runsBat: 0, extra: { type: null, runs: 0 }, wicket: null, score: { runs: 58, wickets: 2, legalBalls: 44, overs: '7.2', runRate: 7.91 }, ...p };
  return { ...b, totalRuns: b.runsBat + b.extra.runs };
};
const dot = ball();
const one = ball({ runsBat: 1 });
const two = ball({ runsBat: 2 });
const four = ball({ runsBat: 4 });
const six = ball({ runsBat: 6 });
const wide = ball({ legal: false, extra: { type: 'wide', runs: 1 } });
const noBall4 = ball({ legal: false, runsBat: 4, extra: { type: 'no_ball', runs: 1 } });
const legBye = ball({ extra: { type: 'leg_bye', runs: 2 } });
const bye4 = ball({ extra: { type: 'bye', runs: 4 } });
const out = (kind: string) => ball({ wicket: { kind, player: 'Kabir Rao' } });

describe('validateLine', () => {
  it.each<[string, BallFields, string]>([
    ['a dot', dot, 'Marlow keeps it tight and Kabir Rao finds no run.'],
    ['"scores no run" on a dot', dot, 'Rao faces Marlow and scores no run.'],
    ['"unable to score" on a dot', dot, 'Kabir Rao is unable to score against Marlow.'],
    ['"cannot score" on a dot', dot, 'Kabir Rao cannot score off Theo Marlow.'],
    ['"fails to score any run" on a dot', dot, 'Marlow bowls to Kabir Rao who fails to score any run.'],
    ['"denies ... any runs" on a dot', dot, 'Theo Marlow denies Kabir Rao any runs here.'],
    ['"right on target" on a dot', dot, 'Marlow is right on target with a dot ball to Kabir Rao.'],
    ['"strikes" on a four', four, 'Kabir Rao strikes 4 runs against Theo Marlow.'],
    ['a single as a word', one, 'Rao nudges Marlow away for a single.'],
    ['a digit equal to the runs', two, 'Kabir Rao hurries through for 2 runs off Marlow.'],
    ['a four', four, 'FOUR! Rao finds the boundary off Theo Marlow.'],
    ['a six', six, 'SIX! Rao sends Marlow over the rope for a maximum.'],
    ['a wide', wide, 'Marlow strays and it is called a wide to Rao.'],
    ['runs off a no-ball', noBall4, 'No-ball from Marlow, and Rao cashes in with four.'],
    ['leg byes', legBye, 'Two leg byes for Rao as Marlow beats the bat.'],
    ['four byes', bye4, "Marlow beats everyone and it's four byes with Rao watching."],
    ['bowled', out('bowled'), 'Bowled him! Marlow knocks over Kabir Rao.'],
    ['caught', out('caught'), 'WICKET! Kabir Rao is caught off Marlow and has to go.'],
    ['lbw', out('lbw'), 'Marlow traps Rao lbw, and the batter is out.'],
    ['run out', out('run_out'), 'Rao is run out with Marlow bowling, a costly mix-up.'],
    ['stumped', out('stumped'), 'Rao is stumped off Marlow!'],
  ])('accepts %s', (_n, b, line) => {
    expect(validateLine(line, b, PLAYERS)).toEqual({ ok: true, text: line });
  });

  it.each<[string, BallFields, string, LineReason]>([
    ['a foreign digit', one, 'Rao takes 3 off Marlow.', 'number'],
    ['the score', one, 'Rao takes a single off Marlow, 59 on the board.', 'number'],
    ['a foreign number word', one, 'Rao takes two off Marlow.', 'number'],
    ['a milestone number', four, 'FOUR! Rao brings up his fifty off Marlow.', 'number'],
    ['an ordinal', dot, 'Rao blocks the third one from Marlow.', 'number'],
    ['non-ASCII digits', one, 'Rao takes ١ off Marlow today.', 'shape'],
    ['another player of the match', one, 'Rohan Iyer takes a single off Marlow.', 'name'],
    ['another player by surname', one, 'Rao takes a single as Iyer watches Marlow.', 'name'],
    ['a player from outside', dot, 'Marlow bowls like Bumrah to Rao, no run.', 'name'],
    ['a team', dot, 'Marlow gives the Hawks no run through Rao.', 'name'],
    ['nobody named', dot, 'Good ball, no run there.', 'name'],
    ['a wicket that did not fall', dot, 'Marlow gets the wicket of Kabir Rao!', 'wicket'],
    ['"out" on a single', one, 'Rao is out as they take a single off Marlow.', 'wicket'],
    ['"caught" on a dot', dot, 'Rao is nearly caught off Marlow, no run.', 'wicket'],
    ['the wrong way of getting out', out('caught'), 'Rao is caught and bowled by Marlow.', 'wicket'],
    ['a hidden wicket', out('bowled'), 'Marlow gives Rao no run.', 'wicket'],
    ['a boundary on a dot', dot, 'Rao finds the boundary off Marlow.', 'boundary'],
    ['a boundary on byes', bye4, 'Four byes run away to the boundary, Rao and Marlow look on.', 'boundary'],
    ['a six told as a four', six, 'Rao hits Marlow to the fence for a four.', 'number'],
    ['a four told as a maximum', four, 'A four, a maximum effort from Rao against Marlow.', 'boundary'],
    ['a boundary not mentioned', four, 'Rao gets some runs off Marlow.', 'boundary'],
    ['an extra not mentioned', wide, 'Marlow to Rao, a run is added.', 'extra'],
    ['a wide that was not', dot, 'Marlow bowls a wide to Rao.', 'extra'],
    ['byes told as leg byes', bye4, 'Four leg byes as Marlow beats Rao.', 'extra'],
    ['leg byes told as byes', legBye, 'Two byes as Marlow beats Rao.', 'extra'],
    ['a dot on a scoring ball', one, 'Rao defends Marlow, one of those dot balls.', 'runs'],
    ['"unable to score" on a single', one, 'Rao is unable to score off Marlow.', 'runs'],
    ['"denies" on a single', one, 'Marlow denies Rao with that ball.', 'runs'],
    ['a run hidden behind a negative', dot, 'Rao cannot score big but scores off Marlow.', 'runs'],
    ['the match target', dot, 'Rao is on target against Marlow, no run.', 'other_balls'],
    ['runs on a dot', dot, 'Rao picks up a run off Marlow.', 'runs'],
    ['an invented shot', four, 'FOUR! Rao drives Marlow superbly.', 'invented'],
    ['an invented place', four, 'FOUR! Rao beats cover off Marlow.', 'invented'],
    ['an invented landing place', six, 'Rao dispatches Marlow into the stands for six runs.', 'invented'],
    ['an invented flight', six, 'SIX! Rao sends Marlow high over the rope.', 'invented'],
    ['an invented clip', one, 'Rao clips Marlow away for a single.', 'invented'],
    ['an invented side', one, 'Rao tucks Marlow into the leg side for a single.', 'invented'],
    ['an invented fielding position', one, 'Rao pokes a single to point off Marlow.', 'invented'],
    ['another ball', four, 'Another FOUR for Rao off Marlow.', 'other_balls'],
    ['the chase', four, 'FOUR! Rao keeps the chase alive against Marlow.', 'other_balls'],
    ['two lines', dot, 'Marlow to Rao.\nNo run.', 'shape'],
    ['markup', dot, 'Marlow to <b>Rao</b>, no run.', 'shape'],
    ['a link', dot, 'Marlow to Rao, no run, see example.com', 'shape'],
    ['too long', dot, `Marlow to Rao, ${'no run '.repeat(30)}`, 'shape'],
    ['empty', dot, '   ', 'shape'],
  ])('refuses %s', (_n, b, line, reason) => {
    expect(validateLine(line, b, PLAYERS)).toEqual({ ok: false, reason });
  });
});

const info = (lastSeq: number, st = initialInningsState(1, 1)): MatchInfo => ({
  id: 'plan-test', title: 'T', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers', status: 'live', lastSeq, state: { v: 1, st, lastAt: 0, last: null },
});

describe('planBalls', () => {
  it('is deterministic, continues across an innings change, and does not touch the state it was given', () => {
    const start = info(0);
    const before = JSON.stringify(start);
    const all = planBalls(start, 400);
    expect(all.map((p) => p.seq)).toEqual(Array.from({ length: 400 }, (_, i) => i + 1));
    expect(new Set(all.map((p) => `${p.ball.round}/${p.ball.innings}`)).size).toBeGreaterThanOrEqual(3);
    expect(planBalls(start, 400)).toEqual(all);
    expect(JSON.stringify(start)).toBe(before);
  });
  it('gives a different key when any fact of the ball differs', () => {
    const keys = [dot, one, wide, out('bowled'), out('caught'), ball({ batter: 'Rohan Iyer' }), ball({ innings: 2 }), ball({ round: 4 }), ball({ score: { ...dot.score, runs: 59 } })].map(factKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(factKey(ball())).toBe(factKey(dot));
  });
});

describe('prompt and reply', () => {
  it("sends only each ball's own fields, never the score", () => {
    const [system, user] = commentaryMessages([dot, four, out('caught')]);
    expect(system!.role).toBe('system');
    const sent = JSON.parse(user!.content) as Record<string, unknown>[];
    expect(sent).toEqual([
      { id: 1, bowler: 'Theo Marlow', batter: 'Kabir Rao', event: 'no run' },
      { id: 2, bowler: 'Theo Marlow', batter: 'Kabir Rao', event: 'FOUR runs' },
      { id: 3, bowler: 'Theo Marlow', batter: 'Kabir Rao', event: 'WICKET, Kabir Rao caught' },
    ]);
  });
  it('reads a clean, a fenced and a talkative reply, and skips bad entries only', () => {
    const good = '{"lines":[{"id":1,"text":"a"},{"id":2,"text":"b"}]}';
    for (const r of [good, `\`\`\`json\n${good}\n\`\`\``, `Here you go:\n${good}\nEnjoy.`]) expect([...parseLines(r, 2)!]).toEqual([[1, 'a'], [2, 'b']]);
    expect([...parseLines('{"lines":[{"id":1,"text":"a"},{"id":9,"text":"x"},{"id":2,"text":5},null,{"id":1,"text":"dup"}]}', 2)!]).toEqual([[1, 'a']]);
  });
  it.each(['', 'no json', '{"lines":"x"}', '[]', '{"lines":[{"id":1,', '{}'])('gives null for %j', (r) => expect(parseLines(r, 2)).toBeNull());
});

it('the template line never contradicts the ball it describes', () => {
  for (const { ball: b } of planBalls(info(0), 300)) expect(templateCommentary(b)).toContain(`${b.bowler} to ${b.batter}`);
});
