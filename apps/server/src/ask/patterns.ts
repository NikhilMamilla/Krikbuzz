import type { MatchContext } from './facts';
import { findPlayer, findTeam, fold, type MatchQuery } from './query';

// Common questions, recognised without a model. A pattern must match the WHOLE question (after lower-casing and dropping
// punctuation), so extra words such as "in the 2011 world cup" never slip through: such a question simply does not match.

const WHERE = '(?: (?:in|of|for|during|from))?(?: the| this)? (?<scope>current innings|previous innings|last innings|first innings|second innings|1st innings|2nd innings|innings|current match|previous match|last match|previous round|last round|match|round|game)';
const TAIL = `(?:${WHERE})?(?: (?:so far|now|right now|at the moment|currently|today|please))*`;
const LEAD = '(?:(?:please|hey|hi|ok|so|and|can you tell me|could you tell me|tell me|show me|give me|do you know) )*';
const PLAYER = '(?<player>[\\p{L}]+(?: [\\p{L}]+){0,2})';
const TEAM = '(?: (?:of|for)(?: the)? (?<team>[\\p{L}]+(?: [\\p{L}]+){0,2}))?';
const ORD: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };

type Build = (g: Record<string, string | undefined>) => MatchQuery;
const table: [string, Build][] = [
  // score
  ['(?:what (?:is|was) )?(?:the )?(?:current |live |latest )?(?:score|total)(?: and overs)?', () => ({ query: 'score' })],
  ['how many (?:runs|overs|wickets)(?: are there| have been scored| have been bowled| have fallen| are down| were scored| did they score)?', () => ({ query: 'score' })],
  ['(?:what (?:is|was) )?(?:the )?(?:current )?run ?rate', () => ({ query: 'run_rate' })],
  // chase and result
  ['(?:what (?:is|was) )?(?:the )?target(?: score)?', () => ({ query: 'target' })],
  ['how many (?:more )?runs (?:are |do they |does the team |is )?(?:needed|need|required)(?: to win)?', () => ({ query: 'target' })],
  ['(?:what (?:is|was) )?(?:the )?(?:required run ?rate|required rate|runs needed|runs required)', () => ({ query: 'target' })],
  ['who won', () => ({ query: 'result' })],
  ['(?:what was |what is )?(?:the )?result', () => ({ query: 'result' })],
  // batting
  ['(?:who is |who was |who are )?(?:the )?(?:top|highest|leading|best) (?:run )?(?:scorer|scorers|score by a batter)', () => ({ query: 'top_scorer' })],
  ['who (?:has )?(?:scored|made|got|has) (?:the )?most runs', () => ({ query: 'top_scorer' })],
  [`how many (?:runs|balls) (?:has|have|did|does) ${PLAYER} (?:scored|score|made|make|got|get|faced|face|have)`, (g) => ({ query: 'batter', player: g.player })],
  [`how many (?:fours|sixes|boundaries) (?:has|did) ${PLAYER} (?:hit|scored|score|got|get)`, (g) => ({ query: 'batter', player: g.player })],
  [`how (?:is|was) ${PLAYER} (?:out|dismissed)`, (g) => ({ query: 'batter', player: g.player })],
  [`(?:what is |what was )?(?:the )?(?:score|strike rate|runs|batting) (?:of|by|for) ${PLAYER}`, (g) => ({ query: 'batter', player: g.player })],
  [`(?:what is |what was )?${PLAYER} (?:score|strike rate|runs|batting)`, (g) => ({ query: 'batter', player: g.player })],
  // bowling
  ['who (?:has )?(?:taken|took|got|has) (?:the )?most wickets', () => ({ query: 'top_bowler' })],
  ['(?:who is |who was )?(?:the )?(?:top|best|leading|highest) (?:wicket ?taker|bowler)', () => ({ query: 'top_bowler' })],
  [`how many wickets (?:has|have|did|does) ${PLAYER} (?:taken|take|got|get|have)`, (g) => ({ query: 'bowler', player: g.player })],
  [`(?:what is |what was |what are |what were )?(?:the )?(?:bowling figures|figures|economy|economy rate|bowling|wickets) (?:of|for|by) ${PLAYER}`, (g) => ({ query: 'bowler', player: g.player })],
  [`(?:what is |what was |what are |what were )?${PLAYER} (?:bowling figures|figures|economy|economy rate|bowling|wickets)`, (g) => ({ query: 'bowler', player: g.player })],
  ['(?:who has |who is |what is )?(?:the )?(?:best|lowest) economy(?: rate)?', () => ({ query: 'best_economy' })],
  ['who (?:is|was) (?:the )?most economical(?: bowler)?', () => ({ query: 'best_economy' })],
  // extras and boundaries
  ['(?:how many |what are the |the )?extras(?: (?:are there|have been bowled|have been given|were there))?', () => ({ query: 'extras' })],
  ['how many (?<b>fours|sixes|boundaries|fours and sixes)(?: (?:have been hit|were hit|are there|have there been|were there|did they hit))?', (g) => ({ query: 'boundaries', ...(g.b === 'fours' ? { boundary: 'four' as const } : g.b === 'sixes' ? { boundary: 'six' as const } : {}) })],
  // wickets and partnership
  ['(?:what was |who was |when was )?(?:the )?(?:last|latest|most recent) wicket(?: to fall)?', () => ({ query: 'last_wicket' })],
  ['who (?:got out|was out|was dismissed) (?:last|most recently)', () => ({ query: 'last_wicket' })],
  ['(?:what is |what was |show )?(?:the )?fall of (?:the )?wickets?', () => ({ query: 'fall_of_wickets' })],
  ['when did (?:the )?wickets fall', () => ({ query: 'fall_of_wickets' })],
  ['(?:what (?:is|was) |how big is |how much is )?(?:the )?(?:current )?partnership', () => ({ query: 'partnership' })],
  // overs
  ['(?:how many runs (?:were |was )?(?:scored |made |hit |came |conceded )?(?:in|off|from) |what happened in |runs in )(?:the )?over (?:number )?(?<over>\\d{1,2})', (g) => ({ query: 'over', over: Number(g.over) })],
  ['(?:how many runs (?:were |was )?(?:scored |made |hit |came |conceded )?(?:in|off|from) |what happened in |runs in )(?:the )?(?<over>\\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth) over', (g) => ({ query: 'over', over: ORD[g.over!] ?? Number.parseInt(g.over!, 10) })],
  ['(?:how many runs (?:were |was )?(?:scored |made |hit |came |conceded )?(?:in|off|from) |what happened in |runs in )?(?:the )?(?:last|previous) over', () => ({ query: 'last_over' })],
  // now
  ['who (?:is|are) (?:batting|bowling|playing|on strike|at the crease|in)', () => ({ query: 'current_players' })],
  ['who are (?:the )?(?:current )?(?:batters|batsmen)(?: at the crease)?', () => ({ query: 'current_players' })],
  ['who is (?:the )?(?:current )?bowler', () => ({ query: 'current_players' })],
];
const patterns = table.map(([body, build]) => ({ re: new RegExp(`^${LEAD}${body}${TEAM}${TAIL}$`, 'u'), build }));

function scopeOf(words: string | undefined): Pick<MatchQuery, 'innings' | 'match'> {
  switch (words) {
    case undefined: return {};
    case 'innings': case 'current innings': return { innings: 'current' };
    case 'previous innings': case 'last innings': return { innings: 'previous' };
    case 'first innings': case '1st innings': return { innings: 'first' };
    case 'second innings': case '2nd innings': return { innings: 'second' };
    case 'previous match': case 'last match': case 'previous round': case 'last round': return { match: 'previous' };
    default: return {}; // the current match
  }
}

export function normalise(question: string): string {
  return fold(question.replace(/\b(who|what|how|when)['’]?s\b/gi, '$1 is'));
}

// The query for a common question, or null. Names must belong to this match, or the pattern does not count as matched.
export function matchPattern(c: MatchContext, question: string): MatchQuery | null {
  const text = normalise(question);
  for (const { re, build } of patterns) {
    const groups = re.exec(text)?.groups;
    if (!groups) continue;
    const q: MatchQuery = { ...build(groups), ...scopeOf(groups.scope) };
    if (q.player !== undefined) {
      const player = findPlayer(c, q.player);
      if (!player) continue;
      q.player = player;
    }
    if (groups.team !== undefined) {
      const team = findTeam(c, groups.team);
      if (!team) continue;
      q.team = team;
    }
    if (q.over !== undefined && (q.over < 1 || q.over > 20)) continue;
    return q;
  }
  return null;
}
