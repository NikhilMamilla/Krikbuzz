import { ApiError } from './api';

// Pure helpers for the Chat tab (kept apart from React so they can be tested directly).

export interface ChatMsg { id: string; userId: string; name: string; text: string; ts: string }

export const MAX_LEN = 500;

const idOf = (m: ChatMsg): bigint => BigInt(m.id);

// Adds `incoming` to `list`: no duplicates (a message can arrive over the socket and in the POST answer and in a refetch),
// oldest first by id. (The server keeps 2,000 per match, so the list stays small enough to hold whole.)
export function mergeMessages(list: readonly ChatMsg[], incoming: readonly ChatMsg[]): ChatMsg[] {
  const byId = new Map<string, ChatMsg>();
  for (const m of list) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0));
}

// After a (re)connect: joins the newest page to what is on the screen. `known` is the newest message held before the connection
// was lost. If the page does not reach back to it, messages in between are missing: then the list starts again at the page,
// and "Show older messages" loads the rest in order.
export function catchUp(list: readonly ChatMsg[], page: { messages: ChatMsg[]; hasMore: boolean }, known: string | undefined): { messages: ChatMsg[]; restart: boolean } {
  const first = page.messages[0];
  const restart = first !== undefined && page.hasMore && (known === undefined || BigInt(known) < idOf(first));
  return { messages: mergeMessages(restart ? list.filter((m) => idOf(m) >= idOf(first)) : list, page.messages), restart };
}

export interface ChatFailure { text: string; retryAfter?: number }

// Plain words for each failure the server can give (docs/API_CONTRACT.md). The message text is never shown back.
export function chatError(err: unknown): ChatFailure {
  if (err instanceof ApiError) {
    switch (err.code) {
      case 'CONTENT_BLOCKED': return { text: 'This message was blocked by chat moderation. Please reword it and try again.' };
      case 'RATE_LIMITED': {
        const wait = err.retryAfter && err.retryAfter > 0 ? Math.min(60, Math.ceil(err.retryAfter)) : 10;
        return { text: `You are sending messages too fast. You can send again in ${wait} seconds.`, retryAfter: wait };
      }
      case 'UNAUTHORIZED': return { text: 'Please sign in again to chat.' };
      case 'MATCH_NOT_FOUND': return { text: 'That match could not be found.' };
      case 'VALIDATION_ERROR': return { text: `Messages must be between 1 and ${MAX_LEN} characters.` };
      case 'NETWORK': return { text: err.message };
    }
    if (err.status === 401) return { text: 'Please sign in again to chat.' };
  }
  return { text: 'Could not send your message. Please try again.' };
}

// The text shown while a cooldown runs.
export const cooldownText = (seconds: number): string => `You can send again in ${seconds} second${seconds === 1 ? '' : 's'}.`;

// True when the list is scrolled to (or within `slack` pixels of) its end, so new messages should keep it pinned.
export const atBottom = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }, slack = 48): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= slack;

export const clock = (ts: string): string => {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

// One short sentence for a screen reader about a batch of messages that arrived since the last announcement.
// One message is read out; a burst is summarised, so a busy chat can not flood the reader.
export function announceText(batch: readonly ChatMsg[]): string {
  if (batch.length === 0) return '';
  const last = batch[batch.length - 1]!;
  if (batch.length === 1) return `${last.name} says: ${last.text}`;
  return `${batch.length} new messages. Latest from ${last.name}.`;
}
