import { ApiError } from './api';

export const MAX_QUESTION = 500;

// All of these are recognised by the server without a model, so they work even when every AI provider is down.
export const SUGGESTIONS = [
  'What is the score?', 'Who is the top scorer?', 'Who has the most wickets?', 'What is the target?',
  'What was the last wicket?', 'How many sixes have been hit?', 'What happened in the last over?', 'Who won the previous match?',
] as const;

export interface AskFailure { text: string; retryAfter?: number }

export function askFailure(err: unknown): AskFailure {
  if (!(err instanceof ApiError)) return { text: 'Something went wrong. Please try again.' };
  if (err.code === 'AI_UNAVAILABLE') return { text: 'I could not work that question out just now. Try one of the suggested questions: they always work.' };
  if (err.status === 429) return { text: 'That was a lot of questions. Wait a moment, then ask again.', retryAfter: err.retryAfter ?? 5 };
  return { text: err.message };
}
