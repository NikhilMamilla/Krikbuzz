import { scorecardSchema, type Scorecard } from '@krikbuzz/shared';
import { api } from './api';

// The last scorecard this browser received, for when there is no network. The scorecard is public data; nothing that
// belongs to a user is kept here.
export interface SavedCard { card: Scorecard; savedAt: number }

const key = (matchId: string) => `krikbuzz.scorecard.${matchId}`;

export async function fetchCard(matchId: string): Promise<SavedCard> {
  const saved = { card: scorecardSchema.parse(await api(`/api/matches/${matchId}/scorecard`)), savedAt: Date.now() };
  try {
    localStorage.setItem(key(matchId), JSON.stringify(saved));
  } catch {
    /* storage blocked or full: the scorecard is still shown, only not kept */
  }
  return saved;
}

// null when there is none, or when it was written by a version with another format.
export function readSavedCard(matchId: string): SavedCard | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key(matchId)) ?? 'null') as { card?: unknown; savedAt?: unknown } | null;
    const card = scorecardSchema.safeParse(raw?.card);
    return card.success && typeof raw?.savedAt === 'number' ? { card: card.data, savedAt: raw.savedAt } : null;
  } catch {
    return null;
  }
}

// "at 14:05", or "on 23 December at 14:05" when that was not today.
export function savedTime(savedAt: number, now = Date.now(), locale?: string): string {
  const at = new Date(savedAt);
  const time = at.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (at.toDateString() === new Date(now).toDateString()) return `at ${time}`;
  return `on ${at.toLocaleDateString(locale, { day: 'numeric', month: 'long' })} at ${time}`;
}
