import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchCard, readSavedCard, savedTime } from './savedCard';

const card = { matchId: 'demo', lastSeq: 7, innings: [] };
const answer = (body: unknown) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })));
let data: Map<string, string>;
beforeEach(() => {
  data = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

describe('saved scorecard', () => {
  it('keeps the last scorecard received, with the time', async () => {
    answer(card);
    const before = Date.now();
    await fetchCard('demo');
    const saved = readSavedCard('demo')!;
    expect(saved.card).toEqual(card);
    expect(saved.savedAt).toBeGreaterThanOrEqual(before);
    expect(readSavedCard('other')).toBeNull();
  });
  it('keeps the old one when a refresh fails', async () => {
    answer(card);
    await fetchCard('demo');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
    await expect(fetchCard('demo')).rejects.toThrow('Cannot reach the server');
    expect(readSavedCard('demo')!.card.lastSeq).toBe(7);
  });
  it('is null for nothing, broken data, or another format', () => {
    expect(readSavedCard('demo')).toBeNull();
    for (const bad of ['{', 'null', '{"card":{"matchId":"demo"},"savedAt":1}', JSON.stringify({ card, savedAt: 'x' })]) {
      data.set('krikbuzz.scorecard.demo', bad);
      expect(readSavedCard('demo'), bad).toBeNull();
    }
  });
  it('still returns the scorecard when storage is blocked', async () => {
    answer(card);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => undefined });
    expect((await fetchCard('demo')).card).toEqual(card);
    expect(readSavedCard('demo')).toBeNull();
  });
});

describe('savedTime', () => {
  const at = new Date(2026, 11, 23, 14, 5).getTime();
  it('is the time for today, and names the day otherwise', () => {
    expect(savedTime(at, new Date(2026, 11, 23, 20).getTime(), 'en-GB')).toBe('at 14:05');
    expect(savedTime(at, new Date(2026, 11, 24, 9).getTime(), 'en-GB')).toBe('on 23 December at 14:05');
  });
});
