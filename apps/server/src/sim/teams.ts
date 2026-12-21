import type { Roster, Rosters } from './rules';

// Fictional teams and players only.
const KNOWN: Record<string, string[]> = {
  'Harbour Hawks': ['Aarav Menon', 'Kabir Rao', 'Vihaan Das', 'Rohan Iyer', 'Ishaan Nair', 'Arjun Pillai', 'Dev Kulkarni', 'Neel Shetty', 'Yash Bhatt', 'Tanay Joshi', 'Sameer Varma'],
  'Ridge Rovers': ['Liam Carter', 'Noah Whitfield', 'Owen Hargrove', 'Jack Ellison', 'Ethan Brandt', 'Mason Pryce', 'Caleb Rutherford', 'Lucas Ashdown', 'Finn Garrity', 'Theo Marlow', 'Hugo Penhale'],
};

export const DEMO_MATCH = { id: 'demo', title: 'Harbour Hawks vs Ridge Rovers', teamA: 'Harbour Hawks', teamB: 'Ridge Rovers' } as const;

function players(team: string): string[] {
  return KNOWN[team] ?? Array.from({ length: 11 }, (_, i) => `${team} ${i + 1}`);
}

// Players 7 to 11 bowl (five bowlers, so four overs each fills a 20-over innings exactly).
function roster(batting: string, bowling: string): Roster {
  return { batters: players(batting), bowlers: players(bowling).slice(6) };
}

export function buildRosters(teamA: string, teamB: string): Rosters {
  return { 1: roster(teamA, teamB), 2: roster(teamB, teamA) };
}
