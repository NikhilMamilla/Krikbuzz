import { z } from 'zod';
import type { MatchContext } from './facts';

// The complete list of things "Ask the match" can look up. A pattern or the model picks one of these; nothing else runs.
export const QUERY_KINDS = [
  'score', 'run_rate', 'target', 'result', 'top_scorer', 'batter', 'top_bowler', 'bowler', 'best_economy', 'extras', 'boundaries',
  'last_wicket', 'fall_of_wickets', 'partnership', 'over', 'last_over', 'current_players',
] as const;
export type QueryKind = (typeof QUERY_KINDS)[number];

// innings: 'match' = both innings of the match. match: the demo plays one match after another (a "round").
export const querySchema = z.object({
  query: z.enum(QUERY_KINDS),
  innings: z.enum(['match', 'current', 'previous', 'first', 'second']).optional(),
  match: z.enum(['current', 'previous']).optional(),
  player: z.string().min(1).max(60).optional(),
  team: z.string().min(1).max(60).optional(),
  over: z.number().int().min(1).max(20).optional(), // as spoken: the first over is 1
  boundary: z.enum(['four', 'six']).optional(),
}).strict();
export type MatchQuery = z.infer<typeof querySchema>;

const fold = (s: string) => s.normalize('NFKC').toLowerCase().replace(/['’]s\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export const playersOf = (c: MatchContext): string[] => [...c.rosters[1].batters, ...c.rosters[2].batters];

// The one player meant by `text`: the full name, or a first name or surname that only one player has.
export function findPlayer(c: MatchContext, text: string): string | null {
  const t = fold(text);
  const all = playersOf(c);
  const full = all.filter((p) => fold(p) === t);
  if (full.length === 1) return full[0]!;
  const part = all.filter((p) => fold(p).split(' ').includes(t));
  return part.length === 1 ? part[0]! : null;
}

export function findTeam(c: MatchContext, text: string): string | null {
  const t = fold(text).replace(/^the /, '');
  const hit = [c.teamA, c.teamB].filter((n) => fold(n) === t || fold(n).split(' ').includes(t));
  return hit.length === 1 ? hit[0]! : null;
}

// Players whose name, first name or surname appears as a word in the question.
export function mentionedPlayers(c: MatchContext, question: string): string[] {
  const words = new Set(fold(question).split(' '));
  return playersOf(c).filter((p) => fold(p).split(' ').some((w) => words.has(w)));
}

export function mentionedTeams(c: MatchContext, question: string): string[] {
  const words = new Set(fold(question).split(' '));
  return [c.teamA, c.teamB].filter((t) => fold(t).split(' ').some((w) => words.has(w)));
}

export { fold };
