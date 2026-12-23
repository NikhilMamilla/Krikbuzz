import type { LlmMessage } from '../llm/client';
import type { BallFields } from '../sim/rules';

export const COMMENTARY_SYSTEM_PROMPT = [
  'You write live cricket commentary. The user message is a JSON list of balls. Write ONE short lively line (6 to 18 words) for EACH ball, using only the fields of that ball.',
  'Rules for every line:',
  '- Name the batter or the bowler exactly as given. Use no other name.',
  '- Say what "event" says. If it is a wicket, say how the batter got out. If it is an extra, name it (wide, no-ball, bye, leg bye).',
  '- Use no number except the runs of that ball. Never mention the score, the over, a total or a milestone.',
  '- Never claim a wicket, a four, a six or a boundary unless the event is one.',
  '- Never add details that are not given: no shot name, no direction or part of the field, no fielder, no type or length of delivery, no weather, no crowd.',
  '- Bring it alive with energy and mood (tension, relief, delight, frustration), not with invented facts.',
  '- Never refer to other balls: no "again", "another", "still", "finally", "back-to-back".',
  '- Vary the wording between lines. Plain text, no emoji, no markdown.',
  'Reply with ONLY this JSON: {"lines":[{"id":1,"text":"..."},{"id":2,"text":"..."}]} with one entry for every id.',
].join('\n');

const WICKET_TEXT: Record<string, string> = { bowled: 'bowled', caught: 'caught', lbw: 'lbw', run_out: 'run out', stumped: 'stumped' };
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

// The ball in words, from its own fields only.
export function eventText(b: BallFields): string {
  if (b.wicket) return `WICKET, ${b.wicket.player} ${WICKET_TEXT[b.wicket.kind] ?? b.wicket.kind}${b.runsBat ? `, ${plural(b.runsBat, 'run')} completed` : ''}`;
  switch (b.extra.type) {
    case 'wide': return b.extra.runs > 1 ? `wide, ${b.extra.runs} runs in all` : 'wide';
    case 'no_ball': return b.runsBat ? `no-ball, ${plural(b.runsBat, 'run')} off the bat` : 'no-ball';
    case 'bye': return plural(b.extra.runs, 'bye');
    case 'leg_bye': return plural(b.extra.runs, 'leg bye');
    default: return b.runsBat === 0 ? 'no run' : b.runsBat === 4 ? 'FOUR runs' : b.runsBat === 6 ? 'SIX runs' : plural(b.runsBat, 'run');
  }
}

export function commentaryMessages(balls: readonly BallFields[]): LlmMessage[] {
  const list = balls.map((b, i) => ({ id: i + 1, bowler: b.bowler, batter: b.batter, event: eventText(b) }));
  return [
    { role: 'system', content: COMMENTARY_SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify(list) },
  ];
}

// Reads the reply into id -> text. Tolerates a markdown fence or words around the JSON; one bad entry is skipped, not the batch.
export function parseLines(reply: string, count: number): Map<number, string> | null {
  const start = reply.indexOf('{"');
  const from = start >= 0 ? start : reply.indexOf('{');
  const to = reply.lastIndexOf('}');
  if (from < 0 || to <= from) return null;
  let body: unknown;
  try { body = JSON.parse(reply.slice(from, to + 1)); } catch { return null; }
  const lines = (body as { lines?: unknown }).lines;
  if (!Array.isArray(lines)) return null;
  const out = new Map<number, string>();
  for (const entry of lines as { id?: unknown; text?: unknown }[]) {
    const id = Number(entry?.id);
    if (Number.isInteger(id) && id >= 1 && id <= count && typeof entry.text === 'string' && !out.has(id)) out.set(id, entry.text);
  }
  return out;
}
