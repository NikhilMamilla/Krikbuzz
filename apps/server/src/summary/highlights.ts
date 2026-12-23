import type { Pool } from 'pg';
import { formatOvers } from '@krikbuzz/shared';
import * as facts from '../ask/facts';
import type { BattingLine, BowlingLine, MatchContext, OverLine } from '../ask/facts';
import { cleanLine, hasNumberWord, INVENTED, WICKET_WORD } from '../commentary/validate';
import type { LlmMessage } from '../llm/client';

// The three highlights of a finished innings: top scorer, best bowling, most expensive over. The facts come from the
// same SQL as "Ask the match" and `text` is the server's own sentence. A model may reword a sentence; its version is used
// only when every number in it is still attached to the thing it counts.

export interface Highlight {
  text: string;
  names: string[]; // the only names a rewording may use, all of them required
  must: RegExp[]; // each number together with what it counts; nothing else in the line may be a number
  never: RegExp; // words that would turn this fact into a different one
}

const n = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;
// "3 wickets": the exact count followed by its noun, not the tail of a longer number.
const counted = (count: number | string, noun: string) => new RegExp(`(?<![\\d.])${String(count).replace('.', '\\.')} ${noun}s?\\b`, 'i');

const BATTING = /\b(scor\w*|hits?|hitting|smash\w*|blast\w*|made|makes?|bat|bats|batt\w*|struck|strikes?)\b/i;
const BOWLING = /\b(bowl\w*|conced\w*|spell|figures|overs?)\b/i;
const HOW_OUT = /\b(caught|catch|lbw|stump\w*|run[- ]out|castled)\b/i;
const CHEAP = /\b(tight|quiet\w*|cheap\w*|economical\w*|thrifty|miserly|frugal|fewest|least|lowest|only|just|mere\w*)\b/i;
const either = (...all: RegExp[]) => new RegExp(all.map((r) => r.source).join('|'), 'i');

// Empty when the innings has no balls, or when some of them have been pruned: a highlight must never rest on half an innings.
export async function computeHighlights(db: Pool, c: MatchContext, round: number, innings: 1 | 2): Promise<Highlight[]> {
  const total = (await facts.totals(db, c, round)).find((t) => t.innings === innings);
  if (!total?.stored) return [];
  const [batting, bowling, overs] = await Promise.all([facts.batting(db, c, round), facts.bowling(db, c, round), facts.overs(db, c, round, innings)]);
  const bat = batting.find((b) => b.innings === innings)!; // best first
  const bowl = bowling.find((b) => b.innings === innings)!;
  const over = overs.reduce((a, b) => (b.runs > a.runs ? b : a));
  return buildHighlights(bat, bowl, over);
}

export function buildHighlights(bat: BattingLine, bowl: BowlingLine, over: OverLine): Highlight[] {
  const spell = formatOvers(bowl.balls).replace(/\.0$/, '');
  return [
    {
      text: `${bat.batter} made ${n(bat.runs, 'run')} off ${n(bat.balls, 'ball')}${bat.out ? '' : ', not out'}, the highest score of the innings.`,
      names: [bat.batter], must: [counted(bat.runs, 'run'), counted(bat.balls, 'ball')],
      never: either(BOWLING, HOW_OUT, /\b(dismiss\w*|wickets?|departs?|departed|lowest)\b/i, ...(bat.out ? [/\b(not out|unbeaten|undefeated|unbroken)\b/i] : [])),
    },
    {
      text: `${bowl.bowler} took ${n(bowl.wickets, 'wicket')} for ${n(bowl.runs, 'run')} in ${spell} ${spell === '1' ? 'over' : 'overs'}, the best bowling of the innings.`,
      names: [bowl.bowler], must: [counted(bowl.wickets, 'wicket'), counted(bowl.runs, 'run'), counted(spell, 'over')],
      never: either(BATTING, HOW_OUT),
    },
    {
      text: `Over ${over.over + 1}, bowled by ${over.bowler}, went for ${n(over.runs, 'run')}${over.wickets ? ` with ${n(over.wickets, 'wicket')}` : ''}, the most runs in an over.`,
      names: [over.bowler], must: [new RegExp(`\\bover ${over.over + 1}\\b`, 'i'), counted(over.runs, 'run'), ...(over.wickets ? [counted(over.wickets, 'wicket')] : [])],
      never: either(BATTING, HOW_OUT, CHEAP, ...(over.wickets ? [] : [/\b(wickets?|dismiss\w*)\b/i])),
    },
  ];
}

export function validateHighlight(raw: string, h: Highlight, players: readonly string[]): { ok: true; text: string } | { ok: false; reason: string } {
  const c = cleanLine(raw, h.names, players);
  if (!c.ok) return c;
  let { rest } = c;
  for (const re of h.must) {
    if (!re.test(rest)) return { ok: false, reason: 'number' };
    rest = rest.replace(re, ' ');
  }
  if (/\d/.test(rest) || hasNumberWord(rest)) return { ok: false, reason: 'number' };
  const words = rest.replace(/\bnot out\b/gi, (m) => (h.never.test(m) ? m : ' '));
  if (h.never.test(words) || OUTSIDE.test(words) || INVENTED.test(words)) return { ok: false, reason: 'invented' };
  if (WICKET_WORD.test(words.replace(/\bbowled\b/gi, ' '))) return { ok: false, reason: 'wicket' };
  return { ok: true, text: c.text };
}
// Claims about the match, a career or how the runs came, none of which are among the facts sent.
const OUTSIDE = /\b(win|wins|won|winning|victory|los[et]s?|losing|defeat\w*|target|chas\w*|match|century|record|career|debut|ever|season|tournament|hat[- ]?trick|maiden|fours?|sixes|boundar\w*|partnership|opener|opening|final|last|unmatched|alone|sole|captain|economy|average|strike rate|no|not|never|without|nearly|almost)\b/i;

export function summaryMessages(highlights: readonly Highlight[]): LlmMessage[] {
  return [
    {
      role: 'system',
      content: [
        'You reword cricket highlights. The user message is a JSON list of sentences. Reword EACH one as ONE lively sentence of 8 to 20 words.',
        'Rules:',
        '- Keep the name exactly as given and use no other name.',
        '- Keep every number as digits, directly followed by the same word it has in the sentence (runs, balls, wickets, overs). Where the sentence names an over, write the word "over" and then its number, unchanged.',
        '- Add no fact: nothing about the match, the result, a target, boundaries, shots, fielders, the crowd or a career.',
        '- Use no other number, not even as a word. Plain text, no emoji, no markdown.',
        'Reply with ONLY this JSON: {"lines":[{"id":1,"text":"..."},{"id":2,"text":"..."}]} with one entry for every id.',
      ].join('\n'),
    },
    { role: 'user', content: JSON.stringify(highlights.map((h, i) => ({ id: i + 1, sentence: h.text }))) },
  ];
}
