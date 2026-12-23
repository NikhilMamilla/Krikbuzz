import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { askFailure } from './ask';

describe('askFailure', () => {
  it('points to the suggested questions when no model is available', () => {
    expect(askFailure(new ApiError(503, 'AI_UNAVAILABLE', 'x')).text).toMatch(/suggested questions/);
  });
  it('carries the wait of a 429, with a default when the header is missing', () => {
    expect(askFailure(new ApiError(429, 'RATE_LIMITED', 'x', 12)).retryAfter).toBe(12);
    expect(askFailure(new ApiError(429, 'RATE_LIMITED', 'x')).retryAfter).toBe(5);
  });
  it('shows the message of any other API error, and a general one for anything else', () => {
    expect(askFailure(new ApiError(0, 'NETWORK', 'Cannot reach the server.'))).toEqual({ text: 'Cannot reach the server.' });
    expect(askFailure(new Error('boom')).text).toBe('Something went wrong. Please try again.');
  });
});
