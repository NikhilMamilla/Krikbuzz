import type { BallFields } from '../sim/rules';

// Checks one model-written line against the ball it is about. The line may only say what that ball's fields say: a line
// that names somebody else, carries a foreign number, claims an event that did not happen, hides one that did, or talks
// about other balls is dropped and the template line stays. Strict on purpose: a dropped good line costs nothing.

export const MAX_LINE = 160;
const MIN_LINE = 8;

export type LineVerdict = { ok: true; text: string } | { ok: false; reason: LineReason };
export type LineReason = 'shape' | 'number' | 'name' | 'wicket' | 'boundary' | 'extra' | 'runs' | 'invented' | 'other_balls';

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, single: 1, singles: 1, two: 2, twos: 2, couple: 2, brace: 2, pair: 2, double: 2, three: 3, threes: 3, triple: 3,
  four: 4, fours: 4, five: 5, fives: 5, six: 6, sixes: 6,
};
// Number-like words that no single ball can justify.
const FOREIGN_NUMBER = /\b(seven|eight|nine|ten|eleven|twelve|dozen|\w*teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|century|fifties|half-century|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|twice|thrice|half)\b/i;
const OTHER_BALLS = /\b(again|another|also|still|finally|consecutive|successive|back[- ]to[- ]back|hat[- ]?trick|milestone|partnership|(?<!\bright on )target|chase|chasing|win|wins|winning|victory|lead|record|maiden|previous|last|next|earlier|so far|already|yet|continues?|resumes?|more|innings|session|spell|streak|momentum|pressure|required|free[- ]hit)\b/i;
export const INVENTED = /\b(covers?|mid[- ]?(wicket|on|off)|long[- ]?(on|off)|(fine|square|deep|backward)[- ]?leg|third man|slips?|gully|point|square|(leg|off|on)[- ]?side|(off|leg|middle)[- ]?stump|gaps?|long|deep|short|yorkers?|bouncers?|googl(y|ies)|full toss|doosra|leg[- ]?(spin|break|cutter)|off[- ]?(spin|break|cutter)|driv(e|es|en|ing)|drove|pull(s|ed|ing)?|hook(s|ed|ing)?|sweeps?|swept|flick(s|ed)?|clip(s|ped)?|glanc(e|es|ed)|edg(e|es|ed)|nick(s|ed)?|lofted|crowd|the stands|seats|terraces|high|sky|air|fans?|spectators?|audience|stadium|umpires?|review|sun|rain|wind|pitch|captain|keeper|wicketkeeper|fielders?)\b/i;
export const WICKET_WORD = /\b(wickets?|out|bowled|caught|catch|lbw|leg before|stumped|stumping|dismiss(ed|al|es)?|departs?|departed|gone|falls?|fell|castled|knocked over|pavilion|walks?|trapped|strikes(?=[.!,]|$)|breakthrough|run[- ]out|scalps?)\b/i;
const KIND_WORDS: Record<string, RegExp> = {
  bowled: /\b(bowled|castled|knocked over|stumps?)\b/i,
  caught: /\b(caught|catch)\b/i,
  lbw: /\b(lbw|leg before|trapped)\b/i,
  stumped: /\b(stumped|stumping)\b/i,
  run_out: /\brun[- ]out\b/i,
};
const FOUR_WORD = /\b(four|fours|boundary|boundaries|rope|ropes|fence)\b/i;
const SIX_WORD = /\b(six|sixes|maximum|over the (rope|ropes|boundary|fence))\b/i;
const NO_RUN = /\b(no runs?|dot|scoreless|runless|nothing|cannot score|can't score|(unable|fails?|failed) to score|denie[sd]|defend(s|ed)?|blocks?|blocked)\b/i;
// Ways to say that a ball brought nothing; "_" stands for the batter's name. Removed before looking for runs given to a dot.
const NEGATED_RUNS = /\b(scores? |scored )?(no|without a|not a) runs?\b|\b(cannot|can't|(unable|fails?|failed) to) score( any runs?)?\b|\bdenie[sd]\s+_\s+any runs?\b|\brun[- ]out\b/gi;
const EXTRA_WORDS = { wide: /\bwides?\b/i, no_ball: /\bno[- ]?balls?\b/i, leg_bye: /\bleg[- ]?byes?\b/i, bye: /\bbyes?\b/i } as const;

const words = (name: string) => name.split(/\s+/);

// The checks that do not depend on what the line is about: its shape, and that it names one of `own` and nobody else.
// `rest` is the text with those names replaced by "_", ready for the checks that follow.
export function cleanLine(raw: string, own: readonly string[], players: readonly string[]): { ok: true; text: string; rest: string } | { ok: false; reason: LineReason } {
  const bad = (reason: LineReason) => ({ ok: false, reason }) as const;
  const text = raw.trim();
  // one line of plain Latin text: no control characters, markup, links, emoji or non-ASCII digits
  if (text.length < MIN_LINE || text.length > MAX_LINE || !/^[\p{Script=Latin}0-9 .,!?'’"“”:;()–—-]+$/u.test(text) || /\w\.\w{2,}|--|\(\)/.test(text)) return bad('shape');

  // names: remove the allowed names first; what is left must not contain any player, or any unknown capitalised word
  let rest = ` ${text} `;
  let named = false;
  for (const token of [...own, ...own.flatMap(words)].sort((x, y) => y.length - x.length)) {
    const without = rest.replace(new RegExp(`(?<![\\p{L}\\d])${escape(token)}(?![\\p{L}\\d])`, 'gu'), ' _ ');
    if (without !== rest) named = true;
    rest = without;
  }
  if (!named) return bad('name');
  const foreign = new Set(players.flatMap(words).map((w) => w.toLowerCase()));
  for (const m of rest.matchAll(/\p{L}[\p{L}'’]*/gu)) {
    const w = m[0].replace(/['’]s$/, '');
    if (/^\p{Lu}/u.test(w) && foreign.has(w.toLowerCase())) return bad('name');
    const startsSentence = /(^|[.!?:;"“–—-])\s*["“]?$/.test(rest.slice(0, m.index).trimEnd());
    const shout = w === w.toUpperCase() && /^(WICKET|OUT|FOUR|SIX|LBW|I|A|WIDE|NO|BALL|BYE|BYES|LEG|DOT|RUN|RUNS|BOWLED|CAUGHT|STUMPED|GONE|BOUNDARY|MAXIMUM|ONE|TWO|THREE|AND|IT|IS|THE|FOR)$/.test(w);
    if (/^\p{Lu}/u.test(w) && !startsSentence && !shout) return bad('name');
  }
  return { ok: true, text, rest };
}

export const hasNumberWord = (text: string) => FOREIGN_NUMBER.test(text) || (text.match(/[a-z]+/gi) ?? []).some((w) => NUMBER_WORDS[w.toLowerCase()] !== undefined);

export function validateLine(raw: string, b: BallFields, players: readonly string[]): LineVerdict {
  const bad = (reason: LineReason): LineVerdict => ({ ok: false, reason });
  const c = cleanLine(raw, [b.batter, b.bowler, ...(b.wicket ? [b.wicket.player] : [])], players);
  if (!c.ok) return c;
  const { text, rest } = c;

  // numbers, as digits or words: only this ball's runs
  const allowed = new Set([b.runsBat, b.extra.runs, b.totalRuns]);
  for (const m of rest.matchAll(/\d+(\.\d+)?/g)) if (!allowed.has(Number(m[0]))) return bad('number');
  if (FOREIGN_NUMBER.test(rest)) return bad('number');
  for (const m of rest.replace(/\b(this|that|no) one\b/gi, ' ').matchAll(/[a-z]+/gi)) {
    const n = NUMBER_WORDS[m[0].toLowerCase()];
    if (n !== undefined && !allowed.has(n)) return bad('number');
  }

  if (OTHER_BALLS.test(rest)) return bad('other_balls');
  if (INVENTED.test(rest)) return bad('invented');

  if (b.wicket) {
    const kind = KIND_WORDS[b.wicket.kind];
    if (kind && !kind.test(rest)) return bad('wicket'); // the line must say how the batter got out ...
    for (const [k, re] of Object.entries(KIND_WORDS)) if (k !== b.wicket.kind && re.test(rest)) return bad('wicket'); // ... and not claim another way
  } else if (WICKET_WORD.test(rest)) return bad('wicket');

  if (b.runsBat === 4 ? SIX_WORD.test(rest) : b.runsBat === 6 ? /\bfours?\b/i.test(rest) : /\b(boundary|boundaries|ropes?|fence|maximum|sixes|fours)\b/i.test(rest)) return bad('boundary');
  if (b.runsBat === 4 && !FOUR_WORD.test(rest) && !/\b4\b/.test(rest)) return bad('boundary');
  if (b.runsBat === 6 && !SIX_WORD.test(rest) && !/\b6\b/.test(rest)) return bad('boundary');

  const type = b.extra.type;
  if (type && !EXTRA_WORDS[type].test(rest)) return bad('extra');
  const spoken = type === 'leg_bye' ? rest.replace(/\bleg[- ]?byes?\b/gi, ' ') : rest;
  for (const [t, re] of Object.entries(EXTRA_WORDS)) if (t !== type && re.test(spoken)) return bad('extra');

  if (b.totalRuns > 0 && NO_RUN.test(rest)) return bad('runs');
  if (b.totalRuns > 1 && /\ba run\b/i.test(rest)) return bad('runs');
  // The runs of a scoring ball may be left out, but a scoreless ball must not be given any.
  if (b.totalRuns === 0 && /\b(scores?|scored|runs?|pushed for|scamper\w*)\b/i.test(rest.replace(NEGATED_RUNS, ' '))) return bad('runs');
  return { ok: true, text };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
