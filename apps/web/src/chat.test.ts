import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { announceText, atBottom, chatError, clock, cooldownText, mergeMessages, type ChatMsg } from './chat';

const m = (id: number | string, text = `t${id}`): ChatMsg => ({ id: String(id), userId: 'u', name: 'Asha', text, ts: '2026-01-01T10:05:00.000Z' });

describe('mergeMessages', () => {
  it('keeps oldest first and drops duplicates, whichever way the same message arrives', () => {
    expect(mergeMessages([m(1), m(3)], [m(2), m(3), m(4)]).map((x) => x.id)).toEqual(['1', '2', '3', '4']);
    expect(mergeMessages([], [m(5), m(5)]).map((x) => x.id)).toEqual(['5']);
  });
  it('orders ids as numbers, not text (9 before 10) and copes with ids beyond 2^53', () => {
    expect(mergeMessages([m(10)], [m(9)]).map((x) => x.id)).toEqual(['9', '10']);
    expect(mergeMessages([m('9007199254740993')], [m('9007199254740992')]).map((x) => x.id)).toEqual(['9007199254740992', '9007199254740993']);
  });
  it('does not change its inputs', () => {
    const a = [m(2)];
    mergeMessages(a, [m(1)]);
    expect(a.map((x) => x.id)).toEqual(['2']);
  });
});

describe('chatError', () => {
  it('says plainly what a block is, without any text of the message', () => {
    expect(chatError(new ApiError(422, 'CONTENT_BLOCKED', 'x')).text).toMatch(/blocked by chat moderation/);
  });
  it('turns a 429 into a countdown from Retry-After, bounded', () => {
    expect(chatError(new ApiError(429, 'RATE_LIMITED', 'x', 7))).toMatchObject({ retryAfter: 7, text: expect.stringContaining('7 seconds') });
    expect(chatError(new ApiError(429, 'RATE_LIMITED', 'x', 3.2)).retryAfter).toBe(4);
    expect(chatError(new ApiError(429, 'RATE_LIMITED', 'x', 9999)).retryAfter).toBe(60);
    expect(chatError(new ApiError(429, 'RATE_LIMITED', 'x')).retryAfter).toBe(10); // header missing
    expect(chatError(new ApiError(429, 'RATE_LIMITED', 'x', 0)).retryAfter).toBe(10);
  });
  it('covers sign-in, validation, network and anything else', () => {
    expect(chatError(new ApiError(401, 'UNAUTHORIZED', 'x')).text).toMatch(/sign in again/);
    expect(chatError(new ApiError(401, 'WHATEVER', 'x')).text).toMatch(/sign in again/);
    expect(chatError(new ApiError(400, 'VALIDATION_ERROR', 'x')).text).toMatch(/between 1 and 500/);
    expect(chatError(new ApiError(0, 'NETWORK', 'Cannot reach the server.')).text).toBe('Cannot reach the server.');
    expect(chatError(new ApiError(500, 'INTERNAL_ERROR', 'x')).text).toMatch(/Could not send/);
    expect(chatError(new Error('boom')).text).toMatch(/Could not send/);
  });
});

describe('small helpers', () => {
  it('cooldown wording', () => {
    expect(cooldownText(1)).toBe('You can send again in 1 second.');
    expect(cooldownText(5)).toBe('You can send again in 5 seconds.');
  });
  it('atBottom allows a little slack', () => {
    expect(atBottom({ scrollHeight: 1000, scrollTop: 600, clientHeight: 400 })).toBe(true);
    expect(atBottom({ scrollHeight: 1000, scrollTop: 560, clientHeight: 400 })).toBe(true);
    expect(atBottom({ scrollHeight: 1000, scrollTop: 300, clientHeight: 400 })).toBe(false);
  });
  it('clock returns a time or nothing', () => {
    expect(clock('2026-01-01T10:05:00.000Z')).toMatch(/\d/);
    expect(clock('not a date')).toBe('');
  });
  it('announces one message in full and a burst as a count', () => {
    expect(announceText([])).toBe('');
    expect(announceText([m(1, 'what a shot')])).toBe('Asha says: what a shot');
    expect(announceText([m(1), m(2), m(3)])).toBe('3 new messages. Latest from Asha.');
  });
});
