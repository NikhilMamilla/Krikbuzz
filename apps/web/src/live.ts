import type { Ball, InningsSummary } from '@krikbuzz/shared';

// Pure helpers for the Live tab (kept apart from React so they can be tested directly).

export const POLL_FOCUSED_MS = 2000;
export const POLL_UNFOCUSED_MS = 10000; // visible but not focused: still updates, more slowly
export const KEEP_BALLS = 120;
export const FIRST_LOAD_BALLS = 60;

// How a ball looks in the over strip: runs, "•" for a dot, W for a wicket, Wd, Nb, B and Lb for extras.
export function chipLabel(b: Ball): string {
  if (b.wicket) return 'W';
  const { type, runs } = b.extra;
  if (type === 'wide') return runs > 1 ? `Wd${runs - 1}` : 'Wd';
  if (type === 'no_ball') return b.runsBat > 0 ? `Nb${b.runsBat}` : 'Nb';
  if (type === 'bye') return `B${runs}`;
  if (type === 'leg_bye') return `Lb${runs}`;
  return b.runsBat === 0 ? '•' : String(b.runsBat);
}

// Spoken form for assistive technology.
export function chipDescription(b: Ball): string {
  if (b.wicket) return `wicket, ${b.wicket.player} ${b.wicket.kind.replace('_', ' ')}`;
  const { type, runs } = b.extra;
  if (type === 'wide') return runs > 1 ? `wide, ${runs} runs` : 'wide';
  if (type === 'no_ball') return b.runsBat > 0 ? `no-ball, ${b.runsBat} off the bat` : 'no-ball';
  if (type === 'bye') return `${runs} ${runs === 1 ? 'bye' : 'byes'}`;
  if (type === 'leg_bye') return `${runs} leg ${runs === 1 ? 'bye' : 'byes'}`;
  return b.runsBat === 0 ? 'no run' : `${b.runsBat} ${b.runsBat === 1 ? 'run' : 'runs'}`;
}

// The balls of the over the newest ball belongs to, oldest first (wides included).
export function currentOver(balls: readonly Ball[]): Ball[] {
  const last = balls[balls.length - 1];
  if (!last) return [];
  return balls.filter((b) => b.round === last.round && b.innings === last.innings && b.over === last.over);
}

// Appends balls newer than what we have, keeps ascending order and a bounded history.
export function mergeBalls(have: readonly Ball[], incoming: readonly Ball[], keep = KEEP_BALLS): Ball[] {
  const lastSeq = have.length ? have[have.length - 1]!.seq : 0;
  const fresh = incoming.filter((b) => b.seq > lastSeq).sort((a, b) => a.seq - b.seq);
  if (fresh.length === 0) return have as Ball[];
  return [...have, ...fresh].slice(-keep);
}

// A commentary upgrade for a ball we hold: the same list with that one line replaced. For any other ball, the same list.
export function applyCommentary(balls: readonly Ball[], u: { ballSeq: number; text: string; source: 'template' | 'ai' }): Ball[] {
  if (!balls.some((b) => b.seq === u.ballSeq)) return balls as Ball[];
  return balls.map((b) => (b.seq === u.ballSeq ? { ...b, commentary: { text: u.text, source: u.source } } : b));
}

export type Summary = Pick<InningsSummary, 'round' | 'innings' | 'highlights'>;

// The summary to show: the one of the latest innings, whichever way it arrived.
export function newerSummary(have: Summary | null, incoming: Summary | undefined): Summary | null {
  if (!incoming || incoming.highlights.length === 0) return have;
  return !have || incoming.round > have.round || (incoming.round === have.round && incoming.innings > have.innings) ? incoming : have;
}

export function pollDelay(state: { visible: boolean; focused: boolean }): number | null {
  if (!state.visible) return null; // hidden: stop polling until visible again
  return state.focused ? POLL_FOCUSED_MS : POLL_UNFOCUSED_MS;
}

// Team that is batting: innings 1 is team A, innings 2 is team B.
export function battingTeam(match: { teamA: string; teamB: string }, innings: number): string {
  return innings === 1 ? match.teamA : match.teamB;
}

// ---- WebSocket client helpers ----

export const FIRST_LOAD_BALLS_WS = 30;
export const BACKOFF_BASE_MS = 500;
export const BACKOFF_CAP_MS = 15000;
export const POLL_AFTER_FAILURES = 3; // consecutive failed connects before the polling fallback starts
export const LONG_HIDDEN_MS = 30000;

export type Connection = 'live' | 'reconnecting' | 'offline';

// Exponential backoff with "equal jitter": half fixed, half random, so a crowd of clients that lost the server
// together does not come back together.
export function backoffDelay(attempt: number, random: () => number = Math.random): number {
  const ceiling = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

export type BallStep = 'duplicate' | 'next' | 'gap';

// How a ball from the socket relates to the newest one we hold. Duplicates are dropped, gaps are healed over HTTP.
export function ballStep(lastSeq: number, seq: number): BallStep {
  if (seq <= lastSeq) return 'duplicate';
  return seq === lastSeq + 1 ? 'next' : 'gap';
}

export function connectionLabel(c: Connection): string {
  return c === 'live' ? 'Live' : c === 'reconnecting' ? 'Reconnecting...' : 'Offline';
}

export function socketUrl(loc: { protocol: string; host: string }, matchId: string, since: number): string {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}
